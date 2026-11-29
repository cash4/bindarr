import { useEffect, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import {
  CARD_ZOOM_MIN, CARD_ZOOM_MAX, CARD_ZOOM_DEFAULT, CARD_ZOOM_STEP,
  CARD_ZOOM_EVENT, readCardZoom, applyCardZoom, saveCardZoom,
} from '../utils/cardZoom';
import { useT } from '../utils/i18n';

// Compact zoom control for card grids (Collection, Search/Add). Updates the
// shared `--card-zoom` CSS variable and syncs across mounted views.
export default function CardZoomControl() {
  const { t } = useT();
  const [zoom, setZoom] = useState(() => applyCardZoom(readCardZoom()));

  useEffect(() => {
    const onZoom = (e) => {
      if (typeof e.detail === 'number') setZoom(e.detail);
    };
    window.addEventListener(CARD_ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(CARD_ZOOM_EVENT, onZoom);
  }, []);

  const update = (next) => setZoom(saveCardZoom(next));
  const pct = Math.round(zoom * 100);

  return (
    <div
      role="group"
      aria-label={t('card.zoom')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.35rem',
        padding: '0.2rem 0.5rem',
        background: 'var(--surface-2)',
        border: '1px solid var(--border-glass)',
        borderRadius: 'var(--radius-sm)',
        height: '34px',
        boxSizing: 'border-box',
      }}
    >
      <button
        type="button"
        onClick={() => update(zoom - CARD_ZOOM_STEP)}
        disabled={zoom <= CARD_ZOOM_MIN}
        aria-label={t('card.zoomOut')}
        title={t('card.zoomOut')}
        style={{
          background: 'none', border: 'none', padding: '0.15rem',
          color: zoom <= CARD_ZOOM_MIN ? 'var(--text-muted)' : 'var(--text-secondary)',
          cursor: zoom <= CARD_ZOOM_MIN ? 'default' : 'pointer',
          display: 'inline-flex', alignItems: 'center',
        }}
      >
        <ZoomOut size={14} />
      </button>
      <input
        type="range"
        min={CARD_ZOOM_MIN}
        max={CARD_ZOOM_MAX}
        step={0.05}
        value={zoom}
        aria-label={t('card.zoom')}
        onChange={(e) => update(parseFloat(e.target.value))}
        style={{ width: '76px', accentColor: 'var(--accent-red)', cursor: 'pointer' }}
      />
      <button
        type="button"
        onClick={() => update(zoom + CARD_ZOOM_STEP)}
        disabled={zoom >= CARD_ZOOM_MAX}
        aria-label={t('card.zoomIn')}
        title={t('card.zoomIn')}
        style={{
          background: 'none', border: 'none', padding: '0.15rem',
          color: zoom >= CARD_ZOOM_MAX ? 'var(--text-muted)' : 'var(--text-secondary)',
          cursor: zoom >= CARD_ZOOM_MAX ? 'default' : 'pointer',
          display: 'inline-flex', alignItems: 'center',
        }}
      >
        <ZoomIn size={14} />
      </button>
      <button
        type="button"
        onClick={() => update(CARD_ZOOM_DEFAULT)}
        disabled={zoom === CARD_ZOOM_DEFAULT}
        title={t('card.zoomReset')}
        style={{
          background: 'none', border: 'none', padding: '0 0.1rem',
          minWidth: '34px', textAlign: 'right',
          fontSize: '0.7rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums',
          color: zoom === CARD_ZOOM_DEFAULT ? 'var(--text-muted)' : 'var(--text-primary)',
          cursor: zoom === CARD_ZOOM_DEFAULT ? 'default' : 'pointer',
        }}
      >
        {pct}%
      </button>
    </div>
  );
}
