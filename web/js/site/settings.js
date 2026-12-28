// Settings (/app/settings): account, AI status, plan and usage, default export settings.
// The page never asks for an API key: that belongs in the server's .env file.
import { Api } from '../server.js';
import { el, getSession, guard, renderSidePlan, renderUserMenu, setNavCurrent } from './shell.js';

const EXPORT_KEY = 'rcut.export';          // the same remembered choices the export window uses
const FIELDS = { preset: '#exp-preset', quality: '#exp-quality', audio: '#exp-audio' };

const mb = (n) => (n >= 1000 ? `${n / 1000} GB` : `${n} MB`);

export function renderAccount(doc, host, session) {
  const { user, info } = session;
  const rows = info && info.open
    ? [['Mode', 'Running on your own computer. Sign-in is turned off.']]
    : [['Name', user.name || 'Not set'], ['Email', user.email], ['Plan', `${user.effective_plan || 'free'}`]];
  host.replaceChildren(...rows.flatMap(([k, v]) => [el(doc, 'dt', { text: k }), el(doc, 'dd', { text: v })]));
}

export function renderAi(doc, session) {
  const info = session.info;
  const pill = doc.querySelector('#ai-pill');
  const help = doc.querySelector('#ai-help');
  pill.className = `status-pill${info.ai ? ' on' : ''}`;
  pill.textContent = info.ai ? 'AI connected' : 'AI not connected';
  help.replaceChildren();
  if (!info.ai) {
    help.append(
      el(doc, 'p', { class: 'help', text: 'AI editing uses DeepSeek, and the key lives on the server, never in this page. To turn it on, the person who runs the server adds one line to the server’s .env file and restarts it:' }),
      el(doc, 'pre', { class: 'codebox', text: 'DEEPSEEK_API_KEY=your-key-here' }),
      el(doc, 'p', { class: 'help', text: 'You can get a key at platform.deepseek.com. Each request costs a fraction of a cent.' }));
  } else {
    help.append(el(doc, 'p', { class: 'help', text: 'Press / in the editor, or the AI button at the top, to ask for an edit.' }));
  }
  const kv = doc.querySelector('#features-kv');
  const yes = (b, on, off) => (b ? on : off);
  kv.replaceChildren(...[
    ['Captions from speech', yes(info.captions, 'On', 'Off. You can still import SRT or VTT files.')],
    ['Free stock videos', yes(info.stock, 'On (Pexels)', 'Off. Set PEXELS_API_KEY in the server’s .env to turn them on.')],
    ['Server exports', yes(info.render, 'On', 'Off. Exports run in your browser.')],
    ['Largest upload', `${info.max_upload_mb} MB`],
  ].flatMap(([k, v]) => [el(doc, 'dt', { text: k }), el(doc, 'dd', { text: v })]));
}

export function renderPlan(doc, host, session) {
  const { me, info } = session;
  if (info.open || !me) {
    host.replaceChildren(el(doc, 'p', { class: 'help', text: 'There are no plan limits when the server runs on your own computer.' }));
    return;
  }
  const plan = me.plan || {};
  const rows = [['render_minutes', 'Server render minutes this month'], ['caption_minutes', 'Caption minutes this month']];
  const usage = el(doc, 'div', { class: 'usage' }, rows.map(([key, label]) => {
    const u = (me.usage || {})[key] || { used: 0, limit: 0 };
    const pct = Math.min(100, u.limit ? (u.used / u.limit) * 100 : 0);
    return el(doc, 'div', { class: 'usage-row' },
      el(doc, 'div', {}, el(doc, 'span', { text: label }), el(doc, 'span', { text: `${u.used} of ${u.limit}` })),
      el(doc, 'div', { class: 'meter-bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(u.limit), 'aria-valuenow': String(u.used) }, el(doc, 'i', { style: `width:${pct}%` })));
  }));
  const limits = el(doc, 'dl', { class: 'kv' },
    ...[
      ['Plan', `${plan.title || me.user.effective_plan}${plan.price_usd ? ` · $${plan.price_usd} a month` : ' · free'}`],
      ['Longest server render', `${plan.max_render_minutes} minutes, up to ${plan.max_height}p`],
      ['Biggest file', mb(plan.max_file_mb)],
      ['Files kept for', `${plan.storage_days} days without use`],
      ['API keys', plan.api ? 'Included' : 'Pro and Max plans'],
    ].flatMap(([k, v]) => [el(doc, 'dt', { text: k }), el(doc, 'dd', { text: v })]));
  host.replaceChildren(usage, limits,
    el(doc, 'p', { class: 'help', text: 'Editing and exporting in your browser is free and unlimited. A paid plan switches on as soon as your payment goes through.' }));
}

export function loadExportPrefs(storage) { try { return JSON.parse(storage.getItem(EXPORT_KEY) || '{}') || {}; } catch { return {}; } }

export async function start({ api = new Api(), doc = document, nav = (u) => location.assign(u), storage = globalThis.localStorage } = {}) {
  const $ = (s) => doc.querySelector(s);
  setNavCurrent(doc, 'settings');
  const session = await getSession(api);
  renderUserMenu($('#user-menu'), session, { doc, api, nav });
  renderSidePlan($('#side-plan'), session, doc);
  if (!guard(session, { doc, nav, here: '/app/settings' })) return null;

  renderAccount(doc, $('#account-kv'), session);
  renderAi(doc, session);
  renderPlan(doc, $('#plan-body'), session);
  $('#signout').hidden = Boolean(session.info.open);
  $('#signout').addEventListener('click', async () => { try { await api.logout(); } catch { /* already out */ } nav('/'); });

  // default export settings
  const prefs = loadExportPrefs(storage);
  for (const [key, sel] of Object.entries(FIELDS)) {
    const select = $(sel);
    if (prefs[key] && [...select.options].some((o) => o.value === prefs[key])) select.value = prefs[key];
    select.addEventListener('change', () => {
      try {
        storage.setItem(EXPORT_KEY, JSON.stringify({ ...loadExportPrefs(storage), [key]: select.value }));
        $('#export-saved').textContent = 'Saved. New exports start with this.';
      } catch { $('#export-saved').textContent = 'Could not save: browser storage is off.'; }
    });
  }
  return { session };
}

if (!globalThis.__RCUT_TEST__) start();
