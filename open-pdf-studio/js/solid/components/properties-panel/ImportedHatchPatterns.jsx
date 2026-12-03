// "Imported (.pat)" block of the hatch-pattern picker (Skiaform addition):
// patterns imported from AutoCAD / Revit .pat files, the import action, a
// paper/real-size switch and remove per pattern.

import { Show, For, createSignal, onCleanup } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { getHatchSwatchDataUrl } from '../../../annotations/rendering/hatch-patterns.js';
import {
  listImportedHatches, onImportedHatchesChanged, importedSwatchScale, splitImportedHatchId,
} from '../../../annotations/rendering/pat-hatches.js';
import { importPatFiles, removePatHatch, setPatHatchKind, loadPatHatchLibrary } from '../../../annotations/pat-hatch-library.js';

const headerStyle = {
  display: 'flex',
  'align-items': 'center',
  gap: '6px',
  padding: '4px 8px',
  background: 'var(--theme-bg, #f5f5f5)',
  color: 'var(--theme-text, #333)',
  'border-bottom': '1px solid var(--theme-border, #d4d4d4)',
  'border-top': '1px solid var(--theme-border, #d4d4d4)',
  'font-weight': 'bold',
  'font-size': '11px',
};

const smallButton = {
  padding: '0 5px',
  'font-family': 'inherit',
  'font-size': '11px',
  'line-height': '16px',
  background: 'var(--theme-surface, #fff)',
  color: 'var(--theme-text, #333)',
  border: '1px solid var(--theme-border, #adadad)',
  'border-radius': '0',
  cursor: 'pointer',
};

/**
 * props:
 *   current()      the selected annotation's hatch id
 *   swatchColors() { line, bg } for the swatches
 *   onSelect(id)   pick a pattern
 */
export default function ImportedHatchPatterns(props) {
  const { t } = useTranslation('properties');
  const [items, setItems] = createSignal(listImportedHatches());
  const [message, setMessage] = createSignal('');
  const [showHelp, setShowHelp] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  onCleanup(onImportedHatchesChanged(() => setItems(listImportedHatches())));
  loadPatHatchLibrary().then(() => setItems(listImportedHatches()));

  const activeKey = () => splitImportedHatchId(props.current())?.key || null;

  const doImport = async () => {
    if (busy()) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await importPatFiles();
      if (!res) return;
      if (res.warnings.length) console.warn('[pat import]\n' + res.warnings.join('\n'));
      const parts = [];
      if (res.added.length || res.replaced.length) {
        parts.push(t('appearance.patImport.result', { added: res.added.length, replaced: res.replaced.length }));
      } else {
        parts.push(t('appearance.patImport.nothing'));
      }
      if (res.warnings.length) parts.push(t('appearance.patImport.warnings', { count: res.warnings.length }));
      setMessage(parts.join(' '));
    } finally {
      setBusy(false);
    }
  };

  const swatch = (p) => {
    const c = props.swatchColors();
    return getHatchSwatchDataUrl(p.id, c.line, 16, c.bg, { scale: importedSwatchScale(p.id, 8) });
  };

  return (
    <>
      <div style={headerStyle}>
        <span style={{ flex: '1' }}>{t('appearance.patImport.category')}</span>
        <button type="button" style={smallButton} title={t('appearance.patImport.help')}
          onClick={() => setShowHelp(!showHelp())}>?</button>
        <button type="button" style={smallButton} disabled={busy()} title={t('appearance.patImport.importTitle')}
          onClick={doImport}>{t('appearance.patImport.importButton')}</button>
      </div>
      <Show when={showHelp()}>
        <div style={{ padding: '4px 8px', 'font-size': '11px', color: 'var(--theme-text-secondary, #555)', 'white-space': 'normal' }}>
          {t('appearance.patImport.help')}
        </div>
      </Show>
      <Show when={message()}>
        <div style={{ padding: '3px 8px', 'font-size': '11px', color: 'var(--theme-text-secondary, #555)' }}>{message()}</div>
      </Show>
      <Show when={items().length === 0}>
        <div style={{ padding: '3px 8px', 'font-size': '11px', color: 'var(--theme-text-secondary, #777)' }}>
          {t('appearance.patImport.empty')}
        </div>
      </Show>
      <For each={items()}>
        {(p) => {
          const active = () => activeKey() === p.name.toUpperCase();
          return (
            <div
              onClick={() => props.onSelect(p.id)}
              title={p.description ? `${p.name}: ${p.description}` : p.name}
              style={{
                display: 'flex',
                'align-items': 'center',
                gap: '8px',
                padding: '3px 8px',
                cursor: 'pointer',
                background: active() ? 'var(--theme-accent-soft, #cce4f7)' : 'transparent',
                color: 'var(--theme-text, #333)',
              }}
              onMouseEnter={(e) => { if (!active()) e.currentTarget.style.background = 'var(--theme-hover, #e6f0fa)'; }}
              onMouseLeave={(e) => { if (!active()) e.currentTarget.style.background = 'transparent'; }}
            >
              <img src={swatch(p)} alt="" style={{ width: '16px', height: '16px', 'flex-shrink': '0', 'image-rendering': 'pixelated' }} />
              <span style={{ 'font-size': '12px', flex: '1', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
                {p.name}
              </span>
              <button type="button" style={smallButton} title={t('appearance.patImport.kindTitle')}
                onClick={(e) => { e.stopPropagation(); setPatHatchKind(p.id, p.kind === 'model' ? 'paper' : 'model'); }}>
                {p.kind === 'model' ? t('appearance.patImport.realSize') : t('appearance.patImport.paperSize')}
              </button>
              <button type="button" style={smallButton} title={t('appearance.patImport.remove')}
                onClick={(e) => { e.stopPropagation(); removePatHatch(p.id); }}>{'×'}</button>
            </div>
          );
        }}
      </For>
    </>
  );
}
