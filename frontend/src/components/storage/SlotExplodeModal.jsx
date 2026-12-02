import { Layers } from 'lucide-react';
import Modal from '../Modal';
import CardImage from '../CardImage';
import { getPrintingBadgeStyle, getPrintingBadgeLabel, getFoilOverlayClass } from '../../utils/cardPrinting';
import { getCardRarityBorder } from '../../utils/cardRarity';
import { conditionLabel, printingLabel } from '../../utils/cardOptions';
import { displayName } from '../../utils/languages';
import { priceText } from '../../utils/formatPrice';
import { useFx } from '../../utils/useFx';
import { useT } from '../../utils/i18n';

// Exploded view of a binder pocket or box slot holding multiple cards. Shows
// every physical copy side-by-side (art, finish, condition, language, price)
// and lets the user click any copy to inspect/edit/move that single copy.
export default function SlotExplodeModal({ stack, onClose, onInspect }) {
  const { t } = useT();
  const { show } = useFx();
  if (!stack) return null;

  const { card, slotLabel, members = [] } = stack;
  const copies = members.length > 0 ? members : [card];

  const finishCounts = new Map();
  for (const m of copies) {
    const key = m.printing || 'Normal';
    finishCounts.set(key, (finishCounts.get(key) || 0) + (Number(m.quantity) || 1));
  }
  const finishSummary = Array.from(finishCounts.entries())
    .map(([finish, count]) => `${count}× ${printingLabel(t, finish, card?.game)}`)
    .join(' · ');

  return (
    <Modal
      onClose={onClose}
      label="Exploded slot view"
      className="glass-panel"
      style={{ width: '100%', maxWidth: '720px', maxHeight: '90vh', overflowY: 'auto', padding: '1.25rem', background: 'var(--bg-secondary, #0f172a)' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-strong)', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Layers size={18} style={{ color: 'var(--accent-yellow)' }} />
              {displayName(card)}
            </h3>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
              {slotLabel ? `${slotLabel} · ` : ''}
              {card?.set_name || ''}{card?.number ? ` #${card.number}` : ''} · <strong>{copies.length} cards</strong>
            </div>
            {finishSummary && (
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                {finishSummary}
              </div>
            )}
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose} style={{ fontSize: '0.78rem', padding: '0.35rem 0.7rem' }}>
            {t('common.close')}
          </button>
        </div>

        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
          Click any copy below to inspect, edit, or move that individual card.
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
            gap: '0.85rem',
            maxHeight: '62vh',
            overflowY: 'auto',
            padding: '0.15rem',
          }}
        >
          {copies.map((member, idx) => {
            const foilClass = getFoilOverlayClass(member.printing);
            const hasSpecialFinish = member.printing && member.printing !== 'Normal';
            return (
              <button
                key={member.entry_id || idx}
                type="button"
                onClick={() => {
                  onClose();
                  if (onInspect) {
                    onInspect({
                      ...member,
                      quantity: member.quantity || 1,
                      member_ids: member.entry_id ? [member.entry_id] : undefined,
                    });
                  }
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  padding: '0.5rem',
                  borderRadius: 'var(--radius-sm)',
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--border-glass)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: 'inherit',
                  transition: 'border-color 0.15s, transform 0.15s',
                }}
              >
                <div style={{ position: 'relative', width: '100%', aspectRatio: '0.718', borderRadius: '6px', overflow: 'hidden', ...getCardRarityBorder(member.rarity) }}>
                  <CardImage card={member} alt={displayName(member)} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                  {foilClass && <div className={foilClass} style={{ borderRadius: '5px' }} />}
                  <span style={{
                    position: 'absolute', top: '4px', left: '4px', zIndex: 10,
                    fontSize: '0.6rem', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                    background: 'rgba(0,0,0,0.75)', color: '#fff', border: '1px solid rgba(255,255,255,0.18)',
                  }}>
                    #{idx + 1}
                  </span>
                  {hasSpecialFinish && (
                    <span style={{
                      position: 'absolute', top: '4px', right: '4px', zIndex: 10,
                      fontSize: '0.58rem', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                      boxShadow: '0 2px 4px rgba(0,0,0,0.5)',
                      ...getPrintingBadgeStyle(member.printing),
                    }}>
                      {getPrintingBadgeLabel(member.printing, t)}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.18rem', fontSize: '0.72rem' }}>
                  <div style={{ fontWeight: 700, color: 'var(--text-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {printingLabel(t, member.printing || 'Normal', member.game)}
                  </div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: '0.68rem' }}>
                    {conditionLabel(t, member.condition || 'Near Mint')} · {member.language || 'English'}
                  </div>
                  <div style={{ color: 'var(--accent-yellow)', fontWeight: 700, fontSize: '0.72rem' }}>
                    {priceText(show(member.price_trend, member.price_currency))}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
