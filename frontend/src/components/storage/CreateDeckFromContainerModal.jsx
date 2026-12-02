import { useState, useMemo } from 'react';
import { Layers, Check } from 'lucide-react';
import Modal from '../Modal';
import SearchableSelect from '../SearchableSelect';
import { gameOptions } from '../../utils/games';
import { displayName } from '../../utils/languages';
import { useT } from '../../utils/i18n';

const FORMAT_PRESETS = {
  mtg: [
    { value: 'Commander / EDH', size: 100 },
    { value: 'Standard', size: 60 },
    { value: 'Modern', size: 60 },
    { value: 'Pioneer', size: 60 },
    { value: 'Pauper', size: 60 },
    { value: 'Legacy', size: 60 },
    { value: 'Casual', size: 60 },
  ],
  pokemon: [
    { value: 'Standard', size: 60 },
    { value: 'Expanded', size: 60 },
    { value: 'GLC', size: 60 },
    { value: 'Casual', size: 60 },
  ],
  lorcana: [
    { value: 'Core (Constructed)', size: 60 },
    { value: 'Casual', size: 60 },
  ],
};

function inferDeckGame(location, cards) {
  const deckGames = new Set(gameOptions().filter(g => g.features?.decks !== false && g.value !== 'sports').map(g => g.value));
  if (location?.game && location.game !== 'all' && location.game !== 'any' && deckGames.has(location.game)) {
    return location.game;
  }
  const counts = new Map();
  for (const c of (cards || [])) {
    if (c?.game && deckGames.has(c.game)) {
      counts.set(c.game, (counts.get(c.game) || 0) + 1);
    }
  }
  let best = 'mtg';
  let bestCount = -1;
  for (const [g, n] of counts.entries()) {
    if (n > bestCount) { best = g; bestCount = n; }
  }
  return best;
}

// Create a new deck directly from all cards in a container (e.g. a Deck Box you
// just scanned an already-built MTG Commander deck into) or from a selection.
export default function CreateDeckFromContainerModal({
  location, cards, onClose, onCreated, showToast,
}) {
  const { t } = useT();
  const initialGame = useMemo(() => inferDeckGame(location, cards), [location, cards]);
  const [name, setName] = useState(() => location?.name || 'New Deck');
  const [game, setGame] = useState(initialGame);
  const formatsForGame = FORMAT_PRESETS[game] || [{ value: 'Standard', size: 60 }, { value: 'Casual', size: 60 }];
  const [format, setFormat] = useState(() => {
    if (initialGame === 'mtg' && (cards?.length || 0) >= 65) return 'Commander / EDH';
    return (FORMAT_PRESETS[initialGame]?.[0]?.value) || 'Standard';
  });
  const [commanderId, setCommanderId] = useState('');
  const [checkoutNow, setCheckoutNow] = useState(() => location?.type === 'Deck Box');
  const [busy, setBusy] = useState(false);

  const deckGameOptions = useMemo(
    () => gameOptions().filter(g => g.features?.decks !== false && g.value !== 'sports'),
    []
  );

  // Deduplicated cards for the optional Commander picker (legendary creatures first).
  const commanderOptions = useMemo(() => {
    const seen = new Map();
    for (const c of (cards || [])) {
      const cid = c.card_id || c.id;
      if (!cid || seen.has(cid)) continue;
      const isLegend = /legendary/i.test(String(c.supertype || '')) || /legendary/i.test(String(c.type_line || ''));
      seen.set(cid, {
        value: cid,
        label: `${displayName(c)}${c.set_name ? ` (${c.set_name})` : ''}`,
        search: `${displayName(c)} ${c.set_name || ''} ${c.number || ''}`,
        isLegend,
      });
    }
    return [...seen.values()].sort((a, b) => (b.isLegend ? 1 : 0) - (a.isLegend ? 1 : 0) || a.label.localeCompare(b.label));
  }, [cards]);

  const isCommanderFormat = /commander|edh|brawl/i.test(format);
  const matchingCards = useMemo(
    () => (cards || []).filter(c => !c.game || c.game === game),
    [cards, game]
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy || matchingCards.length === 0) return;
    setBusy(true);
    try {
      const preset = (FORMAT_PRESETS[game] || []).find(f => f.value === format);
      const targetSize = preset ? preset.size : (isCommanderFormat ? 100 : 60);

      // 1. Create the deck
      const createRes = await fetch('/api/decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          game,
          format,
          target_size: targetSize,
        }),
      });
      const created = await createRes.json().catch(() => ({}));
      if (!createRes.ok || !created.id) {
        throw new Error(created.error || 'Failed to create deck');
      }

      // 2. Bulk-add all selected/container copies into the new deck
      const entryIds = matchingCards.map(c => c.entry_id).filter(Boolean);
      const bulkRes = await fetch('/api/collection/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add_to_deck', value: created.id, ids: entryIds }),
      });
      const bulkBody = await bulkRes.json().catch(() => ({}));
      if (!bulkRes.ok) {
        throw new Error(bulkBody.error || 'Deck created, but failed to add cards');
      }

      // 3. Optionally designate Commander
      if (isCommanderFormat && commanderId) {
        await fetch(`/api/decks/${created.id}/cards/${encodeURIComponent(commanderId)}/commander`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commander: true }),
        }).catch(() => {});
      }

      // 4. Optionally check out (mark as built/in-play)
      let checkedOutNote = '';
      if (checkoutNow) {
        const coRes = await fetch(`/api/decks/${created.id}/checkout`, { method: 'PUT' });
        if (coRes.ok) checkedOutNote = ' (checked out as built)';
        else checkedOutNote = ' (checkout skipped — open Deck Builder to review)';
      }

      showToast && showToast(`Created deck "${trimmed}" with ${entryIds.length} cards${checkedOutNote}.`);
      if (onCreated) onCreated();
      onClose();
    } catch (err) {
      showToast && showToast(err.message || 'Failed to create deck');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={busy ? () => {} : onClose}
      label="Create Deck from Container"
      className="glass-panel"
      style={{
        width: '100%',
        maxWidth: '480px',
        maxHeight: '90vh',
        overflowY: 'auto',
        padding: '1.25rem',
        background: 'var(--bg-secondary, #0f172a)',
      }}
    >
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Layers size={18} style={{ color: 'var(--accent-yellow)' }} />
            Create Deck from {location?.name || 'Selection'}
          </h3>
          <p style={{ margin: '0.25rem 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
            Adds <strong>{matchingCards.length}</strong> {matchingCards.length === 1 ? 'card' : 'cards'} directly into a brand-new deck in Deck Builder.
          </p>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
          Deck Name
          <input
            type="text"
            className="input-control"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="e.g. Atraxa Superfriends"
            style={{ fontSize: '0.85rem' }}
          />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
            Game
            <select
              className="select-control"
              value={game}
              onChange={(e) => {
                const nextGame = e.target.value;
                setGame(nextGame);
                const nextFormats = FORMAT_PRESETS[nextGame] || [{ value: 'Standard', size: 60 }];
                setFormat(nextFormats[0].value);
                setCommanderId('');
              }}
              style={{ fontSize: '0.8rem' }}
            >
              {deckGameOptions.map(g => (
                <option key={g.value} value={g.value}>{g.label}</option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
            Format
            <select
              className="select-control"
              value={format}
              onChange={(e) => setFormat(e.target.value)}
              style={{ fontSize: '0.8rem' }}
            >
              {formatsForGame.map(f => (
                <option key={f.value} value={f.value}>{f.value}</option>
              ))}
            </select>
          </label>
        </div>

        {isCommanderFormat && commanderOptions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
            <span>Commander (optional — can also be set in Deck Builder)</span>
            <SearchableSelect
              value={commanderId}
              onChange={setCommanderId}
              placeholder="Select Commander…"
              searchPlaceholder="Search card name…"
              options={[{ value: '', label: 'None (pick later)' }, ...commanderOptions]}
              style={{ fontSize: '0.8rem' }}
            />
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.78rem', color: 'var(--text-primary)', cursor: 'pointer', padding: '0.55rem 0.65rem', borderRadius: 'var(--radius-sm)', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)' }}>
          <input
            type="checkbox"
            checked={checkoutNow}
            onChange={(e) => setCheckoutNow(e.target.checked)}
            style={{ marginTop: '0.15rem', accentColor: 'var(--type-grass)' }}
          />
          <span>
            <strong>Mark deck as Built (Checked Out)</strong>
            <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '0.1rem' }}>
              Reserves these physical copies for this deck so Bindarr knows they&apos;re currently sleeved and in play.
            </span>
          </span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', paddingTop: '0.4rem', borderTop: '1px solid var(--border-glass)' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !name.trim() || matchingCards.length === 0}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            <Check size={14} /> {busy ? 'Creating…' : `Create Deck (${matchingCards.length})`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
