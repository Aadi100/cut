// The Brand tab: your colours, fonts and logo, and templates that use them.

import { addMedia } from './model.js';
import { TEMPLATES, addLogoClip, applyBrand, applyTemplate, cleanBrand, inkOn, logoPlacement, solidPng } from './brand.js';
import { FONTS, fontString, makeStyle } from './text.js';

const $ = (s, r = document) => r.querySelector(s);
const LS = 'rcut.brand';
const LOGO_ID = 'brand-logo';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function loadBrand() {
  try { return cleanBrand(JSON.parse(localStorage.getItem(LS) || 'null')); } catch { return cleanBrand(null); }
}
export function saveBrand(b) { try { localStorage.setItem(LS, JSON.stringify(b)); } catch { /* storage full */ } }

/** The project's media id for a plain colour picture, made on first use. */
export function solidMedia(app, hex) {
  const name = `Colour ${hex.toUpperCase()}.png`;
  const have = Object.values(app.project.media).find((m) => m.name === name && m.kind === 'image');
  if (have) return have.id;
  const bytes = solidPng(hex, 16, 9);
  const file = new File([bytes], name, { type: 'image/png' });
  const m = addMedia(app.project, { kind: 'image', name, width: 16, height: 9, duration: null, hasAudio: false, size: file.size, mime: 'image/png' });
  m.poster = `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
  app.available.add(m.id);
  app._pendingPuts = (app._pendingPuts || []).concat(app.store.put(m.id, file));
  return m.id;
}

async function logoFile(app) { return app.store.get(LOGO_ID); }

/** Bring the brand logo into the project (once) and return its media id, or null if there is no logo. */
async function logoMedia(app) {
  const f = await logoFile(app);
  if (!f) return null;
  const have = Object.values(app.project.media).find((m) => m.brandLogo);
  if (have && app.available.has(have.id)) return have.id;
  const [id] = await app.importFiles([new File([f], app.brand.logoName || 'Logo.png', { type: f.type || 'image/png' })], { quiet: true });
  if (id) app.project.media[id].brandLogo = true;
  return id || null;
}

// ---- template thumbnails: small drawings in the kit's colours -----------------------------------------
function thumb(kind, brand) {
  const W = 176; const H = 99;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  if (!g || !g.fillRect) return c;
  const [main, dark, light] = brand.colors;
  const font = (role, px) => fontString(makeStyle({ font: role === 'h' ? brand.heading : brand.body, weight: role === 'h' ? 700 : 400 }), px);
  const text = (s, x, y, px, role, color, align = 'center') => { g.font = font(role, px); g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(s, x, y); };
  const photo = (x, y, w, h, hue) => {
    const gr = g.createLinearGradient?.(0, y, 0, y + h);
    if (gr?.addColorStop) { gr.addColorStop(0, `hsl(${hue} 55% 62%)`); gr.addColorStop(1, `hsl(${hue + 30} 45% 32%)`); g.fillStyle = gr; } else g.fillStyle = `hsl(${hue} 50% 45%)`;
    g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath?.(); g.arc?.(x + w * 0.72, y + h * 0.35, h * 0.12, 0, 7); g.fill?.();
  };
  if (kind === 'slideshow') {
    photo(0, 0, W, H, 200);
    g.globalAlpha = 0.55; photo(W * 0.55, 0, W * 0.45, H, 20); g.globalAlpha = 1;
    text('Our story', W / 2, H / 2, 20, 'h', light);
  } else if (kind === 'intro') {
    g.fillStyle = dark; g.fillRect(0, 0, W, H);
    g.fillStyle = main; g.fillRect(W / 2 - 9, H * 0.22, 18, 18);
    text(brand.name || 'Your title', W / 2, H * 0.62, 19, 'h', light);
  } else if (kind === 'outro') {
    g.fillStyle = dark; g.fillRect(0, 0, W, H);
    text('Thanks for watching', W / 2, H * 0.42, 15, 'h', light);
    g.fillStyle = main; g.fillRect(W / 2 - 46, H * 0.62, 92, 18);
    text('Subscribe', W / 2, H * 0.62 + 9, 10, 'b', inkOn(main, brand));
  } else if (kind === 'lower') {
    photo(0, 0, W, H, 160);
    g.fillStyle = main; g.fillRect(12, H * 0.66, 82, 24);
    text(brand.name || 'Your name', 18, H * 0.66 + 8, 9, 'b', inkOn(main, brand), 'left');
    text('Your role', 18, H * 0.66 + 17, 7, 'b', inkOn(main, brand), 'left');
  } else if (kind === 'quote') {
    g.fillStyle = main; g.fillRect(0, 0, W, H);
    g.font = '700 15px "Playfair Display", serif'; g.fillStyle = inkOn(main, brand); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('“Make it simple,', W / 2, H * 0.4); g.fillText('but significant.”', W / 2, H * 0.58);
  } else if (kind === 'vertical') {
    g.fillStyle = '#0b0c0f'; g.fillRect(0, 0, W, H);
    photo(W / 2 - 28, 6, 56, H - 12, 260);
    g.strokeStyle = main; g.lineWidth = 2; g.strokeRect?.(W / 2 - 28, 6, 56, H - 12);
  }
  return c;
}

// ---- the tab -----------------------------------------------------------------------------------------------
export function renderBrandTab(app) {
  const box = $('#brand-kit');
  if (!box) return;
  const b = app.brand;
  const fontOpts = (sel, rtlOk) => FONTS.filter((f) => rtlOk || !f.rtl).map((f) => `<option value="${esc(f.family)}"${f.family === sel ? ' selected' : ''}>${esc(f.label)}</option>`).join('');
  const corners = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' };
  box.innerHTML = `
    <label class="field-col"><span>Name</span><input id="brand-name" type="text" maxlength="80" placeholder="Your name or your company" value="${esc(b.name)}"></label>
    <div class="field-col"><span>Colours</span>
      <div class="swatches">
        ${['Main', 'Dark', 'Light'].map((l, i) => `<label class="swatch" title="${l} colour"><input type="color" data-color="${i}" value="${b.colors[i]}" aria-label="${l} colour"><em>${l}</em></label>`).join('')}
      </div></div>
    <div class="row2">
      <label class="field-col"><span>Headings</span><select id="brand-heading">${fontOpts(b.heading, true)}</select></label>
      <label class="field-col"><span>Text</span><select id="brand-body">${fontOpts(b.body, true)}</select></label>
    </div>
    <div class="brand-sample" style="background:${b.colors[1]}">
      <span style="font:${fontString(makeStyle({ font: b.heading, weight: 700 }), 22)};color:${b.colors[2]}">${esc(b.name || 'Your title')}</span>
      <span style="font:${fontString(makeStyle({ font: b.body, weight: 400 }), 12)};color:${b.colors[2]};opacity:.8">A line of text in your font</span>
      <i style="background:${b.colors[0]}"></i>
    </div>
    <div class="field-col"><span>Logo</span>
      <div class="logo-row">
        <div id="brand-logo-prev" class="logo-prev">${app.brandLogoUrl ? `<img src="${app.brandLogoUrl}" alt="Your logo">` : '<span>No logo</span>'}</div>
        <div class="logo-btns">
          <button id="brand-logo-pick" class="btn small">${app.brandLogoUrl ? 'Change logo' : 'Upload logo'}</button>
          ${app.brandLogoUrl ? '<button id="brand-logo-clear" class="btn small ghost">Remove</button>' : ''}
          <input id="brand-logo-file" type="file" accept="image/png,image/svg+xml,image/webp,image/jpeg" hidden>
        </div>
      </div>
      ${app.brandLogoUrl ? `<div class="corner-pick" role="group" aria-label="Logo corner">${Object.entries(corners).map(([k, l]) => `<button class="corner c-${k}${b.logo.corner === k ? ' on' : ''}" data-corner="${k}" title="${l}" aria-label="${l}"></button>`).join('')}</div>
      <label class="field"><span>Logo size</span><input type="range" id="brand-logo-size" min="4" max="40" value="${Math.round(b.logo.size * 100)}" aria-label="Logo size"><span class="num"><em>${Math.round(b.logo.size * 100)}%</em></span></label>
      <button id="brand-logo-add" class="btn wide">Put the logo on the whole video</button>` : '<p class="card-hint">A PNG with a see-through background looks best.</p>'}
    </div>
    <button id="brand-apply" class="btn primary wide">Use my brand on all titles</button>`;
  const changed = (rerender = true) => { saveBrand(app.brand); renderTemplates(app); if (rerender) renderBrandTab(app); };
  $('#brand-name').addEventListener('change', (e) => { app.brand.name = e.target.value.trim().slice(0, 80); changed(); });
  box.querySelectorAll('[data-color]').forEach((inp) => inp.addEventListener('change', () => { app.brand.colors[Number(inp.dataset.color)] = inp.value; changed(); }));
  $('#brand-heading').addEventListener('change', (e) => { app.brand.heading = e.target.value; changed(); });
  $('#brand-body').addEventListener('change', (e) => { app.brand.body = e.target.value; changed(); });
  $('#brand-logo-pick').addEventListener('click', () => $('#brand-logo-file').click());
  $('#brand-logo-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    await setBrandLogo(app, f);
    renderBrandTab(app); renderTemplates(app);
  });
  $('#brand-logo-clear')?.addEventListener('click', async () => {
    await app.store.remove(LOGO_ID);
    app.brandLogoUrl = null; delete app.brand.logoName;
    changed();
  });
  box.querySelectorAll('[data-corner]').forEach((bt) => bt.addEventListener('click', () => { app.brand.logo.corner = bt.dataset.corner; changed(); }));
  $('#brand-logo-size')?.addEventListener('change', (e) => { app.brand.logo.size = Number(e.target.value) / 100; changed(); });
  $('#brand-logo-add')?.addEventListener('click', () => addLogoToVideo(app));
  $('#brand-apply').addEventListener('click', () => {
    const n = applyBrand(app.project, app.brand);
    if (!n) { app.toast('There are no titles or captions to change yet.'); return; }
    app.commit('Use brand');
    app.toast(`Your fonts and colours are on ${n} title${n === 1 ? '' : 's'} and caption${n === 1 ? '' : 's'}.`);
  });
}

export async function setBrandLogo(app, file) {
  await app.store.put(LOGO_ID, file);
  app.brand.logoName = file.name;
  saveBrand(app.brand);
  if (app.brandLogoUrl?.startsWith('blob:')) URL.revokeObjectURL(app.brandLogoUrl);
  app.brandLogoUrl = URL.createObjectURL(file);
}

export async function addLogoToVideo(app) {
  if (!app.project.clips.length) { app.toast('Add some footage first, then put your logo on it.'); return null; }
  const id = await logoMedia(app);
  if (!id) { app.toast('Upload a logo first.'); return null; }
  const old = app.project.clips.filter((c) => c.mediaId === id);
  if (old.length) {
    // already there: move it to the chosen corner and size instead of adding another
    const m = app.project.media[id];
    for (const c of old) Object.assign(c, logoPlacement(app.brand, m.width || 1, m.height || 1, app.project.settings.width, app.project.settings.height));
    app.commit('Move logo');
    app.toast('Logo moved.');
    return old[0];
  }
  const c = addLogoClip(app.project, id, app.brand);
  if (c) { app.state.selection = new Set([c.id]); app.commit('Add logo'); app.toast('Logo added on its own track for the whole video.'); }
  return c;
}

export function renderTemplates(app) {
  const grid = $('#template-grid');
  if (!grid) return;
  grid.replaceChildren(...Object.entries(TEMPLATES).map(([k, t]) => {
    const b = document.createElement('button');
    b.className = 'tpl-tile';
    b.dataset.template = k;
    b.title = t.hint;
    const cv = thumb(k, app.brand);
    cv.className = 'tpl-thumb';
    const lab = document.createElement('span');
    lab.className = 'tpl-label';
    lab.textContent = t.label;
    const hint = document.createElement('span');
    hint.className = 'tpl-hint';
    hint.textContent = t.hint;
    b.append(cv, lab, hint);
    b.addEventListener('click', () => useTemplate(app, k));
    return b;
  }));
}

export async function useTemplate(app, kind) {
  const p = app.project;
  const used = new Set(p.clips.map((c) => c.mediaId));
  const pictures = Object.values(p.media).filter((m) => m.kind === 'image' && !m.brandLogo && !/^Colour #/.test(m.name) && app.available.has(m.id)).map((m) => m.id).slice(0, 40);
  const music = Object.values(p.media).find((m) => m.kind === 'audio' && !m.voiceover && !used.has(m.id) && app.available.has(m.id))?.id || null;
  const logo = ['intro', 'outro'].includes(kind) ? await logoMedia(app) : null;
  const at = kind === 'slideshow' && !p.clips.length ? 0 : app.state.time;
  const res = applyTemplate(p, kind, { brand: app.brand, at, pictures, music, logo, solid: (hex) => solidMedia(app, hex) });
  await Promise.all(app._pendingPuts || []);
  app._pendingPuts = [];
  if (!res.ids.length && kind !== 'vertical') { app.toast(res.message || 'Nothing to add.'); return res; }
  if (kind === 'vertical') app._fillSettings();
  app.state.selection = new Set(res.ids.slice(-1));
  app.commit(`Template: ${TEMPLATES[kind].label}`);
  app.player.resize();
  await app.player.sync();
  if (kind !== 'vertical') app.seek(res.at);
  app.timeline.zoomToFit();
  app.toast(res.message, 5000);
  return res;
}

export async function startBrand(app) {
  app.brand = loadBrand();
  const f = await logoFile(app);
  app.brandLogoUrl = f ? URL.createObjectURL(f) : null;
}

