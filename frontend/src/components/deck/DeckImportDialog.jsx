import { useState } from 'react';
import { X } from 'lucide-react';
import Modal from '../Modal';
import { useT } from '../../utils/i18n';

function gameHintKey(game) {
  if (game === 'mtg') return 'deck.pasteDecklistHintMtg';
  if (game === 'lorcana') return 'deck.pasteDecklistHintLorcana';
  if (game === 'pokemon') return 'deck.pasteDecklistHintPokemon';
  return 'deck.pasteDecklistHint';
}

function gamePlaceholderKey(game) {
  if (game === 'mtg') return 'deck.importPlaceholderMtg';
  if (game === 'lorcana') return 'deck.importPlaceholderLorcana';
  if (game === 'pokemon') return 'deck.importPlaceholderPokemon';
  return 'deck.importPlaceholder';
}

// The import dialog: a pasted decklist, resolved server-side by set code +
// collector number (with name fallback) and compared against the collection,
// then imported into the open deck (either all matched cards or owned only).
export default function DeckImportDialog({
  activeDeck, importText, setImportText, importComparison, setImportComparison,
  comparingImport, setComparingImport, setShowImportModal, showToast, loadDeckDetails,
}) {
  const { t } = useT();
  const [includeUnowned, setIncludeUnowned] = useState(true);
  const [importing, setImporting] = useState(false);

  const deckGame = activeDeck?.game || 'pokemon';

  const resolveDecklist = async () => {
    const res = await fetch(`/api/decks/${activeDeck.id}/resolve-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: importText }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || t('deck.errNoMatches'));
    return Array.isArray(body.items) ? body.items : [];
  };

  const handleCompareImport = async () => {
    if (!importText.trim() || !activeDeck) return;
    setComparingImport(true);
    try {
      const results = await resolveDecklist();
      setImportComparison(results);
    } catch (err) {
      console.error(err);
      showToast(err.message || t('deck.errNoMatches'));
    } finally {
      setComparingImport(false);
    }
  };

  const handleImportDeck = async () => {
    if (!activeDeck || importing) return;
    let items = importComparison;
    if (!items) {
      if (!importText.trim()) return;
      setComparingImport(true);
      try {
        items = await resolveDecklist();
      } catch (err) {
        showToast(err.message || t('deck.errNoMatches'));
        setComparingImport(false);
        return;
      }
      setComparingImport(false);
    }

    const payloadItems = items
      .filter(item => item.card && (includeUnowned || item.ownedQty > 0))
      .map(item => ({
        card_id: item.card.id,
        quantity: includeUnowned ? item.requestedQty : Math.min(item.requestedQty, item.ownedQty),
      }))
      .filter(item => item.quantity > 0);

    if (payloadItems.length === 0) {
      showToast(includeUnowned ? t('deck.errNoCatalogMatches') : t('deck.errNoMatches'));
      return;
    }

    setImporting(true);
    try {
      const res = await fetch(`/api/decks/${activeDeck.id}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payloadItems, include_unowned: includeUnowned }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(body.error || t('deck.errNoMatches'));
        return;
      }
      const addedCount = Number(body.imported) || 0;
      const skippedList = Array.isArray(body.skipped) ? body.skipped : [];
      if (addedCount > 0) {
        if (skippedList.length > 0) {
          const reason = skippedList[0]?.error || '';
          showToast(t('deck.importedWithSkipped', { count: addedCount, skipped: skippedList.length, reason }));
        } else {
          showToast(t('deck.imported', { count: addedCount }));
        }
        await loadDeckDetails(activeDeck.id);
        setImportText('');
        setImportComparison(null);
        setShowImportModal(false);
      } else {
        showToast(skippedList[0]?.error || t('deck.errNoMatches'));
      }
    } catch (err) {
      console.error(err);
      showToast(t('deck.errNoMatches'));
    } finally {
      setImporting(false);
    }
  };

  const importableCount = importComparison
    ? importComparison.filter(item => item.card && (includeUnowned || item.ownedQty > 0)).length
    : 0;

  return (
    <Modal onClose={() => { setShowImportModal(false); setImportComparison(null); }} label={t('deck.importTitle')} dirty={!!importText.trim()} closeOnBackdrop={false}
      className="glass-panel" style={{ maxWidth: '600px', width: '100%', padding: '1.75rem', position: 'relative', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
        <button className="btn btn-secondary btn-icon-only" onClick={() => { setShowImportModal(false); setImportComparison(null); }} aria-label={t('common.close')} style={{ position: 'absolute', top: '1rem', right: '1rem', borderRadius: '50%' }}>
          <X size={16} />
        </button>
        <h3 style={{ fontSize: '1.2rem', color: 'var(--text-strong)', marginBottom: '0.5rem' }}>{t('deck.importTitle')}</h3>
        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>{t(gameHintKey(deckGame))}</p>
        
        <textarea
          className="input-control"
          style={{ width: '100%', minHeight: '120px', maxHeight: '180px', fontFamily: 'monospace', fontSize: '0.8rem', resize: 'vertical' }}
          placeholder={t(gamePlaceholderKey(deckGame))}
          value={importText}
          onChange={e => { setImportText(e.target.value); setImportComparison(null); }}
        />

        {/* Comparison results table */}
        {comparingImport ? (
          <div style={{ padding: '1.5rem', textAlign: 'center' }}>
            <div className="spinner" style={{ margin: '0 auto 0.5rem auto' }}></div>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('deck.comparing')}</span>
          </div>
        ) : importComparison && (
          <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: 1, overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              <span>{t('deck.availabilityBreakdown')}</span>
              <span style={{ color: 'var(--accent-yellow)', fontWeight: 700 }}>
                {t('deck.fullyOwnedSpecies', { owned: importComparison.filter(i => i.status === 'full').length, total: importComparison.length })}
              </span>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border-glass)', borderRadius: 'var(--radius-sm)', padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '180px', overflowY: 'auto' }}>
              {importComparison.map((item, idx) => {
                const unmatched = !item.card;
                return (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', padding: '0.25rem 0.5rem', background: 'rgba(255,255,255,0.02)', borderRadius: '4px' }}>
                    <span style={{ color: unmatched ? 'var(--text-muted)' : 'var(--text-strong)', fontWeight: 600 }}>
                      {item.card ? item.card.name : item.rawName}
                      {(item.setCode || item.card?.set_id) && (
                        <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: '0.35rem', fontSize: '0.68rem' }}>
                          {item.card
                            ? `${String(item.card.set_id || '').toUpperCase()} #${item.card.number || ''}`
                            : `${item.setCode}${item.collectorNumber ? ` #${item.collectorNumber}` : ''}`}
                        </span>
                      )}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>{t('deck.reqQuantity', { count: item.requestedQty })}</span>
                      <span style={{
                        padding: '2px 6px',
                        borderRadius: '10px',
                        fontWeight: 700,
                        fontSize: '0.65rem',
                        background: unmatched
                          ? 'rgba(148, 163, 184, 0.15)'
                          : item.status === 'full'
                            ? 'rgba(74, 222, 128, 0.15)'
                            : item.status === 'partial'
                              ? 'rgba(234, 179, 8, 0.15)'
                              : 'rgba(239, 68, 68, 0.15)',
                        color: unmatched
                          ? 'var(--text-muted)'
                          : item.status === 'full'
                            ? 'var(--type-grass)'
                            : item.status === 'partial'
                              ? 'var(--accent-yellow)'
                              : 'var(--accent-red)',
                        border: unmatched
                          ? '1px solid rgba(148, 163, 184, 0.3)'
                          : item.status === 'full'
                            ? '1px solid rgba(74, 222, 128, 0.3)'
                            : item.status === 'partial'
                              ? '1px solid rgba(234, 179, 8, 0.3)'
                              : '1px solid rgba(239, 68, 68, 0.3)'
                      }}>
                        {unmatched
                          ? t('deck.importNotFound')
                          : item.status === 'full'
                            ? t('deck.importOwned', { count: item.ownedQty })
                            : item.status === 'partial'
                              ? t('deck.importPartial', { owned: item.ownedQty, requested: item.requestedQty })
                              : t('deck.importMissing')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.8rem', color: 'var(--text-secondary)', cursor: 'pointer', marginTop: '0.25rem' }}>
              <input
                type="checkbox"
                checked={includeUnowned}
                onChange={e => setIncludeUnowned(e.target.checked)}
                style={{ accentColor: 'var(--accent-blue)' }}
              />
              <span>{t('deck.includeUnowned')}</span>
            </label>
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
          <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => { setShowImportModal(false); setImportComparison(null); }}>{t('common.cancel')}</button>
          {!importComparison ? (
            <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleCompareImport} disabled={!importText.trim() || comparingImport}>{t('deck.compare')}</button>
          ) : (
            <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleImportDeck} disabled={importing || importableCount === 0}>
              {importing
                ? t('deck.importing')
                : includeUnowned
                  ? t('deck.importAllCount', { count: importableCount })
                  : t('deck.importOwnedCount', { count: importableCount })}
            </button>
          )}
        </div>
    </Modal>
  );
}
