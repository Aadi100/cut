// Free stock videos from Pexels, through your server (it holds the key). Search, preview, add to the library.
// The AI uses the same path for its "stock B-roll" step.

const $ = (s) => document.querySelector(s);
const esc = (x) => String(x).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const secs = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** The stock shape that fits the project's frame. */
export function stockOrientation(p) {
  const { width: W, height: H } = p.settings;
  const r = W / H;
  return r > 1.15 ? 'landscape' : r < 0.87 ? 'portrait' : 'square';
}

/** Whether stock footage can be used with this server. */
export const stockReady = (app) => Boolean(app.serverInfo?.stock && app.api?.stockSearch);

/** Download one stock video into the library. Returns the new media id (no undo step recorded). */
export async function addStockVideo(app, v, { query = '' } = {}) {
  const file = await app.api.stockFile(v.id, `${query ? `${query.slice(0, 40)} ` : ''}Pexels ${v.id}.mp4`);
  const ids = await app.importFiles([file], { commit: false, busyText: 'Getting the stock video…' });
  const m = ids.length ? app.project.media[ids[0]] : null;
  if (!m) return null;
  m.credit = { source: 'Pexels', by: String(v.by || '').slice(0, 80), page: /^https:\/\/www\.pexels\.com\//.test(v.page || '') ? v.page : '' };
  return m.id;
}

/** Pick the stock result that suits a stretch: long enough, closest to the project's shape. */
export function pickStock(videos, seconds) {
  const long = videos.filter((v) => v.duration >= seconds);
  return (long.length ? long : videos)[0] || null;
}

// ---- the Stock window -----------------------------------------------------------------------------

export function bindStock(app) {
  const btn = $('#btn-stock'); const dlg = $('#stock-dialog');
  if (!btn || !dlg) return;
  const form = dlg.querySelector('#stock-form'); const input = dlg.querySelector('#stock-q');
  const grid = dlg.querySelector('#stock-grid'); const note = dlg.querySelector('#stock-note');
  let results = []; let lastQ = '';
  btn.addEventListener('click', () => {
    if (!stockReady(app)) {
      note.textContent = app.serverInfo ? 'Stock videos need a free Pexels key on your server: set PEXELS_API_KEY in its .env file and restart it.' : 'Stock videos come through your Radixyn Cut server, and this editor isn’t connected to one.';
      grid.replaceChildren();
    } else if (!results.length) note.textContent = 'Free videos you can use in your edits. Search for what the shot should show.';
    dlg.showModal();
    input.focus();
  });
  dlg.querySelector('#stock-close').addEventListener('click', () => dlg.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q || !stockReady(app)) return;
    lastQ = q;
    note.textContent = 'Searching…';
    grid.replaceChildren();
    try {
      const r = await app.api.stockSearch(q, stockOrientation(app.project));
      results = r.videos || [];
      note.textContent = results.length ? `${results.length} videos for “${q}”. Pick one to add it to your library.` : `Nothing found for “${q}”. Try simpler words, like “city night”.`;
      grid.innerHTML = results.map((v, i) => `<button class="stock-item" type="button" data-i="${i}" aria-label="Add ${esc(q)} video ${i + 1}, ${secs(v.duration)}${v.by ? `, by ${esc(v.by)}` : ''}">
        ${v.thumb ? `<img src="${esc(app.api.stockThumbUrl(v.thumb))}" alt="" loading="lazy">` : ''}<span class="stock-len">${secs(v.duration)}</span>${v.by ? `<span class="stock-by">${esc(v.by)}</span>` : ''}</button>`).join('');
    } catch (err) { note.textContent = err.message || 'The search didn’t work. Try again.'; }
  });
  grid.addEventListener('click', async (e) => {
    const b = e.target.closest?.('.stock-item');
    if (!b || b.disabled) return;
    const v = results[+b.dataset.i];
    b.disabled = true; b.classList.add('busy');
    try {
      const id = await addStockVideo(app, v, { query: lastQ });
      if (!id) throw new Error('The video couldn’t be added.');
      app.commit('Add stock video');
      b.classList.add('added');
      app.toast(`Added to your library${v.by ? `: video by ${v.by} on Pexels` : ''}. Drag it onto the timeline.`);
    } catch (err) { b.disabled = false; app.toast(err.message || 'The video couldn’t be added.'); }
    finally { b.classList.remove('busy'); }
  });
}
