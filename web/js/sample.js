// A sample project made right here in the browser (pictures, a music bed and captions with word times), so the
// editor, the Script tab, captions looks and the AI can be tried without any footage of your own.
import { addCaptionsClip, addClip, addTextClip, projectDuration } from './model.js';
import { wavBytes } from './sfx.js';
import { CAPTION_PRESETS, TITLE_PRESETS } from './text.js';

const SR = 22050;
export const SAMPLE_LINES = [
  'Welcome to Radixyn Cut.',
  'This is a sample project, so you can try everything without footage of your own.',
  'Um, open the Script tab and delete a word to cut it.',
  'Press Control K to find any command.',
  'Or ask the AI to make it a vertical short.',
];
const SLIDES = [['#ff8a3d', '#5b2a86'], ['#1f9e89', '#16324f'], ['#e5609c', '#2b2d6e']];

/** Caption cues with word times for the narration, one line after another (about 0.3 s a word). */
export function sampleCues() {
  let at = 0.4;
  return SAMPLE_LINES.map((text, i) => {
    const start = at; const words = [];
    for (const w of text.split(' ')) { const len = 0.12 + w.length * 0.025; words.push({ text: w, start: +at.toFixed(2), end: +(at + len).toFixed(2) }); at += len + 0.05; }
    const end = +(at + 0.15).toFixed(2);
    at = end + 0.45;
    return { id: `q${i + 1}`, start: +start.toFixed(2), end, text, words };
  });
}

/** A calm chord pad with a soft beat, as mono samples. */
export function sampleMusic(seconds = 18) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const chords = [[220, 277.18, 329.63], [196, 246.94, 293.66], [174.61, 220, 261.63], [196, 246.94, 329.63]];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const ch = chords[Math.floor(t / 2.25) % chords.length];
    let v = 0;
    for (const f of ch) v += Math.sin(2 * Math.PI * f * t) * 0.08 + Math.sin(2 * Math.PI * f * 2 * t) * 0.02;
    const beat = t % 0.5;
    v += Math.sin(2 * Math.PI * 55 * beat) * Math.exp(-beat * 18) * 0.35;
    const fade = Math.min(1, t / 1.5, (seconds - t) / 2);
    out[i] = v * Math.max(0, fade);
  }
  return out;
}

async function slide(doc, [a, b], i, W, H) {
  const cv = doc.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const g = ctx.createLinearGradient?.(0, 0, W, H);
  if (g) { g.addColorStop(0, a); g.addColorStop(1, b); ctx.fillStyle = g; } else ctx.fillStyle = a;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.18; ctx.fillStyle = '#ffffff';
  for (let k = 0; k < 6; k++) { ctx.beginPath?.(); ctx.arc?.(W * ((k * 37 + i * 13) % 100) / 100, H * ((k * 61 + i * 29) % 100) / 100, H * (0.05 + (k % 3) * 0.06), 0, Math.PI * 2); ctx.fill?.(); }
  ctx.globalAlpha = 1;
  const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
  return new File([blob], `Sample picture ${i + 1}.png`, { type: 'image/png' });
}

/** Fill an empty project with the sample. Returns false if the project isn't empty. */
export async function makeSample(app, doc = document) {
  const p = app.project;
  if (p.clips.length) return false;
  const { width: W, height: H } = p.settings;
  const pics = [];
  for (const [i, c] of SLIDES.entries()) pics.push(await slide(doc, c, i, Math.min(W, 1280), Math.round(Math.min(W, 1280) * H / W)));
  const music = new File([wavBytes(sampleMusic())], 'Sample music.wav', { type: 'audio/wav' });
  const ids = await app.importFiles([...pics, music], { commit: false, busyText: 'Making the sample project…' });
  if (ids.length < 4) return false;
  const main = p.tracks.filter((t) => t.kind === 'video').at(-1);
  ids.slice(0, 3).forEach((id, i) => addClip(p, { mediaId: id, trackId: main.id, start: i * 6, length: 6 }));
  const mus = addClip(p, { mediaId: ids[3], start: 0, length: 18 });
  if (mus) mus.volume = 0.6;
  const t = TITLE_PRESETS.title || Object.values(TITLE_PRESETS)[0];
  addTextClip(p, { text: 'Radixyn Cut', style: t.style, start: 0, length: 2.4, x: 0, y: -Math.round(H * 0.18), animIn: 'pop', animOut: 'fade' });
  addCaptionsClip(p, { cues: sampleCues(), style: CAPTION_PRESETS.punch.style, wordHighlight: true });
  p.name = 'Sample project';
  app.commit('Sample project');
  app._fillSettings?.();
  return projectDuration(p) > 0;
}
