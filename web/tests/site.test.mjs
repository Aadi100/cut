// The site pages in jsdom: the dashboard's project list and the sign-in / sign-up form.
// Needs the jsdom dev dependency (npm install). Run: node --test tests/site.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

globalThis.__RCUT_TEST__ = true;   // the page modules start themselves unless told not to
let JSDOM;
try { ({ JSDOM } = await import('jsdom')); } catch { JSDOM = null; }
const skip = !JSDOM && 'jsdom not installed';
const here = path.dirname(fileURLToPath(import.meta.url));

function page(file, url = 'http://localhost:8020/') {
  const html = readFileSync(path.join(here, '..', file), 'utf8').replace(/<script type="module".*?<\/script>/g, '');
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  return { w, doc: w.document, $: (s) => w.document.querySelector(s), $$: (s) => [...w.document.querySelectorAll(s)] };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const NOW = 1_800_000_000;

function fakeApi(over = {}) {
  const calls = [];
  const api = {
    calls,
    info: async () => ({ name: 'Radixyn Cut', open: false, ai: true, signup: true, render: true, captions: false, max_upload_mb: 4000 }),
    me: async () => ({ user: { id: 1, email: 'aadi@example.com', name: 'Aadi', effective_plan: 'free' }, plan: { title: 'Free' }, usage: { render_minutes: { used: 2, limit: 20 }, caption_minutes: { used: 0, limit: 30 } } }),
    listProjects: async () => [
      { id: 'prj_1', name: 'Trip to Hunza', created: NOW - 9000, updated: NOW - 3600, rev: 3, thumb: null, info: { duration: 83.4, clips: 6, files: 2, width: 1920, height: 1080 } },
      { id: 'prj_2', name: 'Morning routine short', created: NOW - 99999, updated: NOW - 86400 * 3, rev: 1, thumb: 'data:image/jpeg;base64,AAAA', info: { duration: 42, clips: 3, files: 1, width: 1080, height: 1920 } },
      { id: 'prj_3', name: '<img src=x onerror="window.pwned=1">', created: NOW - 5, updated: NOW - 60, rev: 1, thumb: null, info: null },
    ],
    loadProject: async (id) => { calls.push(['load', id]); return { project: { id, name: 'old', clips: [] }, rev: 3, updated: NOW }; },
    saveProject: async (project, opts) => { calls.push(['save', project.name, opts]); return { id: project.id, name: project.name, rev: 4, updated: NOW + 5 }; },
    deleteProject: async (id) => { calls.push(['delete', id]); return { ok: true }; },
    login: async (email, pw) => { calls.push(['login', email, pw]); return { user: { email } }; },
    signup: async (email, pw, name) => { calls.push(['signup', email, pw, name]); return { user: { email } }; },
    logout: async () => { calls.push(['logout']); return { ok: true }; },
    ...over,
  };
  return api;
}

async function boot(over = {}) {
  const p = page('dashboard.html');
  const navs = [];
  const api = fakeApi(over.api);
  const { start } = await import('../js/site/dashboard.js');
  const app = await start({ api, doc: p.doc, nav: (u) => navs.push(u), now: () => NOW, storage: over.storage || memory() });
  return { ...p, api, navs, app };
}

test('dashboard lists the projects as cards with length, clips and last edit', { skip }, async () => {
  const { $$, $ } = await boot();
  const cards = $$('.pcard');
  assert.equal(cards.length, 3);
  const first = cards[0];
  assert.equal(first.querySelector('.pname').textContent, 'Trip to Hunza');
  assert.equal(first.querySelector('.pname').getAttribute('href'), '/app/editor?project=prj_1');
  assert.match(first.querySelector('.pmeta').textContent, /6 clips · edited 1 hour ago/);
  assert.equal(first.querySelector('.pbadge:not(.l)').textContent, '1:23');
  assert.equal(first.querySelector('.pbadge.l').textContent, '16:9');
  assert.ok(first.querySelector('.pph'), 'a placeholder when there is no thumbnail');
  assert.equal(cards[1].querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,AAAA');
  assert.equal(cards[1].querySelector('.pbadge.l').textContent, '9:16');
  assert.equal($('#projects-count').textContent, '3 of 3');
  assert.equal($('#projects-empty').hidden, true);
});

test('a project name is shown as text and never becomes markup', { skip }, async () => {
  const { $$, w } = await boot();
  const evil = $$('.pcard')[2];
  assert.equal(evil.querySelector('.pname').textContent, '<img src=x onerror="window.pwned=1">');
  assert.equal(evil.querySelectorAll('img').length, 0);
  assert.equal(w.pwned, undefined);
});

test('dashboard search filters by name and shows a message when nothing matches', { skip }, async () => {
  const { $, $$, w } = await boot();
  const input = $('#search');
  input.value = 'hunza';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.deepEqual($$('.pcard').map((c) => c.dataset.id), ['prj_1']);
  assert.equal($('#projects-count').textContent, '1 of 3');
  input.value = 'zzz';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal($$('.pcard').length, 0);
  assert.equal($('#projects-empty').hidden, false);
  assert.match($('#projects-empty').textContent, /No project matches/);
});

test('with no projects the dashboard offers a first one', { skip }, async () => {
  const { $, $$ } = await boot({ api: { listProjects: async () => [] } });
  assert.equal($$('.pcard').length, 0);
  assert.match($('#projects-empty').textContent, /No projects yet/);
  assert.match($('#projects-empty a[data-new]').getAttribute('href'), /^\/app\/editor\?project=prj_[0-9a-f]{16}$/);
});

test('delete asks first, then removes the project from the server and the page', { skip }, async () => {
  const { $, $$, api } = await boot();
  $$('.pcard')[0].querySelector('[data-act="delete"]').click();
  assert.ok($('#delete-dialog').hasAttribute('open'));
  assert.equal($('#delete-name').textContent, 'Trip to Hunza');
  assert.deepEqual(api.calls, [], 'nothing is deleted before the person confirms');
  $('#delete-confirm').click();
  await tick();
  assert.deepEqual(api.calls, [['delete', 'prj_1']]);
  assert.deepEqual($$('.pcard').map((c) => c.dataset.id), ['prj_2', 'prj_3']);
  assert.ok(!$('#delete-dialog').hasAttribute('open'));
});

test('rename loads the project, saves it under the new name, and updates the card', { skip }, async () => {
  const { $, $$, api, w } = await boot();
  $$('.pcard')[1].querySelector('[data-act="rename"]').click();
  assert.ok($('#rename-dialog').hasAttribute('open'));
  assert.equal($('#rename-input').value, 'Morning routine short');
  $('#rename-input').value = '  Mornings, v2 ';
  $('#rename-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.deepEqual(api.calls[0], ['load', 'prj_2']);
  assert.equal(api.calls[1][0], 'save');
  assert.equal(api.calls[1][1], 'Mornings, v2');
  assert.deepEqual(api.calls[1][2], { rev: 3, force: true });
  assert.ok($$('.pname').some((n) => n.textContent === 'Mornings, v2'));
  assert.ok(!$('#rename-dialog').hasAttribute('open'));
});

test('rename refuses an empty name', { skip }, async () => {
  const { $, $$, api, w } = await boot();
  $$('.pcard')[0].querySelector('[data-act="rename"]').click();
  $('#rename-input').value = '   ';
  $('#rename-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.match($('#rename-error').textContent, /name/);
  assert.deepEqual(api.calls, []);
});

test('templates and Edit with AI start a new project with its own id', { skip }, async () => {
  const { $, $$, navs } = await boot();
  const tpls = $$('#tpl-list [data-template]');
  assert.deepEqual(tpls.map((t) => t.dataset.template), ['youtube', 'shorts', 'square']);
  tpls[1].click();
  assert.match(navs.at(-1), /^\/app\/editor\?project=prj_[0-9a-f]{16}&template=shorts$/);
  $('#ai-go').click();
  assert.match(navs.at(-1), /^\/app\/editor\?project=prj_[0-9a-f]{16}&ask=1$/);
  $('#new-project').click();
  assert.match(navs.at(-1), /^\/app\/editor\?project=prj_[0-9a-f]{16}$/);
  assert.equal($('#ai-state').textContent, 'AI connected');
});

test('recent exports come from this browser', { skip }, async () => {
  const storage = memory();
  storage.setItem('rcut.exports', JSON.stringify([{ file: 'Trip.mp4', project: 'Trip to Hunza', kind: 'video', size: 5 * 1048576, at: (NOW - 120) * 1000 }]));
  const { $$ } = await boot({ storage });
  const rows = $$('#exports li');
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Trip\.mp4/);
  assert.match(rows[0].textContent, /5\.0 MB/);
  assert.match(rows[0].textContent, /2 minutes ago/);
});

test('signed-out visitors are sent to sign in, and come back afterwards', { skip }, async () => {
  const { navs, $$ } = await boot({ api: { me: async () => null } });
  assert.deepEqual(navs, ['/signin?next=%2Fapp']);
  assert.equal($$('.pcard').length, 0);
});

test('an unreachable server shows a message, not a blank page', { skip }, async () => {
  const { $ } = await boot({ api: { info: async () => null } });
  assert.match($('#main').textContent, /Cannot reach/);
});

// ---- sign in and sign up -------------------------------------------------------------------------
async function auth(pathname, search = '', over = {}) {
  const p = page('auth.html');
  const navs = [];
  const api = fakeApi({ me: async () => null, ...over });
  const { start } = await import('../js/site/auth.js');
  const r = await start({ api, doc: p.doc, nav: (u) => navs.push(u), loc: { pathname, search } });
  const submit = () => p.$('#auth-form').dispatchEvent(new p.w.Event('submit', { bubbles: true, cancelable: true }));
  return { ...p, api, navs, r, submit };
}

test('sign-in form logs in and goes on to the dashboard', { skip }, async () => {
  const t = await auth('/signin');
  assert.equal(t.$('#auth-title').textContent, 'Welcome back');
  assert.equal(t.$('#name-field').hidden, true);
  assert.equal(t.$('label[for="email"]').textContent, 'Email');
  assert.equal(t.$('label[for="password"]').textContent, 'Password');
  t.$('#email').value = 'aadi@example.com';
  t.$('#password').value = 'correct-horse-1';
  t.submit();
  await tick();
  assert.deepEqual(t.api.calls, [['login', 'aadi@example.com', 'correct-horse-1']]);
  assert.deepEqual(t.navs, ['/app']);
});

test('sign-in shows the server error inline and lets you try again', { skip }, async () => {
  const t = await auth('/signin', '', { login: async () => { throw new Error('Wrong email or password'); } });
  t.$('#email').value = 'aadi@example.com';
  t.$('#password').value = 'nope-nope-1';
  t.submit();
  await tick();
  assert.equal(t.$('#auth-error').textContent, 'Wrong email or password');
  assert.equal(t.$('#auth-submit').disabled, false);
  assert.deepEqual(t.navs, []);
});

test('sign-in checks the fields before calling the server', { skip }, async () => {
  const t = await auth('/signin');
  t.$('#email').value = 'not-an-email';
  t.$('#password').value = 'whatever12';
  t.submit();
  await tick();
  assert.match(t.$('#auth-error').textContent, /valid email/);
  assert.deepEqual(t.api.calls, []);
});

test('after sign-in the person goes back to where they were, but never to another site', { skip }, async () => {
  const ok = await auth('/signin', '?next=%2Fapp%2Fsettings');
  ok.$('#email').value = 'a@b.co'; ok.$('#password').value = 'password1';
  ok.submit(); await tick();
  assert.deepEqual(ok.navs, ['/app/settings']);
  const bad = await auth('/signin', '?next=%2F%2Fevil.example');
  bad.$('#email').value = 'a@b.co'; bad.$('#password').value = 'password1';
  bad.submit(); await tick();
  assert.deepEqual(bad.navs, ['/app']);
});

test('sign-up form asks for a name, needs 8 characters, and creates the account', { skip }, async () => {
  const t = await auth('/signup');
  assert.equal(t.$('#auth-title').textContent, 'Create your account');
  assert.equal(t.$('#name-field').hidden, false);
  assert.equal(t.$('#auth-submit').textContent, 'Create account');
  assert.equal(t.$('#auth-switch a').getAttribute('href'), '/signin');
  t.$('#email').value = 'new@example.com';
  t.$('#password').value = 'short';
  t.submit(); await tick();
  assert.match(t.$('#auth-error').textContent, /at least 8/);
  t.$('#password').value = 'long-enough-1';
  t.$('#name').value = 'Aadi';
  t.submit(); await tick();
  assert.deepEqual(t.api.calls, [['signup', 'new@example.com', 'long-enough-1', 'Aadi']]);
  assert.deepEqual(t.navs, ['/app']);
});

test('on an open server the sign-in page skips straight to the dashboard', { skip }, async () => {
  const t = await auth('/signin', '', { info: async () => ({ open: true, ai: false }) });
  assert.deepEqual(t.navs, ['/app']);
  assert.equal(t.r.redirected, true);
});

test('when sign-ups are closed the form says so', { skip }, async () => {
  const t = await auth('/signup', '', { info: async () => ({ open: false, signup: false }) });
  assert.match(t.$('#auth-note').textContent, /closed/);
  assert.equal(t.$('#auth-submit').disabled, true);
});

// ---- settings ----------------------------------------------------------------------------------------
test('settings shows the account, AI status, usage, and remembers default export choices', { skip }, async () => {
  const p = page('settings.html');
  const storage = memory();
  const api = fakeApi({ info: async () => ({ open: false, ai: false, captions: true, render: true, max_upload_mb: 4000 }),
    me: async () => ({ user: { email: 'aadi@example.com', name: 'Aadi', effective_plan: 'free' },
      plan: { title: 'Free', price_usd: 0, max_render_minutes: 10, max_height: 1080, max_file_mb: 500, storage_days: 3, api: false },
      usage: { render_minutes: { used: 5, limit: 20 }, caption_minutes: { used: 0, limit: 30 } } }) });
  const { start } = await import('../js/site/settings.js');
  await start({ api, doc: p.doc, nav: () => {}, storage });
  assert.match(p.$('#account-kv').textContent, /aadi@example\.com/);
  assert.equal(p.$('#ai-pill').textContent, 'AI not connected');
  assert.match(p.$('#ai-help').textContent, /DEEPSEEK_API_KEY=your-key-here/);
  assert.equal(p.doc.querySelectorAll('input[type="password"], input[name*="key" i]').length, 0, 'the page never asks for a key');
  const bar = p.$('.usage-row [role="progressbar"]');
  assert.equal(bar.getAttribute('aria-valuenow'), '5');
  assert.match(p.$('#plan-body').textContent, /5 of 20/);
  p.$('#exp-quality').value = 'max';
  p.$('#exp-quality').dispatchEvent(new p.w.Event('change'));
  assert.equal(JSON.parse(storage.getItem('rcut.export')).quality, 'max');
});

test('settings says "AI connected" when the server has a key', { skip }, async () => {
  const p = page('settings.html');
  const api = fakeApi({ info: async () => ({ open: true, ai: true, captions: false, render: true, max_upload_mb: 10 }), me: async () => ({ user: { id: 0, email: 'local' }, usage: {} }) });
  const { start } = await import('../js/site/settings.js');
  await start({ api, doc: p.doc, nav: () => {}, storage: memory() });
  assert.equal(p.$('#ai-pill').textContent, 'AI connected');
  assert.ok(p.$('#ai-pill').classList.contains('on'));
});

test('AI tools page lists every AI ability as a link that opens a new project with the request ready', { skip }, async () => {
  const p = page('aitools.html', 'http://localhost:8020/app/ai');
  const navs = [];
  const { start, TOOL_GROUPS } = await import('../js/site/aitools.js');
  await start({ api: fakeApi(), doc: p.doc, nav: (u) => navs.push(u) });
  const links = p.$$('#tool-groups a.tool');
  assert.equal(links.length, TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0));
  const u = new URL(links[0].getAttribute('href'), 'http://x');
  assert.equal(u.pathname, '/app/editor');
  assert.match(u.searchParams.get('project'), /^prj_[0-9a-f]{16}$/);
  assert.equal(u.searchParams.get('ask'), '1');
  assert.equal(u.searchParams.get('say'), TOOL_GROUPS[0].tools[0][2]);
  assert.equal(new Set(links.map((a) => new URL(a.getAttribute('href'), 'http://x').searchParams.get('project'))).size, links.length, 'each opens its own new project');
  assert.match(p.$('#ai-state').textContent, /AI connected/);
  assert.equal(p.$('[data-nav="ai"]').getAttribute('aria-current'), 'page');
  for (const f of ['dashboard.html', 'settings.html', 'help.html']) assert.ok(page(f).$('a[href="/app/ai"]'), f);
});

test('AI tools page says how to connect the AI when it is off', { skip }, async () => {
  const p = page('aitools.html', 'http://localhost:8020/app/ai');
  const { start } = await import('../js/site/aitools.js');
  await start({ api: fakeApi({ info: async () => ({ open: true, ai: false }) }), doc: p.doc, nav: () => {} });
  assert.match(p.$('#ai-state').textContent, /not connected/);
  assert.equal(p.$('#ai-state a').getAttribute('href'), '/app/settings#ai');
});

test('review page: shows the video and comments as text, posts a comment at the paused moment', { skip }, async () => {
  const p = page('review.html', 'http://localhost:8020/r/abcdefghijklmnopqrstuv');
  const { start, tokenFrom, clock } = await import('../js/site/review.js');
  assert.equal(tokenFrom('/r/abcdefghijklmnopqrstuv'), 'abcdefghijklmnopqrstuv');
  assert.equal(tokenFrom('/r/short'), null);
  assert.equal(clock(75.9), '1:15');
  const posted = [];
  const f = async (url, opts) => {
    if (opts?.method === 'POST') { const b = JSON.parse(opts.body); posted.push(b); return { ok: true, json: async () => ({ id: 'rc2', t: b.t, name: b.name, text: b.text, created: 2 }) }; }
    return { ok: true, json: async () => ({ title: 'Trip <i>to</i> Hunza', kind: 'video', expires: (NOW + 86400 * 3) , comments: [{ id: 'rc1', t: 4, name: '<img src=x>', text: 'Too long here', created: 1 }] }) };
  };
  const store = memory();
  const r = await start({ doc: p.doc, loc: { pathname: '/r/abcdefghijklmnopqrstuv' }, f, store, now: () => NOW * 1000 });
  assert.equal(p.$('#rv-title').textContent, 'Trip <i>to</i> Hunza');
  assert.equal(p.$('#rv-title i'), null);
  assert.match(p.$('#rv-expires').textContent, /3 more days/);
  assert.equal(p.$('#rv-video').getAttribute('src'), '/api/review/abcdefghijklmnopqrstuv/media');
  assert.equal(p.$$('.rv-item').length, 1);
  assert.equal(p.$('.rv-item b').textContent, '<img src=x>');
  assert.equal(p.$('.rv-item img'), null);
  Object.defineProperty(r.media, 'currentTime', { value: 9.5, writable: true });
  p.$('#rv-name').value = 'Aadi';
  p.$('#rv-text').value = 'Add a title here';
  p.$('#rv-form').dispatchEvent(new p.w.Event('submit', { cancelable: true }));
  await tick(); await tick();
  assert.deepEqual(posted, [{ t: 9.5, name: 'Aadi', text: 'Add a title here' }]);
  assert.equal(p.$$('.rv-item').length, 2);
  assert.equal(p.$('#rv-text').value, '');
  assert.equal(store.getItem('rcut-review-name'), 'Aadi');
});

test('review page: an ended link says so and hides the form', { skip }, async () => {
  const p = page('review.html', 'http://localhost:8020/r/abcdefghijklmnopqrstuv');
  const { start } = await import('../js/site/review.js');
  const f = async () => ({ ok: false, status: 404, json: async () => ({ error: "This review link has ended or doesn't exist" }) });
  await start({ doc: p.doc, loc: { pathname: '/r/abcdefghijklmnopqrstuv' }, f, store: memory() });
  assert.match(p.$('#rv-error').textContent, /ended/);
  assert.equal(p.$('#rv-form').hidden, true);
});

test('dashboard shows what is new once, until "Got it"', { skip }, async () => {
  const storage = memory();
  const a = await boot({ storage });
  assert.equal(a.$('#whatsnew').hidden, false);
  const { WHATS_NEW } = await import('../js/site/dashboard.js');
  assert.equal(a.$$('#wn-list li').length, WHATS_NEW.length);
  const tries = a.$$('#wn-list a');
  assert.ok(tries.length >= 1 && tries.every((x) => /^\/app\/editor\?project=prj_[0-9a-f]+&ask=1&say=/.test(x.getAttribute('href'))));
  a.$('#wn-close').click();
  assert.equal(a.$('#whatsnew').hidden, true);
  const b = await boot({ storage });
  assert.equal(b.$('#whatsnew').hidden, true, 'stays closed on this browser');
});
