// Sound clean-up: background noise removal, voice EQ, and even loudness (EBU R128 / ITU-R BS.1770) with a
// peak limiter. Pure functions on Float32Array channels, used by the browser mixer; app/render.py has the
// server's versions (EQ and loudness use the same numbers; noise removal uses ffmpeg's afftdn there).

// ---- EQ ---------------------------------------------------------------------------------------
/** Filter steps for each preset: Web Audio BiquadFilter types, the same as ffmpeg's highpass / equalizer / treble. */
export const EQ_PRESETS = {
  none: { label: 'Off', steps: [] },
  voice: { label: 'Clear voice', hint: 'Cuts rumble and boom, lifts the words.', steps: [
    { type: 'highpass', f: 80, q: 0.707 }, { type: 'peaking', f: 250, q: 1, g: -3 }, { type: 'peaking', f: 3000, q: 1, g: 3 }] },
  warm: { label: 'Warm voice', hint: 'Fuller and softer: good for calm narration.', steps: [
    { type: 'highpass', f: 60, q: 0.707 }, { type: 'peaking', f: 180, q: 0.8, g: 2.5 }, { type: 'peaking', f: 6000, q: 1, g: -2 }] },
  bright: { label: 'Bright voice', hint: 'Crisper and more present: good on phones and laptops.', steps: [
    { type: 'highpass', f: 100, q: 0.707 }, { type: 'peaking', f: 400, q: 1, g: -2 }, { type: 'peaking', f: 5000, q: 0.8, g: 4 }] },
  phone: { label: 'Phone call', hint: 'A deliberate thin, phone-line sound.', steps: [
    { type: 'highpass', f: 400, q: 0.707 }, { type: 'lowpass', f: 3400, q: 0.707 }, { type: 'peaking', f: 1500, q: 1, g: 4 }] },
};

/** Biquad nodes for an EQ preset, joined in a chain: returns { first, last } or null for none. */
export function eqNodes(ctx, preset) {
  const steps = EQ_PRESETS[preset]?.steps || [];
  if (!steps.length) return null;
  const nodes = steps.map((s) => {
    const n = ctx.createBiquadFilter();
    n.type = s.type;
    n.frequency.value = s.f;
    // Web Audio reads Q in decibels for highpass and lowpass, and as a plain number for peaking
    n.Q.value = s.type === 'peaking' ? s.q : 20 * Math.log10(s.q);
    if (s.g) n.gain.value = s.g;
    return n;
  });
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
  return { first: nodes[0], last: nodes[nodes.length - 1] };
}

// ---- FFT -------------------------------------------------------------------------------------
function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k; const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci; const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// ---- noise removal ---------------------------------------------------------------------------
/**
 * Spectral noise gate. It learns the noise from the quietest moments (the 10% quietest frames, bin by bin),
 * then turns each frequency down where it isn't clearly louder than that noise, smoothly over time so speech
 * doesn't flutter. strength 0..100: how far noise is turned down (up to about 30 dB) and how strict the gate is.
 */
export function denoise(channels, sampleRate, strength = 50) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0 || !channels.length || channels[0].length < 2048) return channels;
  const N = 1024; const H = 256; const bins = N / 2 + 1;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const floor = 10 ** ((-30 * s) / 20);        // most a frequency is turned down
  const over = 1.5 + 2.5 * s;                   // how far above the noise a sound must be to pass untouched
  const len = channels[0].length;
  const frames = Math.floor((len - N) / H) + 1;
  // 1. magnitudes of every frame, averaged over the channels
  const mag = new Float32Array(frames * bins);
  const re = new Float64Array(N); const im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    for (const ch of channels) {
      for (let i = 0; i < N; i++) { re[i] = ch[f * H + i] * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < bins; k++) mag[f * bins + k] += Math.hypot(re[k], im[k]) / channels.length;
    }
  }
  // 2. the noise: per bin, the average over the quietest 10% of frames (by frame energy)
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) { let e = 0; for (let k = 0; k < bins; k++) e += mag[f * bins + k] ** 2; energy[f] = e; }
  const order = [...energy.keys()].sort((a, b) => energy[a] - energy[b]);
  const quiet = order.slice(0, Math.max(1, Math.round(frames * 0.1)));
  const noise = new Float32Array(bins);
  for (const f of quiet) for (let k = 0; k < bins; k++) noise[k] += mag[f * bins + k] / quiet.length;
  // 3. gains, smoothed across neighbouring bins and over time (fast to open, slower to close)
  const gains = new Float32Array(frames * bins);
  const prev = new Float32Array(bins).fill(1);
  const att = 0.6; const rel = 0.15;
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < bins; k++) {
      const m = mag[f * bins + k];
      const snr = m / (noise[k] * over + 1e-12);
      let g = snr >= 1 ? 1 : Math.max(floor, snr * snr);
      g = g > prev[k] ? prev[k] + (g - prev[k]) * att : prev[k] + (g - prev[k]) * rel;
      prev[k] = g;
      gains[f * bins + k] = g;
    }
    for (let k = 1; k < bins - 1; k++) {
      const i = f * bins + k;
      gains[i] = (gains[i - 1] + 2 * gains[i] + gains[i + 1]) / 4;
    }
  }
  // 4. apply and put the sound back together (Hann windows at 1/4 overlap add up to 1.5)
  return channels.map((ch) => {
    const out = new Float32Array(len);
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < N; i++) { re[i] = ch[f * H + i] * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        const g = gains[f * bins + k];
        re[k] *= g; im[k] *= g;
        if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      }
      fft(re, im, true);
      for (let i = 0; i < N; i++) out[f * H + i] += (re[i] * win[i]) / 1.5;
    }
    // the very start and end get less window overlap: keep the original there
    for (let i = 0; i < N; i++) { out[i] = ch[i]; }
    const tail = (frames - 1) * H + N;
    for (let i = Math.max(N, tail - N); i < len; i++) out[i] = ch[i];
    return out;
  });
}

// ---- loudness --------------------------------------------------------------------------------
/** K-weighting from ITU-R BS.1770 (high shelf, then high-pass), designed for any sample rate. */
function kWeight(x, fs) {
  const biquad = (src, b0, b1, b2, a1, a2) => {
    const y = new Float32Array(src.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < src.length; i++) {
      const v = b0 * src[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = src[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  };
  // stage 1: high shelf (+4 dB above about 1.7 kHz)
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const s1 = biquad(x, (Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  // stage 2: high-pass at about 38 Hz
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  return biquad(s1, 1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
}

/** Integrated loudness in LUFS (gated, as in EBU R128). -Infinity for silence. */
export function loudness(channels, fs) {
  const w = channels.map((c) => kWeight(c, fs));
  const block = Math.round(0.4 * fs); const step = Math.round(0.1 * fs);
  const z = [];
  for (let s = 0; s + block <= w[0].length; s += step) {
    let sum = 0;
    for (const c of w) { let e = 0; for (let i = s; i < s + block; i++) e += c[i] * c[i]; sum += e / block; }
    z.push(sum);
  }
  const L = (p) => -0.691 + 10 * Math.log10(p);
  const abs = z.filter((p) => L(p) > -70);
  if (!abs.length) return -Infinity;
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((p) => L(p) > rel);
  return L(gated.reduce((a, b) => a + b, 0) / gated.length);
}

/** A look-ahead peak limiter: nothing goes over ceilingDb, and loud moments are turned down smoothly. */
export function limit(channels, fs, ceilingDb = -1) {
  const c = 10 ** (ceilingDb / 20);
  const look = Math.max(1, Math.round(0.005 * fs));
  const release = Math.exp(-1 / (0.08 * fs));
  const n = channels[0].length;
  const need = new Float32Array(n);          // gain each sample needs on its own
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const ch of channels) p = Math.max(p, Math.abs(ch[i]));
    need[i] = p > c ? c / p : 1;
  }
  // the lowest need within the look-ahead window, so the gain is already down when a peak arrives
  const minAhead = new Float32Array(n);
  const dq = [];
  for (let i = n - 1; i >= 0; i--) {
    while (dq.length && need[dq[dq.length - 1]] >= need[i]) dq.pop();
    dq.push(i);
    while (dq[0] > i + look) dq.shift();
    minAhead[i] = need[dq[0]];
  }
  let g = 1;
  const out = channels.map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    const t = minAhead[i];
    g = t < g ? t : t + (g - t) * release;
    for (let k = 0; k < channels.length; k++) out[k][i] = Math.max(-c, Math.min(c, channels[k][i] * g));
  }
  return out;
}

export const LOUDNESS_TARGETS = {
  off: { label: 'Leave as mixed', lufs: null },
  web: { label: 'YouTube, Spotify and social (-14 LUFS)', lufs: -14 },
  podcast: { label: 'Podcasts (-16 LUFS)', lufs: -16 },
  broadcast: { label: 'TV and broadcast (-23 LUFS)', lufs: -23 },
};

/**
 * Turn the whole mix up or down to `target` LUFS (at most 20 dB up, so near-silence isn't pumped), then keep
 * peaks under -1 dB. Returns { channels, measured, gainDb }.
 */
export function normalizeLoudness(channels, fs, target, ceilingDb = -1) {
  const measured = loudness(channels, fs);
  if (!Number.isFinite(measured)) return { channels, measured, gainDb: 0 };
  const gainDb = Math.min(20, target - measured);
  const g = 10 ** (gainDb / 20);
  const turned = channels.map((c) => { const o = new Float32Array(c.length); for (let i = 0; i < c.length; i++) o[i] = c[i] * g; return o; });
  return { channels: limit(turned, fs, ceilingDb), measured, gainDb };
}
