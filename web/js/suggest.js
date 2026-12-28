// "For this video": a few AI requests that fit what is on the timeline right now, shown at the top of the Ask
// bar's suggestions. Each comes with the short reason it was picked. Nothing here calls the AI.
import { clipEnd, isGenerated, projectDuration } from './model.js';
import { audible, soundType } from './audio.js';
import { findPauses } from './smart.js';
import { fillerRanges } from './fillers.js';
import { largestCameraGroup } from './multicam.js';

/** Up to `max` suggestions: [{ ask, why }], most useful first. */
export function suggestFor(p, { peaksOf = () => null, info = null, max = 4 } = {}) {
  const out = [];
  const add = (ask, why) => { if (!out.some((x) => x.ask === ask)) out.push({ ask, why }); };
  const dur = projectDuration(p);
  if (!p.clips.length || dur < 1) return out;
  const pics = p.clips.filter((c) => !isGenerated(c) && ['video', 'image'].includes(p.media[c.mediaId]?.kind));
  const voices = p.clips.filter((c) => audible(p, c) && soundType(p, c) === 'voice');
  const caps = p.clips.filter((c) => c.type === 'captions' && !c.translationOf);
  const music = p.clips.some((c) => audible(p, c) && soundType(p, c) === 'music');
  const { width: W, height: H } = p.settings;

  if (largestCameraGroup(p).length >= 2) add('Switch the cameras to whoever is talking', 'Two or more cameras with their own sound');
  if (voices.length) {
    let pauses = 0;
    for (const c of voices) { const pk = peaksOf(c.mediaId); if (pk) pauses += findPauses(pk, c.in, c.out).length; }
    const fillers = caps.length ? fillerRanges(p).length : 0;
    if (pauses + fillers >= 3) add('Cut the pauses and the filler words', `${pauses ? `${pauses} pause${pauses === 1 ? '' : 's'}` : ''}${pauses && fillers ? ' and ' : ''}${fillers ? `${fillers} um${fillers === 1 ? '' : 's'}` : ''} found`);
    if (!caps.length && info?.captions) add('Add captions', 'Someone talks, and there are no captions yet');
    else if (caps.length && !caps.some((c) => c.cues?.some((q) => q.keys?.length))) add('Colour the key words in the captions', 'Captions are plain so far');
    if (!music && dur > 20) {
      const song = Object.values(p.media).some((m) => m.kind === 'audio' && !/^SFX /.test(m.name));
      if (song) add('Put music under everything and lower it when I speak', 'Music is in the library but not on the timeline');
    }
    if (W > H && dur >= 60) add('Make 3 vertical shorts from the best moments', `A ${Math.round(dur / 60)} minute wide video`);
  }
  const silentVideo = pics.some((c) => p.media[c.mediaId]?.kind === 'video' && !p.media[c.mediaId]?.hasAudio && clipEnd(c) - c.start >= 10);
  if (silentVideo) add('Zoom in where things happen on my screen recording', 'A long video with no sound, like a screen recording');
  const cams = new Set(pics.filter((c) => p.media[c.mediaId]?.kind === 'video').map((c) => c.mediaId));
  if (cams.size >= 2 && !pics.some((c) => c.fx && (c.fx.brightness || c.fx.temperature || c.fx.saturation || c.fx.contrast))) add('Match the colour of every clip to the first shot', `${cams.size} different video files`);
  if ((p.settings.loudness || 'off') === 'off' && voices.length) add('Make the loudness right for YouTube', 'Loudness isn’t set for export');
  if (pics.length >= 3 && !p.clips.some((c) => c.transition)) add('Add smooth transitions on every cut', `${pics.length} clips with plain cuts`);
  return out.slice(0, max);
}
