// Small client for the Radixyn Cut server API. Every call is optional: the editor works without a server.

async function json(res) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) { const e = new Error((body && body.error) || `Server error ${res.status}`); e.status = res.status; throw e; }
  return body;
}

export class Api {
  constructor(base = '') { this.base = base; this.token = ''; }

  headers(extra = {}) {
    return this.token ? { ...extra, Authorization: `Bearer ${this.token}` } : extra;
  }

  async info() {
    try {
      const r = await fetch(`${this.base}/api/info`, { credentials: 'include' });
      return r.ok ? r.json() : null;
    } catch { return null; }
  }

  async me() {
    const r = await fetch(`${this.base}/api/me`, { credentials: 'include', headers: this.headers() });
    return r.ok ? r.json() : null;
  }

  async login(email, password) {
    return json(await fetch(`${this.base}/api/auth/login`, { method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }));
  }

  async signup(email, password, name = '') {
    return json(await fetch(`${this.base}/api/auth/signup`, { method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, name }) }));
  }

  async logout() {
    return json(await fetch(`${this.base}/api/auth/logout`, { method: 'POST', credentials: 'include' }));
  }

  async hasMedia(id) {
    const r = await fetch(`${this.base}/api/media/${id}`, { credentials: 'include', headers: this.headers() });
    return r.ok;
  }

  /** Upload with progress (fetch has no upload progress, so this uses XMLHttpRequest). */
  uploadMedia(file, onProgress = () => {}, signal) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${this.base}/api/media`);
      x.withCredentials = true;
      if (this.token) x.setRequestHeader('Authorization', `Bearer ${this.token}`);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => {
        let body = null;
        try { body = JSON.parse(x.responseText); } catch { /* ignore */ }
        if (x.status >= 200 && x.status < 300) resolve(body);
        else reject(new Error((body && body.error) || `Upload failed (${x.status})`));
      };
      x.onerror = () => reject(new Error('Upload failed: check your connection'));
      signal?.addEventListener('abort', () => x.abort(), { once: true });
      const fd = new FormData();
      fd.append('file', file, file.name);
      x.send(fd);
    });
  }

  async startRender(project, mediaMap, options) {
    return json(await fetch(`${this.base}/api/renders`, { method: 'POST', credentials: 'include',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ project, media: mediaMap, ...options }) }));
  }

  async renderStatus(id) {
    return json(await fetch(`${this.base}/api/renders/${id}`, { credentials: 'include', headers: this.headers() }));
  }

  async cancelRender(id) {
    return json(await fetch(`${this.base}/api/renders/${id}/cancel`, { method: 'POST', credentials: 'include', headers: this.headers() }));
  }

  async downloadRender(id) {
    const r = await fetch(`${this.base}/api/renders/${id}/file`, { credentials: 'include', headers: this.headers() });
    if (!r.ok) throw new Error('Could not download the finished video');
    return r.blob();
  }

  async startProxy(mediaId) {
    return json(await fetch(`${this.base}/api/media/${mediaId}/proxy`, { method: 'POST', credentials: 'include', headers: this.headers() }));
  }

  async proxyStatus(mediaId) {
    return json(await fetch(`${this.base}/api/media/${mediaId}/proxy`, { credentials: 'include', headers: this.headers() }));
  }

  async downloadProxy(mediaId) {
    const r = await fetch(`${this.base}/api/media/${mediaId}/proxy/file`, { credentials: 'include', headers: this.headers() });
    if (!r.ok) throw new Error('Could not download the editing copy');
    return r.blob();
  }

  async startTranscript(mediaId, language = 'auto') {
    return json(await fetch(`${this.base}/api/transcribe`, { method: 'POST', credentials: 'include',
      headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ media_id: mediaId, language }) }));
  }

  async transcriptStatus(id) {
    return json(await fetch(`${this.base}/api/transcribe/${id}`, { credentials: 'include', headers: this.headers() }));
  }

  // AI editing (DeepSeek on the server): a request in words becomes a plan; a voice clip becomes words
  async aiEdit(instruction, summary, history = []) {
    return json(await fetch(`${this.base}/api/ai/edit`, { method: 'POST', credentials: 'include',
      headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ instruction, summary, history }) }));
  }

  async createReview(blob, name, projectId, title) {
    const fd = new FormData();
    fd.append('file', blob, name);
    fd.append('project_id', projectId || '');
    fd.append('title', title || '');
    return json(await fetch(`${this.base}/api/reviews`, { method: 'POST', credentials: 'include', headers: this.headers(), body: fd }));
  }

  async projectReviews(projectId) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(projectId)}/reviews`, { credentials: 'include', headers: this.headers() }));
  }

  async stockSearch(q, orientation = '') {
    const qs = new URLSearchParams({ q, orientation });
    return json(await fetch(`${this.base}/api/stock/videos?${qs}`, { credentials: 'include', headers: this.headers() }));
  }

  stockThumbUrl(url) { return `${this.base}/api/stock/thumb?${new URLSearchParams({ u: url })}`; }

  /** One stock video as a File, downloaded through the server. */
  async stockFile(id, name = `Pexels ${id}.mp4`) {
    const r = await fetch(`${this.base}/api/stock/videos/${encodeURIComponent(id)}/file`, { credentials: 'include', headers: this.headers() });
    if (!r.ok) await json(r);
    return new File([await r.blob()], name.replace(/[\\/:*?"<>|]+/g, ' '), { type: 'video/mp4' });
  }

  async aiTranslate(lines, language) {
    return json(await fetch(`${this.base}/api/ai/translate`, { method: 'POST', credentials: 'include',
      headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ lines, language }) }));
  }

  async aiListen(blob, language = 'auto') {
    const fd = new FormData();
    fd.append('file', blob, blob.type.includes('ogg') ? 'voice.ogg' : 'voice.webm');
    fd.append('language', language);
    return json(await fetch(`${this.base}/api/ai/listen`, { method: 'POST', credentials: 'include', headers: this.headers(), body: fd }));
  }

  async listProjects() {
    return json(await fetch(`${this.base}/api/projects`, { credentials: 'include', headers: this.headers() }));
  }

  /** Save a project. rev = the revision last loaded or saved here; a newer one on the server gives a 409. */
  async saveProject(project, { rev = null, thumb = null, force = false } = {}) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(project.id)}`, { method: 'PUT', credentials: 'include',
      headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ project, rev, thumb, force }) }));
  }

  /** { project, rev, updated } */
  async loadProject(id) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(id)}`, { credentials: 'include', headers: this.headers() }));
  }

  async deleteProject(id) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include', headers: this.headers() }));
  }

  async projectVersions(id) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(id)}/versions`, { credentials: 'include', headers: this.headers() }));
  }

  async projectVersion(id, rev) {
    return json(await fetch(`${this.base}/api/projects/${encodeURIComponent(id)}/versions/${rev}`, { credentials: 'include', headers: this.headers() }));
  }

  /** Download an uploaded file back (to open a project on another computer). */
  async downloadMedia(id, name, type) {
    const r = await fetch(`${this.base}/api/media/${encodeURIComponent(id)}/file`, { credentials: 'include', headers: this.headers() });
    if (!r.ok) throw new Error(r.status === 404 ? 'This file is no longer on the server' : `Server error ${r.status}`);
    const blob = await r.blob();
    return typeof File === 'function' ? new File([blob], name, { type: type || blob.type }) : blob;
  }
}
