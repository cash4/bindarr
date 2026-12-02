import { useState, useRef, useEffect, useMemo } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';

// Compact searchable dropdown for long option lists (e.g. 280+ Pokémon sets,
// 1,000+ MTG sets). Each option is `{ value, label, search? }` or a string.
export default function SearchableSelect({
  options = [],
  value = '',
  onChange,
  placeholder = 'Select...',
  searchPlaceholder = 'Search...',
  style = {},
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef(null);
  const inputRef = useRef(null);

  const normalized = useMemo(() => (options || []).map(o => (
    typeof o === 'string'
      ? { value: o, label: o, search: o.toLowerCase() }
      : { value: String(o.value ?? ''), label: String(o.label ?? o.value ?? ''), search: String(o.search ?? `${o.label ?? ''} ${o.value ?? ''}`).toLowerCase() }
  )), [options]);

  const current = useMemo(
    () => normalized.find(o => o.value === String(value ?? '')) || null,
    [normalized, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return normalized;
    return normalized.filter(o => o.search.includes(q));
  }, [normalized, query]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setQuery('');
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    const id = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(id);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: 'relative', flex: 1, minWidth: 0, ...style }}>
      <button
        type="button"
        className="select-control"
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: '0.35rem', textAlign: 'left', padding: '0.28rem 0.45rem', cursor: 'pointer',
          fontSize: style.fontSize || '0.78rem', backgroundImage: 'none',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: current ? 'var(--text-primary)' : 'var(--text-muted)' }}>
          {current ? current.label : (value ? String(value) : placeholder)}
        </span>
        <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
      </button>

      {open && (
        <div
          style={{
            position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, minWidth: '220px',
            zIndex: 1200, background: 'var(--bg-secondary, #0f172a)',
            border: '1px solid var(--border-glass)', borderRadius: 'var(--radius-sm)',
            boxShadow: '0 10px 28px rgba(0,0,0,0.55)', overflow: 'hidden',
            display: 'flex', flexDirection: 'column',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.35rem 0.45rem', borderBottom: '1px solid var(--border-glass)' }}>
            <Search size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              style={{
                flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none',
                color: 'var(--text-primary)', fontSize: '0.76rem', padding: '0.1rem 0',
              }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, display: 'flex' }}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div style={{ maxHeight: '220px', overflowY: 'auto' }}>
            {value && (
              <button
                type="button"
                onClick={() => { onChange(''); setOpen(false); setQuery(''); }}
                style={{
                  width: '100%', textAlign: 'left', padding: '0.35rem 0.55rem', border: 'none',
                  background: 'transparent', color: 'var(--text-muted)', fontSize: '0.74rem', cursor: 'pointer',
                  borderBottom: '1px solid rgba(255,255,255,0.04)',
                }}
              >
                {placeholder}
              </button>
            )}
            {filtered.length === 0 ? (
              <div style={{ padding: '0.5rem 0.6rem', fontSize: '0.74rem', color: 'var(--text-muted)' }}>No matches</div>
            ) : filtered.slice(0, 150).map(opt => {
              const active = opt.value === String(value ?? '');
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => { onChange(opt.value); setOpen(false); setQuery(''); }}
                  style={{
                    width: '100%', textAlign: 'left', padding: '0.36rem 0.55rem', border: 'none',
                    background: active ? 'rgba(59, 130, 246, 0.25)' : 'transparent',
                    color: active ? '#fff' : 'var(--text-primary)',
                    fontSize: '0.76rem', cursor: 'pointer',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
            {filtered.length > 150 && (
              <div style={{ padding: '0.35rem 0.55rem', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                Showing first 150 of {filtered.length} — type to narrow…
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
