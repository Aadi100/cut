// Help page: only the shell (sidebar and user menu); the content is plain HTML.
import { Api } from '../server.js';
import { getSession, renderSidePlan, renderUserMenu, setNavCurrent } from './shell.js';

export async function start({ api = new Api(), doc = document, nav = (u) => location.assign(u) } = {}) {
  setNavCurrent(doc, 'help');
  const session = await getSession(api);
  renderUserMenu(doc.querySelector('#user-menu'), session, { doc, api, nav });
  renderSidePlan(doc.querySelector('#side-plan'), session, doc);
  return session;
}

if (!globalThis.__RCUT_TEST__) start();
