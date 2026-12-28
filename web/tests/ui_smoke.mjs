// Editor screen smoke test in jsdom: loads index.html and app.js, then drives the real buttons, keys and
// timeline with fake media (jsdom has no video decoding, so media are added straight to the project).
// Run: npm install && npm run test:ui   (needs the jsdom dev dependency)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

let JSDOM;
try { ({ JSDOM } = await import('jsdom')); } catch { JSDOM = null; }
const here = path.dirname(fileURLToPath(import.meta.url));

function fakeCtx() {
  const noop = () => {};
  const measureText = (s) => ({ width: String(s).length * 10 });
  return new Proxy({ measureText }, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
}

async function boot() {
  const html = readFileSync(path.join(here, '..', 'editor.html'), 'utf8').replace(/<script type="module".*?<\/script>/, '');
  const dom = new JSDOM(html, { url: 'http://localhost:8020/', pretendToBeVisual: true });
  const w = dom.window;
  w.HTMLCanvasElement.prototype.getContext = () => fakeCtx();
  w.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new w.Blob(['x'])); };
  w.HTMLMediaElement.prototype.load = () => {};
  w.HTMLMediaElement.prototype.pause = () => {};
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  w.URL.createObjectURL = () => 'blob:fake';
  w.URL.revokeObjectURL = () => {};
  w.confirm = () => true;
  const globals = ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Option', 'Blob', 'File',
    'Event', 'KeyboardEvent', 'MouseEvent', 'requestAnimationFrame', 'getComputedStyle', 'XMLHttpRequest', 'FormData'];
  for (const g of globals) {
    try { Object.defineProperty(globalThis, g, { value: w[g], configurable: true, writable: true }); } catch { /* read-only */ }
  }
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.URL.createObjectURL = () => 'blob:fake';
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  globalThis.structuredClone ??= (x) => JSON.parse(JSON.stringify(x));
  await import(`../js/app.js?${Date.now()}`);
  const app = w.rcut || globalThis.window.rcut;
  for (let i = 0; i < 50 && !(app && app.timeline && app.player); i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 30));
  return { w, app, $: (s) => w.document.querySelector(s) };
}

test('editor screen: add media, edit with buttons and keys, undo, export dialog', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  assert.ok(app, 'app started');
  assert.equal($('#time-total').textContent, '00:00:00');
  // fake imports
  const { addMedia } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'beach.mp4', duration: 12, width: 1920, height: 1080, hasAudio: true });
  const pic = addMedia(app.project, { kind: 'image', name: 'logo.png', width: 400, height: 400 });
  app.available.add(v.id); app.available.add(pic.id);
  app.commit('Import');
  assert.equal(w.document.querySelectorAll('.bin-item').length, 2);

  // double-click a bin item puts it on the timeline at the playhead
  w.document.querySelector('.bin-item').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.equal(app.project.clips.length, 1);
  assert.equal(w.document.querySelectorAll('.clip').length, 1);
  assert.equal($('#time-total').textContent, '00:12:00');
  assert.equal($('#inspector-title').textContent, 'Clip');

  // split with the S key at 5 s
  app.seek(5);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 's' }));
  assert.equal(app.project.clips.length, 2);
  // inspector slider changes the clip and commits on change
  const before = app.undoStack.length;
  app.select([app.project.clips[0].id]);
  const scale = w.document.querySelector('#inspector-body input[type=number][data-k="scale"]');
  scale.value = '50';
  scale.dispatchEvent(new w.Event('input'));
  scale.dispatchEvent(new w.Event('change'));
  assert.equal(app.project.clips[0].scale, 0.5);
  assert.equal(app.undoStack.length, before + 1);

  // delete gap (ripple) with the button, then undo twice and redo
  $('#btn-ripple').click();
  assert.equal(app.project.clips.length, 1);
  assert.equal(app.project.clips[0].start, 0);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  assert.equal(app.project.clips.length, 2);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  assert.equal(app.project.clips[0].scale, 1);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true }));
  assert.equal(app.project.clips[0].scale, 0.5);

  // tracks: add, hide via header button
  $('#btn-add-video-track').click();
  assert.equal(app.project.tracks.filter((t) => t.kind === 'video').length, 3);
  w.document.querySelector('.tl-head .icon-btn').click();
  assert.equal(app.project.tracks[0].hidden, true);

  // frame size preset changes the project
  const preset = $('#preset');
  preset.value = '9:16';
  preset.dispatchEvent(new w.Event('change'));
  assert.deepEqual([app.project.settings.width, app.project.settings.height], [1080, 1920]);

  // cut tool toggles with C, snapping with N
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'c' }));
  assert.equal(app.state.tool, 'razor');
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'n' }));
  assert.equal(app.state.snap, false);

  // drag a clip 3 s to the right, then drag its right edge 2 s to the left
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'v' }));
  const clip = app.project.clips.find((c) => Math.abs(c.start - 5) < 1e-6);
  const pps = app.state.pps;
  const el = () => w.document.querySelector(`[data-clip="${clip.id}"]`);
  const ev = (type, target, x) => target.dispatchEvent(new w.MouseEvent(type, { bubbles: true, clientX: x, clientY: 5, button: 0 }));
  ev('pointerdown', el(), 6 * pps);
  ev('pointermove', w, 9 * pps);
  ev('pointerup', w, 9 * pps);
  assert.ok(Math.abs(clip.start - 8) < 1e-6, `moved to ${clip.start}`);
  const len0 = clip.out - clip.in;
  ev('pointerdown', el().querySelector('.clip-handle.right'), (8 + len0) * pps);
  ev('pointermove', w, (6 + len0) * pps);
  ev('pointerup', w, (6 + len0) * pps);
  assert.ok(Math.abs((clip.out - clip.in) - (len0 - 2)) < 1e-6, 'trimmed by 2 s');

  // titles: the T key adds one above the footage, typing in the inspector changes it
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 't' }));
  const title = app.project.clips.find((c) => c.type === 'text');
  assert.ok(title, 'title added');
  assert.equal($('#inspector-title').textContent, 'Title');
  const ta = $('#insp-text');
  ta.value = 'Hello Lahore';
  ta.dispatchEvent(new w.Event('input'));
  ta.dispatchEvent(new w.Event('change'));
  assert.equal(title.text, 'Hello Lahore');
  w.document.querySelector('#inspector-body [data-t="caps"]').click();
  assert.equal(title.style.caps, true);
  assert.ok(w.document.querySelector(`[data-clip="${title.id}"]`).textContent.includes('Hello Lahore'));

  // captions: type them yourself, edit a line, export button exists
  app.showTab('captions');
  assert.equal(w.document.querySelector('[data-page="captions"]').hidden, false);
  assert.equal($('#cap-auto').disabled, true);           // no server in this test
  $('#cap-empty').click();
  const cap = app.project.clips.find((c) => c.type === 'captions');
  assert.ok(cap && cap.cues.length === 1);
  const line = w.document.querySelector('#cue-list .cue-text');
  line.value = 'First words';
  line.dispatchEvent(new w.Event('input'));
  line.dispatchEvent(new w.Event('change'));
  assert.equal(cap.cues[0].text, 'First words');
  assert.ok(w.document.querySelector('#inspector-body [data-x="srt"]'));
  w.document.querySelector('#inspector-body [data-preset="punch"]').click();
  assert.equal(cap.wordHighlight, true);

  // the project autosaves to localStorage
  await new Promise((r) => setTimeout(r, 500));
  const saved = JSON.parse(w.localStorage.getItem('rcut.project'));
  assert.equal(saved.clips.length, app.project.clips.length);

  // export dialog opens with engines listed (no WebCodecs in jsdom, so only compatibility mode is offered)
  await app.openExport();
  assert.ok($('#export-dialog').hasAttribute('open'));
  const opts = [...$('#ex-engine').options].map((o) => [o.value, o.disabled]);
  assert.deepEqual(opts.map((o) => o[0]), ['auto', 'browser', 'server', 'wasm']);
  assert.equal(opts.find((o) => o[0] === 'browser')[1], true);
});

test('effects: add a transition on a cut, change it, colour a clip and key it', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'beach.mp4', duration: 12, width: 1920, height: 1080, hasAudio: true });
  app.available.add(v.id);
  app.commit('Import');
  w.document.querySelector('.bin-item').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  app.seek(5);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 's' }));
  const [a, b] = [...app.project.clips].sort((x, y) => x.start - y.start);

  // the Effects tab lists the transitions; with nothing selected a tile goes on the cut nearest the playhead
  app.select([]);
  app.showTab('effects');
  assert.equal(w.document.querySelectorAll('#transition-grid .tr-tile').length, 8);
  w.document.querySelector('#transition-grid [data-type="slideleft"]').click();
  assert.equal(b.transition.type, 'slideleft');
  assert.ok(w.document.querySelector(`.tr-mark[data-cut="${b.id}"]`), 'band drawn on the cut');

  // the clip settings change it to a wipe and back to a straight cut
  const sel = w.document.querySelector('#inspector-body select[data-tr="type"]');
  sel.value = 'wipeleft';
  sel.dispatchEvent(new w.Event('change'));
  assert.equal(b.transition.type, 'wipeleft');
  const len = w.document.querySelector('#inspector-body input[type=number][data-tr="dur"]');
  len.value = '1.2';
  len.dispatchEvent(new w.Event('input'));
  len.dispatchEvent(new w.Event('change'));
  assert.equal(b.transition.dur, 1.2);
  w.document.querySelector('#inspector-body [data-fxact="tr-remove"]').click();
  assert.equal(b.transition, undefined);
  // the + on a bare cut adds a cross dissolve
  w.document.querySelector(`.cut-add[data-cut-add="${b.id}"]`).dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  assert.equal(b.transition.type, 'fade');

  // colour: a look, then a slider; green screen on with a softer edge
  app.select([a.id]);
  w.document.querySelector('#inspector-body .look-chips [data-look="mono"]').click();
  assert.equal(a.fx.saturation, -100);
  assert.equal(a.fx.look, 'mono');
  const bright = w.document.querySelector('#inspector-body input[type=number][data-fx="brightness"]');
  bright.value = '20';
  bright.dispatchEvent(new w.Event('input'));
  bright.dispatchEvent(new w.Event('change'));
  assert.equal(a.fx.brightness, 20);
  assert.equal(a.fx.look, undefined);
  const sw = w.document.querySelector('#inspector-body [data-fxact="key-toggle"]');
  sw.checked = true;
  sw.dispatchEvent(new w.Event('change'));
  assert.equal(a.fx.key.on, true);
  const soft = w.document.querySelector('#inspector-body input[type=number][data-key="blend"]');
  soft.value = '20';
  soft.dispatchEvent(new w.Event('input'));
  soft.dispatchEvent(new w.Event('change'));
  assert.equal(a.fx.key.blend, 0.2);
  assert.ok(w.document.querySelector(`[data-clip="${a.id}"] .clip-fx`), 'timeline shows the effects badge');
  // undo brings the soft edge back
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  assert.equal(app.project.clips.find((c) => c.id === a.id).fx.key.blend, 0.08);
});

test('sound: fades, lower under voice, track volume, record a voiceover', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'talk.mp4', duration: 10, width: 1920, height: 1080, hasAudio: true });
  const song = addMedia(app.project, { kind: 'audio', name: 'song.mp3', duration: 30 });
  app.available.add(v.id); app.available.add(song.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  app.seek(0);
  app.addToTimeline(song.id);
  const music = app.selectedClip();
  assert.equal(app.project.media[music.mediaId].kind, 'audio');

  // the Sound card: music by default, fade in, lower under voice with an amount
  assert.ok(w.document.querySelector('#inspector-body [data-snd="music"].on'));
  const fin = w.document.querySelector('#inspector-body input[type=number][data-k="audioFadeIn"]');
  fin.value = '1.5';
  fin.dispatchEvent(new w.Event('input'));
  fin.dispatchEvent(new w.Event('change'));
  assert.equal(music.audioFadeIn, 1.5);
  const sw = w.document.querySelector('#inspector-body [data-sndact="duck"]');
  sw.checked = true;
  sw.dispatchEvent(new w.Event('change'));
  assert.deepEqual(music.duck, { on: true, amount: 14 });
  const amt = w.document.querySelector('#inspector-body input[type=number][data-duck="amount"]');
  amt.value = '20';
  amt.dispatchEvent(new w.Event('input'));
  amt.dispatchEvent(new w.Event('change'));
  assert.equal(music.duck.amount, 20);
  // with made-up waveforms, the song dips while the video talks and the timeline says so
  const rms = new Uint8Array(1000).map((_, i) => (i >= 200 && i < 500 ? 90 : 2));
  app.peaks.set(v.id, { rate: 100, duration: 10, peak: rms, rms });
  app.peaks.set(song.id, { rate: 100, duration: 30, peak: new Uint8Array(3000).fill(150), rms: new Uint8Array(3000).fill(60) });
  app.refreshSound();
  assert.ok(app.ducks.has(music.id));
  assert.ok(w.document.querySelector(`[data-clip="${music.id}"] .clip-duck`));
  // switching it to voice turns the dip off
  w.document.querySelector('#inspector-body [data-snd="voice"]').click();
  assert.equal(music.duck, undefined);

  // track volume slider in the track header
  const vol = w.document.querySelector(`.tl-head-vol`);
  vol.value = '50';
  vol.dispatchEvent(new w.Event('input'));
  vol.dispatchEvent(new w.Event('change'));
  assert.equal(app.project.tracks.find((t) => t.kind === 'audio').volume, 0.5);

  // record: a pretend microphone and recorder; the take lands where the playhead was
  let stopped = false;
  w.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped = true; } }] }) };
  w.MediaRecorder = class {
    static isTypeSupported(t) { return t.startsWith('audio/webm'); }
    constructor() { this.mimeType = 'audio/webm;codecs=opus'; }
    start() { setTimeout(() => this.onstart && this.onstart(), 0); }
    stop() { this.ondataavailable({ data: new w.Blob(['x'.repeat(100)], { type: 'audio/webm' }) }); setTimeout(() => this.onstop(), 0); }
  };
  globalThis.MediaRecorder = w.MediaRecorder;
  Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true });
  app.importFiles = async (files) => {
    const m = addMedia(app.project, { kind: 'audio', name: files[0].name, duration: 3 });
    app.available.add(m.id);
    return [m.id];
  };
  app.seek(4);
  $('#btn-record').click();
  await new Promise((r) => setTimeout(r, 2400));               // 3, 2, 1
  assert.equal(app.recorder.state, 'recording');
  assert.equal($('#rec-overlay').hidden, false);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'r' }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(app.recorder.state, 'idle');
  assert.ok(stopped, 'microphone released');
  const take = app.selectedClip();
  assert.ok(take && app.project.media[take.mediaId].voiceover);
  assert.ok(Math.abs(take.start - 4) < 0.2, `take at ${take.start}`);
  assert.match(app.project.media[take.mediaId].name, /^Voiceover 1\.webm$/);
});

test('motion: keyframes from the diamonds, a one-click zoom, and diamonds on the timeline', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  const pic = addMedia(app.project, { kind: 'image', name: 'photo.jpg', width: 1600, height: 900 });
  app.available.add(pic.id);
  app.commit('Import');
  app.seek(0);
  app.addToTimeline(pic.id);
  const c = app.selectedClip();
  const q = (s) => w.document.querySelector(`#inspector-body ${s}`);
  const set = (sel, v) => { const i = q(sel); i.value = String(v); i.dispatchEvent(new w.Event('input')); i.dispatchEvent(new w.Event('change')); };

  // turn on animation for Horizontal at 2 s (a key also goes at the start), then move at 4 s
  app.seek(2);
  q('[data-kf="x"]').click();
  assert.equal(c.keys.x.length, 2);
  app.seek(4);
  set('input[type=number][data-k="x"]', 300);
  assert.deepEqual(c.keys.x.map((k) => k[0]), [0, 2, 4]);
  assert.equal(c.keys.x[2][1], 300);
  assert.equal(c.x, 0);                                       // the plain value is left alone
  // the field follows the playhead
  app.seek(3);
  assert.equal(Number(q('input[type=number][data-k="x"]').value), 150);
  // previous keyframe button jumps to 2 s
  q('[data-kfnav="-1"]').click();
  assert.ok(Math.abs(app.state.time - 2) < 1e-6);
  // the curve of the stretch from here
  const sel = q('select[data-ease]');
  sel.value = 'linear';
  sel.dispatchEvent(new w.Event('change'));
  assert.equal(c.keys.x[1][2], 'linear');
  // diamonds on the timeline, one click seeks
  const marks = w.document.querySelectorAll(`[data-clip="${c.id}"] .kf-mark`);
  assert.equal(marks.length, 3);
  marks[2].dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  assert.ok(Math.abs(app.state.time - 4) < 1e-6);

  // one-click zoom replaces the movement; Clear stops it
  q('[data-motion="zoomIn"]').click();
  assert.equal(c.keys.x, undefined);
  assert.equal(c.keys.scale.length, 2);
  q('[data-motion="none"]').click();
  assert.equal(c.keys, undefined);
  // rotation without keys is a plain value
  set('input[type=number][data-k="rotation"]', 15);
  assert.equal(c.rotation, 15);
});

test('brand: kit saved in the browser, templates added, logo on the whole video, brand on titles', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  app.showTab('brand');
  assert.equal(w.document.querySelectorAll('#template-grid .tpl-tile').length, 6);
  // name and main colour are kept for next time
  const name = $('#brand-name');
  name.value = 'Radixyn';
  name.dispatchEvent(new w.Event('change'));
  const main = w.document.querySelector('#brand-kit [data-color="0"]');
  main.value = '#2266ff';
  main.dispatchEvent(new w.Event('change'));
  const saved = JSON.parse(w.localStorage.getItem('rcut.brand'));
  assert.deepEqual([saved.name, saved.colors[0]], ['Radixyn', '#2266ff']);

  // intro at the playhead: a colour card and the brand name as the title
  w.document.querySelector('#template-grid [data-template="intro"]').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(app.project.clips.some((c) => c.type === 'text' && c.text === 'Radixyn'));
  assert.ok(Object.values(app.project.media).some((m) => /^Colour #/.test(m.name)));

  // slideshow from the pictures in the bin
  for (let i = 0; i < 3; i++) app.available.add(addMedia(app.project, { kind: 'image', name: `p${i}.jpg`, width: 1200, height: 800 }).id);
  app.seek(app.duration());
  w.document.querySelector('#template-grid [data-template="slideshow"]').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.project.clips.filter((c) => /^p\d\.jpg$/.test(app.project.media[c.mediaId]?.name || '')).length, 3);

  // logo: upload (stored for every project), put on the whole video in the bottom right
  const logo = new w.File(['logo'], 'logo.png', { type: 'image/png' });
  const { setBrandLogo, addLogoToVideo, renderBrandTab } = await import('../js/brandui.js');
  await setBrandLogo(app, logo);
  app.brand.logo.corner = 'br';
  app.importFiles = async (files) => {
    const m = addMedia(app.project, { kind: 'image', name: files[0].name, width: 400, height: 200 });
    app.available.add(m.id);
    return [m.id];
  };
  renderBrandTab(app);
  assert.ok($('#brand-logo-add'));
  const c = await addLogoToVideo(app);
  assert.ok(c && c.x > 0 && c.y > 0, 'bottom right');
  assert.equal(c.out - c.in, app.duration());
  // a second press moves it instead of adding another
  app.brand.logo.corner = 'tl';
  await addLogoToVideo(app);
  assert.equal(app.project.clips.filter((x) => x.mediaId === c.mediaId).length, 1);
  assert.ok(c.x < 0 && c.y < 0);

  // brand on all titles
  $('#brand-apply').click();
  const t = app.project.clips.find((x) => x.type === 'text');
  assert.equal(t.style.font, app.brand.heading);
});

test('smart tools: cut pauses, even voices, find the beat, cut to it, auto reframe', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia, trackClips } = await import('../js/model.js');
  const q = (s) => w.document.querySelector(`#inspector-body ${s}`);
  const talk = addMedia(app.project, { kind: 'video', name: 'talk.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const talk2 = addMedia(app.project, { kind: 'audio', name: 'note.m4a', duration: 5 });
  const song = addMedia(app.project, { kind: 'audio', name: 'song.mp3', duration: 30 });
  for (const m of [talk, talk2, song]) app.available.add(m.id);
  const rms = (secs, on, lvl) => { const n = secs * 100; const r = new Uint8Array(n); for (let i = 0; i < n; i++) r[i] = on.some(([a, b]) => i / 100 >= a && i / 100 < b) ? lvl + (i % 5) : 2; return { rate: 100, duration: secs, rms: r, peak: r }; };
  app.peaks.set(talk.id, rms(20, [[1, 4], [6, 9], [16, 19]], 120));
  app.peaks.set(talk2.id, rms(5, [[0.5, 4.5]], 30));
  const beat = new Uint8Array(3000).map((_, i) => ((i % 50) < 5 ? 220 : 40));
  app.peaks.set(song.id, { rate: 100, duration: 30, rms: beat, peak: beat });
  app.commit('Import');
  app.seek(0); app.addToTimeline(talk.id);
  const c = app.selectedClip();
  // cut pauses: the card says how many it found, the button cuts them
  assert.match(q('[data-card="smart"]').textContent, /pauses?,/);
  q('[data-smart="pauses"]').click();
  assert.ok(trackClips(app.project, c.trackId).length >= 3);
  assert.ok(app.duration() < 20 - 5);
  // even out voices
  app.seek(app.duration()); app.addToTimeline(talk2.id);
  q('[data-snd="voice"]').click();                             // a sound file starts as music: mark it as a voice
  q('[data-smart="even"]').click();
  const a = app.project.clips.find((x) => x.mediaId === talk.id); const b = app.project.clips.find((x) => x.mediaId === talk2.id);
  assert.ok(b.volume > a.volume, `${b.volume} > ${a.volume}`);
  // the beat of the music, then pictures cut to it
  const pics = [0, 1, 2].map((i) => addMedia(app.project, { kind: 'image', name: `p${i}`, width: 800, height: 600 }));
  const { addClip } = await import('../js/model.js');
  const V = app.project.tracks.find((t) => t.kind === 'video');
  pics.forEach((m, i) => addClip(app.project, { mediaId: m.id, trackId: V.id, start: 30 + i * 3, length: 3 }));
  app.seek(30); app.addToTimeline(song.id);
  const mus = app.selectedClip();
  q('[data-smart="beats"]').click();
  assert.ok(Math.abs(app.project.media[song.id].beats.bpm - 120) < 3);
  assert.ok(w.document.querySelector(`[data-clip="${mus.id}"] .beat-strip i`));
  q('[data-beatper]').value = '2';
  q('[data-smart="fitbeats"]').click();
  const timed = trackClips(app.project, V.id).filter((x) => x.mediaId && app.project.media[x.mediaId].kind === 'image');
  assert.ok(timed.every((x) => Math.abs((x.out - x.in) - 1) < 0.02), timed.map((x) => x.out - x.in).join(','));
  // auto reframe on an upright frame, with made-up frames where the action is on the right
  app.project.settings.width = 1080; app.project.settings.height = 1920;
  app.select([a.id]);
  const { autoReframe } = await import('../js/smartui.js');
  app.getFile = async () => new w.Blob(['x']);
  const fake = async (file, times) => times.map((t) => {
    const gw = 40; const gh = 10; const g = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 30; x < 38; x++) g[y * gw + x] = (x + y) % 2 ? 255 : 0;
    return { t, gray: g, w: gw, h: gh };
  });
  const n = await autoReframe(app, a, fake);
  assert.ok(n >= 1 && a.keys.x.every((k) => k[1] < 0), 'pans to the right side');
});

test('speed: preview quality, a file the browser cannot play gets a server copy, export goes to the server', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  // preview quality is remembered and changes the preview size
  const sel = $('#preview-size');
  assert.deepEqual([...sel.options].map((o) => o.value), ['full', 'good', 'fast']);
  sel.value = 'fast';
  sel.dispatchEvent(new w.Event('change'));
  assert.equal(app.player.maxPreviewWidth, 640);
  assert.equal(w.localStorage.getItem('rcut.preview'), 'fast');

  // a server is connected; this "HEVC" file fails to probe in the browser
  app.serverInfo = { render: true, open: true };
  const media = await import('../js/media.js');
  const calls = [];
  app.api = {
    hasMedia: async () => false,
    uploadMedia: async (f, prog) => { calls.push('upload'); prog(1); return { id: 'srv1', duration: 6, width: 3840, height: 2160 }; },
    startProxy: async (id) => { calls.push(`proxy ${id}`); return { status: 'queued', progress: 0 }; },
    proxyStatus: async () => ({ status: 'done', progress: 1, width: 1280, height: 720 }),
    downloadProxy: async () => new w.Blob(['copy'], { type: 'video/mp4' }),
  };
  app.pollMs = 1;
  app.probeCopy = async () => ({ kind: 'video', duration: 6, width: 1280, height: 720, hasAudio: true, poster: null });
  app.store.putCopy = async (id, b) => { (app.store.copies ||= new Map()).set(id, b); };
  app.store.copyUrl = async () => 'blob:copy';
  assert.ok(media.probe);
  app.probeFile = async () => { throw new Error("This browser can't play it"); };
  const file = new w.File(['not really hevc'], 'phone.mov', { type: 'video/quicktime' });
  const [id] = await app.importFiles([file]);
  const m = app.project.media[id];
  assert.ok(m.needsCopy, 'kept as a file that needs a copy');
  const btn = w.document.querySelector(`.bin-item[data-media="${id}"] [data-copy]`);
  assert.match(btn.textContent, /Make editing copy/);
  const { makeCopy } = await import('../js/copies.js');
  assert.equal(await makeCopy(app, id), true);
  assert.deepEqual(calls, ['upload', 'proxy srv1']);
  assert.equal(m.needsCopy, undefined);
  assert.equal(m.playable, false);
  assert.deepEqual([m.duration, m.width, m.copy.height, m.serverId], [6, 1280, 720, 'srv1']);
  assert.match(w.document.querySelector(`.bin-item[data-media="${id}"] .bin-copy`).textContent, /Light copy/);
  // on the timeline it plays from the copy, and the export can only go to the server
  app.addToTimeline(id);
  assert.equal(app.project.clips.length, 1);
  await app.openExport();
  const opts = Object.fromEntries([...$('#ex-engine').options].map((o) => [o.value, o.disabled]));
  assert.equal(opts.browser, true);
  assert.match($('#ex-note').textContent, /your server makes it/);
});

test('timeline reuses drawn waveforms until something changes', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia } = await import('../js/model.js');
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const s = addMedia(app.project, { kind: 'audio', name: 'song.mp3', duration: 10 });
  app.available.add(s.id);
  app.peaks.set(s.id, { rate: 100, duration: 10, peak: new Uint8Array(1000).fill(120), rms: new Uint8Array(1000).fill(50) });
  app.commit('Import');
  app.addToTimeline(s.id);
  const c = app.selectedClip();
  const first = w.document.querySelector(`[data-clip="${c.id}"] canvas.clip-wave`);
  app.timeline.render();
  assert.equal(w.document.querySelector(`[data-clip="${c.id}"] canvas.clip-wave`), first);
  c.volume = 0.5;
  app.timeline.render();
  assert.notEqual(w.document.querySelector(`[data-clip="${c.id}"] canvas.clip-wave`), first);
});

test('speed card: 2x, backwards, pitch, and a freeze frame', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia, clipLength } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'run.mp4', duration: 10, width: 1280, height: 720, hasAudio: true });
  app.available.add(v.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  const c = app.selectedClip();
  const q = (s) => w.document.querySelector(`#inspector-body ${s}`);
  q('[data-card="speed"] [data-speed="2"]').click();
  assert.equal(c.speed, 2);
  assert.equal(clipLength(c), 5);
  assert.ok(q('[data-card="speed"] [data-speed="2"]').classList.contains('on'));
  assert.match(w.document.querySelector(`[data-clip="${c.id}"] .clip-speed`).textContent, /^2×$/);
  const rev = q('[data-spact="reverse"]');
  rev.checked = true; rev.dispatchEvent(new w.Event('change'));
  assert.equal(c.reverse, true);
  assert.match(w.document.querySelector(`[data-clip="${c.id}"] .clip-speed`).textContent, /◀ 2×/);
  const pitch = q('[data-spact="pitch"]');
  pitch.checked = false; pitch.dispatchEvent(new w.Event('change'));
  assert.equal(c.keepPitch, false);
  q('[data-spact="reset"]').click();
  assert.equal(c.speed, undefined);
  assert.equal(c.reverse, undefined);

  // freeze frame at 3 s: the frame comes from the clip's video, goes in as a picture, and the rest moves along 2 s
  const { freezeFrame } = await import('../js/speedui.js');
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  w.HTMLCanvasElement.prototype.toBlob = (cb) => cb(new w.Blob(['png'], { type: 'image/png' }));
  app.probeFile = async () => ({ kind: 'image', width: 1280, height: 720, duration: 0 });
  app.seek(3);
  const fakeVideo = { videoWidth: 1280, videoHeight: 720, currentTime: 3, pause() {}, play() {} };
  app.player.els.set(c.id, { el: fakeVideo, mediaId: v.id, kind: 'video' });
  const still = await freezeFrame(app, c);
  assert.ok(still, 'made a still');
  assert.equal(app.project.media[still.mediaId].kind, 'image');
  assert.deepEqual([still.start, clipLength(still)], [3, 2]);
  const after = app.project.clips.find((x) => x.mediaId === v.id && x.id !== c.id);
  assert.deepEqual([after.start, after.in], [5, 3]);
});

test('crop, mask and blend cards change the clip and fold away', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'city.mp4', duration: 10, width: 1920, height: 1080 });
  app.available.add(v.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  const c = app.selectedClip();
  const q = (s) => w.document.querySelector(`#inspector-body ${s}`);
  // unused cards start folded; the fold button opens them and the choice is remembered
  assert.ok(q('[data-card="mask"]').classList.contains('folded'));
  q('[data-card="mask"] .fold').click();
  assert.ok(!q('[data-card="mask"]').classList.contains('folded'));
  assert.match(w.localStorage.getItem('rcut.folds'), /"mask":false/);
  // crop with a slider, then the black bars button
  const left = q('input[type=number][data-crop="l"]');
  left.value = '10'; left.dispatchEvent(new w.Event('input')); left.dispatchEvent(new w.Event('change'));
  assert.equal(c.crop.l, 0.1);
  q('[data-shact="crop-bars"]').click();
  assert.ok(c.crop.t > 0.1 && Math.abs(c.crop.t - c.crop.b) < 1e-9);
  q('[data-shact="crop-reset"]').click();
  assert.equal(c.crop, undefined);
  // an ellipse mask, made softer, then inverted
  q('[data-mask-shape="ellipse"]').click();
  assert.equal(c.mask.shape, 'ellipse');
  const soft = q('input[type=number][data-mask="feather"]');
  soft.value = '15'; soft.dispatchEvent(new w.Event('input')); soft.dispatchEvent(new w.Event('change'));
  assert.equal(c.mask.feather, 0.15);
  const inv = q('[data-shact="mask-invert"]');
  inv.checked = true; inv.dispatchEvent(new w.Event('change'));
  assert.equal(c.mask.invert, true);
  q('[data-mask-shape="none"]').click();
  assert.equal(c.mask, undefined);
  // a blend mode, with its hint
  const sel = q('select[data-blend]');
  sel.value = 'screen'; sel.dispatchEvent(new w.Event('change'));
  assert.equal(c.blend, 'screen');
  assert.match(q('[data-card="blend"] .card-hint').textContent, /Lightens/);
  sel.value = 'normal';
  q('select[data-blend]').value = 'normal'; q('select[data-blend]').dispatchEvent(new w.Event('change'));
  assert.equal(c.blend, undefined);
});

test('edit tools, markers and J/K/L', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia, addClip, clipEnd } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'a.mp4', duration: 30, width: 1280, height: 720 });
  app.available.add(v.id);
  const track = app.project.tracks.find((t) => t.kind === 'video' && t.name === 'Video 1');
  const a = addClip(app.project, { mediaId: v.id, trackId: track.id, start: 0, length: 5 });
  const b = addClip(app.project, { mediaId: v.id, trackId: track.id, start: 5, length: 5 });
  b.in = 10; b.out = 15;
  app.commit('Import');
  const key = (code, opts = {}) => w.dispatchEvent(new w.KeyboardEvent('keydown', { key: code.replace('Key', '').toLowerCase(), code, bubbles: true, ...opts }));
  // tool keys and buttons
  key('KeyB');
  assert.equal(app.state.tool, 'ripple');
  assert.ok(w.document.querySelector('#timeline').classList.contains('tool-ripple'));
  w.document.querySelector('[data-tool="slip"]').click();
  assert.equal(app.state.tool, 'slip');
  key('KeyV');
  // drags go through the timeline: ripple the first clip's right edge 2 s shorter
  const tl = app.timeline;
  app.state.pps = 60;
  tl.render();
  const pps = app.state.pps;
  const fakeEvt = (x, target, extra = {}) => ({ button: 0, clientX: x, clientY: 0, target, preventDefault() {}, stopPropagation() {}, pointerId: 1, ...extra });
  tl.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 2000, height: 200 });
  const edge = w.document.querySelector(`[data-clip="${a.id}"] [data-edge="out"]`);
  app.state.snap = false;
  tl._down(fakeEvt(5 * pps, edge, { altKey: true }));
  tl._move(fakeEvt(3 * pps, edge));
  tl._up();
  assert.equal(clipEnd(a), 3);
  assert.equal(b.start, 3);
  // slip the second clip: drag left 1 s shows later footage
  app._setTool('slip');
  const body = w.document.querySelector(`.tl-rows .clip[data-clip="${b.id}"]`);
  tl._down(fakeEvt(5 * pps, body));
  tl._move(fakeEvt(4 * pps, body));
  tl._up();
  assert.deepEqual([b.start, b.in, b.out], [3, 11, 16]);
  // markers: M adds one, it shows on the ruler and in the Project panel, Shift+M jumps to the next
  app._setTool('select');
  app.select([]);
  app.seek(1);
  key('KeyM');
  app.seek(4);
  key('KeyM');
  assert.equal(app.project.markers.length, 2);
  assert.equal(w.document.querySelectorAll('.tl-ruler .tl-marker').length, 2);
  assert.equal(w.document.querySelectorAll('#markers-list .mk-row').length, 2);
  const note = w.document.querySelector('#markers-list .mk-row .mk-note');
  note.value = 'Beat drop'; note.dispatchEvent(new w.Event('input')); note.dispatchEvent(new w.Event('change'));
  assert.equal(app.project.markers[0].note, 'Beat drop');
  app.seek(0);
  key('KeyM', { shiftKey: true });
  assert.equal(app.state.time, 1);
  // undo removes the note, the marker list follows
  app.undo();
  assert.equal(app.project.markers[0].note, '');
  // J/K/L: L plays, L again doubles, K stops; K held with L steps one frame
  w.requestAnimationFrame = () => 0;
  key('KeyL');
  assert.equal(app.player.playing, true);
  key('KeyL');
  assert.equal(app.player.rate, 2);
  key('KeyK');
  assert.equal(app.player.playing, false);
  const t0 = app.state.time;
  key('KeyL');
  assert.ok(Math.abs(app.state.time - (t0 + 1 / 30)) < 1e-6);
  w.dispatchEvent(new w.KeyboardEvent('keyup', { code: 'KeyK' }));
});

test('export dialog: presets with fit or fill, GIF, sound only and a still', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'trip.mp4', duration: 8, width: 1920, height: 1080, hasAudio: true });
  app.available.add(v.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  w.localStorage.removeItem('rcut.export');
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, val) => { t[k] = val; return true; } });
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await app.openExport();
  const kindBtn = (k) => $(`#ex-kind [data-kind="${k}"]`);
  assert.ok(kindBtn('video').classList.contains('on'));
  // a vertical preset on a wide project asks fit or fill
  const preset = $('#ex-preset');
  preset.value = 'vertical'; preset.dispatchEvent(new w.Event('change'));
  assert.equal($('#ex-shape').hidden, false);
  assert.equal($('#ex-size-wrap').hidden, true);
  $('#ex-fit [data-fit="fill"]').click();
  assert.ok($('#ex-fit [data-fit="fill"]').classList.contains('on'));
  preset.value = 'youtube'; preset.dispatchEvent(new w.Event('change'));
  assert.equal($('#ex-shape').hidden, true, 'same shape: nothing to choose');
  // GIF: its own fields, and a size estimate
  kindBtn('gif').click();
  assert.equal($('#ex-gif-width').closest('label').hidden, false);
  assert.equal($('#ex-preset').closest('label').hidden, true);
  assert.match($('#ex-note').textContent, /480×270/);
  assert.match($('#ex-start').textContent, /Make GIF/);
  // sound only: MP3 needs the server, which this test has none of
  kindBtn('audio').click();
  const mp3 = [...$('#ex-audio-format').options].find((o) => o.value === 'mp3');
  assert.equal(mp3.disabled, true);
  // still image: no engine choice; the choices are remembered for next time
  kindBtn('still').click();
  assert.equal($('#ex-engine').closest('label').hidden, true);
  assert.match($('#ex-note').textContent, /frame at/);
  assert.equal(JSON.parse(w.localStorage.getItem('rcut.export')).kind, 'still');
});

test('projects on the server: save, conflict, list, earlier saves, files come back', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  // a fake server that keeps projects in memory, like app/service.py
  const db = new Map(); const versions = new Map(); const files = new Map();
  const calls = [];
  app.api = {
    saveProject: async (p, { rev, force }) => {
      calls.push(['save', p.id, rev, force]);
      const cur = db.get(p.id);
      if (cur && !force && rev !== null && rev !== cur.rev) { const e = new Error('changed'); e.status = 409; throw e; }
      const next = { project: structuredClone(p), rev: (cur?.rev || 0) + 1, updated: Date.now() / 1000 };
      db.set(p.id, next);
      versions.set(p.id, [...(versions.get(p.id) || []), next]);
      return { id: p.id, rev: next.rev };
    },
    loadProject: async (id) => structuredClone(db.get(id)),
    listProjects: async () => [...db.entries()].map(([id, r]) => ({ id, name: r.project.name, rev: r.rev, updated: r.updated, info: { clips: r.project.clips.length, files: 1, on_server: 1, duration: 4 } })),
    projectVersions: async (id) => [...versions.get(id)].reverse().map((v) => ({ rev: v.rev, created: v.updated, info: { clips: v.project.clips.length } })),
    projectVersion: async (id, rev) => ({ project: structuredClone(versions.get(id).find((v) => v.rev === rev).project), rev }),
    deleteProject: async (id) => { db.delete(id); return { ok: true }; },
    hasMedia: async (id) => files.has(id),
    uploadMedia: async (file) => { const id = `srv_${files.size + 1}`; files.set(id, file); return { id }; },
    downloadMedia: async (id, name) => new w.File([files.get(id) || 'x'], name),
  };
  app.serverInfo = { open: true, render: true };
  app._renderAccount();
  assert.equal($('#btn-projects').hidden, false);
  const v = addMedia(app.project, { kind: 'video', name: 'beach.mp4', duration: 4, width: 1280, height: 720 });
  await app.store.put(v.id, new w.File(['beach'], 'beach.mp4'));
  app.available.add(v.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  await app.cloud.save();
  assert.equal(app.cloud.rev(), 1);
  assert.match($('#save-state').textContent, /server/);
  // someone saves from another tab: our next save is refused and we're asked which to keep
  const other = structuredClone(app.project); other.name = 'Edited elsewhere';
  await app.api.saveProject(other, { rev: 1 });
  app.project.name = 'Mine'; app.commit('Rename');
  await app.cloud.save();
  assert.ok($('#cloud-dialog').hasAttribute('open'));
  assert.equal(app.cloud.paused, true);
  $('#cloud-open').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(app.project.name, 'Edited elsewhere');
  assert.equal(app.cloud.rev(), 2);
  // upload the files, then the projects window lists the project with its earlier saves
  await openProjects();
  async function openProjects() { $('#btn-projects').click(); await new Promise((r) => setTimeout(r, 20)); }
  assert.match($('#projects-files').textContent, /0 of 1 file/);
  $('#projects-upload').click();
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(app.project.media[v.id].serverId);
  const card = $('#projects-list .pj-card');
  assert.ok(card.classList.contains('current'));
  card.querySelector('[data-pj="versions"]').click();
  await new Promise((r) => setTimeout(r, 20));
  const rows = card.querySelectorAll('.pj-ver');
  assert.ok(rows.length >= 3);
  rows[rows.length - 1].querySelector('button').click();     // back to the first save
  await new Promise((r) => setTimeout(r, 40));
  assert.notEqual(app.project.name, 'Edited elsewhere');
  // a file missing from this browser comes back from the server
  app.available.delete(v.id);
  await app.store.remove?.(v.id);
  const got = await app.cloud.fetchMissing();
  assert.equal(got, 1);
  assert.ok(app.available.has(v.id));
});

test('clean up: fix a voice in one click, pick an EQ, set the export loudness', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia } = await import('../js/model.js');
  const a = addMedia(app.project, { kind: 'audio', name: 'interview.wav', duration: 20 });
  app.available.add(a.id);
  app.commit('Import');
  app.addToTimeline(a.id);
  const c = app.selectedClip();
  const q = (s) => w.document.querySelector(`#inspector-body ${s}`);
  assert.ok(q('[data-card="clean"]').classList.contains('folded'), 'starts folded until used');
  q('[data-clact="fix"]').click();
  assert.deepEqual(c.clean, { denoise: 50, eq: 'voice' });
  assert.equal(c.soundType, 'voice');
  assert.ok(!q('[data-card="clean"]').classList.contains('folded'), 'opens once used');
  q('[data-eq="warm"]').click();
  assert.equal(c.clean.eq, 'warm');
  assert.match(q('[data-card="clean"] .card-hint').textContent, /Fuller/);
  const nr = q('input[type=number][data-clean="denoise"]');
  nr.value = '0'; nr.dispatchEvent(new w.Event('input')); nr.dispatchEvent(new w.Event('change'));
  assert.equal(c.clean.denoise, 0);
  q('[data-clact="reset"]').click();
  assert.equal(c.clean, undefined);
  // the project's loudness target
  app.select([]);
  const sel = $('#loudness');
  assert.equal(sel.value, 'off');
  sel.value = 'web'; sel.dispatchEvent(new w.Event('change'));
  assert.equal(app.project.settings.loudness, 'web');
  app.undo();
  assert.equal(app.project.settings.loudness, undefined);
});

test('ask bar: a typed request becomes a plan, apply is one undo, publish help copies', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia, projectDuration } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'vlog.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  app.available.add(v.id);
  app.commit('Import');
  app.addToTimeline(v.id);
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const submit = async (text) => { $('#ask-input').value = text; $('#ask-form').dispatchEvent(new w.Event('submit', { cancelable: true })); await tick(); };
  // no server, then a server without a key: a plain message, nothing changes
  await submit('cut the boring bits');
  assert.match($('#ask-panel').textContent, /needs your server/);
  app.serverInfo = { open: true, ai: false };
  await submit('cut the boring bits');
  assert.match($('#ask-panel').textContent, /DeepSeek key/);
  // with a key: the request and a summary go to the server, the plan comes back as steps
  const sent = [];
  app.api = { aiEdit: async (instruction, summary, history) => { sent.push({ instruction, summary, history: structuredClone(history) }); return {
    say: 'I’ll trim the slow start and the middle, and add a title.',
    ops: [{ op: 'remove_ranges', ranges: [[0, 3], [8, 10]] }, { op: 'add_title', text: 'Lahore food walk', at: 0, duration: 3, kind: 'title' }],
    publish: { titles: ['Lahore in one day'], description: 'A walk through the old city.', chapters: [{ t: 0, title: 'Start' }, { t: 65, title: 'Food street' }] },
  }; } };
  app.serverInfo = { open: true, ai: true };
  await submit('make it tighter and add a title');
  assert.equal(sent[0].instruction, 'make it tighter and add a title');
  assert.deepEqual(sent[0].history, [], 'the first request has nothing before it');
  assert.equal(sent[0].summary.clips[0].file, 'vlog.mp4');
  const steps = w.document.querySelectorAll('.ask-steps li');
  assert.equal(steps.length, 2);
  assert.match(steps[0].textContent, /Remove 2 parts \(5 s in all\)/);
  assert.match($('.pub-ch').textContent, /0:00 Start\n1:05 Food street/);
  assert.equal(projectDuration(app.project), 20, 'nothing changes before Apply');
  w.document.querySelector('[data-jump]').click();
  assert.ok(Math.abs(app.state.time - 0.01) < 0.05, 'the time on a step jumps there');
  // untick the title, apply the cut only
  const box = w.document.querySelectorAll('[data-step]')[1];
  box.checked = false; box.dispatchEvent(new w.Event('change'));
  assert.equal($('#ask-apply').textContent, 'Apply the step');
  const before = app.undoStack.length;
  $('#ask-apply').click();
  await tick();
  assert.equal(projectDuration(app.project), 15);
  assert.ok(!app.project.clips.some((c) => c.type === 'text'));
  assert.equal(app.undoStack.length, before + 1, 'one undo step');
  assert.match($('#ask-panel').textContent, /Done/);
  $('#ask-undo').click();
  assert.equal(projectDuration(app.project), 20);
  // a follow-up carries the earlier request, marked as applied
  await submit('now make it shorter');
  assert.equal(sent[1].history.length, 1);
  assert.equal(sent[1].history[0].ask, 'make it tighter and add a title');
  assert.equal(sent[1].history[0].applied, false, 'it was undone, so the AI knows it is not on the timeline');
  assert.deepEqual(sent[1].history[0].steps.length, 1, 'only the step that was applied');
  // a failed request shows the server's words
  app.api.aiEdit = async () => { throw new Error('DeepSeek says your account has no balance.'); };
  await submit('again');
  assert.match($('#ask-panel').textContent, /no balance/);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal($('#ask-panel').hidden, true);
});

test('captions panel: key words by hand; ask bar remembers recent requests', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addCaptionsClip } = await import('../js/model.js');
  const cap = addCaptionsClip(app.project, { cues: [{ start: 0, end: 3, text: 'We hit 10k subscribers today' }], style: {} });
  app.select([cap.id]);
  app.commit('Add captions');
  const kw = w.document.querySelector('#inspector-body [data-kw]');
  assert.ok(kw, 'key words box shows for captions');
  // translate: without a DeepSeek server it says so and changes nothing
  w.document.querySelector('#inspector-body [data-tr="second"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(app.project.clips.filter((c) => c.type === 'captions').length, 1);
  kw.value = '10k, subscribers'; kw.dispatchEvent(new w.Event('change'));
  assert.deepEqual(cap.cues[0].keys, [2, 3]);
  app.undo();
  assert.equal(app.project.clips.find((c) => c.id === cap.id).cues[0].keys, undefined, 'one undo puts it back');
  // recent requests
  app.serverInfo = { open: true, ai: true };
  app.api = { aiEdit: async () => ({ say: 'Nothing to change.', ops: [], publish: null }) };
  $('#ask-input').value = 'make the intro snappier';
  $('#ask-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  $('#ask-input').value = '';
  $('#ask-input').dispatchEvent(new w.Event('focus'));
  app.askBar.close(); app.askBar.showSuggestions();
  assert.match($('.ask-recent').textContent, /make the intro snappier/);
  $('#ask-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowUp' }));
  assert.equal($('#ask-input').value, 'make the intro snappier');
});

test('script tab: delete words to cut the video, find a word and cut every one, undo brings them back', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia, addClip, addCaptionsClip, projectDuration } = await import('../js/model.js');
  app.showTab('script');
  assert.match($('#script-body').textContent, /No words yet/);
  $('#script-body [data-script-go]').click();
  assert.equal(app.state.tab, 'captions', 'the empty state leads to making captions');
  const v = addMedia(app.project, { kind: 'video', name: 'talk.mp4', duration: 12, width: 1920, height: 1080, hasAudio: true });
  addClip(app.project, { mediaId: v.id });
  const W = (text, start, end) => ({ text, start, end });
  addCaptionsClip(app.project, { cues: [
    { start: 0.5, end: 3, text: 'So um today we', words: [W('So', 0.5, 0.8), W('um', 0.9, 1.3), W('today', 1.4, 1.8), W('we', 1.9, 2.1)] },
    { start: 5, end: 7, text: 'test it um now', words: [W('test', 5, 5.4), W('it', 5.5, 5.7), W('um', 5.8, 6.1), W('now', 6.2, 6.6)] },
  ], style: {} });
  app.commit('Add captions');
  app.showTab('script');
  const words = () => [...w.document.querySelectorAll('#script-body .tk.w')].map((x) => x.textContent).join(' ');
  assert.equal(words(), 'So um today we test it um now');
  assert.ok($('#script-body .tk.pause'), 'the long gap shows as a pause');
  const full = projectDuration(app.project);
  // click a word: it jumps there and selects it; the bar shows what goes
  const um = w.document.querySelector('#script-body .tk.w[data-i="1"]');
  um.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, button: 0 }));
  assert.ok(um.classList.contains('sel'));
  assert.equal($('#script-bar').hidden, false);
  assert.match($('#script-bar b').textContent, /1 word/);
  // Delete inside the script cuts the word, not the selected clip
  $('#script-body').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  assert.equal(words(), 'So today we test it um now');
  assert.ok(projectDuration(app.project) < full - 0.4);
  assert.equal(app.project.clips.filter((c) => c.type !== 'captions').length, 2, 'the video is split around the cut');
  // find and cut all
  const find = $('#script-find');
  find.value = 'um'; find.dispatchEvent(new w.Event('input'));
  assert.match($('#script-count').textContent, /1 word/);
  $('#script-cut-hits').click();
  assert.equal(words(), 'So today we test it now');
  app.undo(); app.undo();
  assert.equal(words(), 'So um today we test it um now');
  assert.ok(Math.abs(projectDuration(app.project) - full) < 1e-6);
});

test('smart tools: match one clip, or all clips, to another clip’s colour', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia, addClip } = await import('../js/model.js');
  const a = addMedia(app.project, { kind: 'video', name: 'camA.mp4', duration: 6, width: 1920, height: 1080 });
  const b = addMedia(app.project, { kind: 'video', name: 'camB.mp4', duration: 6, width: 1920, height: 1080 });
  const ca = addClip(app.project, { mediaId: a.id });
  const cb = addClip(app.project, { mediaId: b.id, start: 6 });
  app.commit('Add');
  app.getFile = async (id) => id;
  app.sampleColor = async (file, times) => times.map(() => {
    const d = new Uint8ClampedArray(300 * 4);
    for (let i = 0; i < d.length; i += 4) { const v = file === a.id ? 160 : 80; d[i] = v + (i % 31); d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255; }
    return { rgba: d };
  });
  app.select([cb.id]);
  const box = w.document.querySelector('#inspector-body');
  const sel = box.querySelector('[data-matchref]');
  assert.ok(sel, 'match colour row shows');
  assert.match(sel.textContent, /camA\.mp4 at 0:00/);
  box.querySelector('[data-smart="matchthis"]').click();
  for (let i = 0; i < 50 && !app.project.clips.find((x) => x.id === cb.id).fx; i++) await new Promise((r) => setTimeout(r, 5));
  const got = app.project.clips.find((x) => x.id === cb.id).fx;
  assert.ok(got?.brightness > 10, JSON.stringify(got));
  assert.equal(app.lastLabel, 'Match colour');
  app.undo();
  assert.equal(app.project.clips.find((x) => x.id === cb.id).fx, undefined);
  assert.equal(app.project.clips.find((x) => x.id === ca.id).fx, undefined);
});

test('stock videos window: explains when the server has no key, searches and adds one to the library', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  $('#btn-stock').click();
  assert.ok($('#stock-dialog').hasAttribute('open'));
  assert.match($('#stock-note').textContent, /isn’t connected|Pexels key/);
  app.serverInfo = { stock: true };
  const fetched = [];
  app.api = {
    stockSearch: async (q, o) => ({ videos: [{ id: 5, duration: 14, by: 'Sana <b>K</b>', thumb: 'https://images.pexels.com/5.jpg', page: 'https://www.pexels.com/video/5/' }] }),
    stockFile: async (id, name) => { fetched.push([id, name]); return new w.File(['x'], name, { type: 'video/mp4' }); },
    stockThumbUrl: (u) => `/api/stock/thumb?u=${encodeURIComponent(u)}`,
  };
  app.probeFile = async () => ({ kind: 'video', duration: 14, width: 1920, height: 1080, hasAudio: false });
  $('#stock-q').value = 'coffee pour';
  $('#stock-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  for (let i = 0; i < 40 && !$('#stock-grid .stock-item'); i++) await new Promise((r) => setTimeout(r, 5));
  const item = $('#stock-grid .stock-item');
  assert.ok(item, 'a result shows');
  assert.equal($('#stock-grid .stock-by').textContent, 'Sana <b>K</b>', 'names are shown as text');
  assert.equal($('#stock-grid b'), null);
  assert.match($('#stock-grid img').getAttribute('src'), /^\/api\/stock\/thumb\?u=https/, 'pictures come through your server');
  item.click();
  for (let i = 0; i < 60 && !item.classList.contains('added'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(item.classList.contains('added'));
  assert.deepEqual(fetched, [[5, 'coffee pour Pexels 5.mp4']]);
  const m = Object.values(app.project.media).find((x) => x.credit);
  assert.equal(m.credit.by, 'Sana <b>K</b>');
  assert.equal(app.lastLabel, 'Add stock video');
  $('#stock-close').click();
  assert.equal($('#stock-dialog').hasAttribute('open'), false);
});

test('smart tools: a two-camera podcast cuts to whoever is talking, and undo puts it back', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app } = await boot();
  const { addMedia, addClip } = await import('../js/model.js');
  const A = addMedia(app.project, { kind: 'video', name: 'host.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const B = addMedia(app.project, { kind: 'video', name: 'guest.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const [top, low] = app.project.tracks.filter((t) => t.kind === 'video');
  const ca = addClip(app.project, { mediaId: A.id, trackId: low.id });
  addClip(app.project, { mediaId: B.id, trackId: top.id });
  const mic = (talk) => { const rms = new Uint8Array(2000); for (let i = 0; i < 2000; i++) rms[i] = talk.some(([a, b]) => i / 100 >= a && i / 100 < b) ? 140 : 20; return { rate: 100, duration: 20, rms, peak: rms }; };
  const pk = { [A.id]: mic([[0, 9]]), [B.id]: mic([[9, 20]]) };
  app.peaksOf = (id) => pk[id] || null;
  app.commit('Add');
  app.select([ca.id]);
  const btn = w.document.querySelector('#inspector-body [data-smart="multicam"]');
  assert.ok(btn, 'the switch cameras row shows');
  btn.click();
  assert.equal(app.lastLabel, 'Switch to the speaker');
  assert.equal(app.project.clips.filter((c) => c.opacity === 0).length, 2);
  app.undo();
  assert.equal(app.project.clips.length, 2);
});

test('command palette: Ctrl+K opens it, typing filters, Enter runs, and words go to the AI', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  assert.ok($('#palette').hasAttribute('open'));
  const q = $('#palette-q');
  q.value = 'script'; q.dispatchEvent(new w.Event('input'));
  assert.match($('#palette-list .pal-item.on').textContent, /Script/);
  q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.equal($('#palette').hasAttribute('open'), false);
  assert.equal(app.state.tab, 'script');
  // free words: the last row asks the AI
  const asked = [];
  app.askBar.ask = (t) => { asked.push(t); };
  $('#btn-palette').click();
  q.value = 'make the intro faster'; q.dispatchEvent(new w.Event('input'));
  const items = [...w.document.querySelectorAll('#palette-list .pal-item')];
  assert.match(items.at(-1).textContent, /Ask the AI: “make the intro faster”/);
  q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowUp' }));
  for (let i = 0; i < items.length; i++) q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown' }));
  q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.deepEqual(asked, ['make the intro faster']);
  assert.equal($('#ask-input').value, 'make the intro faster');
});

test('edit history lists changes by name and jumps back and forward several at once', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia, addClip } = await import('../js/model.js');
  const v = addMedia(app.project, { kind: 'video', name: 'a.mp4', duration: 10, width: 1920, height: 1080 });
  addClip(app.project, { mediaId: v.id }); app.commit('Add a.mp4');
  app.project.name = 'One'; app.commit('Rename');
  app.project.settings.fps = 25; app.commit('Frame rate');
  $('#btn-history').click();
  assert.ok($('#history-dialog').hasAttribute('open'));
  const rows = () => [...w.document.querySelectorAll('#history-list .hist-row')].map((b) => `${b.dataset.kind}:${b.querySelector('span').textContent}`);
  assert.deepEqual(rows(), ['done:Frame rate', 'done:Rename', 'done:Add a.mp4']);
  w.document.querySelector('.hist-row[data-steps="2"]').click();          // back to before "Rename"
  assert.equal(app.project.name !== 'One', true);
  assert.equal(app.project.clips.length, 1);
  assert.deepEqual(rows(), ['undone:Frame rate', 'undone:Rename', 'done:Add a.mp4']);
  w.document.querySelector('.hist-row.undone[data-steps="2"]').click();   // bring both back
  assert.equal(app.project.settings.fps, 25);
  assert.deepEqual(rows(), ['done:Frame rate', 'done:Rename', 'done:Add a.mp4']);
  app.undo(); app.project.name = 'Two'; app.commit('Rename again');
  assert.deepEqual(rows().length, 3);
  app.openHistory();
  assert.deepEqual(rows(), ['done:Rename again', 'done:Rename', 'done:Add a.mp4'], 'a new change drops what was undone');
});

test('export: "Also make" offers the other shapes, not the one being exported', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, val) => { t[k] = val; return true; } });
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const { addMedia, addClip } = await import('../js/model.js');
  const am = addMedia(app.project, { kind: 'video', name: 'a.mp4', duration: 5, width: 1920, height: 1080 });
  addClip(app.project, { mediaId: am.id });
  app.available.add(am.id);
  app.commit('Add');
  await app.openExport();
  const pre = $('#ex-preset');
  pre.value = 'vertical'; pre.dispatchEvent(new w.Event('change'));
  const shown = () => [...w.document.querySelectorAll('#ex-also label')].filter((l) => !l.classList.contains('same')).map((l) => l.querySelector('input').value);
  assert.deepEqual(shown(), ['square', 'portrait', 'youtube']);
  assert.equal($('#ex-also').hidden, false);
  w.document.querySelector('#ex-kind [data-kind="gif"]').click();
  assert.equal($('#ex-also').hidden, true, 'only for videos');
});

test('Ask bar: "For this video" suggestions appear and a press asks the AI', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  const { addMedia, addClip } = await import('../js/model.js');
  addClip(app.project, { mediaId: addMedia(app.project, { kind: 'video', name: 'screen.mp4', duration: 40, width: 1920, height: 1080, hasAudio: false }).id });
  app.commit('Add');
  const asked = [];
  app.askBar.ask = (t) => asked.push(t);
  app.askBar.showSuggestions();
  const fit = w.document.querySelector('#ask-panel .chip.fit');
  assert.ok(fit, 'a fitting suggestion shows');
  assert.match(fit.textContent, /screen recording/);
  fit.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
  assert.deepEqual(asked, ['Zoom in where things happen on my screen recording']);
});

test('a sample project can be made in the browser and edited by text', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const { w, app, $ } = await boot();
  app.probeFile = async (f) => (f.type.startsWith('image/') ? { kind: 'image', width: 1280, height: 720 } : { kind: 'audio', duration: 18, hasAudio: true });
  $('#pe-sample').click();
  for (let i = 0; i < 100 && app.project.name !== 'Sample project'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(app.project.name, 'Sample project');
  assert.equal($('#project-name').value, 'Sample project');
  const kinds = app.project.clips.map((c) => c.type || app.project.media[c.mediaId].kind).sort();
  assert.deepEqual(kinds, ['audio', 'captions', 'image', 'image', 'image', 'text']);
  app.showTab('script');
  assert.match($('#script-body').textContent, /Welcome to Radixyn Cut/);
  // deleting the "Um," cuts it from the sample
  const um = [...w.document.querySelectorAll('#script-body .tk.w')].find((x) => x.textContent === 'Um,');
  um.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, button: 0 }));
  $('#script-body').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  assert.ok(![...w.document.querySelectorAll('#script-body .tk.w')].some((x) => x.textContent === 'Um,'));
  // not offered over an existing project
  const { makeSample } = await import('../js/sample.js');
  assert.equal(await makeSample(app), false);
});
