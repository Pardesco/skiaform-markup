// Imported .pat hatches (Skiaform addition): unit conversion, geometry,
// dash normalisation, the registry, and the PDF appearance path.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalisePatDash, patToLineFamilies, importPatText, getImportedHatchPattern, getImportedHatchFamilies,
  listImportedHatches, removeImportedHatch, clearImportedHatches, setImportedHatchKind, importedHatchId,
  splitImportedHatchId, isImportedHatchId, exportImportedHatches, loadImportedHatches, importedHatchDefJson,
  registerEmbeddedHatchDef, patRegionFactor, importedHatchLabel, onImportedHatchesChanged, DEFAULT_MODEL_SCALE,
  patGestreeptBereik,
} from './pat-hatches.js';
import { getHatchLineFamilies } from '../../pdf/saver/hatch-catalog.js';
import { hatchFillOps } from '../../pdf/saver/appearance-vectors.js';

const PT_PER_MM = 72 / 25.4;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('metric PAT: millimetres become points (1 mm = 72/25.4 pt)', () => {
  const { families } = patToLineFamilies({ units: 'MM', families: [{ angle: 0, x: 0, y: 0, dx: 0, dy: 10, dash: [] }] });
  assert.ok(near(families[0].deltaY, 10 * PT_PER_MM));
  assert.equal(families[0].pat, true);
  assert.equal(families[0].dashPattern, undefined);
});

test('imperial PAT: inches become points (1 in = 72 pt)', () => {
  const { families } = patToLineFamilies({ units: 'INCH', families: [{ angle: 45, x: 0, y: 0, dx: 0, dy: 0.125, dash: [0.25, -0.125] }] });
  assert.ok(near(families[0].deltaY, 9));
  assert.deepEqual(families[0].dashPattern, [18, 9]);
});

test('extra factor: real size at 1:50', () => {
  const { families } = patToLineFamilies({ units: 'MM', families: [{ angle: 0, x: 0, y: 0, dx: 0, dy: 75, dash: [] }] }, 1 / 50);
  assert.ok(near(families[0].deltaY, 1.5 * PT_PER_MM));
});

test('y-up PAT to y-down app: angle, origin and offsets flip', () => {
  const { families: [f] } = patToLineFamilies({ units: 'INCH', families: [{ angle: 30, x: 1, y: 2, dx: 0.5, dy: -0.25, dash: [] }] });
  assert.equal(f.angle, -30);
  assert.ok(near(f.originX, 72) && near(f.originY, -144));
  // dy -0.25 in y-up -> +18 pt perpendicular in y-down, dx unchanged.
  assert.ok(near(f.deltaY, 18) && near(f.deltaX, 36));
  // A positive PAT dy becomes negative after the flip: both offsets negate.
  const { families: [g] } = patToLineFamilies({ units: 'INCH', families: [{ angle: 0, x: 0, y: 0, dx: 0.5, dy: 0.25, dash: [] }] });
  assert.ok(near(g.deltaY, 18) && near(g.deltaX, -36));
});

test('the flipped family draws the mirror image of the PAT lines', () => {
  // Lines of a PAT family in y-up, mirrored, must equal the app family lines.
  const pat = { angle: 63, x: 1.3, y: -0.7, dx: 2.1, dy: 3.4 };
  const { families: [f] } = patToLineFamilies({ units: 'INCH', families: [{ ...pat, dash: [] }] }, 1 / 72);
  const rad = (d) => d * Math.PI / 180;
  // Point on PAT line i at parameter t, mirrored to y-down.
  const patPoint = (i, t) => {
    const c = Math.cos(rad(pat.angle)), s = Math.sin(rad(pat.angle));
    const ox = pat.x + i * (pat.dx * c - pat.dy * s);
    const oy = pat.y + i * (pat.dx * s + pat.dy * c);
    return [ox + t * c, -(oy + t * s)];
  };
  // App family: line j passes through origin + j*(deltaX*d + deltaY*n), d = (cos a, sin a), n = (-sin a, cos a).
  const c = Math.cos(rad(f.angle)), s = Math.sin(rad(f.angle));
  const onAppLine = ([x, y]) => {
    const px = x - f.originX, py = y - f.originY;
    const perp = px * -s + py * c;
    const j = Math.round(perp / f.deltaY);
    return Math.abs(perp - j * f.deltaY) < 1e-9;
  };
  for (const i of [-3, -1, 0, 2, 5]) for (const t of [-4, 0, 7.5]) assert.ok(onAppLine(patPoint(i, t)), `line ${i} t ${t}`);
});

test('dash normalisation: alternating list starting with a dash, phase kept', () => {
  assert.deepEqual(normalisePatDash([]), { solid: true });
  assert.deepEqual(normalisePatDash([3, 2]), { solid: true });
  assert.deepEqual(normalisePatDash([-3, -2]), { invisible: true });
  assert.deepEqual(normalisePatDash([5, -2.5]), { dash: [5, 2.5], offset: 0, dots: false });
  // Gap first: rotate, the PAT start (gap) sits at 2 in the new list.
  assert.deepEqual(normalisePatDash([-3, 2]), { dash: [2, 3], offset: 2, dots: false });
  // Dot among dashes.
  assert.deepEqual(normalisePatDash([0, -1, 2, -1]), { dash: [0, 1, 2, 1], offset: 0, dots: true });
  // Same signs merge, also across the wrap.
  assert.deepEqual(normalisePatDash([1, 1, -2, -1, 3]), { dash: [5, 3], offset: 3, dots: false });
});

test('dash phase reproduces the PAT pattern along the line', () => {
  // Sample "pen down?" at many positions for the PAT list and the normalised
  // list shifted by its offset: they must agree.
  const lists = [[-3, 2], [0.2, -4.3], [1, -0.5, 0, -0.5], [-1, 2, -3, 4], [2, 1, -1, -1, 3, -2]];
  for (const L of lists) {
    const P = L.reduce((s, v) => s + Math.abs(v), 0);
    const patOn = (x) => {
      x = ((x % P) + P) % P;
      for (const v of L) { const len = Math.abs(v); if (x < len) return v >= 0; x -= len; }
      return L[L.length - 1] >= 0;
    };
    const n = normalisePatDash(L);
    const appOn = (x) => {
      x = (((x + n.offset) % P) + P) % P;
      for (let i = 0; i < n.dash.length; i++) { if (x < n.dash[i]) return i % 2 === 0; x -= n.dash[i]; }
      return false;
    };
    for (let k = 0; k < 400; k++) {
      const x = -7 + k * 0.0371 + 1e-4;
      // Skip the exact boundaries.
      assert.equal(appOn(x), patOn(x), `${JSON.stringify(L)} at ${x}`);
    }
  }
});

test('degenerate families (dy = 0, gaps only) are skipped', () => {
  const r = patToLineFamilies({ units: 'MM', families: [
    { angle: 0, x: 0, y: 0, dx: 1, dy: 0, dash: [] },
    { angle: 0, x: 0, y: 0, dx: 0, dy: 1, dash: [-1, -2] },
    { angle: 0, x: 0, y: 0, dx: 0, dy: 1, dash: [] },
  ] });
  assert.equal(r.families.length, 1);
  assert.equal(r.skipped, 2);
});

const SAMPLE = [
  ';%UNITS=MM',
  '*TST_PAPER,Paper pattern',
  '0, 0,0, 0,10',
  '90, 0,0, 10,10, 10,-10',
  '*TST_MODEL,Real-size brick',
  ';%TYPE=MODEL',
  '0, 0,0, 112.5,75',
  '270, 0,-75, -75,112.5, 75,-75',
].join('\r\n');

test('registry: import, ids, labels, replace, kind, remove', () => {
  clearImportedHatches();
  let calls = 0;
  const off = onImportedHatchesChanged(() => calls++);
  const r = importPatText(SAMPLE, { source: 'test.pat' });
  assert.deepEqual(r.added, ['TST_PAPER', 'TST_MODEL']);
  assert.equal(calls, 1);
  assert.deepEqual(listImportedHatches().map((p) => [p.id, p.kind]),
    [['pat:TST_MODEL', 'model'], ['pat:TST_PAPER', 'paper']]);

  // Paper size: 10 mm on paper at hatch scale 100 %.
  const paper = getImportedHatchPattern('pat:TST_PAPER');
  assert.equal(paper.category, 'imported');
  assert.ok(near(paper.lineFamilies[0].deltaY, 10 * PT_PER_MM));
  assert.equal(importedHatchLabel('pat:TST_PAPER'), 'TST_PAPER');

  // Real size: divided by the drawing scale in the id, 1:100 without one.
  const at50 = getImportedHatchPattern('pat:TST_MODEL@50');
  assert.ok(near(at50.lineFamilies[0].deltaY, 1.5 * PT_PER_MM));
  const dflt = getImportedHatchPattern('pat:TST_MODEL');
  assert.ok(near(dflt.lineFamilies[0].deltaY, 75 / DEFAULT_MODEL_SCALE * PT_PER_MM));
  assert.equal(importedHatchLabel('pat:TST_MODEL@50'), 'TST_MODEL (1:50)');

  // The PDF writer sees the same families.
  assert.equal(getHatchLineFamilies('pat:TST_MODEL@50'), getImportedHatchFamilies('pat:TST_MODEL@50'));
  // Unknown imported id: the saver's visible fallback, the renderer nothing.
  assert.equal(getImportedHatchPattern('pat:NOPE'), undefined);
  assert.equal(getHatchLineFamilies('pat:NOPE').length, 1);

  // Re-import replaces by name, case-insensitively.
  const r2 = importPatText('*tst_paper,new\n45,0,0,0,5\n', { units: 'MM' });
  assert.deepEqual(r2.replaced, ['tst_paper']);
  assert.equal(getImportedHatchPattern('pat:TST_PAPER').lineFamilies[0].angle, -45);
  assert.equal(listImportedHatches().length, 2);

  // Switch paper -> real size; an id with a scale keeps it either way.
  assert.equal(setImportedHatchKind('pat:TST_PAPER', 'model'), true);
  assert.equal(listImportedHatches().find((p) => p.name === 'tst_paper').kind, 'model');
  assert.ok(near(getImportedHatchPattern('pat:TST_PAPER').lineFamilies[0].deltaY, 5 / 100 * PT_PER_MM));

  assert.equal(removeImportedHatch('pat:TST_MODEL@50'), true);
  assert.equal(getImportedHatchPattern('pat:TST_MODEL@50'), undefined);
  off();
});

test('ids: prefix, scale suffix, names with @', () => {
  assert.equal(importedHatchId('A'), 'pat:A');
  assert.equal(importedHatchId('A', 48), 'pat:A@48');
  assert.equal(importedHatchId('A', 33.33333), 'pat:A@33.333');
  assert.deepEqual(splitImportedHatchId('pat:A@B@20'), { key: 'A@B', name: 'A@B', scale: 20 });
  assert.deepEqual(splitImportedHatchId('pat:A@x'), { key: 'A@X', name: 'A@x', scale: null });
  assert.equal(isImportedHatchId('brick-running'), false);
  assert.equal(patRegionFactor('pat:A@20', 2), 1);
  assert.equal(patRegionFactor('brick-running', 2), 2);
});

test('persistence: export and load round-trip, invalid entries dropped', () => {
  clearImportedHatches();
  importPatText(SAMPLE, { source: 'test.pat' });
  setImportedHatchKind('TST_PAPER', 'model');
  const saved = JSON.parse(JSON.stringify(exportImportedHatches()));
  clearImportedHatches();
  loadImportedHatches([...saved, { name: 'BAD', units: 'MM', families: [[0, 0, 'x']] }, null, { name: '', families: [] }]);
  assert.deepEqual(listImportedHatches().map((p) => [p.name, p.kind, p.source]),
    [['TST_MODEL', 'model', 'test.pat'], ['TST_PAPER', 'model', 'test.pat']]);
});

test('embedded definition: registers only unknown names, never throws', () => {
  clearImportedHatches();
  importPatText(SAMPLE);
  const def = importedHatchDefJson('pat:TST_MODEL@20');
  assert.ok(def && JSON.parse(def).families.length === 2);
  assert.equal(registerEmbeddedHatchDef('pat:TST_MODEL@20', def), false, 'own import wins');
  clearImportedHatches();
  assert.equal(registerEmbeddedHatchDef('pat:TST_MODEL@20', def), true);
  assert.ok(getImportedHatchPattern('pat:TST_MODEL@20'));
  assert.deepEqual(exportImportedHatches(), [], 'document patterns are not persisted');
  // A stored library load keeps the document pattern.
  loadImportedHatches([]);
  assert.ok(getImportedHatchPattern('pat:TST_MODEL@20'));
  for (const bad of ['{', '{"name":"OTHER"}', 'null', JSON.stringify({ name: 'X', units: 'MM', families: [[1e400]] })]) {
    assert.equal(registerEmbeddedHatchDef('pat:X', bad), false);
  }
  assert.equal(registerEmbeddedHatchDef('brick-running', def), false);
});

test('PDF appearance: PAT dashes with phase, round caps for dots', () => {
  clearImportedHatches();
  importPatText([
    ';%UNITS=INCH',
    '*TST_DOTS,dots and dashes',
    '0, 0,0, 0,0.25, -0.25,0.5,-0.25,0',
  ].join('\n'));
  const ops = hatchFillOps({
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
    holes: null, hatchPattern: 'pat:TST_DOTS', hatchColorRgb: [0, 0, 0], hatchScale: 100, hatchAngle: 0,
    X: (x) => x, Y: (y) => 842 - y,
  });
  // [-0.25, 0.5, -0.25, 0] in -> on 0.5, off 0.25, dot, off 0.25 (starting
  // at the dash): 36 18 0 18 pt.
  const m = /\[([^\]]*)\] ([\d.]+) d\n1 J\n/.exec(ops);
  assert.ok(m, ops.slice(0, 300));
  const dash = m[1].split(' ').map(Number);
  assert.deepEqual(dash, [36, 18, 0, 18]);
  assert.ok(!/ re f|h f\n/.test(ops), 'lines, not a solid fill');
});

test('PDF appearance: an absurdly fine pattern becomes a fill, not megabytes', () => {
  clearImportedHatches();
  importPatText('*TST_FINE\n0,0,0,0,0.001\n', { units: 'MM' });
  const ops = hatchFillOps({
    points: [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 800 }, { x: 0, y: 800 }],
    holes: null, hatchPattern: 'pat:TST_FINE', hatchColorRgb: [0, 0, 0], hatchScale: 100, hatchAngle: 0,
    X: (x) => x, Y: (y) => y,
  });
  assert.ok(ops.length < 2000, `ops ${ops.length} bytes`);
  clearImportedHatches();
});

test('PDF appearance: far-staggered PAT lines still cover the whole area', () => {
  clearImportedHatches();
  // delta-x 3 in = 216 pt per line: line 20 starts 4320 pt along itself.
  importPatText(';%UNITS=INCH\n*TST_STAGGER\n0, 0,0, 3,0.1, 0.05,-0.05\n');
  const ops = hatchFillOps({
    points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 200 }, { x: 0, y: 200 }],
    holes: null, hatchPattern: 'pat:TST_STAGGER', hatchColorRgb: [0, 0, 0], hatchScale: 100, hatchAngle: 0,
    X: (x) => x, Y: (y) => y,
  });
  const lines = [...ops.matchAll(/(-?[\d.]+) (-?[\d.]+) m (-?[\d.]+) (-?[\d.]+) l S/g)].map((m) => m.slice(1).map(Number));
  const inside = lines.filter(([, y1]) => y1 >= 0 && y1 <= 200);
  assert.ok(inside.length >= 25, `${inside.length} lines`);
  for (const [x1, , x2] of inside) assert.ok(Math.min(x1, x2) <= 0 && Math.max(x1, x2) >= 400, `${x1}..${x2}`);
  // Every line starts a whole number of dash periods (7.2 pt) from its origin.
  const m = /\[([^\]]*)\] ([\d.]+) d/.exec(ops);
  assert.deepEqual(m[1].split(' ').map(Number), [3.6, 3.6]);
  clearImportedHatches();
});

test('dashed stretch helper: whole periods from -halfDiag, covers the range', () => {
  const [van, tot] = patGestreeptBereik(1234.5, 1300, 50, 7);
  assert.ok(van <= 1234.5 && van > 1234.5 - 7 && tot === 1300);
  assert.ok(Math.abs(((van + 50) / 7) - Math.round((van + 50) / 7)) < 1e-9);
  assert.deepEqual(patGestreeptBereik(0, 10, 50, 0), [-50, 50]);
});
