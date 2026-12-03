#!/usr/bin/env node
// Applies the Skiaform Markup branding on top of an Open PDF Studio checkout.
// Idempotent: run it after every upstream merge.  node skiaform/apply-brand.mjs
//   --check   only report user-visible upstream-name leftovers, change nothing
//
// LGPL duties this keeps: licence files and copyright notices stay untouched,
// the About dialog credits Open PDF Studio / OpenAEC Foundation, and the
// updater points at our own key and releases.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP = path.join(ROOT, 'open-pdf-studio');
const B = JSON.parse(fs.readFileSync(path.join(HERE, 'brand.json'), 'utf8'));
const CHECK = process.argv.includes('--check');
const UP = B.upstreamName; // "Open PDF Studio"
const REPO_URL = `https://github.com/${B.repo}`;
let changed = 0;

function edit(rel, fn) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) { console.warn(`  skip (missing): ${rel}`); return; }
  const before = fs.readFileSync(file, 'utf8');
  // Work on LF text; a CRLF checkout keeps its CRLF.
  const crlf = before.includes('\r\n');
  const out = fn(crlf ? before.replace(/\r\n/g, '\n') : before);
  const after = crlf ? out.replace(/\r?\n/g, '\r\n') : out;
  if (after !== before) {
    if (!CHECK) fs.writeFileSync(file, after);
    changed++;
    console.log(`  ${CHECK ? 'would change' : 'changed'}: ${rel}`);
  }
}
const swapName = (s) => s.split(UP).join(B.productName);
const BIN = B.binaryName; // shipped executable, without .exe
const P = B.printer;

// Upstream identity tokens -> ours. Order matters only where one token
// contains another (none do today).
const ID = [
  ['Open PDF Printer', P.name],
  ['OpenPDFPrinter', P.dir],
  ['OpenPDFStudio', B.dataDir],
  [UP, B.productName],
  ['open-pdf-studio.exe', `${BIN}.exe`],
];
const swapAll = (s, pairs) => pairs.reduce((a, [f, t]) => a.split(f).join(t), s);
// Swap only in lines that are not comments, so upstream comments (and merge
// conflicts in them) stay untouched. `comment` = regex for a comment line.
const COMMENT_RS = /^\s*\/\//;
const COMMENT_JS = /^\s*(\/\/|\*|\/\*)/;
const COMMENT_NSH = /^\s*;/;
// Credit lines ("Based on Open PDF Studio ...", LGPL) are never swapped.
const swapCode = (s, pairs, comment) =>
  s.split('\n').map((l) => ((comment && comment.test(l)) || l.includes(`Based on ${UP}`) ? l : swapAll(l, pairs))).join('\n');

// 1. Tauri config: identity, window title, file association, updater, deep link.
edit('open-pdf-studio/src-tauri/tauri.conf.json', (s) => {
  let c = JSON.parse(s);
  c.productName = B.productName;
  // Shipped exe skiaform-markup(.exe): tauri build renames cargo's
  // open-pdf-studio binary; the NSIS template and hooks use MAINBINARYNAME.
  if (c.mainBinaryName !== BIN) {
    const { productName, ...rest } = c;
    c = { ...Object.fromEntries(Object.entries({ $schema: c.$schema, productName }).filter(([, v]) => v !== undefined)),
      mainBinaryName: BIN, ...rest };
  }
  c.identifier = B.identifier;
  for (const w of c.app?.windows ?? []) w.title = B.productName;
  for (const fa of c.bundle?.fileAssociations ?? []) fa.name = B.progId;
  c.plugins.updater.endpoints = [`${REPO_URL}/releases/latest/download/latest.json`];
  c.plugins.updater.pubkey = B.updaterPubkey;
  if (c.plugins['deep-link']?.desktop) c.plugins['deep-link'].desktop.schemes = [B.deepLinkScheme];
  c.bundle.publisher = B.company;
  c.bundle.copyright = B.about.copyright;
  return JSON.stringify(c, null, 2) + '\n';
});

// 1b. Per-user (no admin) installer: a config overlay for
//   npx tauri build --bundles nsis --config ../skiaform/tauri.user.conf.json
// Same as upstream's scripts/windows-user-update.mjs configure, without
// rewriting tauri.conf.json: currentUser install mode and its own update feed.
{
  const file = path.join(HERE, 'tauri.user.conf.json');
  const want = JSON.stringify({
    bundle: { windows: { nsis: { installMode: 'currentUser' } } },
    plugins: { updater: { endpoints: [`${REPO_URL}/releases/latest/download/latest-user.json`] } },
  }, null, 2) + '\n';
  const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
  if (have !== want) {
    if (!CHECK) fs.writeFileSync(file, want);
    changed++;
    console.log(`  ${CHECK ? 'would change' : 'changed'}: skiaform/tauri.user.conf.json`);
  }
}

// 2. Translations: product name in every locale; About panel brand fields.
const LOC = path.join(APP, 'js/i18n/locales');
for (const lang of fs.readdirSync(LOC)) {
  for (const f of fs.readdirSync(path.join(LOC, lang))) {
    if (!f.endsWith('.json')) continue;
    const rel = path.relative(ROOT, path.join(LOC, lang, f)).replaceAll('\\', '/');
    edit(rel, (s) => {
      // The .deb names the desktop file after productName ("Skiaform Markup.desktop").
      const xdg = `xdg-mime default \\"${B.productName}.desktop\\"`;
      let out = swapAll(s, [['Open PDF Printer', P.name], [UP, B.productName], ['open-pdf-studio.exe', `${BIN}.exe`]])
        .replaceAll('xdg-mime default openpdfstudio.desktop', xdg)
        .replaceAll('xdg-mime default skiaform-markup.desktop', xdg);
      if (f === 'appMenu.json') {
        const j = JSON.parse(out);
        if (j.aboutPanel) {
          Object.assign(j.aboutPanel, {
            appName: B.productName,
            companyName: B.company,
            companyDescription: B.about.companyDescription,
            copyright: B.about.copyright,
            license: B.about.license,
          });
          if (lang === 'en') j.aboutPanel.tagline = B.about.tagline;
        }
        out = JSON.stringify(j, null, 2) + (s.endsWith('\n') ? '\n' : '');
      }
      return out;
    });
  }
}

// 3. User-visible strings and links in app code.
for (const rel of [
  'open-pdf-studio/index.html',
  'open-pdf-studio/js/solid/MobileApp.jsx',
  'open-pdf-studio/js/core/host-brug.js',
  // window title and update messages
  'open-pdf-studio/js/ui/chrome/tabs.js',
  'open-pdf-studio/js/ui/chrome/updater.js',
  // Creator/Producer metadata written into files users send on
  'open-pdf-studio/js/annotations/opmerkingen-rapport.js',
  'open-pdf-studio/js/annotations/tool-sets.js',
  'open-pdf-studio/js/compare/change-report.js',
  'open-pdf-studio/js/bcf/bcf-export.js',
  'open-pdf-studio/js/pdf/ifcx-document.js',
  'open-pdf-studio/js/pdf/office-files.js',
  'open-pdf-studio/js/pdf/pdfa/conversie.js',
  'open-pdf-studio/js/pdf/pdfx-enrich.js',
  // tests that assert the product name
  'open-pdf-studio/js/pdf/pdfa/pdfa.test.mjs',
  'open-pdf-studio/js/i18n/verkenner-miniaturen-i18n.test.mjs',
]) edit(rel, swapName);

edit('open-pdf-studio/js/solid/components/dialogs/AboutDialog.jsx', (s) => swapName(s)
  .replace("openExtern('https://open-aec.com/')", `openExtern('${B.website}')`)
  .replace(`openExtern('https://github.com/${B.upstreamRepo}')`, `openExtern('${REPO_URL}')`)
  .replace("openExtern('mailto:maarten@open-aec.com')", `openExtern('mailto:${B.contactEmail}')`));

// Feedback must reach Skiaform, never upstream's feedback service.
edit('open-pdf-studio/js/solid/components/dialogs/FeedbackDialog.jsx', (s) => s
  .replace(/const API_URL = '[^']*';/, `const API_URL = '${B.feedbackUrl}';`)
  .replace("const APP_ID = 'open-pdf-studio';", "const APP_ID = 'skiaform-markup';"));

edit('open-pdf-studio/js/core/draagbaar.js', (s) =>
  s.replace(`https://github.com/${B.upstreamRepo}/releases/latest`, `${REPO_URL}/releases/latest`));
edit('open-pdf-studio/js/help/previous-version.js', (s) =>
  s.replace(`https://api.github.com/repos/${B.upstreamRepo}/releases`, `https://api.github.com/repos/${B.repo}/releases`));

// 4. Windows installer: ProgID, licence link, artwork text.
edit('open-pdf-studio/src-tauri/nsis/hooks.nsh', (s) =>
  swapCode(s.replaceAll('OpenPDFStudio.', B.progId.replace(/pdf$/, '')), [['Open PDF Printer', P.name]], COMMENT_NSH));
edit('open-pdf-studio/src-tauri/nsis/strings.nsh', (s) => swapCode(s, [['Open PDF Printer', P.name]], COMMENT_NSH));
const TI = B.theme.installer;
edit('open-pdf-studio/src-tauri/nsis/ui.nsh', (s) => s
  .replace(/!define OPDS_LICENSE_URL ".*"/, `!define OPDS_LICENSE_URL "${REPO_URL}/blob/main/LICENSE.md"`)
  .replace(/!define OPDS_COLOR_DARK "[0-9A-Fa-f]{6}"/, `!define OPDS_COLOR_DARK "${TI.dark}"`)
  .replace(/!define OPDS_COLOR_ACCENT "[0-9A-Fa-f]{6}"/, `!define OPDS_COLOR_ACCENT "${TI.accent}"`)
  .replace(/!define OPDS_COLOR_LINK "[0-9A-Fa-f]{6}"/, `!define OPDS_COLOR_LINK "${TI.link}"`));
const pyRgb = (hex) => `(${hex.match(/../g).map((h) => `0x${h.toUpperCase()}`).join(', ')})`;
edit('open-pdf-studio/src-tauri/nsis/art/generate-art.py', (s) => s
  .replace(`PRODUCT = "${UP}"`, `PRODUCT = "${B.productName}"`)
  .replace('tag = "OpenAEC Foundation"', `tag = "${B.company}"`)
  .replace(/^DARK = \([^)]*\)/m, `DARK = ${pyRgb(TI.dark)}`)
  .replace(/^ACCENT = \([^)]*\)/m, `ACCENT = ${pyRgb(TI.accent)}`));

// 4b. App identity in the Rust backend, installer scripts and helpers:
// AppData folders (SkiaformMarkup\plugins, catalogs, tessdata, logs, recovery),
// the virtual printer ("Skiaform PDF Printer", spool dir, forms registry key),
// the exe name, and user-visible messages. An upstream install keeps its own.
// Its printer "Open PDF Printer" and older "Open PDF Studio" are never touched:
// our "legacy" printer name becomes the product name (no such printer exists).
const RS = 'open-pdf-studio/src-tauri/src/';
for (const f of ['lib.rs', 'standaard_app.rs', 'print_formulieren.rs', 'print_windows.rs', 'print_lijst.rs',
  'draagbaar.rs', 'ocr.rs', 'ocr_talen.rs', 'ocr_talen_app.rs', 'verkenner_miniaturen.rs', 'crashlog.rs',
  'accounts.rs', 'herstel.rs', 'extensie_catalogus.rs', 'extensie_installatie.rs', 'instantie.rs', 'cups_ipp.rs',
  'mcp_server.rs', 'logboek.rs', 'main.rs', 'openaec_omgeving.rs']) {
  edit(RS + f, (s) => {
    let out = swapCode(s, ID, COMMENT_RS);
    if (f === 'standaard_app.rs') {
      // Detect OUR ProgID / .desktop ids, never an upstream install's.
      out = swapCode(out, [['openpdfstudio', B.progId.replace(/\.pdf$/, '').toLowerCase()],
        ['org.openaec.OpenPdfStudio', B.identifier], ['open-pdf-studio', BIN]], COMMENT_RS);
    }
    if (f === 'main.rs') out = out.replace('#[command(name = "open-pdf-studio"', `#[command(name = "${BIN}"`);
    if (f === 'logboek.rs') out = out.replace('pub const BESTANDSNAAM: &str = "open-pdf-studio";', `pub const BESTANDSNAAM: &str = "${BIN}";`);
    if (f === 'mcp_server.rs') {
      out = out.replace('"name": "open-pdf-studio",', `"name": "${BIN}",`)
        .replace('assert_eq!(v["serverInfo"]["name"], "open-pdf-studio");', `assert_eq!(v["serverInfo"]["name"], "${BIN}");`);
    }
    if (f === 'openaec_omgeving.rs') out = out.replace('"open-pdf-studio: no display.', `"${BIN}: no display.`);
    if (f === 'accounts.rs') out = out.replace('"open-pdf-studio-openaec"', `"${BIN}-openaec"`);
    return out;
  });
}
edit('open-pdf-studio/src-tauri/examples/printerlijst.rs', (s) => swapCode(s, ID, COMMENT_RS));
// Generated from print_formulieren.rs (a cargo test checks they match): same swap, every line.
for (const f of ['open-pdf-studio/src-tauri/nsis/install-printer.ps1', 'open-pdf-studio/src-tauri/nsis/uninstall-printer.ps1',
  'open-pdf-studio/scripts/open-pdf-printer-forms.ps1']) edit(f, (s) => swapAll(s, ID));
for (const f of ['open-pdf-studio/js/solid/stores/print-queue-model.js', 'open-pdf-studio/js/solid/stores/printQueueStore.js',
  'open-pdf-studio/js/solid/components/PrintQueueWindow.jsx', 'open-pdf-studio/js/pdf/saver/tekstvak-rc.js',
  'open-pdf-studio/js/solid/components/dialogs/UpdateDialog.jsx']) edit(f, (s) => swapCode(s, ID, COMMENT_JS));
// Portable zip: folder, exe and zip name (release asset "Skiaform.Markup_<v>_x64_portable.zip").
const zipStem = B.productName.replaceAll(' ', '.');
edit('open-pdf-studio/scripts/draagbare-zip.mjs', (s) =>
  swapCode(s, [...ID, ['Open.PDF.Studio_', `${zipStem}_`]], COMMENT_JS)
    // README.txt in the zip: our licence and source, with the upstream credit.
    .replace(/^( *)'License: MIT. Source: [^']*',$/m, (_, ind) => [
      `'License: GNU LGPL v3 or later. Source: ${REPO_URL}',`,
      `'Based on ${UP} by the OpenAEC Foundation (https://github.com/${B.upstreamRepo}),',`,
      "'used and modified under the GNU LGPL v3.',"].map((l) => ind + l).join('\n')));
edit('open-pdf-studio/js/core/draagbaar.js', (s) => swapCode(s, [['Open.PDF.Studio_', `${zipStem}_`]], COMMENT_JS));

// 4c. Tests that pin the names changed above.
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const f of ['js/solid/stores/print-queue-model.test.mjs', 'js/pdf/print-papier.test.mjs',
  'js/pdf/printerlijst-afnemers.test.mjs', 'js/pdf/printerlijst-bron.test.mjs']) {
  edit(`open-pdf-studio/${f}`, (s) => swapCode(s, ID, COMMENT_JS));
}
edit('open-pdf-studio/scripts/printer-install-scripts.test.mjs', (s) => swapCode(s, [['Open PDF Printer', P.name]], COMMENT_JS));
edit('open-pdf-studio/scripts/printer-install-scripts.test.ps1', (s) => swapAll(s, ID));
edit('open-pdf-studio/js/core/opstart-processen.test.mjs', (s) => s.replace('assert.match(bron, /openpdfstudio/);', `assert.match(bron, /${B.progId.replace(/\.pdf$/, '').toLowerCase()}/);`));
// PDF/X byte snapshots: the Producer entry names the product (same length).
// These hashes are for productName "Skiaform Markup"; recompute if it changes.
edit('open-pdf-studio/js/pdf/pdfx-enrich.test.mjs', (s) => s
  .replace("'d6c3004f0fdd21a4e359e3139afdd36b3764eec4250d1cbcfa7b4801b74513a4'", "'a161dd864e6d4029b803c5f335804162b350d3c44a5c99fc3d39af8625061613'")
  .replace("'d27d4b0b19a27c4fabdb006213dc7184a199409befaa031e581fe7a1caa5de3f'", "'7a2056460db75dca20a022000d6c1d172e06e2b4de11cf2b4c1ef13be8f79117'"));
// Tool-set format doc: its example must round-trip through the branded exporter.
edit('docs/werkkist-bestandsformaat.md', (s) => s.replace(`"app": "${UP}"`, `"app": "${B.productName}"`));
edit('open-pdf-studio/js/core/shell-acties-installer.test.mjs', (s) =>
  s.replaceAll("'OpenPDFStudio.", `'${B.progId.replace(/pdf$/, '')}`));
edit('open-pdf-studio/js/i18n/draagbaar-i18n.test.mjs', (s) => s.replace('/open-pdf-studio\\.exe/', `/${esc(BIN + '.exe')}/`));
edit('open-pdf-studio/js/core/draagbaar.test.mjs', (s) => s
  .replace(esc(`github.com/${B.upstreamRepo}/releases/latest`).replaceAll('/', '\\/'), esc(`github.com/${B.repo}/releases/latest`).replaceAll('/', '\\/'))
  .replaceAll('Open.PDF.Studio_', `${zipStem}_`).replaceAll('Open\\.PDF\\.Studio_', `${esc(zipStem)}_`));
// The exe now comes from mainBinaryName (cargo still builds open-pdf-studio.exe).
edit('open-pdf-studio/scripts/draagbare-zip.test.mjs', (s) => swapCode(s
  .replace('assert.equal(leesBundelConfig(echteSrcTauri).mainBinaryName, null);', `assert.equal(leesBundelConfig(echteSrcTauri).mainBinaryName, '${BIN}');`),
[...ID, ['open-pdf-studio\\.exe', esc(`${BIN}.exe`)], ['Open.PDF.Studio_', `${zipStem}_`],
  ['Open\\.PDF\\.Studio_', `${esc(zipStem)}_`]], COMMENT_JS));

// 4d. Default theme: Skiaform ink greys + violet accent, inside the default
// block of styles/themes.css only (other named themes untouched). The colour
// map lives in brand.json; vars the default block lacks (text on accent,
// success colours) and a readable text colour on accent-filled controls go in
// a generated block scoped to [data-theme="default"] (so :root does not leak
// them into the other themes).
const TH = B.theme;
const DEFAULT_HEAD = /(\/\*[^\n]*\*\/\n):root,\n\[data-theme="default"\] \{\n/;
function mapColours(body) {
  let out = body;
  for (const [from, to] of Object.entries(TH.map)) {
    if (from.startsWith('#')) {
      out = out.replace(new RegExp(`${from}(?![0-9a-f])`, 'gi'), to);
    } else {
      const [r, g, b] = from.split(',');
      const [R, G, Bl] = to.split(',');
      out = out.replace(new RegExp(`rgba\\(\\s*${r}\\s*,\\s*${g}\\s*,\\s*${b}\\s*,\\s*([\\d.]+)\\s*\\)`, 'g'), `rgba(${R}, ${G}, ${Bl}, $1)`);
    }
  }
  for (const [name, value] of Object.entries(TH.vars || {})) {
    out = out.replace(new RegExp(`^(\\s*${name}:\\s*)[^;]+;`, 'm'), `$1${value};`);
  }
  return out;
}
// Controls that put hard-coded white text on an accent background (upstream
// CSS). White on the violet accent is ~2.7:1, so the default theme gives them
// the theme's text-on-accent colour instead.
const ACCENT_BG = /background(?:-color)?\s*:\s*var\(--theme-(?:accent|accent-hover|active|file-tab-bg|file-tab-hover|panel-accent|tab-active-accent)\b/;
const WHITE_TEXT = /(?:^|[;{\s])color\s*:\s*(?:#fff\b|#ffffff\b|white\b)/i;
function accentTextSelectors() {
  const dir = path.join(APP, 'styles');
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.css') || f === 'themes.css') continue;
    const css = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!ACCENT_BG.test(m[2]) || !WHITE_TEXT.test(m[2])) continue;
      for (const sel of m[1].split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
        if (sel && !/^(@|:root|html|\[data-theme)/.test(sel) && !out.includes(sel)) out.push(sel);
      }
    }
  }
  return out;
}
// [..]:root so upstream tests that parse "[data-theme=x] {" blocks still see one per theme.
const SCOPE = '[data-theme="default"]:root';
const EXTRA_START = '/* skiaform:default-theme-extra start (generated by skiaform/apply-brand.mjs; do not edit) */';
const EXTRA_END = '/* skiaform:default-theme-extra end */';
edit('open-pdf-studio/styles/themes.css', (s) => {
  const head = s.match(DEFAULT_HEAD);
  if (!head) { console.warn('  themes.css: default block not found'); return s; }
  const start = head.index + head[0].length;
  const end = s.indexOf('\n}', start);
  const body = mapColours(s.slice(start, end));
  let out = s.slice(0, head.index) + `/* Default theme - ${TH.label} (skiaform/brand.json) */\n:root,\n[data-theme="default"] {\n`
    + body + s.slice(end);
  const sels = accentTextSelectors();
  const block = [EXTRA_START, `${SCOPE} {`,
    ...Object.entries(TH.extra).map(([k, v]) => `  ${k}: ${v};`), '}',
    ...(sels.length ? [sels.map((x) => `${SCOPE} ${x}`).join(',\n') + ' {', '  color: var(--theme-accent-text);', '}'] : []),
    // Upstream rules with the amber written out instead of a theme var.
    ...Object.entries(TH.rules || {}).flatMap(([sel, decl]) => [`${SCOPE} ${sel} {`,
      ...Object.entries(decl).map(([k, v]) => `  ${k}: ${v};`), '}']),
    EXTRA_END].join('\n');
  const a = out.indexOf(EXTRA_START);
  if (a >= 0) {
    out = out.slice(0, a) + block + out.slice(out.indexOf(EXTRA_END) + EXTRA_END.length);
  } else {
    const close = out.indexOf('\n}', out.search(/\[data-theme="default"\] \{/)) + 2;
    out = out.slice(0, close) + '\n\n' + block + out.slice(close);
  }
  return out;
});
const themeColour = (c) => TH.map[c];
edit('open-pdf-studio/js/solid/components/ribbon/ThemePicker.jsx', (s) => s.replace(
  /(\{ value: 'default', labelKey: 'theme\.default', swatches: )\[[^\]]*\]/,
  `$1['${themeColour('#36363E')}', '${themeColour('#44444C')}', '${themeColour('#D97706')}', '${themeColour('#FAFAF9')}']`));
// Before the stylesheet loads (saved theme set early): ink, not the light grey.
edit('open-pdf-studio/index.html', (s) => s.includes('[data-theme="default"] body{') ? s : s.replace(
  'html,body{margin:0;padding:0;background:#f5f5f5}',
  `html,body{margin:0;padding:0;background:#f5f5f5}[data-theme="default"],[data-theme="default"] body{background:${themeColour('#36363E')}}`));

// 4e. PRIVACY.md (repo root): our feedback service and update feed. Checked
// by open-pdf-studio/js/core/geen-telemetrie.test.mjs against the source.
const FEEDBACK_HOST = new URL(B.feedbackUrl).host;
edit('PRIVACY.md', (s) => s
  .replace(/^Open PDF Studio is a desktop application/m, `${B.productName} (a fork of ${UP}) is a desktop application`)
  .replace(/^\| Help → Check for updates \|.*$/m,
    `| Help → Check for updates | \`github.com\` | a request for the release manifest of ${B.productName} (github.com/${B.repo}) and, when you install, the installer download |`)
  .replace(/^\| Help → Feedback, when you press Send \|.*$/m,
    `| Help → Feedback, when you press Send | \`${FEEDBACK_HOST}\` (${B.feedbackUrl}, run by ${B.company}) | the message, category and rating you entered, your email address (the form requires one) and your name if you fill it in, the app version, the user agent, and up to 3 screenshots you attach. It goes to ${B.company} only, not to ${UP} or the OpenAEC Foundation |`)
  .replace('| Links in About and in messages (`open-aec.com`, ', `| Links in About and in messages (\`${new URL(B.website).host}\`, `));

// 5. Icons and installer artwork, regenerated only when their sources change.
// Stamps hold content hashes (not mtimes), so a fresh checkout is a no-op; the
// generated files and the stamps are committed.
const sha = (...texts) => crypto.createHash('sha256').update(texts.join('\0')).digest('hex').slice(0, 32);
const textOf = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const ICON_SRC = path.join(HERE, 'icon/app-icon-1024.png');
const ICON_SVG = path.join(HERE, 'icon/app-icon.svg');
const iconStamp = path.join(APP, 'src-tauri/icons/.skiaform-icon');
const srcHash = sha(fs.readFileSync(ICON_SRC).toString('base64'), textOf(ICON_SVG));
if (!fs.existsSync(iconStamp) || fs.readFileSync(iconStamp, 'utf8').trim() !== srcHash) {
  changed++;
  console.log(`  ${CHECK ? 'would regenerate' : 'regenerating'}: icons`);
  if (!CHECK) {
    execFileSync('npx', ['tauri', 'icon', ICON_SRC], { cwd: APP, stdio: 'inherit', shell: true });
    for (const f of ['icon.png', 'icon.ico']) fs.copyFileSync(path.join(APP, 'src-tauri/icons', f), path.join(APP, 'public', f));
    fs.copyFileSync(path.join(APP, 'src-tauri/icons/icon.ico'), path.join(APP, 'public/favicon.ico'));
    fs.copyFileSync(ICON_SVG, path.join(APP, 'public/icon.svg'));
    fs.writeFileSync(iconStamp, srcHash);
  }
}
// Installer artwork: from the icon and the branded art script (run after step 4).
const ART = path.join(APP, 'src-tauri/nsis/art');
const artStamp = path.join(ART, '.skiaform-art');
const artHash = sha(srcHash, textOf(path.join(ART, 'generate-art.py')));
if (!fs.existsSync(artStamp) || fs.readFileSync(artStamp, 'utf8').trim() !== artHash) {
  changed++;
  console.log(`  ${CHECK ? 'would regenerate' : 'regenerating'}: installer artwork`);
  if (!CHECK) {
    execFileSync('python', ['generate-art.py'], { cwd: ART, stdio: 'inherit' });
    fs.writeFileSync(artStamp, artHash);
  }
}

// 6. Leftover report: the upstream name in places a user can see.
const VISIBLE = ['open-pdf-studio/js/i18n', 'open-pdf-studio/js/solid', 'open-pdf-studio/js/ui',
  'open-pdf-studio/js/annotations', 'open-pdf-studio/js/compare', 'open-pdf-studio/js/bcf',
  'open-pdf-studio/js/pdf/*.js', 'open-pdf-studio/js/pdf/pdfa', 'open-pdf-studio/index.html',
  'open-pdf-studio/src-tauri/tauri.conf.json', 'open-pdf-studio/src-tauri/nsis/ui.nsh'];
let left = '';
try {
  left = execFileSync('git', ['grep', '-n', '-I', '-e', UP, '-e', 'open-aec.com', '--', ...VISIBLE, ':!*.test.*'],
    { cwd: ROOT, encoding: 'utf8' });
} catch { /* git grep exits 1 when nothing matches */ }
const allowed = (l) => /^[^:]+:\d+:\s*(\/\/|\*|\/\*)/.test(l) || l.includes(B.about.companyDescription.slice(0, 40)) || l.includes('Based on');
const bad = left.split('\n').filter((l) => l && !allowed(l));

// 6b. Identity leftovers: AppData folders, printer, exe and zip names in the
// backend, installer and shipped scripts (comment lines are fine).
let ids = '';
try {
  ids = execFileSync('git', ['grep', '-n', '-I', '-e', 'Open PDF Printer', '-e', 'OpenPDFPrinter', '-e', 'OpenPDFStudio',
    '-e', 'open-pdf-studio.exe', '-e', 'Open.PDF.Studio_', '-e', `${UP}`, '--',
    'open-pdf-studio/src-tauri/src', 'open-pdf-studio/src-tauri/examples', 'open-pdf-studio/src-tauri/nsis/*.nsh',
    'open-pdf-studio/src-tauri/nsis/*.ps1', 'open-pdf-studio/scripts/draagbare-zip.mjs', 'open-pdf-studio/scripts/*.ps1',
    'open-pdf-studio/js/i18n/locales', 'open-pdf-studio/js/solid', 'open-pdf-studio/js/pdf/saver', 'open-pdf-studio/js/core/draagbaar.js', ':!*.test.*'],
  { cwd: ROOT, encoding: 'utf8' });
} catch { /* nothing matches */ }
const idAllowed = (l) => /^[^:]+:\d+:\s*(\/\/|\*|\/\*|;|#)/.test(l) || allowed(l);
for (const l of ids.split('\n')) if (l && !idAllowed(l) && !bad.includes(l)) bad.push(l);
const mbn = JSON.parse(fs.readFileSync(path.join(APP, 'src-tauri/tauri.conf.json'), 'utf8')).mainBinaryName;
if (mbn !== BIN) bad.push(`open-pdf-studio/src-tauri/tauri.conf.json: mainBinaryName is ${mbn}, not ${BIN}`);

// 6c. Theme leftovers: upstream default colours in the default block, the
// theme picker swatch, the installer colours, and amber written out in CSS
// outside a var() fallback.
const themes = fs.readFileSync(path.join(APP, 'styles/themes.css'), 'utf8').replace(/\r\n/g, '\n');
const dh = themes.match(DEFAULT_HEAD);
const dBody = dh ? themes.slice(dh.index, themes.indexOf('\n}', dh.index + dh[0].length)) : '';
if (!dh) bad.push('styles/themes.css: default theme block not found');
for (const from of Object.keys(TH.map)) {
  const re = from.startsWith('#') ? new RegExp(`${from}(?![0-9a-f])`, 'i')
    : new RegExp(`rgba\\(\\s*${from.split(',').join('\\s*,\\s*')}\\s*,`);
  if (re.test(dBody)) bad.push(`styles/themes.css: default theme still uses upstream ${from}`);
}
if (!themes.includes(EXTRA_START)) bad.push('styles/themes.css: Skiaform default-theme extra block missing');
const picker = fs.readFileSync(path.join(APP, 'js/solid/components/ribbon/ThemePicker.jsx'), 'utf8');
if (!picker.includes(`value: 'default', labelKey: 'theme.default', swatches: ['${themeColour('#36363E')}'`)) bad.push('ThemePicker.jsx: default swatches are not ours');
const uiNsh = fs.readFileSync(path.join(APP, 'src-tauri/nsis/ui.nsh'), 'utf8');
if (!uiNsh.includes(`OPDS_COLOR_ACCENT "${TI.accent}"`) || !uiNsh.includes(`OPDS_COLOR_DARK "${TI.dark}"`)) bad.push('nsis/ui.nsh: installer colours are not ours');
let amber = '';
try {
  amber = execFileSync('git', ['grep', '-n', '-i', '-I', '-e', '#d97706', '-e', '#ea580c', '-e', '217, *119, *6', '--',
    'open-pdf-studio/styles', 'open-pdf-studio/index.html', ':!open-pdf-studio/styles/themes.css'], { cwd: ROOT, encoding: 'utf8' });
} catch { /* nothing */ }
const ruleSel = Object.keys(TH.rules || {});
for (const l of amber.split('\n')) {
  if (!l || /var\(--theme-[a-z0-9-]+,\s*#d97706\)/i.test(l)) continue; // fallback only
  // covered by a theme.rules override when the line belongs to one of its selectors
  const [file, line] = l.split(':');
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').slice(0, Number(line)).join('\n');
  const opener = src.slice(src.lastIndexOf('}') + 1);
  if (ruleSel.some((s) => opener.includes(s))) continue;
  bad.push(l);
}
console.log(`\n${changed} file(s) ${CHECK ? 'need changes' : 'changed'}; ${bad.length} visible leftover(s).`);
for (const l of bad.slice(0, 30)) console.log('  ' + l.slice(0, 200));
process.exitCode = CHECK && (changed || bad.length) ? 1 : 0;
