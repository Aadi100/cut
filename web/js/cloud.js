// Projects saved on your Radixyn server: saved a few seconds after each change, kept as versions, and opened from
// any computer. A project's files can go to the server too, so it opens complete somewhere else.
import { normalize, validate, formatTime } from './model.js';

const $ = (s) => document.querySelector(s);
const SAVE_DELAY = 2500;

/** When the server last had each project, so a save from an older copy is caught. */
function loadRevs() { try { return JSON.parse(localStorage.getItem('rcut.cloud') || '{}') || {}; } catch { return {}; } }
function saveRevs(r) { try { localStorage.setItem('rcut.cloud', JSON.stringify(r)); } catch { /* private mode */ } }

/** "just now", "5 minutes ago", "yesterday", or a date. */
export function ago(ts, now = Date.now() / 1000) {
  const d = Math.max(0, now - ts);
  if (d < 45) return 'just now';
  if (d < 3600) { const m = Math.round(d / 60); return `${m} minute${m === 1 ? '' : 's'} ago`; }
  if (d < 86400) { const h = Math.round(d / 3600); return `${h} hour${h === 1 ? '' : 's'} ago`; }
  if (d < 172800) return 'yesterday';
  return new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export class Cloud {
  constructor(app) {
    this.app = app;
    this.revs = loadRevs();
    this.timer = null;
    this.busy = false;
    this.again = false;
    this.paused = false;          // while a conflict waits for an answer
  }

  /** True when a server that saves projects is connected (and signed in, unless it's open). */
  get on() { const a = this.app; return Boolean(a.serverInfo && (a.user || a.serverInfo.open)); }
  rev(pid = this.app.project.id) { return this.revs[pid] ?? null; }
  setRev(pid, rev) { this.revs[pid] = rev; saveRevs(this.revs); }

  /** Call after every change: saves to the server a moment later (one save at a time). */
  schedule() {
    if (!this.on || this.paused) return;
    if (!this.app.project.clips.length && this.rev() === null) return;   // don't fill the server with empty projects
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_DELAY);
  }

  status(text) { const el = $('#save-state'); if (el) el.textContent = text; }

  /** A small JPEG of the current preview, for the projects list. */
  thumb() {
    try {
      const src = this.app.player?.canvas;
      if (!src || !src.width) return null;
      const c = document.createElement('canvas');
      c.width = 240; c.height = Math.round((240 * src.height) / src.width) || 135;
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', 0.7);
      return url.startsWith('data:image/jpeg') ? url : null;
    } catch { return null; }
  }

  async save({ force = false } = {}) {
    if (!this.on) return null;
    if (this.busy) { this.again = true; return null; }
    this.busy = true;
    clearTimeout(this.timer);
    const p = this.app.project;
    try {
      this.status('Saving to your server…');
      const r = await this.app.api.saveProject(p, { rev: this.rev(p.id), thumb: this.thumb(), force });
      this.setRev(p.id, r.rev);
      this.status('Saved to your server');
      return r;
    } catch (e) {
      if (e.status === 409) { this.paused = true; this.status('Not saved: changed somewhere else'); this.conflict(); return null; }
      this.status('Saved in this browser only (server not reachable)');
      return null;
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.schedule(); }
    }
  }

  /** Someone saved this project from another computer or tab since it was opened here: ask which one to keep. */
  conflict() {
    const dlg = $('#cloud-dialog');
    $('#cloud-title').textContent = 'This project changed somewhere else';
    $('#cloud-text').textContent = 'It was saved from another computer or browser tab after you opened it here. Open that version, or keep this one and save it over the other. Either way the other version stays in the project\'s history.';
    $('#cloud-keep').textContent = 'Keep this one';
    $('#cloud-open').textContent = 'Open the other version';
    $('#cloud-keep').onclick = async () => { dlg.close(); this.paused = false; await this.save({ force: true }); };
    $('#cloud-open').onclick = async () => { dlg.close(); this.paused = false; await this.open(this.app.project.id); };
    dlg.showModal?.();
  }

  /** At start: if the server has a newer save of the project open here, offer it. */
  async checkNewer() {
    if (!this.on) return;
    const p = this.app.project;
    let r;
    try { r = await this.app.api.loadProject(p.id); } catch { return; }
    const known = this.rev(p.id);
    if (known === null || r.rev <= known) { if (known === null && r.rev) this.setRev(p.id, r.rev); return; }
    const dlg = $('#cloud-dialog');
    $('#cloud-title').textContent = 'A newer save is on your server';
    $('#cloud-text').textContent = `"${r.project.name || 'This project'}" was saved from somewhere else ${ago(r.updated)}. Open that one, or keep what this browser has.`;
    $('#cloud-keep').textContent = 'Keep this browser\'s copy';
    $('#cloud-open').textContent = 'Open the newer save';
    this.paused = true;
    $('#cloud-keep').onclick = async () => { dlg.close(); this.paused = false; await this.save({ force: true }); };
    $('#cloud-open').onclick = async () => { dlg.close(); this.paused = false; await this.load(r.project, r.rev); };
    dlg.showModal?.();
  }

  /** Open a project saved on the server. */
  async open(pid) {
    const r = await this.app.api.loadProject(pid);
    await this.load(r.project, r.rev);
  }

  /** Make `project` the open project, then bring back any of its files this browser doesn't have. */
  async load(project, rev, { restoredFrom = null } = {}) {
    const p = normalize(structuredClone(project));
    const errs = validate(p);
    if (errs.length) throw new Error(errs[0]);
    const app = this.app;
    // an older save may not know a file was uploaded since: keep what this browser knows
    for (const [id, m] of Object.entries(p.media)) {
      const known = app.project.media?.[id];
      if (!m.serverId && known?.serverId) m.serverId = known.serverId;
    }
    if (app.pushUndo) app.pushUndo('Open a saved version'); else app.undoStack.push(app.saved);
    app.project = p;
    app.saved = JSON.stringify(p);
    if (rev !== undefined && rev !== null) this.setRev(p.id, rev);
    app.available = new Set();
    for (const id of Object.keys(p.media)) if (await app.store.get(id)) app.available.add(id);
    app.state.selection = new Set();
    app._afterHistory();
    app._saveLocalSoon();
    app.seek(0);
    if (restoredFrom) { app.toast(`Went back to the save from ${restoredFrom}. The newer saves are still in the history.`, 6000); this.save(); }
    await this.fetchMissing();
  }

  /** Files of the open project that are on the server but not in this browser: download them. */
  async fetchMissing() {
    const app = this.app;
    const todo = Object.values(app.project.media).filter((m) => !app.available.has(m.id) && m.serverId);
    const left = Object.values(app.project.media).filter((m) => !app.available.has(m.id) && !m.serverId).length;
    if (!todo.length) {
      if (left) app.toast(`${left} file(s) are not in this browser or on the server. Import them and they reconnect by name and size.`, 8000);
      return 0;
    }
    const busy = app.toast(`Downloading ${todo.length} file(s) from your server…`, 0);
    busy.classList.add('busy');
    let got = 0;
    for (const m of todo) {
      try {
        const file = await app.api.downloadMedia(m.serverId, m.name, m.mime);
        await app.store.put(m.id, file);
        app.available.add(m.id);
        got += 1;
      } catch (e) { app.toast(`"${m.name}": ${e.message}`, 6000); }
    }
    busy.remove();
    if (got) { app.player.sync(); app.ensurePeaks(); app.changed(); app.toast(`${got} file(s) downloaded from your server.`); }
    return got;
  }

  /** Upload the open project's files that aren't on the server yet, so it opens complete on another computer. */
  async uploadFiles(onProgress = () => {}) {
    const app = this.app;
    const list = Object.values(app.project.media).filter((m) => app.available.has(m.id));
    let n = 0; let sent = 0;
    for (const m of list) {
      onProgress(n / Math.max(1, list.length), m.name);
      if (m.serverId && (await app.api.hasMedia(m.serverId))) { n += 1; continue; }
      const file = await app.store.get(m.id);
      if (!file) { n += 1; continue; }
      const up = await app.api.uploadMedia(file, (f) => onProgress((n + f) / list.length, m.name));
      m.serverId = up.id;
      n += 1; sent += 1;
    }
    onProgress(1, '');
    app.commit('Keep files on the server');
    await this.save();
    return { sent, total: list.length };
  }
}

/** The "Projects on your server" window. */
export async function openProjects(app) {
  const dlg = $('#projects-dialog');
  const list = $('#projects-list');
  const cloud = app.cloud;
  if (!cloud.on) { app.toast('Connect a Radixyn server (and sign in) to keep projects there.'); return; }
  list.innerHTML = '<p class="muted small">Loading…</p>';
  dlg.showModal?.();
  const cur = app.project;
  const media = Object.values(cur.media);
  const onServer = media.filter((m) => m.serverId).length;
  $('#projects-files').textContent = media.length
    ? `${onServer} of ${media.length} file${media.length === 1 ? '' : 's'} of "${cur.name}" ${onServer === 1 ? 'is' : 'are'} on your server.`
    : `"${cur.name}" has no files yet.`;
  $('#projects-upload').hidden = !media.length || onServer === media.length;
  $('#projects-upload').onclick = async () => {
    const btn = $('#projects-upload');
    btn.disabled = true;
    try {
      const r = await cloud.uploadFiles((f, name) => { btn.textContent = name ? `Uploading ${name} (${Math.round(f * 100)}%)` : 'Uploading…'; });
      app.toast(r.sent ? `${r.sent} file(s) uploaded. This project now opens complete on any computer signed in here.` : 'All files were already on the server.');
    } catch (e) { app.toast(e.message, 6000); }
    btn.disabled = false; btn.textContent = 'Upload them';
    openProjects(app);
  };
  let rows;
  try { rows = await app.api.listProjects(); } catch (e) { list.innerHTML = ''; list.append(Object.assign(document.createElement('p'), { className: 'error small', textContent: e.message })); return; }
  if (!rows.length) { list.innerHTML = '<p class="muted small">No projects on the server yet. This one is saved there as soon as you add a clip.</p>'; return; }
  list.replaceChildren(...rows.map((r) => projectCard(app, r)));
}

function projectCard(app, r) {
  const card = document.createElement('article');
  card.className = `pj-card${r.id === app.project.id ? ' current' : ''}`;
  const info = r.info || {};
  const bits = [info.duration ? formatTime(info.duration, 30, false) : null, info.clips != null ? `${info.clips} clip${info.clips === 1 ? '' : 's'}` : null, `saved ${ago(r.updated)}`].filter(Boolean);
  card.innerHTML = `<div class="pj-thumb"></div>
    <div class="pj-main"><h4 class="pj-name"></h4><p class="pj-meta"></p><p class="pj-files"></p>
      <div class="pj-actions"><button class="btn small primary" data-pj="open"></button><button class="btn small" data-pj="versions">Earlier saves</button><button class="btn small danger" data-pj="delete">Delete</button></div>
      <div class="pj-versions" hidden></div></div>`;
  if (r.thumb) { const im = new Image(); im.alt = ''; im.src = r.thumb; card.querySelector('.pj-thumb').append(im); }
  card.querySelector('.pj-name').textContent = r.name;
  card.querySelector('.pj-meta').textContent = bits.join(' · ');
  card.querySelector('.pj-files').textContent = info.files ? `${info.on_server || 0} of ${info.files} files on the server` : '';
  card.querySelector('[data-pj="open"]').textContent = r.id === app.project.id ? 'Open here now' : 'Open';
  card.querySelector('[data-pj="open"]').disabled = r.id === app.project.id;
  card.querySelector('[data-pj="open"]').onclick = async () => {
    try { await app.cloud.open(r.id); $('#projects-dialog').close(); } catch (e) { app.toast(e.message, 6000); }
  };
  card.querySelector('[data-pj="delete"]').onclick = async () => {
    if (!confirm(`Delete "${r.name}" and its earlier saves from your server? Files in this browser stay.`)) return;
    try { await app.api.deleteProject(r.id); card.remove(); app.toast(`"${r.name}" deleted from your server.`); } catch (e) { app.toast(e.message, 6000); }
  };
  card.querySelector('[data-pj="versions"]').onclick = async () => {
    const box = card.querySelector('.pj-versions');
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<p class="muted small">Loading…</p>';
    try {
      const vs = await app.api.projectVersions(r.id);
      box.replaceChildren(...vs.map((v, i) => {
        const row = document.createElement('div');
        row.className = 'pj-ver';
        const when = new Date(v.created * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        row.innerHTML = '<span class="pj-ver-when"></span><span class="pj-ver-what"></span><button class="btn small"></button>';
        row.querySelector('.pj-ver-when').textContent = when;
        row.querySelector('.pj-ver-what').textContent = `${v.info?.clips ?? 0} clips${v.info?.duration ? `, ${formatTime(v.info.duration, 30, false)}` : ''}`;
        const b = row.querySelector('button');
        b.textContent = i === 0 ? 'Latest' : 'Go back to this';
        b.disabled = i === 0;
        b.onclick = async () => {
          try {
            const old = await app.api.projectVersion(r.id, v.rev);
            await app.cloud.load(old.project, r.rev, { restoredFrom: when });
            $('#projects-dialog').close();
          } catch (e) { app.toast(e.message, 6000); }
        };
        return row;
      }));
    } catch (e) { box.textContent = e.message; }
  };
  return card;
}
