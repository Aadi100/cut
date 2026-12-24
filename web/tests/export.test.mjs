import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickEngine, outputSize, scaledProject, encodeWav, wasmArgs, exportServer, videoBitrate, Cancelled } from '../js/export.js';
import { createProject, addMedia, addClip } from '../js/model.js';

test('engine choice: browser first, server for heavy jobs, wasm last', () => {
  const all = { webcodecs: true, server: true, wasm: true };
  assert.equal(pickEngine(all), 'browser');
  assert.equal(pickEngine(all, 'auto', { duration: 3600 }), 'server');
  assert.equal(pickEngine(all, 'auto', { height: 2160 }), 'server');
  assert.equal(pickEngine({ webcodecs: true, server: false, wasm: true }, 'auto', { duration: 3600 }), 'browser');
  assert.equal(pickEngine({ webcodecs: false, server: false, wasm: true }), 'wasm');
  assert.equal(pickEngine(all, 'wasm'), 'wasm');
  assert.throws(() => pickEngine({ webcodecs: false, server: false, wasm: false }));
  assert.throws(() => pickEngine({ webcodecs: false, server: true, wasm: true }, 'browser'), /not available/);
});

test('output size keeps shape with even numbers; positions scale with it', () => {
  assert.deepEqual(outputSize({ width: 1920, height: 1080 }, 720), { width: 1280, height: 720 });
  assert.deepEqual(outputSize({ width: 1080, height: 1920 }, 1080), { width: 608, height: 1080 });
  const p = createProject();
  const m = addMedia(p, { kind: 'image', width: 10, height: 10 });
  const c = addClip(p, { mediaId: m.id });
  c.x = 100; c.y = 40;
  const s = scaledProject(p, 960, 540);
  assert.equal(s.clips[0].x, 50);
  assert.equal(s.clips[0].y, 20);
  assert.equal(p.clips[0].x, 100);    // original untouched
  assert.equal(scaledProject(p, 1920, 1080), p);
});

test('bitrate grows with size, frame rate and quality', () => {
  assert.ok(videoBitrate(1920, 1080, 30, 'max') > videoBitrate(1920, 1080, 30, 'standard'));
  assert.equal(videoBitrate(1920, 1080, 30, 'high'), Math.round(1920 * 1080 * 30 * 0.12));
});

test('WAV writer produces a valid 16-bit stereo header and samples', () => {
  const wav = encodeWav([new Float32Array([0, 1, -1]), new Float32Array([0.5, 0, 0])], 48000);
  const v = new DataView(wav.buffer);
  const tag = (o) => String.fromCharCode(...wav.slice(o, o + 4));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(wav.length, 44 + 3 * 2 * 2);
  assert.equal(v.getInt16(44 + 2, true), Math.floor(0.5 * 0x7fff));
  assert.equal(v.getInt16(44 + 4, true), 0x7fff);
  assert.equal(v.getInt16(44 + 8, true), -0x8000);
});

test('ffmpeg.wasm arguments (stubbed: nothing runs)', () => {
  const a = wasmArgs({ fps: 30, quality: 'max', hasAudio: true, duration: 12.3456 });
  assert.deepEqual(a.slice(0, 6), ['-framerate', '30', '-i', 'f%06d.jpg', '-i', 'mix.wav']);
  assert.ok(a.includes('libx264') && a.includes('aac') && a.includes('18'));
  assert.equal(a.at(-1), 'out.mp4');
  assert.ok(!wasmArgs({ fps: 25, hasAudio: false, duration: 1 }).includes('mix.wav'));
});

function project() {
  const p = createProject();
  const m1 = addMedia(p, { kind: 'video', name: 'a.mp4', duration: 4, width: 640, height: 360 });
  const m2 = addMedia(p, { kind: 'audio', name: 'b.mp3', duration: 4 });
  addClip(p, { mediaId: m1.id });
  addClip(p, { mediaId: m2.id });
  addClip(p, { mediaId: m1.id, start: 4 });
  return { p, m1, m2 };
}

function fakeApi(log, statuses = ['queued', 'running', 'done']) {
  let i = 0;
  return {
    hasMedia: async (id) => { log.push(['has', id]); return id === 'known'; },
    uploadMedia: async (file, prog) => { log.push(['upload', file.name]); prog(1); return { id: `srv_${file.name}` }; },
    startRender: async (project, map, opts) => { log.push(['start', map, opts]); return { id: 'r1' }; },
    renderStatus: async () => ({ status: statuses[Math.min(i++, statuses.length - 1)], progress: 0.5 }),
    cancelRender: async () => { log.push(['cancel']); },
    downloadRender: async () => 'BLOB',
  };
}

test('server export uploads each used file once, reuses known uploads, renders, downloads', async () => {
  const { p, m1, m2 } = project();
  m2.serverId = 'known';
  const log = [];
  const files = { [m1.id]: { name: 'a.mp4' }, [m2.id]: { name: 'b.mp3' } };
  const stages = [];
  const out = await exportServer(p, async (id) => files[id], fakeApi(log, ['running', 'done']),
    { quality: 'high', maxHeight: 720, onProgress: (s) => stages.push(s.stage) });
  assert.equal(out, 'BLOB');
  assert.equal(log.filter((l) => l[0] === 'upload').length, 1);
  const start = log.find((l) => l[0] === 'start');
  assert.deepEqual(start[1], { [m1.id]: 'srv_a.mp4', [m2.id]: 'known' });
  assert.deepEqual(start[2], { quality: 'high', max_height: 720 });
  assert.equal(m1.serverId, 'srv_a.mp4');
  assert.ok(stages.includes('Downloading'));
});

test('server export reports server errors and honours cancel', async () => {
  const { p, m1, m2 } = project();
  const files = { [m1.id]: { name: 'a.mp4' }, [m2.id]: { name: 'b.mp3' } };
  const bad = fakeApi([], ['running', 'error']);
  bad.renderStatus = async () => ({ status: 'error', message: 'ffmpeg failed: boom' });
  await assert.rejects(exportServer(p, async (id) => files[id], bad, {}), /boom/);
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(exportServer(p, async (id) => files[id], fakeApi([]), { signal: ctl.signal }), Cancelled);
});

test('server export refuses when a file is missing', async () => {
  const { p } = project();
  await assert.rejects(exportServer(p, async () => null, fakeApi([]), {}), /missing/);
});
