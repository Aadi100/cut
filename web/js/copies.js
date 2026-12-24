// Editing copies (proxies): light 720p versions of big or unplayable videos, used for the preview while the
// originals stay untouched for the export. Made in the browser when it can read the file, or on the user's
// server when it can't (HEVC from some phones, ProRes, AVI and the like).

import { isHeavy, makeBrowserCopy, probe } from './media.js';

export const PREVIEW_SIZES = { full: { label: 'Full', width: 1920 }, good: { label: 'Good', width: 1280 }, fast: { label: 'Fast', width: 640 } };

/** Does the server let this browser make editing copies there? */
export const serverCopies = (app) => Boolean(app.serverInfo && app.serverInfo.render && (app.user || app.serverInfo.open));

/** Media that only plays through its editing copy (the browser can't read the original). */
export const needsServer = (m) => Boolean(m && m.playable === false);

/** The URL the preview should play for a media item. */
export async function previewUrl(app, m) {
  if (m.copy && (app.state.useCopies || needsServer(m))) {
    const u = await app.store.copyUrl(m.id);
    if (u) return u;
  }
  if (needsServer(m)) return null;
  return app.store.url(m.id);
}

/** Make the editing copy for a media item, in the browser or on the server. Resolves to true when done. */
export async function makeCopy(app, id, { onProgress = () => {} } = {}) {
  const m = app.project.media[id];
  if (!m || m.kind !== 'video' || app.copyJobs.has(id)) return false;
  const file = await app.store.get(id);
  if (!file) { app.toast(`The file for "${m.name}" is missing. Import it again.`); return false; }
  const job = { progress: 0 };
  app.copyJobs.set(id, job);
  const step = (p) => { job.progress = p; onProgress(p); app.onCopyProgress?.(id, p); };
  app._renderBin();
  try {
    if (needsServer(m) || m.needsCopy) {
      if (!serverCopies(app)) throw new Error('This browser can’t read that file, and no server is connected to make a copy.');
      const up = m.serverId && (await app.api.hasMedia(m.serverId)) ? { id: m.serverId } : await app.api.uploadMedia(file, (f) => step(f * 0.4));
      m.serverId = up.id;
      let st = await app.api.startProxy(up.id);
      while (st.status === 'queued' || st.status === 'running') {
        step(0.4 + 0.5 * (st.progress || 0));
        await new Promise((r) => setTimeout(r, app.pollMs ?? 1000));
        st = await app.api.proxyStatus(up.id);
      }
      if (st.status !== 'done') throw new Error(st.message || 'The server could not make the editing copy');
      const blob = await app.api.downloadProxy(up.id);
      await app.store.putCopy(id, blob);
      const info = await app.probeCopy(new File([blob], `${m.name}.mp4`, { type: 'video/mp4' }));
      Object.assign(m, { duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio, poster: info.poster });
      m.copy = { width: st.width || info.width, height: st.height || info.height, from: 'server' };
      m.playable = false;
      delete m.needsCopy;
    } else {
      const writable = await app.store.copyWritable(id).catch(() => null);
      const res = await makeBrowserCopy(file, writable, step);
      if (res.buffer) await app.store.putCopy(id, new Blob([res.buffer], { type: 'video/mp4' }));
      else { await writable.close?.(); app.store.copies?.delete(id); app.store.copyUrls?.delete(id); }
      m.copy = { width: res.width, height: res.height, from: 'browser' };
    }
    app.copyJobs.delete(id);
    app.commit('Editing copy');
    await app.player.reload();
    app.ensurePeaks();
    app.toast(`Editing copy of "${m.name}" is ready. The export still uses the original.`, 5000);
    return true;
  } catch (e) {
    app.copyJobs.delete(id);
    app._renderBin();
    app.toast(e.message || 'Could not make the editing copy', 7000);
    return false;
  }
}

/** After import: suggest copies for heavy videos (the user chooses). */
export function heavyWithoutCopy(p) {
  return Object.values(p.media).filter((m) => isHeavy(m) && !m.copy);
}

export { probe };
