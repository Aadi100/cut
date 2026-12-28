// AI tools page: every AI ability in groups, each a link that opens a new project in the editor with the request
// typed into the Ask bar. Fixed text only; nothing here comes from the server but whether the AI is connected.
import { Api } from '../server.js';
import { TOOL_GROUPS } from '../aitools-list.js';
import { el, getSession, guard, newProjectId, renderSidePlan, renderUserMenu, setNavCurrent } from './shell.js';

const editorUrl = (id, extra = {}) => `/app/editor?${new URLSearchParams({ project: id, ...extra })}`;

export { TOOL_GROUPS };

export function renderTools(host, doc, { newId = newProjectId } = {}) {
  host.replaceChildren(...TOOL_GROUPS.map((g, gi) => el(doc, 'section', { class: 'tool-group', 'aria-labelledby': `tg-${gi}` },
    el(doc, 'h2', { id: `tg-${gi}`, text: g.title }),
    el(doc, 'ul', { class: 'tool-list' }, g.tools.map(([name, what, ask]) => el(doc, 'li', {},
      el(doc, 'a', { class: 'tool', href: editorUrl(newId(), { ask: '1', say: ask }) },
        el(doc, 'b', { text: name }), el(doc, 'span', { text: what }), el(doc, 'em', { text: `“${ask}”` }))))))));
}

export async function start({ api = new Api(), doc = document, nav = (u) => location.assign(u) } = {}) {
  setNavCurrent(doc, 'ai');
  const session = await getSession(api);
  if (!guard(session, { doc, nav, here: '/app/ai' })) return session;
  renderUserMenu(doc.querySelector('#user-menu'), session, { doc, api, nav });
  renderSidePlan(doc.querySelector('#side-plan'), session, doc);
  const st = doc.querySelector('#ai-state');
  st.className = `ai-state${session.info.ai ? ' on' : ''}`;
  st.replaceChildren(session.info.ai ? 'AI connected' : el(doc, 'span', {}, 'AI is not connected on this server, so these open the editor but the plan step will ask for it. ',
    el(doc, 'a', { href: '/app/settings#ai', text: 'See how to turn it on' })));
  renderTools(doc.querySelector('#tool-groups'), doc);
  return session;
}

if (!globalThis.__RCUT_TEST__) start();
