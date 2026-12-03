// An imported .pat hatch (Skiaform addition) goes through the real save and
// load path like a built-in one: the appearance holds its lines, the
// pattern id round-trips, and the pattern definition is NOT stored in the PDF
// (paid libraries must not leak); a reader without the import still shows it
// and a re-save keeps the hatch lines.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as mupdf from 'mupdf';
import { PDFDocument, PDFName } from 'pdf-lib';
import { leegBlad, opslaan, laad } from '../rondgang.testhulp.mjs';
import {
  importPatText, clearImportedHatches, getImportedHatchPattern, listImportedHatches,
} from '../../annotations/rendering/pat-hatches.js';

function pixels(bytes) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const page = doc.loadPage(0);
  const pix = page.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
  const data = pix.getPixels().slice(); pix.destroy(); page.destroy(); doc.destroy(); return data;
}

const PAT = [
  ';%UNITS=MM',
  '*TST_BRICK,Brick running bond',
  ';%TYPE=MODEL',
  '270,0,-75,-75,112.5,75,-75',
  '0,0,0,112.5,75',
  '*TST_STIPPLE,Stipple with dots',
  '0,0,0,1,3,0,-2,1,-2',
].join('\r\n');

for (const id of ['pat:TST_BRICK@20', 'pat:TST_STIPPLE']) {
  test(`${id}: save, reopen without the import, save again`, async () => {
    clearImportedHatches();
    importPatText(PAT, { source: 'test.pat' });
    const ann = { id, type: 'filledArea', page: 1, opacity: 1, printable: true,
      points: [{ x: 100, y: 100 }, { x: 340, y: 100 }, { x: 340, y: 250 }, { x: 100, y: 250 }],
      x: 100, y: 100, width: 240, height: 150, color: '#000000', strokeColor: '#000000', fillColor: null,
      lineWidth: 0.4, borderStyle: 'solid', hatchPattern: id, hatchColor: '#000000', hatchScale: 100, hatchAngle: 15 };
    const first = await opslaan(await leegBlad(), [ann]);

    const lib = await PDFDocument.load(first);
    const annot = lib.getPage(0).node.Annots().asArray().map((r) => lib.context.lookup(r))
      .find((d) => d.get(PDFName.of('OPS_HatchPattern')));
    assert.ok(annot, 'hatch keys stored with the annotation');
    assert.equal(annot.get(PDFName.of('OPS_HatchDef')), undefined, 'pattern definition not embedded');

    const before = pixels(first);
    assert.ok(before.filter((c) => c < 200).length > 2000, 'appearance contains hatch ink');

    // A reader that never imported the pattern.
    clearImportedHatches();
    const loaded = (await laad(first)).filter((a) => a.type === 'filledArea');
    assert.equal(loaded.length, 1);
    for (const key of ['hatchPattern', 'hatchScale', 'hatchAngle']) assert.equal(loaded[0][key], ann[key]);
    assert.equal(getImportedHatchPattern(id), undefined, 'nothing registered from the PDF');
    assert.equal(listImportedHatches().length, 0);

    const second = await opslaan(first, loaded);
    assert.deepEqual(pixels(second), before, 'second save preserves the rendered appearance');
    clearImportedHatches();
  });
}
