// AI tools page: every AI ability in groups, each a link that opens a new project in the editor with the request
// typed into the Ask bar. Fixed text only; nothing here comes from the server but whether the AI is connected.
import { Api } from '../server.js';
import { el, getSession, guard, newProjectId, renderSidePlan, renderUserMenu, setNavCurrent } from './shell.js';

const editorUrl = (id, extra = {}) => `/app/editor?${new URLSearchParams({ project: id, ...extra })}`;

export const TOOL_GROUPS = [
  { title: 'Tighten a talking video', tools: [
    ['Cut pauses and filler words', 'Removes silences, ums, uhs, matlab and yaani by their exact times.', 'Cut the pauses and the filler words'],
    ['Remove retakes', 'When a line is said twice, keeps the last good take.', 'Remove the lines I said twice and keep the best take'],
    ['Start with a hook', 'Copies your strongest line to the very start.', 'Start with my best line as a hook'],
    ['Stock B-roll', 'Free stock shots over the moments you talk about something visual.', 'Add stock B-roll where I mention places and things'],
    ['Podcast camera switching', 'With a camera and mic per person, the picture follows whoever talks.', 'Switch the cameras to whoever is talking'],
    ['Jump-cut zooms', 'A slight zoom on every other cut so it feels deliberate.', 'Zoom in on every other jump cut'],
  ] },
  { title: 'Shorts and highlights', tools: [
    ['Vertical short', 'Keeps the best part, turns it 9:16 and follows the action.', 'Make a 30 second vertical short of the best part with captions'],
    ['Several shorts at once', 'Finds a few strong moments and makes each its own project.', 'Make 3 vertical shorts from the best moments'],
    ['Highlight reel', 'Keeps only the most interesting stretches.', 'Make a one minute highlight of the best parts'],
  ] },
  { title: 'Captions and text', tools: [
    ['Captions', 'Writes captions from the speech, in English or Urdu.', 'Add captions'],
    ['Colour key words', 'Names, numbers and strong words stand out in each line.', 'Colour the key words in the captions'],
    ['Translate captions', 'Into English, Urdu, Hindi or Arabic, or as a second line.', 'Add English subtitles above my captions'],
    ['Titles and lower thirds', 'A title at the start and a name card when someone appears.', 'Add a title at the start and a lower third with my name'],
    ['Call to action', 'A bold "subscribe" pill with a pop near the end.', 'Ask people to subscribe near the end'],
  ] },
  { title: 'Look and feel', tools: [
    ['Fast YouTube edit', 'Tighter speech, bold captions, zooms, sound effects and music.', 'Make it a fast YouTube style edit with sound effects'],
    ['Colour look', 'A warm, cool, cinematic or punchy look on every clip.', 'Give it a warm cinematic look'],
    ['Match colours', 'Footage from two cameras or different light looks like one shoot.', 'Match the colour of every clip to the first shot'],
    ['Transitions', 'A transition on every cut.', 'Add smooth transitions on every cut'],
    ['Progress bar', 'A bar that fills as the video plays.', 'Add a progress bar along the bottom'],
    ['Outro', 'A closing line and a fade at the end.', 'End with "Thanks for watching" and fade out'],
  ] },
  { title: 'Sound', tools: [
    ['Clean up the voice', 'Removes background noise and makes speech clearer.', 'Clean up my voice'],
    ['Music under the voice', 'Adds music from your library, quieter under speech.', 'Put music under everything and lower it when I speak'],
    ['Sound effects', 'Whooshes on cuts, pops on text, a ding on a good point.', 'Add a whoosh on every cut and a pop on each title'],
    ['Loudness for YouTube', 'Even loudness on export.', 'Make the loudness right for YouTube'],
  ] },
  { title: 'Posting', tools: [
    ['Titles, description, chapters', 'Ready to copy into YouTube.', 'Write titles, a description and chapters for YouTube'],
    ['Thumbnail', 'A punchy frame with big words, to download.', 'Make a YouTube thumbnail'],
    ['Review my edit', 'Names the weakest spots and offers fixes.', 'Review my edit and fix what is weak'],
  ] },
];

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
