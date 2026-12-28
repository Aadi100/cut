// The Smart tools card in the clip settings: cut pauses, even out voices, find the beat, auto reframe.

import { fillerRanges, cutFillers } from './fillers.js';
import { clipEnd, isGenerated } from './model.js';
import { soundType, audible } from './audio.js';
import { findPauses, cutPauses, evenVolumes, findBeats, clipBeats, fitToBeats, columnActivity, busiestCentre, smoothPath, reframeClip } from './smart.js';
import { loadMediabunny } from './export.js';
import { matchable, matchColors } from './colormatch.js';
import { cameraGroup, switchToSpeaker } from './multicam.js';
import { applyZoomPlan, zoomPlan } from './autozoom.js';

const PAUSES = { short: { label: 'Short', min: 0.4 }, normal: { label: 'Normal', min: 0.7 }, long: { label: 'Long', min: 1.2 } };

const esc = (x) => String(x).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const fmt = (s) => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

/** Beat times on the timeline from every music clip whose beat has been found (for snapping and marks). */
export function timelineBeats(p) {
  const out = [];
  for (const c of p.clips) {
    const m = p.media[c.mediaId];
    if (m?.beats) out.push(...clipBeats(c, m.beats));
  }
  return out.sort((a, b) => a - b);
}

export function smartCardHtml(app, c) {
  const p = app.project;
  const m = p.media[c.mediaId];
  if (!m || isGenerated(c)) return '';
  const rows = [];
  const pk = app.peaksOf(c.mediaId);
  const sound = m.kind === 'audio' || (m.kind === 'video' && m.hasAudio);
  if (sound && soundType(p, c) === 'voice') {
    const mode = app.state.pauseMode || 'normal';
    const pauses = pk ? findPauses(pk, c.in, c.out, { minPause: PAUSES[mode].min }) : [];
    const total = pauses.reduce((s, [a, b]) => s + (b - a), 0);
    const chips = Object.entries(PAUSES).map(([k, v]) => `<button class="chip${k === mode ? ' on' : ''}" data-pausemode="${k}">${v.label}</button>`).join('');
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Cut pauses</b><span>${!pk ? 'Listening…' : pauses.length ? `${pauses.length} pause${pauses.length === 1 ? '' : 's'}, ${fmt(total)}` : 'No pauses found'}</span></div>
      <div class="chips pause-chips" role="group" aria-label="Which pauses">${chips}</div>
      <button class="btn small wide" data-smart="pauses"${pauses.length ? '' : ' disabled'}>${pauses.length ? `Cut ${pauses.length} pause${pauses.length === 1 ? '' : 's'}` : 'Nothing to cut'}</button></div>`);
    const hasWords = p.clips.some((x) => x.type === 'captions' && x.cues?.some((q) => q.words?.length));
    const fillers = hasWords ? fillerRanges(p) : [];
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Cut filler words</b><span>${!hasWords ? 'Add captions first' : fillers.length ? `${fillers.length} found` : 'None found'}</span></div>
      <button class="btn small wide" data-smart="fillers"${fillers.length ? '' : ' disabled'} title="Um, uh, you know, matlab, yaani: cut by their exact times in the captions">${fillers.length ? `Cut ${fillers.length} um${fillers.length === 1 ? '' : 's'} and uh${fillers.length === 1 ? '' : 's'}` : 'Nothing to cut'}</button></div>`);
    const voices = p.clips.filter((x) => audible(p, x) && soundType(p, x) === 'voice').length;
    if (voices > 1) {
      rows.push(`<div class="smart-row"><div class="smart-head"><b>Even out voices</b><span>${voices} voice clips</span></div>
        <button class="btn small wide" data-smart="even">Make all voices equally loud</button></div>`);
    }
  }
  if (sound && soundType(p, c) === 'music') {
    const b = m.beats;
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Beat</b><span>${b ? `${Math.round(b.bpm)} beats a minute` : 'Not found yet'}</span></div>
      ${b ? `<div class="beat-row"><select data-beatper aria-label="Beats per picture"><option value="1">Every beat</option><option value="2" selected>Every 2 beats</option><option value="4">Every 4 beats</option><option value="8">Every 8 beats</option></select>
        <button class="btn small" data-smart="fitbeats">Cut pictures to the beat</button></div>
        <p class="card-hint">Clips also snap to the beat marks while you drag.</p>`
        : `<button class="btn small wide" data-smart="beats"${pk ? '' : ' disabled'}>${pk ? 'Find the beat' : 'Listening…'}</button>`}</div>`);
  }
  if (m.kind === 'video' || m.kind === 'image') {
    const { width: W, height: H } = p.settings;
    const wider = (m.width / m.height) > (W / H) * 1.05;
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Auto reframe</b><span>${wider ? 'Follows the action' : 'Fits already'}</span></div>
      ${wider ? `<button class="btn small wide" data-smart="reframe"${m.kind === 'video' ? '' : ' disabled'}>${m.kind === 'video' ? 'Fill the frame and follow the action' : 'Works on videos'}</button>`
        : '<p class="card-hint">For an upright video from wide footage, use the Vertical short template first, then reframe each clip here.</p>'}</div>`);
  }
  if (m.kind === 'video') {
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Auto zoom</b><span>For screen recordings</span></div>
      <button class="btn small wide" data-smart="autozoom" title="Zooms in where something small changes, like typing or a click, and back out when the page changes">Zoom in where things happen</button></div>`);
  }
  const cams = cameraGroup(p, c);
  if (cams.length >= 2) {
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Switch cameras</b><span>${cams.length} cameras with their own sound</span></div>
      <button class="btn small wide" data-smart="multicam" title="For podcasts and interviews: the picture follows whoever is talking; all the sound keeps playing">Cut to whoever is talking</button></div>`);
  }
  const others = (m.kind === 'video' || m.kind === 'image') ? matchable(p).filter((x) => x.id !== c.id) : [];
  if (others.length) {
    const opts = others.sort((a, b) => a.start - b.start).map((x) => `<option value="${esc(x.id)}">${esc(p.media[x.mediaId]?.name || 'Clip')} at ${clock(x.start)}</option>`).join('');
    rows.push(`<div class="smart-row"><div class="smart-head"><b>Match colour</b><span>${others.length + 1} picture clips</span></div>
      <label class="field-col"><span>Look like</span><select data-matchref aria-label="Clip to match">${opts}</select></label>
      <div class="beat-row"><button class="btn small" data-smart="matchthis">Match this clip</button>
        <button class="btn small" data-smart="matchall" title="Every other picture clip takes this clip's colour">Match all to this</button></div></div>`);
  }
  if (!rows.length) return '';
  return `<section class="insp-card" data-card="smart"><h4>Smart tools</h4>${rows.join('')}</section>`;
}

export function bindSmartCard(app, box, c, rebuild) {
  box.querySelectorAll('[data-pausemode]').forEach((b) => b.addEventListener('click', () => { app.state.pauseMode = b.dataset.pausemode; rebuild(); }));
  box.querySelectorAll('[data-smart]').forEach((b) => b.addEventListener('click', async () => {
    const what = b.dataset.smart;
    const p = app.project;
    if (what === 'fillers') {
      const r = cutFillers(p);
      app.commit('Cut filler words');
      app.toast(`Cut ${r.count} filler word${r.count === 1 ? '' : 's'}: ${fmt(r.seconds)} shorter. Undo brings them back.`, 5000);
      return;
    }
    if (what === 'pauses') {
      const pauses = findPauses(app.peaksOf(c.mediaId), c.in, c.out, { minPause: PAUSES[app.state.pauseMode || 'normal'].min });
      const cut = cutPauses(p, c.id, pauses);
      app.commit('Cut pauses');
      app.toast(`Cut ${pauses.length} pause${pauses.length === 1 ? '' : 's'}: the clip is ${fmt(cut)} shorter. Undo brings them back.`, 5000);
    }
    if (what === 'even') {
      const ids = p.clips.filter((x) => audible(p, x) && soundType(p, x) === 'voice').map((x) => x.id);
      const vols = evenVolumes(p, ids, app.peaksOf);
      for (const [id, v] of vols) p.clips.find((x) => x.id === id).volume = v;
      app.commit('Even out voices');
      app.toast(vols.size ? `Set the volume of ${vols.size} voice clip${vols.size === 1 ? '' : 's'} so they sound equally loud.` : 'No speech found to compare yet.');
    }
    if (what === 'beats') {
      const res = findBeats(app.peaksOf(c.mediaId), 0, Infinity);
      if (!res) { app.toast('No steady beat found in this sound.'); return; }
      p.media[c.mediaId].beats = res;
      app.commit('Find the beat');
      app.toast(`Found the beat: about ${Math.round(res.bpm)} beats a minute. Beat marks are on the clip.`);
    }
    if (what === 'fitbeats') {
      const per = Number(box.querySelector('[data-beatper]')?.value || 2);
      const beats = clipBeats(c, p.media[c.mediaId].beats);
      const track = busiestVideoTrack(p, c.start, clipEnd(c));
      if (!track) { app.toast('Put some pictures or videos over the music first.'); return; }
      const n = fitToBeats(p, track.id, beats, per, c.start);
      app.commit('Cut to the beat');
      app.toast(`${n} clip${n === 1 ? '' : 's'} on ${track.name} now change on the beat.`);
    }
    if (what === 'reframe') await autoReframe(app, c);
    if (what === 'autozoom') { await autoZoom(app, c, app.sampleFrames || sampleFrames); return; }
    if (what === 'multicam') {
      const r = switchToSpeaker(p, cameraGroup(p, c), app.peaksOf);
      if (!r) { app.toast('Still reading the sound of each camera. Try again in a moment.'); return; }
      app.commit('Switch to the speaker');
      app.toast(`The picture now follows whoever is talking: ${r.switches} switch${r.switches === 1 ? '' : 'es'} across ${r.cameras} cameras. Undo puts it back.`, 5000);
      return;
    }
    if (what === 'matchthis' || what === 'matchall') {
      const ref = what === 'matchthis' ? box.querySelector('[data-matchref]')?.value : c.id;
      const ids = what === 'matchthis' ? [c.id] : matchable(p).map((x) => x.id);
      const busy = app.toast('Comparing the colours…', 0);
      busy.classList?.add('busy');
      try {
        const n = await matchColors(app, ref, ids, { sample: app.sampleColor || sampleColor });
        busy.remove?.();
        if (!n) { app.toast('Couldn’t read the pictures. Import the files again and try once more.'); return; }
        app.commit('Match colour');
        app.toast(`${n === 1 ? 'The clip now matches' : `${n} clips now match`}. The values are in Colour, so you can fine-tune them. Undo puts them back.`, 5000);
      } catch { busy.remove?.(); app.toast('Couldn’t read the pictures for colour matching.'); }
    }
  }));
}

/** Zoom a screen recording in where small things happen. Returns how many zooms; records one undo step. */
export async function autoZoom(app, c, sample = sampleFrames, { commit = true, quiet = false } = {}) {
  const file = await app.getFile(c.mediaId);
  if (!file) { if (!quiet) app.toast('The file for this clip is missing. Import it again.'); return 0; }
  const busy = quiet ? null : app.toast('Watching the screen for where things happen…', 0);
  busy?.classList?.add('busy');
  try {
    const step = Math.max(0.25, (c.out - c.in) / 600);
    const times = [];
    for (let t = c.in; t <= c.out - 0.01; t += step) times.push(+t.toFixed(3));
    const frames = await sample(file, times);
    if (frames.length < 3) throw new Error('no frames');
    const n = applyZoomPlan(app.project, c, zoomPlan(frames));
    if (n && commit) app.commit('Auto zoom');
    if (!quiet) app.toast(n ? `Added ${n} zoom${n === 1 ? '' : 's'} where things happen on screen. They're keyframes, so you can fine-tune them.` : 'No small, steady changes found to zoom in on.', 5000);
    return n;
  } catch {
    if (!quiet) app.toast('This browser couldn’t read frames from that video. Try Chrome or Edge.', 6000);
    return 0;
  } finally { busy?.remove?.(); }
}

/** The video track with the most pictures and videos over a stretch of time. */
export function busiestVideoTrack(p, a, b) {
  let best = null; let bestN = 0;
  for (const t of p.tracks.filter((x) => x.kind === 'video')) {
    const n = p.clips.filter((x) => x.trackId === t.id && !isGenerated(x) && x.start < b && clipEnd(x) > a).length;
    if (n > bestN) { best = t; bestN = n; }
  }
  return best;
}

/**
 * Look at small frames of the clip every half second and work out where the action is.
 * sample(file, times) -> [{ t, gray, w, h }] can be swapped in tests.
 */
export async function autoReframe(app, c, sample = sampleFrames, { commit = true, quiet = false } = {}) {
  const p = app.project;
  const m = p.media[c.mediaId];
  const file = await app.getFile(c.mediaId);
  if (!file) { app.toast('The file for this clip is missing. Import it again.'); return 0; }
  const busy = app.toast('Looking for the action…', 0);
  busy.classList?.add('busy');
  try {
    const step = Math.max(0.33, (c.out - c.in) / 240);
    const times = [];
    for (let t = c.in; t <= c.out + 1e-6; t += step) times.push(Math.min(c.out - 0.01, t));
    const frames = await sample(file, times);
    if (!frames.length) throw new Error('no frames');
    const { width: W, height: H } = p.settings;
    const frac = Math.min(1, (W / H) / (m.width / m.height));     // how much of the width shows
    const pts = [];
    let prev = null;
    for (const f of frames) {
      const cols = columnActivity(f.gray, f.w, f.h, prev && prev.w === f.w ? prev.gray : null);
      pts.push({ t: f.t, c: busiestCentre(cols, frac) });
      prev = f;
    }
    const path = smoothPath(pts, { speed: 0.2, span: 1.5 });
    const n = reframeClip(p, c, path);
    if (commit) app.commit('Auto reframe');
    if (!quiet) app.toast(n ? 'Reframed: the clip fills the frame and follows the action. Fine tune the keyframes if you like.' : 'This clip already fills the frame.', 5000);
    return n;
  } catch (e) {
    app.toast('This browser couldn’t read frames from that video. Try Chrome or Edge.', 6000);
    return 0;
  } finally { busy.remove?.(); }
}

/** Small grey frames at the given source times, read with Mediabunny (decodes only what's needed). */
/** Frames for colour work: a picture file gives itself once; a video gives sampleFrames. */
export async function sampleColor(file, times, m) {
  if (m?.kind !== 'image') return sampleFrames(file, times);
  const bmp = await createImageBitmap(file);
  const w = 96; const h = Math.max(8, Math.round((96 * bmp.height) / bmp.width));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return [{ t: 0, w, h, rgba: ctx.getImageData(0, 0, w, h).data }];
}

export async function sampleFrames(file, times) {
  const mb = await loadMediabunny();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) return [];
  const first = await track.getFirstTimestamp();
  const w = 96; const h = Math.max(8, Math.round((96 * track.displayHeight) / track.displayWidth));
  const sink = new mb.CanvasSink(track, { width: w, height: h, poolSize: 1 });
  const out = [];
  let i = 0;
  for await (const fr of sink.canvasesAtTimestamps(times.map((t) => t + first))) {
    const t = times[i++];
    if (!fr) continue;
    const ctx = fr.canvas.getContext('2d', { willReadFrequently: true });
    const d = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let k = 0, j = 0; k < gray.length; k++, j += 4) gray[k] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    out.push({ t, gray, w, h, rgba: new Uint8ClampedArray(d) });
  }
  return out;
}
