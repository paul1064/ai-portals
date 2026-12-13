import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { Governor, ratioFor, fovFor, TIERS } from '../src/core/quality.js';
import { pickNext, poolOf, tourNext, seriesNext, lastUnseen, firstWorld, bandOf, RUN } from '../src/core/pick.js';
import { Perf } from '../src/core/perf.js';
import { dimCode, worldOfCode } from '../src/gun/dim.js';
import { SPECIES, KINDS, MOVES, byId, effect } from '../src/pkm/data.js';
import { parsePkmSave, hasPkmSave, pickPkmCompanion, resetPkmCursor, SAVE_KEY } from '../src/pkm/bridge.js';
import { WORLDS } from '../src/worlds/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  const fn = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  fn.chance = (p) => fn() < p;
  fn.pick = (arr) => arr[Math.floor(fn() * arr.length)];
  fn.shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(fn() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  return fn;
}

function makePickState(seed = 42, overrides = {}) {
  return {
    registry: WORLDS,
    settings: { strangeness: 0.5, kinds: null, calmOnly: false, order: 'new', ...(overrides.settings || {}) },
    hearts: overrides.hearts || new Set(),
    seen: overrides.seen ?? {},
    recent: [],
    bags: [[], [], []],
    lastId: null,
    pickRng: makeRng(seed),
    cur: null,
    count: 0,
    opts: overrides.opts || {},
    tourDef: null,
    series: null,
    seriesFailed: new Set(),
  };
}

test('Governor fast-drops pixel ratio within 24 slow frames and waits 90 frames to raise', () => {
  const gov = new Governor();
  gov.reset(0);
  const state = { pr: 1.5, minPR: 0.7, maxPR: 2.0, canDown: true };

  // 23 slow frames (~25 FPS = 0.04s) should not trigger yet
  for (let i = 0; i < 23; i++) {
    assert.equal(gov.tick(0.04, 1500 + i * 40, state), null);
  }
  // 24th slow frame triggers fast-drop (1.5 * 0.85 = 1.275)
  const drop = gov.tick(0.04, 2500, state);
  assert.ok(drop && typeof drop.pr === 'number', 'expected fast-drop pr adjustment at frame 24');
  assert.ok(Math.abs(drop.pr - 1.5 * 0.85) < 1e-6);

  // Fast frames (~120 FPS = 0.0083s) must not raise before 90 frames
  gov.reset(0);
  for (let i = 0; i < 89; i++) {
    assert.equal(gov.tick(0.008, 3000 + i * 8, state), null);
  }
  const raise = gov.tick(0.008, 4000, state);
  assert.ok(raise && raise.pr > state.pr, 'expected raise at frame 90');
  assert.ok(Math.abs(raise.pr - 1.5 * 1.08) < 1e-6);
});

test('ratioFor and fovFor respect screen geometry and tier bounds', () => {
  for (const tier of Object.keys(TIERS)) {
    const r = ratioFor(tier, 1920, 1080, 2);
    assert.ok(r >= 0.35 && r <= TIERS[tier].maxRatio);
  }
  assert.equal(fovFor(62, 16 / 9), 62);
  const portraitFov = fovFor(62, 9 / 16);
  assert.ok(portraitFov > 80 && portraitFov <= 100);
});

test('World registry has unique IDs, valid bands, existing files, and deterministic dimension codes', () => {
  assert.ok(WORLDS.length >= 471);
  const ids = new Set();
  for (const w of WORLDS) {
    assert.ok(w.id && !ids.has(w.id), `duplicate or empty world id: ${w.id}`);
    ids.add(w.id);
    assert.ok(bandOf(w) >= 1 && bandOf(w) <= 5);
    const code = dimCode(w.id);
    assert.match(code, /^[A-Z]{2}-\d{3}$/);
    const file = path.join(root, 'src/worlds', w.id + '.js');
    assert.ok(fs.existsSync(file), `missing world module: ${file}`);
  }
  const sample = WORLDS[10];
  const resolved = worldOfCode(dimCode(sample.id), WORLDS);
  assert.ok(resolved && dimCode(resolved.id) === dimCode(sample.id));
});

test('World picker is deterministic, enforces top-band opening run, and handles tours and rings', () => {
  const a = makePickState(123456);
  const b = makePickState(123456);
  const seqA = [], seqB = [];
  for (let i = 0; i < 20; i++) {
    const wa = pickNext(a); a.cur = { def: wa }; a.count++; a.seen[wa.id] = i + 1; seqA.push(wa);
    const wb = pickNext(b); b.cur = { def: wb }; b.count++; b.seen[wb.id] = i + 1; seqB.push(wb);
  }
  assert.deepEqual(seqA.map((w) => w.id), seqB.map((w) => w.id));
  // First RUN (12) worlds must all come from top band 5
  for (let i = 0; i < RUN; i++) {
    assert.equal(bandOf(seqA[i]), 5, `opening world ${i} (${seqA[i].id}) should be band 5`);
  }

  // Tour test
  const tState = makePickState(7, { opts: { tour: [WORLDS[0].id, WORLDS[5].id] } });
  assert.equal(firstWorld(tState, WORLDS).id, WORLDS[0].id);
  tState.cur = { def: WORLDS[0] };
  assert.equal(tourNext(tState).id, WORLDS[5].id);
  tState.cur = { def: WORLDS[5] };
  assert.equal(tourNext(tState), null);

  // Series ring termination test
  const ringDefs = [
    { id: 'r1', category: 'wilderness', band: 5, next: 'r2' },
    { id: 'r2', category: 'wilderness', band: 5, member: true, next: 'r1' },
  ];
  const sState = { ...makePickState(9), registry: ringDefs, cur: { def: ringDefs[0] } };
  assert.equal(poolOf(sState).length, 1);
  assert.equal(seriesNext(sState).id, 'r2');
  sState.cur = { def: ringDefs[1] };
  assert.equal(seriesNext(sState).id, 'r1');
  sState.cur = { def: ringDefs[0] };
  assert.equal(seriesNext(sState), null);

  // lastUnseen test
  const seenAllButOne = {};
  const pool = poolOf(a);
  for (let i = 0; i < pool.length - 1; i++) seenAllButOne[pool[i].id] = 100;
  const uState = makePickState(1, { seen: seenAllButOne });
  assert.equal(lastUnseen(uState, pool[pool.length - 1]), pool.length);
});

test('2D creature dataset and 2D<->3D save bridge preserve lvl, lead creature, and fallback rotation', () => {
  assert.equal(SPECIES.length, 24);
  for (const sp of SPECIES) {
    assert.ok(KINDS[sp.kind], `unknown kind ${sp.kind} on ${sp.id}`);
    assert.ok(sp.hp > 0 && sp.atk > 0 && sp.def > 0 && sp.spd > 0);
    if (sp.grows) {
      assert.ok(sp.grows[0] >= 1 && byId[sp.grows[1]], `invalid evolution target on ${sp.id}`);
    }
  }
  assert.ok(Object.keys(MOVES).length >= 20);
  assert.equal(effect('glut', 'spross'), 2);
  assert.equal(effect('glut', 'welle'), 0.5);

  // Authentic pkm/game.js save structure uses 'lvl'
  const rawSave = JSON.stringify({
    v: 1,
    seed: 99,
    depth: 4,
    cores: 7,
    team: [
      { sp: 'lohrik', lvl: 19, xp: 6859, hp: 48 },
      { sp: 'irrlicht', lvl: 12, xp: 1728, hp: 31 },
    ],
    box: [{ sp: 'sturmrochen', lvl: 22, xp: 10648, hp: 60 }],
  });
  const parsed = parsePkmSave(rawSave);
  assert.ok(parsed);
  assert.equal(parsed.team[0].sp, 'lohrik');
  assert.equal(parsed.team[0].level, 19);
  assert.equal(parsed.box[0].level, 22);

  const mockStorage = { getItem: (k) => (k === SAVE_KEY ? rawSave : null) };
  assert.equal(hasPkmSave(mockStorage), true);
  assert.equal(hasPkmSave({ getItem: () => '{"v":1,"team":[]}' }), false);

  resetPkmCursor();
  const rng = makeRng(77);
  const p1 = pickPkmCompanion(rng, { category: 'oceans', media: ['underwater'] }, mockStorage);
  const p2 = pickPkmCompanion(rng, { category: 'oceans', media: ['underwater'] }, mockStorage);
  const p3 = pickPkmCompanion(rng, { category: 'oceans', media: ['underwater'] }, mockStorage);
  assert.equal(p1.sp.id, 'lohrik');
  assert.equal(p1.level, 19);
  assert.equal(p1.fromSave, true);
  assert.equal(p2.sp.id, 'irrlicht');
  assert.equal(p2.level, 12);
  assert.equal(p3.sp.id, 'lohrik');

  // Fallback without save picks biome-compatible or starter creature
  const pWild = pickPkmCompanion(makeRng(12), { category: 'oceans', media: ['underwater'] }, null);
  assert.equal(pWild.fromSave, false);
  assert.ok(byId[pWild.sp.id]);
});

test('Perf stall recorder and version.json fingerprints are clean and synchronized', () => {
  const perf = new Perf();
  for (let i = 0; i < 40; i++) perf.frame(1000 + i * 16.7, 16.7, { id: 'test-world', u: 0.5, paused: false });
  assert.equal(perf.summary().stalls, 0);
  perf.mark('portal-draw', 75);
  perf.frame(2000, 82, { id: 'test-world', u: 0.6, paused: false });
  assert.equal(perf.summary().stalls, 1);
  assert.match(perf.report(), /portal-draw/);

  // Verify version.json matches SHA-1 of every tracked file
  const ver = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
  assert.ok(ver.build && ver.files);
  assert.ok(ver.files['src/companions/pkm-companion.js'], 'pkm-companion.js must be tracked in version.json');
  assert.ok(ver.files['src/pkm/bridge.js'], 'pkm/bridge.js must be tracked in version.json');
  for (const [rel, hash] of Object.entries(ver.files)) {
    const full = path.join(root, rel);
    assert.ok(fs.existsSync(full), `version.json lists missing file ${rel}`);
    const actual = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 10);
    assert.equal(actual, hash, `stale fingerprint in version.json for ${rel}: run npm run stamp`);
  }

  // Static architecture guard checks on index.html, main.js, engine.js, post.js, extras.js, and portal-gun.js
  const htmlSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(htmlSrc.includes("im.type = 'importmap'"), 'index.html must inject versioned importmap before module load');

  const mainSrc = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.ok(mainSrc.includes('(!fly || e.shiftKey)'), 'main.js must reserve plain R key for Doppel-Portal when gun is active');

  const engineSrc = fs.readFileSync(path.join(root, 'src/core/engine.js'), 'utf8');
  assert.ok(engineSrc.includes('shootDual(') && engineSrc.includes('canShootDual('));
  assert.ok(engineSrc.includes('this.portalLowRT') && engineSrc.includes('this.portalRT2'));
  assert.ok(engineSrc.includes('r.shadowMap.autoUpdate = false;'), '_warmDraw must freeze shadowMap.autoUpdate');

  const postSrc = fs.readFileSync(path.join(root, 'src/core/post.js'), 'utf8');
  assert.ok(postSrc.includes('vec4 raw = textureLod(tDiffuse, vUv, 0.);'));
  assert.ok(postSrc.includes('this.bloom.enabled = this.hasFloat && p.bloomStrength > 0.001;'));

  const extrasSrc = fs.readFileSync(path.join(root, 'src/core/extras.js'), 'utf8');
  assert.ok(extrasSrc.includes('this.e.count <= 2 || rng.chance(0.82)'), 'pkm-creature must spawn reliably from World 1');

  const gunSrc = fs.readFileSync(path.join(root, 'src/gun/portal-gun.js'), 'utf8');
  assert.ok(gunSrc.includes('const INLINE = engine.opts.gunInline != null ? !!engine.opts.gunInline : true;'));
  assert.ok(gunSrc.includes('power >= 0.14'), 'charged shot threshold for Doppel-Portal must be reachable below base maxPower 0.40');
});
