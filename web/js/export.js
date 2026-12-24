// Export: three engines, fastest first.
//   'browser' : WebCodecs hardware encoder through Mediabunny (MP4, H.264 + AAC/Opus). Default.
//   'server'  : uploads the used files and renders with native ffmpeg on your server (long or heavy jobs).
//   'wasm'    : ffmpeg.wasm in the tab. Slow and memory hungry, but needs no WebCodecs and no server.
// The engine-picking and helper functions are pure so they can be tested without a browser.

import { timeStretch } from './stretch.js';
import { denoise, eqNodes, normalizeLoudness, LOUDNESS_TARGETS } from './clean.js';
import { audioPlan, drawFrame, frameSchedule, layersAt, mediaLayers } from './compose.js';
import { projectDuration, isGenerated, transitionOf } from './model.js';
import { drawTextClip, stillSpans, makeStyle, layoutText } from './text.js';

export const ENGINES = {
  browser: 'In this browser (fast)',
  server: 'On the server',
  wasm: 'Compatibility mode (slow)',
};

export const QUALITIES = { standard: 'Standard', high: 'High', max: 'Best' };

/** Choose the engine. caps = { webcodecs, server, wasm }, pref = 'auto' or an engine name. */
export function pickEngine(caps, pref = 'auto', { duration = 0, height = 1080 } = {}) {
  if (pref !== 'auto') {
    if (caps[pref]) return pref;
    throw new Error(`${ENGINES[pref] || pref} is not available here`);
  }
  // Long or 4K jobs are safer on the server when one is available: a tab can be closed or run out of memory.
  const heavy = duration > 20 * 60 || height > 1440;
  if (heavy && caps.server) return 'server';
  if (caps.webcodecs) return 'browser';
  if (caps.server) return 'server';
  if (caps.wasm) return 'wasm';
  throw new Error('No way to export here. Use a recent Chrome, Edge, Firefox or Safari, or turn on the server.');
}

/** Output size for a chosen height, keeping the project's shape and even numbers (encoders need them). */
export function outputSize(settings, maxHeight = null) {
  let { width: w, height: h } = settings;
  if (maxHeight && h > maxHeight) { w = (w * maxHeight) / h; h = maxHeight; }
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(w), height: even(h) };
}

/**
 * Ready-made output shapes. A preset whose shape differs from the project's puts the whole picture in the new
 * frame, either fitted with bars (background colour) or filling it with the edges cut off.
 */
export const EXPORT_PRESETS = {
  project: { label: 'Same as the project' },
  youtube: { label: 'YouTube, 1080p', width: 1920, height: 1080 },
  youtube4k: { label: 'YouTube, 4K', width: 3840, height: 2160 },
  vertical: { label: 'Shorts, Reels and TikTok', width: 1080, height: 1920 },
  square: { label: 'Instagram square', width: 1080, height: 1080 },
  portrait: { label: 'Instagram portrait', width: 1080, height: 1350 },
  small: { label: 'Small file for WhatsApp or email', width: 854, height: 480, quality: 'standard' },
};

export const even = (n) => Math.max(2, Math.floor(n / 2 + 0.5) * 2);

/**
 * Where the project's picture goes in an output frame of out.width x out.height. The project is drawn at
 * renderW x renderH (its own shape), then placed at (dx, dy): fitted inside with bars, or filling the frame with
 * its edges cut off (dx or dy negative). app/render.py's frame_layout() is the same formula.
 */
export function frameLayout(settings, out, fit = 'fit') {
  const W0 = settings.width; const H0 = settings.height;
  const OW = even(out.width); const OH = even(out.height);
  const s = fit === 'fill' ? Math.max(OW / W0, OH / H0) : Math.min(OW / W0, OH / H0);
  const renderH = even(H0 * s);
  const renderW = even((W0 * renderH) / H0);
  return { renderW, renderH, width: OW, height: OH, dx: Math.round((OW - renderW) / 2), dy: Math.round((OH - renderH) / 2),
    same: renderW === OW && renderH === OH };
}

/** True when a preset's shape differs from the project's, so fit or fill matters. */
export function shapeDiffers(settings, out) {
  return Math.abs(out.width / out.height - settings.width / settings.height) > 0.01;
}

/** A copy of the project scaled to the output size (positions are in project pixels). */
export function scaledProject(p, width, height) {
  const k = width / p.settings.width;
  if (Math.abs(k - 1) < 1e-9 && height === p.settings.height) return p;
  return {
    ...p,
    settings: { ...p.settings, width, height },
    clips: p.clips.map((c) => ({ ...c, x: c.x * k, y: c.y * k })),
  };
}

export const BITRATES = { standard: 0.07, high: 0.12, max: 0.2 };   // bits per pixel per frame
export function videoBitrate(width, height, fps, quality = 'high') {
  return Math.round(width * height * fps * (BITRATES[quality] || BITRATES.high));
}

/** 16-bit PCM WAV bytes from channel arrays (used to hand the mixed sound to ffmpeg.wasm). */
export function encodeWav(channels, sampleRate) {
  const n = channels.length ? channels[0].length : 0;
  const nc = Math.max(1, channels.length);
  const buf = new ArrayBuffer(44 + n * nc * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nc * 2, true);
  v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < nc; ch++) {
      const s = Math.max(-1, Math.min(1, channels[ch] ? channels[ch][i] : 0));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

/** ffmpeg.wasm arguments to join numbered JPEG frames and a WAV into an MP4. */
export function wasmArgs({ fps, quality = 'high', hasAudio = true, duration }) {
  const crf = { standard: '26', high: '22', max: '18' }[quality] || '22';
  const args = ['-framerate', String(fps), '-i', 'f%06d.jpg'];
  if (hasAudio) args.push('-i', 'mix.wav');
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', crf, '-pix_fmt', 'yuv420p');
  if (hasAudio) args.push('-c:a', 'aac', '-b:a', '160k');
  args.push('-t', duration.toFixed(3), '-movflags', '+faststart', 'out.mp4');
  return args;
}

export class Cancelled extends Error { constructor() { super('Export cancelled'); this.name = 'Cancelled'; } }
const check = (signal) => { if (signal && signal.aborted) throw new Cancelled(); };

// ---------------------------------------------------------------------------------------------
// Browser capability checks
// ---------------------------------------------------------------------------------------------
let mbPromise = null;
export function loadMediabunny() {
  if (!mbPromise) mbPromise = import('../vendor/mediabunny/mediabunny.min.mjs');
  return mbPromise;
}

export async function browserCaps(settings, serverInfo) {
  const caps = { webcodecs: false, server: Boolean(serverInfo && serverInfo.render), wasm: typeof WebAssembly === 'object' };
  if (typeof VideoEncoder === 'function' && typeof OffscreenCanvas === 'function') {
    try {
      const mb = await loadMediabunny();
      const { width, height } = outputSize(settings);
      caps.webcodecs = await mb.canEncodeVideo('avc', { width, height });
    } catch { caps.webcodecs = false; }
  }
  return caps;
}

// ---------------------------------------------------------------------------------------------
// Sound: mix every audio clip into one AudioBuffer with an OfflineAudioContext
// ---------------------------------------------------------------------------------------------
const RATE = 48000;

/** Join decoded pieces into one AudioBuffer that starts exactly at the clip's in point. */
function joinParts(ctx, parts, length) {
  const rate = parts[0].buffer.sampleRate;
  const channels = Math.max(...parts.map((p) => p.buffer.numberOfChannels));
  const frames = Math.max(1, Math.ceil(length * rate));
  const out = ctx.createBuffer(channels, frames, rate);
  for (const part of parts) {
    const at = Math.round(part.at * rate);
    for (let ch = 0; ch < channels; ch++) {
      const src = part.buffer.getChannelData(Math.min(ch, part.buffer.numberOfChannels - 1));
      const skip = Math.max(0, -at);
      const dst = out.getChannelData(ch);
      const n = Math.min(src.length - skip, frames - Math.max(0, at));
      if (n > 0) dst.set(src.subarray(skip, skip + n), Math.max(0, at));
    }
  }
  return out;
}

async function decodeClipAudio(mb, file, item, ctx) {
  const len = item.out - item.in;
  // Prefer Mediabunny: it decodes only the needed range, without loading the whole file into memory.
  try {
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('no decodable audio');
    const first = await track.getFirstTimestamp();
    const sink = new mb.AudioBufferSink(track);
    const parts = [];
    for await (const w of sink.buffers(first + item.in, first + item.out)) {
      parts.push({ buffer: w.buffer, at: w.timestamp - first - item.in });
    }
    if (!parts.length) throw new Error('no audio in range');
    return joinParts(ctx, parts, len);
  } catch {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    return joinParts(ctx, [{ buffer: buf, at: -item.in }], len);
  }
}

/**
 * Gain automation for one clip, as the server builds it: volume, then linear sound fades, then the dip under
 * speech (gain points in the clip's own time). Three gain nodes in a row multiply, like ffmpeg's filters do.
 */
export function gainSchedule(item, duck = null) {
  const len = item.len ?? item.out - item.in;
  const fade = [];
  if (item.fadeIn > 0) fade.push([0, 0], [item.fadeIn, 1]); else fade.push([0, 1]);
  if (item.fadeOut > 0) {
    const s = Math.max(0, len - item.fadeOut);
    if (s > fade[fade.length - 1][0]) fade.push([s, 1]); else fade[fade.length - 1] = [s, Math.min(1, fade[fade.length - 1][1])];
    fade.push([len, 0]);
  }
  return { volume: item.volume, fade, duck: duck && duck.length ? duck : null };
}

function automate(param, points, at) {
  param.setValueAtTime(points[0][1], at + points[0][0]);
  for (let i = 1; i < points.length; i++) param.linearRampToValueAtTime(points[i][1], at + points[i][0]);
}

/** Backwards and/or sped up with the pitch kept, as a new AudioBuffer (the same steps the server runs). */
export function shapeForSpeed(ctx, buf, item) {
  const speed = item.speed || 1;
  if (!item.reverse && (speed === 1 || item.keepPitch === false)) return buf;
  let ch = [];
  for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i).slice());
  if (item.reverse) ch.forEach((c) => c.reverse());
  if (speed !== 1 && item.keepPitch !== false) ch = timeStretch(ch, speed, buf.sampleRate);
  const out = ctx.createBuffer(ch.length, ch[0].length, buf.sampleRate);
  ch.forEach((c, i) => out.copyToChannel ? out.copyToChannel(c, i) : out.getChannelData(i).set(c));
  return out;
}

export async function mixAudio(project, getFile, duration, signal, ducks = new Map()) {
  const plan = audioPlan(project);
  if (!plan.length) return null;
  const mb = await loadMediabunny().catch(() => null);
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * RATE)), RATE);
  for (const item of plan) {
    check(signal);
    const file = await getFile(item.mediaId);
    if (!file) continue;
    let buf;
    try { buf = await decodeClipAudio(mb, file, item, ctx); } catch { continue; }   // no sound track: skip
    if (item.denoise > 0) buf = cleanBuffer(ctx, buf, item.denoise);
    buf = shapeForSpeed(ctx, buf, item);
    const sch = gainSchedule(item, ducks.get(item.clipId));
    const gain = ctx.createGain();
    gain.gain.value = sch.volume;
    gain.connect(ctx.destination);
    const fade = ctx.createGain();
    automate(fade.gain, sch.fade, item.start);
    fade.connect(gain);
    let head = fade;
    if (sch.duck) {
      const dip = ctx.createGain();
      automate(dip.gain, sch.duck, item.start);
      dip.connect(fade);
      head = dip;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (item.speed !== 1 && item.keepPitch === false) src.playbackRate.value = item.speed;   // like a tape: higher when faster
    const eq = eqNodes(ctx, item.eq);
    if (eq) { eq.last.connect(head); src.connect(eq.first); } else src.connect(head);
    src.start(item.start, 0, item.len ?? item.out - item.in);
  }
  const mixed = await ctx.startRendering();
  return levelMix(mixed, project.settings.loudness);
}

/** Background noise removed from a decoded clip's sound (the same buffer shape back). */
function cleanBuffer(ctx, buf, strength) {
  const ch = [];
  for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
  const out = denoise(ch, buf.sampleRate, strength);
  const b = ctx.createBuffer(out.length, out[0].length, buf.sampleRate);
  out.forEach((c, i) => (b.copyToChannel ? b.copyToChannel(c, i) : b.getChannelData(i).set(c)));
  return b;
}

/**
 * The finished mix turned to the project's loudness target (settings.loudness: 'web', 'podcast', 'broadcast'),
 * in place. The buffer gets .loudness = { measured, gainDb, target } so the export can say what it did.
 */
export function levelMix(buf, key) {
  const target = LOUDNESS_TARGETS[key]?.lufs;
  if (!buf || target == null) return buf;
  const ch = [];
  for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
  const r = normalizeLoudness(ch, buf.sampleRate, target);
  r.channels.forEach((c, i) => (buf.copyToChannel ? buf.copyToChannel(c, i) : buf.getChannelData(i).set(c)));
  buf.loudness = { measured: r.measured, gainDb: r.gainDb, target };
  return buf;
}

// ---------------------------------------------------------------------------------------------
// Engine 1: WebCodecs + Mediabunny
// ---------------------------------------------------------------------------------------------
async function openVideoSinks(mb, project, getFile, schedule) {
  const sinks = new Map();
  for (const [clipId, times] of schedule.byClip) {
    const clip = project.clips.find((c) => c.id === clipId);
    const file = await getFile(clip.mediaId);
    if (!file) continue;
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error(`This browser can't read the video "${project.media[clip.mediaId].name}". Try the server export.`);
    const first = await track.getFirstTimestamp();
    const sink = new mb.CanvasSink(track, { poolSize: 2 });
    const iter = sink.canvasesAtTimestamps(times.map((t) => t + first));
    sinks.set(clipId, { iter, last: null, width: track.displayWidth, height: track.displayHeight });
  }
  return sinks;
}

async function loadImages(project, getFile) {
  const images = new Map();
  for (const m of Object.values(project.media)) {
    if (m.kind !== 'image' || !project.clips.some((c) => c.mediaId === m.id)) continue;
    const file = await getFile(m.id);
    if (file) images.set(m.id, await createImageBitmap(file));
  }
  return images;
}

/**
 * Where each frame is drawn. With a frame layout, the project is drawn on its own canvas and then put into the
 * output frame (with bars, or cut to fill); otherwise straight onto the output canvas.
 */
function placer(background, L, canvas, ctx) {
  if (!L || L.same) return { ctx, finish() {} };
  const mk = (w, h) => (typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : new OffscreenCanvas(w, h));
  const inner = mk(L.renderW, L.renderH);
  const ictx = inner.getContext('2d', { alpha: false });
  return {
    ctx: ictx,
    finish() {
      ctx.fillStyle = background || '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(inner, L.dx, L.dy, L.renderW, L.renderH);
    },
  };
}

/**
 * Every frame of the project at `fps`, decoded with WebCodecs: yields { i, t, frames, draw(ctx) }, where draw
 * paints that moment onto a canvas the size of p.settings.
 */
export async function* paintedFrames(mb, p, getFile, fps, duration, signal) {
  const schedule = frameSchedule(p, fps, duration);
  const sinks = await openVideoSinks(mb, p, getFile, schedule);
  const images = await loadImages(p, getFile);
  try {
    for (let i = 0; i < schedule.frames; i++) {
      check(signal);
      const t = i / fps;
      // advance each video on screen at t (both sides of a transition) by one frame, in schedule order
      const current = new Map();
      for (const l of mediaLayers(layersAt(p, t))) {
        if (!l.media || l.media.kind !== 'video') continue;
        const s = sinks.get(l.clip.id);
        if (!s) continue;
        const next = await s.iter.next();
        if (!next.done && next.value) s.last = next.value;
        if (s.last) current.set(l.clip.id, { source: s.last.canvas, width: s.last.canvas.width, height: s.last.canvas.height });
      }
      const draw = (ctx) => drawFrame(ctx, p, t, (layer) => {
        if (layer.media.kind === 'image') {
          const b = images.get(layer.media.id);
          return b ? { source: b, width: b.width, height: b.height } : null;
        }
        return current.get(layer.clip.id) || null;
      });
      yield { i, t, frames: schedule.frames, draw };
    }
  } finally {
    for (const b of images.values()) b.close?.();
    for (const s of sinks.values()) s.iter.return?.();
  }
}

export async function exportBrowser(project, getFile, { quality = 'high', maxHeight = null, frame = null, onProgress = () => {}, signal, ducks } = {}) {
  const mb = await loadMediabunny();
  const duration = projectDuration(project);
  if (!(duration > 0)) throw new Error('The timeline is empty');
  const L = frame ? frameLayout(project.settings, frame, frame.fit) : null;
  const { width, height } = L ? { width: L.width, height: L.height } : outputSize(project.settings, maxHeight);
  const p = L ? scaledProject(project, L.renderW, L.renderH) : scaledProject(project, width, height);
  const fps = p.settings.fps;

  onProgress({ stage: 'Mixing sound', progress: 0 });
  const mixed = await mixAudio(p, getFile, duration, signal, ducks);
  check(signal);

  // a page canvas (not OffscreenCanvas) so titles use the page's loaded fonts
  const canvas = typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width, height }) : new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
  const video = new mb.CanvasSource(canvas, { codec: 'avc', bitrate: videoBitrate(width, height, fps, quality), keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps });
  let audio = null;
  if (mixed) {
    const codec = await mb.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: RATE });
    if (codec) { audio = new mb.AudioBufferSource({ codec, quality: mb.QUALITY_HIGH }); output.addAudioTrack(audio); }
  }
  await output.start();

  const place = placer(project.settings.background, L, canvas, ctx);
  const t0 = performance.now();
  try {
    for await (const f of paintedFrames(mb, p, getFile, fps, duration, signal)) {
      f.draw(place.ctx);
      place.finish();
      await video.add(f.t, 1 / fps);
      if (f.i % 5 === 0) {
        const done = (f.i + 1) / f.frames;
        const elapsed = (performance.now() - t0) / 1000;
        onProgress({ stage: 'Encoding video', progress: done, eta: done > 0.02 ? elapsed / done - elapsed : null });
      }
    }
    if (audio && mixed) {
      onProgress({ stage: 'Encoding sound', progress: 1 });
      await audio.add(mixed);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

// ---------------------------------------------------------------------------------------------
// Engine 2: the server (native ffmpeg). `api` is the small client in server.js.
// ---------------------------------------------------------------------------------------------
export async function exportServer(project, getFile, api, { quality = 'high', maxHeight = null, frame = null, kind = 'video', format = null, gif = null, onProgress = () => {}, signal, rasterize = rasterizeSpan, ducks = new Map() } = {}) {
  // Titles and captions go to the server as pictures drawn here, so they look exactly like the preview.
  if (project.clips.some(isGenerated)) {
    onProgress({ stage: 'Drawing titles and captions', progress: 0 });
    const flat = await flattenGenerated(project, rasterize);
    project = flat.project;
    const base = getFile;
    getFile = async (id) => flat.files.get(id) || base(id);
  }
  const used = [...new Set(project.clips.filter((c) => c.mediaId).map((c) => c.mediaId))];
  const remote = {};
  let n = 0;
  for (const id of used) {
    check(signal);
    const m = project.media[id];
    onProgress({ stage: `Uploading ${m.name}`, progress: n / used.length });
    if (m.serverId && (await api.hasMedia(m.serverId))) { remote[id] = m.serverId; n += 1; continue; }
    const file = await getFile(id);
    if (!file) throw new Error(`The file for "${m.name}" is missing. Import it again.`);
    const up = await api.uploadMedia(file, (f) => onProgress({ stage: `Uploading ${m.name}`, progress: (n + f) / used.length }), signal);
    m.serverId = up.id;
    remote[id] = up.id;
    n += 1;
  }
  // the dip under speech goes as gain points, so the server plays exactly the levels heard here
  if (ducks.size) project = { ...project, clips: project.clips.map((c) => (ducks.has(c.id) ? { ...c, duckPoints: ducks.get(c.id) } : c)) };
  const options = { quality, max_height: maxHeight };
  // even loudness: measure the mix here when every sound can be read in this browser, so the server applies the
  // same gain; otherwise the server measures it itself
  const level = project.settings.loudness && project.settings.loudness !== 'off' ? project.settings.loudness : null;
  if (level) {
    options.loudness = { target: level };
    const readable = audioPlan(project).every((it) => project.media[it.mediaId]?.playable !== false);
    if (readable && typeof OfflineAudioContext === 'function') {
      onProgress({ stage: 'Measuring loudness', progress: 0 });
      const mixed = await mixAudio(project, getFile, projectDuration(project), signal, ducks).catch(() => null);
      if (mixed?.loudness && Number.isFinite(mixed.loudness.gainDb)) options.loudness.gain_db = mixed.loudness.gainDb;
    }
  }
  if (frame) options.frame = frame;
  if (kind === 'gif') Object.assign(options, { kind, gif });
  if (kind === 'audio') Object.assign(options, { kind, format });
  const job = await api.startRender(project, remote, options);
  for (;;) {
    check(signal);
    const st = await api.renderStatus(job.id);
    if (st.status === 'done') break;
    if (st.status === 'error') throw new Error(st.message || 'The server could not render this project');
    if (st.status === 'cancelled') throw new Cancelled();
    onProgress({ stage: st.status === 'queued' ? 'Waiting for the server' : 'Rendering on the server', progress: st.progress || 0 });
    await sleep(1000, signal).catch(async (e) => { await api.cancelRender(job.id).catch(() => {}); throw e; });
  }
  onProgress({ stage: 'Downloading', progress: 1 });
  return api.downloadRender(job.id);
}

/**
 * Image clip settings that put a picture of size w x h exactly at box (x, y) in a W x H frame, using the
 * same fit-then-scale rule as every other clip.
 */
export function spriteClip(box, W, H) {
  const base = Math.min(W / box.w, H / box.h);
  return { scale: 1 / base, x: box.x + box.w / 2 - W / 2, y: box.y + box.h / 2 - H / 2 };
}

/** Expand a text box to hold strokes and shadows, keep it inside the frame and at least 32 px. */
export function spriteBox(box, px, W, H) {
  const m = Math.ceil(px * 0.35) + 2;
  let x0 = Math.floor(box.x - m); let y0 = Math.floor(box.y - m);
  let x1 = Math.ceil(box.x + box.w + m); let y1 = Math.ceil(box.y + box.h + m);
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
  if (x1 - x0 < 32) { const c = (x0 + x1) / 2; x0 = Math.max(0, Math.floor(c - 16)); x1 = Math.min(W, x0 + 32); }
  if (y1 - y0 < 32) { const c = (y0 + y1) / 2; y0 = Math.max(0, Math.floor(c - 16)); y1 = Math.min(H, y0 + 32); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Draw one still moment of a title or caption onto a transparent canvas and crop it. Browser only. */
export async function rasterizeSpan(project, clip, at) {
  const { width: W, height: H } = project.settings;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const still = { ...clip, animIn: 'none', animOut: 'none' };
  const drawn = drawTextClip(ctx, still, at, W, H);
  if (!drawn) return null;
  const L = layoutText(ctx, 'M', makeStyle(clip.style), W, H, { scale: clip.scale ?? 1 });
  const box = spriteBox(drawn, L.px, W, H);
  const out = document.createElement('canvas');
  out.width = box.w; out.height = box.h;
  out.getContext('2d').drawImage(c, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
  const blob = await new Promise((res) => out.toBlob(res, 'image/png'));
  return { blob, box, px: L.px };
}

/**
 * Replace titles and captions with picture clips, one per still moment (a caption cue, or each word when
 * word highlighting is on). render(project, clip, at) returns { blob, box, px } or null.
 * Animations become fades (and rise/sink become slides) that the server draws.
 */
export async function flattenGenerated(project, render) {
  const { width: W, height: H } = project.settings;
  const p = { ...project, media: { ...project.media }, clips: [] };
  const files = new Map();
  let n = 0;
  for (const clip of project.clips) {
    if (!isGenerated(clip)) {
      // send only the transitions that play here, so titles turned into pictures can't start one on the server
      if (clip.transition && !transitionOf(project, clip)) {
        const { transition, ...rest } = clip;
        p.clips.push(rest);
      } else p.clips.push(clip);
      continue;
    }
    const spans = stillSpans(clip);
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      const r = await render(project, clip, sp.at);
      if (!r) continue;
      n += 1;
      const id = `gen_${clip.id}_${n}`;
      const name = `${clip.type}-${n}.png`;
      const file = typeof File === 'function' ? new File([r.blob], name, { type: 'image/png' }) : Object.assign(r.blob, { name });
      files.set(id, file);
      p.media[id] = { id, name, kind: 'image', width: r.box.w, height: r.box.h, duration: null, hasAudio: false };
      const item = { id: `${clip.id}_${n}`, trackId: clip.trackId, mediaId: id, start: sp.t0, in: 0, out: sp.t1 - sp.t0,
        ...spriteClip(r.box, W, H), opacity: 1, volume: 0, fadeIn: 0, fadeOut: 0 };
      if (clip.type === 'text') {
        const d = Math.min(clip.animDur ?? 0.4, (sp.t1 - sp.t0) / 2);
        if (clip.animIn && clip.animIn !== 'none') item.fadeIn = d;
        if (clip.animOut && clip.animOut !== 'none') item.fadeOut = d;
        if (clip.animIn === 'rise') item.riseIn = Math.round(0.6 * r.px);
        if (clip.animOut === 'sink') item.sinkOut = Math.round(0.6 * r.px);
      }
      p.clips.push(item);
    }
  }
  return { project: p, files };
}

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Cancelled()); }, { once: true });
  });
}

// ---------------------------------------------------------------------------------------------
// Engine 3: ffmpeg.wasm. Frames are painted from <video> elements by seeking, so no WebCodecs is needed.
// ---------------------------------------------------------------------------------------------
export const WASM_MAX_SECONDS = 5 * 60;

async function seekedVideo(file) {
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.playsInline = true;
  v.src = URL.createObjectURL(file);
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('This browser cannot play one of the videos')); });
  return v;
}
function seek(v, t) {
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4) { res(); return; }
    v.onseeked = () => res();
    v.currentTime = t;
  });
}

export async function exportWasm(project, getFile, { quality = 'high', maxHeight = 720, frame = null, onProgress = () => {}, signal, ducks } = {}) {
  const duration = projectDuration(project);
  if (duration > WASM_MAX_SECONDS) throw new Error('Compatibility mode handles up to 5 minutes. Use the server export for longer videos.');
  onProgress({ stage: 'Loading ffmpeg.wasm (about 30 MB, once)', progress: 0 });
  let FFmpeg;
  try { ({ FFmpeg } = await import('../vendor/ffmpeg/ffmpeg/index.js')); } catch { throw new Error('Compatibility mode is not installed on this server (run scripts/fetch_ffmpeg_wasm.sh).'); }
  const ff = new FFmpeg();
  const base = new URL('../vendor/ffmpeg/core/', import.meta.url).href;
  await ff.load({ coreURL: `${base}ffmpeg-core.js`, wasmURL: `${base}ffmpeg-core.wasm` });
  const L = frame ? frameLayout(project.settings, frame, frame.fit) : null;
  const { width, height } = L ? { width: L.width, height: L.height } : outputSize(project.settings, maxHeight);
  const p = L ? scaledProject(project, L.renderW, L.renderH) : scaledProject(project, width, height);
  const fps = p.settings.fps;
  try {
    onProgress({ stage: 'Mixing sound', progress: 0 });
    const mixed = await mixAudio(p, getFile, duration, signal, ducks);
    if (mixed) await ff.writeFile('mix.wav', encodeWav([mixed.getChannelData(0), mixed.getChannelData(1)], mixed.sampleRate));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    const place = placer(project.settings.background, L, canvas, ctx);
    const videos = new Map();
    const images = await loadImages(p, getFile);
    const frames = Math.max(1, Math.round(duration * fps));
    for (let i = 0; i < frames; i++) {
      check(signal);
      const t = i / fps;
      const ready = new Map();
      for (const layer of mediaLayers(layersAt(p, t))) {
        if (!layer.media || layer.media.kind !== 'video') continue;
        if (!videos.has(layer.clip.id)) videos.set(layer.clip.id, await seekedVideo(await getFile(layer.media.id)));
        const v = videos.get(layer.clip.id);
        await seek(v, layer.srcTime);
        ready.set(layer.clip.id, { source: v, width: v.videoWidth, height: v.videoHeight });
      }
      drawFrame(place.ctx, p, t, (layer) => {
        if (layer.media.kind === 'image') { const b = images.get(layer.media.id); return b ? { source: b, width: b.width, height: b.height } : null; }
        return ready.get(layer.clip.id) || null;
      });
      place.finish();
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
      await ff.writeFile(`f${String(i + 1).padStart(6, '0')}.jpg`, new Uint8Array(await blob.arrayBuffer()));
      if (i % 5 === 0) onProgress({ stage: 'Drawing frames', progress: (i / frames) * 0.6 });
    }
    for (const v of videos.values()) URL.revokeObjectURL(v.src);
    ff.on('progress', ({ progress }) => onProgress({ stage: 'Encoding with ffmpeg.wasm', progress: 0.6 + 0.4 * Math.max(0, Math.min(1, progress)) }));
    const code = await ff.exec(wasmArgs({ fps, quality, hasAudio: Boolean(mixed), duration }));
    if (code !== 0) throw new Error('ffmpeg.wasm could not encode the video');
    const data = await ff.readFile('out.mp4');
    return new Blob([data.buffer], { type: 'video/mp4' });
  } finally {
    ff.terminate();
  }
}

export async function runExport(engine, project, getFile, api, opts) {
  const kind = opts.kind || 'video';
  if (kind !== 'video' && engine === 'server') return exportServer(project, getFile, api, opts);
  if (kind === 'gif') return exportGif(project, getFile, opts);
  if (kind === 'audio') return exportSound(project, getFile, opts);
  if (engine === 'browser') return exportBrowser(project, getFile, opts);
  if (engine === 'server') return exportServer(project, getFile, api, opts);
  if (engine === 'wasm') return exportWasm(project, getFile, opts);
  throw new Error(`Unknown export engine ${engine}`);
}

// ---------------------------------------------------------------------------------------------
// GIF, sound only and stills (in the browser; the server has its own versions in app/render.py)
// ---------------------------------------------------------------------------------------------
export const GIF_MAX_SECONDS = 60;

/** Output size for a GIF: `width` wide (never wider than the project), the project's shape, even numbers. */
export function gifSize(settings, width = 480) {
  const w = Math.min(width, settings.width);
  return { width: even(w), height: even((settings.height * w) / settings.width) };
}

export async function exportGif(project, getFile, { gif = {}, onProgress = () => {}, signal } = {}) {
  const duration = projectDuration(project);
  if (!(duration > 0)) throw new Error('The timeline is empty');
  if (duration > GIF_MAX_SECONDS) throw new Error(`GIFs can be up to ${GIF_MAX_SECONDS} seconds. Make a shorter video, or export an MP4.`);
  const mb = await loadMediabunny();
  const { GifWriter } = await import('./gif.js');
  const fps = Math.max(5, Math.min(25, gif.fps || 12));
  const { width, height } = gifSize(project.settings, gif.width || 480);
  const p = scaledProject(project, width, height);
  const canvas = typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width, height }) : new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const out = new GifWriter(width, height);
  for await (const f of paintedFrames(mb, { ...p, settings: { ...p.settings, fps } }, getFile, fps, duration, signal)) {
    f.draw(ctx);
    out.addFrame(ctx.getImageData(0, 0, width, height).data, f.i, fps);
    if (f.i % 3 === 0) onProgress({ stage: 'Making the GIF', progress: (f.i + 1) / f.frames });
  }
  return new Blob([out.finish()], { type: 'image/gif' });
}

/** The mixed sound only: M4A (AAC, small) or WAV (lossless). */
export async function exportSound(project, getFile, { format = 'm4a', onProgress = () => {}, signal, ducks } = {}) {
  const duration = projectDuration(project);
  if (!(duration > 0)) throw new Error('The timeline is empty');
  onProgress({ stage: 'Mixing sound', progress: 0.1 });
  const mixed = await mixAudio(project, getFile, duration, signal, ducks);
  if (!mixed) throw new Error('This project has no sound to export');
  check(signal);
  if (format === 'wav') return new Blob([encodeWav([mixed.getChannelData(0), mixed.getChannelData(1)], mixed.sampleRate)], { type: 'audio/wav' });
  const mb = await loadMediabunny();
  const codec = await mb.getFirstEncodableAudioCodec(['aac'], { numberOfChannels: 2, sampleRate: RATE });
  if (!codec) throw new Error('This browser can\'t make M4A files. Choose WAV, or use the server.');
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
  const audio = new mb.AudioBufferSource({ codec, quality: mb.QUALITY_HIGH });
  output.addAudioTrack(audio);
  await output.start();
  onProgress({ stage: 'Encoding sound', progress: 0.6 });
  await audio.add(mixed);
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'audio/mp4' });
}

export const STILL_PRESETS = {
  project: { label: 'Same as the project (PNG)', type: 'image/png' },
  youtube: { label: 'YouTube thumbnail (1280×720 JPG)', width: 1280, height: 720, type: 'image/jpeg', maxBytes: 2 * 1024 * 1024 },
  square: { label: 'Square, 1080×1080 (JPG)', width: 1080, height: 1080, type: 'image/jpeg' },
  vertical: { label: 'Vertical cover, 1080×1920 (JPG)', width: 1080, height: 1920, type: 'image/jpeg' },
};

/**
 * One frame at time t, from the original files at full size (not the preview's copies). Falls back to
 * `fallback()` (the preview's own frame) when this browser can't decode a video.
 */
export async function exportStill(project, getFile, t, { preset = 'project', fit = 'fill', fallback = null } = {}) {
  const pr = STILL_PRESETS[preset] || STILL_PRESETS.project;
  const out = pr.width ? { width: pr.width, height: pr.height, fit } : { width: project.settings.width, height: project.settings.height };
  const L = frameLayout(project.settings, out, out.fit);
  const p = scaledProject(project, L.renderW, L.renderH);
  const mk = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const inner = mk(L.renderW, L.renderH);
  let ok = true;
  const sources = new Map();
  try {
    const mb = await loadMediabunny();
    for (const l of mediaLayers(layersAt(p, t))) {
      if (!l.media || l.media.kind !== 'video') continue;
      const input = new mb.Input({ source: new mb.BlobSource(await getFile(l.media.id)), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) { ok = false; break; }
      const first = await track.getFirstTimestamp();
      const fr = await new mb.CanvasSink(track, { poolSize: 1 }).getCanvas(l.srcTime + first);
      if (fr) sources.set(l.clip.id, { source: fr.canvas, width: fr.canvas.width, height: fr.canvas.height });
    }
  } catch { ok = false; }
  if (!ok && fallback) {
    const blob = await fallback();
    const bmp = await createImageBitmap(blob);
    inner.getContext('2d').drawImage(bmp, 0, 0, L.renderW, L.renderH);
  } else {
    const images = await loadImages(p, getFile);
    drawFrame(inner.getContext('2d', { alpha: false }), p, t, (layer) => {
      if (layer.media.kind === 'image') { const b = images.get(layer.media.id); return b ? { source: b, width: b.width, height: b.height } : null; }
      return sources.get(layer.clip.id) || null;
    });
  }
  const canvas = mk(L.width, L.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = project.settings.background || '#000';
  ctx.fillRect(0, 0, L.width, L.height);
  ctx.drawImage(inner, L.dx, L.dy, L.renderW, L.renderH);
  // keep JPGs under the size a site accepts (YouTube: 2 MB) by lowering the quality step by step
  let q = 0.92; let blob;
  for (;;) {
    blob = await new Promise((res) => canvas.toBlob(res, pr.type, pr.type === 'image/jpeg' ? q : undefined));
    if (!pr.maxBytes || blob.size <= pr.maxBytes || q < 0.5) break;
    q -= 0.08;
  }
  return blob;
}
