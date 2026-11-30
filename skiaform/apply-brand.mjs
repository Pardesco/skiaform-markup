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
  const after = fn(before);
  if (after !== before) {
    if (!CHECK) fs.writeFileSync(file, after);
    changed++;
    console.log(`  ${CHECK ? 'would change' : 'changed'}: ${rel}`);
  }
}
const swapName = (s) => s.split(UP).join(B.productName);

// 1. Tauri config: identity, window title, file association, updater, deep link.
edit('open-pdf-studio/src-tauri/tauri.conf.json', (s) => {
  const c = JSON.parse(s);
  c.productName = B.productName;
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

// 2. Translations: product name in every locale; About panel brand fields.
const LOC = path.join(APP, 'js/i18n/locales');
for (const lang of fs.readdirSync(LOC)) {
  for (const f of fs.readdirSync(path.join(LOC, lang))) {
    if (!f.endsWith('.json')) continue;
    const rel = path.relative(ROOT, path.join(LOC, lang, f)).replaceAll('\\', '/');
    edit(rel, (s) => {
      let out = swapName(s).replaceAll('openpdfstudio.desktop', 'skiaform-markup.desktop');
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
edit('open-pdf-studio/src-tauri/nsis/hooks.nsh', (s) => s.replaceAll('OpenPDFStudio.', B.progId.replace(/pdf$/, '')));
edit('open-pdf-studio/src-tauri/nsis/ui.nsh', (s) =>
  s.replace(/!define OPDS_LICENSE_URL ".*"/, `!define OPDS_LICENSE_URL "${REPO_URL}/blob/main/LICENSE.md"`));
edit('open-pdf-studio/src-tauri/nsis/art/generate-art.py', (s) => s
  .replace(`PRODUCT = "${UP}"`, `PRODUCT = "${B.productName}"`)
  .replace('tag = "OpenAEC Foundation"', `tag = "${B.company}"`));

// 5. Icons (only when the source icon is newer than the generated one).
const ICON_SRC = path.join(HERE, 'icon/app-icon-1024.png');
const ICON_OUT = path.join(APP, 'src-tauri/icons/icon.png');
const iconStamp = path.join(APP, 'src-tauri/icons/.skiaform-icon');
const srcHash = fs.statSync(ICON_SRC).size + ':' + fs.statSync(ICON_SRC).mtimeMs;
if (!fs.existsSync(iconStamp) || fs.readFileSync(iconStamp, 'utf8') !== srcHash) {
  changed++;
  console.log(`  ${CHECK ? 'would regenerate' : 'regenerating'}: icons`);
  if (!CHECK) {
    execFileSync('npx', ['tauri', 'icon', ICON_SRC], { cwd: APP, stdio: 'inherit', shell: true });
    for (const f of ['icon.png', 'icon.ico']) fs.copyFileSync(path.join(APP, 'src-tauri/icons', f), path.join(APP, 'public', f));
    fs.copyFileSync(path.join(APP, 'src-tauri/icons/icon.ico'), path.join(APP, 'public/favicon.ico'));
    fs.copyFileSync(path.join(HERE, 'icon/app-icon.svg'), path.join(APP, 'public/icon.svg'));
    execFileSync('python', ['generate-art.py'], { cwd: path.join(APP, 'src-tauri/nsis/art'), stdio: 'inherit' });
    fs.writeFileSync(iconStamp, srcHash);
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
console.log(`\n${changed} file(s) ${CHECK ? 'need changes' : 'changed'}; ${bad.length} visible leftover(s).`);
for (const l of bad.slice(0, 30)) console.log('  ' + l.slice(0, 200));
process.exitCode = CHECK && (changed || bad.length) ? 1 : 0;
