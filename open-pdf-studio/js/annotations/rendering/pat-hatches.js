// Imported .pat hatch patterns (Skiaform addition).
//
// Pure registry, shared by the canvas renderer (hatch-patterns.js), the PDF
// appearance writer (pdf/saver/hatch-catalog.js) and the picker. No DOM and no
// app state, so the saver and Node tests can use it too. Persistence and the
// file dialog live in ../pat-hatch-library.js.
//
// UNITS. App annotation coordinates are PDF points (1/72 in) at page scale 1,
// and the built-in hatches are drawn with deltaY etc. in points at Hatch
// scale 100 %. An imported pattern is converted to points once:
//   metric PAT  (;%UNITS=MM, or a metric file name)  1 mm   = 72/25.4 pt
//   imperial PAT (;%UNITS=INCH)                       1 inch = 72 pt
// so a paper-size pattern (;%TYPE=DRAFTING, or no type) comes out at exactly
// its stated paper size at Hatch scale 100 %.
// A real-size pattern (;%TYPE=MODEL, or switched to "real size" in the
// picker) is additionally divided by the drawing scale 1:D. D is taken when
// the pattern is picked (the measuring scale at the shape: scale region,
// scale bar or the page's scale; 1:100 when there is none) and stored in the
// pattern id as "pat:NAME@D", so the shape keeps its size if the page scale
// changes later and the saved PDF needs nothing else to reproduce it.
// Hatch scale multiplies on top, for both kinds.
//
// GEOMETRY. PAT is y-up, the app is y-down: a family (angle a, origin x,y,
// offset dx,dy) becomes (-a, x, -y, dx, -dy); the renderer needs a positive
// perpendicular offset, so (dx, dy) -> (-dx, -dy) when needed (same set of
// lines, numbered the other way). Dash lists are normalised to an
// alternating on/off list that starts with a dash, plus a phase that keeps
// the PAT start of the pattern on each line's origin. Zero-length dashes
// (PAT dots) are drawn with round caps.

import { parsePat } from './pat-parser.js';

export const IMPORTED_HATCH_CATEGORY = 'imported';
export const PAT_ID_PREFIX = 'pat:';
/** Drawing scale used for a real-size pattern when nothing else is known. */
export const DEFAULT_MODEL_SCALE = 100;

const PT_PER_UNIT = { MM: 72 / 25.4, INCH: 72 };

// key (upper-case name) -> entry
//   { name, description, type, units, kind: 'model'|'paper', source,
//     families: [[angle, x, y, dx, dy, ...dash]], embedded?: true }
const _entries = new Map();
const _resolved = new Map(); // id -> pattern object (cache)
const _listeners = new Set();

function keyOf(name) {
  return String(name || '').trim().toUpperCase();
}

function changed() {
  _resolved.clear();
  for (const fn of [..._listeners]) {
    try { fn(); } catch (e) { console.warn('pat hatch listener failed:', e); }
  }
}

/** Subscribe to registry changes; returns an unsubscribe function. */
export function onImportedHatchesChanged(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

/** Is this a pattern id of an imported .pat hatch ("pat:NAME" or "pat:NAME@D")? */
export function isImportedHatchId(id) {
  return typeof id === 'string' && id.startsWith(PAT_ID_PREFIX);
}

/** Split "pat:NAME@50" into { key, name, scale: 50 } (scale null when absent). */
export function splitImportedHatchId(id) {
  if (!isImportedHatchId(id)) return null;
  let name = id.slice(PAT_ID_PREFIX.length);
  let scale = null;
  const at = name.lastIndexOf('@');
  if (at > 0) {
    const s = Number(name.slice(at + 1));
    if (/^\d+(\.\d+)?$/.test(name.slice(at + 1)) && s > 0 && Number.isFinite(s)) {
      scale = s;
      name = name.slice(0, at);
    }
  }
  return { key: keyOf(name), name, scale };
}

/** Pattern id for an entry; real-size patterns carry their drawing scale. */
export function importedHatchId(name, scale = null) {
  const s = scale != null && Number.isFinite(scale) && scale > 0 ? Math.round(scale * 1000) / 1000 : null;
  return PAT_ID_PREFIX + String(name) + (s != null ? '@' + s : '');
}

// ---------------------------------------------------------------------------
// PAT families -> renderer line families
// ---------------------------------------------------------------------------

/**
 * Normalise a PAT dash list (pen-down > 0, gap < 0, dot = 0, in pattern
 * units) to the renderer's form.
 * Returns { solid: true } for a continuous line, { invisible: true } for a
 * family of gaps only, else { dash: [on, off, on, off, ...] (all >= 0, starts
 * with a dash), offset: phase at the line origin, dots: bool }.
 */
export function normalisePatDash(dash) {
  if (!dash || dash.length === 0) return { solid: true };
  const toks = dash.map((v) => ({ on: v >= 0, len: Math.abs(v) }));
  if (toks.every((t) => t.on)) return { solid: true };
  if (toks.every((t) => !t.on)) return { invisible: true };
  const period = toks.reduce((s, t) => s + t.len, 0);
  if (!(period > 1e-9)) return { solid: true };
  // Start at a dash that follows a gap, so merging needs no wrap-around.
  const n = toks.length;
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (toks[i].on && !toks[(i - 1 + n) % n].on) { k = i; break; }
  }
  let startPos = 0;
  for (let i = 0; i < k; i++) startPos += toks[i].len;
  const out = [];
  let lastOn = null;
  for (let j = 0; j < n; j++) {
    const t = toks[(k + j) % n];
    if (lastOn === t.on) out[out.length - 1] += t.len;
    else { out.push(t.len); lastOn = t.on; }
  }
  // out alternates on/off, starts with on and ends with off: even length.
  const offset = ((period - startPos) % period + period) % period;
  const dots = out.some((v, i) => i % 2 === 0 && v < 1e-9);
  return { dash: out, offset, dots };
}

/**
 * Convert one parsed PAT pattern to renderer line families, in points.
 * @param {{families:Array, units:string}} pat  parsed pattern (pat-parser.js)
 * @param {number} factor  extra factor (1 for paper size, 1/D for 1:D)
 * @returns {{ families: object[], skipped: number }}
 */
export function patToLineFamilies(pat, factor = 1) {
  const k = (PT_PER_UNIT[pat.units] || PT_PER_UNIT.MM) * factor;
  const families = [];
  let skipped = 0;
  for (const f of pat.families || []) {
    let dx = f.dx * k;
    let dy = -f.dy * k;
    if (Math.abs(dy) < 1e-9) { skipped++; continue; } // all lines on top of each other
    if (dy < 0) { dx = -dx; dy = -dy; }
    const d = normalisePatDash(f.dash);
    if (d.invisible) { skipped++; continue; }
    let angle = -f.angle % 360;
    if (angle <= -180) angle += 360;
    if (angle > 180) angle -= 360;
    const fam = {
      angle: Object.is(angle, -0) ? 0 : angle,
      originX: f.x * k,
      originY: -f.y * k || 0,
      deltaX: dx,
      deltaY: dy,
      pat: true,
    };
    if (!d.solid) {
      fam.dashPattern = d.dash.map((v) => v * k);
      fam.dashOffset = d.offset * k;
      if (d.dots) fam.patDots = true;
    }
    families.push(fam);
  }
  return { families, skipped };
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

function entryFromParsed(p, opts) {
  const type = p.type || null;
  return {
    name: p.name,
    description: p.description || '',
    type,
    units: p.units || opts.units || 'MM',
    kind: type === 'MODEL' ? 'model' : 'paper',
    source: opts.source || '',
    families: p.families.map((f) => [f.angle, f.x, f.y, f.dx, f.dy, ...f.dash]),
  };
}

function parsedFromEntry(e) {
  return {
    name: e.name,
    units: e.units,
    families: e.families.map((a) => ({ angle: a[0], x: a[1], y: a[2], dx: a[3], dy: a[4], dash: a.slice(5) })),
  };
}

function validEntry(e) {
  return e && typeof e.name === 'string' && e.name.trim() && Array.isArray(e.families)
    && e.families.length > 0 && e.families.every((a) => Array.isArray(a) && a.length >= 5
      && a.every((n) => typeof n === 'number' && Number.isFinite(n)))
    && (e.units === 'MM' || e.units === 'INCH');
}

/**
 * Parse .pat text and add every pattern to the registry; an existing pattern
 * with the same name (case-insensitive) is replaced.
 * @param {string} text
 * @param {{ source?: string, units?: 'MM'|'INCH' }} opts  units for a file
 *        without ;%UNITS
 * @returns {{ added: string[], replaced: string[], warnings: string[] }}
 */
export function importPatText(text, opts = {}) {
  const res = parsePat(text);
  const added = [];
  const replaced = [];
  const warnings = [...res.warnings];
  for (const p of res.patterns) {
    const e = entryFromParsed(p, opts);
    const { skipped } = patToLineFamilies(parsedFromEntry(e));
    if (skipped === e.families.length) {
      warnings.push(`Pattern "${p.name}": no drawable line families; skipped.`);
      continue;
    }
    const k = keyOf(e.name);
    if (_entries.has(k)) replaced.push(e.name); else added.push(e.name);
    _entries.set(k, e);
  }
  if (added.length || replaced.length) changed();
  return { added, replaced, warnings };
}

/**
 * Replace the imported patterns with stored entries (app start). Invalid ones
 * are dropped; patterns read from an already opened PDF stay unless a stored
 * one has the same name.
 */
export function loadImportedHatches(entries) {
  for (const [k, e] of [..._entries]) if (!e.embedded) _entries.delete(k);
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!validEntry(e)) continue;
    _entries.set(keyOf(e.name), {
      name: e.name, description: String(e.description || ''), type: e.type === 'MODEL' || e.type === 'DRAFTING' ? e.type : null,
      units: e.units, kind: e.kind === 'model' ? 'model' : 'paper', source: String(e.source || ''),
      families: e.families.map((a) => a.slice()),
    });
  }
  changed();
}

/** Entries to persist (patterns that only came from an opened PDF are left out). */
export function exportImportedHatches() {
  return [..._entries.values()].filter((e) => !e.embedded).map((e) => ({
    name: e.name, description: e.description, type: e.type, units: e.units, kind: e.kind,
    source: e.source, families: e.families,
  }));
}

/** Remove one imported pattern by name or id. Returns true when it existed. */
export function removeImportedHatch(nameOrId) {
  const k = isImportedHatchId(nameOrId) ? splitImportedHatchId(nameOrId).key : keyOf(nameOrId);
  const had = _entries.delete(k);
  if (had) changed();
  return had;
}

export function clearImportedHatches() {
  if (_entries.size === 0) return;
  _entries.clear();
  changed();
}

/** Switch a pattern between paper size and real size (needs a drawing scale). */
export function setImportedHatchKind(nameOrId, kind) {
  const k = isImportedHatchId(nameOrId) ? splitImportedHatchId(nameOrId).key : keyOf(nameOrId);
  const e = _entries.get(k);
  if (!e || (kind !== 'model' && kind !== 'paper') || e.kind === kind) return false;
  e.kind = kind;
  changed();
  return true;
}

/** The registry entry for an id or name (read-only use). */
export function getImportedHatchEntry(nameOrId) {
  const k = isImportedHatchId(nameOrId) ? splitImportedHatchId(nameOrId).key : keyOf(nameOrId);
  return _entries.get(k) || null;
}

/** All imported patterns, sorted by name, as picker items. */
export function listImportedHatches() {
  return [..._entries.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({
      id: importedHatchId(e.name),
      name: e.name,
      description: e.description,
      kind: e.kind,
      type: e.type,
      units: e.units,
      familyCount: e.families.length,
      source: e.source,
      embedded: !!e.embedded,
      category: IMPORTED_HATCH_CATEGORY,
    }));
}

/**
 * The pattern object for an imported id, in the shape of the built-in
 * catalog ({ id, category, lineFamilies }), or undefined when unknown.
 * A drawing scale in the id ("@D") always applies, so a shape keeps its
 * size when the pattern is later switched between paper and real size; an
 * id without one is drawn at paper size, or at DEFAULT_MODEL_SCALE for a
 * real-size pattern.
 */
export function getImportedHatchPattern(id) {
  if (!isImportedHatchId(id)) return undefined;
  const hit = _resolved.get(id);
  if (hit) return hit;
  const parts = splitImportedHatchId(id);
  const e = _entries.get(parts.key);
  if (!e) return undefined;
  const scale = parts.scale != null ? parts.scale : (e.kind === 'model' ? DEFAULT_MODEL_SCALE : 1);
  const { families } = patToLineFamilies(parsedFromEntry(e), 1 / scale);
  const pattern = {
    id,
    category: IMPORTED_HATCH_CATEGORY,
    name: e.name,
    description: e.description,
    kind: e.kind,
    drawingScale: parts.scale != null || e.kind === 'model' ? scale : null,
    lineFamilies: families,
  };
  _resolved.set(id, pattern);
  return pattern;
}

/** Line families for an imported id (PDF writer), or null when unknown. */
export function getImportedHatchFamilies(id) {
  const p = getImportedHatchPattern(id);
  return p ? p.lineFamilies : null;
}

/**
 * Pattern scale that makes a swatch of this pattern readable: the widest
 * line spacing about `targetPx` swatch pixels.
 */
export function importedSwatchScale(id, targetPx = 10) {
  const p = getImportedHatchPattern(id);
  if (!p || !p.lineFamilies.length) return 0.35;
  let rep = 0;
  for (const f of p.lineFamilies) rep = Math.max(rep, f.deltaY || 0);
  if (!(rep > 0)) return 0.35;
  return Math.min(4, Math.max(0.01, targetPx / rep));
}

/** Label for the picker: the PAT name, plus the drawing scale for real size. */
export function importedHatchLabel(id) {
  const p = getImportedHatchPattern(id);
  const parts = splitImportedHatchId(id);
  if (!p) return parts ? parts.name : String(id || '');
  return p.drawingScale != null ? `${p.name} (1:${p.drawingScale})` : p.name;
}

// ---------------------------------------------------------------------------
// Definition embedded in a saved PDF (OPS_HatchDef), so the hatch can be
// edited again after reopening even where the pattern was never imported.
// ---------------------------------------------------------------------------

/** Compact JSON of the pattern behind an imported id, or null. */
export function importedHatchDefJson(id) {
  const e = getImportedHatchEntry(id);
  if (!e) return null;
  return JSON.stringify({
    v: 1, name: e.name, description: e.description, type: e.type, units: e.units, kind: e.kind,
    families: e.families,
  });
}

/**
 * Register a pattern read from a PDF when the registry does not have that
 * name yet (an imported pattern of the user wins). Never throws.
 * Returns true when it was registered.
 */
export function registerEmbeddedHatchDef(id, json) {
  try {
    if (!isImportedHatchId(id) || typeof json !== 'string' || json.length > 2_000_000) return false;
    const { key } = splitImportedHatchId(id);
    if (_entries.has(key)) return false;
    const d = JSON.parse(json);
    if (!d || keyOf(d.name) !== key) return false;
    const e = {
      name: d.name, description: String(d.description || ''), type: d.type === 'MODEL' || d.type === 'DRAFTING' ? d.type : null,
      units: d.units, kind: d.kind === 'model' ? 'model' : 'paper', source: '',
      families: d.families, embedded: true,
    };
    if (!validEntry(e) || e.families.length > 512) return false;
    _entries.set(key, e);
    changed();
    return true;
  } catch {
    return false;
  }
}

/**
 * The scale-region density factor the canvas applies to hatches (see
 * scale-region.js getRegionScaleFactor), or 1 for an imported pattern: a
 * real-size one already carries its drawing scale in its id, and a paper-size
 * one stays at paper size. The PDF writer applies no region factor at all,
 * so this also keeps screen and saved PDF identical for imported patterns.
 */
export function patRegionFactor(patternId, regionFactor) {
  return isImportedHatchId(patternId) ? 1 : regionFactor;
}

/**
 * Stretch of a dashed PAT line to draw, relative to the line's own origin:
 * from `van` (at or before `tMin`) to `tMax`, where `van` lies a whole number
 * of dash periods from -halfDiag. Both renderers start every line at
 * -halfDiag (+ k periods) and set one dash phase for all lines; a PAT family
 * whose lines are staggered far along themselves (large delta-x) would
 * otherwise miss the area. Returns [van, tot].
 */
export function patGestreeptBereik(tMin, tMax, halfDiag, period) {
  if (!(period > 0) || !Number.isFinite(tMin) || !Number.isFinite(tMax)) return [-halfDiag, halfDiag];
  const k = Math.floor((tMin + halfDiag) / period);
  return [-halfDiag + k * period, tMax];
}
