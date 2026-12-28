// The "Ask" bar under the preview: type or say what you want, see the plan, apply it as one undo step.
import { suggestFor } from './suggest.js';
import { timelineSummary, describeOp, applyPlan, clock, lookAtPictures, stepTime, fmt } from './aiedit.js';
import { addMarker } from './model.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const SUGGESTIONS = [
  'Review my edit and fix what is weak',
  'Cut the pauses and the ums',
  'Add captions',
  'Make a 30 second vertical short of the best part',
  'Give it a warm cinematic look with smooth transitions',
  'Clean up my voice and lower the music under it',
  'Make it a fast YouTube style edit with sound effects',
  'Make a thumbnail that says "I tried it for 30 days"',
  'Colour the key words in the captions',
  'Ask people to subscribe near the end',
  'Start with my best line as a hook',
  'End with "Thanks for watching" and fade out',
  'Zoom in on every other jump cut',
  'Suggest titles, a description and chapters',
];
const SPEECH_LANG = { auto: '', en: 'en-US', ur: 'ur-PK' };
const HISTORY_KEY = 'rcut-ask-history';
const HISTORY_MAX = 8;
export function loadHistory() { try { const h = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); return Array.isArray(h) ? h.filter((x) => typeof x === 'string').slice(0, HISTORY_MAX) : []; } catch { return []; } }
function remember(text) {
  const h = [text, ...loadHistory().filter((x) => x.toLowerCase() !== text.toLowerCase())].slice(0, HISTORY_MAX);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch { /* storage off: no history */ }
}
const MAX_RECORD_MS = 30000;
const chapterText = (chapters) => chapters.map((c) => `${clock(c.t)} ${c.title}`).join('\n');

export const ASK_HTML = `
<div id="ask" class="ask">
  <div id="ask-panel" class="ask-panel" hidden aria-live="polite"></div>
  <form id="ask-form" class="ask-bar" autocomplete="off">
    <svg class="ask-spark" viewBox="0 0 24 24"><path d="M12 3l1.8 4.9L19 9.7l-5.2 1.8L12 16.4l-1.8-4.9L5 9.7l5.2-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/></svg>
    <input id="ask-input" type="text" maxlength="2000" aria-label="Tell the editor what to do"
      placeholder="Tell the editor what to do, or press the mic and say it">
    <select id="ask-lang" class="mini-select" title="Language you speak in" aria-label="Spoken language">
      <option value="auto">Auto</option><option value="en">English</option><option value="ur">اردو</option></select>
    <button id="ask-mic" type="button" class="icon-btn ask-mic" title="Speak your request" aria-label="Speak your request" aria-pressed="false">
      <svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
    <button id="ask-go" type="submit" class="btn primary small">Ask</button>
  </form>
</div>`;

export class AskBar {
  constructor(app) {
    this.app = app;
    this.busy = false;
    this.plan = null;
    this.lastAsk = '';
    this.listening = null;
    this.convo = [];          // this session's earlier requests, so "shorter" or "less music" can follow up
    this.input = $('#ask-input');
    this.panel = $('#ask-panel');
    $('#ask-form').addEventListener('submit', (e) => { e.preventDefault(); this.ask(this.input.value); });
    $('#ask-mic').addEventListener('click', () => (this.listening ? this.listening.stop() : this.listen()));
    this.input.addEventListener('focus', () => { if (!this.input.value && !this.plan && !this.busy) this.showSuggestions(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' && !this.input.value) { const last = loadHistory()[0]; if (last) { e.preventDefault(); this.input.value = last; } }
    });
    this.input.addEventListener('input', () => { if (this.input.value && this.panel.dataset.kind === 'tips') this.close(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.panel.hidden && !this.busy) { this.close(); return; }
      const t = e.target;
      if (e.key === '/' && !(t && t.closest && t.closest('input, textarea, select, [contenteditable]')) && !document.querySelector('dialog[open]')) {
        e.preventDefault(); this.input.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => { if (this.panel.dataset.kind === 'tips' && !e.target.closest('#ask')) this.close(); });
  }

  /** Put the cursor in the bar (the AI button, the "/" key and the example chips use this). */
  focus(text) {
    if (typeof text === 'string') {
      this.input.value = text;
      this.close();
    }
    this.input.focus();
    this.input.setSelectionRange?.(this.input.value.length, this.input.value.length);
    this.input.scrollIntoView?.({ block: 'nearest' });
  }

  get ready() {
    const i = this.app.serverInfo;
    return Boolean(i && i.ai && (this.app.user || i.open));
  }

  // ---- panel states ---------------------------------------------------------------------------
  show(kind, html) {
    this.panel.dataset.kind = kind;
    this.panel.innerHTML = html;
    this.panel.hidden = false;
    this.panel.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.close()));
  }
  close() { this.panel.hidden = true; this.panel.dataset.kind = ''; this.plan = null; }

  showSuggestions() {
    const recent = loadHistory();
    let fits = [];
    try { fits = suggestFor(this.app.project, { peaksOf: this.app.peaksOf?.bind(this.app) || (() => null), info: this.app.serverInfo }); } catch { fits = []; }
    this.show('tips', `${recent.length ? `<div class="ask-head"><b>Recent</b></div>
      <div class="ask-tips ask-recent">${recent.map((s) => `<button type="button" class="chip">${esc(s)}</button>`).join('')}</div>` : ''}
      ${this.convo.length ? `<div class="ask-convo"><span class="tiny">Follow-ups build on “${esc(this.convo[this.convo.length - 1].ask.slice(0, 60))}”</span><button type="button" class="btn ghost small" data-fresh>Start fresh</button></div>` : ''}
      ${fits.length ? `<div class="ask-head"><b>For this video</b></div>
      <div class="ask-tips ask-fit">${fits.map((x) => `<button type="button" class="chip fit" title="${esc(x.why)}"><span>${esc(x.ask)}</span><small>${esc(x.why)}</small></button>`).join('')}</div>` : ''}
      <div class="ask-head"><b>Try asking</b><span class="tiny">Press / to jump here</span></div>
      <div class="ask-tips">${SUGGESTIONS.map((s) => `<button type="button" class="chip">${esc(s)}</button>`).join('')}</div>`);
    this.panel.querySelector('[data-fresh]')?.addEventListener('mousedown', (e) => { e.preventDefault(); this.convo = []; this.showSuggestions(); });
    this.panel.querySelectorAll('.chip').forEach((b) => b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const text = (b.querySelector('span') || b).textContent;
      this.input.value = text; this.ask(text);
    }));
  }

  showNote(title, text) {
    this.show('note', `<div class="ask-head"><b>${esc(title)}</b><button type="button" class="icon-btn small" data-close aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><p class="ask-say">${esc(text)}</p>`);
  }

  showWorking(text) {
    this.show('busy', `<div class="ask-busy"><span class="ask-dots"><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`);
  }

  // ---- asking ---------------------------------------------------------------------------------
  async ask(text, { again = false } = {}) {
    text = String(text || '').trim();
    if (!text || this.busy) return;
    if (!this.app.serverInfo) { this.showNote('AI editing needs your server', 'Start the Radixyn Cut server, then ask again. Everything else in the editor works without it.'); return; }
    if (!this.app.serverInfo.ai) { this.showNote('AI editing needs a DeepSeek key on your server', 'Add DEEPSEEK_API_KEY to the server’s .env file and restart it. The README shows how.'); return; }
    if (!this.ready) { this.showNote('Sign in first', 'AI editing runs on your account. Sign in from the top right, then ask again.'); return; }
    this.busy = true;
    this.lastAsk = text;
    if (!again) remember(text);
    this.showWorking(again ? 'Reading the words and planning the edit…' : 'Planning the edit…');
    try {
      const line = () => $('.ask-busy span:last-child', this.panel);
      await lookAtPictures(this.app, { onProgress: ({ stage }) => { if (line()) line().textContent = `${stage}…`; } }).catch(() => 0);
      if (line()) line().textContent = again ? 'Reading the words and planning the edit…' : 'Planning the edit…';
      const res = await this.app.api.aiEdit(text, timelineSummary(this.app), this.convo.slice(-4));
      if (again || this.app.project.clips.some((c) => c.type === 'captions')) res.ops = res.ops.filter((o) => o.op !== 'add_captions');
      this.plan = res;
      if (!again) this.convo.push({ ask: text, say: res.say, steps: res.ops.map((o) => describeOp(o, this.app)), applied: false });
      this.convo = this.convo.slice(-4);
      this.renderPlan(res);
    } catch (e) {
      this.showNote('That didn’t work', e.message || 'The server didn’t answer.');
    } finally { this.busy = false; }
  }

  renderPlan(res) {
    const ops = res.ops || [];
    const pub = res.publish;
    const steps = ops.map((op, i) => {
      const t = stepTime(op);
      const jump = t === null ? '' : `<button type="button" class="ask-jump" data-jump="${t}" title="Go to this moment">${esc(fmt(t))}</button>`;
      return `<li><label><input type="checkbox" data-step="${i}" checked><span>${esc(describeOp(op, this.app))}</span></label>${jump}</li>`;
    }).join('');
    const pubHtml = pub ? `<div class="ask-pub">
      ${pub.titles?.length ? `<section><h5>Titles</h5>${pub.titles.map((t) => `<div class="pub-row"><span>${esc(t)}</span><button type="button" class="btn ghost small" data-copy="${esc(t)}">Copy</button></div>`).join('')}</section>` : ''}
      ${pub.description ? `<section><h5>Description <button type="button" class="btn ghost small" data-copy="${esc(pub.description)}">Copy</button></h5><p class="pub-desc">${esc(pub.description)}</p></section>` : ''}
      ${pub.chapters?.length ? `<section><h5>Chapters <button type="button" class="btn ghost small" data-copy="${esc(chapterText(pub.chapters))}">Copy</button><button type="button" class="btn ghost small" id="ask-chapters">Add as markers</button></h5><pre class="pub-ch">${esc(chapterText(pub.chapters))}</pre></section>` : ''}
      ${pub.thumbnail_text ? `<section><h5>Thumbnail words</h5><div class="pub-row"><span>${esc(pub.thumbnail_text)}</span><button type="button" class="btn ghost small" data-copy="${esc(pub.thumbnail_text)}">Copy</button></div></section>` : ''}
    </div>` : '';
    const needs = res.needs_transcript ? '<p class="tiny ask-needs">I’ll add captions first so I can read the words, then plan the rest.</p>' : '';
    this.show('plan', `<div class="ask-head"><b>${esc(this.lastAsk)}</b><button type="button" class="icon-btn small" data-close aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <p class="ask-say">${esc(res.say)}</p>
      ${steps ? `<ol class="ask-steps">${steps}</ol>${needs}` : ''}
      ${pubHtml}
      ${steps ? `<div class="ask-actions"><span class="tiny">One undo puts it all back.</span><button type="button" class="btn small" data-close>Cancel</button><button type="button" class="btn primary small" id="ask-apply">Apply ${ops.length === 1 ? 'the step' : `${ops.length} steps`}</button></div>` : ''}`);
    this.panel.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { this.app.toast('Couldn’t copy. Select the text instead.'); }
    }));
    $('#ask-chapters', this.panel)?.addEventListener('click', (e) => {
      for (const c of pub.chapters) addMarker(this.app.project, c.t, { note: c.title });
      this.app.commit('Chapters as markers');
      e.target.disabled = true; e.target.textContent = 'Added';
    });
    this.panel.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => this.app.seek(Number(b.dataset.jump) + 0.01)));
    const apply = $('#ask-apply', this.panel);
    const boxes = [...this.panel.querySelectorAll('[data-step]')];
    boxes.forEach((b) => b.addEventListener('change', () => {
      const n = boxes.filter((x) => x.checked).length;
      apply.disabled = !n; apply.textContent = n === 1 ? 'Apply the step' : `Apply ${n} steps`;
    }));
    apply?.addEventListener('click', () => this.apply(boxes.filter((x) => x.checked).map((x) => ops[Number(x.dataset.step)])));
  }

  async apply(ops) {
    if (this.busy || !ops.length) return;
    const res = this.plan;
    const turn = this.convo[this.convo.length - 1];
    if (turn) { turn.applied = true; turn.steps = ops.map((o) => describeOp(o, this.app)); }
    this.busy = true;
    const app = this.app;
    app.player.pause?.();
    // a live list: each step ticks off as it's done
    this.show('busy', `<div class="ask-head"><b>Editing…</b></div><ol class="ask-live">${ops.map((op) => `<li><span>${esc(describeOp(op, app))}</span><em></em></li>`).join('')}</ol>`);
    const items = [...this.panel.querySelectorAll('.ask-live li')];
    let results = [];
    try {
      results = await applyPlan(app, ops, {
        onStep: (i) => { items.forEach((li, k) => { li.className = k < i ? 'ok' : k === i ? 'now' : ''; }); },
        onProgress: ({ stage }) => { const now = this.panel.querySelector('.ask-live li.now em'); if (now && stage) now.textContent = stage; },
      });
    } finally {
      app.commit('AI edit');
      app.ensurePeaks?.();
      await app.player.sync?.();
      app.timeline?.render?.();
      this.busy = false;
    }
    const failed = results.filter((r) => !r.done);
    for (const u of this._urls || []) URL.revokeObjectURL(u);
    this._urls = [];
    const pics = (results.files || []).map((f) => {
      const url = URL.createObjectURL(f.blob); this._urls.push(url);
      return `<figure class="ask-thumb"><img src="${url}" alt="Thumbnail"><figcaption><span class="tiny">Not added to the video</span><a class="btn small primary" href="${url}" download="${esc(f.name)}">Download</a></figcaption></figure>`;
    }).join('');
    const list = results.map((r) => `<li class="${r.done ? 'ok' : 'no'}"><span>${esc(describeOp(r.op, app))}</span>${r.note ? `<em>${esc(r.note)}</em>` : ''}</li>`).join('');
    this.show('done', `<div class="ask-head"><b>${failed.length ? `Done, ${failed.length} step${failed.length === 1 ? '' : 's'} couldn’t run` : 'Done'}</b>
      <span class="ask-head-btns"><button type="button" class="btn ghost small" id="ask-undo">Undo</button><button type="button" class="icon-btn small" data-close aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span></div>
      <ul class="ask-results">${list}</ul>${pics}`);
    $('#ask-undo', this.panel).addEventListener('click', () => { app.undo(); if (turn) turn.applied = false; this.close(); app.toast('Put back as it was'); });
    this.input.value = '';
    // the request needed the words: now that captions are on, plan the rest
    const captioned = results.some((r) => r.op.op === 'add_captions' && r.done);
    if (res?.needs_transcript && captioned) await this.ask(this.lastAsk, { again: true });
  }

  // ---- voice ----------------------------------------------------------------------------------
  listen() {
    if (this.busy) return;
    const lang = $('#ask-lang').value;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) this._listenBrowser(SR, lang); else this._listenServer(lang);
  }

  _mic(on) {
    const b = $('#ask-mic');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    this.input.placeholder = on ? 'Listening… press the mic again when you’re done' : 'Tell the editor what to do, or press the mic and say it';
  }

  _listenBrowser(SR, lang) {
    const r = new SR();
    r.lang = SPEECH_LANG[lang] || navigator.language || 'en-US';
    r.interimResults = true;
    r.continuous = false;
    let final = '';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
      }
      this.input.value = (final + interim).trim();
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.app.toast('Allow the microphone for this page to speak your request.', 6000);
      else if (e.error === 'network' && this.app.serverInfo?.captions) { this.listening = null; this._mic(false); this._listenServer(lang); }
    };
    r.onend = () => {
      if (this.listening !== r) return;
      this.listening = null; this._mic(false);
      if (final.trim()) this.ask(final);
    };
    this.listening = r;
    this._mic(true);
    r.start();
  }

  async _listenServer(lang) {
    if (!this.app.serverInfo?.captions || !this.ready) {
      this.showNote('Type your request instead', 'This browser can’t turn speech into words by itself, and your server isn’t set up to listen. Typing works the same.');
      return;
    }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { this.app.toast('Allow the microphone for this page to speak your request.', 6000); return; }
    const rec = new MediaRecorder(stream);
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    const timer = setTimeout(stop, MAX_RECORD_MS);
    rec.onstop = async () => {
      clearTimeout(timer);
      stream.getTracks().forEach((t) => t.stop());
      this.listening = null; this._mic(false);
      const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' });
      if (blob.size < 2000) return;
      this.showWorking('Turning your voice into words…');
      try {
        const { text } = await this.app.api.aiListen(blob, lang);
        this.input.value = text || '';
        if (text) this.ask(text); else this.showNote('I didn’t catch that', 'Try again a little closer to the mic, or type it.');
      } catch (e) { this.showNote('That didn’t work', e.message); }
    };
    this.listening = { stop };
    this._mic(true);
    rec.start();
  }
}
