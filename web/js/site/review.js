// The public review page: anyone with the link watches the video and leaves comments at moments in it.
// The editor pulls the comments in as markers. Everything shown from the server is set as text, never as HTML.

export const clock = (t) => { const s = Math.max(0, Math.floor(t)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function tokenFrom(pathname) {
  const m = /^\/r\/([A-Za-z0-9_-]{16,64})\/?$/.exec(pathname || '');
  return m ? m[1] : null;
}

async function call(f, url, opts) {
  const r = await f(url, opts);
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) throw new Error((body && body.error) || `Server error ${r.status}`);
  return body;
}

export async function start({ doc = document, loc = location, f = fetch, store = localStorage, now = () => Date.now() } = {}) {
  const $ = (s) => doc.querySelector(s);
  const token = tokenFrom(loc.pathname);
  const fail = (msg) => { $('#rv-title').textContent = 'Review link'; const e = $('#rv-error'); e.textContent = msg; e.hidden = false; $('#rv-form').hidden = true; };
  if (!token) { fail('This review link is not complete. Check that you copied all of it.'); return null; }
  let data;
  try { data = await call(f, `/api/review/${token}`); } catch (e) { fail(e.message); return null; }
  doc.title = `${data.title} · Review · Radixyn Cut`;
  $('#rv-title').textContent = data.title;
  const days = Math.max(0, Math.round((data.expires * 1000 - now()) / 86400000));
  $('#rv-expires').textContent = days >= 1 ? `Link works for ${days} more day${days === 1 ? '' : 's'}` : 'Link ends today';
  const media = data.kind === 'audio' ? $('#rv-audio') : data.kind === 'image' ? $('#rv-img') : $('#rv-video');
  for (const el of [$('#rv-video'), $('#rv-audio'), $('#rv-img')]) el.hidden = el !== media;
  media.src = `/api/review/${token}/media`;
  const timeNow = () => (media.currentTime || 0);
  const comments = [...(data.comments || [])];
  const name = $('#rv-name');
  try { name.value = store.getItem('rcut-review-name') || ''; } catch { /* private mode */ }

  function render() {
    const list = $('#rv-list');
    const sorted = [...comments].sort((a, b) => a.t - b.t || a.created - b.created);
    list.replaceChildren(...sorted.map((c) => {
      const li = doc.createElement('li');
      li.className = 'rv-item';
      const at = doc.createElement('button');
      at.type = 'button'; at.className = 'rv-time'; at.textContent = clock(c.t);
      at.setAttribute('aria-label', `Go to ${clock(c.t)}`);
      at.addEventListener('click', () => { try { media.currentTime = c.t; media.pause?.(); } catch { /* not loaded */ } });
      const who = doc.createElement('b'); who.textContent = c.name;
      const text = doc.createElement('p'); text.textContent = c.text;
      li.append(at, who, text);
      return li;
    }));
    $('#rv-count').textContent = comments.length ? String(comments.length) : '';
    $('#rv-empty').hidden = comments.length > 0;
    const marks = $('#rv-marks');
    const dur = media.duration;
    marks.replaceChildren(...(Number.isFinite(dur) && dur > 0 ? sorted.map((c) => {
      const m = doc.createElement('span'); m.style.left = `${Math.min(100, (c.t / dur) * 100)}%`; m.title = `${clock(c.t)} ${c.name}`; return m;
    }) : []));
  }
  const showAt = () => { $('#rv-at').textContent = `at ${clock(timeNow())}`; };
  media.addEventListener?.('timeupdate', showAt);
  media.addEventListener?.('loadedmetadata', render);
  $('#rv-text').addEventListener('focus', () => { media.pause?.(); showAt(); });
  $('#rv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#rv-text').value.trim();
    if (!text) return;
    const btn = $('#rv-send'); btn.disabled = true;
    try {
      const c = await call(f, `/api/review/${token}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ t: timeNow(), name: name.value.trim(), text }) });
      comments.push(c);
      try { store.setItem('rcut-review-name', name.value.trim()); } catch { /* private mode */ }
      $('#rv-text').value = '';
      $('#rv-error').hidden = true;
      render();
    } catch (err) { const el = $('#rv-error'); el.textContent = err.message; el.hidden = false; }
    finally { btn.disabled = false; }
  });
  render(); showAt();
  return { token, comments, media };
}

if (!globalThis.__RCUT_TEST__) start();
