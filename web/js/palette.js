// The command palette (Ctrl+K or ⌘K): type a few letters to run anything in the editor, open a tab, or hand
// the words to the AI. Every command clicks the same button or calls the same method as the menus do.
import { TOOL_GROUPS } from './aitools-list.js';

const $ = (s) => document.querySelector(s);
const click = (sel) => () => { const b = $(sel); if (b && !b.disabled) b.click(); };

/** All commands: { id, label, group, keys?, hint?, run(app) }. */
export function commands(app) {
  const tab = (t) => () => app.showTab(t);
  const list = [
    ['import', 'Import files', 'File', 'add video picture music', null, click('#btn-import')],
    ['stock', 'Find free stock videos', 'File', 'pexels b-roll footage search', null, click('#btn-stock')],
    ['export', 'Export the video', 'File', 'render download mp4 gif save', 'Ctrl+E', click('#btn-export')],
    ['projects', 'Open a project', 'File', 'projects recent', null, click('#btn-projects')],
    ['new', 'New project', 'File', 'start blank', null, click('#btn-new')],
    ['sample', 'Try a sample project', 'File', 'demo example test', null, click('#pe-sample')],
    ['save-file', 'Save the project as a file', 'File', 'backup download project file', 'Ctrl+S', click('#btn-save-file')],
    ['dashboard', 'Go to the dashboard', 'File', 'home projects back', null, () => { location.href = '/app'; }],
    ['undo', 'Undo', 'Edit', '', 'Ctrl+Z', () => app.undo()],
    ['redo', 'Redo', 'Edit', '', 'Ctrl+Shift+Z', () => app.redo()],
    ['history', 'Edit history', 'Edit', 'undo list go back earlier changes', null, () => app.openHistory?.()],
    ['split', 'Split at the playhead', 'Edit', 'cut razor', 'S', () => app.split()],
    ['delete', 'Delete the selected clips', 'Edit', 'remove', 'Delete', () => app.remove(false)],
    ['ripple', 'Delete and close the gap', 'Edit', 'ripple remove', 'Shift+Delete', () => app.remove(true)],
    ['duplicate', 'Duplicate the selected clips', 'Edit', 'copy', 'Ctrl+D', () => app.duplicate()],
    ['marker', 'Add a marker here', 'Edit', 'note chapter flag', 'M', () => app.addMarkerHere?.()],
    ['review-pull', 'Get review comments', 'Edit', 'client feedback markers link', null, click('#btn-review-pull')],
    ['chapters', 'Copy markers as YouTube chapters', 'Edit', 'timestamps description', null, click('#btn-chapters')],
    ['record', 'Record from the camera or screen', 'Edit', 'webcam voice over', 'R', click('#btn-record')],
    ['play', 'Play or pause', 'View', 'start stop', 'Space', () => app.player?.toggle()],
    ['fit', 'Fit the timeline to the window', 'View', 'zoom all', '\\', () => app.timeline?.zoomToFit()],
    ['tab-media', 'Media', 'Panels', 'library files bin', null, tab('media')],
    ['tab-text', 'Titles and text', 'Panels', 'lower third heading', null, tab('text')],
    ['tab-captions', 'Captions', 'Panels', 'subtitles srt transcribe', null, tab('captions')],
    ['tab-script', 'Script: edit by deleting words', 'Panels', 'transcript text based', null, tab('script')],
    ['tab-effects', 'Effects, looks and transitions', 'Panels', 'colour color filter lut', null, tab('effects')],
    ['tab-brand', 'Brand kit and templates', 'Panels', 'logo colours intro', null, tab('brand')],
    ['help', 'Keyboard shortcuts and help', 'Help', 'keys shortcuts', '?', click('#btn-help')],
  ].map(([id, label, group, keys, hint, run]) => ({ id, label, group, keys, hint, run }));
  for (const g of TOOL_GROUPS) {
    for (const [name, what, say] of g.tools) {
      list.push({ id: `ai:${name}`, label: name, group: 'Ask the AI', keys: `ai ${what} ${say}`, hint: null, say,
        run: () => { app.askBar?.focus(say); app.askBar?.ask?.(say); } });
    }
  }
  return list;
}

/**
 * How well `q` matches `text`: letters in order, with extra points for word starts and runs. 0 means no match.
 */
export function fuzzy(q, text) {
  q = q.toLowerCase().trim(); text = text.toLowerCase();
  if (!q) return 1;
  const at = text.indexOf(q);
  if (at >= 0) return 100 - Math.min(at, 60) + (at === 0 || /[^\p{L}\p{N}]/u.test(text[at - 1]) ? 40 : 0);
  let score = 0; let j = 0; let run = 0;
  for (let i = 0; i < text.length && j < q.length; i++) {
    if (q[j] === ' ') { j++; i--; continue; }
    if (text[i] === q[j]) {
      run += 1; score += 1 + run + (i === 0 || text[i - 1] === ' ' ? 4 : 0); j++;
    } else run = 0;
  }
  return j >= q.length ? score : 0;
}

/** Commands for what was typed, best first; the words themselves can always go to the AI. */
export function search(list, q, max = 9) {
  const scored = list.map((c) => ({ c, s: Math.max(fuzzy(q, c.label) * 2, fuzzy(q, `${c.group} ${c.keys}`)) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (a.c.group === 'Ask the AI') - (b.c.group === 'Ask the AI'));
  const out = scored.slice(0, max).map((x) => x.c);
  const words = q.trim();
  if (words.split(/\s+/).length >= 2 || !out.length) {
    out.push({ id: 'ask', label: `Ask the AI: “${words}”`, group: 'Ask the AI', hint: 'Enter', say: words, run: (app) => { app.askBar?.focus(words); app.askBar?.ask?.(words); } });
  }
  return words ? out : list.filter((c) => c.group !== 'Ask the AI').slice(0, max).concat(list.filter((c) => c.group === 'Ask the AI').slice(0, 3));
}

export function bindPalette(app) {
  const dlg = $('#palette'); if (!dlg) return;
  const input = dlg.querySelector('#palette-q'); const box = dlg.querySelector('#palette-list');
  let shown = []; let at = 0;
  const all = () => commands(app);
  function paint() {
    box.replaceChildren(...shown.map((c, i) => {
      const li = document.createElement('li');
      li.id = `pal-${i}`; li.setAttribute('role', 'option'); li.className = `pal-item${i === at ? ' on' : ''}`;
      li.setAttribute('aria-selected', String(i === at));
      const name = document.createElement('span'); name.className = 'pal-label'; name.textContent = c.label;
      const grp = document.createElement('span'); grp.className = 'pal-group'; grp.textContent = c.hint || c.group;
      li.append(name, grp);
      li.addEventListener('mousemove', () => { if (at !== i) { at = i; paint(); } });
      li.addEventListener('click', () => run(i));
      return li;
    }));
    input.setAttribute('aria-activedescendant', shown.length ? `pal-${at}` : '');
    box.querySelector('.on')?.scrollIntoView?.({ block: 'nearest' });
  }
  function update() { shown = search(all(), input.value); at = 0; paint(); }
  function run(i) {
    const c = shown[i]; if (!c) return;
    dlg.close();
    c.run(app);
  }
  app.openPalette = () => { input.value = ''; update(); dlg.showModal(); input.focus(); };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(shown.length - 1, at + 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); paint(); }
    else if (e.key === 'Enter') { e.preventDefault(); run(at); }
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopPropagation();
      if (dlg.open) dlg.close(); else app.openPalette();
    }
  }, true);
  $('#btn-palette')?.addEventListener('click', () => app.openPalette());
}
