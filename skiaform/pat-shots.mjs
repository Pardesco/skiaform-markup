#!/usr/bin/env node
// Render check for .pat import (Skiaform addition), without opening a window.
//
//   cd open-pdf-studio
//   node ../skiaform/pat-shots.mjs [--dist <web build>] [--poche <Poche dist>] [--chromium <headless shell exe>]
//
// 1. builds the web version (OPDS_WEB_BUILD=1 vite build) in a temp folder,
//    unless --dist points at one;
// 2. makes an A3 sheet with a 1:20 measuring scale (/VP /Measure) and six
//    labelled cells;
// 3. drives the app in headless Chromium like a user: open the PDF, draw a
//    filled area per cell, open the hatch picker, "Import .pat…" the Poché
//    Revit files (Model + Drafting), pick a pattern per cell;
// 4. saves the PDF (browser download), renders it with MuPDF, and reopens it
//    in a fresh browser profile that never imported anything;
// 5. writes PNGs to skiaform/shots/.
//
// The Poché files are not in this repository: ../poche/dist/Skiaform-Poche-v1.0
// next to the repository, or --poche.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(REPO, 'open-pdf-studio');
const UIT = path.join(REPO, 'skiaform', 'shots');
// Dependencies of the app, resolved from open-pdf-studio/.
const require = createRequire(path.join(APP, 'package.json'));
const { chromium } = require('playwright');
const { PDFDocument, PDFName, PDFString, PDFNumber, StandardFonts, rgb } = require('pdf-lib');
const mupdf = await import(pathToFileURL(require.resolve('mupdf')).href);
const { startServer } = await import(pathToFileURL(path.join(APP, 'scripts', 'gehost-proef.mjs')).href);

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const POCHE = path.resolve(opt('--poche') || path.join(REPO, '..', 'poche', 'dist', 'Skiaform-Poche-v1.0'));
const PAT_FILES = [
  path.join(POCHE, 'Revit', 'Metric', 'SKF_POCHE_REVIT_MODEL_MM.pat'),
  path.join(POCHE, 'Revit', 'Metric', 'SKF_POCHE_REVIT_DRAFTING_MM.pat'),
];
for (const f of PAT_FILES) if (!fs.existsSync(f)) throw new Error(`missing ${f}`);

const SCALE = 20; // 1:20
const PT_PER_MM = 72 / 25.4;
const A3 = [1190.55, 841.89];
// [pattern, title] per cell, 3 x 2.
const CELLS = [
  ['SKF_INS_BATT_90_MM', 'Batt insulation 90 mm (real size)'],
  ['SKF_INS_RIGID_50_MM', 'Rigid insulation 50 mm (real size)'],
  ['SKF_CONC_MM', 'Concrete (paper size)'],
  ['SKF_BRK_RUN_MM', 'Brick, running bond (real size)'],
  ['SKF_CMU_RUN_MM', 'CMU, running bond (real size)'],
  ['SKF_PLY_18_MM', 'Plywood 18 mm (real size)'],
];
const M = 50, GAP = 30, TOP = 90;
const CW = (A3[0] - 2 * M - 2 * GAP) / 3;
const CH = (A3[1] - TOP - M - GAP) / 2;
// Cell rectangles in app coordinates (y down, points).
const cellRect = (i) => ({ x: M + (i % 3) * (CW + GAP), y: TOP + Math.floor(i / 3) * (CH + GAP), w: CW, h: CH });

async function demoPdf() {
  const doc = await PDFDocument.create();
  const p = doc.addPage(A3);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  p.drawText(`Skiaform Poche .pat import check - sheet scale 1:${SCALE}`, { x: M, y: A3[1] - 50, size: 16, font });
  CELLS.forEach(([name, title], i) => {
    const r = cellRect(i);
    p.drawText(`${title} - ${name}`, { x: r.x, y: A3[1] - r.y + 6, size: 9, font, color: rgb(0.2, 0.2, 0.2) });
  });
  // /VP with /Measure over the whole sheet: 1 pt = SCALE * 25.4/72 mm.
  const ctx = doc.context;
  const num = (u, c) => ctx.obj({ Type: 'NumberFormat', U: PDFString.of(u), C: PDFNumber.of(c), D: 100 });
  const meet = ctx.obj({
    Type: 'Measure', Subtype: 'RL', R: PDFString.of(`1:${SCALE}`),
    X: [num('mm', SCALE / PT_PER_MM)], D: [num('mm', 1)], A: [num('sq mm', 1)],
  });
  const vp = ctx.obj({ Type: 'Viewport', BBox: [0, 0, A3[0], A3[1]], Name: PDFString.of(`Sheet 1:${SCALE}`), Measure: meet });
  p.node.set(PDFName.of('VP'), ctx.obj([vp]));
  return doc.save();
}

const pause = (page, ms) => page.waitForTimeout(ms);

async function newPage(browser, origin, dpr = 2) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1500 }, deviceScaleFactor: dpr, locale: 'en-US', colorScheme: 'light', acceptDownloads: true });
  const prefs = JSON.stringify({
    theme: 'light', language: 'en', authorName: 'Reviewer', symbolPaletteVisible: false, propertiesPanelVisible: true,
    enableObjectSnap: false, snapToPdfContent: false,
    filledAreaFillNone: true, filledAreaHatchColor: '#000000', filledAreaStrokeColor: '#000000', filledAreaLineWidth: 0.5,
  });
  await context.addInitScript((pr) => { try { localStorage.setItem('opds:pdfEditorPreferences', pr); } catch { /* none */ } }, prefs);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`  page error: ${String(e.message).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'warning' && /pat import/.test(m.text())) console.warn('  ' + m.text().slice(0, 500)); });
  await page.goto(`${origin}/`, { waitUntil: 'load' });
  await page.waitForSelector('#tool-select', { timeout: 60000 });
  await pause(page, 800);
  return { context, page };
}

async function openPdf(page, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 30000 }),
    page.click('.quick-access-toolbar .quick-access-btn >> nth=0'),
  ]);
  await chooser.setFiles(file);
  await page.waitForFunction(() => { const c = document.querySelector('canvas#pdf-canvas'); return c && c.width > 300; }, null, { timeout: 60000 });
  await pause(page, 1500);
}

const ribbon = async (page, tab) => { await page.click(`.ribbon-tab[data-tab="${tab}"]`); await pause(page, 300); };

async function fitPage(page) {
  await ribbon(page, 'home');
  await page.getByRole('button', { name: /^Fit Page/ }).first().click();
  await pause(page, 1200);
}

/** Screen point of an app-space point (points, y down) on page 1. */
async function onSheet(page, x, y) {
  const r = await page.locator('canvas#pdf-canvas').boundingBox();
  return { x: r.x + (x / A3[0]) * r.width, y: r.y + (y / A3[1]) * r.height };
}

async function click(page, p) {
  await page.mouse.move(p.x, p.y);
  await pause(page, 50);
  await page.mouse.click(p.x, p.y);
  await pause(page, 150);
}

async function openPicker(page) {
  const section = page.locator('#prop-hatch-pattern-section');
  await section.waitFor({ timeout: 10000 });
  const btn = section.locator('.property-group button').first();
  if (!(await btn.isVisible().catch(() => false))) {
    await section.locator('.collapsible-header, .section-header, [class*="header"]').first().click().catch(() => {});
    await pause(page, 300);
  }
  // The dropdown opens below the button: bring the section to the top first.
  await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(page, 300);
  await btn.click();
  await page.waitForSelector('.hatch-pattern-portal-dropdown', { timeout: 5000 });
  await pause(page, 300);
}

/** Screenshot of the open picker with its button. */
async function pickerShot(page, name) {
  const d = await page.locator('.hatch-pattern-portal-dropdown').boundingBox();
  const b = await page.locator('#prop-hatch-pattern-section').boundingBox();
  const x = Math.min(d.x, b.x) - 8, y = b.y - 8;
  await shot(page, name, { x, y, width: Math.max(d.x + d.width, b.x + b.width) - x + 8, height: d.y + d.height - y + 8 });
}

async function shot(page, name, clip) {
  const file = path.join(UIT, name);
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  console.log('ok ', path.relative(REPO, file));
}

function renderPdf(bytes, file, dpi = 150) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const page = doc.loadPage(0);
  const pix = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false, true);
  fs.writeFileSync(file, pix.asPNG());
  pix.destroy(); page.destroy(); doc.destroy();
  console.log('ok ', path.relative(REPO, file));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skf-pat-shots-'));
let server, browser;
try {
  let dist = opt('--dist');
  if (!dist) {
    dist = path.join(tmp, 'web');
    console.log('building the web version ...');
    const r = spawnSync(process.execPath, [path.join(APP, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'],
      { cwd: APP, stdio: 'inherit', env: { ...process.env, OPDS_WEB_BUILD: '1' } });
    if (r.status !== 0) throw new Error('vite build failed');
  }
  fs.mkdirSync(UIT, { recursive: true });
  const pdfFile = path.join(tmp, 'pat-check-1-20.pdf');
  fs.writeFileSync(pdfFile, await demoPdf());

  server = await startServer({ '/': path.resolve(dist) });
  // --chromium <exe>: a headless shell other than the one this Playwright pins.
  browser = await chromium.launch({ headless: true, ...(opt('--chromium') ? { executablePath: opt('--chromium') } : {}) });

  // ---- draw and import ---------------------------------------------------
  const { context, page } = await newPage(browser, server.origin);
  await openPdf(page, pdfFile);
  await fitPage(page);
  for (let i = 0; i < CELLS.length; i++) {
    const [name] = CELLS[i];
    const r = cellRect(i);
    await ribbon(page, 'drawing');
    await page.click('#dr-hatch');
    for (const [x, y] of [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]) {
      await click(page, await onSheet(page, x, y));
    }
    // Escape commits the area (Enter currently throws "recordAdd is not a
    // function" in the web build and leaves the points for a second area).
    await page.keyboard.press('Escape');
    await pause(page, 200);
    await ribbon(page, 'drawing');
    await page.click('#dr-select');
    await pause(page, 200);
    // Select the area with a window around its cell.
    const a = await onSheet(page, r.x - 12, r.y - 12);
    const b = await onSheet(page, r.x + r.w + 12, r.y + r.h + 12);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(a.x + ((b.x - a.x) * k) / 8, a.y + ((b.y - a.y) * k) / 8);
    await page.mouse.up();
    await pause(page, 500);
    await openPicker(page);
    if (i === 0) {
      if (process.env.PAT_SHOTS_DEBUG) await page.screenshot({ path: path.join(os.tmpdir(), 'skf-pat-debug-picker.png') });
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 10000 }),
        page.locator('.hatch-pattern-portal-dropdown button', { hasText: 'Import .pat' }).click(),
      ]);
      await chooser.setFiles(PAT_FILES);
      await page.locator('.hatch-pattern-portal-dropdown', { hasText: 'Imported 120 new' }).waitFor({ timeout: 20000 });
      await pause(page, 500);
      await page.locator('.hatch-pattern-portal-dropdown').getByText(name, { exact: true }).scrollIntoViewIfNeeded();
      await pause(page, 300);
      await pickerShot(page, 'pat-picker.png');
    }
    await page.locator('.hatch-pattern-portal-dropdown').getByText(name, { exact: true }).click();
    await pause(page, 500);
  }
  await page.keyboard.press('Escape');
  await click(page, await onSheet(page, A3[0] - 20, 20));
  await pause(page, 800);
  await shot(page, 'pat-app-sheet.png');
  // ---- save ------------------------------------------------------------------
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.keyboard.press('Control+s'),
  ]);
  const savedFile = path.join(tmp, 'saved.pdf');
  await download.saveAs(savedFile);
  const saved = fs.readFileSync(savedFile);
  fs.copyFileSync(savedFile, path.join(UIT, 'pat-saved.pdf'));
  console.log('ok ', path.relative(REPO, path.join(UIT, 'pat-saved.pdf')), `${saved.length} bytes`);
  await context.close();
  renderPdf(saved, path.join(UIT, 'pat-saved-mupdf-150dpi.png'), 150);
  renderPdf(saved, path.join(UIT, 'pat-saved-mupdf-300dpi.png'), 300);

  // ---- reopen in a profile without the import ------------------------------
  // (3x device pixels: the fitted sheet is sharp enough for close-ups)
  const fresh = await newPage(browser, server.origin, 3);
  await openPdf(fresh.page, savedFile);
  await fitPage(fresh.page);
  await click(fresh.page, await onSheet(fresh.page, A3[0] - 20, 20));
  await pause(fresh.page, 800);
  const box = await fresh.page.locator('canvas#pdf-canvas').boundingBox();
  await shot(fresh.page, 'pat-reopened-sheet.png', box);
  for (let i = 0; i < CELLS.length; i++) {
    const r = cellRect(i);
    const a = await onSheet(fresh.page, r.x - 4, r.y - 16);
    const b = await onSheet(fresh.page, r.x + r.w + 4, r.y + r.h + 4);
    await shot(fresh.page, `pat-cell-${i + 1}-${CELLS[i][0]}.png`, { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y });
  }
  // Picker in the fresh profile: the patterns came from the PDF.
  await click(fresh.page, await onSheet(fresh.page, cellRect(3).x + cellRect(3).w / 2, cellRect(3).y));
  await pause(fresh.page, 400);
  await openPicker(fresh.page);
  await pickerShot(fresh.page, 'pat-reopened-picker.png');
  await fresh.context.close();
} finally {
  await browser?.close();
  await server?.sluit();
  fs.rmSync(tmp, { recursive: true, force: true });
}
