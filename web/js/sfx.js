// Sound effects made from scratch (no recordings, no licences): short sounds drawn with math, turned into WAV
// files the editor imports like any other sound. The same numbers always give the same sound.

export const SAMPLE_RATE = 48000;

export const SFX = {
  whoosh: { label: 'Whoosh', seconds: 0.7, hint: 'For transitions and fast moves' },
  pop: { label: 'Pop', seconds: 0.18, hint: 'For text and stickers appearing' },
  ding: { label: 'Ding', seconds: 1.4, hint: 'For a good point or a result' },
  riser: { label: 'Riser', seconds: 2, hint: 'Builds up before a reveal' },
  boom: { label: 'Boom', seconds: 1.3, hint: 'A deep hit for a big moment' },
  click: { label: 'Click', seconds: 0.05, hint: 'For on-screen taps and cuts' },
};

/** Where the sound's main moment is, from its start: a whoosh peaks mid-way, a riser at its end. */
export const SFX_PEAK = { whoosh: 0.35, pop: 0, ding: 0, riser: 2, boom: 0, click: 0 };

// a small seeded noise source, so a sound is the same every time
function noise(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967295) * 2 - 1; };
}

/** The sound's samples, mono, -1 to 1. */
export function synth(name, sr = SAMPLE_RATE) {
  const spec = SFX[name];
  if (!spec) throw new Error(`No sound effect called ${name}`);
  const n = Math.round(spec.seconds * sr);
  const out = new Float32Array(n);
  const rnd = noise(name.length * 7919);
  const TAU = Math.PI * 2;
  let phase = 0;
  let lp = 0; let bp1 = 0; let bp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const k = i / n;
    let v = 0;
    switch (name) {
      case 'whoosh': {
        // noise through a band that sweeps up and back down, swelling in and out
        const f = 300 + 2600 * Math.sin(Math.PI * k);
        const q = 0.12;
        const w = 2 * Math.sin(Math.PI * f / sr);
        const x = rnd();
        bp1 += w * (x - bp1 - q * bp2); bp2 += w * bp1;
        v = bp2 * Math.pow(Math.sin(Math.PI * Math.min(1, k * 1.15)), 2) * 2.2;
        break;
      }
      case 'pop': {
        const f = 900 * Math.exp(-t * 28) + 160;
        phase += TAU * f / sr;
        v = Math.sin(phase) * Math.exp(-t * 30) * (1 - Math.exp(-t * 900));
        break;
      }
      case 'ding': {
        const env = Math.exp(-t * 3.2) * (1 - Math.exp(-t * 400));
        v = (Math.sin(TAU * 1318.5 * t) * 0.6 + Math.sin(TAU * 2637 * t) * 0.25 + Math.sin(TAU * 3955.5 * t) * 0.08 * Math.exp(-t * 6)) * env;
        break;
      }
      case 'riser': {
        const f = 180 * Math.pow(8, k);
        phase += TAU * f / sr;
        lp += 0.05 * (rnd() - lp);
        const swell = Math.pow(k, 2.2);
        v = (Math.sin(phase) * 0.45 + Math.sin(phase * 1.5) * 0.15 + lp * 2.5 * k) * swell * Math.min(1, (1 - k) * 60);
        break;
      }
      case 'boom': {
        const f = 38 + 70 * Math.exp(-t * 9);
        phase += TAU * f / sr;
        lp += 0.02 * (rnd() - lp);
        v = (Math.sin(phase) * Math.exp(-t * 3.4) + lp * 6 * Math.exp(-t * 18)) * (1 - Math.exp(-t * 600));
        break;
      }
      case 'click': {
        v = rnd() * Math.exp(-t * 400) * 0.8 + Math.sin(TAU * 2200 * t) * Math.exp(-t * 300) * 0.5;
        break;
      }
      default: v = 0;
    }
    out[i] = v;
  }
  // even out: peak at -1 dBFS, with a short fade so nothing clicks at the ends
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = peak > 0 ? 0.89 / peak : 0;
  const fade = Math.min(n >> 2, Math.round(sr * 0.004));
  for (let i = 0; i < n; i++) {
    let e = g;
    if (i >= n - fade) e *= (n - 1 - i) / fade;
    out[i] *= e;
  }
  return out;
}

/** 16-bit PCM WAV bytes for mono samples. */
export function wavBytes(samples, sr = SAMPLE_RATE) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true);
  return new Uint8Array(buf);
}

export const sfxFileName = (name) => `SFX ${SFX[name].label}.wav`;

/** The effect as a File, ready to import. */
export function sfxFile(name) {
  return new File([wavBytes(synth(name))], sfxFileName(name), { type: 'audio/wav' });
}
