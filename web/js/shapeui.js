// Crop, mask and blend card in the inspector.
import { BLENDS, BLEND_HINTS, MASK_DEFAULT, MASK_SHAPES, cleanCrop, cleanMask, cropOf, inTransition, maskOf } from './shape.js';

const slider = (label, key, value, { min, max, step = 1, unit = '%', attr } = {}) => `
  <label class="field"><span>${label}</span>
    <input type="range" ${attr}="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
    <span class="num"><input type="number" ${attr}="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label} value"><em>${unit}</em></span></label>`;
const pct = (v) => Math.round(v * 1000) / 10;

export function shapeCardHtml(app, c) {
  const m = app.project.media[c.mediaId];
  if (!m || m.kind === 'audio') return '';
  const cr = cropOf(c) || { l: 0, t: 0, r: 0, b: 0 };
  const mk = maskOf(c);
  const blend = c.blend && BLENDS[c.blend] ? c.blend : 'normal';
  const joined = inTransition(app.project, c);
  const shapes = [['none', 'None'], ...Object.entries(MASK_SHAPES)]
    .map(([k, l]) => `<button class="chip${(mk ? mk.shape : 'none') === k ? ' on' : ''}" data-mask-shape="${k}" aria-pressed="${(mk ? mk.shape : 'none') === k}">${l}</button>`).join('');
  return `<section class="insp-card" data-card="crop"><h4>Crop${cropOf(c) ? ' <button data-shact="crop-reset" title="Show the whole picture">Reset</button>' : ''}</h4>
    ${slider('Left', 'l', pct(cr.l), { min: 0, max: 45, step: 0.5, attr: 'data-crop' })}
    ${slider('Right', 'r', pct(cr.r), { min: 0, max: 45, step: 0.5, attr: 'data-crop' })}
    ${slider('Top', 't', pct(cr.t), { min: 0, max: 45, step: 0.5, attr: 'data-crop' })}
    ${slider('Bottom', 'b', pct(cr.b), { min: 0, max: 45, step: 0.5, attr: 'data-crop' })}
    <div class="insp-row"><button class="btn small" data-shact="crop-bars" title="Hide black bars at the top and bottom of a wide picture">Trim black bars</button><button class="btn small" data-shact="crop-square" title="Crop to a square from the middle">Square</button></div>
  </section>
  <section class="insp-card" data-card="mask"><h4>Mask</h4>
    <div class="chips mask-chips">${shapes}</div>
    ${mk ? `${slider('Across', 'x', pct(mk.x), { min: -50, max: 150, step: 0.5, attr: 'data-mask' })}
      ${slider('Up and down', 'y', pct(mk.y), { min: -50, max: 150, step: 0.5, attr: 'data-mask' })}
      ${slider('Width', 'w', pct(mk.w), { min: 2, max: 200, step: 0.5, attr: 'data-mask' })}
      ${slider('Height', 'h', pct(mk.h), { min: 2, max: 200, step: 0.5, attr: 'data-mask' })}
      ${slider('Soft edge', 'feather', pct(mk.feather), { min: 0, max: 30, step: 0.5, attr: 'data-mask' })}
      <div class="duck-row"><span>Hide inside instead</span><label class="switch" title="Show everything except the shape"><input type="checkbox" data-shact="mask-invert"${mk.invert ? ' checked' : ''}><span></span></label></div>`
    : '<p class="card-hint">Show only part of the picture, like a circle around a face or a box for a split screen. The track below shows through the rest.</p>'}
  </section>
  <section class="insp-card" data-card="blend"><h4>Blend</h4>
    <label class="field select-field"><span>Mode</span><select data-blend aria-label="Blend mode"${joined ? ' disabled' : ''}>${Object.entries(BLENDS).map(([k, l]) => `<option value="${k}"${k === blend ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="card-hint">${joined ? 'This clip has a transition, so it mixes normally. Take the transition off to use a blend mode.'
      : blend !== 'normal' ? BLEND_HINTS[blend] : 'Mix this picture with the tracks below it, for light leaks, textures and double exposures.'}</p>
  </section>`;
}

export function bindShapeCards(app, box, c, rebuild) {
  const m = app.project.media[c.mediaId];
  const live = () => { app.player.requestDraw(); app.player._apply?.(app.player.playing); };
  const sync = (inp, attr) => box.querySelectorAll(`input[${attr}="${inp.getAttribute(attr)}"]`).forEach((o) => { if (o !== inp) o.value = inp.value; });
  box.querySelectorAll('input[data-crop]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const cr = { l: 0, t: 0, r: 0, b: 0, ...(c.crop || {}), [inp.dataset.crop]: Number(inp.value) / 100 };
      const clean = cleanCrop(cr);
      if (clean) c.crop = clean; else delete c.crop;
      sync(inp, 'data-crop');
      live();
    });
    inp.addEventListener('change', () => { app.commit('Crop'); rebuild(); });
  });
  box.querySelectorAll('input[data-mask]').forEach((inp) => {
    inp.addEventListener('input', () => {
      c.mask = cleanMask({ ...maskOf(c), [inp.dataset.mask]: Number(inp.value) / 100 });
      sync(inp, 'data-mask');
      live();
    });
    inp.addEventListener('change', () => app.commit('Change mask'));
  });
  box.querySelectorAll('[data-mask-shape]').forEach((b) => b.addEventListener('click', () => {
    const s = b.dataset.maskShape;
    if (s === 'none') delete c.mask;
    else c.mask = cleanMask({ ...(maskOf(c) || MASK_DEFAULT), shape: s });
    app.commit(s === 'none' ? 'Remove mask' : 'Add mask');
    rebuild();
  }));
  box.querySelector('select[data-blend]')?.addEventListener('change', (e) => {
    if (e.target.value === 'normal') delete c.blend; else c.blend = e.target.value;
    app.commit('Change blend');
    rebuild();
  });
  box.querySelectorAll('[data-shact]').forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', () => {
    const a = el.dataset.shact;
    if (a === 'crop-reset') delete c.crop;
    if (a === 'mask-invert') c.mask = cleanMask({ ...maskOf(c), invert: el.checked });
    if (a === 'crop-bars' || a === 'crop-square') {
      const w = m.width || 16; const h = m.height || 9;
      if (a === 'crop-square') {
        const side = Math.min(w, h);
        c.crop = cleanCrop({ l: (w - side) / 2 / w, r: (w - side) / 2 / w, t: (h - side) / 2 / h, b: (h - side) / 2 / h });
      } else {
        // a 2.39:1 film picture inside this frame: the bars above and below it
        const inner = Math.min(h, w / 2.39);
        const bar = (h - inner) / 2 / h;
        c.crop = cleanCrop({ ...(c.crop || {}), t: bar, b: bar });
      }
      if (!c.crop) delete c.crop;
    }
    app.commit(a.startsWith('crop') ? 'Crop' : 'Change mask');
    rebuild();
  }));
}
