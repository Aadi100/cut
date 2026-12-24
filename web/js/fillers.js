// Filler words ("um", "uh", "you know", and Urdu ones like "matlab") cut by their word times in the captions,
// with no AI needed. The captions lose the words too.
import { clipEnd } from './model.js';
import { removeRanges } from './ranges.js';

export const FILLERS = ['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'hmm', 'mm', 'you know', 'i mean',
  'matlab', 'yaani', 'یعنی', 'مطلب', 'اوں', 'ہمم'];
const PAD = 0.03;
const bare = (w) => String(w).toLowerCase().normalize('NFKC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** Timeline ranges of filler words found in captions that have word times. */
export function fillerRanges(p, list = FILLERS) {
  const phrases = list.map((x) => x.split(/\s+/).map(bare).filter(Boolean)).filter((x) => x.length);
  const out = [];
  for (const c of p.clips.filter((x) => x.type === 'captions' && !x.translationOf)) {
    for (const q of c.cues || []) {
      const ws = (q.words || []).filter((w) => Number.isFinite(w.start));
      for (let i = 0; i < ws.length; i++) {
        for (const ph of phrases) {
          if (i + ph.length > ws.length || !ph.every((x, j) => bare(ws[i + j].text) === x)) continue;
          const a = c.start + (ws[i].start - c.in) - PAD;
          const last = ws[i + ph.length - 1];
          const end = Number.isFinite(last.end) ? last.end : (ws[i + ph.length]?.start ?? q.end);
          const b = c.start + (end - c.in) + PAD;
          if (b > a && a >= c.start - 0.05 && b <= clipEnd(c) + 0.05) out.push([Math.max(0, a), b, ph.length]);
          break;
        }
      }
    }
  }
  return out;
}

/** Cut the filler words everywhere and take them out of the caption lines. Returns { count, seconds }. */
export function cutFillers(p, list = FILLERS) {
  const found = fillerRanges(p, list);
  if (!found.length) return { count: 0, seconds: 0 };
  const sets = new Set(list.map((x) => x.split(/\s+/).map(bare).join(' ')));
  // tidy the captions first (their word times are still the original ones)
  for (const c of p.clips.filter((x) => x.type === 'captions' && !x.translationOf)) {
    for (const q of c.cues || []) {
      if (!q.words?.length) continue;
      const keep = [];
      for (let i = 0; i < q.words.length; i++) {
        const two = i + 1 < q.words.length ? `${bare(q.words[i].text)} ${bare(q.words[i + 1].text)}` : '';
        if (two && sets.has(two)) { i += 1; continue; }
        if (sets.has(bare(q.words[i].text))) continue;
        keep.push(q.words[i]);
      }
      if (keep.length !== q.words.length) {
        q.words = keep;
        q.text = keep.map((w) => w.text).join(' ').replace(/^[,\s]+/, '');
        delete q.keys;
      }
    }
    c.cues = c.cues.filter((q) => String(q.text).trim());
  }
  const seconds = removeRanges(p, found.map(([a, b]) => [a, b]));
  return { count: found.length, seconds };
}
