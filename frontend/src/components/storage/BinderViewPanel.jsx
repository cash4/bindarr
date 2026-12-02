import { useState, useEffect, useMemo, useRef } from 'react';
import { Image as ImageIcon, ArrowUpRight, Star, Eye, Layers, Inbox } from 'lucide-react';
import CompartmentView, { FocusedCardInfo } from '../CompartmentView';
import SlotExplodeModal from './SlotExplodeModal';
import MissingCardModal from './MissingCardModal';
import { binderSpread, printingLabel } from '../../utils/cardOptions';
import { displayName } from '../../utils/languages';
import { stackPocketCards } from '../../utils/stackTiles';
import { useT } from '../../utils/i18n';

const BARE_SET_RE = /^(?:mtg|lorcana|yugioh|riftbound|onepiece|swu|fab|digimon|sports)-/i;
const bareSetKey = (s) => String(s || '').trim().toLowerCase().replace(BARE_SET_RE, '');

// Find another fixed-slot binder that reserves a slot for this card's set + number
// (so a card sitting in a Toploader Binder knows its original "home" set binder).
function findHomeBinder(card, locations, currentLocId) {
  if (!card || !Array.isArray(locations)) return null;
  const cardSet = bareSetKey(card.set_id);
  const numStr = String(card.number || '').trim();
  if (!cardSet || !/^\d+$/.test(numStr)) return null;
  const n = parseInt(numStr, 10);
  if (n < 1) return null;
  for (const loc of locations) {
    if (!loc || Number(loc.id) === Number(currentLocId) || !loc.fixed_slots) continue;
    const ranges = parseFixedSlotRanges(loc.fixed_slots);
    if (!ranges) continue;
    for (const r of ranges) {
      if (bareSetKey(r.set_id) === cardSet) {
        const slot = r.start_slot + n - 1;
        if (slot <= r.end) return loc;
      }
    }
  }
  return null;
}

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
  showPrices = false, onToggleShowPrices = null,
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
      {onToggleShowPrices && (
        <label
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.74rem', color: 'var(--text-secondary)', cursor: 'pointer', margin: 0, userSelect: 'none' }}
          title="Show card market price badges on binder pockets"
        >
          <input
            type="checkbox"
            checked={showPrices}
            onChange={(e) => onToggleShowPrices(e.target.checked)}
            style={{ accentColor: 'var(--accent-yellow)', cursor: 'pointer' }}
          />
          <span>Prices</span>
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
  binderActiveEntryId, setBinderActiveEntryId, artByPage, showPrices = false, showToast, onCardAdded, onJumpToLocation,
}) {
  const { t } = useT();
  const [explodedStack, setExplodedStack] = useState(null);
  const [missingModal, setMissingModal] = useState(null);
  const [contextMenu, setContextMenu] = useState(null); // { x, y, card, slotLabel }
  const [setCatalogs, setSetCatalogs] = useState({}); // set_id -> cards[]
  // True 180° book-leaf page-turn state: keeps the previous spread on screen as
  // the front of the turning leaf while the new spread is revealed underneath.
  const settledRef = useRef({ locId: selectedLoc?.id, idx: activePageIndex });
  const [flip, setFlip] = useState(null); // { dir: 'next'|'prev', fromIdx, toIdx, key }
  const flipTimerRef = useRef(null);

  const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const clampedActive = Math.min(activePageIndex, Math.max(0, compartments.length - 1));

  // Derive active flip synchronously during render so Frame 1 NEVER paints flat
  // before the leaf starts turning.
  let activeFlip = flip;
  if (settledRef.current.locId !== selectedLoc?.id) {
    settledRef.current = { locId: selectedLoc?.id, idx: clampedActive };
    activeFlip = null;
  } else if (
    !reducedMotion
    && settledRef.current.idx !== clampedActive
    && (!activeFlip || activeFlip.toIdx !== clampedActive)
  ) {
    const fromIdx = activeFlip ? activeFlip.toIdx : settledRef.current.idx;
    if (fromIdx !== clampedActive) {
      activeFlip = {
        dir: clampedActive > fromIdx ? 'next' : 'prev',
        fromIdx,
        toIdx: clampedActive,
        key: `${selectedLoc?.id}-${fromIdx}-${clampedActive}`,
      };
    }
  }

  useEffect(() => {
    if (!activeFlip) {
      settledRef.current = { locId: selectedLoc?.id, idx: clampedActive };
      if (flip) setFlip(null);
      return undefined;
    }
    if (!flip || flip.key !== activeFlip.key) {
      setFlip(activeFlip);
    }
    if (flipTimerRef.current) clearTimeout(flipTimerRef.current);
    flipTimerRef.current = setTimeout(() => {
      settledRef.current = { locId: selectedLoc?.id, idx: activeFlip.toIdx };
      setFlip(null);
    }, 520);
    return () => {
      if (flipTimerRef.current) clearTimeout(flipTimerRef.current);
    };
  }, [activeFlip?.key, clampedActive, selectedLoc?.id]);

  const finishFlip = () => {
    if (flipTimerRef.current) clearTimeout(flipTimerRef.current);
    settledRef.current = { locId: selectedLoc?.id, idx: clampedActive };
    setFlip(null);
  };

  // Preload card images for the immediately adjacent spread/pages so turning a
  // page never flashes blank images while they download.
  useEffect(() => {
    if (!compartments || compartments.length <= 1) return;
    const neighborIdxs = isMobile
      ? [clampedActive - 1, clampedActive + 1]
      : [clampedActive - 2, clampedActive - 1, clampedActive + 1, clampedActive + 2];
    const seen = new Set();
    for (const idx of neighborIdxs) {
      const comp = compartments[idx];
      if (!comp) continue;
      for (const c of (cardsByCompartment.get(comp.id) || [])) {
        if (c?.image_url && !seen.has(c.image_url)) {
          seen.add(c.image_url);
          const img = new Image();
          img.src = c.image_url;
        }
      }
    }
  }, [clampedActive, compartments, cardsByCompartment, isMobile]);

  const fixedRanges = useMemo(() => parseFixedSlotRanges(selectedLoc?.fixed_slots), [selectedLoc?.fixed_slots]);
  const fixedSetIdsKey = fixedRanges ? fixedRanges.map(r => r.set_id).join(',') : '';

  useEffect(() => {
    if (!contextMenu) return undefined;
    const close = () => setContextMenu(null);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!fixedRanges || fixedRanges.length === 0) return undefined;
    let cancelled = false;
    const game = selectedLoc?.game && selectedLoc.game !== 'all' ? selectedLoc.game : 'pokemon';
    for (const r of fixedRanges) {
      const bareSet = bareSetKey(r.set_id);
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
          setSetCatalogs(prev => ({ ...prev, [r.set_id]: enriched }));
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [fixedSetIdsKey, selectedLoc?.game, cardsInActiveLocation.length]);

  const handleMoveCardToContainer = async (card, targetLoc) => {
    if (!card?.entry_id) return;
    const destName = targetLoc ? targetLoc.name : 'Unsorted';
    const msg = targetLoc
      ? `Move "${displayName(card)}" from "${selectedLoc.name}" to "${destName}"?\n\nA reminder task will be created in Binder Updates Needed.`
      : `Move "${displayName(card)}" from "${selectedLoc.name}" back to Unsorted?\n\nA reminder task will be created in Binder Updates Needed.`;
    if (!window.confirm(msg)) return;
    try {
      const res = await fetch(`/api/collection/${card.entry_id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: targetLoc ? targetLoc.id : null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to move card');
      const place = body.placement?.label;
      showToast && showToast(
        place
          ? `Moved ${displayName(card)} → ${place}`
          : `Moved ${displayName(card)} to ${destName}`
      );
      if (onCardAdded) onCardAdded();
    } catch (err) {
      showToast && showToast(err.message || 'Failed to move card');
    }
  };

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
        if (!pageMap.has(pocketIdx)) {
          const elsewhereCopies = (card.owned_locations || []).filter(ol => Number(ol.location_id) !== Number(selectedLoc?.id));
          pageMap.set(pocketIdx, { ...card, _elsewhereCopies: elsewhereCopies });
        }
      }
    }
    return out;
  }, [fixedRanges, setCatalogs, fullPages, selectedLoc?.id]);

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
    showPrices,
    artPockets: artByPage.get(c.id) || null,
    missingPockets: missingByPage.get(c.id) || null,
    onMissingCardClick: (card, slotPos) => setMissingModal({
      card,
      elsewhereCopies: card._elsewhereCopies || [],
      slotLabel: `${c.display_label || `Page ${c.idx}`} · Slot ${slotPos}`,
    }),
    onCardContextMenu: (e, card, slotPos) => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      setContextMenu({
        x: Math.min(e.clientX, vw - 260),
        y: Math.min(e.clientY, vh - 320),
        card,
        slotLabel: `${c.display_label || `Page ${c.idx}`} · Slot ${slotPos}`,
      });
    },
  });

  const staticPageProps = (c, i) => ({ ...pageProps(c, i), dropEnabled: false });

  let binderPages;
  if (isMobile) {
    const targetIdx = clampedActive;
    const activePage = compartments[targetIdx];
    if (!activePage) return null;
    const prevPage = activeFlip ? compartments[Math.min(activeFlip.fromIdx, compartments.length - 1)] : null;
    binderPages = (
      <div
        className="binder-page-container binder-flip-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        style={{ touchAction: 'pan-y' }}
      >
        {/* Base page underneath */}
        <div className="binder-page-left" style={{ width: '100%' }}>
          <CompartmentView
            {...(activeFlip?.dir === 'prev' && prevPage ? staticPageProps(prevPage, activeFlip.fromIdx) : pageProps(activePage, targetIdx))}
            locationType={selectedLoc.type}
          />
        </div>
        {/* Turning page leaf */}
        {activeFlip && prevPage && (
          <div
            key={activeFlip.key}
            className={`binder-mobile-leaf ${activeFlip.dir === 'next' ? 'binder-mobile-leaf-next' : 'binder-mobile-leaf-prev'}`}
            onAnimationEnd={finishFlip}
          >
            <div className="binder-leaf-face binder-leaf-front">
              <CompartmentView
                {...staticPageProps(activeFlip.dir === 'next' ? prevPage : activePage, activeFlip.dir === 'next' ? activeFlip.fromIdx : targetIdx)}
                locationType={selectedLoc.type}
              />
              <div className="binder-leaf-sheen" />
            </div>
          </div>
        )}
      </div>
    );
  } else {
    const newSpread = binderSpread(clampedActive);
    const oldSpread = activeFlip ? binderSpread(Math.min(activeFlip.fromIdx, compartments.length - 1)) : null;
    const isFlipping = !!(activeFlip && oldSpread && (oldSpread.leftIdx !== newSpread.leftIdx || oldSpread.rightIdx !== newSpread.rightIdx));

    // Underneath spread during a flip:
    //   Next: left = OLD left, right = NEW right (revealed as leaf turns left)
    //   Prev: left = NEW left (revealed as leaf turns right), right = OLD right
    const baseLeftIdx = isFlipping && activeFlip.dir === 'next' ? oldSpread.leftIdx : newSpread.leftIdx;
    const baseRightIdx = isFlipping && activeFlip.dir === 'prev' ? oldSpread.rightIdx : newSpread.rightIdx;
    const baseLeft = baseLeftIdx >= 0 ? compartments[baseLeftIdx] : null;
    const baseRight = baseRightIdx >= 0 ? compartments[baseRightIdx] : null;

    // Turning leaf faces:
    //   Next (right -> left across spine): front = OLD right, back = NEW left
    //   Prev (left -> right across spine): front = OLD left,  back = NEW right
    const leafFrontIdx = isFlipping ? (activeFlip.dir === 'next' ? oldSpread.rightIdx : oldSpread.leftIdx) : -1;
    const leafBackIdx = isFlipping ? (activeFlip.dir === 'next' ? newSpread.leftIdx : newSpread.rightIdx) : -1;
    const leafFront = leafFrontIdx >= 0 ? compartments[leafFrontIdx] : null;
    const leafBack = leafBackIdx >= 0 ? compartments[leafBackIdx] : null;

    binderPages = (
      <div
        className="binder-page-container binder-flip-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        style={{ touchAction: 'pan-y' }}
      >
        <div className="binder-page-left">
          {baseLeft && <CompartmentView {...(isFlipping ? staticPageProps(baseLeft, baseLeftIdx) : pageProps(baseLeft, baseLeftIdx))} locationType={selectedLoc.type} />}
        </div>
        <div className="binder-spine" />
        <div className="binder-page-right">
          {baseRight && <CompartmentView {...(isFlipping ? staticPageProps(baseRight, baseRightIdx) : pageProps(baseRight, baseRightIdx))} locationType={selectedLoc.type} />}
        </div>

        {/* Real 180° two-sided turning leaf */}
        {isFlipping && (
          <div
            key={activeFlip.key}
            className={`binder-flip-leaf ${activeFlip.dir === 'next' ? 'binder-flip-leaf-next' : 'binder-flip-leaf-prev'}`}
            onAnimationEnd={finishFlip}
          >
            <div className="binder-leaf-face binder-leaf-front">
              {leafFront && <CompartmentView {...staticPageProps(leafFront, leafFrontIdx)} locationType={selectedLoc.type} />}
              <div className="binder-leaf-sheen" />
            </div>
            <div className="binder-leaf-face binder-leaf-back">
              {leafBack && <CompartmentView {...staticPageProps(leafBack, leafBackIdx)} locationType={selectedLoc.type} />}
              <div className="binder-leaf-sheen" />
            </div>
          </div>
        )}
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
          elsewhereCopies={missingModal.elsewhereCopies || []}
          onClose={() => setMissingModal(null)}
          onAdded={onCardAdded}
          onJumpToLocation={onJumpToLocation}
          onInspectEntry={(entryId) => setInspectorCard({ entry_id: entryId })}
          showToast={showToast}
        />
      )}
      {contextMenu && (() => {
        const { x, y, card, slotLabel } = contextMenu;
        const homeLoc = findHomeBinder(card, locations, selectedLoc.id);
        const otherLocs = (locations || [])
          .filter(l => Number(l.id) !== Number(selectedLoc.id) && !l.locked && (!homeLoc || Number(l.id) !== Number(homeLoc.id)))
          .filter(l => !l.game || l.game === 'all' || !card.game || l.game === card.game);
        const isStacked = (card.members && card.members.length > 1) || (card.quantity > 1);
        const menuItemStyle = {
          width: '100%', textAlign: 'left', padding: '0.45rem 0.65rem', borderRadius: '6px',
          background: 'transparent', border: 'none', color: 'var(--text-primary)',
          fontSize: '0.76rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.45rem',
        };
        return (
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed', top: `${Math.max(8, y)}px`, left: `${Math.max(8, x)}px`, zIndex: 9999,
              width: '250px', maxHeight: '70vh', overflowY: 'auto',
              background: 'var(--bg-secondary, #0f172a)', border: '1px solid var(--border-glass-hover)',
              borderRadius: '10px', boxShadow: '0 14px 36px rgba(0,0,0,0.65)', padding: '0.4rem',
              display: 'flex', flexDirection: 'column', gap: '0.15rem',
            }}
          >
            <div style={{ padding: '0.35rem 0.55rem', borderBottom: '1px solid var(--border-glass)', marginBottom: '0.2rem' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-strong)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {displayName(card)}
              </div>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
                {printingLabel(t, card.printing || 'Normal', card.game)} · {slotLabel}
              </div>
            </div>
            <button type="button" style={menuItemStyle} onClick={() => { setContextMenu(null); setInspectorCard(card); }}>
              <Eye size={13} /> Inspect / Edit Card
            </button>
            {isStacked && (
              <button
                type="button"
                style={menuItemStyle}
                onClick={() => {
                  setContextMenu(null);
                  setExplodedStack({
                    card,
                    slotLabel,
                    members: card.members && card.members.length > 0 ? card.members : [card],
                  });
                }}
              >
                <Layers size={13} style={{ color: 'var(--accent-yellow)' }} /> Explode Stack (&times;{card.members?.length || card.quantity})
              </button>
            )}
            <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', padding: '0.35rem 0.55rem 0.1rem', borderTop: '1px solid var(--border-glass)', marginTop: '0.15rem' }}>
              Move to container
            </div>
            {homeLoc && (
              <button
                type="button"
                style={{ ...menuItemStyle, background: 'rgba(250,204,21,0.12)', color: '#fde047', fontWeight: 700 }}
                onClick={() => { setContextMenu(null); handleMoveCardToContainer(card, homeLoc); }}
              >
                <Star size={13} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Home: {homeLoc.name}
                </span>
              </button>
            )}
            {otherLocs.map(loc => (
              <button
                key={loc.id}
                type="button"
                style={menuItemStyle}
                onClick={() => { setContextMenu(null); handleMoveCardToContainer(card, loc); }}
              >
                <ArrowUpRight size={13} style={{ color: '#60a5fa', flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {loc.name}
                </span>
              </button>
            ))}
            <button
              type="button"
              style={{ ...menuItemStyle, color: 'var(--text-secondary)', borderTop: '1px solid var(--border-glass)', marginTop: '0.15rem', paddingTop: '0.45rem' }}
              onClick={() => { setContextMenu(null); handleMoveCardToContainer(card, null); }}
            >
              <Inbox size={13} /> Move to Unsorted
            </button>
          </div>
        );
      })()}
    </div>
  );
}
