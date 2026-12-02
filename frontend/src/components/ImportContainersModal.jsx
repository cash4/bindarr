import { useState } from 'react';
import { Package, CheckCircle2, PlusCircle, Inbox } from 'lucide-react';
import Modal from './Modal';
import { importCardFile } from '../utils/collectionImport';
import { useT } from '../utils/i18n';

// Shown when a Bindarr CSV or JSON import contains container names. Lets the
// user match existing containers (applying their rules & overflow-to-Unsorted),
// create missing ones (optionally copying exported JSON rules), map to another
// container, or dump everything straight into Unsorted.
export default function ImportContainersModal({ pending, onClose, onComplete, showToast }) {
  const { t } = useT();
  const { fileName, format, data, preview } = pending;
  const containers = preview?.containers || [];
  const locations = preview?.locations || [];

  const [choices, setChoices] = useState(() => {
    const initial = {};
    for (const c of containers) {
      initial[c.name] = c.existing
        ? { action: 'existing', location_id: c.existing.id, copy_rules: false }
        : { action: 'create', location_id: null, copy_rules: !!c.has_config };
    }
    return initial;
  });
  const [busy, setBusy] = useState(false);

  const updateChoice = (name, value) => {
    setChoices(prev => {
      const cur = prev[name] || { action: 'unsorted', location_id: null, copy_rules: false };
      if (value === 'unsorted') return { ...prev, [name]: { ...cur, action: 'unsorted', location_id: null } };
      if (value === 'create') return { ...prev, [name]: { ...cur, action: 'create', location_id: null } };
      if (value.startsWith('existing:')) {
        return { ...prev, [name]: { ...cur, action: 'existing', location_id: Number(value.slice('existing:'.length)) } };
      }
      return prev;
    });
  };

  const toggleCopyRules = (name, checked) => {
    setChoices(prev => ({
      ...prev,
      [name]: { ...(prev[name] || {}), copy_rules: checked },
    }));
  };

  const runImport = async (locationPlan) => {
    setBusy(true);
    try {
      const ok = await importCardFile({
        fileName,
        format,
        data,
        locationPlan,
        skipConfirm: true,
        t,
        showToast,
      });
      if (ok && onComplete) onComplete();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={busy ? () => {} : onClose}
      label="Import containers"
      className="glass-panel"
      style={{ width: '100%', maxWidth: '640px', maxHeight: '90vh', overflowY: 'auto', padding: '1.25rem', background: 'var(--bg-secondary, #0f172a)' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-strong)', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Package size={18} style={{ color: 'var(--accent-blue)' }} />
              Containers Found in Import
            </h3>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              <strong>{fileName}</strong> references {containers.length} container{containers.length === 1 ? '' : 's'}.
              Choose whether to file into existing containers (applying your rules), create new ones, or leave cards in Unsorted.
              Any card that doesn&apos;t match a container&apos;s rules or exceeds its pocket limit stays safely in Unsorted.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', padding: '0.55rem 0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)' }}>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            Prefer to sort them yourself later?
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => runImport({ mode: 'unsorted' })}
            style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            <Inbox size={14} />
            Put Everything in Unsorted
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', maxHeight: '340px', overflowY: 'auto', paddingRight: '0.2rem' }}>
          {containers.map((c) => {
            const ch = choices[c.name] || { action: 'unsorted', location_id: null, copy_rules: false };
            const selectVal = ch.action === 'existing' && ch.location_id
              ? `existing:${ch.location_id}`
              : ch.action;
            return (
              <div
                key={c.name}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  padding: '0.7rem 0.8rem',
                  borderRadius: 'var(--radius-sm)',
                  background: 'rgba(255,255,255,0.025)',
                  border: '1px solid var(--border-glass)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.88rem', color: 'var(--text-strong)' }}>{c.name}</strong>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      ({c.copies} {c.copies === 1 ? 'copy' : 'copies'})
                    </span>
                  </div>
                  {c.existing ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.7rem', fontWeight: 700, padding: '0.15rem 0.45rem', borderRadius: '999px', background: 'rgba(34,197,94,0.14)', color: 'var(--accent-green)', border: '1px solid rgba(34,197,94,0.3)' }}>
                      <CheckCircle2 size={11} />
                      Matches existing{c.existing.has_rules ? ' (has rules)' : ''}
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.7rem', fontWeight: 700, padding: '0.15rem 0.45rem', borderRadius: '999px', background: 'rgba(59,130,246,0.14)', color: 'var(--accent-blue)', border: '1px solid rgba(59,130,246,0.3)' }}>
                      <PlusCircle size={11} />
                      New ({c.location_type || 'Binder'})
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <select
                    className="select-control"
                    disabled={busy}
                    value={selectVal}
                    onChange={(e) => updateChoice(c.name, e.target.value)}
                    style={{ fontSize: '0.78rem', flex: '1 1 240px' }}
                  >
                    {c.existing ? (
                      <option value={`existing:${c.existing.id}`}>
                        File into &ldquo;{c.existing.name}&rdquo; (apply existing rules)
                      </option>
                    ) : (
                      <option value="create">
                        Create new container &ldquo;{c.name}&rdquo; ({c.location_type || 'Binder'})
                      </option>
                    )}
                    <option value="unsorted">Send to Unsorted</option>
                    {locations.filter(l => !c.existing || l.id !== c.existing.id).length > 0 && (
                      <optgroup label="Map to another existing container">
                        {locations
                          .filter(l => !c.existing || l.id !== c.existing.id)
                          .map(l => (
                            <option key={l.id} value={`existing:${l.id}`}>
                              File into &ldquo;{l.name}&rdquo;
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>

                  {ch.action === 'create' && c.has_config && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={ch.copy_rules !== false}
                        disabled={busy}
                        onChange={(e) => toggleCopyRules(c.name, e.target.checked)}
                        style={{ accentColor: 'var(--accent-blue)' }}
                      />
                      Copy exported rules
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {preview?.unsorted_copies > 0 && (
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
            + {preview.unsorted_copies} unfiled {preview.unsorted_copies === 1 ? 'copy' : 'copies'} in the file will stay in Unsorted.
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', paddingTop: '0.5rem', borderTop: '1px solid var(--border-glass)' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => runImport({ mode: 'map', mapping: choices })}
          >
            {busy ? t('settings.importing') : 'Import Cards'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
