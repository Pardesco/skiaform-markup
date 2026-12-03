// Every .pat file of the Skiaform Poché library parses without a warning,
// with the line-family counts of the source and of the catalogue (Skiaform
// addition). The library is not part of this repository: the test looks for
// it next to the repository (../poche/dist/Skiaform-Poche-v1.0, or the folder
// in POCHE_DIST) and is skipped when it is not there.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePat } from './pat-parser.js';
import { patToLineFamilies, importPatText, clearImportedHatches, listImportedHatches, getImportedHatchPattern } from './pat-hatches.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DIST = process.env.POCHE_DIST || path.resolve(repo, '..', 'poche', 'dist', 'Skiaform-Poche-v1.0');
const present = fs.existsSync(path.join(DIST, 'Docs', 'patterns.json'));
const skip = present ? false : `Poché library not found at ${DIST}`;

function patFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...patFiles(p));
    else if (e.name.toLowerCase().endsWith('.pat')) out.push(p);
  }
  return out.sort();
}

// Family lines per pattern, counted independently of the parser: every line
// that starts with a number, under the last *NAME header.
function countFamilies(text) {
  const counts = new Map();
  let name = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('*')) { name = line.slice(1).split(',')[0].trim(); counts.set(name, 0); }
    else if (name && /^[-+.\d]/.test(line)) counts.set(name, counts.get(name) + 1);
  }
  return counts;
}

test('every Poché .pat file parses cleanly with the source family counts', { skip }, () => {
  const files = patFiles(DIST);
  const catalogue = JSON.parse(fs.readFileSync(path.join(DIST, 'Docs', 'patterns.json'), 'utf8'));
  const famByName = new Map(catalogue.map((c) => [c.name, c]));
  assert.equal(catalogue.length, 240);
  assert.ok(files.length >= 480, `only ${files.length} .pat files`);

  const seen = new Set();
  let defs = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const r = parsePat(text);
    const rel = path.relative(DIST, file);
    assert.deepEqual(r.warnings, [], rel);
    assert.equal(r.truncated, false, rel);
    const src = countFamilies(text);
    assert.equal(r.patterns.length, src.size, `${rel}: pattern count`);
    for (const p of r.patterns) {
      defs++;
      seen.add(p.name);
      assert.equal(p.families.length, src.get(p.name), `${rel} ${p.name}: families vs source`);
      const c = famByName.get(p.name);
      assert.ok(c, `${rel}: ${p.name} not in patterns.json`);
      assert.equal(p.families.length, c.families, `${rel} ${p.name}: families vs catalogue`);
      assert.equal(p.units, c.units === 'mm' ? 'MM' : 'INCH', `${rel} ${p.name}: units`);
      if (rel.startsWith('Revit')) assert.equal(p.type, c.revit, `${rel} ${p.name}: type`);
      // Every family converts to something drawable.
      const { families, skipped } = patToLineFamilies(p);
      assert.equal(skipped, 0, `${rel} ${p.name}: skipped families`);
      assert.equal(families.length, p.families.length);
      for (const f of families) {
        assert.ok(f.deltaY > 0 && [f.angle, f.originX, f.originY, f.deltaX].every(Number.isFinite), `${p.name}`);
      }
    }
  }
  assert.deepEqual([...seen].sort(), catalogue.map((c) => c.name).sort(), 'every catalogue pattern appears');
  assert.ok(defs >= 960, `${defs} definitions`);
});

test('importing the combined Revit files gives 120 metric patterns with their types', { skip }, () => {
  clearImportedHatches();
  for (const f of ['Revit/Metric/SKF_POCHE_REVIT_MODEL_MM.pat', 'Revit/Metric/SKF_POCHE_REVIT_DRAFTING_MM.pat']) {
    const r = importPatText(fs.readFileSync(path.join(DIST, f), 'utf8'), { source: path.basename(f) });
    assert.deepEqual(r.warnings, []);
  }
  const list = listImportedHatches();
  assert.equal(list.length, 120);
  assert.equal(list.filter((p) => p.kind === 'model').length, 80);
  // Brick running bond, real size at 1:50: courses 75 mm -> 1.5 mm on paper.
  const brick = getImportedHatchPattern('pat:SKF_BRK_RUN_MM@50');
  const course = brick.lineFamilies.find((f) => f.angle === 0);
  assert.ok(Math.abs(course.deltaY - 1.5 * 72 / 25.4) < 1e-9);
  // Concrete symbol at paper size: repeat 15 mm.
  const conc = getImportedHatchPattern('pat:SKF_CONC_MM');
  assert.ok(Math.abs(conc.lineFamilies[0].deltaY - 15 * 72 / 25.4) < 1e-9);
  clearImportedHatches();
});
