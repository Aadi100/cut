import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denoise, loudness, limit, normalizeLoudness, EQ_PRESETS, eqNodes } from '../js/clean.js';
import { levelMix } from '../js/export.js';
import { sampleProject } from '../js/cleanui.js';
import { createProject, addMedia, addClip } from '../js/model.js';

const fs = 48000;
let seed = 3;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
const rms = (a, s, e) => { let x = 0; for (let i = s; i < e; i++) x += a[i] * a[i]; return Math.sqrt(x / (e - s)); };
const db = (x) => 20 * Math.log10(x);

test('noise removal turns hiss down and keeps the tone', () => {
  const n = fs * 4; const noisy = new Float32Array(n);
  for (let i = 0; i < n; i++) noisy[i] = ((i / fs) % 2 < 1 ? 0.3 * Math.sin((2 * Math.PI * 440 * i) / fs) : 0) + 0.02 * rnd();
  const [out] = denoise([noisy], fs, 70);
  assert.ok(db(rms(out, fs * 1.2, fs * 1.8) / rms(noisy, fs * 1.2, fs * 1.8)) < -8);
  assert.ok(Math.abs(db(rms(out, fs * 0.2, fs * 0.8) / rms(noisy, fs * 0.2, fs * 0.8))) < 0.5);
  assert.equal(denoise([noisy], fs, 0)[0], noisy, 'strength 0 changes nothing');
});

test('loudness reads a full-scale 1 kHz tone at -3 LUFS, as EBU R128 specifies', () => {
  const s = new Float32Array(fs * 3);
  for (let i = 0; i < s.length; i++) s[i] = Math.sin((2 * Math.PI * 1000 * i) / fs);
  assert.ok(Math.abs(loudness([s], fs) + 3.01) < 0.05);
  assert.equal(loudness([new Float32Array(fs)], fs), -Infinity);
});

test('the limiter keeps every sample under the ceiling', () => {
  const s = new Float32Array(fs);
  for (let i = 0; i < fs; i++) s[i] = (i > 20000 && i < 20100 ? 1.8 : 0.2) * Math.sin(i / 7);
  const [o] = limit([s], fs, -1);
  const peak = o.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  assert.ok(peak <= 10 ** (-1 / 20) + 1e-6);
  assert.ok(Math.abs(o[5000] - s[5000]) < 1e-3, 'quiet parts untouched');
});

test('normalising reaches the target and levelMix reports what it did', () => {
  const s = new Float32Array(fs * 3);
  for (let i = 0; i < s.length; i++) s[i] = 0.05 * Math.sin((2 * Math.PI * 1000 * i) / fs);
  const r = normalizeLoudness([s, s], fs, -14);
  assert.ok(Math.abs(loudness(r.channels, fs) + 14) < 0.2);
  const buf = { numberOfChannels: 2, sampleRate: fs, data: [s.slice(), s.slice()], getChannelData(i) { return this.data[i]; } };
  levelMix(buf, 'podcast');
  assert.equal(buf.loudness.target, -16);
  assert.ok(Math.abs(loudness(buf.data, fs) + 16) < 0.2);
  assert.equal(levelMix(buf, 'off').loudness.target, -16, 'off leaves it alone');
});

test('EQ presets build a chain of filters with Web Audio Q units', () => {
  const made = [];
  const node = () => { const n = { frequency: {}, Q: {}, gain: {}, connect(o) { this.to = o; return o; } }; made.push(n); return n; };
  const chain = eqNodes({ createBiquadFilter: node }, 'voice');
  assert.equal(made.length, EQ_PRESETS.voice.steps.length);
  assert.equal(chain.first, made[0]);
  assert.equal(made[0].type, 'highpass');
  assert.ok(Math.abs(made[0].Q.value - 20 * Math.log10(0.707)) < 1e-9);
  assert.equal(made[2].gain.value, 3);
  assert.equal(eqNodes({ createBiquadFilter: node }, 'none'), null);
});

test('the listening sample is the playhead moment of this clip only, with or without the clean-up', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'audio', name: 'talk.wav', duration: 60 });
  const c = addClip(p, { mediaId: v.id, start: 10, length: 30 });
  c.clean = { denoise: 40, eq: 'voice' }; c.duck = { on: true }; c.audioFadeIn = 2;
  p.settings.loudness = 'web';
  const s = sampleProject(p, c, 15, true);
  assert.equal(s.clips.length, 1);
  assert.deepEqual([s.clips[0].start, s.clips[0].in, s.clips[0].out], [0, 5, 13]);
  assert.equal(s.clips[0].clean.eq, 'voice');
  assert.equal(s.clips[0].duck, undefined);
  assert.equal(s.settings.loudness, 'off');
  assert.equal(sampleProject(p, c, 15, false).clips[0].clean, undefined);
});
