// Shared bits of the dashboard, settings and help pages: who is signed in, the user menu, the left sidebar.
// Everything takes its document and navigation as arguments so it can be tested without a browser.

export const el = (doc, tag, props = {}, ...kids) => {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const k of kids.flat()) if (k != null) n.append(k);
  return n;
};

/** What the server says about itself and the person using it. info is null when the server can't be reached. */
export async function getSession(api) {
  const info = await api.info();
  let me = null;
  if (info) { try { me = await api.me(); } catch { me = null; } }
  return { info, me, user: me && me.user ? me.user : null };
}

/** Same-origin paths only, so a link can't send someone to another site after they sign in. */
export function safeNext(next, fallback = '/app') {
  return typeof next === 'string' && /^\/(?!\/)[^\s\\]*$/.test(next) ? next : fallback;
}

/**
 * Decide if this page may show. Returns true to go on. When sign-in is needed it sends the person to /signin
 * (and comes back afterwards); when the server is unreachable it says so on the page.
 */
export function guard(session, { doc, nav, here }) {
  if (!session.info) {
    const main = doc.querySelector('#main');
    if (main) main.replaceChildren(el(doc, 'p', { class: 'banner', role: 'alert', text: 'Cannot reach the Radixyn Cut server. Check your connection and reload this page.' }));
    return false;
  }
  if (!session.info.open && !session.user) { nav(`/signin?next=${encodeURIComponent(here)}`); return false; }
  return true;
}

export function initials(user) {
  const s = String((user && (user.name || user.email)) || '?').trim();
  return (s[0] || '?').toUpperCase();
}

/** The avatar button at the top right, with its menu. A signed-out visitor sees Sign in instead. */
export function renderUserMenu(host, session, { doc, api, nav }) {
  host.replaceChildren();
  const { user, info } = session;
  if (!user) {
    host.append(el(doc, 'a', { class: 'btn primary md', href: '/signin', text: 'Sign in' }));
    return;
  }
  const open = Boolean(info && info.open);
  const label = open ? 'Local' : (user.name || user.email);
  const btn = el(doc, 'button', { class: 'user-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Account menu for ${label}` },
    el(doc, 'span', { class: 'avatar', 'aria-hidden': 'true', text: initials(user) }), el(doc, 'span', { class: 'user-name', text: label }));
  const pop = el(doc, 'div', { class: 'user-pop', role: 'menu', hidden: true },
    el(doc, 'div', { class: 'who', text: open ? 'Running on your own computer (no sign-in)' : user.email }),
    el(doc, 'a', { href: '/app/settings', role: 'menuitem', text: 'Settings' }),
    el(doc, 'a', { href: '/help', role: 'menuitem', text: 'Help' }));
  if (!open) {
    pop.append(el(doc, 'button', { type: 'button', role: 'menuitem', 'data-signout': '', text: 'Sign out',
      onclick: async () => { try { await api.logout(); } catch { /* already signed out */ } nav('/'); } }));
  }
  const close = () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; btn.setAttribute('aria-expanded', String(!pop.hidden)); });
  doc.addEventListener('click', (e) => { if (!host.contains(e.target)) close(); });
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { close(); btn.focus(); } });
  host.append(btn, pop);
}

/** Small plan and usage card at the bottom of the sidebar. */
export function renderSidePlan(host, session, doc) {
  if (!host) return;
  const { me, info } = session;
  if (!me || (info && info.open)) { host.hidden = true; return; }
  const u = me.usage && me.usage.render_minutes;
  host.replaceChildren(
    el(doc, 'span', {}, 'Plan: ', el(doc, 'b', { text: me.user.effective_plan || 'free' })),
    ...(u ? [el(doc, 'div', { class: 'meter-bar', role: 'img', 'aria-label': `${u.used} of ${u.limit} server render minutes used` }, el(doc, 'i', { style: `width:${Math.min(100, (u.used / (u.limit || 1)) * 100)}%` })),
      el(doc, 'span', { class: 'small', text: `${u.used} of ${u.limit} render minutes used` })] : []),
  );
  host.hidden = false;
}

export function setNavCurrent(doc, page, hash = '') {
  doc.querySelectorAll('.side nav a').forEach((a) => {
    const on = a.dataset.nav === (page === 'dashboard' && hash === '#templates' ? 'templates' : page);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

export function newProjectId() {
  const bytes = new Uint8Array(8);
  (globalThis.crypto || { getRandomValues: (a) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return `prj_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
