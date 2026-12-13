// Pure 2D (?pkm=1) <-> 3D companion bridge: parses 'portals.pkm.save' (supporting team + box and
// true creature 'lvl' levels) and picks the next companion creature without touching Three.js or DOM.
import { SPECIES, KINDS, byId } from './data.js';

export const SAVE_KEY = 'portals.pkm.save';

export function parsePkmSave(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const d = JSON.parse(raw);
    if (!d || d.v !== 1 || !Array.isArray(d.team)) return null;
    const norm = (list) => (Array.isArray(list) ? list : [])
      .filter((c) => c && typeof c.sp === 'string' && byId[c.sp])
      .map((c) => ({ sp: c.sp, level: Math.max(1, Number(c.lvl ?? c.lv) || 5), hp: Number(c.hp) || 0 }));
    const team = norm(d.team);
    const box = norm(d.box);
    if (!team.length && !box.length) return null;
    return { team, box, depth: Number(d.depth) || 1, cores: Number(d.cores) || 0 };
  } catch (e) {
    return null;
  }
}

export function readPkmSave(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null;
  try { return parsePkmSave(storage.getItem(SAVE_KEY)); } catch (e) { return null; }
}

export function hasPkmSave(storage) {
  return !!readPkmSave(storage);
}

let teamCursor = 0;
export function resetPkmCursor() { teamCursor = 0; }

export function pickPkmCompanion(rng, world, storage) {
  const saved = readPkmSave(storage);
  if (saved) {
    const roster = saved.team.length ? saved.team : saved.box;
    // First visit starts on index 0 (the player's chosen lead creature from "Wer geht voran?"), then rotates through the team
    const entry = roster[teamCursor++ % roster.length];
    const sp = byId[entry.sp];
    const K = KINDS[sp.kind] || KINDS.normal;
    return { sp, kind: K, level: entry.level, fromSave: true };
  }

  const cat = world?.category || '';
  const media = world?.media || [];
  let pref = null;
  if (media.includes('underwater') || cat === 'oceans' || cat === 'ocean') pref = 'welle';
  else if (cat === 'bizarre' || cat === 'alien') pref = 'schatten';
  else if (cat === 'skies' || cat === 'sky') pref = 'wind';
  else if (cat === 'wilderness' || cat === 'prehistoric') pref = 'spross';
  else if (cat === 'cities' || cat === 'city' || cat === 'interiors' || cat === 'interior') pref = 'funke';
  if (pref && rng.chance(0.65)) {
    const pool = SPECIES.filter((s) => s.kind === pref);
    if (pool.length) {
      const sp = rng.pick(pool);
      return { sp, kind: KINDS[sp.kind] || KINDS.normal, level: 5, fromSave: false };
    }
  }
  const starters = SPECIES.filter((s) => s.starter);
  const sp = rng.pick(starters.length ? starters : SPECIES);
  return { sp, kind: KINDS[sp.kind] || KINDS.normal, level: 5, fromSave: false };
}
