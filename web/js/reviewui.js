// Review links from the editor: after an export, share the finished file so others can comment by time;
// later, bring their comments in as markers on the timeline (a comment goes in once, however often you pull).
import { addMarker, MARKER_COLORS } from './model.js';

const $ = (s) => document.querySelector(s);

/** Add review comments as markers; returns how many were new. Comments already pulled are skipped. */
export function commentsToMarkers(p, reviews) {
  p.markers = p.markers || [];
  const have = new Set(p.markers.map((m) => m.review).filter(Boolean));
  let n = 0;
  for (const r of reviews) {
    for (const c of r.comments || []) {
      if (have.has(c.id)) continue;
      const m = { id: `mrk_${c.id}`, t: Math.max(0, +c.t || 0), note: `${c.name}: ${c.text}`.slice(0, 200), color: MARKER_COLORS[4], review: c.id };
      p.markers.push(m);
      have.add(c.id);
      n += 1;
    }
  }
  p.markers.sort((a, b) => a.t - b.t);
  return n;
}

export const reviewsReady = (app) => Boolean(app.serverInfo && app.api?.createReview && (app.serverInfo.open || app.user));

/** Wire the "Get review link" button in the export window and "Review comments" in Markers. */
export function bindReviews(app) {
  const btn = $('#ex-review'); const box = $('#ex-review-box');
  btn?.addEventListener('click', async () => {
    const blob = app.lastExport?.blob;
    if (!blob || !reviewsReady(app)) { app.toast('Review links need your Radixyn Cut server and an account on it.'); return; }
    btn.disabled = true; btn.textContent = 'Uploading…';
    try {
      const r = await app.api.createReview(blob, app.lastExport.file, app.project.id, app.project.name || 'Untitled');
      const url = new URL(r.url, location.origin).href;
      box.hidden = false;
      box.querySelector('input').value = url;
      btn.textContent = 'Link ready';
      app.toast('Anyone with the link can watch and comment for 14 days. Pull their comments in from Markers.', 6000);
    } catch (e) { btn.disabled = false; btn.textContent = 'Get review link'; app.toast(e.message || 'The review link couldn’t be made.'); }
  });
  box?.querySelector('button')?.addEventListener('click', async () => {
    const input = box.querySelector('input');
    try { await navigator.clipboard.writeText(input.value); app.toast('Link copied'); } catch { input.select(); }
  });
  $('#btn-review-pull')?.addEventListener('click', async () => {
    if (!reviewsReady(app)) { app.toast('Review comments come through your Radixyn Cut server.'); return; }
    try {
      const { reviews } = await app.api.projectReviews(app.project.id);
      if (!reviews.length) { app.toast('No review links for this project yet. Export it, then press “Get review link”.'); return; }
      const n = commentsToMarkers(app.project, reviews);
      if (n) app.commit('Review comments');
      const all = reviews.reduce((s, r) => s + (r.comments?.length || 0), 0);
      app.toast(n ? `${n} new comment${n === 1 ? '' : 's'} added as pink markers.` : all ? 'No new comments since last time.' : 'Nobody has commented yet.');
    } catch (e) { app.toast(e.message || 'Couldn’t get the comments.'); }
  });
}

/** Called when an export finishes: keep the file for a review link and reset the button. */
export function exportFinished(app, blob, file) {
  app.lastExport = { blob, file };
  const btn = $('#ex-review'); const box = $('#ex-review-box');
  if (!btn) return;
  btn.hidden = !reviewsReady(app);
  btn.disabled = false; btn.textContent = 'Get review link';
  if (box) box.hidden = true;
}
