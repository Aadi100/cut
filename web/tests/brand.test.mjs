import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, addTextClip, projectDuration, transitionOf, validate } from '../js/model.js';
import { BRAND_DEFAULT, cleanBrand, inkOn, brandStyle, applyBrand, logoPlacement, addLogoClip, applyTemplate, solidPng, TEMPLATES } from '../js/brand.js';
import { fitRect } from '../js/compose.js';
import { hasKeys } from '../js/keys.js';

const brand = cleanBrand({ name: 'Radixyn', colors: ['#ff8a3d', '#101318', '#fafafa'], heading: 'Playfair Display', body: 'Montserrat' });

function ctxFor(p, extra = {}) {
  return {
    brand, at: 0, pictures: [], music: null, logo: null,
    solid: (hex) => addMedia(p, { kind: 'image', name: `Colour ${hex}.png`, width: 16, height: 9 }).id,
    ...extra,
  };
}

test('a brand kit from storage is cleaned', () => {
  const b = cleanBrand({ name: 'x'.repeat(200), colors: ['red', '#000000'], heading: 'Comic Sans', logo: { corner: 'zz', size: 9 } });
  assert.equal(b.name.length, 80);
  assert.deepEqual(b.colors, ['#ff8a3d', '#000000', '#ffffff']);
  assert.equal(b.heading, BRAND_DEFAULT.heading);
  assert.deepEqual([b.logo.corner, b.logo.size], ['tr', 0.5]);
});

test('text colour on a background is whichever kit colour reads better', () => {
  assert.equal(inkOn('#101318', brand), '#fafafa');
  assert.equal(inkOn('#ffee88', brand), '#101318');
  assert.equal(brandStyle(brand, 'title').font, 'Playfair Display');
  assert.equal(brandStyle(brand, 'lower').boxColor, '#ff8a3d');
});

test('use my brand on all titles: fonts and colours change, Urdu keeps its font', () => {
  const p = createProject();
  addTextClip(p, { text: 'Big title', style: { font: 'Inter', size: 96 } });
  addTextClip(p, { text: 'small line', style: { font: 'Inter', size: 40, boxOpacity: 1, boxColor: '#ffffff' }, start: 5 });
  addTextClip(p, { text: 'خوش آمدید', style: { font: 'Noto Nastaliq Urdu', size: 90 }, start: 10 });
  assert.equal(applyBrand(p, brand), 2);
  const [a, b, u] = p.clips;
  assert.equal(a.style.font, 'Playfair Display');
  assert.deepEqual([b.style.font, b.style.boxColor], ['Montserrat', '#ff8a3d']);
  assert.equal(u.style.font, 'Noto Nastaliq Urdu');
  assert.equal(applyBrand(p, brand), 0);                      // nothing left to change
});

test('the logo sits in the chosen corner at the chosen width', () => {
  const W = 1920; const H = 1080;
  const r = logoPlacement({ ...brand, logo: { corner: 'br', size: 0.1, opacity: 1 } }, 400, 200, W, H);
  const box = fitRect(400, 200, W, H, { ...r });
  assert.ok(Math.abs(box.w - 192) < 1);
  const m = Math.round(1080 * 0.045);
  assert.ok(Math.abs(box.x + box.w - (W - m)) < 1.5 && Math.abs(box.y + box.h - (H - m)) < 1.5);
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'v', duration: 12, width: 1920, height: 1080 });
  addClip(p, { mediaId: v.id });
  const logo = addMedia(p, { kind: 'image', name: 'logo.png', width: 400, height: 200 });
  const c = addLogoClip(p, logo.id, brand);
  assert.equal(c.out - c.in, 12);
  assert.equal(p.tracks[0].name, 'Logo');
  assert.deepEqual(validate(p), []);
});

test('photo slideshow: every picture moves, dissolves between them, title and music dip', () => {
  const p = createProject();
  const pics = [1, 2, 3, 4].map((i) => addMedia(p, { kind: 'image', name: `p${i}.jpg`, width: 1200, height: 800 }).id);
  const music = addMedia(p, { kind: 'audio', name: 'song.mp3', duration: 120 }).id;
  const res = applyTemplate(p, 'slideshow', ctxFor(p, { pictures: pics, music }));
  const shots = p.clips.filter((c) => pics.includes(c.mediaId)).sort((a, b) => a.start - b.start);
  assert.equal(shots.length, 4);
  assert.ok(shots.every(hasKeys));
  assert.equal(shots.filter((c) => transitionOf(p, c)).length, 3);
  assert.equal(p.clips.filter((c) => c.type === 'text').length, 1);
  // the title sits on a track above the pictures (listed earlier = drawn on top)
  const idx = (c) => p.tracks.findIndex((t) => t.id === c.trackId);
  assert.ok(idx(p.clips.find((c) => c.type === 'text')) < idx(shots[0]));
  const mus = p.clips.find((c) => c.mediaId === music);
  assert.equal(mus.out - mus.in, 16);
  assert.ok(mus.duck.on && mus.audioFadeOut > 0);
  assert.equal(projectDuration(p), 16);
  assert.deepEqual(validate(p), []);
  assert.match(res.message, /4 pictures/);
  // no pictures: a friendly note and nothing added
  const q = createProject();
  assert.equal(applyTemplate(q, 'slideshow', ctxFor(q)).ids.length, 0);
});

test('intro, outro, name tag and quote add clips in the kit colours; vertical turns the frame', () => {
  for (const kind of ['intro', 'outro', 'lower', 'quote']) {
    const p = createProject();
    const res = applyTemplate(p, kind, ctxFor(p, { at: 3 }));
    assert.ok(res.ids.length >= 1, kind);
    assert.ok(p.clips.every((c) => c.start >= 3 - 1e-9), kind);
    assert.deepEqual(validate(p), [], kind);
  }
  const p = createProject();
  applyTemplate(p, 'intro', ctxFor(p));
  assert.ok(Object.values(p.media).some((m) => m.name === 'Colour #101318.png'));
  assert.ok(p.clips.find((c) => c.type === 'text').text === 'Radixyn');
  const v = createProject();
  const m = addMedia(v, { kind: 'video', name: 'wide', duration: 5, width: 1920, height: 1080 });
  const clip = addClip(v, { mediaId: m.id });
  applyTemplate(v, 'vertical', ctxFor(v));
  assert.deepEqual([v.settings.width, v.settings.height], [1080, 1920]);
  assert.ok(clip.scale > 3);
  assert.equal(Object.keys(TEMPLATES).length, 6);
});

test('solidPng makes a valid PNG header and size', () => {
  const b = solidPng('#123456', 16, 9);
  assert.deepEqual([...b.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(b.buffer);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [16, 9]);
});
