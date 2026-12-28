// The dashboard (/app): your projects as cards, new project, rename, delete, search, templates, recent exports.
import { Api } from '../server.js';
import { ago } from '../cloud.js';
import { loadExports } from '../recent.js';
import { el, getSession, guard, newProjectId, renderSidePlan, renderUserMenu, setNavCurrent } from './shell.js';

const PH_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4-2.5-4-2.5z"/></svg>';
const TEMPLATES = [
  { id: 'youtube', title: 'YouTube video', note: '16:9 · 1920×1080', w: 64, h: 36 },
  { id: 'shorts', title: 'Shorts and Reels', note: '9:16 · 1080×1920', w: 36, h: 64 },
  { id: 'square', title: 'Square post', note: '1:1 · 1080×1080', w: 50, h: 50 },
];
const EXAMPLES = ['Cut the pauses and the ums', 'Add captions', 'Make a 30 second vertical short'];

export const editorUrl = (id, extra = {}) => `/app/editor?${new URLSearchParams({ project: id, ...extra })}`;

/** 83.4 -> "1:23" */
export function formatLength(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

export function ratioLabel(w, h) {
  if (!w || !h) return '';
  const r = w / h;
  if (Math.abs(r - 16 / 9) < 0.03) return '16:9';
  if (Math.abs(r - 9 / 16) < 0.03) return '9:16';
  if (Math.abs(r - 1) < 0.03) return '1:1';
  if (Math.abs(r - 4 / 5) < 0.03) return '4:5';
  return `${w}×${h}`;
}

/** Projects whose name contains the search text, newest first (the server already sorts them). */
export function filterProjects(projects, query) {
  const q = String(query || '').trim().toLowerCase();
  return q ? projects.filter((p) => String(p.name || '').toLowerCase().includes(q)) : projects;
}

/** One project card. All text goes in with textContent, so a project name can never inject markup. */
export function projectCard(doc, p, now) {
  const url = editorUrl(p.id);
  const info = p.info || {};
  const thumb = typeof p.thumb === 'string' && p.thumb.startsWith('data:image/jpeg;base64,') ? p.thumb : null;
  const ph = el(doc, 'span', { class: 'pph', 'aria-hidden': 'true' });
  ph.innerHTML = PH_ICON;
  const media = thumb ? el(doc, 'img', { src: thumb, alt: '', loading: 'lazy' }) : ph;
  const ratio = ratioLabel(info.width, info.height);
  const meta = [info.clips != null ? `${info.clips} clip${info.clips === 1 ? '' : 's'}` : null, `edited ${ago(p.updated, now)}`].filter(Boolean).join(' · ');
  return el(doc, 'li', { class: 'pcard', 'data-id': p.id, 'data-name': p.name },
    el(doc, 'a', { class: 'pthumb', href: url, tabindex: '-1', 'aria-hidden': 'true' }, media,
      ratio ? el(doc, 'span', { class: 'pbadge l', text: ratio }) : null,
      info.duration != null ? el(doc, 'span', { class: 'pbadge', text: formatLength(info.duration) }) : null),
    el(doc, 'div', { class: 'pbody' },
      el(doc, 'a', { class: 'pname', href: url, text: p.name || 'Untitled project', title: p.name || 'Untitled project' }),
      el(doc, 'p', { class: 'pmeta', text: meta })),
    el(doc, 'div', { class: 'pactions' },
      el(doc, 'a', { class: 'btn ghost small', href: url, 'aria-label': `Open ${p.name}`, text: 'Open' }),
      el(doc, 'button', { class: 'btn ghost small', type: 'button', 'data-act': 'rename', 'aria-label': `Rename ${p.name}`, text: 'Rename' }),
      el(doc, 'button', { class: 'btn ghost small danger', type: 'button', 'data-act': 'delete', 'aria-label': `Delete ${p.name}`, text: 'Delete' })));
}

/** Fill the list (or the "nothing here" message). Returns how many cards are shown. */
export function renderProjects(doc, host, emptyHost, projects, { query = '', now } = {}) {
  const shown = filterProjects(projects, query);
  host.replaceChildren(...shown.map((p) => projectCard(doc, p, now)));
  emptyHost.replaceChildren();
  if (!shown.length) {
    const searching = Boolean(String(query).trim());
    emptyHost.append(el(doc, 'div', { class: 'empty' },
      el(doc, 'h3', { text: searching ? 'No project matches that name' : 'No projects yet' }),
      el(doc, 'p', { text: searching ? 'Try a different word, or clear the search.' : 'Start from a template below, or let the AI set up your first edit.' }),
      searching ? null : el(doc, 'a', { class: 'btn primary md', href: editorUrl(newProjectId()), 'data-new': '', text: 'New project' })));
  }
  emptyHost.hidden = shown.length > 0;
  return shown.length;
}

export function renderExports(doc, host, list, now) {
  if (!list.length) {
    host.replaceChildren(el(doc, 'li', {}, el(doc, 'span', { class: 'help', text: 'Exports you make in this browser will be listed here.' })));
    return;
  }
  host.replaceChildren(...list.map((x) => el(doc, 'li', {},
    el(doc, 'span', { class: 'ex-main' }, el(doc, 'b', { text: x.file, title: x.file }),
      el(doc, 'small', { text: [x.project, x.size ? `${(x.size / 1048576).toFixed(1)} MB` : null].filter(Boolean).join(' · ') })),
    el(doc, 'time', { text: ago(x.at / 1000, now) }))));
}

function openDialog(dlg) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); }
function closeDialog(dlg) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }

/** The newest features, shown once per browser on the dashboard. Change the id when the list changes. */
export const WHATS_NEW_ID = '0.34';
export const WHATS_NEW = [
  ['Edit by text', 'The Script tab shows every spoken word. Delete words to cut them from the video.', null],
  ['Several shorts at once', 'Up to five vertical shorts from one long video, each its own project.', 'Make 3 vertical shorts from the best moments'],
  ['Podcast camera switching', 'With a camera and mic per person, the picture follows whoever talks.', 'Switch the cameras to whoever is talking'],
  ['Review links', 'Send a link after exporting; comments come back as markers on your timeline.', null],
  ['Find anything with Ctrl+K', 'Type a few letters to run any command or AI tool.', null],
];

export async function start({ api = new Api(), doc = document, nav = (u) => location.assign(u), now = () => Date.now() / 1000, storage = globalThis.localStorage } = {}) {
  const $ = (s) => doc.querySelector(s);
  setNavCurrent(doc, 'dashboard', doc.defaultView ? doc.defaultView.location.hash : '');
  const session = await getSession(api);
  renderUserMenu($('#user-menu'), session, { doc, api, nav });
  renderSidePlan($('#side-plan'), session, doc);
  if (!guard(session, { doc, nav, here: '/app' })) return null;

  // the AI card
  const ai = $('#ai-state');
  ai.className = `ai-state${session.info.ai ? ' on' : ''}`;
  ai.replaceChildren(session.info.ai ? 'AI connected' : el(doc, 'span', {}, 'AI is not connected on this server. ', el(doc, 'a', { href: '/app/settings#ai', text: 'See how to turn it on' })));
  const chips = $('#ai-chips');
  const askUrl = (text) => editorUrl(newProjectId(), text ? { ask: '1', say: text } : { ask: '1' });
  chips.replaceChildren(...EXAMPLES.map((t) => el(doc, 'a', { href: askUrl(t), text: t })));
  const aiGo = $('#ai-go');
  aiGo.setAttribute('href', askUrl());
  aiGo.addEventListener('click', (e) => { e.preventDefault(); nav(askUrl()); });

  // what's new since this browser last closed the card
  const wn = $('#whatsnew');
  if (wn) {
    let seen = '';
    try { seen = storage?.getItem('rcut-whatsnew') || ''; } catch { /* private mode */ }
    if (seen !== WHATS_NEW_ID) {
      $('#wn-list').replaceChildren(...WHATS_NEW.map(([title, what, say]) => el(doc, 'li', {},
        el(doc, 'b', { text: title }), el(doc, 'span', { text: what }),
        say ? el(doc, 'a', { href: askUrl(say), text: 'Try it' }) : el(doc, 'em', { text: 'In the editor' }))));
      wn.hidden = false;
      $('#wn-close').addEventListener('click', () => { wn.hidden = true; try { storage?.setItem('rcut-whatsnew', WHATS_NEW_ID); } catch { /* private mode */ } });
    }
  }

  // templates: each click makes a new project id
  const tplHost = $('#tpl-list');
  tplHost.replaceChildren(...TEMPLATES.map((t) => {
    const a = el(doc, 'a', { class: 'tpl', href: editorUrl(newProjectId(), { template: t.id }), 'data-template': t.id },
      el(doc, 'i', { 'aria-hidden': 'true' }, el(doc, 'span', { style: `width:${t.w}px;height:${t.h}px` })),
      el(doc, 'span', {}, el(doc, 'b', { text: t.title }), el(doc, 'small', { text: t.note })));
    a.addEventListener('click', (e) => { e.preventDefault(); nav(editorUrl(newProjectId(), { template: t.id })); });
    return a;
  }));
  const newBtn = $('#new-project');
  newBtn.addEventListener('click', () => nav(editorUrl(newProjectId())));

  // projects
  const listEl = $('#projects'); const emptyEl = $('#projects-empty'); const count = $('#projects-count');
  let projects = [];
  let query = '';
  const paint = () => { const n = renderProjects(doc, listEl, emptyEl, projects, { query, now: now() }); count.textContent = projects.length ? `${n} of ${projects.length}` : ''; };
  try { projects = await api.listProjects(); }
  catch (e) { emptyEl.hidden = false; emptyEl.replaceChildren(el(doc, 'p', { class: 'banner', role: 'alert', text: `Could not load your projects: ${e.message}` })); }
  if (projects.length || !emptyEl.firstChild) paint();
  $('#search').addEventListener('input', (e) => { query = e.target.value; paint(); });

  // rename and delete (event delegation: the cards are rebuilt on every search)
  const renameDlg = $('#rename-dialog'); const deleteDlg = $('#delete-dialog');
  let target = null;
  listEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const card = b.closest('.pcard');
    target = projects.find((p) => p.id === card.dataset.id);
    if (!target) return;
    if (b.dataset.act === 'rename') {
      $('#rename-input').value = target.name || '';
      $('#rename-error').textContent = '';
      openDialog(renameDlg);
      $('#rename-input').focus();
    } else {
      $('#delete-name').textContent = target.name || 'Untitled project';
      openDialog(deleteDlg);
    }
  });
  $('#rename-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#rename-input').value.trim().slice(0, 120);
    if (!name) { $('#rename-error').textContent = 'Give the project a name.'; return; }
    const t = target;
    try {
      const r = await api.loadProject(t.id);
      const saved = await api.saveProject({ ...r.project, name }, { rev: r.rev, force: true });
      t.name = name; t.updated = saved.updated || now(); t.rev = saved.rev;
      projects.sort((a, b) => b.updated - a.updated);
      paint();
      closeDialog(renameDlg);
    } catch (err) { $('#rename-error').textContent = err.message || 'Could not rename the project.'; }
  });
  $('#delete-confirm').addEventListener('click', async () => {
    const t = target;
    try {
      await api.deleteProject(t.id);
      projects = projects.filter((p) => p.id !== t.id);
      paint();
      closeDialog(deleteDlg);
    } catch (err) { $('#delete-error').textContent = err.message || 'Could not delete the project.'; }
  });
  doc.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.closest('dialog'))));

  renderExports(doc, $('#exports'), loadExports(storage), now());
  return { projects: () => projects, session };
}

if (!globalThis.__RCUT_TEST__) start();
