// Brand kit and templates. Pure functions over the project; the screen for them is in brandui.js.
//
// A brand kit is the user's own, kept in this browser and used across projects:
//   { name, colors: [main, dark, light], heading, body, logo: { corner, size, opacity } }  (the logo file is kept
//   separately). Templates add ordinary clips (pictures, titles, transitions, motion), so every exporter, the
//   server included, handles them with no special code.

import { addClip, addTextClip, addTrack, clipEnd, isFree, projectDuration, setTransition, topFreeVideoTrack } from './model.js';
import { fitRect, fillScale } from './compose.js';
import { applyMotion } from './keys.js';
import { FONTS, isRtl } from './text.js';

export const BRAND_DEFAULT = {
  name: '',
  colors: ['#ff8a3d', '#14171c', '#ffffff'],
  heading: 'Montserrat',
  body: 'Inter',
  logo: { corner: 'tr', size: 0.12, opacity: 0.9 },
};

const HEX = /^#[0-9a-f]{6}$/i;

/** A brand kit with every field present and sane (from storage, which may be old or hand-edited). */
export function cleanBrand(b) {
  const out = structuredClone(BRAND_DEFAULT);
  if (!b || typeof b !== 'object') return out;
  if (typeof b.name === 'string') out.name = b.name.slice(0, 80);
  if (Array.isArray(b.colors)) b.colors.slice(0, 3).forEach((c, i) => { if (HEX.test(c)) out.colors[i] = c; });
  const fonts = FONTS.map((f) => f.family);
  if (fonts.includes(b.heading)) out.heading = b.heading;
  if (fonts.includes(b.body)) out.body = b.body;
  if (b.logo && typeof b.logo === 'object') {
    if (['tl', 'tr', 'bl', 'br'].includes(b.logo.corner)) out.logo.corner = b.logo.corner;
    if (Number.isFinite(b.logo.size)) out.logo.size = Math.min(0.5, Math.max(0.03, b.logo.size));
    if (Number.isFinite(b.logo.opacity)) out.logo.opacity = Math.min(1, Math.max(0.1, b.logo.opacity));
  }
  return out;
}

/** Readable text colour on a background: dark or light from the kit, whichever stands out more. */
export function inkOn(bg, brand) {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const [, dark, light] = brand.colors;
  return contrast(bg, light) >= contrast(bg, dark) ? light : dark;
}

/** Title styles in the kit's fonts and colours. role: 'title' | 'subtitle' | 'lower' | 'quote' | 'cta'. */
export function brandStyle(brand, role) {
  const [main, dark, light] = brand.colors;
  if (role === 'title') return { font: brand.heading, size: 96, weight: 700, color: light, shadow: 0.5 };
  if (role === 'subtitle') return { font: brand.body, size: 44, weight: 400, color: light, shadow: 0.4 };
  if (role === 'lower') return { font: brand.body, size: 40, weight: 700, align: 'left', color: inkOn(main, brand), boxColor: main, boxOpacity: 0.94, boxPadding: 0.5, maxWidth: 0.5 };
  if (role === 'quote') return { font: 'Playfair Display', size: 72, weight: 700, color: light, lineHeight: 1.25, maxWidth: 0.74 };
  if (role === 'cta') return { font: brand.body, size: 48, weight: 700, color: inkOn(main, brand), boxColor: main, boxOpacity: 1, boxPadding: 0.45 };
  return { font: brand.body, color: light };
}

/**
 * Put the kit's fonts and main colour on the titles and captions already in a project. Urdu and other
 * right-to-left text keeps its own font. Returns how many clips changed.
 */
export function applyBrand(p, brand) {
  let n = 0;
  for (const c of p.clips) {
    if (c.type !== 'text' && c.type !== 'captions') continue;
    const st = c.style || {};
    const rtl = c.type === 'text' ? isRtl(c.text) : (c.cues || []).some((q) => isRtl(q.text));
    const next = { ...st };
    if (!rtl) next.font = c.type === 'text' && (st.size || 72) >= 70 ? brand.heading : brand.body;
    if (c.type === 'captions') next.highlight = brand.colors[0];
    if ((st.boxOpacity || 0) >= 0.9) { next.boxColor = brand.colors[0]; next.color = inkOn(brand.colors[0], brand); }
    if (JSON.stringify(next) !== JSON.stringify(st)) { c.style = next; n += 1; }
  }
  return n;
}

/** Size and place a logo in a corner: { scale, x, y } for a clip of a picture w x h on a W x H frame. */
export function logoPlacement(brand, w, h, W, H) {
  const { corner, size } = brand.logo;
  const base = fitRect(w, h, W, H, { scale: 1, x: 0, y: 0 });
  const targetW = Math.max(8, size * W);
  const scale = targetW / base.w;
  const lw = base.w * scale; const lh = base.h * scale;
  const m = Math.round(Math.min(W, H) * 0.045);
  const x = Math.round((corner.endsWith('l') ? -1 : 1) * (W / 2 - m - lw / 2));
  const y = Math.round((corner.startsWith('t') ? -1 : 1) * (H / 2 - m - lh / 2));
  return { scale: Math.round(scale * 10000) / 10000, x, y };
}

/** Add the logo on its own top track for the whole video. Returns the clip. */
export function addLogoClip(p, mediaId, brand) {
  const m = p.media[mediaId];
  if (!m) return null;
  const end = Math.max(1, projectDuration(p));
  const track = addTrack(p, 'video');
  track.name = 'Logo';
  const clip = addClip(p, { mediaId, trackId: track.id, start: 0, length: end });
  if (!clip) return null;
  clip.out = end;                                   // pictures can be any length
  Object.assign(clip, logoPlacement(brand, m.width || 1, m.height || 1, p.settings.width, p.settings.height));
  clip.opacity = brand.logo.opacity;
  return clip;
}

// ---- templates ---------------------------------------------------------------------------------------------
export const TEMPLATES = {
  slideshow: { label: 'Photo slideshow', hint: 'Your pictures with gentle motion, dissolves, a title and music' },
  intro: { label: 'Intro', hint: 'A 4 second opening in your colours with your name' },
  outro: { label: 'Outro', hint: 'Thanks for watching, with a subscribe line and your logo' },
  lower: { label: 'Name tag', hint: 'Your name and role in the corner, at the playhead' },
  quote: { label: 'Quote card', hint: 'A big quote on your colour, ready for social posts' },
  vertical: { label: 'Vertical short', hint: 'Turns the video upright (9:16) and fills the frame' },
};

const MOTION_CYCLE = ['zoomIn', 'panRight', 'zoomOut', 'drift', 'panLeft'];

/**
 * Add a template to a project. ctx: { brand, at (seconds), pictures (media ids, in order), music (media id or
 * null), solid(hex) -> media id of a plain picture in that colour, logo (media id or null) }.
 * Returns { ids: new clip ids, at, message }.
 */
export function applyTemplate(p, kind, ctx) {
  const { brand } = ctx;
  const { width: W, height: H } = p.settings;
  const ids = [];
  const at = Math.max(0, ctx.at || 0);
  const title = (text, role, start, length, extra = {}) => {
    const c = addTextClip(p, { text, style: brandStyle(brand, role), start, length, animIn: 'rise', animOut: 'fade', ...extra });
    ids.push(c.id);
    return c;
  };
  const card = (hex, start, length) => {
    // a full-frame plain colour, on the bottom-most free video track
    const id = ctx.solid(hex);
    const tracks = p.tracks.filter((t) => t.kind === 'video' && !t.locked).reverse();
    let tr = tracks.find((t) => isFree(p, t.id, start, start + length));
    if (!tr) { tr = addTrack(p, 'video'); }
    const c = addClip(p, { mediaId: id, trackId: tr.id, start, length });
    c.out = length;
    c.scale = fillScale(p.media[id].width, p.media[id].height, W, H);
    ids.push(c.id);
    return c;
  };
  const logo = (start, length, scaleOfFrame, y) => {
    if (!ctx.logo || !p.media[ctx.logo]) return null;
    const m = p.media[ctx.logo];
    const tr = topFreeVideoTrack(p, start, start + length, 'Logo');
    const c = addClip(p, { mediaId: ctx.logo, trackId: tr.id, start, length });
    c.out = length;
    const base = fitRect(m.width || 1, m.height || 1, W, H, { scale: 1, x: 0, y: 0 });
    c.scale = Math.round(((scaleOfFrame * W) / base.w) * 10000) / 10000;
    c.y = Math.round(y * H);
    c.fadeIn = 0.4; c.fadeOut = 0.4;
    ids.push(c.id);
    return c;
  };
  const name = brand.name || 'Your name';

  if (kind === 'slideshow') {
    const pics = ctx.pictures || [];
    if (!pics.length) return { ids, at, message: 'Import a few pictures first, then pick Photo slideshow.' };
    const per = 4; const dis = 0.8;
    const tr = topFreeVideoTrack(p, at, at + per * pics.length, 'Slideshow');
    let t = at; let prev = null;
    pics.forEach((mid, i) => {
      const m = p.media[mid];
      const c = addClip(p, { mediaId: mid, trackId: tr.id, start: t, length: per });
      if (!c) return;
      c.out = c.in + per;
      c.scale = fillScale(m.width || W, m.height || H, W, H);
      applyMotion(c, MOTION_CYCLE[i % MOTION_CYCLE.length], W);
      if (prev) setTransition(p, c.id, 'fade', dis);
      ids.push(c.id);
      prev = c;
      t = clipEnd(c);
    });
    title(name === 'Your name' ? 'Our story' : name, 'title', at, Math.min(3.5, per));
    const total = t - at;
    if (ctx.music && p.media[ctx.music]) {
      const mus = addClip(p, { mediaId: ctx.music, start: at, length: total });
      if (mus) {
        mus.out = Math.min(mus.out, mus.in + total);
        mus.audioFadeIn = 1; mus.audioFadeOut = 2.5;
        mus.duck = { on: true, amount: 14 };
        ids.push(mus.id);
      }
    }
    return { ids, at, message: `Slideshow of ${pics.length} picture${pics.length === 1 ? '' : 's'} added.` };
  }
  if (kind === 'intro') {
    const len = 4;
    card(brand.colors[1], at, len);
    logo(at, len, 0.14, -0.16);
    title(name === 'Your name' ? 'Your title' : name, 'title', at + 0.2, len - 0.4, { y: Math.round(H * (ctx.logo ? 0.08 : 0)) });
    return { ids, at, message: 'Intro added. Type your title on the right.' };
  }
  if (kind === 'outro') {
    const len = 5;
    card(brand.colors[1], at, len);
    logo(at, len, 0.12, -0.22);
    title('Thanks for watching', 'title', at + 0.2, len - 0.4, { y: Math.round(-H * 0.02) });
    title('Subscribe for more', 'cta', at + 0.8, len - 1, { y: Math.round(H * 0.16), animIn: 'pop' });
    return { ids, at, message: 'Outro added.' };
  }
  if (kind === 'lower') {
    title(`${name}\nYour role`, 'lower', at, 5, { x: Math.round(-0.3 * W), y: Math.round(0.34 * H) });
    return { ids, at, message: 'Name tag added. Type the name and role on the right.' };
  }
  if (kind === 'quote') {
    const len = 6;
    card(brand.colors[0], at, len);
    const q = title('“Make it simple, but significant.”', 'quote', at + 0.2, len - 0.4, { y: Math.round(-H * 0.04) });
    q.style.color = inkOn(brand.colors[0], brand);
    const by = title(name, 'subtitle', at + 0.6, len - 0.8, { y: Math.round(H * 0.2) });
    by.style.color = inkOn(brand.colors[0], brand);
    return { ids, at, message: 'Quote card added. Type your quote on the right.' };
  }
  if (kind === 'vertical') {
    const was = [W, H];
    p.settings.width = 1080; p.settings.height = 1920;
    for (const c of p.clips) {
      const m = p.media[c.mediaId];
      if (c.type || !m || m.kind === 'audio' || c.keys) continue;
      if (Math.abs(c.scale - 1) < 1e-6 && !c.x && !c.y) c.scale = Math.round(fillScale(m.width || was[0], m.height || was[1], 1080, 1920) * 10000) / 10000;
    }
    return { ids, at, message: 'The video is now upright (1080 × 1920) and your footage fills the frame. Drag it on the preview to choose what shows.' };
  }
  return { ids, at, message: '' };
}


// ---- a plain colour as a tiny PNG file (made here so it works the same everywhere, the server included) ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** PNG bytes of a w x h picture filled with one colour (stored, not compressed: it is tiny). */
export function solidPng(hex, w = 16, h = 9) {
  const n = parseInt(hex.slice(1), 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const raw = new Uint8Array(h * (1 + 3 * w));
  for (let y = 0; y < h; y++) { const o = y * (1 + 3 * w); raw[o] = 0; for (let x = 0; x < w; x++) raw.set(rgb, o + 1 + 3 * x); }
  // zlib wrapper around one stored deflate block
  let a = 1; let b = 0;
  for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  const z = new Uint8Array(2 + 5 + raw.length + 4);
  z.set([0x78, 0x01, 1, raw.length & 255, raw.length >> 8, ~raw.length & 255, (~raw.length >> 8) & 255]);
  z.set(raw, 7);
  const ad = ((b << 16) | a) >>> 0;
  z.set([ad >>> 24, (ad >>> 16) & 255, (ad >>> 8) & 255, ad & 255], 7 + raw.length);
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
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((s, x) => s + x.length, 0);
  const png = new Uint8Array(total);
  let o = 0;
  for (const x of parts) { png.set(x, o); o += x.length; }
  return png;
}
