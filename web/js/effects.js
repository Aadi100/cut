// Effects and transitions: the maths for colour, blur, green screen and the eight transitions.
// The server (app/render.py) builds the same effects from ffmpeg filters, and these functions follow
// ffmpeg's formulas (lutrgb + colorchannelmixer, chromakey, xfade), so preview and every export match.

export const TRANSITIONS = {
  fade: 'Cross dissolve',
  fadeblack: 'Dip to black',
  fadewhite: 'Dip to white',
  wipeleft: 'Wipe left',
  wiperight: 'Wipe right',
  slideleft: 'Slide left',
  slideright: 'Slide right',
  circleopen: 'Circle reveal',
};

export const FX_DEFAULTS = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, blur: 0, key: null };

/** Ready-made colour looks (slider values from -100 to 100). */
export const LOOKS = {
  none: { label: 'Original', fx: {} },
  vivid: { label: 'Vivid', fx: { contrast: 12, saturation: 35 } },
  warm: { label: 'Warm', fx: { temperature: 45, saturation: 8, brightness: 3 } },
  cool: { label: 'Cool', fx: { temperature: -45, saturation: -5 } },
  mono: { label: 'Mono', fx: { saturation: -100, contrast: 15 } },
  faded: { label: 'Faded', fx: { contrast: -28, saturation: -25, brightness: 6 } },
  punch: { label: 'Punch', fx: { contrast: 28, saturation: 18, brightness: -4 } },
  night: { label: 'Night', fx: { brightness: -22, temperature: -55, saturation: -20, contrast: 10 } },
};

export function fxOf(clip) { return { ...FX_DEFAULTS, ...(clip.fx || {}) }; }

export function hasColor(fx) { return Boolean(fx.brightness || fx.contrast || fx.saturation || fx.temperature); }
export function hasFx(clip) {
  const fx = clip.fx;
  return Boolean(fx && (hasColor(fx) || fx.blur > 0 || (fx.key && fx.key.on)));
}

/**
 * Colour settings as two stages, exactly as the server runs them:
 *   1. every channel: v' = clamp(v * k + i)                (brightness, then contrast around mid-grey)
 *   2. a 3 x 3 channel mix, clamped                          (saturation with Rec.709 weights, then warmth)
 */
export function colorParams(fx) {
  const b = (fx.brightness || 0) / 100;
  const c = (fx.contrast || 0) / 100;
  const s = 1 + (fx.saturation || 0) / 100;
  const T = (fx.temperature || 0) / 100;
  const k = (1 + b) * (1 + c);
  const i = -0.5 * c * 255;
  const S = [
    [0.2126 + 0.7874 * s, 0.7152 - 0.7152 * s, 0.0722 - 0.0722 * s],
    [0.2126 - 0.2126 * s, 0.7152 + 0.2848 * s, 0.0722 - 0.0722 * s],
    [0.2126 - 0.2126 * s, 0.7152 - 0.7152 * s, 0.0722 + 0.9278 * s],
  ];
  const D = [1 + 0.12 * T, 1, 1 - 0.12 * T];
  const m = S.map((row, r) => row.map((v) => v * D[r]));
  return { k, i, m };
}

/** Apply colour settings to RGBA pixels in place. */
export function applyColor(data, fx) {
  const { k, i, m } = colorParams(fx);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.min(255, Math.max(0, Math.trunc(v * k + i)));
  const [[a, b2, c], [d, e, f], [g, h, j]] = m;
  for (let p = 0; p < data.length; p += 4) {
    const r = lut[data[p]]; const gg = lut[data[p + 1]]; const bb = lut[data[p + 2]];
    data[p] = a * r + b2 * gg + c * bb;
    data[p + 1] = d * r + e * gg + f * bb;
    data[p + 2] = g * r + h * gg + j * bb;
  }
  return data;
}

// ---- green screen ----------------------------------------------------------------------------
const U = (r, g, b) => ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
const V = (r, g, b) => ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;

export function hexRgb(hex) {
  const n = parseInt(String(hex || '#00ff00').replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Make pixels close to the key colour transparent, like ffmpeg's chromakey: colour distance in the U/V plane,
 * averaged over each pixel's 3 x 3 neighbourhood, then a soft edge of width `blend`.
 */
export function chromaKey(data, w, h, { color = '#00ff00', similarity = 0.12, blend = 0.08 } = {}) {
  const [kr, kg, kb] = hexRgb(color);
  const ku = U(kr, kg, kb); const kv = V(kr, kg, kb);
  const diff = new Float32Array(w * h);
  const norm = 255 * 255 * 2;
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const o = p * 4;
      const du = U(data[o], data[o + 1], data[o + 2]) - ku;
      const dv = V(data[o], data[o + 1], data[o + 2]) - kv;
      diff[p] = Math.sqrt((du * du + dv * dv) / norm);
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -1; dx <= 1; dx++) sum += diff[yy + Math.min(w - 1, Math.max(0, x + dx))];
      }
      const d = sum / 9;
      const a = blend > 0.0001 ? Math.min(1, Math.max(0, (d - similarity) / blend)) : (d > similarity ? 1 : 0);
      const o = (y * w + x) * 4 + 3;
      data[o] = Math.round(data[o] * a);
    }
  }
  return data;
}

// ---- transitions -------------------------------------------------------------------------------
export const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** For dips: how much of A, B and the dip colour show at progress p (0 -> 1), as ffmpeg's xfade mixes them. */
export function dipWeights(p) {
  const P = 1 - p;
  const s1 = smoothstep(0.8, 1, P);
  const s2 = smoothstep(0.2, 1, P);
  const a = P * s1;
  const b = (1 - P) * (1 - s2);
  return { a, b, dip: 1 - a - b };
}

/** For the circle reveal: how much of A shows at normalised distance r from the centre (1 = corner). */
export function circleA(r, p) { return smoothstep(0, 1, r + ((1 - p) - 0.5) * 3); }

/**
 * Combine two full-frame layers. A and B are canvases the size of the frame (transparent where empty); out is
 * a 2D context of the same size. Matches ffmpeg xfade for each type.
 */
export function drawTransition(out, A, B, type, p, W, H, makeCanvas) {
  out.save();
  out.globalAlpha = 1;
  out.globalCompositeOperation = 'source-over';
  if (type === 'fadeblack' || type === 'fadewhite') {
    const w = dipWeights(p);
    out.globalAlpha = Math.max(0, Math.min(1, w.dip));
    out.fillStyle = type === 'fadeblack' ? '#000' : '#fff';
    out.fillRect(0, 0, W, H);
    out.globalCompositeOperation = 'lighter';
    out.globalAlpha = w.a; out.drawImage(A, 0, 0, W, H);
    out.globalAlpha = w.b; out.drawImage(B, 0, 0, W, H);
  } else if (type === 'wipeleft' || type === 'wiperight') {
    out.drawImage(A, 0, 0, W, H);
    out.beginPath();
    if (type === 'wipeleft') out.rect(W * (1 - p), 0, W * p, H); else out.rect(0, 0, W * p, H);
    out.clip();
    out.clearRect(0, 0, W, H);
    out.drawImage(B, 0, 0, W, H);
  } else if (type === 'slideleft') {
    out.drawImage(A, -p * W, 0, W, H);
    out.drawImage(B, (1 - p) * W, 0, W, H);
  } else if (type === 'slideright') {
    out.drawImage(A, p * W, 0, W, H);
    out.drawImage(B, -(1 - p) * W, 0, W, H);
  } else if (type === 'circleopen') {
    out.drawImage(B, 0, 0, W, H);
    // A through a soft round mask, drawn on a scratch layer and placed over B
    const tmp = makeCanvas(A.width, A.height);
    const t = tmp.getContext('2d');
    t.drawImage(A, 0, 0);
    t.globalCompositeOperation = 'destination-in';
    const cx = A.width / 2; const cy = A.height / 2;
    const g = t.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(cx, cy));
    for (let k = 0; k <= 24; k++) { const r = k / 24; g.addColorStop(r, `rgba(0,0,0,${circleA(r, p).toFixed(4)})`); }
    t.fillStyle = g;
    t.fillRect(0, 0, A.width, A.height);
    out.drawImage(tmp, 0, 0, W, H);
  } else {
    // cross dissolve: B over A with the progress as its strength (a straight mix where A is solid)
    out.drawImage(A, 0, 0, W, H);
    out.globalAlpha = p;
    out.drawImage(B, 0, 0, W, H);
  }
  out.restore();
}
