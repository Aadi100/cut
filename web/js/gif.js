// A small animated-GIF writer: each frame gets its own 256-colour palette (median cut) with ordered dithering,
// compressed with GIF's LZW. Written for Radixyn Cut; no outside code.

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v / 16 - 0.5) * 12);

/** Up to 256 colours that represent the picture, by median cut on a 5-bit-per-channel histogram. */
export function medianCut(rgba, maxColors = 256) {
  const hist = new Uint32Array(32768);
  const step = Math.max(1, Math.floor(rgba.length / 4 / 60000));   // sample at most ~60k pixels
  for (let i = 0; i < rgba.length; i += 4 * step) hist[((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3)]++;
  const keys = [];
  for (let k = 0; k < 32768; k++) if (hist[k]) keys.push(k);
  const box = (ks) => {
    let r0 = 31, r1 = 0, g0 = 31, g1 = 0, b0 = 31, b1 = 0, n = 0;
    for (const k of ks) {
      const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
      if (r < r0) r0 = r; if (r > r1) r1 = r; if (g < g0) g0 = g; if (g > g1) g1 = g; if (b < b0) b0 = b; if (b > b1) b1 = b;
      n += hist[k];
    }
    return { ks, n, span: Math.max(r1 - r0, g1 - g0, b1 - b0), axis: r1 - r0 >= g1 - g0 && r1 - r0 >= b1 - b0 ? 0 : g1 - g0 >= b1 - b0 ? 1 : 2 };
  };
  const boxes = [box(keys)];
  while (boxes.length < maxColors) {
    let best = -1; let score = 0;
    for (let i = 0; i < boxes.length; i++) {
      const s = boxes[i].ks.length > 1 ? boxes[i].span * Math.sqrt(boxes[i].n) : 0;
      if (s > score) { score = s; best = i; }
    }
    if (best < 0) break;
    const b = boxes[best];
    const get = [(k) => k >> 10, (k) => (k >> 5) & 31, (k) => k & 31][b.axis];
    b.ks.sort((x, y) => get(x) - get(y));
    let acc = 0; let cut = 1;
    for (let i = 0; i < b.ks.length - 1; i++) { acc += hist[b.ks[i]]; if (acc >= b.n / 2) { cut = i + 1; break; } cut = i + 1; }
    boxes.splice(best, 1, box(b.ks.slice(0, cut)), box(b.ks.slice(cut)));
  }
  const pal = new Uint8Array(256 * 3);
  boxes.forEach((b, i) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const k of b.ks) { const w = hist[k]; r += ((k >> 10) * 8 + 4) * w; g += (((k >> 5) & 31) * 8 + 4) * w; bl += ((k & 31) * 8 + 4) * w; n += w; }
    pal[i * 3] = Math.round(r / n); pal[i * 3 + 1] = Math.round(g / n); pal[i * 3 + 2] = Math.round(bl / n);
  });
  return { palette: pal, count: Math.max(1, boxes.length) };
}

/** Palette index for every pixel, with a light 4x4 ordered dither so gradients don't band. */
export function mapPixels(rgba, w, h, palette, count) {
  const out = new Uint8Array(w * h);
  const cache = new Int16Array(32768).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = BAYER[((y & 3) << 2) | (x & 3)];
      const r = Math.max(0, Math.min(255, rgba[i] + d)); const g = Math.max(0, Math.min(255, rgba[i + 1] + d)); const b = Math.max(0, Math.min(255, rgba[i + 2] + d));
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let best = cache[key];
      if (best < 0) {
        let bd = Infinity;
        const cr = (r >> 3) * 8 + 4, cg = (g >> 3) * 8 + 4, cb = (b >> 3) * 8 + 4;
        for (let j = 0; j < count; j++) {
          const dr = palette[j * 3] - cr, dg = palette[j * 3 + 1] - cg, db = palette[j * 3 + 2] - cb;
          const dd = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (dd < bd) { bd = dd; best = j; }
        }
        cache[key] = best;
      }
      out[y * w + x] = best;
    }
  }
  return out;
}

/** GIF LZW: index data to the bytes of an image block (min code size 8), split into sub-blocks. */
export function lzw(indices, minCode = 8) {
  const out = [];
  let cur = 0, bits = 0;
  const block = [];
  const emit = (code, size) => {
    cur |= code << bits; bits += size;
    while (bits >= 8) { block.push(cur & 255); cur >>>= 8; bits -= 8; if (block.length === 255) { out.push(255, ...block); block.length = 0; } }
  };
  const clear = 1 << minCode; const eoi = clear + 1;
  let size = minCode + 1; let next = eoi + 1;
  let dict = new Map();
  emit(clear, size);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 4096 + k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix, size);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << size) && size < 12) size++;
    } else {
      emit(clear, size);
      dict = new Map(); size = minCode + 1; next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix, size);
  emit(eoi, size);
  if (bits > 0) block.push(cur & 255);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
  return out;
}

export class GifWriter {
  constructor(width, height) {
    this.w = width; this.h = height;
    this.parts = [];
    const head = [];
    const s = (t) => { for (const ch of t) head.push(ch.charCodeAt(0)); };
    const u16 = (v) => head.push(v & 255, v >> 8);
    s('GIF89a'); u16(width); u16(height); head.push(0, 0, 0);          // no global colour table
    head.push(0x21, 0xff, 11); s('NETSCAPE2.0'); head.push(3, 1, 0, 0, 0);   // loop forever
    this.parts.push(new Uint8Array(head));
  }

  /** Add a frame (RGBA pixels). Delays are spread so the GIF keeps the right total length at `fps`. */
  addFrame(rgba, index, fps) {
    const delay = Math.round(((index + 1) * 100) / fps) - Math.round((index * 100) / fps);
    const { palette, count } = medianCut(rgba);
    const idx = mapPixels(rgba, this.w, this.h, palette, count);
    const b = [0x21, 0xf9, 4, 0, delay & 255, delay >> 8, 0, 0];
    b.push(0x2c, 0, 0, 0, 0, this.w & 255, this.w >> 8, this.h & 255, this.h >> 8, 0x87);   // local table, 256 colours
    const head = new Uint8Array(b.length + 768 + 1);
    head.set(b); head.set(palette, b.length); head[b.length + 768] = 8;
    this.parts.push(head, new Uint8Array(lzw(idx)));
  }

  finish() {
    this.parts.push(new Uint8Array([0x3b]));
    const n = this.parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}
