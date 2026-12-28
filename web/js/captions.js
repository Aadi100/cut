// Automatic captions: send each sound file used on the timeline to the server once, get the words back with
// their timings, and turn them into a captions clip that follows the timeline's cuts.

import { addCaptionsClip, findTrack, isGenerated } from './model.js';
import { makeCues, segmentsForClip, CAPTION_PRESETS, CAPTION_ALIASES } from './text.js';

/** Clips whose sound should be captioned: audio clips and videos with sound, on unmuted tracks. */
export function speechClips(p) {
  return p.clips.filter((c) => {
    if (isGenerated(c)) return false;
    const m = p.media[c.mediaId];
    const tr = findTrack(p, c.trackId);
    return m && tr && !tr.muted && c.volume > 0 && (m.kind === 'audio' || (m.kind === 'video' && m.hasAudio));
  });
}

/** Build cues from per-file transcripts for every clip (pure; tested). transcripts: mediaId -> segments. */
export function cuesFromTranscripts(p, transcripts, mode = 'short') {
  const segs = [];
  for (const c of speechClips(p)) {
    const t = transcripts.get(c.mediaId);
    if (t) segs.push(...segmentsForClip(t, c));
  }
  segs.sort((a, b) => a.start - b.start);
  // two clips can overlap in time (music under speech): keep the earlier speech when segments collide
  const kept = [];
  for (const s of segs) if (!kept.length || s.start >= kept[kept.length - 1].end - 0.05) kept.push(s);
  return makeCues(kept, { mode });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run the whole flow. getFile(mediaId) gives the File; onProgress({stage, progress}).
 * Returns the new captions clip (already added to the project), or throws a friendly error.
 */
export async function autoCaptions(p, api, getFile, { language = 'auto', mode = 'short', preset = 'clean', onProgress = () => {}, signal } = {}) {
  const clips = speechClips(p);
  if (!clips.length) throw new Error('There is no speech on the timeline to caption. Add a video with sound or an audio clip first.');
  const ids = [...new Set(clips.map((c) => c.mediaId))];
  const transcripts = new Map();
  let lang = language;
  for (let i = 0; i < ids.length; i++) {
    const m = p.media[ids[i]];
    const part = (x) => (i + x) / ids.length;
    if (signal?.aborted) throw new Error('Cancelled');
    onProgress({ stage: `Uploading ${m.name}`, progress: part(0) });
    if (!m.serverId || !(await api.hasMedia(m.serverId))) {
      const file = await getFile(m.id);
      if (!file) throw new Error(`The file for "${m.name}" is missing. Import it again.`);
      const up = await api.uploadMedia(file, (f) => onProgress({ stage: `Uploading ${m.name}`, progress: part(f * 0.3) }), signal);
      m.serverId = up.id;
    }
    let job = await api.startTranscript(m.serverId, language);
    while (job.status === 'queued' || job.status === 'running') {
      if (signal?.aborted) throw new Error('Cancelled');
      onProgress({ stage: job.status === 'queued' ? 'Waiting for the server' : `Listening to ${m.name}`, progress: part(0.3 + 0.7 * (job.progress || 0)) });
      await sleep(1200);
      job = await api.transcriptStatus(job.id);
    }
    if (job.status !== 'done') throw new Error(job.message || 'The server could not make captions for this file');
    transcripts.set(m.id, job.result.segments || []);
    if (lang === 'auto' && job.result.language) lang = job.result.language;
  }
  const cues = cuesFromTranscripts(p, transcripts, mode);
  if (!cues.length) throw new Error('No speech was found in the sound on the timeline.');
  const want = CAPTION_ALIASES[preset] || preset;
  const look = lang === 'ur' && want !== 'urdu' ? 'urdu' : want;
  const pr = CAPTION_PRESETS[look] || CAPTION_PRESETS.clean;
  return addCaptionsClip(p, { cues, style: pr.style, wordHighlight: Boolean(pr.words), wordMode: pr.mode || null });
}
