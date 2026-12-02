import { useState, useEffect, useMemo } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import CompartmentView, { FocusedCardInfo } from '../CompartmentView';
import SlotExplodeModal from './SlotExplodeModal';
import MissingCardModal from './MissingCardModal';
import { binderSpread } from '../../utils/cardOptions';
import { displayName } from '../../utils/languages';
import { stackPocketCards } from '../../utils/stackTiles';
import { useT } from '../../utils/i18n';

function parseFixedSlotRanges(stored) {
  if (!stored) return null;
  let list = stored;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return null; }
  }
  if (!Array.isArray(list) || list.length === 0) return null;
  const sorted = list
    .map(e => ({
      set_id: String(e?.set_id || '').trim(),
      start_slot: Number(e?.start_slot) || 1,
      max_number: e?.max_number ? Number(e.max_number) : null,
    }))
    .filter(e => e.set_id)
    .sort((a, b) => a.start_slot - b.start_slot);
  return sorted.map((e, i) => ({
    ...e,
    end: e.max_number
      ? e.start_slot + e.max_number - 1
      : (sorted[i + 1] ? sorted[i + 1].start_slot - 1 : Infinity),
  }));
}

// A binder's page layout: the page navigator above it (with the artwork
// button), and the open page or spread with the focused card's details below.
// Page index, handlers and drag state all belong to LocationManager.

export function BinderPageNav({
  compartments, activePageIndex, setActivePageIndex, isMobile, selectedLoc,
  handleAddCompartment, artworkAvailable, setArtworkOpen,
  hideEmptyPages = false, onToggleHideEmpty = null, totalPageCount = null,
}) {
  const { t } = useT();
  const total = totalPageCount ?? compartments.length;
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', flexWrap: 'wrap', margin: '0.2rem 0', background: 'rgba(0,0,0,0.1)', padding: '0.4rem', borderRadius: 'var(--radius-sm)' }}>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={activePageIndex <= 0}
        onClick={() => setActivePageIndex(prev => {
          if (isMobile) return Math.max(0, prev - 1);
          const { spread } = binderSpread(prev);
          return spread <= 1 ? 0 : (spread - 1) * 2 - 1;
        })}
        style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
      >
        {t('loc.prev')}
      </button>
      <select
        className="select-control"
        value={Math.min(activePageIndex, Math.max(0, compartments.length - 1))}
        onChange={(e) => {
          if (e.target.value === '__add_new__') {
            handleAddCompartment();
          } else {
            setActivePageIndex(parseInt(e.target.value, 10));
          }
        }}
        style={{ fontSize: '0.75rem', padding: '0.15rem 0.35rem', fontWeight: 600 }}
      >
        {compartments.map((c, idx) => (
          <option key={c.id} value={idx}>
            {c.display_label || t('loc.pageName', { number: c.idx || (idx + 1) })} ({c.idx || (idx + 1)}/{total})
          </option>
        ))}
        <option value="__add_new__" disabled={!!selectedLoc.locked}>+ {t('loc.addPage')}</option>
      </select>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={isMobile
          ? activePageIndex >= compartments.length - 1
          : binderSpread(activePageIndex).spread * 2 + 1 >= compartments.length}
        onClick={() => setActivePageIndex(prev => {
          // Next spread's left page — the opening spread has none, so
          // stepping off page 1 lands on page 2.
          const next = isMobile ? prev + 1 : binderSpread(prev).spread * 2 + 1;
          return next < compartments.length ? next : prev;
        })}
        style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
      >
        {t('loc.next')}
      </button>
      {onToggleHideEmpty && total > 1 && (
        <label
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.74rem', color: 'var(--text-secondary)', cursor: 'pointer', margin: 0, userSelect: 'none' }}
          title="Hide binder pages that currently have no owned cards"
        >
          <input
            type="checkbox"
            checked={hideEmptyPages}
            onChange={(e) => onToggleHideEmpty(e.target.checked)}
            style={{ accentColor: 'var(--type-grass)', cursor: 'pointer' }}
          />
          <span>
            Hide empty{hideEmptyPages ? ` (${compartments.length}/${total})` : ''}
          </span>
        </label>
      )}
      {artworkAvailable && <button
        type="button"
        className="btn btn-secondary"
        onClick={() => setArtworkOpen(true)}
        title={t('binderArt.title')}
        style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
      >
        <ImageIcon size={14} /> {t('binderArt.open')}
      </button>}
    </div>
  );
}

export default function BinderViewPanel({
  compartments, allCompartments = null, cardsByCompartment, cardsInActiveLocation, selectedLoc, locations, setsList,
  isMobile, activePageIndex, handleTouchStart, handleTouchEnd,
  handleAddCompartment, handleReorderCompartment, handleMoveCompartmentToBinder, handleRenameCompartment,
  handleSetCapacity, handleRemoveCompartment, handleToggleCompartmentLock, openCompartmentRules,
  setInspectorCard, handleDeleteCard, handleMoveCard,
  currentRecSpot, recCard, focusEntryId, storage,
  moveMode, pickedEntryId, handlePickCard, handlePlaceSlot, dndEnabled,
  binderActiveEntryId, setBinderActiveEntryId, artByPage, showToast, onCardAdded,
}) {
  const { t } = useT();
  const [explodedStack, setExplodedStack] = useState(null);
  const [missingModal, setMissingModal] = useState(null);
  const [setCatalogs, setSetCatalogs] = useState({}); // set_id -> cards[]

  const fixedRanges = useMemo(() => parseFixedSlotRanges(selectedLoc?.fixed_slots), [selectedLoc?.fixed_slots]);
  const fixedSetIdsKey = fixedRanges ? fixedRanges.map(r => r.set_id).join(',') : '';

  useEffect(() => {
    if (!fixedRanges || fixedRanges.length === 0) return undefined;
    let cancelled = false;
    const game = selectedLoc?.game && selectedLoc.game !== 'all' ? selectedLoc.game : 'pokemon';
    for (const r of fixedRanges) {
      if (setCatalogs[r.set_id]) continue;
      const bareSet = r.set_id.replace(/^(mtg|lorcana|yugioh|riftbound|onepiece|swu|fab|digimon)-/i, '');
      fetch(`/api/set-completion?game=${encodeURIComponent(game)}&set=${encodeURIComponent(bareSet)}&lang=en`)
        .then(res => (res.ok ? res.json() : null))
        .then(payload => {
          if (cancelled || !payload || !Array.isArray(payload.cards)) return;
          const setInfo = payload.set || {};
          const enriched = payload.cards.map(c => ({
            ...c,
            game: payload.game || game,
            set_id: setInfo.id || r.set_id,
            set_name: setInfo.name || c.set_name || r.set_id,
            price_trend: c.price ?? c.price_trend ?? null,
          }));
          setSetCatalogs(prev => (prev[r.set_id] ? prev : { ...prev, [r.set_id]: enriched }));
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedSetIdsKey, selectedLoc?.game]);

  // Map compartmentId -> Map<pocketIdx (0-based), missingCard> for fixed-slot binders.
  // Always computed against the full physical page list (allCompartments) so
  // hiding empty pages never shifts the reserved card numbers on visible pages.
  const fullPages = allCompartments || compartments;
  const missingByPage = useMemo(() => {
    const out = new Map();
    if (!fixedRanges || fixedRanges.length === 0 || fullPages.length === 0) return out;
    const ordered = [...fullPages].sort((a, b) => a.idx - b.idx);
    const pageSpans = [];
    let nextSlot = 1;
    for (const c of ordered) {
      const cap = c.capacity || 9;
      pageSpans.push({ id: c.id, start: nextSlot, end: nextSlot + cap - 1 });
      nextSlot += cap;
    }
    for (const range of fixedRanges) {
      const cards = setCatalogs[range.set_id];
      if (!cards || cards.length === 0) continue;
      for (const card of cards) {
        const numStr = String(card.number || '').trim();
        if (!/^\d+$/.test(numStr)) continue;
        const n = parseInt(numStr, 10);
        if (n < 1) continue;
        const globalSlot = range.start_slot + n - 1;
        if (globalSlot > range.end) continue;
        const span = pageSpans.find(s => globalSlot >= s.start && globalSlot <= s.end);
        if (!span) continue;
        const pocketIdx = globalSlot - span.start;
        let pageMap = out.get(span.id);
        if (!pageMap) { pageMap = new Map(); out.set(span.id, pageMap); }
        if (!pageMap.has(pocketIdx)) pageMap.set(pocketIdx, card);
      }
    }
    return out;
  }, [fixedRanges, setCatalogs, fullPages]);

  if (compartments.length === 0) return null;
  const pageProps = (c, i) => ({
    compartment: c,
    cards: cardsByCompartment.get(c.id) || [],
    allowStacking: !!selectedLoc.allow_stacking,
    mixFinishes: !!selectedLoc.stack_mix_finishes,
    pageColumns: selectedLoc.page_columns,
    sortOrder: selectedLoc.sort_order,
    setsList,
    canRemove: i === compartments.length - 1 && compartments.length > 1 && (cardsByCompartment.get(c.id) || []).length === 0,
    moveTargets: compartments,
    moveTargetLocations: locations.filter(loc => loc.id !== selectedLoc.id && loc.type === 'Binder' && !loc.locked),
    reorderTargets: compartments.filter(page => page.id !== c.id),
    onInsertBefore: () => handleAddCompartment({ before_id: c.id }),
    onInsertAfter: () => handleAddCompartment({ after_id: c.id }),
    onReorderBefore: (targetId) => handleReorderCompartment(c.id, { before_id: targetId }),
    onReorderAfter: (targetId) => handleReorderCompartment(c.id, { after_id: targetId }),
    onMoveToLocation: (targetLocationId) => handleMoveCompartmentToBinder(c.id, targetLocationId),
    onRename: (label) => handleRenameCompartment(c.id, label),
    onSetCapacity: (cap) => handleSetCapacity(c.id, cap),
    onRemove: () => handleRemoveCompartment(c.id),
    onToggleLock: () => handleToggleCompartmentLock(c.id, !c.locked),
    containerLocked: !!selectedLoc.locked,
    onCardClick: setInspectorCard,
    onDeleteCard: handleDeleteCard,
    onMoveCard: handleMoveCard,
    recommendedSpot: currentRecSpot && currentRecSpot.compartment_id === c.id ? {
      index: Math.floor(currentRecSpot.position / 1000) - 1,
      image_url: recCard?.image_url,
      name: recCard ? displayName(recCard) : undefined,
      set_name: recCard?.set_name,
      card: recCard
    } : null,
    focusEntryId,
    selectMode: storage.selectMode,
    selectedIds: storage.selectedIds,
    onCardLongPress: storage.arm,
    onCardToggle: storage.toggleSelect,
    onEditRules: openCompartmentRules,
    placementMode: moveMode,
    pickedEntryId,
    onPickCard: handlePickCard,
    onPlaceSlot: handlePlaceSlot,
    dropEnabled: dndEnabled,
    activeEntryId: binderActiveEntryId,
    onActiveEntryIdChange: setBinderActiveEntryId,
    hideFocusedCardInfo: true,
    artPockets: artByPage.get(c.id) || null,
    missingPockets: missingByPage.get(c.id) || null,
    onMissingCardClick: (card, slotPos) => setMissingModal({
      card,
      slotLabel: `${c.display_label || `Page ${c.idx}`} · Slot ${slotPos}`,
    }),
  });

  let binderPages;
  if (isMobile) {
    const targetIdx = Math.min(activePageIndex, compartments.length - 1);
    const activePage = compartments[targetIdx];
    if (!activePage) return null;
    binderPages = (
      <div
        className="binder-page-container"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        style={{ touchAction: 'pan-y' }}
      >
        <div className="binder-page-left" style={{ width: '100%' }}>
          <CompartmentView {...pageProps(activePage, targetIdx)} locationType={selectedLoc.type} />
        </div>
      </div>
    );
  } else {
    const { leftIdx, rightIdx } = binderSpread(Math.min(activePageIndex, compartments.length - 1));
    const left = leftIdx >= 0 ? compartments[leftIdx] : null;
    const right = compartments[rightIdx];

    // The missing half of an opening or closing spread still holds
    // its side of the binder, so the page that is there stays on
    // its own side of the spine instead of sliding across it.
    binderPages = (
      <div className="binder-page-container">
        <div className="binder-page-left">
          {left && <CompartmentView {...pageProps(left, leftIdx)} locationType={selectedLoc.type} />}
        </div>
        <div className="binder-spine" />
        <div className="binder-page-right">
          {right && <CompartmentView {...pageProps(right, rightIdx)} locationType={selectedLoc.type} />}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {binderPages}
      {(() => {
        if (!binderActiveEntryId) return null;
        const activeCard = cardsInActiveLocation.find(c => c.entry_id === binderActiveEntryId);
        if (!activeCard) return null;
        const compCards = cardsByCompartment.get(activeCard.compartment_id) || [];
        const stackedTiles = selectedLoc.allow_stacking
          ? stackPocketCards(compCards, { mixFinishes: !!selectedLoc.stack_mix_finishes })
          : compCards;
        const activeTile = stackedTiles.find(c => c.entry_id === binderActiveEntryId || (c.member_ids && c.member_ids.includes(binderActiveEntryId)));
        const slotNumber = activeTile && activeTile.position > 0
          ? Math.floor(activeTile.position / 1000)
          : (compCards.findIndex(c => c.entry_id === binderActiveEntryId) + 1);
        const stackCount = activeTile?.members?.length || activeTile?.quantity || activeCard.quantity || 1;
        const activeComp = compartments.find(c => c.id === activeCard.compartment_id);
        const openExplode = stackCount > 1 && activeTile ? () => setExplodedStack({
          card: activeTile,
          slotLabel: [activeComp?.display_label || '', `Slot ${slotNumber}`].filter(Boolean).join(' · '),
          members: activeTile.members && activeTile.members.length > 0 ? activeTile.members : [activeTile],
        }) : null;
        
        const moveSelect = selectedLoc.sort_order === 'custom' && compartments.length > 1 ? (
          <select
            className="select-control"
            value=""
            onChange={(e) => { if (e.target.value) handleMoveCard(activeCard.entry_id, parseInt(e.target.value, 10)); }}
            aria-label={t('compartment.moveTo')}
            style={{ fontSize: '0.65rem', padding: '0.15rem 0.3rem', width: '110px', flexShrink: 0 }}
          >
            <option value="">{t('compartment.moveTo')}</option>
            {compartments.filter(t => t.id !== activeCard.compartment_id).map(t => (
              <option key={t.id} value={t.id}>{t.display_label}</option>
            ))}
          </select>
        ) : null;
        
        return (
          <FocusedCardInfo
            card={activeTile || activeCard}
            slotNumber={slotNumber}
            moveSelect={moveSelect}
            stackCount={stackCount}
            onExplode={openExplode}
          />
        );
      })()}
      {explodedStack && (
        <SlotExplodeModal
          stack={explodedStack}
          onClose={() => setExplodedStack(null)}
          onInspect={setInspectorCard}
        />
      )}
      {missingModal && (
        <MissingCardModal
          card={missingModal.card}
          location={selectedLoc}
          slotLabel={missingModal.slotLabel}
          onClose={() => setMissingModal(null)}
          onAdded={onCardAdded}
          showToast={showToast}
        />
      )}
    </div>
  );
}
