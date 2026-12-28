// Edit by text: the words in the captions laid out as a script. Select words (or the pauses between them) and
// press Delete, and that stretch leaves the video, the sound and the captions together, as one undo step.
// The words come from captions with word times (made from speech on the server).
import { clipEnd } from './model.js';
import { removeRanges } from './ranges.js';

const PAD = 0.04;          // a little either side of a word, so cuts don't clip its edges
const PAUSE = 0.6;         // gaps at least this long show as a pause you can cut
const BREATH = 0.12;       // what a pause keeps on each side when it is cut
const PARAGRAPH = 1.5;     // a gap this long starts a new paragraph

const bare = (w) => String(w).toLowerCase().normalize('NFKC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * The script: words in timeline order with their timeline times, and pauses between them.
 * Each token is { kind: 'word', text, a, b, clip, cue, w } or { kind: 'pause', a, b }, plus `para` (paragraph number).
 */
export function scriptTokens(p) {
  const words = [];
  for (const c of p.clips.filter((x) => x.type === 'captions' && !x.translationOf)) {
    const end = clipEnd(c);
    for (const q of c.cues || []) {
      const ws = q.words || [];
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        if (!Number.isFinite(w.start)) continue;
        const a = c.start + (w.start - c.in);
        if (a < c.start - 0.01 || a >= end) continue;
        const srcEnd = Number.isFinite(w.end) ? w.end : (ws[i + 1]?.start ?? q.end);
        const b = Math.min(end, c.start + (srcEnd - c.in));
        words.push({ kind: 'word', text: String(w.text).trim(), a, b: Math.max(a + 0.02, b), clip: c.id, cue: q.id, w: i });
      }
    }
  }
  words.sort((x, y) => x.a - y.a);
  const out = [];
  let para = 0;
  for (let i = 0; i < words.length; i++) {
    const prev = words[i - 1];
    if (prev) {
      const gap = words[i].a - prev.b;
      if (gap >= PARAGRAPH) para += 1;
      if (gap >= PAUSE) out.push({ kind: 'pause', a: prev.b, b: words[i].a, para: gap >= PARAGRAPH ? para - 1 : para });
    }
    out.push({ ...words[i], para });
  }
  return out;
}

/** Whether the project has captions at all, and whether any have word times. */
export function scriptState(p) {
  const caps = p.clips.filter((x) => x.type === 'captions' && !x.translationOf);
  return { captions: caps.length > 0, words: caps.some((c) => c.cues?.some((q) => q.words?.length)) };
}

/** Timeline ranges for the chosen token indices: each run of neighbours becomes one cut. */
export function selectionRanges(tokens, picked) {
  const idx = [...new Set(picked)].filter((i) => tokens[i]).sort((x, y) => x - y);
  const runs = [];
  for (const i of idx) {
    const last = runs[runs.length - 1];
    if (last && i === last[1] + 1) last[1] = i; else runs.push([i, i]);
  }
  const out = [];
  for (const [f, l] of runs) {
    const first = tokens[f]; const last = tokens[l];
    let prevEnd = -Infinity; for (let j = f - 1; j >= 0; j--) if (tokens[j].kind === 'word') { prevEnd = tokens[j].b; break; }
    let nextStart = Infinity; for (let j = l + 1; j < tokens.length; j++) if (tokens[j].kind === 'word') { nextStart = tokens[j].a; break; }
    const a = first.kind === 'pause' ? first.a + BREATH : Math.max(prevEnd, first.a - PAD, 0);
    const b = last.kind === 'pause' ? last.b - BREATH : Math.min(nextStart, last.b + PAD);
    if (b - a > 0.02) out.push([a, b]);
  }
  return out;
}

/** Cut the chosen tokens from the video and their words from the captions. Returns { words, seconds }. */
export function cutTokens(p, tokens, picked) {
  const ranges = selectionRanges(tokens, picked);
  if (!ranges.length) return { words: 0, seconds: 0 };
  const gone = new Map();      // "clip/cue" -> Set of word indices
  let words = 0;
  for (const i of picked) {
    const t = tokens[i];
    if (t?.kind !== 'word') continue;
    const k = `${t.clip}/${t.cue}`;
    if (!gone.has(k)) gone.set(k, new Set());
    gone.get(k).add(t.w);
    words += 1;
  }
  // tidy the captions first, while their word times still match the tokens
  for (const c of p.clips.filter((x) => x.type === 'captions' && !x.translationOf)) {
    let touched = false;
    for (const q of c.cues || []) {
      const drop = gone.get(`${c.id}/${q.id}`);
      if (!drop || !q.words) continue;
      q.words = q.words.filter((_, i) => !drop.has(i));
      q.text = q.words.map((w) => w.text).join(' ').replace(/^[,\s]+/, '');
      delete q.keys;
      touched = true;
    }
    if (touched) c.cues = c.cues.filter((q) => String(q.text).trim());
  }
  return { words, seconds: removeRanges(p, ranges) };
}

/** Token indices of every place a word or phrase is said (whole words, any case). */
export function findInScript(tokens, query) {
  const want = String(query).split(/\s+/).map(bare).filter(Boolean);
  if (!want.length) return [];
  const wi = tokens.map((t, i) => (t.kind === 'word' ? i : -1)).filter((i) => i >= 0);
  const hits = [];
  for (let k = 0; k + want.length <= wi.length; k++) {
    if (!want.every((x, j) => bare(tokens[wi[k + j]].text) === x)) continue;
    const from = wi[k]; const to = wi[k + want.length - 1];
    for (let i = from; i <= to; i++) hits.push(i);
    k += want.length - 1;
  }
  return hits;
}

/** The token being heard at time t (binary search), or -1. */
export function tokenAt(tokens, t) {
  let lo = 0; let hi = tokens.length - 1; let hit = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (tokens[m].a <= t) { hit = m; lo = m + 1; } else hi = m - 1;
  }
  return hit >= 0 && t < tokens[hit].b ? hit : -1;
}

const secs = (s) => (s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`);

// ---- the Script tab -----------------------------------------------------------------------------------

/** Draw the Script tab. Called when the tab opens and after every edit while it is open. */
export function renderScript(app) {
  const page = document.querySelector('.tab-page[data-page="script"]');
  if (!page) return;
  const body = page.querySelector('#script-body');
  const st = scriptState(app.project);
  const s = app.script || (app.script = { tokens: [], sel: null, hits: [], query: '' });
  s.tokens = st.words ? scriptTokens(app.project) : [];
  s.sel = null;
  s.hits = s.query ? findInScript(s.tokens, s.query) : [];
  page.querySelector('#script-tools').hidden = !s.tokens.length;
  if (!s.tokens.length) {
    body.innerHTML = `<div class="script-empty"><b>${st.captions ? 'These captions have no word times' : 'No words yet'}</b>
      <p>${st.captions ? 'Typed or imported captions only have line times. Make captions from speech to edit by text.' : 'Make captions from the speech first. Then every word shows here, and you can cut the video by deleting words.'}</p>
      <button class="btn primary small" type="button" data-script-go="captions">Make captions from speech</button></div>`;
    paintBar(app);
    return;
  }
  const frag = document.createDocumentFragment();
  let para = null; let el = null;
  s.tokens.forEach((t, i) => {
    if (t.para !== para) { para = t.para; el = document.createElement('p'); el.className = 'script-para'; frag.append(el); }
    const sp = document.createElement('span');
    sp.dataset.i = String(i);
    if (t.kind === 'pause') { sp.className = 'tk pause'; sp.textContent = secs(t.b - t.a); sp.title = 'A pause. Select it and press Delete to shorten it.'; }
    else { sp.className = 'tk w'; sp.textContent = t.text; }
    el.append(sp, document.createTextNode(' '));
  });
  body.replaceChildren(frag);
  paintMarks(app);
  paintBar(app);
}

function picked(s) {
  if (!s.sel) return [];
  const [a, b] = s.sel[0] <= s.sel[1] ? s.sel : [s.sel[1], s.sel[0]];
  return Array.from({ length: b - a + 1 }, (_, k) => a + k);
}

function paintMarks(app) {
  const s = app.script; const body = document.querySelector('#script-body');
  if (!s || !body) return;
  const sel = new Set(picked(s)); const hits = new Set(s.hits);
  body.querySelectorAll('.tk').forEach((sp) => {
    const i = +sp.dataset.i;
    sp.classList.toggle('sel', sel.has(i));
    sp.classList.toggle('hit', hits.has(i));
  });
}

function paintBar(app) {
  const s = app.script; const bar = document.querySelector('#script-bar');
  if (!bar) return;
  const ids = s ? picked(s) : [];
  const count = document.querySelector('#script-count');
  if (count) count.textContent = s?.query ? (s.hits.length ? `${new Set(s.hits).size} word${s.hits.length === 1 ? '' : 's'}` : 'Not found') : '';
  const cutAll = document.querySelector('#script-cut-hits');
  if (cutAll) cutAll.hidden = !(s?.hits.length);
  if (!ids.length) { bar.hidden = true; return; }
  const ranges = selectionRanges(s.tokens, ids);
  const sec = ranges.reduce((n, [a, b]) => n + b - a, 0);
  const words = ids.filter((i) => s.tokens[i].kind === 'word').length;
  bar.hidden = false;
  bar.querySelector('b').textContent = words ? `${words} word${words === 1 ? '' : 's'} · ${secs(sec)}` : `Pause · ${secs(sec)} can go`;
}

/** Highlight the word being heard, called on every time update while the Script tab is open. */
export function markScriptNow(app) {
  const s = app.script;
  if (app.state.tab !== 'script' || !s?.tokens.length) return;
  const i = tokenAt(s.tokens, app.state.time);
  if (i === s.now) return;
  const body = document.querySelector('#script-body');
  body?.querySelector('.tk.now')?.classList.remove('now');
  s.now = i;
  if (i < 0) return;
  const sp = body?.querySelector(`.tk[data-i="${i}"]`);
  if (!sp) return;
  sp.classList.add('now');
  if (app.player?.playing) {
    const box = body.getBoundingClientRect(); const r = sp.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) sp.scrollIntoView?.({ block: 'center' });
  }
}

function cutSelection(app, ids, label) {
  const s = app.script;
  if (!ids.length) return;
  const r = cutTokens(app.project, s.tokens, ids);
  if (!r.seconds) return;
  app.commit(label);
  app.toast(`Cut ${r.words ? `${r.words} word${r.words === 1 ? '' : 's'}` : 'a pause'}: ${secs(r.seconds)} shorter. Undo brings ${r.words === 1 || !r.words ? 'it' : 'them'} back.`, 4000);
}

/** Wire the Script tab once. */
export function bindScript(app) {
  const page = document.querySelector('.tab-page[data-page="script"]');
  if (!page) return;
  const body = page.querySelector('#script-body');
  const tokOf = (e) => e.target.closest?.('.tk');
  let dragging = false;
  body.addEventListener('mousedown', (e) => {
    const sp = tokOf(e);
    if (!sp || e.button !== 0) return;
    e.preventDefault();
    body.focus({ preventScroll: true });
    const s = app.script; const i = +sp.dataset.i;
    s.sel = e.shiftKey && s.sel ? [s.sel[0], i] : [i, i];
    dragging = true;
    if (!e.shiftKey) app.seek(s.tokens[i].a);
    paintMarks(app); paintBar(app);
  });
  body.addEventListener('mouseover', (e) => {
    if (!dragging) return;
    const sp = tokOf(e);
    if (!sp) return;
    app.script.sel = [app.script.sel[0], +sp.dataset.i];
    paintMarks(app); paintBar(app);
  });
  window.addEventListener('mouseup', () => { dragging = false; });
  body.addEventListener('dblclick', (e) => { if (tokOf(e)) app.player?.play(); });
  body.addEventListener('keydown', (e) => {
    const s = app.script;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); e.stopPropagation();
      cutSelection(app, picked(s), 'Cut words');
    } else if (e.key === 'Escape') {
      s.sel = null; paintMarks(app); paintBar(app); e.stopPropagation();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && s.tokens.length) {
      e.preventDefault(); e.stopPropagation();
      const cur = s.sel ? s.sel[1] : Math.max(0, tokenAt(s.tokens, app.state.time));
      const n = Math.min(s.tokens.length - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1)));
      s.sel = e.shiftKey && s.sel ? [s.sel[0], n] : [n, n];
      if (!e.shiftKey) app.seek(s.tokens[n].a);
      paintMarks(app); paintBar(app);
      body.querySelector(`.tk[data-i="${n}"]`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === ' ') {
      e.preventDefault(); e.stopPropagation(); app.player?.toggle();
    }
  });
  page.addEventListener('click', (e) => {
    const go = e.target.closest?.('[data-script-go]');
    if (go) { app.showTab(go.dataset.scriptGo); return; }
    if (e.target.closest?.('#script-cut')) cutSelection(app, picked(app.script), 'Cut words');
    if (e.target.closest?.('#script-clear')) { app.script.sel = null; paintMarks(app); paintBar(app); }
    if (e.target.closest?.('#script-cut-hits')) {
      const s = app.script;
      cutSelection(app, s.hits, `Cut every “${s.query}”`);
    }
  });
  page.querySelector('#script-find').addEventListener('input', (e) => {
    const s = app.script || (app.script = { tokens: [], sel: null, hits: [], query: '' });
    s.query = e.target.value.trim();
    s.hits = s.query ? findInScript(s.tokens, s.query) : [];
    paintMarks(app); paintBar(app);
    if (s.hits.length) body.querySelector(`.tk[data-i="${s.hits[0]}"]`)?.scrollIntoView?.({ block: 'center' });
  });
}
