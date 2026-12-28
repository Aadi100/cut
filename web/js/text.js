// Titles and captions: styles, layout, drawing on a canvas, and caption files (SRT, WebVTT).
// Everything here is shared by the preview, the browser exports and the server export (which receives the
// same drawings as pictures), so text looks identical everywhere. Urdu and Arabic are drawn right to left
// with the bundled Noto Nastaliq Urdu and Noto Naskh Arabic fonts.

export const FONTS = [
  { family: 'Inter', label: 'Inter', weights: [400, 700] },
  { family: 'Montserrat', label: 'Montserrat', weights: [400, 700] },
  { family: 'Playfair Display', label: 'Playfair Display', weights: [400, 700] },
  { family: 'Bebas Neue', label: 'Bebas Neue', weights: [400] },
  { family: 'Noto Nastaliq Urdu', label: 'Nastaliq (Urdu)', weights: [400, 700], rtl: true },
  { family: 'Noto Naskh Arabic', label: 'Naskh (Urdu, Arabic)', weights: [400, 700], rtl: true },
];

const BASE = {
  font: 'Inter', size: 72, weight: 700, color: '#ffffff', align: 'center', lineHeight: 1.2, letterSpacing: 0,
  caps: false, strokeColor: '#000000', strokeWidth: 0, shadow: 0, boxColor: '#000000', boxOpacity: 0,
  boxPadding: 0.35, maxWidth: 0.86, highlight: '#ffd23f',
};

export function makeStyle(over = {}) { return { ...BASE, ...over }; }

/** Title looks. Sizes are pixels on a 1080-pixel short side; they scale with the frame. */
export const TITLE_PRESETS = {
  title: { label: 'Title', text: 'Your title', style: { font: 'Montserrat', size: 96, weight: 700, shadow: 0.6 } },
  subtitle: { label: 'Subtitle', text: 'A short line under the title', style: { font: 'Inter', size: 46, weight: 400, shadow: 0.5 } },
  headline: { label: 'Headline', text: 'BIG NEWS', style: { font: 'Bebas Neue', size: 150, weight: 400, letterSpacing: 0.04, shadow: 0.4 } },
  cinematic: { label: 'Cinematic', text: 'Chapter One', style: { font: 'Playfair Display', size: 88, weight: 700, letterSpacing: 0.06 } },
  lower: { label: 'Lower third', text: 'Your name\nYour role', y: 0.34, x: -0.3,
    style: { font: 'Inter', size: 40, weight: 700, align: 'left', boxOpacity: 0.72, boxColor: '#101318', boxPadding: 0.5, maxWidth: 0.5 } },
  boxed: { label: 'Boxed', text: 'Swipe up for more', style: { font: 'Inter', size: 52, weight: 700, color: '#111111', boxColor: '#ffffff', boxOpacity: 1, boxPadding: 0.45 } },
  urdu: { label: 'Urdu title', text: 'خوش آمدید', style: { font: 'Noto Nastaliq Urdu', size: 84, weight: 700, lineHeight: 1.9, shadow: 0.6 } },
};

/** Caption looks. */
export const CAPTION_PRESETS = {
  clean: { label: 'Clean', style: { font: 'Inter', size: 50, weight: 700, strokeWidth: 0.14, shadow: 0.5 } },
  boxed: { label: 'Boxed', style: { font: 'Inter', size: 44, weight: 600, boxOpacity: 0.62, boxPadding: 0.32 } },
  punch: { label: 'Punchy', words: true, style: { font: 'Montserrat', size: 62, weight: 700, caps: true, strokeWidth: 0.16, shadow: 0.5, highlight: '#ffd23f' } },
  minimal: { label: 'Minimal', style: { font: 'Inter', size: 38, weight: 400, shadow: 0.8 } },
  single: { label: 'One word', words: true, mode: 'single', style: { font: 'Montserrat', size: 112, weight: 700, caps: true, strokeWidth: 0.16, shadow: 0.6, highlight: '#ffd23f' } },
  karaoke: { label: 'Karaoke', mode: 'karaoke', style: { font: 'Inter', size: 54, weight: 700, strokeWidth: 0.14, shadow: 0.5, highlight: '#4cc38a' } },
  urdu: { label: 'Urdu', style: { font: 'Noto Nastaliq Urdu', size: 46, weight: 400, lineHeight: 2.4, boxOpacity: 0.55, boxPadding: 0.3 } },
};

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** The AI's style names for captions, as editor looks. */
export const CAPTION_ALIASES = { bold: 'punch', one_word: 'single' };

export const isRtl = (s) => RTL_RE.test(s || '');

/** Pixel size of a style on a frame of W x H (sizes are designed for a 1080-pixel short side). */
export const unit = (W, H) => Math.min(W, H) / 1080;

export function fontString(style, px) {
  const fam = style.font.includes(' ') ? `"${style.font}"` : style.font;
  return `${style.weight} ${px}px ${fam}, "Noto Naskh Arabic", system-ui, sans-serif`;
}

/** Break text into lines that fit maxW (measured with ctx), keeping the user's own line breaks. */
export function wrapLines(ctx, text, maxW) {
  const width = (s) => ctx.measureText(s).width;
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = words[0];
    for (const w of words.slice(1)) {
      const next = `${line} ${w}`;
      if (width(next) <= maxW) line = next;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

/**
 * Lay out a block of text. Returns lines with their widths, the font size and the block's box (in frame
 * pixels, before animation). Position: the box is centred on the frame centre moved by (x, y).
 */
export function layoutText(ctx, text, style, W, H, { x = 0, y = 0, scale = 1 } = {}) {
  const px = Math.max(4, style.size * unit(W, H) * scale);
  ctx.font = fontString(style, px);
  const shown = style.caps ? String(text).toUpperCase() : String(text);
  // letter spacing: canvas measures it itself where supported (Chrome, Edge, Firefox, Safari 18+)
  const spacing = (style.letterSpacing || 0) * px;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
  const lines = wrapLines(ctx, shown, style.maxWidth * W);
  const widths = lines.map((l) => ctx.measureText(l).width);
  const lineH = px * style.lineHeight;
  const textW = Math.max(1, ...widths);
  const textH = lineH * lines.length;
  const pad = style.boxOpacity > 0 ? style.boxPadding * px : 0;
  const w = textW + pad * 2;
  const h = textH + pad * 2;
  return { px, lines, widths, lineH, pad, spacing, rtl: isRtl(shown),
    box: { x: (W - w) / 2 + x, y: (H - h) / 2 + y, w, h } };
}

/** Draw laid-out text. `highlight` = index range [from, to) of words to colour (for word-by-word captions). */
export function drawLayout(ctx, L, style, { alpha = 1, highlightWord = -1, keyWords = null, highlightUpTo = -1 } = {}) {
  const { box, px, pad, lineH } = L;
  ctx.save();
  ctx.globalAlpha *= alpha;
  if (style.boxOpacity > 0) {
    ctx.save();
    ctx.globalAlpha *= style.boxOpacity;
    ctx.fillStyle = style.boxColor;
    roundRect(ctx, box.x, box.y, box.w, box.h, Math.min(px * 0.28, box.h / 2));
    ctx.fill();
    ctx.restore();
  }
  ctx.font = fontString(style, px);
  ctx.textBaseline = 'middle';
  ctx.direction = L.rtl ? 'rtl' : 'ltr';
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${L.spacing}px`;
  const inner = box.w - pad * 2;
  let wordIndex = 0;
  L.lines.forEach((line, i) => {
    const lw = L.widths[i];
    let lx;
    // with direction rtl, fillText's x is the right edge when textAlign is 'start'; keep it simple: we place
    // each line by its left edge and draw with textAlign 'left'
    if (style.align === 'left') lx = L.rtl ? box.x + pad + inner - lw : box.x + pad;
    else if (style.align === 'right') lx = L.rtl ? box.x + pad : box.x + pad + inner - lw;
    else lx = box.x + pad + (inner - lw) / 2;
    const ly = box.y + pad + lineH * (i + 0.5);
    ctx.textAlign = 'left';
    if (L.rtl) { ctx.textAlign = 'right'; lx += lw; }
    const words = line.split(' ');
    const lineWords = words.length;
    const hit = highlightWord >= wordIndex && highlightWord < wordIndex + lineWords ? highlightWord - wordIndex : -1;
    // the colour of each word: the spoken word, then key words, then the rest
    const keyColor = style.keyColor || style.highlight;
    const colourOf = (k) => (k === hit || wordIndex + k <= highlightUpTo ? style.highlight : keyWords && keyWords.has(wordIndex + k) ? keyColor : null);
    const coloured = words.map((_, k) => colourOf(k));
    const anyColour = coloured.some(Boolean);
    if (style.shadow > 0) {
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${Math.min(0.9, 0.35 + style.shadow * 0.5)})`;
      ctx.shadowBlur = px * 0.18 * style.shadow;
      ctx.shadowOffsetY = px * 0.05 * style.shadow;
      ctx.fillStyle = style.color;
      ctx.fillText(line, lx, ly);
      ctx.restore();
    }
    if (style.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = style.strokeWidth * px;
      ctx.strokeStyle = style.strokeColor;
      ctx.strokeText(line, lx, ly);
    }
    ctx.fillStyle = style.color;
    if (!anyColour || L.rtl) {
      ctx.fillText(line, lx, ly);
      if (anyColour && L.rtl) {          // right to left: colour words by measuring from the right edge
        coloured.forEach((col, k) => {
          if (!col) return;
          const before = words.slice(0, k).join(' ');
          const offset = before ? ctx.measureText(`${before} `).width : 0;
          const ww = ctx.measureText(words[k]).width;
          ctx.save();
          ctx.beginPath();
          ctx.rect(lx - offset - ww, ly - lineH / 2, ww, lineH);
          ctx.clip();
          ctx.fillStyle = col;
          ctx.fillText(line, lx, ly);
          ctx.restore();
        });
      }
    } else {
      // left to right: draw word by word so the spoken word and key words can take their colours
      let cx = lx;
      words.forEach((w, k) => {
        ctx.fillStyle = coloured[k] || style.color;
        ctx.fillText(w, cx, ly);
        cx += ctx.measureText(`${w} `).width;
      });
    }
    wordIndex += lineWords;
  });
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// ---- animation -------------------------------------------------------------------------------
export const ANIMS_IN = { none: 'None', fade: 'Fade in', rise: 'Rise', pop: 'Pop' };
export const ANIMS_OUT = { none: 'None', fade: 'Fade out', sink: 'Sink' };
const ease = (p) => 1 - (1 - p) ** 3;

/** How an animated clip looks at local time `lt` of `len`: { alpha, dy (fraction of size), scale }. */
export function animState(clip, lt, len) {
  const d = Math.max(0.05, Math.min(clip.animDur ?? 0.4, len / 2));
  let alpha = 1; let dy = 0; let k = 1;
  const pin = Math.min(1, Math.max(0, lt / d));
  const pout = Math.min(1, Math.max(0, (len - lt) / d));
  const ain = clip.animIn || 'none';
  const aout = clip.animOut || 'none';
  // opacity changes in a straight line (as the server's fade filter does); movement eases out
  if (ain !== 'none' && pin < 1) {
    alpha *= pin;
    if (ain === 'rise') dy += (1 - ease(pin)) * 0.6;
    if (ain === 'pop') k *= 0.6 + 0.4 * ease(pin) + Math.sin(pin * Math.PI) * 0.08;
  }
  if (aout !== 'none' && pout < 1) {
    alpha *= pout;
    if (aout === 'sink') dy += (1 - ease(pout)) * 0.6;
  }
  return { alpha, dy, scale: k };
}

// ---- captions ----------------------------------------------------------------------------------
/** The cue shown at source time st, or null. Cues are sorted by start. */
export function cueAt(cues, st) {
  let lo = 0; let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= st) lo = mid + 1; else hi = mid - 1;
  }
  const c = cues[hi];
  return c && st < c.end ? c : null;
}

/** Index of the word being spoken in a cue at time st (-1 when the cue has no word timings). */
export function wordAt(cue, st) {
  if (!cue.words || !cue.words.length) return -1;
  let idx = -1;
  cue.words.forEach((w, i) => { if (st >= w.start) idx = i; });
  return idx;
}

/** Draw a text or captions clip at timeline time t. Returns the drawn box, or null if nothing shows. */
export function drawTextClip(ctx, clip, t, W, H) {
  const local = t - clip.start;
  const len = clip.out - clip.in;
  const style = makeStyle(clip.style);
  let text = clip.text;
  let hw = -1;
  let upTo = -1;
  let keys = null;
  if (clip.type === 'captions') {
    const st = clip.in + local;
    const cue = cueAt(clip.cues || [], st);
    if (!cue) return null;
    text = cue.text;
    if (clip.wordHighlight) hw = wordAt(cue, st);
    if (cue.keys && cue.keys.length) keys = new Set(cue.keys);
    if (clip.wordMode && cue.words && cue.words.length) {
      const wi = Math.max(0, wordAt(cue, st));
      if (clip.wordMode === 'single') {
        text = String(cue.words[wi]?.text || '').trim();
        keys = keys && keys.has(wi) ? new Set([0]) : null;
        hw = clip.wordHighlight ? 0 : -1;
      } else if (clip.wordMode === 'karaoke') { upTo = wi; hw = -1; }
    }
  }
  if (!text) return null;
  const a = clip.type === 'text' ? animState(clip, local, len) : { alpha: 1, dy: 0, scale: 1 };
  const L = layoutText(ctx, text, style, W, H, { x: clip.x || 0, y: clip.y || 0, scale: (clip.scale ?? 1) * a.scale });
  if (a.dy) L.box.y += a.dy * L.px;
  drawLayout(ctx, L, style, { alpha: (clip.opacity ?? 1) * a.alpha, highlightWord: hw, keyWords: keys, highlightUpTo: upTo });
  return L.box;
}

/** Time spans in which a text or captions clip looks the same (ignoring animation). Used to make server pictures. */
export function stillSpans(clip) {
  const len = clip.out - clip.in;
  if (clip.type === 'text') return [{ t0: clip.start, t1: clip.start + len, at: clip.start + len / 2 }];
  const spans = [];
  for (const cue of clip.cues || []) {
    const a = Math.max(cue.start, clip.in);
    const b = Math.min(cue.end, clip.out);
    if (b <= a) continue;
    const parts = (clip.wordHighlight || clip.wordMode) && cue.words && cue.words.length ? wordParts(cue, a, b) : [[a, b]];
    for (const [s, e] of parts) {
      if (e - s < 1e-3) continue;
      spans.push({ t0: clip.start + (s - clip.in), t1: clip.start + (e - clip.in), at: clip.start + ((s + e) / 2 - clip.in) });
    }
  }
  return spans;
}

function wordParts(cue, a, b) {
  const cuts = [a, ...cue.words.map((w) => w.start).filter((s) => s > a && s < b), b];
  const out = [];
  for (let i = 0; i < cuts.length - 1; i++) out.push([cuts[i], cuts[i + 1]]);
  return out;
}

// ---- caption files -------------------------------------------------------------------------------
function stamp(t, sep) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000); const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60; const r = ms % 1000;
  const p = (n, k = 2) => String(n).padStart(k, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVtt(cues) {
  return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
}

function parseStamp(s) {
  const m = s.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/);
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] || '0').padEnd(3, '0')) / 1000;
}

/** Read SRT or WebVTT text into cues (tags like <i> are removed). */
export function parseCaptions(text) {
  const cues = [];
  const blocks = String(text).replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = parseStamp(a); const end = parseStamp(b);
    const body = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && body) cues.push({ start, end, text: body });
  }
  return cues.sort((x, y) => x.start - y.start).map((c, k) => ({ id: `q${k + 1}`, ...c }));
}

/**
 * Turn transcript segments (with optional word timings) into caption cues.
 * mode 'short': a few words per cue, like social-video captions; 'sentence': up to two lines per cue.
 */
export function makeCues(segments, { mode = 'short', maxChars = mode === 'short' ? 24 : 84, minGap = 0.04 } = {}) {
  const cues = [];
  for (const seg of segments) {
    const words = seg.words && seg.words.length ? seg.words.map((w) => ({ ...w, text: String(w.text).trim() })).filter((w) => w.text)
      : estimateWords(seg);
    let cur = [];
    const flush = () => {
      if (!cur.length) return;
      cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(' '), words: cur });
      cur = [];
    };
    for (const w of words) {
      const len = cur.map((x) => x.text).join(' ').length + (cur.length ? 1 : 0) + w.text.length;
      if (cur.length && len > maxChars) flush();
      cur.push(w);
      if (/[.!?؟۔]$/.test(w.text) && mode === 'short') flush();
    }
    flush();
  }
  // no overlaps, small gap between cues
  for (let i = 0; i < cues.length - 1; i++) if (cues[i].end > cues[i + 1].start - minGap) cues[i].end = Math.max(cues[i].start + 0.2, cues[i + 1].start - minGap);
  return cues.map((c, k) => ({ id: `q${k + 1}`, ...c }));
}

/** Spread a segment's words over its time by length when the speech engine gave no word timings. */
export function estimateWords(seg) {
  const parts = String(seg.text).split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, w) => n + w.length + 1, 0) || 1;
  let t = seg.start;
  const span = seg.end - seg.start;
  return parts.map((w) => {
    const d = span * ((w.length + 1) / total);
    const out = { start: t, end: t + d, text: w };
    t += d;
    return out;
  });
}

/**
 * Place a source file's transcript on the timeline for one clip of that file: keeps what the clip shows
 * (between its in and out points) and shifts it to where the clip sits.
 */
export function segmentsForClip(segments, clip) {
  const shift = clip.start - clip.in;
  const out = [];
  for (const s of segments) {
    const words = (s.words || []).filter((w) => w.end > clip.in && w.start < clip.out)
      .map((w) => ({ text: w.text, start: Math.max(w.start, clip.in) + shift, end: Math.min(w.end, clip.out) + shift }));
    if (s.words && s.words.length) {
      if (words.length) out.push({ start: words[0].start, end: words[words.length - 1].end, text: words.map((w) => w.text).join(' '), words });
      continue;
    }
    if (s.end <= clip.in || s.start >= clip.out) continue;
    out.push({ start: Math.max(s.start, clip.in) + shift, end: Math.min(s.end, clip.out) + shift, text: s.text });
  }
  return out;
}

// ---- key words in captions -----------------------------------------------------------------------
const bare = (w) => String(w).toLowerCase().normalize('NFKC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * Mark the key words in a captions clip's lines (they're drawn in the key colour). `words` are words or short
 * phrases; matching ignores case and punctuation. Returns how many words were marked.
 */
export function markKeyWords(clip, words, { color = null } = {}) {
  const phrases = [...new Set(words.map((w) => String(w).split(/\s+/).map(bare).filter(Boolean)).filter((x) => x.length).map((x) => x.join(' ')))]
    .map((x) => x.split(' '));
  let n = 0;
  for (const cue of clip.cues || []) {
    const ws = String(cue.text).split(/\s+/).filter(Boolean).map(bare);
    const keys = new Set();
    for (const ph of phrases) {
      for (let i = 0; i + ph.length <= ws.length; i++) {
        if (ph.every((p, j) => ws[i + j] === p)) for (let j = 0; j < ph.length; j++) keys.add(i + j);
      }
    }
    if (keys.size) { cue.keys = [...keys].sort((a, b) => a - b); n += keys.size; } else delete cue.keys;
  }
  if (color) clip.style = { ...clip.style, keyColor: color };
  const list = phrases.map((x) => x.join(' '));
  if (list.length) clip.keyWords = list; else delete clip.keyWords;
  return n;
}
