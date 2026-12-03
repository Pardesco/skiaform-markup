// .pat parser (Skiaform addition): AutoCAD / Revit hatch-pattern files.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePat, guessPatUnitsFromFileName, PAT_LIMITS } from './pat-parser.js';

test('header, description and line families', () => {
  const r = parsePat('*ANSI31, ANSI Iron, Brick, Stone masonry\n45, 0,0, 0,3.175\n');
  assert.equal(r.patterns.length, 1);
  const p = r.patterns[0];
  assert.equal(p.name, 'ANSI31');
  assert.equal(p.description, 'ANSI Iron, Brick, Stone masonry');
  assert.deepEqual(p.families, [{ angle: 45, x: 0, y: 0, dx: 0, dy: 3.175, dash: [] }]);
  assert.deepEqual(r.warnings, []);
});

test('dashes, gaps and dots keep their sign', () => {
  const r = parsePat('*X\n0, 1,2, 3,4, 5,-2.5,0,-1\n');
  assert.deepEqual(r.patterns[0].families[0].dash, [5, -2.5, 0, -1]);
});

test('comments, blank lines, CRLF and a header without description', () => {
  const txt = '; a comment\r\n\r\n*ONE\r\n;inside\r\n0,0,0,0,1\r\n\r\n*TWO,second\r\n90,0,0,0,2\r\n';
  const r = parsePat(txt);
  assert.deepEqual(r.patterns.map((p) => [p.name, p.description, p.families.length]), [['ONE', '', 1], ['TWO', 'second', 1]]);
  assert.deepEqual(r.warnings, []);
});

test('lone CR line ends and a BOM', () => {
  const r = parsePat('\uFEFF*A,a\r0,0,0,0,1\r*B,b\r0,0,0,0,2');
  assert.equal(r.patterns.length, 2);
  assert.equal(r.patterns[0].name, 'A');
});

test('Revit headers: ;%UNITS for the file, ;%TYPE per pattern', () => {
  const txt = [
    ';%VERSION=3.0', ';%UNITS=MM', '', '*M,model', ';%TYPE=MODEL', '0,0,0,0,100',
    '*D,drafting', ';%TYPE=DRAFTING', '0,0,0,0,2', '*N,untyped', '0,0,0,0,3',
  ].join('\n');
  const r = parsePat(txt);
  assert.equal(r.units, 'MM');
  assert.deepEqual(r.patterns.map((p) => [p.name, p.type, p.units]),
    [['M', 'MODEL', 'MM'], ['D', 'DRAFTING', 'MM'], ['N', null, 'MM']]);
});

test(';%TYPE before a header applies to that pattern; INCH units', () => {
  const r = parsePat(';%UNITS=INCH\n;%TYPE=MODEL\n*A\n0,0,0,0,1\n*B\n0,0,0,0,1\n');
  assert.deepEqual(r.patterns.map((p) => [p.type, p.units]), [['MODEL', 'INCH'], [null, 'INCH']]);
});

test('no ;%UNITS: units stay unknown', () => {
  const r = parsePat('*A\n0,0,0,0,1\n');
  assert.equal(r.units, null);
  assert.equal(r.patterns[0].units, null);
});

test('malformed lines are skipped with a warning, never thrown', () => {
  const txt = [
    'garbage before any pattern',
    '*OK,fine',
    '0,0,0,0,1',
    '0,0,0',            // too few numbers
    'a,b,c,d,e',        // not numbers
    '0,0,0,0,1e99',     // out of range
    '0,,0,0,1',         // empty field
    '45,0,0,0,2, ; trailing comma and comment',
    '*,no name',
    '0,0,0,0,1',        // belongs to the nameless pattern: skipped quietly
    '*EMPTY,nothing',
  ].join('\n');
  const r = parsePat(txt);
  assert.deepEqual(r.patterns.map((p) => [p.name, p.families.length]), [['OK', 2]]);
  assert.deepEqual(r.patterns[0].families[1], { angle: 45, x: 0, y: 0, dx: 0, dy: 2, dash: [] });
  assert.equal(r.warnings.length, 7, r.warnings.join('\n'));
  assert.ok(r.warnings.some((w) => /EMPTY/.test(w)));
});

test('caps: patterns per file, families per pattern, dashes per family', () => {
  const many = Array.from({ length: 12 }, (_, i) => `*P${i}\n0,0,0,0,1`).join('\n');
  const r1 = parsePat(many, { limits: { maxPatterns: 5 } });
  assert.equal(r1.patterns.length, 5);
  assert.equal(r1.truncated, true);

  const fams = '*BIG\n' + Array.from({ length: 30 }, () => '0,0,0,0,1').join('\n') + '\n*NEXT\n0,0,0,0,1';
  const r2 = parsePat(fams, { limits: { maxFamilies: 10 } });
  assert.deepEqual(r2.patterns.map((p) => [p.name, p.families.length]), [['BIG', 10], ['NEXT', 1]]);
  assert.equal(r2.warnings.length, 1);

  const dashes = '*D\n0,0,0,0,1,' + Array.from({ length: 100 }, (_, i) => (i % 2 ? -1 : 1)).join(',');
  const r3 = parsePat(dashes);
  assert.equal(r3.patterns[0].families[0].dash.length, PAT_LIMITS.maxDashes);
});

test('a file over the size cap is cut, not refused', () => {
  const r = parsePat('*A\n0,0,0,0,1\n' + ';x\n'.repeat(100), { limits: { maxBytes: 20 } });
  assert.equal(r.truncated, true);
  assert.equal(r.patterns.length, 1);
});

test('non-text input and random bytes never throw', () => {
  assert.deepEqual(parsePat(null).patterns, []);
  assert.deepEqual(parsePat(undefined).patterns, []);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const alphabet = '*;%,.-0123456789 \n\r\tABCxyz=';
  for (let n = 0; n < 200; n++) {
    let s = '';
    for (let i = 0; i < 400; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    const r = parsePat(s);
    for (const p of r.patterns) {
      assert.ok(p.families.length > 0);
      for (const f of p.families) assert.ok([f.angle, f.x, f.y, f.dx, f.dy, ...f.dash].every(Number.isFinite));
    }
  }
});

test('warnings are capped', () => {
  const r = parsePat('*A\n' + 'x\n'.repeat(1000));
  assert.ok(r.warnings.length <= PAT_LIMITS.maxWarnings + 1);
});

test('units from the file name', () => {
  assert.equal(guessPatUnitsFromFileName('C:\\cad\\acadiso.pat'), 'MM');
  assert.equal(guessPatUnitsFromFileName('acad.pat'), 'INCH');
  assert.equal(guessPatUnitsFromFileName('SKF_POCHE_ALL_MM.pat'), 'MM');
  assert.equal(guessPatUnitsFromFileName('SKF_BRK_RUN_IN.pat'), 'INCH');
  assert.equal(guessPatUnitsFromFileName('SKF_POCHE_ALL_INCH.pat'), 'INCH');
  assert.equal(guessPatUnitsFromFileName('brick.pat'), null);
});
