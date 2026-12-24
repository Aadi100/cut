// Change the speed of sound without changing its pitch (WSOLA: overlapping slices of the sound, each nudged to
// where it lines up best with the last one). Used by the browser exporters; the server uses ffmpeg's atempo,
// which works the same way.

const hann = (n) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));

/**
 * channels: Float32Array[] of one sound. speed > 1 makes it shorter and faster, < 1 longer and slower.
 * Returns new Float32Array[] of length round(n / speed). sampleRate sets the slice size (about 43 ms).
 */
export function timeStretch(channels, speed, sampleRate = 48000) {
  const n = channels[0].length;
  const outLen = Math.max(1, Math.round(n / speed));
  if (Math.abs(speed - 1) < 1e-6) return channels.map((c) => c.slice(0, outLen));
  const N = 2 ** Math.round(Math.log2(sampleRate * 0.043));         // slice length (2048 at 48 kHz)
  const Hs = N / 2;                                                // slices start this far apart in the result
  const tol = N / 4;                                               // how far a slice may move to line up
  const win = hann(N);
  const mono = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) mono[i] += c[i] / channels.length;
  const out = channels.map(() => new Float32Array(outLen + N));
  const wsum = new Float32Array(outLen + N);
  let prev = 0;                                                    // where the last slice came from
  for (let k = 0, o = 0; o < outLen; k++, o += Hs) {
    let from = Math.round(k * Hs * speed);
    if (k > 0) {
      // the sound that would naturally follow the last slice; find the start near `from` that matches it best
      const nat = prev + Hs;
      let best = -Infinity; let bestD = 0;
      for (let d = -tol; d <= tol; d += 4) {
        const s = from + d;
        if (s < 0 || s + N > n || nat + N > n) continue;
        let sum = 0;
        for (let i = 0; i < N; i += 8) sum += mono[nat + i] * mono[s + i];
        if (sum > best) { best = sum; bestD = d; }
      }
      from = Math.max(0, Math.min(n - 1, from + bestD));
    }
    for (let i = 0; i < N && o + i < out[0].length; i++) {
      const src = from + i;
      if (src >= n) break;
      const w = win[i];
      for (let ch = 0; ch < channels.length; ch++) out[ch][o + i] += channels[ch][src] * w;
      wsum[o + i] += w;
    }
    prev = from;
  }
  return out.map((c) => {
    const r = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) r[i] = wsum[i] > 1e-3 ? c[i] / wsum[i] : 0;
    return r;
  });
}

/** The atempo steps ffmpeg needs for a speed (each step between 0.5 and 2). */
export function atempoSteps(speed) {
  const steps = [];
  let v = speed;
  while (v > 2) { steps.push(2); v /= 2; }
  while (v < 0.5) { steps.push(0.5); v /= 0.5; }
  steps.push(Math.round(v * 1e6) / 1e6);
  return steps;
}
