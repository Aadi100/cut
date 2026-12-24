// "Clean up" card for sound clips, and the project's loudness setting.
import { EQ_PRESETS, LOUDNESS_TARGETS, loudness } from './clean.js';
import { clipLength, setClipProps, sourceTime } from './model.js';
import { mixAudio } from './export.js';

const $ = (s) => document.querySelector(s);
const LISTEN_SECONDS = 8;

const slider = (label, attr, value, { min, max, step = 1, unit = '' } = {}) => `
  <label class="field"><span>${label}</span>
    <input type="range" ${attr} min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
    <span class="num"><input type="number" ${attr} min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label} value"><em>${unit}</em></span></label>`;

export function cleanCardHtml(app, c) {
  const cl = c.clean || {};
  const eq = EQ_PRESETS[cl.eq] ? cl.eq : 'none';
  const chips = Object.entries(EQ_PRESETS).map(([k, v]) => `<button class="chip${k === eq ? ' on' : ''}" data-eq="${k}" aria-pressed="${k === eq}">${v.label}</button>`).join('');
  return `<section class="insp-card" data-card="clean"><h4>Clean up${cl.denoise || eq !== 'none' ? ' <button data-clact="reset" title="No noise removal, no EQ">Reset</button>' : ''}</h4>
    <button class="btn small wide" data-clact="fix" title="Remove background noise and make the voice clearer">Fix this voice in one click</button>
    ${slider('Remove noise', 'data-clean="denoise"', Math.round(cl.denoise || 0), { min: 0, max: 100, unit: '%' })}
    <div class="sub">Voice EQ</div>
    <div class="chips eq-chips">${chips}</div>
    <p class="card-hint">${eq !== 'none' ? EQ_PRESETS[eq].hint : 'Noise removal learns the hiss or hum from the quiet moments of this clip, then turns it down everywhere.'}</p>
    <div class="insp-row"><button class="btn small" data-clact="listen" title="Play ${LISTEN_SECONDS} seconds from the playhead with the clean-up">Hear it cleaned</button><button class="btn small" data-clact="original" title="Play the same ${LISTEN_SECONDS} seconds without it">Hear the original</button></div>
  </section>`;
}

export function bindCleanCard(app, box, c, rebuild) {
  const card = box.querySelector('[data-card="clean"]');
  if (!card) return;
  const set = (patch) => {
    const next = { denoise: 0, eq: 'none', ...(c.clean || {}), ...patch };
    if (!next.denoise && next.eq === 'none') delete c.clean; else c.clean = next;
    app.player.applyEq?.();
  };
  card.querySelectorAll('input[data-clean]').forEach((inp) => {
    inp.addEventListener('input', () => {
      set({ denoise: Math.max(0, Math.min(100, Number(inp.value) || 0)) });
      card.querySelectorAll('input[data-clean]').forEach((o) => { if (o !== inp) o.value = inp.value; });
    });
    inp.addEventListener('change', () => app.commit('Noise removal'));
  });
  card.querySelectorAll('[data-eq]').forEach((b) => b.addEventListener('click', () => { set({ eq: b.dataset.eq }); app.commit('Voice EQ'); rebuild(); }));
  card.querySelectorAll('[data-clact]').forEach((b) => b.addEventListener('click', async () => {
    const a = b.dataset.clact;
    if (a === 'reset') { delete c.clean; app.player.applyEq?.(); app.commit('Clean up'); rebuild(); return; }
    if (a === 'fix') {
      set({ denoise: 50, eq: 'voice' });
      setClipProps(app.project, c.id, { soundType: 'voice' });
      app.commit('Fix voice');
      rebuild();
      app.toast('Noise turned down and the voice made clearer. Press "Hear it cleaned" to check.');
      return;
    }
    if (a === 'listen' || a === 'original') {
      b.disabled = true;
      try { await listen(app, c, a === 'listen'); } catch (e) { app.toast(e.message || 'Could not play the sample', 5000); }
      b.disabled = false;
    }
  }));
}

/** A short sample of this clip's sound from the playhead, cleaned or not, mixed exactly as the export does. */
export function sampleProject(p, c, t, cleaned) {
  const at = Math.min(Math.max(t, c.start), c.start + clipLength(c) - 0.1);
  const len = Math.min(LISTEN_SECONDS, c.start + clipLength(c) - at);
  const s = sourceTime(c, at);
  const v = c.speed || 1;
  const one = { ...structuredClone(c), start: 0, audioFadeIn: 0, audioFadeOut: 0 };
  if (c.reverse) { one.out = s; one.in = Math.max(c.in, s - len * v); } else { one.in = s; one.out = Math.min(c.out, s + len * v); }
  if (!cleaned) delete one.clean;
  delete one.duck;
  return { ...p, settings: { ...p.settings, loudness: 'off' }, clips: [one] };
}

async function listen(app, c, cleaned) {
  const p = sampleProject(app.project, c, app.state.time, cleaned);
  const one = p.clips[0];
  const len = (one.out - one.in) / (one.speed || 1);
  if (!(len > 0.2)) throw new Error('Put the playhead over this clip first');
  const buf = await mixAudio(p, app.getFile, len);
  if (!buf) throw new Error('This clip has no sound to play');
  app.player.pause();
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  const ctx = app._sampleCtx || (app._sampleCtx = new Ctx());
  app._sampleSrc?.stop?.();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  app._sampleSrc = src;
}

// ---- project loudness ------------------------------------------------------------------------
export function fillLoudness(app) {
  const sel = $('#loudness');
  if (!sel) return;
  sel.replaceChildren(...Object.entries(LOUDNESS_TARGETS).map(([k, v]) => new Option(v.label, k)));
  sel.value = LOUDNESS_TARGETS[app.project.settings.loudness] ? app.project.settings.loudness : 'off';
}

export function bindLoudness(app) {
  $('#loudness')?.addEventListener('change', (e) => {
    if (e.target.value === 'off') delete app.project.settings.loudness; else app.project.settings.loudness = e.target.value;
    $('#loudness-note').textContent = '';
    app.commit('Loudness');
  });
  $('#btn-measure')?.addEventListener('click', async () => {
    const note = $('#loudness-note');
    const btn = $('#btn-measure');
    btn.disabled = true;
    note.textContent = 'Listening to the whole mix…';
    try { note.textContent = await measureText(app); } catch (e) { note.textContent = e.message; }
    btn.disabled = false;
  });
}

/** How loud the mix is now, and what the export will do about it. */
export async function measureText(app) {
  const p = { ...app.project, settings: { ...app.project.settings, loudness: 'off' } };
  const buf = await mixAudio(p, app.getFile, app.duration(), undefined, app.ducks);
  if (!buf) return 'There is no sound on the timeline yet.';
  const ch = [];
  for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
  const L = loudness(ch, buf.sampleRate);
  if (!Number.isFinite(L)) return 'The mix is silent.';
  const t = LOUDNESS_TARGETS[app.project.settings.loudness]?.lufs;
  const now = `Your mix is ${L.toFixed(1)} LUFS.`;
  if (t == null) return `${now} Choose a target above to even it out on export.`;
  const d = t - L;
  if (Math.abs(d) < 0.5) return `${now} That is already on target.`;
  return `${now} The export will turn it ${d > 0 ? 'up' : 'down'} ${Math.abs(Math.min(20, d)).toFixed(1)} dB to ${t} LUFS, keeping peaks under -1 dB.`;
}
