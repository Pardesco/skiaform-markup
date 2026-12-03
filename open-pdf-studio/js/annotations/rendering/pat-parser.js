// AutoCAD / Revit .pat hatch-pattern parser (Skiaform addition).
//
// Pure module: no DOM, no app state, so it runs in the app, in the PDF saver
// and in headless Node tests alike.
//
// Format (AutoCAD PAT, Revit flavour):
//   ;%UNITS=MM | INCH        file-level unit header (Revit); may also follow a
//                            pattern header to override that pattern only
//   ;%TYPE=MODEL | DRAFTING  pattern type (Revit puts it right after *NAME)
//   ; anything               comment
//   *NAME, description       pattern header
//   angle, x-origin, y-origin, delta-x, delta-y [, dash-1, dash-2, ...]
//                            one line family; dash > 0 = pen down, < 0 = gap,
//                            0 = dot
//
// The parser never throws on content: malformed lines are skipped with a
// warning, and hard caps keep a hostile or broken file from freezing the app.

export const PAT_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024,    // whole file (characters)
  maxPatterns: 1000,            // patterns per file
  maxFamilies: 512,             // line families per pattern
  maxTotalFamilies: 50000,      // line families per file
  maxDashes: 64,                // dash entries per family
  maxAbsValue: 1e7,             // any number in a family line
  maxNameLength: 128,
  maxDescriptionLength: 256,
  maxWarnings: 200,
});

const UNIT_ALIASES = {
  MM: 'MM', MILLIMETER: 'MM', MILLIMETERS: 'MM', MILLIMETRE: 'MM', MILLIMETRES: 'MM', METRIC: 'MM',
  INCH: 'INCH', INCHES: 'INCH', IN: 'INCH', IMPERIAL: 'INCH',
};

const TYPE_ALIASES = { MODEL: 'MODEL', DRAFTING: 'DRAFTING' };

function normUnits(v) {
  return UNIT_ALIASES[String(v || '').trim().toUpperCase()] || null;
}

function normType(v) {
  return TYPE_ALIASES[String(v || '').trim().toUpperCase()] || null;
}

/**
 * Parse the text of a .pat file.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {object} [opts.limits]  overrides for PAT_LIMITS (tests)
 * @returns {{ patterns: Array<{name:string, description:string,
 *            type:('MODEL'|'DRAFTING'|null), units:('MM'|'INCH'|null),
 *            families: Array<{angle:number,x:number,y:number,dx:number,dy:number,dash:number[]}>,
 *            line:number}>,
 *            units: ('MM'|'INCH'|null), warnings: string[], truncated: boolean }}
 */
export function parsePat(text, opts = {}) {
  const L = { ...PAT_LIMITS, ...(opts.limits || {}) };
  const patterns = [];
  const warnings = [];
  let truncated = false;
  const warn = (msg) => {
    if (warnings.length < L.maxWarnings) warnings.push(msg);
    else if (warnings.length === L.maxWarnings) warnings.push('... more warnings omitted');
  };

  if (typeof text !== 'string') {
    warn('Not a text file.');
    return { patterns, units: null, warnings, truncated };
  }
  if (text.length > L.maxBytes) {
    warn(`File is larger than ${Math.round(L.maxBytes / 1024 / 1024)} MB; only the first part was read.`);
    text = text.slice(0, L.maxBytes);
    truncated = true;
  }
  // Byte-order mark and the DOS end-of-file marker some old files carry.
  text = text.replace(/^﻿/, '').replace(/\u001A[\s\S]*$/, '');

  let fileUnits = null;   // ;%UNITS before the first pattern (or between patterns)
  let pendingType = null; // ;%TYPE seen before a pattern header
  let current = null;
  let totalFamilies = 0;
  let skippingPattern = false; // current pattern hit a cap: ignore its family lines quietly

  const finish = () => {
    if (!current) return;
    if (current.families.length === 0) {
      warn(`Line ${current.line}: pattern "${current.name}" has no line families; skipped.`);
    } else {
      patterns.push(current);
    }
    current = null;
  };

  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (!raw) continue;

    if (raw.startsWith(';')) {
      const m = /^;\s*%\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(raw);
      if (m) {
        const key = m[1].toUpperCase();
        if (key === 'UNITS') {
          const u = normUnits(m[2]);
          if (!u) warn(`Line ${lineNo}: unknown units "${m[2]}"; ignored.`);
          else if (current && current.families.length === 0) current.units = u;
          else fileUnits = u;
        } else if (key === 'TYPE') {
          const t = normType(m[2]);
          if (!t) warn(`Line ${lineNo}: unknown pattern type "${m[2]}"; ignored.`);
          else if (current && current.families.length === 0) current.type = t;
          else pendingType = t;
        }
        // %VERSION and other directives carry nothing we need.
      }
      continue;
    }

    if (raw.startsWith('*')) {
      finish();
      skippingPattern = false;
      if (patterns.length >= L.maxPatterns) {
        warn(`More than ${L.maxPatterns} patterns; the rest of the file was not read.`);
        truncated = true;
        break;
      }
      const body = raw.slice(1);
      const comma = body.indexOf(',');
      let name = (comma >= 0 ? body.slice(0, comma) : body).trim();
      let description = comma >= 0 ? body.slice(comma + 1).trim() : '';
      // A trailing comment on the header line is not part of the description.
      const semi = description.indexOf(';');
      if (semi >= 0) description = description.slice(0, semi).trim();
      if (!name) {
        warn(`Line ${lineNo}: pattern header without a name; pattern skipped.`);
        skippingPattern = true;
        continue;
      }
      // Control characters never belong in a name.
      name = name.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, L.maxNameLength);
      description = description.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, L.maxDescriptionLength);
      current = { name, description, type: pendingType, units: fileUnits, families: [], line: lineNo };
      pendingType = null;
      continue;
    }

    // A family line.
    if (!current) {
      if (!skippingPattern) warn(`Line ${lineNo}: line family outside a pattern; skipped.`);
      continue;
    }
    if (skippingPattern) continue;
    const dataPart = raw.split(';')[0];
    const parts = dataPart.split(',').map((s) => s.trim());
    // Tolerate one trailing comma ("0,0,0,0,3,").
    if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    const nums = parts.map((s) => (s === '' ? NaN : Number(s)));
    if (nums.length < 5) {
      warn(`Line ${lineNo}: "${raw.slice(0, 60)}" needs at least 5 numbers (angle, x, y, delta-x, delta-y); skipped.`);
      continue;
    }
    if (nums.some((n) => !Number.isFinite(n))) {
      warn(`Line ${lineNo}: "${raw.slice(0, 60)}" is not a list of numbers; skipped.`);
      continue;
    }
    if (nums.some((n) => Math.abs(n) > L.maxAbsValue)) {
      warn(`Line ${lineNo}: value out of range; skipped.`);
      continue;
    }
    let dash = nums.slice(5);
    if (dash.length > L.maxDashes) {
      warn(`Line ${lineNo}: more than ${L.maxDashes} dash entries; extra entries dropped.`);
      dash = dash.slice(0, L.maxDashes);
    }
    if (current.families.length >= L.maxFamilies) {
      warn(`Pattern "${current.name}": more than ${L.maxFamilies} line families; the rest were dropped.`);
      skippingPattern = true;
      continue;
    }
    if (totalFamilies >= L.maxTotalFamilies) {
      warn(`More than ${L.maxTotalFamilies} line families in the file; the rest of the file was not read.`);
      truncated = true;
      break;
    }
    const [angle, x, y, dx, dy] = nums;
    current.families.push({ angle, x, y, dx, dy, dash });
    totalFamilies++;
  }
  finish();

  return { patterns, units: fileUnits, warnings, truncated };
}

/**
 * Units of a file without a ;%UNITS header, guessed from its file name:
 * AutoCAD's acadiso.pat and most metric libraries say so in the name.
 * Returns 'MM', 'INCH' or null (unknown).
 */
export function guessPatUnitsFromFileName(fileName) {
  const n = String(fileName || '').toLowerCase().replace(/\\/g, '/').split('/').pop() || '';
  if (/(^|[^a-z])(iso|mm|metric|metrisch)([^a-z]|$)/.test(n) || n.startsWith('acadiso')) return 'MM';
  if (/(^|[^a-z])(in|inch|inches|imperial|ansi)([^a-z]|$)/.test(n) || n === 'acad.pat') return 'INCH';
  return null;
}
