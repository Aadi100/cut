// Project model and timeline edits. Pure functions, no DOM: shared by the editor, the exporters and the tests.
//
// A project is plain JSON:
//   settings: { width, height, fps, background }
//   media:    { [id]: { id, name, kind: 'video'|'image'|'audio', duration, width, height, hasAudio, size } }
//   tracks:   [ { id, kind: 'video'|'audio', name, muted, hidden, locked } ]   (listed top to bottom on screen;
//             the video track listed first is drawn on top, like the higher track in a desktop editor)
//   clips:    [ { id, trackId, mediaId, start, in, out, x, y, scale, opacity, volume, fadeIn, fadeOut } ]
//             start = where the clip begins on the timeline; in/out = the part of the source used (seconds).
//             Titles: { type: 'text', text, style, animIn, animOut, animDur, ... } with no mediaId.
//             Captions: { type: 'captions', cues: [{ id, start, end, text, words? }], style, wordHighlight, ... };
//             cue times are in the clip's own source time, so splitting and trimming keep them in place.
//             Effects: clip.fx = { brightness, contrast, saturation, temperature, blur, key: { on, color, similarity, blend } }.
//             Transitions: clip.transition = { type, dur } on the clip that starts at a cut; it blends from the clip
//             that ends at that moment on the same track, centred on the cut (half before, half after).
//             Speed: speed (0.1 .. 16, timeline length = (out - in) / speed), reverse (plays out -> in),
//             keepPitch (false = sound gets higher when faster, like a tape).
//             Sound: audioFadeIn / audioFadeOut (seconds), soundType 'voice'|'music'|'effects', and
//             duck = { on, amount } on music that should dip while someone speaks. Tracks may have volume (0..2).

export const VERSION = 1;
export const MIN_CLIP = 1 / 30;          // shortest clip we allow (one frame at 30 fps)
export const IMAGE_DEFAULT = 5;          // seconds an imported picture lasts on the timeline
const EPS = 1e-6;

let counter = 0;
export function uid(prefix = 'id') {
  counter += 1;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export const PRESETS = {
  '16:9': { width: 1920, height: 1080, label: 'Landscape 16:9 (YouTube)' },
  '9:16': { width: 1080, height: 1920, label: 'Vertical 9:16 (Reels, TikTok, Shorts)' },
  '1:1': { width: 1080, height: 1080, label: 'Square 1:1' },
  '4:5': { width: 1080, height: 1350, label: 'Portrait 4:5 (feed)' },
  '720p': { width: 1280, height: 720, label: 'HD 720p' },
  '4k': { width: 3840, height: 2160, label: '4K UHD' },
};
export const FPS_CHOICES = [24, 25, 30, 50, 60];

export function createProject({ name = 'Untitled project', width = 1920, height = 1080, fps = 30 } = {}) {
  return {
    version: VERSION,
    id: uid('prj'),
    name,
    settings: { width, height, fps, background: '#000000' },
    media: {},
    tracks: [
      { id: uid('trk'), kind: 'video', name: 'Video 2', muted: false, hidden: false, locked: false },
      { id: uid('trk'), kind: 'video', name: 'Video 1', muted: false, hidden: false, locked: false },
      { id: uid('trk'), kind: 'audio', name: 'Audio 1', muted: false, hidden: false, locked: false },
      { id: uid('trk'), kind: 'audio', name: 'Audio 2', muted: false, hidden: false, locked: false },
    ],
    clips: [],
    markers: [],
  };
}

// ---- lookups ---------------------------------------------------------------------------------
/** Playback speed of a clip (1 = normal, 0.5 = half speed, 2 = double). */
export const speedOf = (c) => (c && c.speed > 0 ? c.speed : 1);
/** Length on the timeline: the part of the source it uses, divided by its speed. */
export const clipLength = (c) => (c.out - c.in) / speedOf(c);
export const clipEnd = (c) => c.start + clipLength(c);
export const findClip = (p, id) => p.clips.find((c) => c.id === id) || null;
export const findTrack = (p, id) => p.tracks.find((t) => t.id === id) || null;
export const trackClips = (p, trackId) =>
  p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);

export function projectDuration(p) {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

/** Longest the source of a clip can run (Infinity for pictures, titles and captions). */
export function mediaLength(p, mediaId) {
  const m = p.media[mediaId];
  if (!m) return Infinity;
  return m.kind === 'image' || !(m.duration > 0) ? Infinity : m.duration;
}

export const isGenerated = (c) => c.type === 'text' || c.type === 'captions';

/** What a clip is: 'video', 'image', 'audio', 'text' or 'captions'. */
export function clipKind(p, c) {
  if (isGenerated(c)) return c.type;
  return p.media[c.mediaId]?.kind || 'video';
}

/** Which track kind a media kind belongs on (titles and captions go on video tracks). */
export const trackKindFor = (mediaKind) => (mediaKind === 'audio' ? 'audio' : 'video');

export function isFree(p, trackId, start, end, ignoreId = null) {
  return !p.clips.some((c) => c.trackId === trackId && c.id !== ignoreId
    && start < clipEnd(c) - EPS && end > c.start + EPS);
}

/** Time a clip shows at timeline time t, in the clip's source (speed and playing backwards included). */
export function sourceTime(c, t) {
  const d = (t - c.start) * speedOf(c);
  return c.reverse ? c.out - d : c.in + d;
}

/** Timeline time at which a clip shows source time s (the other way round from sourceTime). */
export function timeOfSource(c, s) {
  return c.start + (c.reverse ? c.out - s : s - c.in) / speedOf(c);
}

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];

/**
 * Change a clip's speed (0.1 to 16). Its start stays; what comes after it on the same track moves so nothing
 * overlaps and no gap opens. Returns the clip, or null for pictures, titles and captions.
 */
export function setSpeed(p, clipId, speed) {
  const c = findClip(p, clipId);
  if (!c || isGenerated(c) || p.media[c.mediaId]?.kind === 'image') return null;
  const oldEnd = clipEnd(c);
  c.speed = clamp(Number(speed) || 1, 0.1, 16);
  if (Math.abs(c.speed - 1) < 1e-9) delete c.speed;
  const delta = clipEnd(c) - oldEnd;
  for (const x of p.clips) if (x.id !== c.id && x.trackId === c.trackId && x.start >= oldEnd - EPS) x.start = Math.max(0, x.start + delta);
  return c;
}

/** Play a clip backwards (or forwards again). Its transitions are dropped: they need footage in order. */
export function setReverse(p, clipId, on) {
  const c = findClip(p, clipId);
  if (!c || isGenerated(c) || p.media[c.mediaId]?.kind === 'image') return null;
  if (on) { c.reverse = true; delete c.transition; } else delete c.reverse;
  const next = p.clips.find((x) => x.trackId === c.trackId && x.transition && Math.abs(x.start - clipEnd(c)) < 1e-3);
  if (on && next) delete next.transition;
  return c;
}

/**
 * Freeze frame: hold the picture at `t` for `length` seconds. Splits the clip there, moves everything after it on
 * the same track along by `length`, and puts the still (`mediaId`, a picture already in the project) in the gap,
 * placed and sized as `look` says (the clip's own look at that moment). Near a clip's edge it holds the first or
 * last frame instead of splitting off a sliver. Returns the still's clip, or null.
 */
export function insertFreeze(p, clipId, t, mediaId, length = 2, look = {}) {
  const c = findClip(p, clipId);
  if (!c || isGenerated(c) || p.media[c.mediaId]?.kind !== 'video' || p.media[mediaId]?.kind !== 'image') return null;
  if (t < c.start - EPS || t > clipEnd(c) + EPS) return null;
  if (!splitClip(p, clipId, t)) t = t - c.start < clipEnd(c) - t ? c.start : clipEnd(c);
  length = Math.max(MIN_CLIP, Number(length) || 2);
  for (const x of p.clips) if (x.trackId === c.trackId && x.start >= t - EPS) x.start += length;
  const still = { id: uid('clp'), trackId: c.trackId, mediaId, start: t, in: 0, out: length,
    x: look.x ?? c.x, y: look.y ?? c.y, scale: look.scale ?? c.scale, opacity: look.opacity ?? c.opacity,
    volume: 1, fadeIn: 0, fadeOut: 0, freeze: true };
  const rot = look.rotation ?? c.rotation;
  if (rot) still.rotation = rot;
  if (c.fx) still.fx = structuredClone(c.fx);
  p.clips.push(still);
  return still;
}

export function clipsAt(p, t) {
  return p.clips.filter((c) => t >= c.start - EPS && t < clipEnd(c) - EPS);
}

// ---- media and tracks ------------------------------------------------------------------------
export function addMedia(p, info) {
  const id = info.id || uid('med');
  p.media[id] = {
    id,
    name: info.name || 'clip',
    kind: info.kind,
    duration: info.kind === 'image' ? null : Number(info.duration) || 0,
    width: info.width || 0,
    height: info.height || 0,
    hasAudio: info.kind === 'audio' ? true : Boolean(info.hasAudio),
    size: info.size || 0,
    mime: info.mime || '',
  };
  return p.media[id];
}

export function removeMedia(p, mediaId) {
  p.clips = p.clips.filter((c) => c.mediaId !== mediaId);
  delete p.media[mediaId];
}

export function addTrack(p, kind) {
  const same = p.tracks.filter((t) => t.kind === kind);
  const track = { id: uid('trk'), kind, name: `${kind === 'video' ? 'Video' : 'Audio'} ${same.length + 1}`,
    muted: false, hidden: false, locked: false };
  if (kind === 'video') p.tracks.unshift(track);   // new video tracks go on top
  else p.tracks.push(track);
  return track;
}

export function setTrackVolume(p, trackId, v) {
  const t = findTrack(p, trackId);
  if (!t) return null;
  t.volume = clamp(num(v, 1), 0, 2);
  if (Math.abs(t.volume - 1) < 1e-6) delete t.volume;
  return t;
}

export function removeTrack(p, trackId) {
  const t = findTrack(p, trackId);
  if (!t) return false;
  if (p.tracks.filter((x) => x.kind === t.kind).length <= 1) return false;  // keep at least one of each kind
  p.clips = p.clips.filter((c) => c.trackId !== trackId);
  p.tracks = p.tracks.filter((x) => x.id !== trackId);
  return true;
}

// ---- clips -----------------------------------------------------------------------------------
/**
 * Put media on the timeline. With no track given, picks the first suitable track that is free at `start`
 * (bottom video track first, like most editors). Returns the new clip, or null if the media is unknown.
 */
export function addClip(p, { mediaId, trackId = null, start = 0, length = null }) {
  const m = p.media[mediaId];
  if (!m) return null;
  const kind = trackKindFor(m.kind);
  const full = m.kind === 'image' ? IMAGE_DEFAULT : Math.max(MIN_CLIP, m.duration || IMAGE_DEFAULT);
  const len = Math.max(MIN_CLIP, Math.min(length || full, m.kind === 'image' ? Infinity : full));
  start = Math.max(0, start);
  let track = trackId ? findTrack(p, trackId) : null;
  if (track && track.kind !== kind) track = null;
  if (!track) {
    const candidates = p.tracks.filter((t) => t.kind === kind && !t.locked);
    const ordered = kind === 'video' ? [...candidates].reverse() : candidates;
    track = ordered.find((t) => isFree(p, t.id, start, start + len)) || null;
    if (!track) track = addTrack(p, kind);
  }
  if (!isFree(p, track.id, start, start + len)) start = nextFreeStart(p, track.id, start, len);
  const clip = { id: uid('clp'), trackId: track.id, mediaId, start, in: 0, out: len,
    x: 0, y: 0, scale: 1, opacity: 1, volume: 1, fadeIn: 0, fadeOut: 0 };
  p.clips.push(clip);
  return clip;
}

/** Earliest time >= `from` where a clip of `len` fits on the track. */
export function nextFreeStart(p, trackId, from, len, ignoreId = null) {
  let s = Math.max(0, from);
  for (const c of trackClips(p, trackId)) {
    if (c.id === ignoreId) continue;
    if (s + len <= c.start + EPS) break;
    if (s < clipEnd(c) - EPS) s = clipEnd(c);
  }
  return s;
}

/** First unlocked video track from the top that is free over [start, end), or a new track on top. */
export function topFreeVideoTrack(p, start, end, name = null) {
  // only tracks above every picture shown in this stretch, so the new clip is never hidden under one
  const covers = (t) => p.clips.some((c) => c.trackId === t.id && !isGenerated(c) && c.start < end - 1e-6 && clipEnd(c) > start + 1e-6);
  const firstCovered = p.tracks.findIndex((t) => t.kind === 'video' && !t.hidden && covers(t));
  const above = firstCovered < 0 ? p.tracks : p.tracks.slice(0, firstCovered);
  const free = above.find((t) => t.kind === 'video' && !t.locked && isFree(p, t.id, start, end)
    && !p.clips.some((c) => c.trackId === t.id && !isGenerated(c)));
  if (free) return free;
  const t = addTrack(p, 'video');
  if (name) t.name = name;
  return t;
}

/** Add a title at `start`, on a track above the footage. */
export function addTextClip(p, { text = 'Your title', style = {}, start = 0, length = 4, x = 0, y = 0, trackId = null,
  animIn = 'fade', animOut = 'fade' } = {}) {
  start = Math.max(0, start);
  let track = trackId ? findTrack(p, trackId) : null;
  if (!track || track.kind !== 'video' || track.locked || !isFree(p, track.id, start, start + length)) {
    track = topFreeVideoTrack(p, start, start + length, 'Titles');
  }
  const clip = { id: uid('txt'), type: 'text', trackId: track.id, mediaId: null, start, in: 0, out: length,
    text, style: { ...style }, animIn, animOut, animDur: 0.4, x, y, scale: 1, opacity: 1, volume: 0 };
  p.clips.push(clip);
  return clip;
}

/** Add a captions clip holding cues (times on the timeline). Goes on its own top track named Captions. */
export function addCaptionsClip(p, { cues = [], style = {}, wordHighlight = false, wordMode = null, y = null, start = null, end = null } = {}) {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const s0 = start ?? Math.max(0, Math.floor((sorted[0]?.start ?? 0) * 10) / 10);
  const s1 = end ?? Math.max(s0 + 1, (sorted[sorted.length - 1]?.end ?? s0 + 5) + 0.2);
  let track = p.tracks.find((t) => t.kind === 'video' && t.name === 'Captions' && !t.locked && isFree(p, t.id, s0, s1));
  if (!track) { track = addTrack(p, 'video'); track.name = 'Captions'; }
  const H = p.settings.height;
  const clip = { id: uid('cap'), type: 'captions', trackId: track.id, mediaId: null, start: s0, in: s0, out: s1,
    cues: sorted.map((c, i) => ({ id: c.id || `q${i + 1}`, start: c.start, end: c.end, text: c.text, ...(c.words ? { words: c.words } : {}) })),
    style: { ...style }, wordHighlight, x: 0, y: y ?? Math.round(H * 0.33), scale: 1, opacity: 1, volume: 0 };
  if (wordMode === 'single' || wordMode === 'karaoke') clip.wordMode = wordMode;
  p.clips.push(clip);
  return clip;
}

/** End of the last clip on a track (where an appended clip goes). */
export function trackEnd(p, trackId) {
  return trackClips(p, trackId).reduce((e, c) => Math.max(e, clipEnd(c)), 0);
}

export function deleteClips(p, ids) {
  const set = new Set(ids);
  p.clips = p.clips.filter((c) => !set.has(c.id));
}

/** Delete and close the gap: later clips on the same track move left by the removed length. */
export function rippleDelete(p, ids) {
  const set = new Set(ids);
  // right-most first, so each gap is closed using positions that are still true
  const removed = p.clips.filter((c) => set.has(c.id)).sort((a, b) => b.start - a.start);
  deleteClips(p, ids);
  for (const r of removed) {
    const len = clipLength(r);
    for (const c of p.clips) {
      if (c.trackId === r.trackId && c.start >= clipEnd(r) - EPS) c.start = Math.max(0, c.start - len);
    }
  }
}

/** Split a clip at timeline time t. Returns the new right-hand clip, or null if t is not inside it. */
export function splitClip(p, clipId, t) {
  const c = findClip(p, clipId);
  if (!c) return null;
  if (t <= c.start + MIN_CLIP - EPS || t >= clipEnd(c) - MIN_CLIP + EPS) return null;
  const cut = sourceTime(c, t);
  // forwards the left part ends at `cut`; backwards it starts there (it plays from out down to in)
  const right = c.reverse ? { ...structuredClone(c), id: uid('clp'), start: t, out: cut } : { ...structuredClone(c), id: uid('clp'), start: t, in: cut };
  delete right.transition;            // a transition belongs to the cut it was put on, not to the new one
  // fades stay at the outer ends: the fade in on the left part, the fade out on the right part
  for (const k of ['fadeIn', 'audioFadeIn']) if (right[k]) right[k] = 0;
  for (const k of ['fadeOut', 'audioFadeOut']) if (c[k]) c[k] = 0;
  if (c.reverse) c.in = cut; else c.out = cut;
  p.clips.push(right);
  return right;
}

/** Split every clip under the playhead on unlocked tracks (used when nothing is selected). */
export function splitAll(p, t) {
  const out = [];
  for (const c of [...p.clips]) {
    const tr = findTrack(p, c.trackId);
    if (tr && tr.locked) continue;
    const r = splitClip(p, c.id, t);
    if (r) out.push(r);
  }
  return out;
}

/** Limits for moving a clip's left or right edge, so it never overlaps a neighbour or runs past its source. */
export function trimBounds(p, c) {
  const neighbours = trackClips(p, c.trackId).filter((x) => x.id !== c.id);
  let prevEnd = 0;
  let nextStart = Infinity;
  for (const n of neighbours) {
    if (clipEnd(n) <= c.start + EPS) prevEnd = Math.max(prevEnd, clipEnd(n));
    if (n.start >= clipEnd(c) - EPS) nextStart = Math.min(nextStart, n.start);
  }
  const maxLen = isGenerated(c) ? Infinity : mediaLength(p, c.mediaId);
  const still = c.type === 'text' || (!isGenerated(c) && maxLen === Infinity);   // pictures and titles have no first or last frame
  const v = speedOf(c);
  // how much more source there is before the left edge and after the right edge (backwards: the other way)
  const roomLeft = c.reverse ? maxLen - c.out : c.in;
  const roomRight = c.reverse ? c.in : maxLen - c.out;
  return {
    // left edge: can't pass the previous clip, the timeline start, or the source's first frame
    minStart: still ? prevEnd : Math.max(prevEnd, c.start - roomLeft / v),
    maxStart: clipEnd(c) - MIN_CLIP,
    // right edge: can't pass the next clip or the source's last frame
    minEnd: c.start + MIN_CLIP,
    maxEnd: Math.min(nextStart, clipEnd(c) + roomRight / v),
  };
}

/** Pictures and titles have no first or last frame: their edges can go anywhere. */
const isStill = (p, c) => c.type === 'text' || (!isGenerated(c) && mediaLength(p, c.mediaId) === Infinity);

/** How far (timeline seconds) a clip's left and right edges can grow before its source runs out. */
export function sourceRoom(p, c) {
  if (isStill(p, c)) return { left: Infinity, right: Infinity };
  const maxLen = isGenerated(c) ? Infinity : mediaLength(p, c.mediaId);
  const v = speedOf(c);
  return c.reverse ? { left: (maxLen - c.out) / v, right: c.in / v } : { left: c.in / v, right: (maxLen - c.out) / v };
}

/** Put one edge of a clip at timeline time t, keeping the footage in place. No limits are checked. */
function setEdge(p, c, edge, t) {
  const v = speedOf(c);
  if (edge === 'in') {
    if (isStill(p, c)) c.out += c.start - t;          // pictures and titles: keep in at 0
    else if (c.reverse) c.out -= (t - c.start) * v;
    else c.in += (t - c.start) * v;
    c.start = t;
  } else if (c.reverse) c.in = c.out - (t - c.start) * v;
  else c.out = c.in + (t - c.start) * v;
}

/** Move the left ('in') or right ('out') edge of a clip to timeline time t, clamped. */
export function trimClip(p, clipId, edge, t) {
  const c = findClip(p, clipId);
  if (!c) return null;
  const b = trimBounds(p, c);
  if (edge === 'in') setEdge(p, c, 'in', clamp(t, b.minStart, b.maxStart));
  else setEdge(p, c, 'out', clamp(t, b.minEnd, b.maxEnd));
  return c;
}

/** Clips on the same track that start at or after time t (other than `skip`). */
const laterOnTrack = (p, c, t) => p.clips.filter((x) => x.id !== c.id && x.trackId === c.trackId && x.start >= t - EPS);

/**
 * Ripple trim: trim an edge and close (or open) the gap by moving everything after the clip on its track, so
 * nothing is left empty. For the left edge, t is where the edge was dragged to: the clip keeps its place, loses
 * (or gains) footage at its start, and what follows moves up.
 */
export function rippleTrim(p, clipId, edge, t) {
  const c = findClip(p, clipId);
  if (!c) return null;
  const oldEnd = clipEnd(c);
  const room = sourceRoom(p, c);
  const len = clipLength(c);
  const later = laterOnTrack(p, c, oldEnd);
  if (edge === 'in') {
    const d = clamp(t - c.start, -room.left, len - MIN_CLIP);   // > 0 cuts footage from the start
    const start = c.start;
    setEdge(p, c, 'in', start + d);
    c.start = start;
  } else setEdge(p, c, 'out', clamp(t, c.start + MIN_CLIP, oldEnd + room.right));
  const delta = clipEnd(c) - oldEnd;
  for (const x of later) x.start = Math.max(0, x.start + delta);
  return c;
}

/** The clip that starts exactly where c ends on the same track, if any. */
export function nextAdjacent(p, c) {
  return p.clips.find((x) => x.id !== c.id && x.trackId === c.trackId && Math.abs(x.start - clipEnd(c)) < 1e-3) || null;
}

/**
 * Roll edit: move the cut between two touching clips. The first gets longer by as much as the second gets
 * shorter (or the other way round); nothing else on the timeline moves.
 */
export function rollEdit(p, leftId, rightId, t) {
  const a = findClip(p, leftId); const b = findClip(p, rightId);
  if (!a || !b || a.trackId !== b.trackId || Math.abs(clipEnd(a) - b.start) > 1e-3) return null;
  const lo = Math.max(a.start + MIN_CLIP, b.start - sourceRoom(p, b).left);
  const hi = Math.min(clipEnd(b) - MIN_CLIP, clipEnd(a) + sourceRoom(p, a).right);
  const cut = clamp(t, lo, hi);
  setEdge(p, a, 'out', cut);
  setEdge(p, b, 'in', cut);
  return cut;
}

/**
 * Slip: show a different part of the footage in the same place on the timeline (start and length stay).
 * d is in timeline seconds: positive shows later footage.
 */
export function slipClip(p, clipId, d) {
  const c = findClip(p, clipId);
  if (!c || isStill(p, c) || isGenerated(c)) return null;
  const room = sourceRoom(p, c);
  const dd = clamp(d, -(c.reverse ? room.right : room.left), c.reverse ? room.left : room.right);
  const v = speedOf(c);
  const shift = (c.reverse ? -dd : dd) * v;
  c.in += shift; c.out += shift;
  return dd;
}

/**
 * Slide: move a clip along its track between its neighbours. The clip keeps its footage; the clip before it gets
 * longer or shorter to stay touching, and so does the clip after it. Returns how far it moved.
 */
export function slideClip(p, clipId, newStart) {
  const c = findClip(p, clipId);
  if (!c) return null;
  const a = p.clips.find((x) => x.id !== c.id && x.trackId === c.trackId && Math.abs(clipEnd(x) - c.start) < 1e-3) || null;
  const b = nextAdjacent(p, c);
  const others = trackClips(p, c.trackId).filter((x) => x.id !== c.id && x !== a && x !== b);
  const prevEnd = Math.max(0, ...others.filter((x) => clipEnd(x) <= c.start + EPS).map(clipEnd));
  const nextStart = Math.min(Infinity, ...others.filter((x) => x.start >= clipEnd(c) - EPS).map((x) => x.start));
  let lo = a ? -(clipLength(a) - MIN_CLIP) : -(c.start - prevEnd);
  let hi = b ? clipLength(b) - MIN_CLIP : nextStart - clipEnd(c);
  if (a) hi = Math.min(hi, sourceRoom(p, a).right);
  if (b) lo = Math.max(lo, -sourceRoom(p, b).left);
  const d = clamp(newStart - c.start, lo, hi);
  if (a) setEdge(p, a, 'out', clipEnd(a) + d);
  if (b) setEdge(p, b, 'in', b.start + d);
  c.start += d;
  return d;
}

// ---- markers ---------------------------------------------------------------------------------
export const MARKER_COLORS = ['#ff8a3d', '#4cc38a', '#4ea1ff', '#e5c547', '#e5609c'];

/** Add a marker at time t (one per frame: an existing one there is returned instead). */
export function addMarker(p, t, { note = '', color = MARKER_COLORS[0] } = {}) {
  p.markers = p.markers || [];
  const fps = p.settings.fps || 30;
  const near = p.markers.find((m) => Math.abs(m.t - t) < 0.5 / fps);
  if (near) return near;
  const m = { id: uid('mrk'), t: Math.max(0, t), note: String(note).slice(0, 200), color };
  p.markers.push(m);
  p.markers.sort((x, y) => x.t - y.t);
  return m;
}

export function removeMarker(p, id) {
  const n = (p.markers || []).length;
  p.markers = (p.markers || []).filter((m) => m.id !== id);
  return p.markers.length !== n;
}

export function setMarker(p, id, props) {
  const m = (p.markers || []).find((x) => x.id === id);
  if (!m) return null;
  if (props.t !== undefined) m.t = Math.max(0, Number(props.t) || 0);
  if (props.note !== undefined) m.note = String(props.note).slice(0, 200);
  if (props.color !== undefined && MARKER_COLORS.includes(props.color)) m.color = props.color;
  p.markers.sort((x, y) => x.t - y.t);
  return m;
}

/** The next marker after t (dir 1) or the one before it (dir -1). */
export function markerNear(p, t, dir) {
  const ms = p.markers || [];
  const eps = 1e-3;
  return dir > 0 ? ms.find((m) => m.t > t + eps) || null : [...ms].reverse().find((m) => m.t < t - eps) || null;
}

/**
 * Move a clip to a new start (and optionally another track of the same kind). If the spot is taken, the clip
 * goes to the nearest free spot on that track. Returns false if the move is not allowed.
 */
export function moveClip(p, clipId, newStart, newTrackId = null) {
  const c = findClip(p, clipId);
  if (!c) return false;
  const trackId = newTrackId || c.trackId;
  const tr = findTrack(p, trackId);
  if (!tr || tr.locked || tr.kind !== trackKindFor(clipKind(p, c))) return false;
  const len = clipLength(c);
  let s = Math.max(0, newStart);
  if (!isFree(p, trackId, s, s + len, c.id)) {
    const after = nextFreeStart(p, trackId, s, len, c.id);
    const before = prevFreeStart(p, trackId, s, len, c.id);
    s = before !== null && Math.abs(before - s) <= Math.abs(after - s) ? before : after;
  }
  c.start = s;
  c.trackId = trackId;
  return true;
}

/** Latest time <= `from` where a clip of `len` fits on the track, or null. */
export function prevFreeStart(p, trackId, from, len, ignoreId = null) {
  let s = from;
  const clips = trackClips(p, trackId).filter((c) => c.id !== ignoreId).reverse();
  for (const c of clips) {
    if (s >= clipEnd(c) - EPS) break;
    if (s + len > c.start + EPS) s = c.start - len;
  }
  return s >= -EPS && isFree(p, trackId, Math.max(0, s), Math.max(0, s) + len, ignoreId) ? Math.max(0, s) : null;
}

/** Snap time t to the nearest clip edge or extra point within `threshold` seconds. */
export function snapTime(p, t, threshold, { ignoreId = null, extra = [] } = {}) {
  let best = t;
  let bestD = threshold;
  const points = [0, ...extra];
  for (const c of p.clips) {
    if (c.id === ignoreId) continue;
    points.push(c.start, clipEnd(c));
  }
  for (const pt of points) {
    const d = Math.abs(pt - t);
    if (d < bestD) { bestD = d; best = pt; }
  }
  return best;
}

export function setClipProps(p, clipId, props) {
  const c = findClip(p, clipId);
  if (!c) return null;
  if ('x' in props) c.x = num(props.x, c.x);
  if ('y' in props) c.y = num(props.y, c.y);
  if ('scale' in props) c.scale = clamp(num(props.scale, c.scale), 0.01, 20);
  if ('opacity' in props) c.opacity = clamp(num(props.opacity, c.opacity), 0, 1);
  if ('volume' in props) c.volume = clamp(num(props.volume, c.volume), 0, 2);
  if ('fadeIn' in props) c.fadeIn = clamp(num(props.fadeIn, 0), 0, 10);
  if ('fadeOut' in props) c.fadeOut = clamp(num(props.fadeOut, 0), 0, 10);
  if ('text' in props && c.type === 'text') c.text = String(props.text).slice(0, 2000);
  if ('style' in props && isGenerated(c)) c.style = { ...(c.style || {}), ...props.style };
  for (const k of ['animIn', 'animOut']) if (k in props && c.type === 'text') c[k] = String(props[k]);
  if ('animDur' in props && c.type === 'text') c.animDur = clamp(num(props.animDur, 0.4), 0.05, 3);
  if ('wordHighlight' in props && c.type === 'captions') c.wordHighlight = Boolean(props.wordHighlight);
  if ('wordMode' in props && c.type === 'captions') { if (['single', 'karaoke'].includes(props.wordMode)) c.wordMode = props.wordMode; else delete c.wordMode; }
  if ('keepPitch' in props) { if (props.keepPitch === false) c.keepPitch = false; else delete c.keepPitch; }
  if ('audioFadeIn' in props) c.audioFadeIn = clamp(num(props.audioFadeIn, 0), 0, 10);
  if ('audioFadeOut' in props) c.audioFadeOut = clamp(num(props.audioFadeOut, 0), 0, 10);
  if ('soundType' in props) { if (['voice', 'music', 'effects'].includes(props.soundType)) c.soundType = props.soundType; else delete c.soundType; }
  if ('duck' in props) {
    if (!props.duck) delete c.duck;
    else c.duck = { on: true, amount: clamp(num(props.duck.amount ?? c.duck?.amount, 14), 3, 30) };
  }
  return c;
}

// ---- transitions -------------------------------------------------------------------------------
const CUT_EPS = 1e-3;
const visualMedia = (p, c) => !isGenerated(c) && ['video', 'image'].includes(p.media[c.mediaId]?.kind);

/** The clip that ends exactly where c starts on the same track (a cut), if both are pictures or video. */
export function prevAdjacent(p, c) {
  if (!visualMedia(p, c)) return null;
  return p.clips.find((x) => x.id !== c.id && x.trackId === c.trackId && Math.abs(clipEnd(x) - c.start) < CUT_EPS && visualMedia(p, x)) || null;
}

export const MIN_TRANSITION = 0.1;

/** A clip's transition as it will play: { type, dur, a, b, t0, t1 }, or null if it has none or the cut is gone. */
export function transitionOf(p, c) {
  if (!c.transition || !c.transition.type) return null;
  const a = prevAdjacent(p, c);
  if (!a || a.reverse || c.reverse) return null;
  const dur = Math.min(c.transition.dur || 0.6, 2 * clipLength(a), 2 * clipLength(c), 4);
  if (dur < MIN_TRANSITION) return null;
  return { type: c.transition.type, dur, a, b: c, t0: c.start - dur / 2, t1: c.start + dur / 2 };
}

/** Put a transition on the cut where clip `clipId` starts (type null removes it). */
export function setTransition(p, clipId, type, dur = 0.6) {
  const c = findClip(p, clipId);
  if (!c) return false;
  if (!type) { delete c.transition; return true; }
  if (!prevAdjacent(p, c)) return false;
  c.transition = { type, dur: clamp(Number(dur) || 0.6, MIN_TRANSITION, 4) };
  return true;
}

/** Every cut on video tracks where a transition could go: [{ a, b, at }]. */
export function cuts(p) {
  const out = [];
  for (const c of p.clips) {
    const a = prevAdjacent(p, c);
    if (a) out.push({ a, b: c, at: c.start });
  }
  return out.sort((x, y) => x.at - y.at);
}

export function setFx(p, clipId, patch) {
  const c = findClip(p, clipId);
  if (!c || isGenerated(c)) return null;
  const fx = { ...(c.fx || {}) };
  for (const k of ['brightness', 'contrast', 'saturation', 'temperature']) if (k in patch) fx[k] = clamp(num(patch[k], 0), -100, 100);
  if ('blur' in patch) fx.blur = clamp(num(patch.blur, 0), 0, 60);
  if ('key' in patch) fx.key = patch.key ? { on: true, color: '#00b140', similarity: 0.12, blend: 0.08, ...(fx.key || {}), ...patch.key } : null;
  c.fx = fx;
  return c;
}

// ---- checking a project (used on import and by the server) -----------------------------------
export function validate(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return ['Not a project'];
  const s = p.settings || {};
  if (!(s.width >= 16 && s.width <= 7680 && s.height >= 16 && s.height <= 4320)) errors.push('Bad frame size');
  if (!(s.fps > 0 && s.fps <= 120)) errors.push('Bad frame rate');
  const tracks = new Map((p.tracks || []).map((t) => [t.id, t]));
  for (const c of p.clips || []) {
    const m = (p.media || {})[c.mediaId];
    if (!m && !isGenerated(c)) { errors.push(`Clip ${c.id} uses missing media`); continue; }
    if (c.type === 'captions' && !Array.isArray(c.cues)) errors.push(`Captions ${c.id} have no cue list`);
    const t = tracks.get(c.trackId);
    if (!t) errors.push(`Clip ${c.id} is on a missing track`);
    else if (t.kind !== trackKindFor(m ? m.kind : 'text')) errors.push(`Clip ${c.id} is on the wrong kind of track`);
    for (const k of ['start', 'in', 'out', 'x', 'y', 'scale', 'opacity', 'volume']) {
      if (!Number.isFinite(c[k])) errors.push(`Clip ${c.id} has a bad ${k}`);
    }
    if (c.out - c.in < MIN_CLIP - EPS) errors.push(`Clip ${c.id} is too short`);
    if ((c.in < -EPS && c.type !== 'captions') || c.start < -EPS) errors.push(`Clip ${c.id} starts before zero`);
  }
  for (const t of p.tracks || []) {
    const list = trackClips(p, t.id);
    for (let i = 1; i < list.length; i++) {
      if (list[i].start < clipEnd(list[i - 1]) - 1e-3) errors.push(`Clips overlap on ${t.name}`);
    }
  }
  return errors;
}

/** Bring an older or hand-edited project up to the current shape (fills defaults). */
export function normalize(p) {
  p.version = VERSION;
  p.settings = { width: 1920, height: 1080, fps: 30, background: '#000000', ...(p.settings || {}) };
  p.media = p.media || {};
  p.tracks = p.tracks || [];
  p.clips = (p.clips || []).map((c) => ({ x: 0, y: 0, scale: 1, opacity: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...c }));
  p.markers = Array.isArray(p.markers) ? p.markers.filter((m) => m && Number.isFinite(m.t)).map((m) => ({ id: m.id || uid('mrk'), t: Math.max(0, m.t), note: String(m.note || '').slice(0, 200), color: MARKER_COLORS.includes(m.color) ? m.color : MARKER_COLORS[0] })) : [];
  return p;
}

// ---- helpers ---------------------------------------------------------------------------------
export function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

export function formatTime(t, fps = 30, withFrames = true) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const totalFrames = Math.round(t * fps);
  const f = totalFrames % fps;
  const s = Math.floor(totalFrames / fps);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const base = h ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  return withFrames ? `${base}:${String(f).padStart(2, '0')}` : base;
}

/** Round a time to the nearest frame boundary. */
export const toFrame = (t, fps) => Math.round(t * fps) / fps;
