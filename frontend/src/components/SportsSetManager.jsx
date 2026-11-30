import { useState, useEffect, useCallback } from 'react';
import { Trash2, ChevronDown, ChevronUp, X, RefreshCw, Sparkles, Search, Download, ExternalLink, DollarSign, CheckCircle2 } from 'lucide-react';
import { useT } from '../utils/i18n';
import { fetchJson, sendJson, isAbortError } from '../utils/request';

const SPORTS = ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Other'];

export default function SportsSetManager({ cardsightConfigured = false, refreshKey = 0, onChanged, onOpenSet, showToast }) {
  const { t } = useT();
  const [sets, setSets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [expandedSetId, setExpandedSetId] = useState(null);
  const [setCards, setSetCards] = useState({}); // setId -> cards[]
  const [refreshingSetId, setRefreshingSetId] = useState(null);
  const [refreshingOwned, setRefreshingOwned] = useState(false);

  // CardSight catalog set search & 1-click import
  const [csQuery, setCsQuery] = useState('');
  const [csSport, setCsSport] = useState('Baseball');
  const [csYear, setCsYear] = useState('');
  const [csSearching, setCsSearching] = useState(false);
  const [csResults, setCsResults] = useState([]);
  const [csError, setCsError] = useState('');
  const [csImportingId, setCsImportingId] = useState(null);
  const [csImported, setCsImported] = useState(null);

  const loadSets = useCallback(async (signal) => {
    setLoading(true);
    try {
      const { data } = await fetchJson('/api/sports/sets', { signal });
      setSets(Array.isArray(data) ? data : []);
    } catch (err) {
      if (!isAbortError(err)) setSets([]);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadSets(controller.signal);
    return () => controller.abort();
  }, [loadSets, refreshKey]);

  const loadSetCards = async (setId) => {
    try {
      const { data } = await fetchJson(`/api/sports/sets/${encodeURIComponent(setId)}/cards`);
      setSetCards((prev) => ({ ...prev, [setId]: Array.isArray(data) ? data : [] }));
    } catch {
      setSetCards((prev) => ({ ...prev, [setId]: [] }));
    }
  };

  const toggleExpand = async (setId) => {
    if (expandedSetId === setId) {
      setExpandedSetId(null);
      return;
    }
    setExpandedSetId(setId);
    await loadSetCards(setId);
  };

  const runCleanup = async (scansOnly) => {
    setBusy(true);
    try {
      const { data } = await sendJson('/api/sports/sets/cleanup', 'POST', { scans_only: scansOnly });
      showToast && showToast(t('sports.cleanupDone', { cards: data.cards_removed, sets: data.sets_removed }));
      setExpandedSetId(null);
      await loadSets();
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.cleanupErr'));
    } finally {
      setBusy(false);
    }
  };

  const removeUnownedInSet = async (set) => {
    setBusy(true);
    try {
      const { data } = await sendJson(`/api/sports/sets/${encodeURIComponent(set.id)}/unowned`, 'DELETE');
      showToast && showToast(t('sports.cleanupDone', { cards: data.cards_removed, sets: data.sets_removed }));
      if (expandedSetId === set.id) await loadSetCards(set.id);
      await loadSets();
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.cleanupErr'));
    } finally {
      setBusy(false);
    }
  };

  const deleteSet = async (set) => {
    setBusy(true);
    try {
      await sendJson(`/api/sports/sets/${encodeURIComponent(set.id)}`, 'DELETE');
      showToast && showToast(t('sports.setDeleted', { name: set.name }));
      if (expandedSetId === set.id) setExpandedSetId(null);
      await loadSets();
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.cleanupErr'));
    } finally {
      setBusy(false);
    }
  };

  const deleteCard = async (setId, card) => {
    setBusy(true);
    try {
      await sendJson(`/api/sports/cards/${encodeURIComponent(card.id)}`, 'DELETE');
      setSetCards((prev) => ({
        ...prev,
        [setId]: (prev[setId] || []).filter((c) => c.id !== card.id),
      }));
      await loadSets();
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.cleanupErr'));
    } finally {
      setBusy(false);
    }
  };

  const handleCsSearch = async (e) => {
    e.preventDefault();
    if (csQuery.trim().length < 2) return;
    setCsSearching(true);
    setCsError('');
    try {
      const qs = new URLSearchParams({ q: csQuery.trim(), sport: csSport });
      if (csYear.trim()) qs.set('year', csYear.trim());
      const { data } = await fetchJson(`/api/sports/cardsight/sets?${qs.toString()}`);
      const list = Array.isArray(data?.sets) ? data.sets : [];
      setCsResults(list);
      if (!list.length) setCsError(t('sports.csNoSetsFound'));
    } catch (err) {
      setCsError(err.message || t('sports.csSearchErr'));
      setCsResults([]);
    } finally {
      setCsSearching(false);
    }
  };

  const handleCsImport = async (csSet) => {
    setCsImportingId(csSet.id);
    setCsError('');
    setCsImported(null);
    try {
      const { data } = await sendJson('/api/sports/sets/import-cardsight', 'POST', {
        cardsight_set_id: csSet.id,
        set_name: csSet.display_name,
        sport: csSport,
        year: csSet.year || csYear.trim(),
      });
      const toastMsg = data.priced > 0
        ? t('sports.csImportedPricedToast', { count: data.imported, priced: data.priced, set: data.set_name })
        : t('sports.csvImportedToast', { count: data.imported, set: data.set_name });
      showToast && showToast(toastMsg);
      setCsImported(data);
      await loadSets();
      onChanged && onChanged();
    } catch (err) {
      setCsError(err.message || t('sports.csImportErr'));
    } finally {
      setCsImportingId(null);
    }
  };

  const refreshSetPrices = async (set) => {
    if (refreshingSetId || refreshingOwned) return;
    setRefreshingSetId(set.id);
    try {
      const { data } = await sendJson(`/api/sports/sets/${encodeURIComponent(set.id)}/refresh-prices`, 'POST', {});
      showToast && showToast(t('sports.pricesRefreshedToast', { priced: data.priced, total: data.total, set: set.name }));
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.pricesRefreshErr'));
    } finally {
      setRefreshingSetId(null);
    }
  };

  const refreshOwnedPrices = async () => {
    if (refreshingOwned || refreshingSetId) return;
    setRefreshingOwned(true);
    try {
      const { data } = await sendJson('/api/sports/prices/refresh-owned', 'POST', {});
      showToast && showToast(t('sports.ownedPricesRefreshedToast', { priced: data.priced, total: data.total }));
      onChanged && onChanged();
    } catch (err) {
      showToast && showToast(err.message || t('sports.pricesRefreshErr'));
    } finally {
      setRefreshingOwned(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {cardsightConfigured && (
        <div className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{t('sports.csImportTitle')}</h3>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              {t('sports.csImportSubtitle')}
            </p>
          </div>

          <form onSubmit={handleCsSearch} className="sports-form-grid">
            <div className="sports-form-wide">
              <input
                className="input-control"
                type="text"
                placeholder={t('sports.csSearchPlaceholder')}
                value={csQuery}
                onChange={(e) => setCsQuery(e.target.value)}
              />
            </div>
            <div>
              <select className="select-control" value={csSport} onChange={(e) => setCsSport(e.target.value)}>
                {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <input
                className="input-control"
                type="text"
                placeholder={t('sports.year')}
                value={csYear}
                onChange={(e) => setCsYear(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ flexShrink: 0, padding: '0.4rem 0.75rem' }}
                disabled={csSearching || csQuery.trim().length < 2}
              >
                <Search size={14} />
                <span>{csSearching ? t('sports.csSearching') : t('sports.csSearchBtn')}</span>
              </button>
            </div>
          </form>

          {csError && (
            <div style={{ fontSize: '0.82rem', color: '#f87171' }}>{csError}</div>
          )}

          {csImported && (
            <div style={{
              padding: '0.65rem 0.85rem', borderRadius: '8px',
              background: 'rgba(34, 197, 94, 0.12)', border: '1px solid rgba(34, 197, 94, 0.35)',
              color: 'var(--text-strong)', fontSize: '0.84rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <CheckCircle2 size={15} style={{ color: '#22c55e', flexShrink: 0 }} />
                <span>
                  {csImported.priced > 0
                    ? t('sports.csImportedPricedToast', { count: csImported.imported, priced: csImported.priced, set: csImported.set_name })
                    : t('sports.csvImportedToast', { count: csImported.imported, set: csImported.set_name })}
                </span>
              </div>
              {onOpenSet && csImported.set_id && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.76rem', padding: '0.3rem 0.65rem' }}
                  onClick={() => onOpenSet({ setId: csImported.set_id, game: 'sports', lang: 'en' })}
                >
                  <ExternalLink size={13} />
                  <span>{t('sports.openInBrowse')}</span>
                </button>
              )}
            </div>
          )}

          {csResults.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', maxHeight: '280px', overflowY: 'auto' }}>
              {csResults.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap',
                    padding: '0.55rem 0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.86rem', color: 'var(--text-strong)' }}>{s.display_name}</div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                      {s.name}{s.card_count > 0 ? ` · ${s.card_count} cards` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.76rem', padding: '0.32rem 0.65rem' }}
                    disabled={csImportingId !== null}
                    onClick={() => handleCsImport(s)}
                  >
                    <Download size={13} />
                    <span>{csImportingId === s.id ? t('sports.csvImporting') : t('sports.csImportBtn')}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{t('sports.manageSetsTitle')}</h3>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            {t('sports.manageSetsSubtitle')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          {cardsightConfigured && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
              disabled={busy || refreshingOwned || refreshingSetId !== null}
              onClick={refreshOwnedPrices}
            >
              <DollarSign size={14} />
              <span>{refreshingOwned ? t('sports.refreshingPrices') : t('sports.updateOwnedPricesBtn')}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
            disabled={busy}
            onClick={() => runCleanup(true)}
          >
            <Sparkles size={14} />
            <span>{t('sports.cleanupScansBtn')}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
            disabled={busy}
            onClick={() => loadSets()}
            aria-label="Refresh"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>{t('sports.loadingSets')}</div>
      ) : sets.length === 0 ? (
        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>{t('sports.noSetsYet')}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {sets.map((s) => {
            const isOpen = expandedSetId === s.id;
            const cards = setCards[s.id] || [];
            return (
              <div
                key={s.id}
                style={{
                  borderRadius: '8px',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-subtle)',
                  padding: '0.65rem 0.8rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.55rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => toggleExpand(s.id)}
                    style={{
                      background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--text-strong)',
                      textAlign: 'left', flex: '1 1 200px',
                    }}
                  >
                    {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{s.name}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        {s.series} · {t('sports.setOwnedCount', { owned: s.owned, total: s.total })}
                      </div>
                    </div>
                  </button>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {onOpenSet && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.75rem', padding: '0.28rem 0.55rem' }}
                        onClick={() => onOpenSet({ setId: s.id, game: 'sports', lang: 'en' })}
                      >
                        <ExternalLink size={13} />
                        <span>{t('sports.openInBrowse')}</span>
                      </button>
                    )}
                    {cardsightConfigured && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.75rem', padding: '0.28rem 0.55rem' }}
                        disabled={busy || refreshingSetId !== null || refreshingOwned}
                        onClick={() => refreshSetPrices(s)}
                      >
                        <DollarSign size={13} />
                        <span>{refreshingSetId === s.id ? t('sports.refreshingPrices') : t('sports.refreshPricesBtn')}</span>
                      </button>
                    )}
                    {s.unowned > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.75rem', padding: '0.28rem 0.55rem' }}
                        disabled={busy}
                        onClick={() => removeUnownedInSet(s)}
                      >
                        <Trash2 size={13} />
                        <span>{t('sports.removeMissingBtn', { count: s.unowned })}</span>
                      </button>
                    )}
                    {s.owned === 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.75rem', padding: '0.28rem 0.55rem', color: '#f87171' }}
                        disabled={busy}
                        onClick={() => deleteSet(s)}
                      >
                        <Trash2 size={13} />
                        <span>{t('sports.deleteSetBtn')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '260px', overflowY: 'auto' }}>
                    {cards.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                          fontSize: '0.8rem', padding: '0.25rem 0.35rem', borderRadius: '6px',
                          background: 'var(--bg-primary)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                          <span style={{ color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                            {c.number ? `#${c.number}` : '—'}
                          </span>
                          <span style={{ color: 'var(--text-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.name}
                          </span>
                          <span style={{
                            fontSize: '0.68rem', padding: '0.08rem 0.4rem', borderRadius: '999px',
                            background: c.owned > 0 ? 'rgba(34,197,94,0.15)' : 'rgba(148,163,184,0.15)',
                            color: c.owned > 0 ? '#4ade80' : 'var(--text-secondary)',
                          }}>
                            {c.owned > 0 ? `×${c.owned}` : t('sports.missingBadge')}
                          </span>
                        </div>
                        {c.owned === 0 && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '0.18rem 0.4rem', fontSize: '0.72rem' }}
                            disabled={busy}
                            onClick={() => deleteCard(s.id, c)}
                            aria-label={t('sports.removeCard')}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}
