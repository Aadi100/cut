// Speed card in the inspector: slow motion, fast forward, backwards, pitch, and freeze frame.
import { SPEEDS, clipLength, formatTime, insertFreeze, setClipProps, setReverse, setSpeed, sourceTime, speedOf } from './model.js';
import { ANIM_PROPS, valueAt } from './keys.js';

const label = (v) => `${+v.toFixed(2)}×`;

/** Speed as a slider position: equal steps per doubling, 0.1× at the left, 16× at the right, 1× near the middle. */
export const speedToSlider = (v) => Math.round(Math.log2(v) * 100) / 100;
export const sliderToSpeed = (x) => {
  const v = 2 ** Number(x);
  // snap to the round speeds people pick most
  const near = SPEEDS.find((s) => Math.abs(s - v) / s < 0.04);
  return near ?? Math.round(v * 100) / 100;
};

export function speedCardHtml(app, c) {
  const m = app.project.media[c.mediaId];
  if (!m || m.kind === 'image') return '';
  const v = speedOf(c);
  const sound = m.kind === 'audio' || m.hasAudio;
  const fps = app.project.settings.fps;
  const chips = SPEEDS.map((s) => `<button class="chip${Math.abs(s - v) < 1e-6 ? ' on' : ''}" data-speed="${s}" aria-pressed="${Math.abs(s - v) < 1e-6}">${label(s)}</button>`).join('');
  return `<section class="insp-card" data-card="speed"><h4>Speed${v !== 1 || c.reverse ? ' <button data-spact="reset" title="Normal speed, forwards">Reset</button>' : ''}</h4>
    <div class="chips speed-chips">${chips}</div>
    <label class="field"><span>Custom</span>
      <input type="range" data-spd min="${speedToSlider(0.1)}" max="${speedToSlider(16)}" step="0.01" value="${speedToSlider(v)}" aria-label="Speed">
      <span class="num"><input type="number" data-spd-num min="0.1" max="16" step="0.05" value="${+v.toFixed(2)}" aria-label="Speed value"><em>×</em></span></label>
    <div class="duck-row"><span>Play backwards</span><label class="switch" title="Play this clip from its end to its start"><input type="checkbox" data-spact="reverse"${c.reverse ? ' checked' : ''}><span></span></label></div>
    ${sound ? `<div class="duck-row"><span>Keep voice pitch</span><label class="switch" title="On: voices sound normal at any speed. Off: faster sounds higher, slower sounds lower, like a tape"><input type="checkbox" data-spact="pitch"${c.keepPitch !== false ? ' checked' : ''}><span></span></label></div>` : ''}
    <p class="speed-note">${v === 1 && !c.reverse ? 'Plays at normal speed.' : `Now ${formatTime(clipLength(c), fps)} long${v !== 1 ? `, ${v < 1 ? 'slow motion' : 'sped up'}` : ''}${c.reverse ? ', backwards' : ''}.`}${c.reverse && sound ? ' Sound plays backwards in the export; the preview is silent while it does.' : ''}</p>
    ${m.kind === 'video' ? '<div class="insp-row"><button class="btn small" data-spact="freeze" title="Hold the picture at the playhead for 2 seconds">Freeze frame</button></div>' : ''}
  </section>`;
}

export function bindSpeedCard(app, box, c, rebuild) {
  const card = box.querySelector('[data-card="speed"]');
  if (!card) return;
  const apply = (v, live = false) => {
    setSpeed(app.project, c.id, v);
    app.player.sync();
    app.timeline.render?.();
    if (!live) { app.commit('Change speed'); rebuild(); }
  };
  card.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => apply(Number(b.dataset.speed))));
  const range = card.querySelector('[data-spd]');
  const num = card.querySelector('[data-spd-num]');
  range.addEventListener('input', () => { const v = sliderToSpeed(range.value); num.value = v; apply(v, true); });
  range.addEventListener('change', () => apply(sliderToSpeed(range.value)));
  num.addEventListener('change', () => apply(Number(num.value) || 1));
  card.querySelectorAll('[data-spact]').forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', async () => {
    const a = el.dataset.spact;
    if (a === 'reset') { setSpeed(app.project, c.id, 1); setReverse(app.project, c.id, false); }
    if (a === 'reverse') {
      const had = Boolean(c.transition);
      setReverse(app.project, c.id, el.checked);
      if (el.checked && had) app.toast('Backwards clips can\'t have a transition, so it was taken off.');
    }
    if (a === 'pitch') setClipProps(app.project, c.id, { keepPitch: el.checked });
    if (a === 'freeze') { await freezeFrame(app, c); return; }
    app.player.sync();
    app.commit(a === 'pitch' ? 'Change pitch' : 'Change speed');
    rebuild();
  }));
}

/** The clip's picture at timeline time t as a PNG, at the source's own size. */
export async function grabFrame(app, c, t) {
  const m = app.project.media[c.mediaId];
  const src = sourceTime(c, t);
  let el = app.player.els.get(c.id)?.el;
  // the preview may be showing a light editing copy: take the still from the full-size original when it can play
  const small = el && m.width && el.videoWidth && el.videoWidth < m.width && m.playable !== false;
  if (!el || !el.videoWidth || small) {
    el = document.createElement('video');
    el.muted = true; el.preload = 'auto';
    el.src = small ? await app.store.url(m.id) : app.player.urlFor ? await app.player.urlFor(m) : await app.store.url(m.id);
    await new Promise((ok, no) => { el.onloadeddata = ok; el.onerror = () => no(new Error('Could not open the video to take the frame')); });
  }
  if (Math.abs(el.currentTime - src) > 1 / 120) {
    await new Promise((ok) => { el.addEventListener('seeked', ok, { once: true }); el.currentTime = src; });
  }
  const w = m.width || el.videoWidth; const h = m.height || el.videoHeight;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(el, 0, 0, w, h);
  return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('Could not save the frame'))), 'image/png'));
}

/** Hold the frame under the playhead for 2 seconds, pushing the rest of the track along. */
export async function freezeFrame(app, c, length = 2) {
  const t = Math.min(Math.max(app.state.time, c.start), c.start + clipLength(c));
  if (app.player.playing) app.player.pause();
  try {
    const blob = await grabFrame(app, c, t);
    const m = app.project.media[c.mediaId];
    const name = `${m.name.replace(/\.[^.]+$/, '')} still ${formatTime(sourceTime(c, t), app.project.settings.fps).replace(/[:]/g, '.')}.png`;
    const [id] = await app.importFiles([new File([blob], name, { type: 'image/png' })], { quiet: true, busyText: 'Taking the frame…' });
    if (!id) return null;
    const S = sourceTime(c, t);
    const look = {};
    for (const k of ANIM_PROPS) look[k] = valueAt(c, k, S);
    const still = insertFreeze(app.project, c.id, t, id, length, look);
    if (!still) { app.toast('Put the playhead over the clip to freeze a frame'); return null; }
    app.state.selection = new Set([still.id]);
    app.commit('Freeze frame');
    app.toast('Frame held for 2 seconds. Drag its edge to make it longer or shorter.');
    return still;
  } catch (e) {
    app.toast(e.message || 'Could not take the frame', 6000);
    return null;
  }
}
