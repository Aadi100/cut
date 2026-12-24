// Screens for transitions and effects: the Effects tab on the left, and the Transition and Effects cards in the
// clip settings on the right. Edits go through model.js (setTransition, setFx) like every other change.

import { clipLength, cuts, findClip, isGenerated, prevAdjacent, setFx, setTransition, transitionOf } from './model.js';
import { LOOKS, TRANSITIONS, applyColor, fxOf, hasColor } from './effects.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DEFAULT_DUR = 0.6;

// ---- which cut a transition goes on --------------------------------------------------------------
/**
 * The clip whose start is the cut to use: the selected clip's start if it follows another clip, else the
 * selected clip's end if another clip follows it, else the cut nearest the playhead. Null when there is no cut.
 */
export function targetCut(p, selected, time) {
  if (selected && !isGenerated(selected)) {
    if (prevAdjacent(p, selected)) return selected;
    const next = cuts(p).find((k) => k.a.id === selected.id);
    if (next) return next.b;
  }
  const all = cuts(p);
  if (!all.length) return null;
  return all.reduce((best, k) => (Math.abs(k.at - time) < Math.abs(best.at - time) ? k : best)).b;
}

export function applyTransition(app, type) {
  const p = app.project;
  const b = targetCut(p, app.selectedClip(), app.state.time);
  if (!b) {
    app.toast('Put two clips end to end on one track first. A transition goes on the cut between them.', 5000);
    return false;
  }
  const dur = b.transition?.dur || DEFAULT_DUR;
  setTransition(p, b.id, type, dur);
  app.state.selection = new Set([b.id]);
  app.commit('Add transition');
  const tr = transitionOf(p, b);
  if (tr) app.seek(Math.max(0, tr.t0 - 0.25));
  app.toast(`${TRANSITIONS[type]} added. Press play to watch it.`);
  return true;
}

export function applyLook(app, key) {
  const ids = [...app.state.selection].filter((id) => {
    const c = findClip(app.project, id);
    return c && !isGenerated(c) && app.project.media[c.mediaId]?.kind !== 'audio';
  });
  if (!ids.length) { app.toast('Select a video or picture clip first, then pick a look.'); return false; }
  const look = LOOKS[key].fx;
  for (const id of ids) {
    setFx(app.project, id, { brightness: 0, contrast: 0, saturation: 0, temperature: 0, ...look });
    findClip(app.project, id).fx.look = key;
  }
  app.commit('Apply look');
  return true;
}

// ---- left panel: Effects tab -------------------------------------------------------------------------
export function renderEffectsTab(app) {
  const grid = $('#transition-grid');
  if (grid && !grid.childElementCount) {
    grid.replaceChildren(...Object.entries(TRANSITIONS).map(([type, label]) => {
      const b = document.createElement('button');
      b.className = 'tr-tile';
      b.dataset.type = type;
      b.title = `${label}: add on the cut at the selected clip, or the cut nearest the playhead`;
      b.innerHTML = `<span class="tr-prev t-${type}" aria-hidden="true"><i class="a"></i><i class="b"></i></span><span class="tr-label">${esc(label)}</span>`;
      b.addEventListener('click', () => applyTransition(app, type));
      return b;
    }));
  }
  renderLooks(app);
}

const lookCache = new Map();
function sampleCanvas() {
  const c = document.createElement('canvas');
  c.width = 112; c.height = 64;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient?.(0, 0, 0, 64);
  if (sky?.addColorStop) { sky.addColorStop(0, '#6aa7d8'); sky.addColorStop(0.55, '#f3c58a'); sky.addColorStop(1, '#4b6b3c'); }
  g.fillStyle = sky?.addColorStop ? sky : '#9fb8cf';
  g.fillRect(0, 0, 112, 64);
  g.fillStyle = '#e46b3a'; g.beginPath(); g.arc(80, 30, 10, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#2f4a2a'; g.fillRect(0, 48, 112, 16);
  g.fillStyle = '#d9d2c3'; g.fillRect(18, 34, 16, 18);
  return c;
}

function loadImage(src) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}

/** Look tiles show the selected clip's own first frame with each look applied (or a sample picture). */
export async function renderLooks(app) {
  try { await drawLooks(app); } catch (e) { console.warn('Look previews', e); }
}

async function drawLooks(app) {
  const grid = $('#look-grid');
  if (!grid) return;
  const c = app.selectedClip();
  const src = c && !isGenerated(c) ? app.poster(c.mediaId) : null;
  const key = src || 'sample';
  if (grid.dataset.src === key && grid.childElementCount) { markLook(grid, c); return; }
  grid.dataset.src = key;
  let base = lookCache.get(key);
  if (!base) {
    const img = src ? await loadImage(src) : null;
    base = document.createElement('canvas');
    base.width = 112; base.height = 64;
    const g = base.getContext('2d');
    if (img) {
      const s = Math.max(112 / img.width, 64 / img.height);
      g.drawImage(img, (112 - img.width * s) / 2, (64 - img.height * s) / 2, img.width * s, img.height * s);
    } else g.drawImage(sampleCanvas(), 0, 0);
    lookCache.set(key, base);
  }
  if (grid.dataset.src !== key) return;            // the selection changed while the picture loaded
  grid.replaceChildren(...Object.entries(LOOKS).map(([k, look]) => {
    const b = document.createElement('button');
    b.className = 'look-tile';
    b.dataset.look = k;
    const cv = document.createElement('canvas');
    cv.width = 112; cv.height = 64;
    const g = cv.getContext('2d');
    g.drawImage(base, 0, 0);
    const fx = fxOf({ fx: look.fx });
    if (hasColor(fx)) {
      try {
        const im = g.getImageData(0, 0, 112, 64);
        applyColor(im.data, fx);
        g.putImageData(im, 0, 0);
      } catch { /* a picture from another site can't be read back */ }
    }
    b.append(cv);
    const lab = document.createElement('span');
    lab.className = 'look-label';
    lab.textContent = look.label;
    b.append(lab);
    b.addEventListener('click', () => applyLook(app, k));
    return b;
  }));
  markLook(grid, c);
}

function markLook(grid, c) {
  const cur = c?.fx?.look || (c && !hasColor(fxOf(c)) ? 'none' : null);
  grid.querySelectorAll('.look-tile').forEach((b) => b.classList.toggle('on', b.dataset.look === cur));
}

// ---- right panel: clip settings ----------------------------------------------------------------------
const slider = (label, key, value, { min, max, step = 1, unit = '', attr = 'data-fx' } = {}) => `
  <label class="field"><span>${label}</span>
    <input type="range" ${attr}="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
    <span class="num"><input type="number" ${attr}="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label} value"><em>${unit}</em></span></label>`;

export function transitionCardHtml(p, c) {
  const prev = prevAdjacent(p, c);
  const tr = transitionOf(p, c);
  if (!prev) {
    return `<section class="insp-card" data-card="transition"><h4>Transition in</h4>
      <p class="card-hint">Move this clip so it starts right where another clip ends on the same track. Then you can blend the two here.</p></section>`;
  }
  const type = tr ? tr.type : '';
  const opts = [`<option value="">None (straight cut)</option>`,
    ...Object.entries(TRANSITIONS).map(([k, l]) => `<option value="${k}"${k === type ? ' selected' : ''}>${esc(l)}</option>`)].join('');
  const max = Math.max(0.1, Math.min(4, 2 * clipLength(prev), 2 * clipLength(c)));
  const dur = tr ? tr.dur : Math.min(DEFAULT_DUR, max);
  return `<section class="insp-card" data-card="transition"><h4>Transition in ${tr ? '<button data-fxact="tr-remove" title="Back to a straight cut">Remove</button>' : ''}</h4>
    <label class="field-col"><span>From the clip before</span><select data-tr="type">${opts}</select></label>
    ${tr ? slider('Length', 'dur', Number(dur.toFixed(2)), { min: 0.1, max: Number(max.toFixed(2)), step: 0.05, unit: 's', attr: 'data-tr' }) : ''}
    ${tr ? '<div class="insp-row"><button class="btn small" data-fxact="tr-preview">Play transition</button></div>' : ''}</section>`;
}

export function effectsCardHtml(c) {
  const fx = fxOf(c);
  const key = fx.key && fx.key.on ? fx.key : null;
  const looks = Object.entries(LOOKS).map(([k, l]) => `<button class="chip${(fx.look || (hasColor(fx) ? '' : 'none')) === k ? ' on' : ''}" data-look="${k}">${esc(l.label)}</button>`).join('');
  return `<section class="insp-card" data-card="effects"><h4>Colour <button data-fxact="fx-reset" title="Back to the original colours, no blur">Reset</button></h4>
    <div class="chips look-chips">${looks}</div>
    ${slider('Brightness', 'brightness', Math.round(fx.brightness), { min: -100, max: 100 })}
    ${slider('Contrast', 'contrast', Math.round(fx.contrast), { min: -100, max: 100 })}
    ${slider('Saturation', 'saturation', Math.round(fx.saturation), { min: -100, max: 100 })}
    ${slider('Warmth', 'temperature', Math.round(fx.temperature), { min: -100, max: 100 })}
    ${slider('Blur', 'blur', Number(fx.blur.toFixed(1)), { min: 0, max: 40, step: 0.5, unit: 'px' })}
  </section>
  <section class="insp-card" data-card="key"><h4>Green screen <label class="switch" title="Remove a solid background colour"><input type="checkbox" data-fxact="key-toggle"${key ? ' checked' : ''}><span></span></label></h4>
    ${key ? `<div class="key-color">
        <input type="color" data-key="color" value="${esc(key.color)}" aria-label="Colour to remove">
        <span class="key-hex">${esc(key.color.toUpperCase())}</span>
        ${'EyeDropper' in globalThis ? '<button class="btn small" data-fxact="key-pick" title="Click anywhere in the preview to take its colour">Pick from preview</button>' : ''}
        <button class="chip" data-keycolor="#00b140" title="Studio green">Green</button><button class="chip" data-keycolor="#0047bb" title="Studio blue">Blue</button>
      </div>
      ${slider('Strength', 'similarity', Math.round(key.similarity * 100), { min: 1, max: 60, unit: '%', attr: 'data-key' })}
      ${slider('Soft edge', 'blend', Math.round(key.blend * 100), { min: 0, max: 50, unit: '%', attr: 'data-key' })}
      <p class="card-hint">Raise Strength until the background is gone, then add a little Soft edge for smooth hair and edges.</p>`
    : '<p class="card-hint">Turn on to remove a green or blue background and show the track underneath.</p>'}
  </section>`;
}

/** Wire up the cards made above. rebuild() redraws the clip settings after a change that alters the cards. */
export function bindFxCards(app, box, c, rebuild) {
  const p = app.project;
  const live = () => { app.player.requestDraw(); app.player._apply?.(app.player.playing); };
  const sync = (inp, attr) => box.querySelectorAll(`input[${attr}="${inp.getAttribute(attr)}"]`).forEach((o) => { if (o !== inp) o.value = inp.value; });

  box.querySelectorAll('input[data-fx]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const clip = setFx(p, c.id, { [inp.dataset.fx]: Number(inp.value) });
      if (clip && inp.dataset.fx !== 'blur') delete clip.fx.look;
      sync(inp, 'data-fx');
      box.querySelectorAll('.look-chips .chip').forEach((b) => b.classList.remove('on'));
      live();
    });
    inp.addEventListener('change', () => app.commit('Change effect'));
  });
  box.querySelectorAll('.look-chips [data-look]').forEach((b) => b.addEventListener('click', () => {
    app.state.selection = new Set([c.id]);
    applyLook(app, b.dataset.look);
  }));
  box.querySelectorAll('input[data-key]').forEach((inp) => {
    const k = inp.dataset.key;
    const val = () => (k === 'color' ? inp.value : Number(inp.value) / 100);
    inp.addEventListener('input', () => {
      setFx(p, c.id, { key: { [k]: val() } });
      if (k === 'color') { const h = box.querySelector('.key-hex'); if (h) h.textContent = inp.value.toUpperCase(); } else sync(inp, 'data-key');
      live();
    });
    inp.addEventListener('change', () => app.commit('Change green screen'));
  });
  box.querySelectorAll('[data-keycolor]').forEach((b) => b.addEventListener('click', () => {
    setFx(p, c.id, { key: { color: b.dataset.keycolor } });
    app.commit('Change green screen');
    rebuild();
  }));
  const trType = box.querySelector('select[data-tr="type"]');
  trType?.addEventListener('change', () => {
    const cur = c.transition?.dur || DEFAULT_DUR;
    setTransition(p, c.id, trType.value || null, cur);
    app.commit(trType.value ? 'Add transition' : 'Remove transition');
    rebuild();
  });
  box.querySelectorAll('input[data-tr="dur"]').forEach((inp) => {
    inp.addEventListener('input', () => {
      if (c.transition) c.transition.dur = Math.max(0.1, Math.min(4, Number(inp.value) || DEFAULT_DUR));
      sync(inp, 'data-tr');
      live();
      app.timeline.render();
    });
    inp.addEventListener('change', () => app.commit('Change transition'));
  });
  box.querySelectorAll('[data-fxact]').forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', async () => {
    const a = el.dataset.fxact;
    if (a === 'tr-remove') { setTransition(p, c.id, null); app.commit('Remove transition'); rebuild(); }
    if (a === 'tr-preview') {
      const tr = transitionOf(p, c);
      if (tr) { app.seek(Math.max(0, tr.t0 - 0.6)); app.player.play?.(); }
    }
    if (a === 'fx-reset') { c.fx = c.fx?.key ? { key: c.fx.key } : {}; app.commit('Reset effects'); rebuild(); }
    if (a === 'key-toggle') { setFx(p, c.id, { key: el.checked ? {} : null }); app.commit('Green screen'); rebuild(); }
    if (a === 'key-pick') {
      try {
        const r = await new globalThis.EyeDropper().open();
        setFx(p, c.id, { key: { color: r.sRGBHex.slice(0, 7) } });
        app.commit('Change green screen');
        rebuild();
      } catch { /* cancelled */ }
    }
  }));
}

// ---- timeline: marks on the cuts ---------------------------------------------------------------------
/** Marks for one track row: a band for each transition and a small add button on each bare cut. */
export function cutMarks(p, trackId, pps) {
  const out = [];
  for (const k of cuts(p)) {
    if (k.b.trackId !== trackId) continue;
    const tr = transitionOf(p, k.b);
    if (tr) {
      out.push({ kind: 'transition', clipId: k.b.id, left: tr.t0 * pps, width: Math.max(14, tr.dur * pps), label: TRANSITIONS[tr.type] || tr.type });
    } else {
      out.push({ kind: 'cut', clipId: k.b.id, left: k.at * pps, width: 0, label: 'Add a transition' });
    }
  }
  return out;
}

