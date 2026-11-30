import { useState, useEffect } from 'react';
import { ListChecks, PackagePlus, Plus, X } from 'lucide-react';
import Modal from './Modal';
import { useT } from '../utils/i18n';

const QUICK_CONTAINER_TYPES = [
  'Deck Box',
  'Binder',
  'Toploader Binder',
  'Box',
  'Toploader Box',
  'Tin / Case',
  'Other',
];

// Two deck-level actions that live beside the deck builder rather than in it:
// "what's missing" (build or refresh the deck's missing list) and "add this deck
// to my collection" (a bought precon, optionally straight into a container).
export default function DeckListActions({ deck, showToast, onCollectionChanged }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [collectOpen, setCollectOpen] = useState(false);
  const [locations, setLocations] = useState([]);
  const [locationId, setLocationId] = useState('');
  const [creatingContainer, setCreatingContainer] = useState(false);
  const [newContainerName, setNewContainerName] = useState('');
  const [newContainerType, setNewContainerType] = useState('Deck Box');
  const [savingContainer, setSavingContainer] = useState(false);


  useEffect(() => {
    if (!collectOpen) return undefined;
    // Closed and reopened quickly: only the open dialog's answer lands.
    let cancelled = false;
    fetch('/api/locations')
      .then(r => (r.ok ? r.json() : []))
      .then(list => { if (!cancelled && Array.isArray(list)) setLocations(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [collectOpen]);

  const openCreateContainer = () => {
    setNewContainerName(deck?.name || '');
    setNewContainerType('Deck Box');
    setCreatingContainer(true);
  };

  const createContainer = async () => {
    const trimmed = newContainerName.trim();
    if (!trimmed || savingContainer) return;
    setSavingContainer(true);
    try {
      const res = await fetch('/api/locations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          type: newContainerType,
          game: deck?.game || 'any',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || t('lists.errCreateContainer'));
        return;
      }
      const created = { id: data.id, name: trimmed, type: newContainerType };
      setLocations(prev => [...prev, created]);
      setLocationId(String(data.id));
      setCreatingContainer(false);
      showToast(t('lists.containerCreated', { name: trimmed }));
    } catch (err) {
      console.error(err);
      showToast(t('lists.errCreateContainer'));
    } finally {
      setSavingContainer(false);
    }
  };

  const buildMissing = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/decks/${deck.id}/missing-list`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(data.error || t('lists.errMissing')); return; }
      showToast(data.copies > 0
        ? t('lists.missingBuilt', { count: data.copies })
        : t('lists.missingNone'));
    } catch (err) {
      console.error(err);
      showToast(t('lists.errMissing'));
    } finally {
      setBusy(false);
    }
  };

  const collect = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/decks/${deck.id}/add-to-collection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: locationId ? parseInt(locationId, 10) : null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(data.error || t('lists.errCollect')); return; }
      showToast(t('lists.collected', { count: data.copies }));
      setCollectOpen(false);
      onCollectionChanged && onCollectionChanged();
    } catch (err) {
      console.error(err);
      showToast(t('lists.errCollect'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="btn btn-secondary" onClick={buildMissing} disabled={busy} title={t('lists.missingHint')}
        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
        <ListChecks size={14} /> {t('lists.missingAction')}
      </button>
      <button className="btn btn-secondary" onClick={() => setCollectOpen(true)} disabled={busy} title={t('lists.collectHint')}
        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
        <PackagePlus size={14} /> {t('lists.collectAction')}
      </button>

      {collectOpen && (
        <Modal onClose={() => setCollectOpen(false)} label={t('lists.collectTitle', { name: deck.name })}
          className="glass-panel" style={{ width: '420px', maxWidth: '100%', padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>{t('lists.collectTitle', { name: deck.name })}</h3>
              <button className="btn btn-secondary btn-icon-only" onClick={() => setCollectOpen(false)} aria-label={t('common.close')}><X size={15} /></button>
            </div>
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('lists.collectBody')}</p>
            <label className="form-group" style={{ margin: 0 }}>
              {t('inspector.storageContainer')}
              <select className="select-control" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                <option value="">{t('bulk.unassignedPile')}</option>
                {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            {!creatingContainer ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={openCreateContainer}
                style={{ alignSelf: 'flex-start', fontSize: '0.78rem', padding: '0.35rem 0.65rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <Plus size={14} /> {t('lists.createContainerAction')}
              </button>
            ) : (
              <div style={{
                padding: '0.75rem',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border-glass)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.5rem',
              }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-strong)' }}>
                  {t('lists.createContainerTitle')}
                </span>
                <input
                  type="text"
                  className="input-control"
                  value={newContainerName}
                  onChange={(e) => setNewContainerName(e.target.value)}
                  placeholder={t('lists.createContainerNamePlaceholder')}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); createContainer(); } }}
                />
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <select
                    className="select-control"
                    value={newContainerType}
                    onChange={(e) => setNewContainerType(e.target.value)}
                    style={{ flex: 1 }}
                  >
                    {QUICK_CONTAINER_TYPES.map(type => (
                      <option key={type} value={type}>{type}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setCreatingContainer(false)}
                    disabled={savingContainer}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={createContainer}
                    disabled={savingContainer || !newContainerName.trim()}
                  >
                    {savingContainer ? t('common.saving') : t('lists.createContainerConfirm')}
                  </button>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button className="btn btn-secondary" onClick={() => { setCollectOpen(false); setCreatingContainer(false); }}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={collect} disabled={busy || savingContainer}>{t('lists.collectConfirm')}</button>
            </div>
        </Modal>
      )}
    </>
  );
}
