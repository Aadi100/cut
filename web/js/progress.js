// A progress bar across the bottom (or top) of the video, built only from things every export already does:
// a thin picture of the bar that slides in from the left as the video plays (a keyframed move), over a faint
// full-width track. So the preview, the browser exports and the server export all show the same bar.

import { addClip, clipLength, projectDuration, topFreeVideoTrack } from './model.js';
import { setKey } from './keys.js';

export const BAR_COLORS = { orange: '#ff8a3d', red: '#e5372b', yellow: '#ffd23f', blue: '#4dabff', green: '#3ddc84', white: '#ffffff' };

// ---- a tiny PNG writer (one colour, no compression needed for a thin bar) ----------------------------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function adler32(bytes) { let a = 1; let b = 0; for (const x of bytes) { a = (a + x) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }

/** A solid-colour RGBA PNG, w × h. */
export function solidPng(w, h, hex, alpha = 255) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const row = 1 + w * 4;
  const raw = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b, alpha], y * row + 1 + x * 4);
  // zlib with stored (uncompressed) blocks of up to 65535 bytes
  const blocks = Math.ceil(raw.length / 65535) || 1;
  const z = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  z[0] = 0x78; z[1] = 0x01;
  let o = 2;
  for (let i = 0; i < blocks; i++) {
    const part = raw.subarray(i * 65535, Math.min(raw.length, (i + 1) * 65535));
    z[o++] = i === blocks - 1 ? 1 : 0;
    z[o++] = part.length & 0xff; z[o++] = part.length >> 8; z[o++] = ~part.length & 0xff; z[o++] = (~part.length >> 8) & 0xff;
    z.set(part, o); o += part.length;
  }
  const ad = adler32(raw);
  z.set([ad >>> 24, (ad >>> 16) & 0xff, (ad >>> 8) & 0xff, ad & 0xff], o);
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((a, x) => a + x.length, 0));
  let p = 0; for (const x of parts) { png.set(x, p); p += x.length; }
  return png;
}

export const barHeight = (H) => Math.max(6, Math.round(H * 0.012));
export const barName = (color, W, H) => `Progress bar ${color} ${W}x${barHeight(H)}.png`;

/** The two pictures the bar needs, as files to import: the coloured bar and its faint white track. */
export function barFiles(color, W, H) {
  const h = barHeight(H);
  return [
    new File([solidPng(W, h, BAR_COLORS[color] || BAR_COLORS.orange)], barName(color, W, H), { type: 'image/png' }),
    new File([solidPng(W, h, '#ffffff', 70)], barName('track', W, H), { type: 'image/png' }),
  ];
}

/** Put the bar on the timeline: the track still, the bar sliding from off-screen left to full width. */
export function placeProgress(p, barMedia, trackMedia, { position = 'bottom' } = {}) {
  const { width: W, height: H } = p.settings;
  const len = projectDuration(p);
  if (!(len > 0.5)) return null;
  const h = barHeight(H);
  const y = (position === 'top' ? -1 : 1) * (H / 2 - h / 2);
  const out = [];
  for (const [m, moving] of [[trackMedia, false], [barMedia, true]]) {
    const track = topFreeVideoTrack(p, 0, len, 'Progress bar');
    const c = addClip(p, { mediaId: m.id, trackId: track.id, start: 0, length: len });
    if (!c) return null;
    c.scale = 1; c.x = 0; c.y = y; c.volume = 0;
    if (moving) { setKey(c, 'x', 0, -W, 'linear'); setKey(c, 'x', clipLength(c), 0, 'linear'); }
    out.push(c);
  }
  return out;
}
