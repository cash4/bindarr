import { useState } from 'react';
import { ExternalLink, Maximize2, Plus, X, ArrowUpRight, ArrowDownLeft, Eye } from 'lucide-react';
import Modal from '../Modal';
import CardImage from '../CardImage';
import CardImageZoom from '../CardImageZoom';
import PriceHistoryChart from '../PriceHistoryChart';
import WishlistHeart from '../WishlistHeart';
import AddToListSelect from '../AddToListSelect';
import { CONDITIONS, conditionLabel, getPrintings, printingLabel, isBinderType } from '../../utils/cardOptions';
import { tcgplayerUrl, cardmarketUrl, searchUrl } from '../../utils/marketplaceLinks';
import { displayName } from '../../utils/languages';
import { useFx } from '../../utils/useFx';
import { useT } from '../../utils/i18n';
import { onActivateKey } from '../../utils/a11y';

// Rich card view for an empty reserved pocket in a fixed-slot binder — handles
// both truly missing cards and cards you already own in an alternate container
// (e.g. a Toploader Binder), with Jump and Move-back actions.
export default function MissingCardModal({
  card, location, slotLabel, elsewhereCopies = [], onClose, onAdded, onJumpToLocation, onInspectEntry, showToast,
}) {
  const { t } = useT();
  const { show } = useFx();
  const printings = getPrintings(card?.game);
  const [printing, setPrinting] = useState(() => printings[0]?.value || 'Normal');
  const [condition, setCondition] = useState('Near Mint');
  const [quantity, setQuantity] = useState(1);
  const [adding, setAdding] = useState(false);
  const [movingId, setMovingId] = useState(null);
  const [isFullScreen, setIsFullScreen] = useState(false);

  if (!card) return null;

  const isOwnedElsewhere = Array.isArray(elsewhereCopies) && elsewhereCopies.length > 0;
  const formatElsewhereLabel = (copy) => {
    if (!copy.location_id) return 'Unsorted';
    const unit = isBinderType(copy.location_type) ? 'Page' : 'Row';
    const comp = copy.compartment_label || (copy.compartment_idx ? `${unit} ${copy.compartment_idx}` : '');
    const slot = copy.position >= 1000 ? `Slot ${Math.floor(copy.position / 1000)}` : '';
    const detail = [comp, slot].filter(Boolean).join(' · ');
    return detail ? `${copy.location_name} (${detail})` : (copy.location_name || 'Another container');
  };

  const handleMoveBackHere = async (copy) => {
    if (!location?.id || movingId) return;
    const fromName = copy.location_name || 'Unsorted';
    if (copy.location_id && !window.confirm(`Move "${displayName(card)}" from "${fromName}" back into "${location.name}"?\n\nA reminder task will be created in Binder Updates Needed.`)) {
      return;
    }
    setMovingId(copy.entry_id);
    try {
      const res = await fetch(`/api/collection/${copy.entry_id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: location.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to move card');
      const place = body.placement?.label;
      showToast && showToast(
        place
          ? `Moved ${displayName(card)} → ${place}`
          : `Moved ${displayName(card)} into ${location.name}`
      );
      if (onAdded) onAdded();
      onClose();
    } catch (err) {
      showToast && showToast(err.message || 'Failed to move card');
    } finally {
      setMovingId(null);
    }
  };

  const tcgUrl = tcgplayerUrl(card);
  const cmUrl = cardmarketUrl(card);
  const fallbackSearch = !tcgUrl && !cmUrl ? searchUrl(card) : null;
  const variantMatch = Array.isArray(card.variants)
    ? card.variants.find(v => String(v.printing || '').toLowerCase() === String(printing || '').toLowerCase())
    : null;
  const priceVal = (variantMatch && variantMatch.price != null ? variantMatch.price : null)
    ?? card.price
    ?? card.price_trend
    ?? null;

  const handleAddToBinder = async (e) => {
    e.preventDefault();
    if (adding) return;
    setAdding(true);
    try {
      const qty = Math.max(1, Math.min(99, parseInt(quantity, 10) || 1));
      const res = await fetch('/api/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id: card.id,
          quantity: qty,
          condition,
          printing,
          language: 'English',
          location_id: location?.id || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to add card');
      const place = body.placement?.label;
      showToast && showToast(
        place
          ? `Added ${qty > 1 ? `${qty}× ` : ''}${displayName(card)} → ${place}`
          : `Added ${qty > 1 ? `${qty}× ` : ''}${displayName(card)}`
      );
      if (onAdded) onAdded();
      onClose();
    } catch (err) {
      showToast && showToast(err.message || 'Failed to add card');
    } finally {
      setAdding(false);
    }
  };

  return (
    <>
      <Modal
        onClose={onClose}
        label={displayName(card)}
        className="glass-panel"
        style={{
          width: '100%',
          maxWidth: '780px',
          maxHeight: '92vh',
          overflowY: 'auto',
          padding: '1.25rem',
          background: 'var(--bg-secondary, #0f172a)',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 260px) 1fr', gap: '1.25rem', alignItems: 'start' }}>
            {/* Left: Card Art */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setIsFullScreen(true)}
                onKeyDown={onActivateKey(() => setIsFullScreen(true))}
                style={{ position: 'relative', width: '100%', cursor: 'pointer', lineHeight: 0 }}
                title={t('inspector.zoomHint')}
              >
                <CardImage
                  card={card}
                  game={card.game}
                  alt={displayName(card)}
                  style={{ width: '100%', borderRadius: '10px', boxShadow: '0 10px 28px rgba(0,0,0,0.45)', display: 'block' }}
                />
                <span style={{
                  position: 'absolute', bottom: '8px', right: '8px',
                  background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)',
                  padding: '3px 7px', borderRadius: '6px', color: '#fff',
                  fontSize: '0.68rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px',
                  border: '1px solid rgba(255,255,255,0.18)',
                }}>
                  <Maximize2 size={11} /> Full Screen
                </span>
              </div>
              {slotLabel && (
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                  Reserved slot: <strong style={{ color: 'var(--text-secondary)' }}>{slotLabel}</strong>
                </div>
              )}
            </div>

            {/* Right: Info, Price, Links, Chart, Quick Add */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', minWidth: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ margin: 0, fontSize: '1.35rem', color: 'var(--text-strong)', wordBreak: 'break-word' }}>
                    {displayName(card)}
                  </h2>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                    {card.set_name || card.set_id}
                    {card.number ? ` • #${card.number}` : ''}
                    {card.rarity ? ` • ${card.rarity}` : ''}
                    {' • '}
                    {isOwnedElsewhere ? (
                      <span style={{ color: '#60a5fa', fontWeight: 700 }}>Stored Elsewhere</span>
                    ) : (
                      <span style={{ color: 'var(--accent-red)', fontWeight: 700 }}>Missing</span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-icon-only"
                  onClick={onClose}
                  aria-label={t('common.close')}
                  style={{ borderRadius: '50%', flexShrink: 0 }}
                >
                  <X size={16} />
                </button>
              </div>

              {isOwnedElsewhere && (
                <div style={{
                  display: 'flex', flexDirection: 'column', gap: '0.5rem',
                  padding: '0.7rem 0.8rem', borderRadius: 'var(--radius-sm)',
                  background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.35)',
                }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#93c5fd', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    You own {elsewhereCopies.length} {elsewhereCopies.length === 1 ? 'copy' : 'copies'} stored elsewhere
                  </div>
                  {elsewhereCopies.map((copy) => (
                    <div key={copy.entry_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.76rem' }}>
                      <div style={{ color: 'var(--text-primary)' }}>
                        <strong>{printingLabel(t, copy.printing || 'Normal', card.game)}</strong>
                        {' · '}
                        <span style={{ color: '#bfdbfe' }}>{formatElsewhereLabel(copy)}</span>
                      </div>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        {copy.location_id && onJumpToLocation && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => { onClose(); onJumpToLocation(copy.location_id, copy.entry_id); }}
                            style={{ fontSize: '0.7rem', padding: '0.22rem 0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                          >
                            <ArrowUpRight size={12} /> Go to {copy.location_name}
                          </button>
                        )}
                        {location?.id && (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={movingId === copy.entry_id}
                            onClick={() => handleMoveBackHere(copy)}
                            style={{ fontSize: '0.7rem', padding: '0.22rem 0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                          >
                            <ArrowDownLeft size={12} /> {movingId === copy.entry_id ? 'Moving…' : `Move to ${location.name}`}
                          </button>
                        )}
                        {onInspectEntry && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => { onClose(); onInspectEntry(copy.entry_id); }}
                            title="Inspect owned copy"
                            style={{ fontSize: '0.7rem', padding: '0.22rem 0.45rem', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}
                          >
                            <Eye size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Price readout */}
              <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    TCG Market Price
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-yellow)', marginTop: '0.1rem' }}>
                    {priceVal != null ? show(priceVal, card.price_currency).text : '—'}
                  </div>
                </div>
              </div>

              {/* Marketplace links */}
              {(tcgUrl || cmUrl || fallbackSearch) && (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {tcgUrl && (
                    <a
                      href={tcgUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary"
                      style={{ flex: '1 1 140px', justifyContent: 'center', fontSize: '0.78rem', padding: '0.45rem 0.7rem', textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} /> View on TCGplayer
                    </a>
                  )}
                  {cmUrl && (
                    <a
                      href={cmUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary"
                      style={{ flex: '1 1 140px', justifyContent: 'center', fontSize: '0.78rem', padding: '0.45rem 0.7rem', textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} /> Cardmarket
                    </a>
                  )}
                  {fallbackSearch && (
                    <a
                      href={fallbackSearch}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary"
                      style={{ flex: '1 1 140px', justifyContent: 'center', fontSize: '0.78rem', padding: '0.45rem 0.7rem', textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} /> Search Marketplace
                    </a>
                  )}
                </div>
              )}

              {/* Price History Chart */}
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(0,0,0,0.22)', border: '1px solid var(--border-glass)' }}>
                <PriceHistoryChart cardId={card.id} currency={card.price_currency} height={100} defaultRange="30d" />
              </div>

              {/* Quick Add to this Binder */}
              <form onSubmit={handleAddToBinder} style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                  Add to {location?.name || 'Binder'}
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <select
                    className="select-control"
                    aria-label={t('card.printing')}
                    value={printing}
                    onChange={(e) => setPrinting(e.target.value)}
                    style={{ flex: '1 1 130px', fontSize: '0.78rem', padding: '0.35rem 0.5rem' }}
                  >
                    {printings.map(p => (
                      <option key={p.value} value={p.value}>{printingLabel(t, p.value, card.game)}</option>
                    ))}
                  </select>
                  <select
                    className="select-control"
                    aria-label={t('card.condition')}
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                    style={{ flex: '1 1 120px', fontSize: '0.78rem', padding: '0.35rem 0.5rem' }}
                  >
                    {CONDITIONS.map(c => (
                      <option key={c} value={c}>{conditionLabel(t, c)}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    aria-label={t('card.quantity')}
                    className="input-control"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    style={{ width: '58px', fontSize: '0.78rem', padding: '0.35rem 0.4rem', textAlign: 'center' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button type="submit" className="btn btn-primary" disabled={adding} style={{ flex: '1 1 150px', fontSize: '0.8rem', padding: '0.45rem 0.8rem' }}>
                    <Plus size={14} /> {adding ? 'Adding…' : 'Add to Binder'}
                  </button>
                  <WishlistHeart card={card} showToast={showToast} variant="button" size={14} />
                  <AddToListSelect cardIds={[card.id]} game={card.game} showToast={showToast} style={{ fontSize: '0.75rem', maxWidth: '150px' }} />
                </div>
              </form>
            </div>
          </div>
        </div>
      </Modal>
      {isFullScreen && <CardImageZoom card={card} onClose={() => setIsFullScreen(false)} />}
    </>
  );
}
