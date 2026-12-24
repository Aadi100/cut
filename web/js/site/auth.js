// Sign in and sign up (/signin and /signup): the same form, two modes, errors shown on the page.
import { Api } from '../server.js';
import { el, getSession, safeNext } from './shell.js';

/** 'signup' for /signup, otherwise 'signin'. */
export const modeFor = (pathname) => (/^\/signup\/?$/.test(pathname) ? 'signup' : 'signin');

export async function start({ api = new Api(), doc = document, nav = (u) => location.assign(u), loc = globalThis.location } = {}) {
  const $ = (s) => doc.querySelector(s);
  const mode = modeFor(loc.pathname);
  const params = new URLSearchParams(loc.search);
  const next = safeNext(params.get('next'));
  const up = mode === 'signup';

  doc.title = `${up ? 'Create account' : 'Sign in'} · Radixyn Cut`;
  $('#auth-title').textContent = up ? 'Create your account' : 'Welcome back';
  $('#auth-sub').textContent = up ? 'Free to start. No card needed.' : 'Sign in to open your projects.';
  $('#auth-submit').textContent = up ? 'Create account' : 'Sign in';
  $('#name-field').hidden = !up;
  $('#pw-hint').hidden = !up;
  $('#password').setAttribute('autocomplete', up ? 'new-password' : 'current-password');
  const sw = $('#auth-switch');
  const other = `${up ? '/signin' : '/signup'}${loc.search || ''}`;
  sw.replaceChildren(up ? 'Already have an account? ' : 'New here? ', el(doc, 'a', { href: other, text: up ? 'Sign in' : 'Create an account' }));

  const err = $('#auth-error');
  const submit = $('#auth-submit');
  const show = (msg) => { err.textContent = msg; };

  // already signed in, or the server has sign-in turned off: nothing to do here
  const session = await getSession(api);
  if (session.info && (session.info.open || session.user)) { nav(next); return { redirected: true }; }
  if (!session.info) show('Cannot reach the Radixyn Cut server. Check your connection and reload.');
  if (up && session.info && session.info.signup === false) {
    $('#auth-note').hidden = false;
    $('#auth-note').textContent = 'New sign-ups are closed on this server right now.';
    submit.disabled = true;
  }

  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    show('');
    const email = $('#email').value.trim();
    const pw = $('#password').value;
    if (!/^\S+@\S+\.\S+$/.test(email)) { show('Enter a valid email address.'); $('#email').focus(); return; }
    if (!pw) { show('Enter your password.'); $('#password').focus(); return; }
    if (up && pw.length < 8) { show('Use a password of at least 8 characters.'); $('#password').focus(); return; }
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = up ? 'Creating account…' : 'Signing in…';
    try {
      if (up) await api.signup(email, pw, $('#name').value.trim());
      else await api.login(email, pw);
      nav(next);
    } catch (err2) {
      show(err2.message || 'Something went wrong. Try again.');
      submit.disabled = false;
      submit.textContent = label;
    }
  });
  return { redirected: false, mode };
}

if (!globalThis.__RCUT_TEST__) start();
