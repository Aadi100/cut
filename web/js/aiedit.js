// AI editing: what the person typed or said becomes a plan (from DeepSeek on the server, see app/ai.py), shown
// as plain steps; Apply runs them here with the editor's own tools, as one undo step.
import {
  addCaptionsClip, addClip, addMarker, addTextClip, addTrack, clipEnd, uid, clipLength, isGenerated, PRESETS, setClipProps,
  setSpeed, setTransition, setFx, cuts, splitAll, sourceTime, topFreeVideoTrack, trackClips, projectDuration,
} from './model.js';
import { applyMotion, setKey, valueAt } from './keys.js';
import { LOOKS } from './effects.js';
import { TITLE_PRESETS, CAPTION_PRESETS, isRtl, markKeyWords } from './text.js';
import { SFX, SFX_PEAK, sfxFile, sfxFileName } from './sfx.js';
import { exportStill } from './export.js';
import { fillScale } from './compose.js';
import { matchable, matchColors } from './colormatch.js';
import { largestCameraGroup, switchToSpeaker } from './multicam.js';
import { addStockVideo, pickStock, stockOrientation, stockReady } from './stock.js';
import { removeRange, removeRanges } from './ranges.js';
import { fillerRanges, cutFillers } from './fillers.js';

export { removeRange, removeRanges, fillerRanges, cutFillers };
import { barFiles, placeProgress } from './progress.js';
import { audible, soundType } from './audio.js';
import { findPauses, cutPauses, evenVolumes, findBeats, clipBeats, fitToBeats, findShots, motionWord } from './smart.js';
import { autoReframe, autoZoom, busiestVideoTrack, sampleFrames, sampleColor } from './smartui.js';
import { autoCaptions } from './captions.js';

const EPS = 1e-6;
const PAUSE_KEEP = 0.15;
/** Short, readable times: "4.5 s", "1:05", "1:02:10". */
export function fmt(t) {
  t = Math.max(0, Number(t) || 0);
  if (t < 60) return `${Math.round(t * 10) / 10} s`;
  const s = Math.round(t); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
/** YouTube chapter time: always m:ss (or h:mm:ss). */
export function clock(t) { const v = fmt(Math.max(60, t)); return t < 60 ? `0:${String(Math.round(Math.max(0, t))).padStart(2, '0')}` : v; }

// ---- looking at the pictures ------------------------------------------------------------------
const MAX_SAMPLES = 400;
/**
 * DeepSeek reads text, not pictures, so the editor looks for it: each video on the timeline is sampled (small
 * grey frames, at most 400 per file) and split into shots with how much they move and how bright they are.
 * Done once per file and kept with the project.
 */
export async function lookAtPictures(app, { sample = sampleFrames, onProgress = () => {} } = {}) {
  const p = app.project;
  const todo = [...new Set(p.clips.filter((c) => !isGenerated(c)).map((c) => c.mediaId))]
    .map((id) => p.media[id]).filter((m) => m && m.kind === 'video' && !m.shots && m.playable !== false && m.duration > 0);
  for (const [i, m] of todo.entries()) {
    onProgress({ stage: `Looking at ${m.name}`, progress: i / todo.length });
    try {
      const file = await app.getFile(m.id);
      if (!file) continue;
      const step = Math.max(0.5, m.duration / MAX_SAMPLES);
      const times = [];
      for (let t = 0; t < m.duration - 0.05; t += step) times.push(+t.toFixed(3));
      const frames = await sample(file, times);
      m.shots = findShots(frames).map((x) => ({ start: +x.start.toFixed(2), end: +x.end.toFixed(2), motion: +x.motion.toFixed(4), bright: +x.bright.toFixed(2) }));
    } catch { m.shots = []; }
  }
  return todo.length;
}

/** The shots of a clip in timeline time, as the planner sees them. */
export function clipShots(p, c, max = 40) {
  const m = p.media[c.mediaId];
  if (!m?.shots?.length || c.reverse) return undefined;
  const sp = c.speed || 1;
  const out = [];
  for (const x of m.shots) {
    const a = Math.max(x.start, c.in); const b = Math.min(x.end, c.out);
    if (b - a < 0.1) continue;
    const o = { t: +(c.start + (a - c.in) / sp).toFixed(2), end: +(c.start + (b - c.in) / sp).toFixed(2), motion: motionWord(x.motion) };
    if (x.bright < 0.12) o.dark = true;
    out.push(o);
  }
  if (out.length > max) { const k = Math.ceil(out.length / max); return out.filter((_, i) => i % k === 0); }
  return out.length ? out : undefined;
}

// ---- what DeepSeek sees -----------------------------------------------------------------------
/**
 * A compact picture of the project for the planner: clips, the media library, markers and, when there are
 * captions, the words with their timeline times (no file contents, no keys).
 */
export function timelineSummary(app, { maxCues = 1500, maxChars = 45000 } = {}) {
  const p = app.project;
  const tracks = p.tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name }));
  const clips = p.clips.map((c) => {
    const m = p.media[c.mediaId];
    const o = { id: c.id, track: c.trackId, start: +c.start.toFixed(2), end: +clipEnd(c).toFixed(2) };
    if (c.type === 'text') Object.assign(o, { kind: 'title', text: String(c.text || '').slice(0, 120) });
    else if (c.type === 'captions') o.kind = 'captions';
    else Object.assign(o, { kind: m?.kind, file: m?.name, sound: audible(p, c) ? soundType(p, c) : undefined, speed: c.speed || undefined, shots: m?.kind === 'video' ? clipShots(p, c) : undefined });
    return o;
  });
  const library = Object.values(p.media).map((m) => ({ name: m.name, kind: m.kind, seconds: m.duration ? +m.duration.toFixed(1) : undefined,
    onTimeline: p.clips.some((c) => c.mediaId === m.id) }));
  // speech, from captions: each line with its timeline time, and its words when known
  const transcript = [];
  for (const c of p.clips.filter((x) => x.type === 'captions' && !x.translationOf)) {
    for (const q of c.cues || []) {
      if (q.end <= c.in || q.start >= c.out) continue;
      const at = (t) => +(c.start + (t - c.in)).toFixed(2);
      const line = { t: at(Math.max(q.start, c.in)), end: at(Math.min(q.end, c.out)), text: q.text };
      if (Array.isArray(q.words) && q.words.length) line.words = q.words.map((w) => [at(w.start ?? w.t ?? q.start), String(w.text ?? w.w ?? '')]);
      transcript.push(line);
      if (transcript.length >= maxCues) break;
    }
  }
  transcript.sort((a, b) => a.t - b.t);
  // keep the request small: drop per-word times first, then thin the lines, rather than send a cut-off summary
  const size = () => JSON.stringify(transcript).length;
  if (size() > maxChars) for (const l of transcript) delete l.words;
  while (transcript.length > 1 && size() > maxChars) transcript.splice(1, transcript.length, ...transcript.slice(1).filter((_, i) => i % 2));
  return {
    duration: +projectDuration(p).toFixed(2), frame: `${p.settings.width}x${p.settings.height}`, fps: p.settings.fps,
    playhead: +app.state.time.toFixed(2), tracks, clips, library, transcript: transcript.length ? transcript : undefined,
    markers: (p.markers || []).map((m) => ({ t: +m.t.toFixed(2), note: m.note })),
    loudness: p.settings.loudness || 'off',
    stock_footage: Boolean(app.serverInfo?.stock),
  };
}

// ---- the plan in words ------------------------------------------------------------------------
const span = (rs) => rs.reduce((a, [x, y]) => a + (y - x), 0);
export function describeOp(op, app) {
  switch (op.op) {
    case 'cut_pauses': return `Cut pauses longer than ${op.min_pause} s from the talking clips`;
    case 'remove_ranges': return `Remove ${op.ranges.length} part${op.ranges.length === 1 ? '' : 's'} (${fmt(span(op.ranges))} in all) and close the gaps`;
    case 'keep_ranges': return `Keep ${op.ranges.length} part${op.ranges.length === 1 ? '' : 's'} (${fmt(span(op.ranges))}) and remove the rest`;
    case 'add_captions': return `Add captions (${{ auto: 'language found automatically', en: 'English', ur: 'Urdu' }[op.language]}, ${op.style} style)`;
    case 'add_title': return `Add the text "${op.text}" at ${fmt(op.at)} for ${op.duration} s`;
    case 'look': return `Give every picture the ${LOOKS[op.name]?.label || op.name} look`;
    case 'transitions': return `Put a ${op.type} transition on every cut`;
    case 'speed': return `Play the clip at ${fmt(op.at)} at ${op.value}× speed`;
    case 'motion': return op.all ? `Add a gentle ${op.name} move to every clip` : `Add a gentle ${op.name} move to the clip at ${fmt(op.at)}`;
    case 'zoom_punch': return `Punch in ${Math.round((op.amount - 1) * 100)}% at ${fmt(op.at)} for ${op.duration} s`;
    case 'fix_voice': return 'Remove background noise and make the voices clearer';
    case 'eq': return `Voice EQ: ${op.preset}`;
    case 'duck_music': return 'Lower the music whenever someone speaks';
    case 'even_volumes': return 'Make all the voices equally loud';
    case 'loudness': return op.target === 'off' ? 'Leave the loudness as mixed' : `Even loudness on export (${op.target})`;
    case 'cut_to_beat': return `Change pictures every ${op.per} beat${op.per === 1 ? '' : 's'} of the music`;
    case 'frame': return `Change the shape to ${op.shape} and keep the action in frame`;
    case 'fade': return `Fade in at the start and out at the end (${op.seconds} s)`;
    case 'marker': return `Pin a marker at ${fmt(op.at)}${op.note ? `: ${op.note}` : ''}`;
    case 'music': return `Put ${op.media ? `"${op.media}"` : 'the music'} under the whole video, lower under speech`;
    case 'broll': return `Show "${op.media}" over the video at ${fmt(op.at)} for ${op.duration} s`;
    case 'translate_captions': return op.mode === 'replace' ? `Translate the captions into ${LANG_LABEL[op.language]}` : `Add ${LANG_LABEL[op.language]} subtitles above the captions`;
    case 'cut_fillers': return 'Cut filler words (um, uh, you know, matlab) by their exact times';
    case 'outro': return `End with "${op.text}" for ${op.seconds} s and fade out`;
    case 'auto_zoom': return `Zoom in where things happen on screen in the clip at ${fmt(op.at)}`;
    case 'switch_speakers': return 'Switch the cameras to whoever is talking';
    case 'stock_broll': return `Find a free stock video of “${op.query}” and show it at ${fmt(op.at)} for ${op.duration} s`;
    case 'match_color': return `Match the colour of every clip to the shot at ${fmt(op.at)}`;
    case 'make_shorts': return `Make ${op.shorts.length} vertical short${op.shorts.length === 1 ? '' : 's'} as new projects: ${op.shorts.map((x) => `“${x.title}” (${fmt(span(x.ranges))})`).join(', ')}`;
    case 'hook': return `Open with ${fmt(op.from)} to ${fmt(op.to)} as a hook, then the video from the start`;
    case 'jump_zoom': return `Zoom in ${Math.round((op.amount - 1) * 100)}% on every other jump cut`;
    case 'progress_bar': return `Add a ${op.color} progress bar along the ${op.position}`;
    case 'call_to_action': return `Show "${op.text}" at ${fmt(op.at)} with a pop`;
    case 'emphasize': return `Colour ${op.words.length} key word${op.words.length === 1 ? '' : 's'} in the captions ${op.color}`;
    case 'sfx': return `Add a ${SFX[op.name]?.label.toLowerCase() || op.name} sound at ${fmt(op.at)}`;
    case 'sfx_on_cuts': return `Add a ${SFX[op.name]?.label.toLowerCase() || op.name} sound on every cut`;
    case 'thumbnail': return `Make a ${op.shape === 'landscape' ? '' : `${op.shape} `}thumbnail from ${fmt(op.at)}${op.text ? ` with "${op.text}"` : ''}`;
    default: return op.op;
  }
}

/** The moment a step is about, for jumping there before applying (null when it covers the whole video). */
export function stepTime(op) {
  if (Number.isFinite(op.at)) return op.at;
  if (Array.isArray(op.ranges) && op.ranges.length) return op.ranges[0][0];
  return null;
}

// ---- running the plan -------------------------------------------------------------------------
/**
 * Copy [a, b) of every unlocked track to time `at` (usually 0) and push everything from `at` on later, so a
 * strong line can open the video as a hook. Returns the length added.
 */
export function insertCopy(p, a, b, at = 0) {
  const d = b - a;
  if (!(d > 0.05)) return 0;
  const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));
  const copies = [];
  for (const c of p.clips) {
    if (locked.has(c.trackId)) continue;
    const t0 = Math.max(a, c.start); const t1 = Math.min(b, clipEnd(c));
    if (t1 - t0 < 0.02) continue;
    const s0 = sourceTime(c, t0); const s1 = sourceTime(c, t1);
    const { transition, ...rest } = structuredClone(c);
    copies.push({ ...rest, id: uid('clp'), in: Math.min(s0, s1), out: Math.max(s0, s1), start: at + (t0 - a), fadeIn: 0, fadeOut: 0 });
  }
  for (const c of p.clips) if (!locked.has(c.trackId) && c.start >= at - 1e-4) c.start += d;
  p.markers = (p.markers || []).map((m) => (m.t >= at ? { ...m, t: m.t + d } : m));
  p.clips.push(...copies);
  return d;
}

/** Alternate a slight zoom on every other jump cut of the main picture track, the classic talking-head look. */
export function jumpZoom(p, amount = 1.12) {
  const track = busiestVideoTrack(p, 0, projectDuration(p));
  if (!track) return 0;
  const list = trackClips(p, track.id).filter((c) => !isGenerated(c) && p.media[c.mediaId]?.kind === 'video').sort((x, y) => x.start - y.start);
  let n = 0; let zoomed = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]; const prev = list[i - 1];
    const jump = prev && prev.mediaId === c.mediaId && Math.abs(clipEnd(prev) - c.start) < 0.05;
    zoomed = jump ? !zoomed : false;
    if (c.keys?.scale?.length) continue;                     // leave clips that already move alone
    c.zoomBase ??= c.scale ?? 1;
    c.scale = zoomed ? +(c.zoomBase * amount).toFixed(4) : c.zoomBase;
    if (zoomed) n += 1;
  }
  return n;
}

export function keepRanges(p, ranges) {
  const end = projectDuration(p);
  const keep = [...ranges].sort((x, y) => x[0] - y[0]);
  const drop = [];
  let t = 0;
  for (const [a, b] of keep) { if (a > t + 0.02) drop.push([t, a]); t = Math.max(t, b); }
  if (end > t + 0.02) drop.push([t, end]);
  return removeRanges(p, drop);
}

const visualAt = (p, t) => {
  const order = p.tracks.filter((x) => x.kind === 'video' && !x.hidden).map((x) => x.id);
  const list = p.clips.filter((c) => !isGenerated(c) && p.media[c.mediaId]?.kind !== 'audio' && t >= c.start - EPS && t < clipEnd(c) - EPS);
  // the main picture: the lowest track has the footage; titles and B-roll sit above it
  return list.sort((x, y) => order.indexOf(y.trackId) - order.indexOf(x.trackId))[0] || null;
};
const voiceClips = (p) => p.clips.filter((c) => audible(p, c) && soundType(p, c) === 'voice');
const byName = (p, name, kinds) => {
  const list = Object.values(p.media).filter((m) => kinds.includes(m.kind) && !/^SFX /.test(m.name));
  const q = String(name || '').toLowerCase().trim();
  return (q && (list.find((m) => m.name.toLowerCase() === q) || list.find((m) => m.name.toLowerCase().includes(q) || q.includes(m.name.toLowerCase().replace(/\.[^.]+$/, ''))))) || (!q ? list[0] : null);
};
const CTA_COLORS = { red: '#e5372b', orange: '#ff7a1a', blue: '#2563eb', green: '#16a34a', black: '#111317' };
const KEY_COLORS = { yellow: '#ffd23f', green: '#3ddc84', red: '#ff4d4d', blue: '#4dabff', pink: '#ff6ec7' };
const LANG_LABEL = { en: 'English', ur: 'Urdu', hi: 'Hindi', ar: 'Arabic' };
/** The caption style for a language: Urdu and Arabic need their own script fonts; others go back to the clean look. */
function styleFor(style, lang) {
  if (lang === 'ur') return { ...style, ...CAPTION_PRESETS.urdu.style };
  if (lang === 'ar') return { ...style, font: 'Noto Naskh Arabic', lineHeight: 1.7 };
  if (/Nastaliq|Naskh/.test(style.font || '')) return { ...style, ...CAPTION_PRESETS.clean.style, lineHeight: 1.2 };
  return { ...style };
}

/** Translate every captions clip with DeepSeek on the server: in place, or as a second line of subtitles. */
export async function translateCaptions(app, language, mode = 'second') {
  const p = app.project;
  const caps = p.clips.filter((c) => c.type === 'captions' && !c.translationOf);
  if (!caps.length) throw new Error('Needs captions first');
  let n = 0;
  for (const c of caps) {
    const { lines } = await app.api.aiTranslate(c.cues.map((q) => q.text), language);
    const cues = c.cues.map((q, i) => ({ id: `${q.id}-${language}`, start: q.start, end: q.end, text: lines[i] ?? q.text }));
    if (mode === 'replace') {
      c.cues.forEach((q, i) => { q.text = cues[i].text; delete q.words; delete q.keys; });
      delete c.keyWords;
      c.wordHighlight = false;
      c.style = styleFor(c.style, language);
    } else {
      p.clips = p.clips.filter((x) => !(x.translationOf === c.id && x.language === language));   // one per language
      const H = p.settings.height;
      const nc = addCaptionsClip(p, { cues, style: { ...styleFor(c.style, language), size: Math.round((c.style.size || 50) * 0.85) }, y: Math.round((c.y ?? H * 0.33) - H * 0.11) });
      Object.assign(nc, { start: c.start, in: c.in, out: c.out, translationOf: c.id, language });
    }
    n += cues.length;
  }
  return n;
}

/**
 * Several shorts from one video: each is a copy of the project cut down to its parts, turned vertical with the
 * picture filling the frame, and named after its title. The open project is not changed. Returns the copies.
 */
export function makeShortCopies(project, shorts) {
  const W = 1080; const H = 1920;
  return shorts.map((sh) => {
    const p = structuredClone(project);
    p.id = uid('prj');
    p.name = `${project.name || 'Untitled project'} · ${sh.title || 'Short'}`.slice(0, 120);
    keepRanges(p, sh.ranges);
    p.settings = { ...p.settings, width: W, height: H };
    for (const c of p.clips) {
      const m = p.media[c.mediaId];
      if (isGenerated(c) || !m || m.kind === 'audio' || !(m.width > 0)) continue;
      c.scale = +fillScale(m.width, m.height, W, H).toFixed(4); c.x = 0; c.y = 0;
      if (c.keys) { delete c.keys.scale; delete c.keys.x; delete c.keys.y; }
    }
    if (sh.title) {
      addTextClip(p, { text: sh.title, start: 0, length: Math.min(3, Math.max(1, projectDuration(p))), x: 0, y: -Math.round(H * 0.3),
        style: { ...TITLE_PRESETS.headline.style, size: 110, boxOpacity: 0 }, animIn: 'pop', animOut: 'fade' });
    }
    return p;
  });
}

const SHAPE = { landscape: '16:9', vertical: '9:16', square: '1:1', portrait: '4:5' };

// ---- sound effects and thumbnails ------------------------------------------------------------
/** The library item for an effect, imported once and reused. */
async function sfxMedia(app, name) {
  const p = app.project;
  const have = Object.values(p.media).find((m) => m.name === sfxFileName(name));
  if (have) return have;
  const [id] = await app.importFiles([sfxFile(name)], { quiet: true, busyText: 'Adding a sound effect…', commit: false });
  return id ? p.media[id] : null;
}

/** Put an effect so its main moment lands at t, on a free sound track (made if needed). */
export function placeSfx(p, media, name, t, volume = 0.6) {
  const len = media.duration || SFX[name].seconds;
  const start = Math.max(0, t - Math.min(SFX_PEAK[name] || 0, len));
  const free = p.tracks.filter((tr) => tr.kind === 'audio' && !tr.locked && (tr.name === 'Sound effects' || !trackClips(p, tr.id).length))
    .find((tr) => trackClips(p, tr.id).every((c) => clipEnd(c) <= start + EPS || c.start >= start + len - EPS));
  let trackId = free?.id;
  if (!trackId) { const tr = addTrack(p, 'audio'); tr.name = 'Sound effects'; trackId = tr.id; }
  const c = addClip(p, { mediaId: media.id, trackId, start, length: len });
  if (c) { c.volume = volume; c.soundType = 'effects'; }
  return c;
}

const THUMB_PRESET = { landscape: 'youtube', vertical: 'vertical', square: 'square' };
/**
 * A copy of the project dressed up as a thumbnail at time `at`: the picture a little punchier and the words
 * big, with an outline, filling the frame. The real project is left alone.
 */
export function thumbnailProject(project, { at, text = '', shape = 'landscape' }) {
  const p = structuredClone(project);
  const pr = THUMB_PRESET[shape] ? { landscape: [1280, 720], vertical: [1080, 1920], square: [1080, 1080] }[shape] : null;
  for (const c of p.clips) {
    if (isGenerated(c) || p.media[c.mediaId]?.kind === 'audio') continue;
    if (!(at >= c.start - EPS && at < clipEnd(c) - EPS)) continue;
    c.fx = { ...(c.fx || {}), contrast: Math.max(c.fx?.contrast || 0, 18), saturation: Math.max(c.fx?.saturation || 0, 22) };
  }
  p.clips = p.clips.filter((c) => c.type !== 'captions' && !(c.type === 'text' && at >= c.start && at < clipEnd(c)));
  const words = String(text).trim();
  if (words) {
    const rtl = isRtl(words);
    const tall = shape === 'vertical' || (shape !== 'square' && p.settings.height > p.settings.width && !pr);
    const n = words.length;
    const size = n > 34 ? 150 : n > 22 ? 190 : n > 12 ? 230 : 280;
    // landscape: words fill the left half in two or three big lines; tall and square: across the top
    const { width: W, height: H } = p.settings;
    const wide = !tall && shape !== 'square';
    addTextClip(p, { text: words, start: Math.max(0, at - 0.5), length: 1,
      x: wide ? Math.round(-W * 0.2) : 0, y: wide ? 0 : Math.round(-H * (tall ? 0.24 : 0.2)),
      style: { font: rtl ? 'Noto Nastaliq Urdu' : 'Bebas Neue', size: rtl ? size * 0.62 : size, weight: rtl ? 700 : 400, caps: !rtl,
        letterSpacing: rtl ? 0 : 0.01, color: '#ffffff', strokeColor: '#000000', strokeWidth: 0.1, shadow: 0.9,
        lineHeight: rtl ? 1.7 : 0.95, maxWidth: wide ? 0.56 : 0.9, highlight: '#ffd23f' }, animIn: 'none', animOut: 'none' });
  }
  return p;
}

export async function makeThumbnail(app, op) {
  const p = thumbnailProject(app.project, op);
  return exportStill(p, app.getFile, op.at, { preset: THUMB_PRESET[op.shape] || 'youtube', fit: 'fill', fallback: () => app.player.frameBlob() });
}

/**
 * Run a plan. Returns a list of { op, done, note } for the report. Everything lands as one undo step (the
 * caller commits once at the end).
 */
export async function applyPlan(app, ops, { onStep = () => {}, onProgress = () => {} } = {}) {
  const p = app.project;
  const results = [];
  const files = [];
  results.files = files;
  for (const [i, op] of ops.entries()) {
    onStep(i, op);
    let note = '';
    let done = true;
    try {
      switch (op.op) {
        case 'cut_pauses': {
          let n = 0; let cut = 0;
          for (const c of voiceClips(p)) {
            const pk = app.peaksOf(c.mediaId);
            if (!pk) continue;
            const pauses = findPauses(pk, c.in, c.out, { minPause: op.min_pause, keep: PAUSE_KEEP });
            cut += cutPauses(p, c.id, pauses); n += pauses.length;
          }
          note = n ? `${n} pauses cut, ${fmt(cut)} shorter` : 'No pauses found (the sound may still be loading)';
          done = n > 0;
          break;
        }
        case 'remove_ranges': note = `${fmt(removeRanges(p, op.ranges))} removed`; break;
        case 'keep_ranges': note = `${fmt(keepRanges(p, op.ranges))} removed, ${fmt(projectDuration(p))} left`; break;
        case 'add_captions': {
          if (!app.api || !app.serverInfo?.captions || !(app.user || app.serverInfo.open)) { done = false; note = 'Captions need your server'; break; }
          const clip = await autoCaptions(p, app.api, app.getFile, { language: op.language, preset: op.style, onProgress });
          note = `${clip.cues.length} lines`;
          break;
        }
        case 'add_title': {
          const pr = TITLE_PRESETS[op.kind] || TITLE_PRESETS.title;
          const { width: W, height: H } = p.settings;
          addTextClip(p, { text: op.text, style: pr.style, start: op.at, length: op.duration,
            x: Math.round((pr.x || 0) * W), y: Math.round((pr.y || 0) * H), animIn: op.kind === 'headline' ? 'pop' : 'rise', animOut: 'fade' });
          break;
        }
        case 'look': {
          const fx = LOOKS[op.name]?.fx || {};
          let n = 0;
          for (const c of p.clips) {
            if (isGenerated(c) || p.media[c.mediaId]?.kind === 'audio') continue;
            setFx(p, c.id, { brightness: 0, contrast: 0, saturation: 0, temperature: 0, ...fx });
            c.fx.look = op.name; n += 1;
          }
          note = `${n} clips`;
          break;
        }
        case 'transitions': { const list = cuts(p); for (const x of list) setTransition(p, x.b.id, op.type, op.duration); note = `${list.length} cuts`; done = list.length > 0; break; }
        case 'speed': { const c = visualAt(p, op.at); if (c) setSpeed(p, c.id, op.value); else { done = false; note = 'No clip there'; } break; }
        case 'motion': {
          const list = op.all ? p.clips.filter((c) => !isGenerated(c) && p.media[c.mediaId]?.kind !== 'audio') : [visualAt(p, op.at)].filter(Boolean);
          for (const c of list) applyMotion(c, op.name, p.settings.width);
          note = `${list.length} clip${list.length === 1 ? '' : 's'}`; done = list.length > 0;
          break;
        }
        case 'zoom_punch': {
          const c = visualAt(p, op.at);
          if (!c) { done = false; note = 'No clip there'; break; }
          const t0 = Math.max(c.start, op.at); const t1 = Math.min(clipEnd(c), op.at + op.duration);
          const ramp = Math.min(0.12, (t1 - t0) / 4);
          const base = valueAt(c, 'scale', sourceTime(c, t0));
          setKey(c, 'scale', sourceTime(c, t0), base, 'out');
          setKey(c, 'scale', sourceTime(c, t0 + ramp), base * op.amount, 'hold');
          setKey(c, 'scale', sourceTime(c, t1 - ramp), base * op.amount, 'in');
          setKey(c, 'scale', sourceTime(c, t1), base, 'ease');
          break;
        }
        case 'fix_voice': case 'eq': {
          const list = voiceClips(p);
          for (const c of list) c.clean = op.op === 'fix_voice' ? { denoise: 50, eq: 'voice' } : { denoise: c.clean?.denoise || 0, eq: op.preset };
          app.player.applyEq?.();
          note = `${list.length} voice clip${list.length === 1 ? '' : 's'}`; done = list.length > 0;
          break;
        }
        case 'duck_music': {
          const list = p.clips.filter((c) => audible(p, c) && soundType(p, c) === 'music');
          for (const c of list) setClipProps(p, c.id, { duck: { on: true, amount: c.duck?.amount ?? 14 } });
          note = `${list.length} music clip${list.length === 1 ? '' : 's'}`; done = list.length > 0;
          break;
        }
        case 'even_volumes': { const vols = evenVolumes(p, voiceClips(p).map((c) => c.id), app.peaksOf); for (const [id, v] of vols) p.clips.find((x) => x.id === id).volume = v; note = `${vols.size} clips`; done = vols.size > 0; break; }
        case 'loudness': if (op.target === 'off') delete p.settings.loudness; else p.settings.loudness = op.target; break;
        case 'cut_to_beat': {
          const music = p.clips.find((c) => audible(p, c) && soundType(p, c) === 'music');
          if (!music) { done = false; note = 'Needs a music clip'; break; }
          const m = p.media[music.mediaId];
          if (!m.beats) { const res = findBeats(app.peaksOf(music.mediaId), 0, Infinity); if (res) m.beats = res; }
          const track = m.beats && busiestVideoTrack(p, music.start, clipEnd(music));
          if (!track) { done = false; note = m.beats ? 'No pictures over the music' : 'No steady beat found'; break; }
          note = `${fitToBeats(p, track.id, clipBeats(music, m.beats), op.per, music.start)} clips on the beat`;
          break;
        }
        case 'frame': {
          const pr = PRESETS[SHAPE[op.shape]];
          p.settings.width = pr.width; p.settings.height = pr.height;
          app._fillSettings?.(); app.player.resize?.();
          let n = 0;
          for (const c of p.clips.filter((x) => !isGenerated(x) && p.media[x.mediaId]?.kind === 'video')) {
            const m = p.media[c.mediaId];
            if (m.width / m.height > (pr.width / pr.height) * 1.05) { n += 1; await autoReframe(app, c, undefined, { commit: false, quiet: true }).catch(() => 0); }
          }
          note = n ? `${n} clip${n === 1 ? '' : 's'} reframed to follow the action` : '';
          break;
        }
        case 'fade': {
          const vis = p.clips.filter((c) => !isGenerated(c) && p.media[c.mediaId]?.kind !== 'audio').sort((a, b) => a.start - b.start);
          if (vis.length) { vis[0].fadeIn = Math.min(op.seconds, clipLength(vis[0]) / 2); vis[vis.length - 1].fadeOut = Math.min(op.seconds, clipLength(vis[vis.length - 1]) / 2); }
          const snd = p.clips.filter((c) => audible(p, c)).sort((a, b) => a.start - b.start);
          if (snd.length) { snd[0].audioFadeIn = Math.min(op.seconds, clipLength(snd[0]) / 2); const last = snd.reduce((a, c) => (clipEnd(c) > clipEnd(a) ? c : a)); last.audioFadeOut = Math.min(op.seconds, clipLength(last) / 2); }
          break;
        }
        case 'marker': addMarker(p, op.at, { note: op.note }); break;
        case 'music': {
          const m = byName(p, op.media, ['audio']);
          if (!m) { done = false; note = 'No music file in the library'; break; }
          const len = Math.max(1, projectDuration(p));
          const track = p.tracks.find((t) => t.kind === 'audio' && !t.locked && trackClips(p, t.id).every((c) => clipEnd(c) <= 0 + EPS || c.start >= len - EPS));
          const c = addClip(p, { mediaId: m.id, trackId: track?.id, start: 0, length: Math.min(len, m.duration || len) });
          if (!c) { done = false; break; }
          setClipProps(p, c.id, { volume: op.volume, soundType: 'music', duck: { on: true, amount: 14 } });
          c.audioFadeOut = Math.min(2, clipLength(c) / 3);
          note = `"${m.name}"${(m.duration || len) < len - 0.5 ? ', shorter than the video' : ''}`;
          break;
        }
        case 'broll': {
          const m = byName(p, op.media, ['video', 'image']);
          if (!m) { done = false; note = `"${op.media}" isn't in the library`; break; }
          const track = topFreeVideoTrack(p, op.at, op.at + op.duration, 'B-roll');
          const c = addClip(p, { mediaId: m.id, trackId: track.id, start: op.at, length: op.duration });
          if (c) { c.volume = 0; c.fadeIn = 0.2; c.fadeOut = 0.2; note = `"${m.name}"`; } else done = false;
          break;
        }
        case 'translate_captions': {
          if (!app.api || !app.serverInfo?.ai || !(app.user || app.serverInfo.open)) { done = false; note = 'Translating needs your server'; break; }
          if (!p.clips.some((c) => c.type === 'captions')) { done = false; note = 'Needs captions first'; break; }
          note = `${await translateCaptions(app, op.language, op.mode)} lines`;
          break;
        }
        case 'cut_fillers': {
          if (!p.clips.some((c) => c.type === 'captions' && c.cues?.some((q) => q.words?.length))) { done = false; note = 'Needs captions with word times first'; break; }
          const r = cutFillers(p);
          done = r.count > 0; note = done ? `${r.count} cut, ${fmt(r.seconds)} shorter` : 'No filler words found';
          break;
        }
        case 'outro': {
          // the last seconds: a big centred line that rises in, the picture and sound fading out under it
          const end = projectDuration(p);
          if (!(end > 1)) { done = false; note = 'The video is too short'; break; }
          const len = Math.min(op.seconds, end);
          const rtl = isRtl(op.text);
          addTextClip(p, { text: op.text, start: end - len, length: len, x: 0, y: 0, animIn: 'rise', animOut: 'fade',
            style: { font: rtl ? 'Noto Nastaliq Urdu' : 'Montserrat', size: rtl ? 70 : 88, weight: 700, color: '#ffffff', shadow: 0.7, lineHeight: rtl ? 1.9 : 1.15 } });
          const vis = p.clips.filter((c) => !isGenerated(c) && p.media[c.mediaId]?.kind !== 'audio');
          const last = vis.reduce((a, c) => (!a || clipEnd(c) > clipEnd(a) ? c : a), null);
          if (last) last.fadeOut = Math.max(last.fadeOut || 0, Math.min(len, clipLength(last) / 2));
          const snd = p.clips.filter((c) => audible(p, c));
          for (const c of snd) if (clipEnd(c) > end - 0.05) c.audioFadeOut = Math.max(c.audioFadeOut || 0, Math.min(len, clipLength(c) / 2));
          break;
        }
        case 'auto_zoom': {
          const c = visualAt(p, op.at);
          if (!c || p.media[c.mediaId]?.kind !== 'video') { done = false; note = 'No video there'; break; }
          const n = await autoZoom(app, c, app.sampleFrames || sampleFrames, { commit: false, quiet: true });
          done = n > 0; note = n ? `${n} zoom${n === 1 ? '' : 's'}` : 'Nothing small and steady to zoom in on';
          break;
        }
        case 'switch_speakers': {
          const group = largestCameraGroup(p);
          if (group.length < 2) { done = false; note = 'Needs two or more cameras with their own sound, on different tracks at the same time'; break; }
          const r = switchToSpeaker(p, group, app.peaksOf);
          if (!r) { done = false; note = 'Still reading the sound; try again in a moment'; break; }
          note = `${r.cameras} cameras, ${r.switches} switch${r.switches === 1 ? '' : 'es'}`;
          break;
        }
        case 'stock_broll': {
          if (!stockReady(app)) { done = false; note = 'Stock videos need a Pexels key on your server'; break; }
          try {
            const r = await app.api.stockSearch(op.query, stockOrientation(p));
            const v = pickStock(r.videos || [], op.duration);
            if (!v) { done = false; note = `No stock video found for “${op.query}”`; break; }
            const id = await addStockVideo(app, v, { query: op.query });
            const m = id && p.media[id];
            if (!m) { done = false; note = 'The stock video couldn’t be added'; break; }
            const track = topFreeVideoTrack(p, op.at, op.at + op.duration, 'B-roll');
            const c = addClip(p, { mediaId: m.id, trackId: track.id, start: op.at, length: Math.min(op.duration, m.duration || op.duration) });
            if (!c) { done = false; break; }
            c.volume = 0; c.fadeIn = 0.2; c.fadeOut = 0.2;
            if (m.width && m.height) { c.scale = +fillScale(m.width, m.height, p.settings.width, p.settings.height).toFixed(4); c.x = 0; c.y = 0; }
            note = v.by ? `video by ${v.by} on Pexels` : 'from Pexels';
          } catch (e) { done = false; note = e.message || 'Stock search failed'; }
          break;
        }
        case 'match_color': {
          const ref = visualAt(p, op.at) || matchable(p)[0];
          if (!ref) { done = false; note = 'No pictures to match'; break; }
          const n = await matchColors(app, ref.id, matchable(p).map((c) => c.id), { sample: app.sampleColor || sampleColor }).catch(() => 0);
          done = n > 0; note = n ? `${n} clip${n === 1 ? '' : 's'} matched` : 'Couldn’t read the pictures';
          break;
        }
        case 'make_shorts': {
          if (!app.api?.saveProject || !app.cloud?.on) { done = false; note = 'Shorts are saved as new projects, which needs your server'; break; }
          const copies = makeShortCopies(p, op.shorts);
          for (const c of copies) await app.api.saveProject(c, { rev: null });
          note = `${copies.length} saved to your projects`;
          break;
        }
        case 'hook': {
          const d = insertCopy(p, op.from, op.to, 0);
          done = d > 0; note = done ? `${fmt(d)} added at the start` : 'That part is too short';
          break;
        }
        case 'jump_zoom': {
          const n = jumpZoom(p, op.amount);
          done = n > 0; note = done ? `${n} cut${n === 1 ? '' : 's'} zoomed` : 'No jump cuts yet (cut the pauses first)';
          break;
        }
        case 'progress_bar': {
          const { width: W, height: H } = p.settings;
          const media = [];
          for (const f of barFiles(op.color, W, H)) {
            let m = Object.values(p.media).find((x) => x.name === f.name);
            if (!m) { const [id] = await app.importFiles([f], { quiet: true, commit: false, busyText: 'Adding the progress bar…' }); m = id ? p.media[id] : null; }
            media.push(m);
          }
          if (!media[0] || !media[1]) { done = false; note = 'Couldn’t make the bar'; break; }
          // one bar at a time: a new one replaces the old
          p.clips = p.clips.filter((c) => !/^Progress bar /.test(p.media[c.mediaId]?.name || ''));
          done = Boolean(placeProgress(p, media[0], media[1], { position: op.position }));
          if (!done) note = 'The video is too short';
          break;
        }
        case 'call_to_action': {
          // a bold pill low on the screen that pops in, with a pop sound on it
          const { width: W, height: H } = p.settings;
          const tall = H > W;
          addTextClip(p, { text: op.text, start: op.at, length: op.duration, x: 0, y: Math.round(H * (tall ? 0.28 : 0.3)), animIn: 'pop', animOut: 'fade',
            style: { font: isRtl(op.text) ? 'Noto Nastaliq Urdu' : 'Montserrat', size: 58, weight: 700, color: '#ffffff', boxColor: CTA_COLORS[op.color] || CTA_COLORS.red,
              boxOpacity: 1, boxPadding: 0.5, shadow: 0.4, lineHeight: isRtl(op.text) ? 1.8 : 1.15, maxWidth: 0.7 } });
          const m = await sfxMedia(app, 'pop');
          if (m) placeSfx(p, m, 'pop', op.at, 0.5);
          break;
        }
        case 'emphasize': {
          const caps = p.clips.filter((c) => c.type === 'captions');
          if (!caps.length) { done = false; note = 'Needs captions first'; break; }
          let n = 0;
          for (const c of caps) n += markKeyWords(c, op.words, { color: KEY_COLORS[op.color] || KEY_COLORS.yellow });
          note = n ? `${n} word${n === 1 ? '' : 's'} coloured` : 'None of those words are in the captions';
          done = n > 0;
          break;
        }
        case 'sfx': {
          const m = await sfxMedia(app, op.name);
          if (!m) { done = false; note = 'Couldn’t make the sound'; break; }
          done = Boolean(placeSfx(p, m, op.name, op.at, op.volume));
          break;
        }
        case 'sfx_on_cuts': {
          const times = [...new Set(cuts(p).filter((x) => p.media[x.b.mediaId]?.kind !== 'audio' && !isGenerated(x.b)).map((x) => Math.round(x.at * 100) / 100))];
          const list = times.map((at) => ({ at }));
          if (!list.length) { done = false; note = 'No cuts between pictures yet'; break; }
          const m = await sfxMedia(app, op.name);
          if (!m) { done = false; note = 'Couldn’t make the sound'; break; }
          for (const x of list) placeSfx(p, m, op.name, x.at, op.volume);
          note = `${list.length} cut${list.length === 1 ? '' : 's'}`;
          break;
        }
        case 'thumbnail': {
          const blob = await makeThumbnail(app, op);
          files.push({ name: `thumbnail-${op.shape}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, blob });
          note = 'Ready to download';
          break;
        }
        default: done = false; note = 'Unknown step';
      }
    } catch (e) { done = false; note = e.message || 'Failed'; }
    results.push({ op, done, note });
  }
  return results;
}
