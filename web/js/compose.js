// The frame painter: what any moment of the timeline looks like. The preview, the browser exporters and the
// server's ffmpeg filter graph (app/render.py) all follow these same rules, so preview and export match.
//
// Layout rule: a clip is fitted inside the frame keeping its shape ("contain"), then multiplied by clip.scale,
// centred, then moved by (clip.x, clip.y) pixels. Opacity multiplies. Higher video tracks cover lower ones.

import { clipEnd, clipLength, findTrack, trackKindFor, isGenerated, transitionOf, sourceTime, speedOf } from './model.js';
import { audible, trackVolume } from './audio.js';
import { clipAt } from './keys.js';
import { fxOf, hasFx, hasColor, applyColor, chromaKey, drawTransition } from './effects.js';
import { drawTextClip } from './text.js';
import { blendOf, cachedMask, applyMask, cropOf, maskOf } from './shape.js';

const EPS = 1e-6;

/** Where a source of size srcW x srcH lands in a W x H frame for this clip. */
export function fitRect(srcW, srcH, W, H, clip) {
  if (!(srcW > 0 && srcH > 0)) return { x: 0, y: 0, w: W, h: H };
  const base = Math.min(W / srcW, H / srcH);
  const s = base * (clip.scale ?? 1);
  const w = srcW * s;
  const h = srcH * s;
  return { x: (W - w) / 2 + (clip.x || 0), y: (H - h) / 2 + (clip.y || 0), w, h };
}

/** Scale that makes the source cover the whole frame (no bars), relative to the "contain" size. */
export function fillScale(srcW, srcH, W, H) {
  if (!(srcW > 0 && srcH > 0)) return 1;
  return Math.max(W / srcW, H / srcH) / Math.min(W / srcW, H / srcH);
}

/** Source time a clip shows at timeline time t, kept inside its file (before the start or past the end of the
 *  file the first or last frame holds, as in a transition's overlap). */
export function srcTimeAt(p, c, t) {
  const st = sourceTime(c, t);
  const m = p.media[c.mediaId];
  const max = m && m.kind === 'video' && m.duration > 0 ? m.duration - 0.001 : Infinity;
  return Math.max(0, Math.min(max, st));
}

/**
 * Visible picture clips at time t, bottom layer first. A clip inside a transition window comes back as one
 * layer { transition, a, b, progress } holding both clips.
 */
export function layersAt(p, t) {
  const videoTracks = p.tracks.filter((tr) => tr.kind === 'video');
  const out = [];
  for (let i = videoTracks.length - 1; i >= 0; i--) {   // last listed = bottom
    const tr = videoTracks[i];
    if (tr.hidden) continue;
    const clips = p.clips.filter((c) => c.trackId === tr.id);
    const used = new Set();
    const layers = [];
    for (const c of clips) {
      const x = c.transition ? transitionOf(p, c) : null;
      if (!x || t < x.t0 - EPS || t >= x.t1 - EPS) continue;
      const mk = (clip) => ({ clip, media: p.media[clip.mediaId], srcTime: srcTimeAt(p, clip, t), track: tr });
      layers.push({ clip: c, media: { kind: 'transition' }, transition: x.type, progress: (t - x.t0) / (x.t1 - x.t0),
        a: mk(x.a), b: mk(x.b), track: tr, start: x.a.start });
      used.add(x.a.id); used.add(x.b.id);
    }
    for (const c of clips) {
      if (used.has(c.id) || !(t >= c.start - EPS && t < clipEnd(c) - EPS)) continue;
      if (isGenerated(c)) { layers.push({ clip: c, media: { kind: c.type }, srcTime: c.in + (t - c.start), track: tr, start: c.start }); continue; }
      const media = p.media[c.mediaId];
      if (media && media.kind !== 'audio') layers.push({ clip: c, media, srcTime: srcTimeAt(p, c, t), track: tr, start: c.start, blend: blendOf(p, c) });
    }
    layers.sort((x, y) => x.start - y.start);
    out.push(...layers);
  }
  return out;
}

/** The plain media layers inside a list of layers (a transition counts as its two clips). */
export function mediaLayers(layers) {
  const out = [];
  for (const l of layers) {
    if (l.transition) out.push(l.a, l.b);
    else out.push(l);
  }
  return out;
}

const defaultCanvas = (w, h) => {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
};

/**
 * Paint the frame at time t. getSource(layer) returns something drawImage accepts (video element, image bitmap,
 * canvas, VideoFrame) with its pixel size as { source, width, height }, or null if not ready yet.
 * opts.pixelScale = canvas pixels per project pixel (the preview is smaller than the project);
 * opts.makeCanvas(w, h) makes scratch canvases (effects, transitions).
 */
export function drawFrame(ctx, p, t, getSource, opts = {}) {
  const { width: W, height: H, background } = p.settings;
  const k = opts.pixelScale || 1;
  const makeCanvas = opts.makeCanvas || defaultCanvas;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = background || '#000';
  ctx.fillRect(0, 0, W, H);
  let missing = 0;
  const boxes = {};
  for (const layer of layersAt(p, t)) {
    const c = layer.clip;
    if (layer.transition) {
      // each side on its own full-frame layer, then mixed like ffmpeg's xfade
      const fw = Math.max(1, Math.round(W * k)); const fh = Math.max(1, Math.round(H * k));
      const sides = [layer.a, layer.b].map((side) => {
        const cv = makeCanvas(fw, fh);
        const cx = cv.getContext('2d');
        cx.setTransform(k, 0, 0, k, 0, 0);
        const src = getSource(side);
        if (!src || !src.source) missing += 1;
        else boxes[side.clip.id] = drawMedia(cx, side, src, t, W, H, k, makeCanvas);
        return cv;
      });
      drawTransition(ctx, sides[0], sides[1], layer.transition, layer.progress, W, H, makeCanvas);
      continue;
    }
    if (isGenerated(c)) {
      const box = drawTextClip(ctx, c, t, W, H);
      if (box) boxes[c.id] = box;
      continue;
    }
    const src = getSource(layer);
    if (!src || !src.source) { missing += 1; continue; }
    boxes[c.id] = drawMedia(ctx, layer, src, t, W, H, k, makeCanvas);
  }
  ctx.restore();
  return { missing, boxes };
}

/** Draw one video or picture clip, with its effects. Returns where it landed (project pixels). */
export function drawMedia(ctx, layer, src, t, W, H, k = 1, makeCanvas = defaultCanvas) {
  const c = clipAt(layer.clip, t);                 // size, position, opacity and rotation at this moment
  const r = fitRect(src.width || layer.media.width, src.height || layer.media.height, W, H, c);
  const alpha = Math.max(0, Math.min(1, (c.opacity ?? 1) * fadeAlpha(c, t)));
  if (alpha <= 0) return r;
  let image = src.source;
  let iw = src.width || layer.media.width || r.w; let ih = src.height || layer.media.height || r.h;
  const fx = fxOf(c);
  const mask = maskOf(c);
  if (mask || (hasFx(c) && (hasColor(fx) || (fx.key && fx.key.on)))) {
    // effects and masks work on the pixels at the size they will be shown, as the server's filters do after scaling
    const pw = Math.max(1, Math.min(4096, Math.round(r.w * k))); const ph = Math.max(1, Math.min(4096, Math.round(r.h * k)));
    const cv = makeCanvas(pw, ph);
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(src.source, 0, 0, pw, ph);
    const img = cx.getImageData(0, 0, pw, ph);
    if (fx.key && fx.key.on) chromaKey(img.data, pw, ph, fx.key);
    if (hasColor(fx)) applyColor(img.data, fx);
    if (mask) applyMask(img.data, cachedMask(mask, pw, ph));
    cx.putImageData(img, 0, 0);
    image = cv; iw = pw; ih = ph;
  }
  // a crop hides the picture's edges and leaves the rest exactly where it was
  const cr = cropOf(c);
  const draw = (x, y) => {
    if (!cr) { ctx.drawImage(image, x, y, r.w, r.h); return; }
    ctx.drawImage(image, sx, sy, sw, sh, x + dx, y + dy, dw, dh);
  };
  const { l = 0, t: ct = 0, r: cr2 = 0, b = 0 } = cr || {};
  const sx = l * iw; const sy = ct * ih; const sw = iw * (1 - l - cr2); const sh = ih * (1 - ct - b);
  const dx = l * r.w; const dy = ct * r.h; const dw = r.w * (1 - l - cr2); const dh = r.h * (1 - ct - b);
  ctx.save();
  ctx.globalAlpha = alpha;
  if (layer.blend && layer.blend !== 'normal') ctx.globalCompositeOperation = layer.blend;
  if (fx.blur > 0 && 'filter' in ctx) ctx.filter = `blur(${(fx.blur * k).toFixed(2)}px)`;
  if (c.rotation) {
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    ctx.rotate((c.rotation * Math.PI) / 180);
    draw(-r.w / 2, -r.h / 2);
  } else draw(r.x, r.y);
  ctx.restore();
  return r;
}

/** Fade in / fade out multiplier for a clip at time t (linear, like the server's fade filter). */
export function fadeAlpha(c, t) {
  const local = t - c.start;
  const len = clipLength(c);
  let a = 1;
  if (c.fadeIn > 0 && local < c.fadeIn) a *= Math.max(0, local / c.fadeIn);
  if (c.fadeOut > 0 && len - local < c.fadeOut) a *= Math.max(0, (len - local) / c.fadeOut);
  return a;
}

/**
 * Every clip that makes sound, with where and how loud. Muted tracks, silent videos and pictures are left out.
 * volume already includes the track's volume; fadeIn / fadeOut are the sound fades in seconds.
 */
export function audioPlan(p) {
  const out = [];
  for (const c of p.clips) {
    if (!audible(p, c)) continue;
    out.push({ clipId: c.id, mediaId: c.mediaId, start: c.start, in: c.in, out: c.out,
      volume: c.volume * trackVolume(findTrack(p, c.trackId)),
      len: clipLength(c), speed: speedOf(c), reverse: Boolean(c.reverse), keepPitch: c.keepPitch !== false,
      fadeIn: Math.min(c.audioFadeIn || 0, clipLength(c)), fadeOut: Math.min(c.audioFadeOut || 0, clipLength(c)),
      denoise: Math.max(0, Math.min(100, c.clean?.denoise || 0)), eq: c.clean?.eq || 'none' });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * For export: the source timestamps each visible clip needs, one per output frame it is on screen. Lets the
 * exporter decode each clip once, in order.
 */
export function frameSchedule(p, fps, duration) {
  const frames = Math.max(1, Math.round(duration * fps));
  const byClip = new Map();
  for (let i = 0; i < frames; i++) {
    const t = i / fps;
    for (const l of mediaLayers(layersAt(p, t))) {
      if (!l.media || l.media.kind !== 'video') continue;
      if (!byClip.has(l.clip.id)) byClip.set(l.clip.id, []);
      byClip.get(l.clip.id).push(l.srcTime);
    }
  }
  return { frames, byClip };
}

/** Is a clip's media the right kind for its track (a quick sanity check for drag and drop). */
export function fits(p, mediaKind, trackId) {
  const tr = findTrack(p, trackId);
  return Boolean(tr) && tr.kind === trackKindFor(mediaKind);
}
