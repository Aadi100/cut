// Imported files: reading their details, making a thumbnail, and keeping them on the user's own disk
// (Origin Private File System) so a page reload doesn't lose them. Nothing is uploaded unless the user
// chooses the server export.

import { loadMediabunny } from './export.js';
import { packPeaks, peakBuilder, unpackPeaks } from './audio.js';

export function kindOf(file) {
  const t = (file.type || '').toLowerCase();
  const n = (file.name || '').toLowerCase();
  if (t.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|3gp|ogv)$/.test(n)) return 'video';
  if (t.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/.test(n)) return 'audio';
  if (t.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/.test(n)) return 'image';
  return null;
}

function once(el, ok, bad = 'error') {
  return new Promise((res, rej) => {
    const a = () => { cleanup(); res(); };
    const b = () => { cleanup(); rej(new Error('unreadable')); };
    const cleanup = () => { el.removeEventListener(ok, a); el.removeEventListener(bad, b); };
    el.addEventListener(ok, a); el.addEventListener(bad, b);
  });
}

function thumb(source, w, h) {
  const c = document.createElement('canvas');
  const tw = 160; const th = 90;
  c.width = tw; c.height = th;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0b0c0f'; ctx.fillRect(0, 0, tw, th);
  const s = Math.min(tw / w, th / h);
  ctx.drawImage(source, (tw - w * s) / 2, (th - h * s) / 2, w * s, h * s);
  return c.toDataURL('image/jpeg', 0.7);
}

/** Read what we need to know about a file. Throws a friendly error if the browser can't use it. */
export async function probe(file) {
  const kind = kindOf(file);
  if (!kind) throw new Error(`"${file.name}" is not a video, picture or sound file`);
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'image') {
      const bmp = await createImageBitmap(file);
      const info = { kind, width: bmp.width, height: bmp.height, duration: null, hasAudio: false, poster: thumb(bmp, bmp.width, bmp.height) };
      bmp.close?.();
      return info;
    }
    if (kind === 'audio') {
      const a = new Audio();
      a.preload = 'metadata'; a.src = url;
      await once(a, 'loadedmetadata').catch(() => { throw new Error(`This browser can't play "${file.name}"`); });
      return { kind, duration: a.duration, width: 0, height: 0, hasAudio: true, poster: null };
    }
    const v = document.createElement('video');
    v.preload = 'auto'; v.muted = true; v.playsInline = true; v.src = url;
    await once(v, 'loadeddata').catch(() => {
      throw new Error(`This browser can't play "${file.name}". Common causes: HEVC from some phones, ProRes, AVI. Convert it to H.264 MP4, or use Chrome or Edge.`);
    });
    const info = { kind, duration: v.duration, width: v.videoWidth, height: v.videoHeight, hasAudio: true, poster: null };
    // Does it have a sound track? Mediabunny can tell; fall back to "yes" (mixing a silent track is harmless).
    try {
      const mb = await loadMediabunny();
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      info.hasAudio = Boolean(await input.getPrimaryAudioTrack());
      if (!Number.isFinite(info.duration)) info.duration = await input.computeDuration();
    } catch { /* keep defaults */ }
    if (!Number.isFinite(info.duration) || info.duration <= 0) throw new Error(`Couldn't read the length of "${file.name}"`);
    v.currentTime = Math.min(1, info.duration / 3);
    await once(v, 'seeked').catch(() => {});
    info.poster = thumb(v, v.videoWidth, v.videoHeight);
    return info;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Waveform data for a sound or video file ({ rate, duration, peak, rms }), or null if it has no readable sound.
 * Decodes in pieces with Mediabunny, so a long file never sits in memory whole.
 */
export async function computePeaks(file, onProgress = () => {}) {
  try {
    const mb = await loadMediabunny();
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    if (await track.canDecode()) {
      const total = await input.computeDuration().catch(() => 0);
      const first = await track.getFirstTimestamp();
      const sink = new mb.AudioBufferSink(track);
      let b = null;
      for await (const w of sink.buffers()) {
        const buf = w.buffer;
        if (!b) b = peakBuilder(buf.sampleRate);
        const ch = [];
        for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
        b.add(ch);
        if (total) onProgress(Math.min(1, (w.timestamp - first) / total));
      }
      if (b) return b.finish();
    }
  } catch { /* fall back below */ }
  try {
    const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Ctx || file.size > 300e6) return null;
    const ctx = new Ctx(1, 1, 44100);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const b = peakBuilder(buf.sampleRate);
    const ch = [];
    for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
    b.add(ch);
    return b.finish();
  } catch { return null; }
}

/** Is this video heavy to edit in a browser tab? (bigger than 1080p, or a very large file) */
export function isHeavy(m) {
  if (!m || m.kind !== 'video') return false;
  return Math.min(m.width || 0, m.height || 0) > 1080 || (m.size || 0) > 1.5e9;
}

/**
 * Make a light editing copy in the browser with Mediabunny: short side at most 720 px, H.264 + AAC, written
 * straight to disk when a writable file is given (so a big file never sits in memory). Returns the copy's
 * { width, height } or throws.
 */
export async function makeBrowserCopy(file, writable, onProgress = () => {}, signal) {
  const mb = await loadMediabunny();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt) throw new Error('This file has no picture to copy');
  const w = vt.displayWidth; const h = vt.displayHeight;
  const k = Math.min(1, 720 / Math.max(1, Math.min(w, h)));
  const ow = Math.max(2, Math.round((w * k) / 2) * 2); const oh = Math.max(2, Math.round((h * k) / 2) * 2);
  const target = writable ? new mb.StreamTarget(writable, { chunked: true }) : new mb.BufferTarget();
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }), target });
  const conversion = await mb.Conversion.init({
    input, output,
    video: { width: ow, height: oh, fit: 'fill', codec: 'avc', bitrate: mb.QUALITY_MEDIUM, keyFrameInterval: 0.5, forceTranscode: true },
    audio: { codec: 'aac', bitrate: 128e3 },
  });
  if (!conversion.isValid) throw new Error('This browser can’t make a copy of that file');
  conversion.onProgress = (p) => onProgress(p);
  if (signal) signal.addEventListener('abort', () => conversion.cancel?.());
  await conversion.execute();
  return { width: ow, height: oh, buffer: writable ? null : target.buffer };
}

/** Keeps File objects by media id, mirrored to the Origin Private File System when the browser has it. */
export class MediaStore {
  constructor() {
    this.files = new Map();
    this.urls = new Map();
    this.dir = null;
  }

  async init() {
    try {
      if (navigator.storage?.getDirectory) {
        const root = await navigator.storage.getDirectory();
        this.dir = await root.getDirectoryHandle('radixyn-cut-media', { create: true });
        navigator.storage.persist?.().catch(() => {});
      }
    } catch { this.dir = null; }
    return Boolean(this.dir);
  }

  async put(id, file) {
    this.files.set(id, file);
    if (!this.dir) return;
    try {
      const fh = await this.dir.getFileHandle(id, { create: true });
      const w = await fh.createWritable();
      await file.stream().pipeTo(w);
    } catch (e) { console.warn('Could not keep a copy on disk', e); }
  }

  async get(id) {
    if (this.files.has(id)) return this.files.get(id);
    if (!this.dir) return null;
    try {
      const fh = await this.dir.getFileHandle(id);
      const f = await fh.getFile();
      if (!f.size) return null;
      this.files.set(id, f);
      return f;
    } catch { return null; }
  }

  async url(id) {
    if (this.urls.has(id)) return this.urls.get(id);
    const f = await this.get(id);
    if (!f) return null;
    const u = URL.createObjectURL(f);
    this.urls.set(id, u);
    return u;
  }

  async remove(id) {
    if (this.dir) await this.dir.removeEntry(`${id}.peaks`).catch(() => {});
    await this.removeCopy(id);
    this.files.delete(id);
    const u = this.urls.get(id);
    if (u) URL.revokeObjectURL(u);
    this.urls.delete(id);
    if (this.dir) await this.dir.removeEntry(id).catch(() => {});
  }

  /** Editing copies kept beside the file (named <id>.copy.mp4). */
  async copyWritable(id) {
    if (!this.dir) return null;
    const fh = await this.dir.getFileHandle(`${id}.copy.mp4`, { create: true });
    return fh.createWritable();
  }

  async putCopy(id, blob) {
    this.copies = this.copies || new Map();
    this.copies.set(id, blob);
    if (!this.dir) return;
    try {
      const w = await this.copyWritable(id);
      await w.write(blob);
      await w.close();
    } catch { /* kept in memory only */ }
  }

  async getCopy(id) {
    this.copies = this.copies || new Map();
    if (this.copies.has(id)) return this.copies.get(id);
    if (!this.dir) return null;
    try {
      const f = await (await this.dir.getFileHandle(`${id}.copy.mp4`)).getFile();
      if (!f.size) return null;
      this.copies.set(id, f);
      return f;
    } catch { return null; }
  }

  async copyUrl(id) {
    this.copyUrls = this.copyUrls || new Map();
    if (this.copyUrls.has(id)) return this.copyUrls.get(id);
    const f = await this.getCopy(id);
    if (!f) return null;
    const u = URL.createObjectURL(f);
    this.copyUrls.set(id, u);
    return u;
  }

  async removeCopy(id) {
    this.copies?.delete(id);
    const u = this.copyUrls?.get(id);
    if (u) URL.revokeObjectURL(u);
    this.copyUrls?.delete(id);
    if (this.dir) await this.dir.removeEntry(`${id}.copy.mp4`).catch(() => {});
  }

  /** Waveform data kept beside the file (named <id>.peaks). */
  async putPeaks(id, pk) {
    if (!this.dir || !pk) return;
    try {
      const fh = await this.dir.getFileHandle(`${id}.peaks`, { create: true });
      const w = await fh.createWritable();
      await w.write(packPeaks(pk));
      await w.close();
    } catch { /* not kept: made again next time */ }
  }

  async getPeaks(id) {
    if (!this.dir) return null;
    try {
      const f = await (await this.dir.getFileHandle(`${id}.peaks`)).getFile();
      return f.size > 8 ? unpackPeaks(await f.arrayBuffer()) : null;
    } catch { return null; }
  }

  /** Delete stored files that no project uses any more. */
  async prune(keepIds) {
    if (!this.dir) return;
    const keep = new Set([...keepIds, ...[...keepIds].flatMap((id) => [`${id}.peaks`, `${id}.copy.mp4`]), 'brand-logo']);
    for await (const name of this.dir.keys()) if (!keep.has(name)) await this.dir.removeEntry(name).catch(() => {});
  }
}
