import { memo, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Search, RefreshCw, ShoppingCart, Plus, Minus, Trash2, X, Heart, LayoutGrid, List } from 'lucide-react';
import CardImage from './CardImage';
import CardImageZoom from './CardImageZoom';
import CardZoomControl from './CardZoomControl';
import AddToListSelect from './AddToListSelect';
import WishlistHeart, { AddSelectedToWishlist } from './WishlistHeart';
import UnpublishedSetsNotice from './UnpublishedSetsNotice';
import SelectionBar, { BarDivider } from './SelectionBar';
import { useT } from '../utils/i18n';
import { useShownTrigger } from '../utils/useShownTrigger';
import { onActivateKey } from '../utils/a11y';
import { priceText } from '../utils/formatPrice';
import { useFx } from '../utils/useFx';
import { totalPrices } from '../utils/convertPrice';
import { GAMES, defaultGame, gameOptions, showGamePicker } from '../utils/games';
import { getLanguagesForGame, displayName, langName } from '../utils/languages';
import { getPrintingBadgeLabel, getPrintingBadgeStyle, getFoilOverlayClass } from '../utils/cardPrinting';
import { printingLabel } from '../utils/cardOptions';
import { useFinishes } from '../utils/useCustomFinishes';
import { filterCards, isComplete, purchaseList, valueParts, cardAttributes, isRookieCard, shortAttributeLabel, expandDisplayRows } from '../utils/setCompletion';
import { buildMassEntry, massEntryPage } from '../utils/tcgMassEntryUrl';
import { useTabParam, setTabParam } from '../utils/router';
import { setParam, parseSetParam } from '../utils/routes';
import { isEditableTarget, printingForShortcutKey, shortcutHintsForGame, measureGridColumns, nextGridIndex } from '../utils/cardShortcuts';

// Every game's set-id prefix ('mtg-', 'yugioh-'...), stripped for display. From the
// registry, so a new game's codes do not show up with the prefix on screen.
const SET_PREFIX_RE = new RegExp(`^(?:${GAMES.map(g => g.setIdPrefix).filter(Boolean).map(p => p.replace(/[^a-z0-9]/gi, '')).join('|')})-`);

// Every card in one set, owned or not (GET /api/set-completion). Shown as
// Collection's Browse view: pick a game and a set, see every card in it.
//
// Owned cards are in full colour with the number of copies; missing ones are
// greyed out with their price, so the gaps in a binder can be read at a glance.
// The heart on each card puts it on the default Wishlist; Select picks several
// (or every missing one) for the Wishlist or any other list.
// The counting is the server's: this view only switches between its two answers
// (cards, or every printing of every card for a Pokémon master set) and filters.
//
// `focusSet` ({ setId, game?, lang? }) is how the dashboard's set-progress list
// opens a set here; a new object each time, so the same set can be reopened.
function SetCompletion({ active = true, focusSet, statsTrigger, onAddSuccess, showToast }) {
  const { t } = useT();
  // Ownership is re-read when cards change elsewhere, but only once this tab is
  // shown: a hidden Browse tab does not refetch on every scan.
  const shownTrigger = useShownTrigger(statsTrigger, active);
  const { fx, currency: displayCurrency, show: showPrice } = useFx();
  const [game, setGame] = useState(() => defaultGame());
  const [lang, setLang] = useState('en');
  const [sportFilter, setSportFilter] = useState('');
  const [sets, setSets] = useState([]);
  const [mySets, setMySets] = useState([]);
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [target, setTarget] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [show, setShow] = useState('all');
  const [variants, setVariants] = useState(false);
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'list'
  const [rowDrafts, setRowDrafts] = useState({}); // rowKey -> { printing, qty }
  const [cardQuery, setCardQuery] = useState('');
  const [rarityFilter, setRarityFilter] = useState('');
  const [wishlistedOnly, setWishlistedOnly] = useState(false);
  const [rookiesOnly, setRookiesOnly] = useState(false);
  const [suspectPriceOnly, setSuspectPriceOnly] = useState(false);
  const [sortBy, setSortBy] = useState('number');
  const [refreshingPrices, setRefreshingPrices] = useState(false);
  const [zoom, setZoom] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [addingIds, setAddingIds] = useState(() => new Set());
  const [bulkAdding, setBulkAdding] = useState(false);
  const [bulkRemoving, setBulkRemoving] = useState(false);
  const [bulkPrinting, setBulkPrinting] = useState('Normal');
  const [bulkQty, setBulkQty] = useState(1);
  // Optional destination container for click-to-add and bulk-add ('' = Unsorted).
  const [locations, setLocations] = useState([]);
  const [targetLocationId, setTargetLocationId] = useState('');
  // Keyboard cursor & multi-press rapid-add burst state.
  const [kbdIndex, setKbdIndex] = useState(-1);
  const [burstBadge, setBurstBadge] = useState({});
  const gridRef = useRef(null);
  const burstRef = useRef(new Map());
  const seq = useRef(0);
  const setsKeyRef = useRef(`${game}/${lang}`);

  // A selection and in-set filters belong to the set they were made in.
  const setKey = target ? `${target.game}/${target.set}/${target.lang}` : '';
  const [selectionKey, setSelectionKey] = useState(setKey);
  if (setKey !== selectionKey) {
    setSelectionKey(setKey);
    setSelected(new Set());
    setCardQuery('');
    setRarityFilter('');
    setWishlistedOnly(false);
    setRookiesOnly(false);
    setSortBy('number');
    setKbdIndex(-1);
  }
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); };
  const toggleSelected = (id) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  useEffect(() => {
    if (focusSet && focusSet.setId) {
      setTarget({ set: focusSet.setId, game: focusSet.game || null, lang: focusSet.lang || null });
    }
  }, [focusSet]);

  // The open set is in the URL (/sets/:game/:set[/:lang]), so a reload or a link
  // reopens it and Back returns to the set before. A dashboard link may not name
  // the game; the URL is written once the answer does.
  const routeParam = useTabParam('sets');
  const shownGame = (target && target.game) || (data && data.game) || null;
  const shownLang = (target && target.lang) || (data && data.lang) || null;
  const shownParam = target ? setParam({ game: shownGame, set: target.set, lang: shownLang }) : null;
  const prevTargetRef = useRef(null);
  useEffect(() => {
    const route = parseSetParam(routeParam);
    if (route) {
      if (routeParam === shownParam || (target && target.set === route.set && !shownGame)) return;
      setGame(route.game);
      setLang(route.lang);
      setTarget({ set: route.set, game: route.game, lang: route.lang });
      setShow('all');
    } else if (target) {
      setTarget(null);
      setData(null);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the URL only
  }, [routeParam]);
  useEffect(() => {
    const prev = prevTargetRef.current;
    prevTargetRef.current = target;
    if (target) {
      // Opening the first set from the bare tab replaces it; a set after a set is
      // a new step for Back.
      if (shownParam && shownParam !== routeParam) setTabParam('sets', shownParam, { replace: routeParam == null });
    } else if (prev && routeParam != null) {
      setTabParam('sets', null, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- writes the URL when the view changes
  }, [target, shownParam]);

  // The game's whole set list, for the picker. Per language for Pokémon: Japan
  // has sets the West never sees. Also refreshed on shownTrigger so newly
  // imported Sports checklists appear immediately without a page reload.
  useEffect(() => {
    let cancelled = false;
    const key = `${game}/${lang}`;
    if (setsKeyRef.current !== key) {
      setsKeyRef.current = key;
      setSets([]);
    }
    fetch(`/api/sets?game=${game}&lang=${encodeURIComponent(lang)}`)
      .then(r => (r.ok ? r.json() : []))
      .then(rows => { if (!cancelled) setSets(Array.isArray(rows) ? rows.filter(s => !s.game || s.game === game) : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [game, lang, shownTrigger]);

  // Sets the user owns cards from, most-collected first.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/set-completion/sets?game=${game}`)
      .then(r => (r.ok ? r.json() : []))
      .then(rows => { if (!cancelled) setMySets(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [game, shownTrigger]);

  const load = useCallback(async (tgt, { refresh = false } = {}) => {
    if (!tgt) return;
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ set: tgt.set });
    if (tgt.game) params.set('game', tgt.game);
    if (tgt.lang) params.set('lang', tgt.lang);
    if (refresh) params.set('refresh', '1');
    try {
      const res = await fetch(`/api/set-completion?${params}`);
      const body = await res.json().catch(() => ({}));
      if (mine !== seq.current) return;
      if (!res.ok) throw new Error(body.error || t('sets.errLoad'));
      setData(body);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err.message || t('sets.errLoad'));
      setData(null);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [t]);

  // Reloaded when something was added elsewhere, so the grid fills in as cards
  // are scanned (on returning to it, when it was hidden meanwhile). The listing
  // is cached server-side; only ownership is re-read.
  useEffect(() => { load(target); }, [target, shownTrigger, load]);

  // A bare dashboard link learns its game and language from the answer.
  useEffect(() => {
    if (!data) return;
    if (data.game) setGame(data.game);
    if (data.lang) setLang(data.lang);
    if (!data.summary || !data.summary.variants) setVariants(false);
  }, [data]);

  const pick = (s) => {
    setTarget({ set: s.id, game, lang: s.lang || lang });
    setQuery('');
    setPickerOpen(false);
    setShow('all');
  };

  const changeGame = (g) => {
    if (g === game) return;
    setGame(g);
    setLang('en');
    setSportFilter('');
    setTarget(null);
    setData(null);
    setError(null);
  };

  const changeLang = (code) => {
    setLang(code);
    setTarget(null);
    setData(null);
    setError(null);
  };

  const q = query.trim().toLowerCase();
  const hit = (...values) => !q || values.some(v => String(v || '').toLowerCase().includes(q));
  const seriesById = new Map(sets.map(s => [String(s.id).toLowerCase(), s.series || '']));
  const sportMatches = (series) => !sportFilter || String(series || '').toLowerCase() === sportFilter.toLowerCase();
  const availableSports = game === 'sports'
    ? [...new Set(sets.map(s => s.series).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    : [];
  const myMatches = mySets
    .filter(s => (game !== 'sports' || sportMatches(seriesById.get(String(s.set_id).toLowerCase()))) && hit(s.set_id, s.set_name))
    .slice(0, 12);
  // The set list arrives oldest first; the newest are what people are completing.
  const allMatches = sets
    .filter(s => (game !== 'sports' || sportMatches(s.series)) && hit(s.id, s.name, s.ptcgo_code, s.series))
    .slice(-60)
    .reverse();

  const variantView = variants;
  const summary = data ? ((variantView && data.summary && data.summary.variants) ? data.summary.variants : data.summary.cards) : null;
  const rarities = data
    ? [...new Set(data.cards.map(c => c.rarity).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    : [];
  const hasWishlisted = !!(data && data.cards.some(c => c.wishlisted));
  const hasRookies = !!(data && data.cards.some(c => isRookieCard(c)));
  const hasCardFilters = Boolean(cardQuery.trim() || rarityFilter || wishlistedOnly || rookiesOnly || suspectPriceOnly || sortBy !== 'number');
  const shown = data
    ? filterCards(data.cards, {
        show,
        variants: variantView,
        query: cardQuery,
        rarity: rarityFilter,
        wishlistedOnly,
        rookiesOnly,
        suspectPriceOnly,
        sort: sortBy,
      })
    : [];
  const baseFinish = String((data && data.set && data.set.default_finish) || '').trim() || 'Normal';
  const displayRows = expandDisplayRows(shown, { splitByFinish: variantView, baseFinish });
  const parts = summary ? valueParts(summary.missing_value) : [];
  // One figure in the display currency when every part converts, labelled as
  // converted; otherwise the per-currency parts side by side, never summed.
  const missingTotal = totalPrices(parts.map(([currency, amount]) => ({ amount, currency })), displayCurrency, fx);
  const missingText = missingTotal.total != null
    ? priceText(missingTotal.total, missingTotal.currency)
    : parts.map(([cur, v]) => priceText(v, cur)).join(' + ');
  const missingTitle = missingTotal.converted
    ? `${t('fx.convertedTotal', { currency: missingTotal.currency, date: missingTotal.date })} · ${t('fx.subtotals', { list: parts.map(([cur, v]) => priceText(v, cur)).join(' · ') })}`
    : undefined;

  const activeGame = (data && data.game) || game;
  const matchingLocations = useMemo(() => (
    locations.filter(l => !l.game || l.game === 'all' || l.game === activeGame)
  ), [locations, activeGame]);
  const effectiveLocationId = targetLocationId && matchingLocations.some(l => String(l.id) === String(targetLocationId))
    ? Number(targetLocationId)
    : null;

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    fetch('/api/locations')
      .then(r => (r.ok ? r.json() : []))
      .then(list => { if (!cancelled && Array.isArray(list)) setLocations(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [active, target, selectMode]);

  const quickAddCard = async (card, e, printingOverride = null, qtyOverride = 1, { allowConcurrent = false } = {}) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!card?.id || (!allowConcurrent && addingIds.has(card.id))) return;
    // If a Pokémon card only exists in one printing (e.g. Holo-only EX/SIR),
    // file it under that printing instead of 'Normal'.
    const chosenPrinting = printingOverride || (
      baseFinish !== 'Normal'
        ? baseFinish
        : (Array.isArray(card.variants) && card.variants.length === 1
          ? card.variants[0].printing
          : 'Normal')
    );
    const qty = Math.max(1, Math.min(99, parseInt(qtyOverride, 10) || 1));
    setAddingIds(prev => new Set(prev).add(card.id));
    try {
      const res = await fetch('/api/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id: card.id,
          quantity: qty,
          condition: 'Near Mint',
          printing: chosenPrinting,
          language: langName((data && data.lang) || lang),
          location_id: effectiveLocationId,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t('sets.errAdd'));
      const entryIds = Array.isArray(body.ids) && body.ids.length
        ? body.ids
        : (body.id ? [body.id] : []);
      const name = displayName(card);
      const baseToast = printingOverride
        ? t('sets.addedPrinting', { name: qty > 1 ? `${qty}× ${name}` : name, printing: printingLabel(t, chosenPrinting, card.game) })
        : t('sets.addedOne', { name: qty > 1 ? `${qty}× ${name}` : name });
      const placeLabel = body.placement?.label;
      const toastMsg = placeLabel
        ? `${baseToast} → ${placeLabel}${body.unplaced > 0 ? ` (${body.unplaced} in Unsorted)` : ''}`
        : (effectiveLocationId && body.unplaced > 0 ? `${baseToast} (stayed in Unsorted)` : baseToast);
      const undoOpts = entryIds.length ? {
        actionLabel: t('toast.undo'),
        onAction: async () => {
          const results = await Promise.all(
            entryIds.map(id => fetch(`/api/collection/${id}?trash=0`, { method: 'DELETE' }))
          );
          if (results.some(r => !r.ok)) {
            showToast && showToast(t('sets.errRemove'));
            return;
          }
          showToast && showToast(t('sets.undoneOne', { name }));
          onAddSuccess && onAddSuccess();
          if (target) load(target);
        },
      } : undefined;
      showToast && showToast(toastMsg, undoOpts);
      onAddSuccess && onAddSuccess();
      if (target) load(target);
    } catch (err) {
      showToast && showToast(err.message || t('sets.errAdd'));
    } finally {
      setAddingIds(prev => {
        const next = new Set(prev);
        next.delete(card.id);
        return next;
      });
    }
  };

  const quickRemoveCard = async (card, e, printingOverride = null) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!card?.id || addingIds.has(card.id)) return;
    setAddingIds(prev => new Set(prev).add(card.id));
    try {
      const res = await fetch('/api/collection/decrement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id: card.id,
          printing: printingOverride || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t('sets.errRemove'));
      const name = displayName(card);
      showToast && showToast(t('sets.removedOne', {
        name: printingOverride ? `${name} (${printingLabel(t, printingOverride, card.game)})` : name,
      }));
      onAddSuccess && onAddSuccess();
      if (target) load(target);
    } catch (err) {
      showToast && showToast(err.message || t('sets.errRemove'));
    } finally {
      setAddingIds(prev => {
        const next = new Set(prev);
        next.delete(card.id);
        return next;
      });
    }
  };

  // Multi-press rapid-add burst: rapid taps of the same finish on the same card
  // within 240ms batch into one POST with quantity=N so nothing is dropped.
  const queueBurstAdd = useCallback((card, chosenPrinting) => {
    if (!card?.id) return;
    const key = `${card.id}|${chosenPrinting}`;
    const existing = burstRef.current.get(key);
    const nextQty = (existing?.qty || 0) + 1;
    if (existing?.timer) clearTimeout(existing.timer);
    setBurstBadge(prev => ({ ...prev, [card.id]: { qty: nextQty, printing: chosenPrinting } }));
    const timer = setTimeout(() => {
      const entry = burstRef.current.get(key);
      burstRef.current.delete(key);
      if (!entry) return;
      setBurstBadge(prev => {
        if (!prev[card.id] || prev[card.id].printing !== chosenPrinting) return prev;
        const copy = { ...prev };
        delete copy[card.id];
        return copy;
      });
      quickAddCard(entry.card, null, entry.printing, entry.qty, { allowConcurrent: true });
    }, 240);
    burstRef.current.set(key, { card, printing: chosenPrinting, qty: nextQty, timer });
  }, [quickAddCard]);

  useEffect(() => () => {
    for (const entry of burstRef.current.values()) clearTimeout(entry.timer);
    burstRef.current.clear();
  }, []);

  useEffect(() => {
    if (kbdIndex >= displayRows.length) setKbdIndex(displayRows.length - 1);
  }, [displayRows.length, kbdIndex]);

  useEffect(() => {
    if (kbdIndex < 0 || !gridRef.current) return;
    const el = gridRef.current.children[kbdIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [kbdIndex]);

  useEffect(() => {
    if (!active || !data || displayRows.length === 0 || zoom || pickerOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const cols = viewMode === 'grid' ? measureGridColumns(gridRef.current) : 1;
        setKbdIndex(prev => nextGridIndex(prev, e.key, displayRows.length, cols));
        return;
      }
      if (e.key === 'Escape' && kbdIndex >= 0) {
        setKbdIndex(-1);
        return;
      }
      if (kbdIndex < 0 || kbdIndex >= displayRows.length) return;
      const row = displayRows[kbdIndex];
      if (!row?.card) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectMode) toggleSelected(row.card.id);
        else setZoom(row.card);
        return;
      }
      if (e.key === '-' || e.key === 'Backspace') {
        e.preventDefault();
        if (row.owned > 0) quickRemoveCard(row.card, null, row.finish || null);
        return;
      }
      const chosenPrinting = printingForShortcutKey(e.key, data.game);
      if (chosenPrinting) {
        e.preventDefault();
        queueBurstAdd(row.card, chosenPrinting);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, data, displayRows, zoom, pickerOpen, viewMode, kbdIndex, selectMode, queueBurstAdd, quickRemoveCard]);

  const updateSetBaseFinish = async (nextFinish) => {
    if (!data?.set?.id) return;
    const stored = nextFinish === 'Normal' ? '' : nextFinish;
    try {
      const res = await fetch(`/api/sets/${encodeURIComponent(data.set.id)}/default-finish`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_finish: stored }),
      });
      if (!res.ok) return;
      setData(prev => (prev ? { ...prev, set: { ...prev.set, default_finish: stored } } : prev));
      setBulkPrinting(nextFinish);
      showToast && showToast(t('sets.baseFinishUpdated', { finish: printingLabel(t, nextFinish, data.game) }));
    } catch {
      // Ignore network errors.
    }
  };

  const handleRefreshSet = async () => {
    if (!target || loading || refreshingPrices) return;
    if (data && data.game === 'sports') {
      setRefreshingPrices(true);
      try {
        const res = await fetch(`/api/sports/sets/${encodeURIComponent(data.set.id)}/refresh-prices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (res.ok) {
          const body = await res.json().catch(() => ({}));
          showToast && showToast(t('sports.pricesRefreshedToast', { priced: body.priced || 0, total: body.total || 0, set: data.set.name }));
          onAddSuccess && onAddSuccess();
        }
      } catch {
        // Best-effort: still reload the set even if CardSight isn't configured.
      } finally {
        setRefreshingPrices(false);
      }
    }
    load(target, { refresh: true });
  };

  const { finishes: gamePrintings } = useFinishes((data && data.game) || game);
  const effectiveBulkPrinting = gamePrintings.some(p => p.value === bulkPrinting) ? bulkPrinting : (gamePrintings[0]?.value || 'Normal');

  const bulkAddSelected = async () => {
    const ids = [...selected];
    if (!ids.length || bulkAdding) return;
    const qty = Math.max(1, Math.min(99, parseInt(bulkQty, 10) || 1));
    setBulkAdding(true);
    try {
      const res = await fetch('/api/collection/bulk-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_ids: ids,
          quantity: qty,
          condition: 'Near Mint',
          printing: effectiveBulkPrinting,
          language: langName((data && data.lang) || lang),
          location_id: effectiveLocationId,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t('sets.errAdd'));
      const addedCount = Number(body.added ?? ids.length) || ids.length;
      const targetLoc = effectiveLocationId
        ? matchingLocations.find(l => Number(l.id) === effectiveLocationId)
        : null;
      const unplacedNote = effectiveLocationId && body.unplaced > 0
        ? ` (${body.unplaced} stayed in Unsorted)`
        : '';
      showToast && showToast(
        targetLoc
          ? `${t('sets.addedMany', { count: addedCount })} → ${targetLoc.name}${unplacedNote}`
          : t('sets.addedMany', { count: addedCount })
      );
      exitSelect();
      onAddSuccess && onAddSuccess();
      if (target) load(target);
    } catch (err) {
      showToast && showToast(err.message || t('sets.errAdd'));
    } finally {
      setBulkAdding(false);
    }
  };

  const selectedOwnedCount = data
    ? data.cards.filter(c => selected.has(c.id) && c.owned > 0).length
    : 0;

  const bulkRemoveSelected = async () => {
    const ownedIds = data
      ? data.cards.filter(c => selected.has(c.id) && c.owned > 0).map(c => c.id)
      : [];
    if (!ownedIds.length || bulkRemoving) return;
    setBulkRemoving(true);
    try {
      const res = await fetch('/api/collection/bulk-remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_ids: ownedIds }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t('sets.errRemove'));
      const removedCount = Number(body.removed ?? ownedIds.length) || 0;
      showToast && showToast(t('sets.removedMany', { count: removedCount }));
      exitSelect();
      onAddSuccess && onAddSuccess();
      if (target) load(target);
    } catch (err) {
      showToast && showToast(err.message || t('sets.errRemove'));
    } finally {
      setBulkRemoving(false);
    }
  };

  // For Sports, every set in `sets` was explicitly imported or scanned by the
  // user (not a 1,000-set global catalog), so show all of them on the landing
  // screen even when 0 cards are owned yet.
  const landingSets = (() => {
    if (game !== 'sports') return mySets.slice(0, 12);
    const ownedById = new Map(mySets.map(s => [String(s.set_id).toLowerCase(), s]));
    const merged = sets
      .filter(s => sportMatches(s.series))
      .map(s => {
        const m = ownedById.get(String(s.id).toLowerCase());
        return {
          set_id: s.id,
          set_name: s.name || m?.set_name || s.id,
          series: s.series || '',
          owned: m ? m.owned : 0,
          total: Number(s.total || 0) || null,
          lang: m?.lang || 'en',
        };
      });
    for (const m of mySets) {
      const ser = seriesById.get(String(m.set_id).toLowerCase()) || '';
      if (!sportMatches(ser)) continue;
      if (!merged.some(x => String(x.set_id).toLowerCase() === String(m.set_id).toLowerCase())) {
        merged.push({ ...m, series: ser, total: null });
      }
    }
    return merged.sort((a, b) => (b.owned - a.owned) || String(a.set_name).localeCompare(String(b.set_name))).slice(0, 24);
  })();

  const buyMissing = () => {
    if (!data) return;
    const items = purchaseList(data.cards, { variants: variantView, setCode: data.set.tcgplayer_set_code || null });
    if (!items.length) { showToast(t('sets.nothingMissing')); return; }
    const { url, text } = buildMassEntry(items, { game: data.game, language: data.lang });
    if (url) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    // Too long for a link: the list goes on the clipboard and the page opens empty.
    const copy = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
    copy.then(() => showToast(t('massEntry.copied'))).catch(() => showToast(t('massEntry.copyFailed')));
    window.open(massEntryPage(data.game, data.lang), '_blank', 'noopener');
  };

  const setCodeShown = data ? String(data.set.id || '').replace(SET_PREFIX_RE, '').toUpperCase() : '';
  const art = data ? (data.set.logo_url || data.set.symbol_url) : null;

  return (
    <div>
      {showGamePicker() && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '1rem' }}>
          <div className="sub-nav-tabs" style={{ margin: 0 }}>
            {gameOptions().map(g => (
              <button
                key={g.value}
                type="button"
                className={`sub-nav-tab ${game === g.value ? 'active' : ''}`}
                style={{ padding: '0.35rem 0.85rem', fontSize: '0.75rem' }}
                onClick={() => changeGame(g.value)}
              >
                {g.short}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Set picker */}
      <div className="glass-panel" style={{ position: 'relative', zIndex: pickerOpen ? 30 : 1, marginBottom: '1.25rem', padding: '1rem 1.25rem', display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
        <div className="form-group" style={{ marginBottom: 0, flex: '1 1 260px', position: 'relative' }}>
          <label htmlFor="set-completion-search">{t('sets.pickLabel')}</label>
          <div style={{ position: 'relative' }}>
            <input
              id="set-completion-search"
              type="text"
              className="input-control"
              autoComplete="off"
              placeholder={t('sets.pickPlaceholder')}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPickerOpen(true); }}
              onFocus={() => setPickerOpen(true)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setPickerOpen(false); } }}
              style={{ width: '100%', paddingLeft: '2.4rem' }}
            />
            <Search size={16} style={{ position: 'absolute', left: '0.9rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          </div>
          {pickerOpen && (
            <div
              style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 30, marginTop: '0.3rem', maxHeight: '320px', overflowY: 'auto', background: 'var(--bg-secondary)', border: '1px solid var(--border-glass-hover)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-glow)' }}
            >
              {myMatches.length > 0 && <div style={{ padding: '0.45rem 0.75rem 0.2rem', fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('sets.yourSets')}</div>}
              {myMatches.map(s => (
                <button key={`mine-${s.set_id}`} type="button" onClick={() => pick({ id: s.set_id, lang: s.lang })}
                  style={{ display: 'flex', width: '100%', gap: '0.5rem', alignItems: 'center', padding: '0.45rem 0.75rem', background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', textAlign: 'left', fontSize: '0.82rem' }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.set_name || s.set_id}</span>
                  <code style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{String(s.set_id).replace(SET_PREFIX_RE, '').toUpperCase()}</code>
                  <span style={{ fontSize: '0.68rem', color: 'var(--type-grass)' }}>{t('sets.ownedCards', { count: s.owned })}</span>
                </button>
              ))}
              {allMatches.length > 0 && <div style={{ padding: '0.45rem 0.75rem 0.2rem', fontSize: '0.68rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('sets.allSets')}</div>}
              {allMatches.map(s => (
                <button key={`all-${s.id}`} type="button" onClick={() => pick({ id: s.id })}
                  style={{ display: 'flex', width: '100%', gap: '0.5rem', alignItems: 'center', padding: '0.45rem 0.75rem', background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', textAlign: 'left', fontSize: '0.82rem' }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                  {game === 'sports' && s.series && <span style={{ fontSize: '0.66rem', padding: '0.05rem 0.35rem', borderRadius: '4px', background: 'var(--surface-1)', color: 'var(--text-secondary)' }}>{s.series}</span>}
                  <code style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{String(s.id).replace(SET_PREFIX_RE, '').toUpperCase()}</code>
                  {s.release_date && <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{String(s.release_date).slice(0, 4)}</span>}
                </button>
              ))}
              {!myMatches.length && !allMatches.length && (
                <div style={{ padding: '0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>{t('sets.noSetMatches')}</div>
              )}
              <button type="button" onClick={() => setPickerOpen(false)}
                style={{ width: '100%', padding: '0.4rem', background: 'var(--surface-1)', border: 'none', borderTop: '1px solid var(--border-glass)', color: 'var(--text-secondary)', fontSize: '0.72rem', cursor: 'pointer' }}>
                {t('common.close')}
              </button>
            </div>
          )}
        </div>
        {game === 'pokemon' && (
          <div className="form-group" style={{ marginBottom: 0, flex: '0 0 auto' }}>
            <label htmlFor="set-completion-lang">{t('sets.language')}</label>
            <select id="set-completion-lang" className="select-control" value={lang} onChange={(e) => changeLang(e.target.value)}>
              {getLanguagesForGame('pokemon').map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
            </select>
          </div>
        )}
        {game === 'sports' && availableSports.length > 0 && (
          <div className="form-group" style={{ marginBottom: 0, flex: '0 0 auto' }}>
            <label htmlFor="set-completion-sport">{t('sports.sport')}</label>
            <select id="set-completion-sport" className="select-control" value={sportFilter} onChange={(e) => setSportFilter(e.target.value)}>
              <option value="">{t('sets.allSports')}</option>
              {availableSports.map(sp => <option key={sp} value={sp}>{sp}</option>)}
            </select>
          </div>
        )}
      </div>
      <UnpublishedSetsNotice game={game} lang={lang} />

      {!target && !loading && (
        <div className="glass-panel" style={{ textAlign: 'center', padding: '2.5rem 1.5rem', color: 'var(--text-secondary)' }}>
          <p style={{ margin: '0 auto 1rem', maxWidth: '440px' }}>{t('sets.landingHint')}</p>
          {landingSets.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'center' }}>
              {landingSets.map(s => (
                <button key={s.set_id} type="button" className="btn btn-secondary" onClick={() => pick({ id: s.set_id, lang: s.lang })}
                  style={{ fontSize: '0.78rem', padding: '0.4rem 0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  {game === 'sports' && s.series && (
                    <span style={{ fontSize: '0.66rem', fontWeight: 700, padding: '0.05rem 0.35rem', borderRadius: '4px', background: 'var(--surface-2)', color: 'var(--text-secondary)' }}>
                      {s.series}
                    </span>
                  )}
                  <span>{s.set_name || s.set_id}</span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    · {s.total ? `${s.owned}/${s.total}` : s.owned}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: 0 }}>{t('sets.noOwnedSets')}</p>
          )}
        </div>
      )}

      {loading && !data && (
        <div style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
          <div className="spinner"></div>
          <p>{t('sets.loadingSet')}</p>
        </div>
      )}

      {error && !loading && (
        <div className="glass-panel" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => load(target)} style={{ marginTop: '0.75rem' }}>{t('sets.retry')}</button>
        </div>
      )}

      {data && summary && (
        <>
          <div className="glass-panel" style={{ marginBottom: '1.25rem', padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', flexWrap: 'wrap' }}>
              {art && (
                <img src={art} alt="" loading="lazy" style={{ height: '40px', maxWidth: '120px', objectFit: 'contain' }}
                  onError={(e) => { e.currentTarget.style.display = 'none'; }} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0, fontSize: '1.2rem', color: 'var(--text-strong)' }}>{data.set.name}</h2>
                  {data.game === 'sports' && data.set.series && (
                    <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '0.12rem 0.45rem', borderRadius: '999px', background: 'var(--surface-2)', color: 'var(--text-secondary)' }}>
                      {data.set.series}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  {setCodeShown}{data.set.release_date ? ` · ${String(data.set.release_date).replace(/\//g, '-')}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexShrink: 0 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.74rem', color: 'var(--text-secondary)', margin: 0 }}>
                  <span>{t('sets.baseFinishLabel')}:</span>
                  <select
                    className="select-control"
                    aria-label={t('sets.baseFinishLabel')}
                    value={baseFinish}
                    onChange={(e) => updateSetBaseFinish(e.target.value)}
                    style={{ fontSize: '0.74rem', height: '32px', padding: '0 0.5rem', width: 'auto' }}
                  >
                    {(baseFinish && !gamePrintings.some(p => p.value === baseFinish)
                      ? [...gamePrintings, { value: baseFinish, label: baseFinish }]
                      : gamePrintings
                    ).map(p => (
                      <option key={p.value} value={p.value}>{printingLabel(t, p.value, data.game)}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn btn-secondary btn-icon-only" onClick={handleRefreshSet} disabled={loading || refreshingPrices}
                  title={t('sets.refresh')} aria-label={t('sets.refresh')} style={{ width: '34px', height: '34px' }}>
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>

            <div>
              <div className="set-progress-header">
                <span style={{ color: 'var(--text-strong)' }}>
                  {t(variantView ? 'sets.progressPrintings' : 'sets.progressCards', { owned: summary.owned, total: summary.total })}
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>{summary.percent}%</span>
              </div>
              <div className="set-progress-bar-bg" style={{ height: '10px' }}>
                <div className="set-progress-bar-fill" style={{ width: `${summary.percent}%` }}></div>
              </div>
              {/* The dashboard measures against the number printed on the cards
                  (198 for Scarlet & Violet); this view lists every card, so say
                  where the difference comes from. */}
              {data.set.printed_total > 0 && data.cards.length > data.set.printed_total && (
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                  {t('sets.beyondPrinted', { extra: data.cards.length - data.set.printed_total, printed: data.set.printed_total })}
                </div>
              )}
            </div>

            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{t('sets.missingValue')}: </span>
              {summary.missing === 0 ? t('sets.complete') : parts.length ? (
                <>
                  <span style={{ color: 'var(--accent-yellow)', fontWeight: 700 }} title={missingTitle}>
                    {summary.unpriced_missing ? t('sets.atLeast', { value: missingText }) : missingText}
                  </span>
                  {summary.unpriced_missing > 0 && <span> · {t('sets.unpriced', { count: summary.unpriced_missing })}</span>}
                </>
              ) : t('sets.valueUnknown')}
            </div>

            {data.stale && <div style={{ fontSize: '0.75rem', color: 'var(--accent-yellow)' }}>{t('sets.stale')}</div>}

            {/* In-set search, rarity, wishlist, and sort bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <div style={{ position: 'relative', flex: '1 1 200px', minWidth: '170px' }}>
                <Search size={14} style={{ position: 'absolute', left: '0.7rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                <input
                  type="text"
                  className="input-control"
                  value={cardQuery}
                  onChange={(e) => setCardQuery(e.target.value)}
                  placeholder={t('sets.filterPlaceholder')}
                  aria-label={t('sets.filterPlaceholder')}
                  style={{ width: '100%', paddingLeft: '2rem', paddingRight: cardQuery ? '2rem' : '0.65rem', fontSize: '0.8rem', height: '34px' }}
                />
                {cardQuery && (
                  <button
                    type="button"
                    onClick={() => setCardQuery('')}
                    aria-label={t('sets.clearFilters')}
                    style={{ position: 'absolute', right: '0.45rem', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'inline-flex', padding: '0.2rem' }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {rarities.length > 1 && (
                <select
                  className="select-control"
                  value={rarityFilter}
                  onChange={(e) => setRarityFilter(e.target.value)}
                  aria-label={t('sets.allRarities')}
                  style={{ fontSize: '0.78rem', height: '34px', padding: '0 0.6rem', width: 'auto', maxWidth: '190px' }}
                >
                  <option value="">{t('sets.allRarities')}</option>
                  {rarities.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
              <select
                className="select-control"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                aria-label={t('sets.sortNumber')}
                style={{ fontSize: '0.78rem', height: '34px', padding: '0 0.6rem', width: 'auto' }}
              >
                <option value="number">{t('sets.sortNumber')}</option>
                <option value="price-desc">{t('sets.sortPriceDesc')}</option>
                <option value="price-asc">{t('sets.sortPriceAsc')}</option>
                <option value="name">{t('sets.sortName')}</option>
              </select>
              {hasRookies && (
                <button
                  type="button"
                  className={`btn ${rookiesOnly ? 'btn-primary' : 'btn-secondary'}`}
                  aria-pressed={rookiesOnly}
                  onClick={() => setRookiesOnly(v => !v)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.76rem', height: '34px', padding: '0 0.7rem' }}
                >
                  {t('sets.rookiesOnly')}
                </button>
              )}
              {hasWishlisted && (
                <button
                  type="button"
                  className={`btn ${wishlistedOnly ? 'btn-primary' : 'btn-secondary'}`}
                  aria-pressed={wishlistedOnly}
                  onClick={() => setWishlistedOnly(v => !v)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.76rem', height: '34px', padding: '0 0.7rem' }}
                >
                  <Heart size={13} fill={wishlistedOnly ? 'currentColor' : 'none'} />
                  {t('sets.wishlistedOnly')}
                </button>
              )}
              <button
                type="button"
                className={`btn ${suspectPriceOnly ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={suspectPriceOnly}
                onClick={() => setSuspectPriceOnly(v => !v)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                  fontSize: '0.76rem', height: '34px', padding: '0 0.7rem',
                  color: suspectPriceOnly ? undefined : '#fbbf24',
                }}
              >
                ⚠ {t('sets.suspectPricesOnly')}
              </button>
              {hasCardFilters && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', marginLeft: 'auto', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                  <span>{t('sets.showingCount', { shown: shown.length, total: data.cards.length })}</span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => { setCardQuery(''); setRarityFilter(''); setWishlistedOnly(false); setRookiesOnly(false); setSuspectPriceOnly(false); setSortBy('number'); }}
                    style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem' }}
                  >
                    {t('sets.clearFilters')}
                  </button>
                </div>
              )}
            </div>

            {/* Grid / list controls: directly above the cards */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', paddingTop: '0.5rem', borderTop: '1px solid var(--border-glass)' }}>
              <div className="sub-nav-tabs" style={{ margin: 0 }}>
                {[['all', 'sets.showAll'], ['owned', 'sets.showOwned'], ['missing', 'sets.showMissing']].map(([key, label]) => (
                  <button key={key} type="button" className={`sub-nav-tab ${show === key ? 'active' : ''}`}
                    style={{ padding: '0.35rem 0.85rem', fontSize: '0.75rem' }} onClick={() => setShow(key)}>
                    {t(label)}
                  </button>
                ))}
              </div>
              <label
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', color: 'var(--text-primary)', cursor: 'pointer' }}
                title={t('sets.variantsHint')}
              >
                <input
                  type="checkbox"
                  checked={variantView}
                  onChange={(e) => setVariants(e.target.checked)}
                  style={{ accentColor: 'var(--type-grass)' }}
                />
                {t('sets.splitByFinish')}
              </label>
              {matchingLocations.length > 0 && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  <span>Add to:</span>
                  <select
                    className="select-control"
                    aria-label="Destination container"
                    value={effectiveLocationId ?? ''}
                    onChange={(e) => setTargetLocationId(e.target.value)}
                    style={{ fontSize: '0.78rem', padding: '0.3rem 0.5rem', width: 'auto', maxWidth: '210px' }}
                  >
                    <option value="">Unsorted</option>
                    {matchingLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </label>
              )}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div className="sub-nav-tabs" style={{ margin: 0 }}>
                  <button
                    type="button"
                    className={`sub-nav-tab ${viewMode === 'grid' ? 'active' : ''}`}
                    onClick={() => setViewMode('grid')}
                    title={t('sets.viewGrid')}
                    aria-label={t('sets.viewGrid')}
                    style={{ padding: '0.35rem 0.55rem', display: 'inline-flex', alignItems: 'center' }}
                  >
                    <LayoutGrid size={14} />
                  </button>
                  <button
                    type="button"
                    className={`sub-nav-tab ${viewMode === 'list' ? 'active' : ''}`}
                    onClick={() => setViewMode('list')}
                    title={t('sets.viewList')}
                    aria-label={t('sets.viewList')}
                    style={{ padding: '0.35rem 0.55rem', display: 'inline-flex', alignItems: 'center' }}
                  >
                    <List size={14} />
                  </button>
                </div>
                {viewMode === 'grid' && <CardZoomControl />}
                <button type="button" className={`btn ${selectMode ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
                  style={{ fontSize: '0.8rem', padding: '0.45rem 0.9rem' }}>
                  {t(selectMode ? 'bulk.done' : 'collection.select')}
                </button>
                {data.game !== 'sports' && (
                  <button type="button" className="btn btn-primary" onClick={buyMissing} disabled={summary.missing === 0}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', padding: '0.45rem 0.9rem' }}>
                    <ShoppingCart size={14} />
                    {t('sets.buyMissing')}
                  </button>
                )}
              </div>
            </div>
          </div>

          {selectMode && (
            <SelectionBar
              count={selected.size}
              total={shown.length}
              onSelectAll={() => setSelected(new Set(shown.map(c => c.id)))}
              onClear={() => setSelected(new Set())}
              selectExtras={(
                <>
                  <button type="button" className="btn btn-secondary" style={{ fontSize: '0.72rem', padding: '0.3rem 0.6rem' }} disabled={summary.missing === 0}
                    onClick={() => setSelected(new Set(data.cards.filter(c => !isComplete(c, variantView)).map(c => c.id)))}>{t('sets.selectMissing')}</button>
                  <button type="button" className="btn btn-secondary" style={{ fontSize: '0.72rem', padding: '0.3rem 0.6rem' }} disabled={summary.owned === 0}
                    onClick={() => setSelected(new Set(data.cards.filter(c => c.owned > 0).map(c => c.id)))}>{t('sets.selectOwned')}</button>
                </>
              )}
            >
              <BarDivider />
              <select
                className="select-control"
                aria-label={t('card.printing')}
                value={effectiveBulkPrinting}
                onChange={(e) => setBulkPrinting(e.target.value)}
                style={{ fontSize: '0.72rem', padding: '0.28rem 0.45rem', width: 'auto' }}
              >
                {gamePrintings.map(p => (
                  <option key={p.value} value={p.value}>{printingLabel(t, p.value, data.game)}</option>
                ))}
              </select>
              <input
                type="number"
                className="input-control"
                aria-label={t('card.quantity')}
                min={1}
                max={99}
                value={bulkQty}
                onFocus={(e) => e.target.select()}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') { setBulkQty(''); return; }
                  const n = parseInt(raw, 10);
                  if (Number.isFinite(n)) setBulkQty(Math.min(99, Math.max(0, n)));
                }}
                onBlur={() => setBulkQty(Math.max(1, Math.min(99, parseInt(bulkQty, 10) || 1)))}
                style={{ fontSize: '0.72rem', padding: '0.28rem 0.4rem', width: '54px', textAlign: 'center' }}
              />
              {matchingLocations.length > 0 && (
                <select
                  className="select-control"
                  aria-label="Destination container"
                  title="Destination container"
                  value={effectiveLocationId ?? ''}
                  onChange={(e) => setTargetLocationId(e.target.value)}
                  style={{ fontSize: '0.72rem', padding: '0.28rem 0.45rem', width: 'auto', maxWidth: '180px' }}
                >
                  <option value="">Unsorted</option>
                  {matchingLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={selected.size === 0 || bulkAdding || bulkRemoving}
                onClick={bulkAddSelected}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.72rem', padding: '0.3rem 0.65rem' }}
              >
                <Plus size={13} />
                {t(bulkAdding ? 'sets.addingSelected' : 'sets.addSelected')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={selectedOwnedCount === 0 || bulkRemoving || bulkAdding}
                onClick={bulkRemoveSelected}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.72rem', padding: '0.3rem 0.65rem', color: selectedOwnedCount > 0 ? '#f87171' : undefined }}
              >
                <Trash2 size={13} />
                {t(bulkRemoving ? 'sets.removingSelected' : 'sets.removeSelected')}
              </button>
              <AddSelectedToWishlist cardIds={() => [...selected]} showToast={showToast} disabled={selected.size === 0}
                onDone={exitSelect} style={{ fontSize: '0.72rem', padding: '0.3rem 0.6rem' }} />
              <AddToListSelect cardIds={() => [...selected]} game={data.game} showToast={showToast} disabled={selected.size === 0}
                style={{ fontSize: '0.72rem', maxWidth: '160px', padding: '0.3rem 0.4rem' }} />
            </SelectionBar>
          )}

          {displayRows.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem', marginBottom: '0.6rem', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
              <span>Keyboard:</span>
              <kbd style={{ padding: '1px 5px', borderRadius: '4px', background: 'rgba(255,255,255,0.07)', border: '1px solid var(--border-glass)', color: 'var(--text-secondary)', fontFamily: 'inherit' }}>&larr;&uarr;&darr;&rarr;</kbd>
              <span>Select</span>
              {shortcutHintsForGame(data.game).map(h => (
                <span key={h.key} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                  <kbd style={{ padding: '1px 5px', borderRadius: '4px', background: 'rgba(255,255,255,0.07)', border: '1px solid var(--border-glass)', color: 'var(--text-secondary)', fontFamily: 'inherit' }}>{h.key}</kbd>
                  <span>{h.label}</span>
                </span>
              ))}
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                <kbd style={{ padding: '1px 5px', borderRadius: '4px', background: 'rgba(255,255,255,0.07)', border: '1px solid var(--border-glass)', color: 'var(--text-secondary)', fontFamily: 'inherit' }}>-</kbd>
                <span>Remove</span>
              </span>
              <span style={{ opacity: 0.75 }}>(multi-press supported)</span>
            </div>
          )}

          {displayRows.length === 0 ? (
            <div className="glass-panel" style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '2rem 1rem' }}>{t('sets.noCardsShown')}</div>
          ) : viewMode === 'list' ? (
            <div ref={gridRef} className="glass-panel" style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              {displayRows.map((row, rowIdx) => {
                const { card, finish, owned } = row;
                const have = owned > 0;
                const isSelected = selectMode && selected.has(card.id);
                const foilClass = finish && finish !== 'Normal' ? getFoilOverlayClass(finish, data.game) : null;
                const finishBadge = finish && finish !== 'Normal' ? getPrintingBadgeLabel(finish, t, data.game) : '';
                const rowOptions = (() => {
                  const base = [...gamePrintings];
                  const seen = new Set(base.map(p => p.value.toLowerCase()));
                  for (const par of (card.parallels || [])) {
                    const label = par.numberedTo ? `${par.name} /${par.numberedTo}` : par.name;
                    if (!seen.has(label.toLowerCase())) {
                      seen.add(label.toLowerCase());
                      base.push({ value: label, label });
                    }
                  }
                  return base;
                })();
                const draft = rowDrafts[row.key] || { printing: finish || rowOptions[0]?.value || 'Normal', qty: 1 };
                const updateDraft = (patch) => setRowDrafts(prev => ({ ...prev, [row.key]: { ...draft, ...patch } }));
                return (
                  <div
                    key={row.key}
                    role={selectMode ? 'button' : undefined}
                    tabIndex={selectMode ? 0 : undefined}
                    onClick={() => { setKbdIndex(rowIdx); if (selectMode) toggleSelected(card.id); }}
                    onKeyDown={selectMode ? onActivateKey(() => toggleSelected(card.id)) : undefined}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap',
                      padding: '0.45rem 0.6rem', borderRadius: '8px',
                      background: isSelected ? 'rgba(239, 68, 68, 0.14)' : 'var(--bg-secondary)',
                      border: `1px solid ${isSelected ? 'var(--accent-red)' : (kbdIndex === rowIdx ? 'var(--accent-yellow)' : 'var(--border-subtle)')}`,
                      boxShadow: kbdIndex === rowIdx && !isSelected ? '0 0 0 1px var(--accent-yellow)' : undefined,
                      cursor: selectMode ? 'pointer' : 'default',
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => { if (!selectMode) { e.stopPropagation(); setZoom(card); } }}
                      aria-label={displayName(card)}
                      style={{ position: 'relative', width: '34px', height: '48px', padding: 0, border: 'none', background: 'none', borderRadius: '4px', overflow: 'hidden', flexShrink: 0, cursor: 'pointer' }}
                    >
                      <CardImage card={card} game={data.game} loading="lazy" draggable={false}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', ...(have ? {} : { filter: 'grayscale(1)', opacity: 0.45 }) }} />
                      {foilClass && <div className={foilClass} />}
                    </button>
                    <span style={{ fontFamily: 'monospace', fontSize: '0.76rem', color: 'var(--text-muted)', minWidth: '42px' }}>
                      #{card.number}
                    </span>
                    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.84rem', color: have ? 'var(--text-strong)' : 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {displayName(card)}
                        </span>
                        {finishBadge && (
                          <span style={{ fontSize: '0.58rem', fontWeight: 800, padding: '1px 5px', borderRadius: '3px', ...getPrintingBadgeStyle(finish, data.game) }}>
                            {finishBadge}
                          </span>
                        )}
                        {data.game === 'sports' && cardAttributes(card).slice(0, 2).map(attr => {
                          const pill = shortAttributeLabel(attr);
                          const isRc = pill === 'RC';
                          return (
                            <span key={attr} style={{
                              fontSize: '0.55rem', fontWeight: 800, padding: '1px 4px', borderRadius: '3px',
                              background: isRc ? 'rgba(234, 179, 8, 0.2)' : 'rgba(99, 102, 241, 0.18)',
                              color: isRc ? '#facc15' : '#a5b4fc',
                            }}>
                              {pill}
                            </span>
                          );
                        })}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        {card.rarity && <span>{card.rarity}</span>}
                        {(row.price ?? card.price) != null && (
                          <span
                            title={card.price_suspect ? `Questionable price (${card.price_suspect_reason || 'low sample / listing-skewed'})` : undefined}
                            style={{ color: card.price_suspect ? '#fbbf24' : 'var(--accent-yellow)' }}
                          >
                            {showPrice(row.price ?? card.price, card.price_currency).text}{card.price_suspect ? ' ⚠' : ''}
                          </span>
                        )}
                        <span style={{ color: have ? 'var(--type-grass)' : 'var(--text-muted)' }}>
                          {have ? `×${owned}` : t('sports.missingBadge')}
                        </span>
                      </div>
                    </div>
                    {!selectMode && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginLeft: 'auto', flexWrap: 'wrap' }}>
                        <select
                          className="select-control"
                          aria-label={t('card.printing')}
                          value={draft.printing}
                          onChange={(e) => updateDraft({ printing: e.target.value })}
                          style={{ fontSize: '0.74rem', padding: '0.25rem 0.45rem', width: 'auto', maxWidth: '150px', height: '30px' }}
                        >
                          {rowOptions.map(p => (
                            <option key={p.value} value={p.value}>{printingLabel(t, p.value, data.game)}</option>
                          ))}
                        </select>
                        <input
                          type="number"
                          className="input-control"
                          aria-label={t('card.quantity')}
                          min={1}
                          max={99}
                          value={draft.qty}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw === '') { updateDraft({ qty: '' }); return; }
                            const n = parseInt(raw, 10);
                            if (Number.isFinite(n)) updateDraft({ qty: Math.min(99, Math.max(0, n)) });
                          }}
                          onBlur={() => updateDraft({ qty: Math.max(1, Math.min(99, parseInt(draft.qty, 10) || 1)) })}
                          style={{ fontSize: '0.74rem', padding: '0.2rem 0.35rem', width: '48px', height: '30px', textAlign: 'center' }}
                        />
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={addingIds.has(card.id)}
                          onClick={(e) => quickAddCard(card, e, draft.printing, draft.qty)}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.74rem', padding: '0.25rem 0.55rem', height: '30px' }}
                        >
                          <Plus size={13} />
                          <span>{t('sets.quickAddBtn')}</span>
                        </button>
                        {have && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={addingIds.has(card.id)}
                            onClick={(e) => quickRemoveCard(card, e, finish || null)}
                            title={t('sets.removeOne')}
                            aria-label={t('sets.removeOne')}
                            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '30px', height: '30px', padding: 0, color: '#f87171' }}
                          >
                            <Minus size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div ref={gridRef} className="card-grid">
              {displayRows.map((row, rowIdx) => {
                const { card, finish, owned, isBase } = row;
                const isSplitExtra = variantView && !isBase && finish;
                const done = isSplitExtra ? owned > 0 : isComplete(card, variantView);
                const have = owned > 0;
                const isSelected = selectMode && selected.has(card.id);
                const isKbdFocused = kbdIndex === rowIdx;
                const burst = burstBadge[card.id];
                const activeFinish = finish || (baseFinish !== 'Normal' ? baseFinish : null);
                const foilClass = have && activeFinish && activeFinish !== 'Normal' ? getFoilOverlayClass(activeFinish, data.game) : null;
                const finishBadge = isSplitExtra ? getPrintingBadgeLabel(finish, t, data.game) : '';
                const activate = () => { setKbdIndex(rowIdx); if (selectMode) toggleSelected(card.id); else setZoom(card); };
                return (
                  <div key={row.key} className="tcg-card" role="button" tabIndex={0} onClick={activate} onKeyDown={onActivateKey(activate)}
                    aria-pressed={selectMode ? isSelected : undefined} title={`${displayName(card)} #${card.number}${finishBadge ? ` (${finishBadge})` : ''}`}>
                    <div className="tcg-card-inner" style={{
                      ...(done ? {} : { borderStyle: 'dashed' }),
                      ...(isSelected ? { outline: '3px solid var(--accent-red)', outlineOffset: '2px' } : {}),
                      ...(isKbdFocused && !isSelected ? { outline: '3px solid var(--accent-yellow)', outlineOffset: '2px', boxShadow: '0 0 16px rgba(250,204,21,0.35)' } : {}),
                    }}>
                      <CardImage card={card} game={data.game} className="tcg-card-image" loading="lazy" draggable={false}
                        style={have ? undefined : { filter: 'grayscale(1)', opacity: 0.4 }} />
                      {foilClass && <div className={foilClass} />}
                      {have && <div className="tcg-card-quantity-tag">x{owned}</div>}
                      {burst && (
                        <div style={{
                          position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 25,
                          background: 'rgba(0,0,0,0.88)', color: 'var(--accent-yellow)', border: '1.5px solid var(--accent-yellow)',
                          padding: '0.25rem 0.6rem', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 900,
                          whiteSpace: 'nowrap', pointerEvents: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                        }}>
                          +{burst.qty} {printingLabel(t, burst.printing, data.game)}
                        </div>
                      )}
                      {finishBadge && (
                        <div style={{
                          position: 'absolute', top: '6px', left: '6px', zIndex: 6,
                          fontSize: '0.58rem', fontWeight: 800, padding: '2px 5px', borderRadius: '3px',
                          ...getPrintingBadgeStyle(finish, data.game),
                          border: '1px solid rgba(255, 255, 255, 0.25)',
                        }}>
                          {finishBadge}
                        </div>
                      )}
                      {selectMode ? (
                        <div aria-hidden="true" className={`select-check${isSelected ? ' on' : ''}`}>{isSelected ? '✓' : ''}</div>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="wish-heart wish-heart-bottom"
                            style={{ right: 'auto', left: '6px' }}
                            disabled={addingIds.has(card.id)}
                            onClick={(e) => quickAddCard(card, e, isSplitExtra ? finish : null)}
                            onKeyDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            aria-label={t('sets.addOne')}
                            title={t('sets.addOne')}
                          >
                            <Plus size={15} />
                          </button>
                          {have && (
                            <button
                              type="button"
                              className="wish-heart wish-heart-bottom"
                              style={{ right: 'auto', left: '40px', color: '#f87171' }}
                              disabled={addingIds.has(card.id)}
                              onClick={(e) => quickRemoveCard(card, e, isSplitExtra ? finish : (variantView ? baseFinish : (baseFinish !== 'Normal' ? baseFinish : null)))}
                              onKeyDown={(e) => e.stopPropagation()}
                              onPointerDown={(e) => e.stopPropagation()}
                              aria-label={t('sets.removeOne')}
                              title={t('sets.removeOne')}
                            >
                              <Minus size={15} />
                            </button>
                          )}
                          {/* The one heart: on the Wishlist or not, and one tap to switch. */}
                          <WishlistHeart card={{ ...card, name: displayName(card) }} showToast={showToast} corner="bottom" />
                        </>
                      )}
                    </div>
                    <div className="tcg-card-info">
                      <div className="tcg-card-name" style={have ? undefined : { color: 'var(--text-secondary)' }}>{displayName(card)}</div>
                      <div className="tcg-card-meta">
                        <span>#{card.number}</span>
                        {(row.price ?? card.price) != null && (
                          <span
                            className="tcg-card-price"
                            title={card.price_suspect ? `Questionable price (${card.price_suspect_reason || 'low sample / listing-skewed'})` : undefined}
                            style={card.price_suspect ? { color: '#fbbf24' } : undefined}
                          >
                            {showPrice(row.price ?? card.price, card.price_currency).text}{card.price_suspect ? ' ⚠' : ''}
                          </span>
                        )}
                      </div>
                      {data.game === 'sports' && cardAttributes(card).length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '0.2rem' }}>
                          {cardAttributes(card).slice(0, 3).map(attr => {
                            const pill = shortAttributeLabel(attr);
                            const isRc = pill === 'RC';
                            return (
                              <span
                                key={attr}
                                title={attr}
                                style={{
                                  fontSize: '0.55rem', fontWeight: 800, padding: '1px 4px', borderRadius: '3px',
                                  background: isRc ? 'rgba(234, 179, 8, 0.2)' : 'rgba(99, 102, 241, 0.18)',
                                  color: isRc ? '#facc15' : '#a5b4fc',
                                  border: `1px solid ${isRc ? 'rgba(234, 179, 8, 0.45)' : 'rgba(99, 102, 241, 0.35)'}`,
                                }}
                              >
                                {pill}
                              </span>
                            );
                          })}
                        </div>
                      )}
                      {variantView && !isSplitExtra && (() => {
                        const ownedMap = card.owned_printings || {};
                        const tilePills = card.variants.length > 0
                          ? card.variants
                          : gamePrintings.slice(0, 2).map(p => ({
                              printing: p.value,
                              owned: Number(ownedMap[p.value] || 0),
                            }));
                        const pillSet = new Set(tilePills.map(v => v.printing.toLowerCase()));
                        const extraFinishOptions = [];
                        for (const p of gamePrintings) {
                          if (!pillSet.has(p.value.toLowerCase())) {
                            pillSet.add(p.value.toLowerCase());
                            extraFinishOptions.push({ value: p.value, label: printingLabel(t, p.value, data.game) });
                          }
                        }
                        for (const par of (card.parallels || [])) {
                          const label = par.numberedTo ? `${par.name} /${par.numberedTo}` : par.name;
                          if (!pillSet.has(label.toLowerCase())) {
                            pillSet.add(label.toLowerCase());
                            extraFinishOptions.push({ value: label, label });
                          }
                        }
                        return (
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '3px', marginTop: '0.25rem' }}>
                            {tilePills.map(v => {
                              const pLabel = printingLabel(t, v.printing, data.game);
                              return (
                                <button
                                  key={v.printing}
                                  type="button"
                                  disabled={addingIds.has(card.id)}
                                  onClick={(e) => quickAddCard(card, e, v.printing)}
                                  onKeyDown={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  title={`${pLabel}${v.owned ? ` × ${v.owned}` : ''} — ${t('sets.addPrintingTitle', { printing: pLabel })}`}
                                  style={{
                                    fontSize: '0.55rem', fontWeight: 800, padding: '1px 4px', borderRadius: '3px', cursor: 'pointer', lineHeight: 1.2,
                                    ...(v.owned > 0
                                      ? { ...getPrintingBadgeStyle(v.printing, data.game), border: '1px solid transparent' }
                                      : { background: 'transparent', color: 'var(--text-muted)', border: '1px dashed var(--border-glass-hover)' }),
                                  }}
                                >
                                  {getPrintingBadgeLabel(v.printing, t, data.game) || (data.game === 'sports' ? 'BASE' : t('sets.normalBadge'))}
                                </button>
                              );
                            })}
                            {extraFinishOptions.length > 0 && (
                              <select
                                value=""
                                disabled={addingIds.has(card.id)}
                                aria-label={t('sets.addFinishShort')}
                                title={t('sets.addFinishShort')}
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => e.stopPropagation()}
                                onPointerDown={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  e.target.value = '';
                                  if (val) quickAddCard(card, null, val);
                                }}
                                style={{
                                  fontSize: '0.55rem', fontWeight: 700, padding: '1px 3px', borderRadius: '3px',
                                  background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
                                  border: '1px dashed var(--border-glass-hover)', cursor: 'pointer', maxWidth: '72px',
                                }}
                              >
                                <option value="">{t('sets.addFinishShort')}</option>
                                {extraFinishOptions.map(opt => (
                                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                                ))}
                              </select>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {zoom && <CardImageZoom card={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}

// Memoized: App re-renders on every toast, and its props here are stable.
export default memo(SetCompletion);
