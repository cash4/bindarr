import { useState } from 'react';
import { Download } from 'lucide-react';
import { useT } from '../utils/i18n';
import { saveFile } from '../utils/saveFile';

// Download exactly the collection rows a filtered view is showing, as the same
// CSV the full export in Settings writes (POST /api/export). `entryIds` may be
// a function so the ids are read at click time, not on every render.
// `disabled` covers a list that is still loading: exporting "what is shown"
// then would export only the part that has arrived.
export default function ExportShownButton({ entryIds, showToast, style, disabled = false }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);

  const run = async (format = 'csv') => {
    const ids = typeof entryIds === 'function' ? entryIds() : entryIds;
    if (!ids || ids.length === 0) { showToast && showToast(t('lists.exportNothing')); return; }
    setBusy(true);
    try {
      const url = format === 'json' ? '/api/export?format=json' : '/api/export';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_ids: ids }),
      });
      if (!res.ok) { showToast && showToast(t('settings.errExport')); return; }
      const ext = format === 'json' ? 'json' : 'csv';
      await saveFile(await res.blob(), `bindarr_collection_filtered.${ext}`);
    } catch (err) {
      console.error(err);
      showToast && showToast(t('settings.errExportGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const btnStyle = { fontSize: '0.72rem', padding: '0.3rem 0.6rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', ...style };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
      <button type="button" className="btn btn-secondary" onClick={() => run('csv')} disabled={busy || disabled} title={t('lists.exportShownHint')} style={btnStyle}>
        <Download size={13} /> {t('lists.exportShown')} (CSV)
      </button>
      <button type="button" className="btn btn-secondary" onClick={() => run('json')} disabled={busy || disabled} title="Export shown cards as JSON (includes container rules & layout)" style={btnStyle}>
        <Download size={13} /> JSON
      </button>
    </span>
  );
}
