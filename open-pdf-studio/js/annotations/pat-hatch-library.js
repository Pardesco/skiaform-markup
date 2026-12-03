// App binding of imported .pat hatch patterns (Skiaform addition): the file
// dialog, persistence and the drawing scale for real-size patterns.
//
// Storage follows the stamp templates (#629): Tauri keeps a catalog file next
// to preferences.json, the browser build keeps the app's local storage.
// The registry itself (rendering/pat-hatches.js) is pure.

import { isTauri, openFileDialog, readBinaryFile, saveCatalogFile, loadCatalogFile } from '../core/platform.js';
import { leesOpslag, schrijfOpslag } from '../core/opslag.js';
import { getActiveDocument } from '../core/state.js';
import { findMeasureScale } from './measurement.js';
import { redrawAnnotations } from './rendering.js';
import { guessPatUnitsFromFileName, PAT_LIMITS } from './rendering/pat-parser.js';
import {
  importPatText, loadImportedHatches, exportImportedHatches, removeImportedHatch,
  setImportedHatchKind, getImportedHatchEntry, importedHatchId, onImportedHatchesChanged,
  DEFAULT_MODEL_SCALE,
} from './rendering/pat-hatches.js';

const CATALOG_ID = 'pat-hatches';
const STORAGE_NAME = 'patHatches';

let _loading = null;
let _redraw = null;

async function save() {
  const data = { version: 1, patterns: exportImportedHatches() };
  try {
    if (isTauri()) await saveCatalogFile(CATALOG_ID, data);
    else schrijfOpslag(STORAGE_NAME, JSON.stringify(data));
  } catch (e) {
    console.warn('Imported hatch patterns not saved:', e);
  }
}

/** Load the stored patterns once at start; later calls wait for the same load. */
export function loadPatHatchLibrary() {
  if (!_loading) {
    _loading = (async () => {
      try {
        let data = null;
        if (isTauri()) data = await loadCatalogFile(CATALOG_ID);
        else {
          const raw = leesOpslag(STORAGE_NAME);
          data = raw ? JSON.parse(raw) : null;
        }
        if (data && Array.isArray(data.patterns)) loadImportedHatches(data.patterns);
      } catch (e) {
        console.warn('Imported hatch patterns not loaded:', e);
      }
      // Shapes that use an imported pattern were drawn before it was known.
      onImportedHatchesChanged(() => scheduleRedraw());
      scheduleRedraw();
    })();
  }
  return _loading;
}

function scheduleRedraw() {
  if (_redraw) return;
  _redraw = setTimeout(() => {
    _redraw = null;
    try { redrawAnnotations(); } catch { /* no document open */ }
  }, 0);
}

function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Old .pat files are often Windows-1252.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * Ask for one or more .pat files and import every pattern in them.
 * @returns {Promise<{added:string[], replaced:string[], warnings:string[], files:number}|null>}
 *          null when the dialog was cancelled
 */
export async function importPatFiles() {
  await loadPatHatchLibrary();
  const picked = await openFileDialog(['pat'], { multiple: true });
  const paths = Array.isArray(picked) ? picked : (picked ? [picked] : []);
  if (paths.length === 0) return null;
  const out = { added: [], replaced: [], warnings: [], files: 0 };
  for (const path of paths) {
    const name = String(path).replace(/\\/g, '/').split('/').pop();
    try {
      const bytes = await readBinaryFile(path);
      if (!bytes) { out.warnings.push(`${name}: could not be read.`); continue; }
      if (bytes.length > PAT_LIMITS.maxBytes) {
        out.warnings.push(`${name}: larger than ${Math.round(PAT_LIMITS.maxBytes / 1024 / 1024)} MB; not imported.`);
        continue;
      }
      const res = importPatText(decodeText(bytes), { source: name, units: guessPatUnitsFromFileName(name) || 'MM' });
      out.files++;
      out.added.push(...res.added);
      out.replaced.push(...res.replaced);
      out.warnings.push(...res.warnings.map((w) => `${name}: ${w}`));
      if (res.added.length + res.replaced.length === 0 && res.warnings.length === 0) {
        out.warnings.push(`${name}: no hatch patterns found.`);
      }
    } catch (e) {
      out.warnings.push(`${name}: ${e?.message || e}`);
    }
  }
  if (out.added.length || out.replaced.length) await save();
  return out;
}

export async function removePatHatch(id) {
  if (removeImportedHatch(id)) await save();
}

export async function setPatHatchKind(id, kind) {
  if (setImportedHatchKind(id, kind)) await save();
}

const MM_PER_UNIT = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * Drawing scale denominator D (1:D) at an annotation, or on the current page
 * when there is none: the measuring scale (scale region, scale bar, page or
 * document scale). Null when no scale is set.
 */
export function drawingScaleAt(annotation) {
  const doc = getActiveDocument();
  const page = annotation?.page ?? doc?.currentPage;
  let x, y;
  if (annotation) {
    const p = annotation.points?.[0];
    if (p) { x = p.x; y = p.y; }
    else if (annotation.x != null) { x = annotation.x + (annotation.width || 0) / 2; y = annotation.y + (annotation.height || 0) / 2; }
  }
  let s = null;
  try { s = findMeasureScale(page, x, y); } catch { s = null; }
  const mmPer = MM_PER_UNIT[s?.unit || 'mm'];
  if (!s || !(s.pixelsPerUnit > 0) || !mmPer) return null;
  // Page points per real millimetre -> 1:D.
  const d = (72 / 25.4) / (s.pixelsPerUnit / mmPer);
  if (!Number.isFinite(d) || d <= 0 || d > 1e6) return null;
  // 1:50 and 1/4" = 1'-0" (1:48) come out as round numbers; keep it tidy.
  return Math.abs(d - Math.round(d)) < 0.01 ? Math.round(d) : Math.round(d * 100) / 100;
}

/**
 * The id to store on an annotation when the user picks an imported pattern:
 * a real-size pattern gets the drawing scale at that annotation (1:100 when
 * no scale is set).
 */
export function patHatchIdForAnnotation(id, annotation) {
  const e = getImportedHatchEntry(id);
  if (!e) return id;
  if (e.kind !== 'model') return importedHatchId(e.name);
  return importedHatchId(e.name, drawingScaleAt(annotation) || DEFAULT_MODEL_SCALE);
}
