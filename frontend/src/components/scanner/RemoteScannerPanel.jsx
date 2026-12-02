import { useEffect, useRef, useState } from 'react';
import { Camera, Wifi, WifiOff, Pause, Play, RefreshCw, Check, X, ArrowLeftRight, Layers, Settings, Zap, ZapOff, ZoomIn, Volume2, VolumeX, Trash2 } from 'lucide-react';
import { connectScanRemote, sendRemoteCommand } from '../../utils/scanRemoteClient';
import { openModals } from '../../utils/modalBehavior';
import { SCAN_PROFILES, SCAN_MATCH_MIN_SCORE, SCAN_MATCH_MIN_INLIERS } from './scanConstants';
import Price from '../Price';

// Tiered Web Audio chimes for newly added cards on the remote PC:
//   < $1  -> soft single confirmation tone (~140ms)
//   $1-$5 -> warm rising 3-note chime (~550ms)
//   >= $5 -> celebratory fanfare arpeggio + shimmering chord (~1.05s)
function playTieredChime(ctx, price) {
  if (!ctx) return;
  const p = Number(price) || 0;
  const playNotes = () => {
    const now = ctx.currentTime;
    const tone = (freq, start, dur, type = 'triangle', vol = 0.18) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.linearRampToValueAtTime(vol, now + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.03);
    };
    if (p >= 5) {
      // Celebratory ascending fanfare + shimmering high chord (~1.05s)
      tone(523.25, 0.00, 0.22, 'triangle', 0.20); // C5
      tone(659.25, 0.11, 0.22, 'triangle', 0.21); // E5
      tone(783.99, 0.22, 0.24, 'triangle', 0.22); // G5
      tone(987.77, 0.33, 0.26, 'triangle', 0.20); // B5
      tone(1046.5, 0.44, 0.62, 'sine', 0.24);     // C6 ring-out
      tone(1567.98, 0.44, 0.58, 'sine', 0.12);    // G6 harmonic shimmer
      tone(2093.0, 0.48, 0.54, 'sine', 0.08);     // C7 sparkle
    } else if (p >= 1) {
      // Warm rising 3-note D-major bell chime (~550ms)
      tone(587.33, 0.00, 0.20, 'triangle', 0.18); // D5
      tone(739.99, 0.13, 0.22, 'triangle', 0.19); // F#5
      tone(880.00, 0.26, 0.34, 'sine', 0.20);     // A5
      tone(1760.0, 0.26, 0.26, 'sine', 0.07);     // A6 soft overtone
    } else {
      // Subtle, low-key single confirmation tone (~140ms)
      tone(520, 0.00, 0.14, 'sine', 0.14);
    }
  };
  if (ctx.state === 'running') playNotes();
  else ctx.resume().then(playNotes).catch(() => {});
}

// Desktop / second-device Remote Control view for a phone sitting in a scanning
// box. Streams the live guide-box viewfinder (~4 fps) and mirrors TCG or Sports
// scanner prompts so you can capture, approve, pick, or review using your
// desktop keyboard without touching the phone.
export default function RemoteScannerPanel({ onClose }) {
  const [connStatus, setConnStatus] = useState('connecting');
  const [cameraCount, setCameraCount] = useState(0);
  const [remoteState, setRemoteState] = useState(null);
  const [previewImg, setPreviewImg] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [setQuery, setSetQuery] = useState('');
  const [zoomedCard, setZoomedCard] = useState(null); // { card, onPick? }
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('remote_scan_sound') !== '0');
  const audioCtxRef = useRef(null);
  const lastChimedIdRef = useRef(undefined); // undefined until first snapshot arrives

  const ensureAudio = () => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = audioCtxRef.current || (audioCtxRef.current = new AC());
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  };

  useEffect(() => () => {
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
  }, []);

  // Play tiered chime whenever a brand-new card lands at the top of recentScans.
  const latestRecent = remoteState?.recentScans?.[0] || null;
  const latestRecentKey = latestRecent ? `${latestRecent.id}|${latestRecent.name}` : null;
  useEffect(() => {
    if (!remoteState) return;
    if (lastChimedIdRef.current === undefined) {
      // Seed with initial snapshot so opening Remote Control doesn't chime for old cards.
      lastChimedIdRef.current = latestRecentKey;
      return;
    }
    if (latestRecentKey && latestRecentKey !== lastChimedIdRef.current) {
      lastChimedIdRef.current = latestRecentKey;
      if (soundOn) {
        // Don't fire the $5+ jackpot chime on a flagged suspect ask-only outlier.
        const chimePrice = latestRecent?.price_suspect ? 0 : latestRecent?.price;
        try { playTieredChime(ensureAudio(), chimePrice); } catch { /* ignore */ }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestRecentKey, remoteState]);

  useEffect(() => {
    const disconnect = connectScanRemote({
      role: 'remote',
      onStatus: setConnStatus,
      onHello: (msg) => {
        setCameraCount(Number(msg?.peers?.cameras || 0));
        if (msg?.state) setRemoteState(msg.state);
      },
      onPeers: (peers) => {
        const n = Number(peers?.cameras || 0);
        setCameraCount(n);
        if (n === 0) setPreviewImg('');
      },
      onState: (st) => setRemoteState(st),
      onPreview: (p) => {
        if (p?.image) setPreviewImg(p.image);
      },
    });
    return disconnect;
  }, []);

  const cmd = (type, payload) => {
    if (soundOn) ensureAudio();
    return sendRemoteCommand(type, payload);
  };
  const setSetting = (key, value) => cmd('set_setting', { key, value });
  const mode = remoteState?.mode || null; // 'tcg' | 'sports'
  const connected = cameraCount > 0 && !!remoteState;

  // Full desktop keyboard shortcuts — mirrors CameraScanner & SportsLiveScanner.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      if (zoomedCard) {
        if (e.key === 'Escape' || e.key === 'Backspace') {
          e.preventDefault();
          setZoomedCard(null);
        }
        return;
      }
      if (openModals.length > 0) return;
      const el = typeof document !== 'undefined' ? document.activeElement : null;
      if (el && typeof el.closest === 'function' && el.closest('input, select, textarea, [contenteditable="true"]')) return;
      if (!connected) return;

      // TCG modal states take priority
      if (mode === 'tcg') {
        if (remoteState.confirmCard) {
          if (e.key === ' ' || e.key === 'Enter' || e.key === '1') {
            e.preventDefault(); cmd('approve');
          } else if (e.key === 'Escape' || e.key === 'Backspace') {
            e.preventDefault(); cmd('cancel');
          } else if (e.key >= '2' && e.key <= '8') {
            e.preventDefault(); cmd('pick_alt', { index: Number(e.key) - 2 });
          }
          return;
        }
        if (remoteState.dupCard) {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault(); cmd('dup_add');
          } else if (e.key === '+' || e.key === '=' || e.key === 'ArrowUp') {
            e.preventDefault(); cmd('dup_qty', { delta: 1 });
          } else if (e.key === '-' || e.key === 'ArrowDown') {
            e.preventDefault(); cmd('dup_qty', { delta: -1 });
          } else if (e.key === 'd' || e.key === 'D' || e.key === 'Backspace' || e.key === 'Escape') {
            e.preventDefault(); cmd('dup_discard');
          }
          return;
        }
        if (Array.isArray(remoteState.pickerMatches) && remoteState.pickerMatches.length > 0) {
          if (e.key >= '1' && e.key <= '8') {
            e.preventDefault(); cmd('pick', { index: Number(e.key) - 1 });
          } else if (e.key === 'r' || e.key === 'R' || e.key === 'Backspace' || e.key === 'Escape') {
            e.preventDefault(); cmd('dismiss_picker');
          }
          return;
        }
        if (remoteState.drawerCard) {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault(); cmd('drawer_submit');
          } else if (e.key === 'Escape') {
            e.preventDefault(); cmd('drawer_close');
          }
          return;
        }
      }

      // Sports review state
      if (mode === 'sports' && remoteState.activeReview) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); cmd('review_confirm');
        } else if (e.key === 'Escape') {
          e.preventDefault(); cmd('review_close');
        } else if (e.key === 'd' || e.key === 'D' || e.key === 'Backspace') {
          e.preventDefault(); cmd('review_discard');
        } else if (e.key === 'f' || e.key === 'F') {
          e.preventDefault(); cmd('review_swap');
        } else if (e.key >= '1' && e.key <= '5') {
          e.preventDefault(); cmd('review_suggestion', { index: Number(e.key) - 1 });
        }
        return;
      }

      // Live camera shortcuts
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (el && typeof el.blur === 'function') el.blur();
        cmd('capture');
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault(); cmd('pause');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault(); cmd('stand');
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault(); cmd('rearm');
      } else if ((e.key === 'b' || e.key === 'B') && mode === 'sports' && remoteState.captureMode === 'stack' && remoteState.stackPhase === 'fronts' && remoteState.stackFrontsCount > 0) {
        e.preventDefault(); cmd('stack_backs');
      } else if ((e.key === 'v' || e.key === 'V') && mode === 'sports' && (remoteState.reviewCount || 0) > 0) {
        e.preventDefault(); cmd('review_open');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [connected, mode, remoteState, zoomedCard]);

  return (
    <div className="glass-panel" style={{ width: '100%', maxWidth: '780px', margin: '0 auto', padding: '1rem 1.2rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.7rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {connected ? <Wifi size={17} style={{ color: 'var(--type-grass)' }} /> : <WifiOff size={17} style={{ color: 'var(--accent-yellow)' }} />}
          <span style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-strong)' }}>
            Remote Scanner Control
          </span>
          <span style={{
            fontSize: '0.72rem', fontWeight: 700, padding: '0.15rem 0.5rem', borderRadius: '999px',
            background: connected ? 'rgba(34,197,94,0.16)' : 'rgba(251,191,36,0.16)',
            color: connected ? 'var(--type-grass)' : 'var(--accent-yellow)',
          }}>
            {connected
              ? `Connected · ${mode === 'sports' ? 'Sports' : (remoteState.scanGame || 'TCG').toUpperCase()}`
              : (connStatus === 'connected' ? 'Waiting for phone camera…' : 'Connecting…')}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          <button
            type="button"
            className={`btn btn-sm ${soundOn ? 'btn-secondary' : 'btn-secondary'}`}
            onClick={() => {
              const next = !soundOn;
              setSoundOn(next);
              localStorage.setItem('remote_scan_sound', next ? '1' : '0');
              if (next) playTieredChime(ensureAudio(), 5);
            }}
            title={soundOn ? 'Price chimes ON (<$1 blip, $1–$5 chime, $5+ sparkle) — click to mute' : 'Price chimes muted — click to enable'}
            style={{ color: soundOn ? 'var(--type-grass)' : 'var(--text-muted)' }}
          >
            {soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          {connected && (
            <>
              <button
                type="button"
                className={`btn btn-sm ${remoteState.isTorchOn ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setSetting('torch', !remoteState.isTorchOn)}
                title="Toggle phone flashlight"
              >
                {remoteState.isTorchOn ? <Zap size={14} /> : <ZapOff size={14} />}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${showSettings ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setShowSettings((v) => !v)}
                title="Adjust phone scanner settings"
              >
                <Settings size={14} /> Settings
              </button>
            </>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            <X size={14} /> Exit Remote
          </button>
        </div>
      </div>

      {/* Always-visible Active Scan Context Banner on Remote Control */}
      {connected && (() => {
        const pillStyle = {
          display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
          padding: '0.15rem 0.5rem', borderRadius: '999px',
          background: 'rgba(255,255,255,0.07)', border: '1px solid var(--border-glass)',
          fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-primary)',
        };
        if (mode === 'sports') {
          return (
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              title="Click to adjust phone scanner settings"
              style={{
                width: '100%', padding: '0.45rem 0.75rem', cursor: 'pointer', textAlign: 'left',
                borderRadius: '8px', background: 'rgba(0,0,0,0.22)', border: '1px solid var(--border-glass)',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                <span style={{ ...pillStyle, background: 'rgba(239,68,68,0.18)', borderColor: 'rgba(239,68,68,0.4)', color: '#fff' }}>
                  {remoteState.scanSport || 'Sports'}
                </span>
                <span style={pillStyle}>
                  Mode: {remoteState.captureMode === 'stack' ? 'Stack' : 'Front'}
                </span>
                <span style={{ ...pillStyle, color: remoteState.autoAdd ? '#4ade80' : 'var(--text-muted)' }}>
                  Auto-Add: {remoteState.autoAdd ? 'ON' : 'OFF'}
                </span>
                {remoteState.standMode && (
                  <span style={{ ...pillStyle, color: '#fbbf24' }}>Stand Mode</span>
                )}
              </div>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                <Settings size={12} /> {showSettings ? 'Hide Settings' : 'Settings'}
              </span>
            </button>
          );
        }
        const activeGameLabel = (remoteState.games || []).find((g) => g.value === remoteState.scanGame)?.label
          || (remoteState.scanGame || 'TCG').toUpperCase();
        const setCodes = remoteState.scanSetCodes || [];
        const singleSet = setCodes.length === 1
          ? (remoteState.sets || []).find((s) => s.code === setCodes[0])
          : null;
        const setSummary = setCodes.length === 0
          ? 'All sets'
          : (setCodes.length === 1 ? (singleSet?.name || setCodes[0].toUpperCase()) : `${setCodes.length} sets`);
        const finishSummary = remoteState.scanPrinting
          ? ((remoteState.printings || []).find((p) => p.value === remoteState.scanPrinting)?.label || remoteState.scanPrinting)
          : 'Auto';
        const containerSummary = remoteState.scanLocationName || 'Unsorted';
        return (
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            title="Click to adjust phone scanner settings"
            style={{
              width: '100%', padding: '0.45rem 0.75rem', cursor: 'pointer', textAlign: 'left',
              borderRadius: '8px', background: 'rgba(0,0,0,0.22)', border: '1px solid var(--border-glass)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
              <span style={{ ...pillStyle, background: 'rgba(239,68,68,0.18)', borderColor: 'rgba(239,68,68,0.4)', color: '#fff' }}>
                {activeGameLabel}
              </span>
              <span style={pillStyle}>Set: {setSummary}</span>
              <span style={pillStyle}>Finish: {finishSummary}</span>
              <span style={{
                ...pillStyle,
                ...(remoteState.scanLocationName ? { background: 'rgba(168,85,247,0.18)', borderColor: 'rgba(168,85,247,0.45)', color: '#d8b4fe' } : {}),
              }}>
                Container: {containerSummary}
              </span>
              <span style={{ ...pillStyle, color: remoteState.autoAdd ? '#4ade80' : 'var(--text-muted)' }}>
                Auto-Add: {remoteState.autoAdd ? 'ON' : 'OFF'}
              </span>
              <span style={{ ...pillStyle, color: remoteState.aiFallback !== false ? '#60a5fa' : 'var(--text-muted)' }}>
                AI Fallback: {remoteState.aiFallback !== false ? 'ON' : 'OFF'}
              </span>
              {remoteState.standMode && (
                <span style={{ ...pillStyle, color: '#fbbf24' }}>Stand Mode</span>
              )}
            </div>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
              <Settings size={12} /> {showSettings ? 'Hide Settings' : 'Settings'}
            </span>
          </button>
        );
      })()}

      {/* Collapsible Remote Settings Panel */}
      {connected && showSettings && (
        <div style={{
          padding: '0.75rem 0.9rem', borderRadius: '8px',
          background: 'rgba(0,0,0,0.28)', border: '1px solid var(--border-glass)',
          display: 'flex', flexDirection: 'column', gap: '0.65rem', fontSize: '0.8rem',
        }}>
          {mode === 'tcg' ? (
            <>
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
                {Array.isArray(remoteState.games) && remoteState.games.length > 0 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Game</span>
                    <select
                      className="select-control"
                      style={{ width: 'auto', fontSize: '0.78rem', padding: '0.28rem 0.5rem' }}
                      value={remoteState.scanGame || 'pokemon'}
                      onChange={(e) => { setSetting('game', e.target.value); setSetQuery(''); }}
                    >
                      {remoteState.games.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                    </select>
                  </label>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Detail</span>
                  <select
                    className="select-control"
                    style={{ width: 'auto', fontSize: '0.78rem', padding: '0.28rem 0.5rem' }}
                    value={remoteState.scanDetail ?? 2}
                    onChange={(e) => setSetting('scanDetail', Number(e.target.value))}
                  >
                    {SCAN_PROFILES.map((p, idx) => <option key={p.label} value={idx}>{p.label}</option>)}
                  </select>
                </label>
                {Array.isArray(remoteState.locations) && remoteState.locations.length > 0 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Container</span>
                    <select
                      className="select-control"
                      style={{ width: 'auto', maxWidth: '210px', fontSize: '0.78rem', padding: '0.28rem 0.5rem' }}
                      value={remoteState.scanLocationId ?? ''}
                      onChange={(e) => setSetting('locationId', e.target.value)}
                    >
                      <option value="">Unsorted</option>
                      {remoteState.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </label>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!remoteState.autoAdd} onChange={(e) => setSetting('autoAdd', e.target.checked)} />
                  <span>Auto-Add</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!remoteState.autoAddDuplicates} onChange={(e) => setSetting('autoAddDuplicates', e.target.checked)} />
                  <span>Auto-Add Duplicates</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }} title="When not in local catalog, fall back to Gemini and resolve native TCG pricing">
                  <input type="checkbox" checked={remoteState.aiFallback !== false} onChange={(e) => setSetting('aiFallback', e.target.checked)} />
                  <span>AI Fallback</span>
                </label>
                {remoteState.scanGame === 'mtg' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }} title="Prefer main MTG set over stamped prerelease/promo-pack twins (p/s)">
                    <input type="checkbox" checked={remoteState.preferMainSet !== false} onChange={(e) => setSetting('preferMainSet', e.target.checked)} />
                    <span>Skip Promo Twins</span>
                  </label>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }} title="Show hashed crop, decision reason, and ranked candidate scores">
                  <input type="checkbox" checked={!!remoteState.showDebug} onChange={(e) => setSetting('showDebug', e.target.checked)} />
                  <span>Diagnostics</span>
                </label>
              </div>

              {/* Finish pills */}
              {Array.isArray(remoteState.printings) && remoteState.printings.length > 0 && (
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem', marginRight: '0.15rem' }}>Finish:</span>
                  <button
                    type="button"
                    className={`btn btn-sm ${!remoteState.scanPrinting ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                    onClick={() => setSetting('printing', '')}
                  >Auto</button>
                  {remoteState.printings.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      className={`btn btn-sm ${remoteState.scanPrinting === p.value ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                      onClick={() => setSetting('printing', p.value)}
                    >{p.label}</button>
                  ))}
                </div>
              )}

              {/* Set filter */}
              {Array.isArray(remoteState.sets) && remoteState.sets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Set Filter:</span>
                    <input
                      type="text"
                      className="input-control"
                      placeholder="Search set name or code…"
                      value={setQuery}
                      onChange={(e) => setSetQuery(e.target.value)}
                      style={{ flex: '1 1 160px', maxWidth: '240px', padding: '0.25rem 0.5rem', fontSize: '0.76rem' }}
                    />
                    {(remoteState.scanSetCodes || []).length > 0 && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSetting('clearSets', true)} style={{ fontSize: '0.7rem', padding: '0.2rem 0.45rem' }}>
                        Clear ({remoteState.scanSetCodes.length})
                      </button>
                    )}
                  </div>
                  {(remoteState.scanSetCodes || []).length > 0 && (
                    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                      {remoteState.scanSetCodes.map((code) => (
                        <button
                          key={code}
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => setSetting('toggleSet', code)}
                          style={{ fontSize: '0.7rem', padding: '0.15rem 0.45rem' }}
                        >{code} ×</button>
                      ))}
                    </div>
                  )}
                  {setQuery.trim() && (
                    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', maxHeight: '96px', overflowY: 'auto' }}>
                      {remoteState.sets
                        .filter((s) => `${s.code} ${s.name}`.toLowerCase().includes(setQuery.trim().toLowerCase()))
                        .slice(0, 12)
                        .map((s) => {
                          const active = (remoteState.scanSetCodes || []).some((c) => c.toLowerCase() === String(s.code).toLowerCase());
                          return (
                            <button
                              key={s.code}
                              type="button"
                              className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => setSetting('toggleSet', s.code)}
                              style={{ fontSize: '0.7rem', padding: '0.18rem 0.45rem' }}
                            >{s.name} ({s.code})</button>
                          );
                        })}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
              {Array.isArray(remoteState.sports) && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Sport</span>
                  <select
                    className="select-control"
                    style={{ width: 'auto', fontSize: '0.78rem', padding: '0.28rem 0.5rem' }}
                    value={remoteState.scanSport || 'Baseball'}
                    onChange={(e) => setSetting('sport', e.target.value)}
                  >
                    {remoteState.sports.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
                  </select>
                </label>
              )}
              <div style={{ display: 'inline-flex', gap: '0.3rem' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${remoteState.captureMode === 'single' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setSetting('captureMode', 'single')}
                  style={{ fontSize: '0.74rem' }}
                >Single</button>
                <button
                  type="button"
                  className={`btn btn-sm ${remoteState.captureMode === 'stack' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setSetting('captureMode', 'stack')}
                  style={{ fontSize: '0.74rem' }}
                >Stack</button>
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={!!remoteState.autoAdd} onChange={(e) => setSetting('autoAdd', e.target.checked)} />
                <span>Auto-Add High Confidence</span>
              </label>
            </div>
          )}

          {/* Sound preview buttons */}
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', paddingTop: '0.25rem', borderTop: '1px solid var(--border-glass)' }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>Test sounds:</span>
            <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.7rem', padding: '0.18rem 0.5rem' }} onClick={() => playTieredChime(ensureAudio(), 0.25)}>
              &lt; $1
            </button>
            <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.7rem', padding: '0.18rem 0.5rem' }} onClick={() => playTieredChime(ensureAudio(), 2.5)}>
              $1–$5
            </button>
            <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.7rem', padding: '0.18rem 0.5rem' }} onClick={() => playTieredChime(ensureAudio(), 10)}>
              $5+
            </button>
          </div>

          {/* Phone camera zoom & exposure (shown when supported by phone lens) */}
          {(remoteState.zoomCaps || remoteState.exposureCaps) && (
            <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', alignItems: 'center', paddingTop: '0.25rem', borderTop: '1px solid var(--border-glass)' }}>
              {remoteState.zoomCaps && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  <span>Zoom {Number(remoteState.zoom ?? 1).toFixed(1)}×</span>
                  <input
                    type="range"
                    min={remoteState.zoomCaps.min}
                    max={remoteState.zoomCaps.max}
                    step={remoteState.zoomCaps.step || 0.1}
                    value={remoteState.zoom ?? remoteState.zoomCaps.min}
                    onChange={(e) => setSetting('zoom', parseFloat(e.target.value))}
                    style={{ width: '110px' }}
                  />
                </label>
              )}
              {remoteState.exposureCaps && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  <span>Exposure {Number(remoteState.exposure ?? 0).toFixed(1)}</span>
                  <input
                    type="range"
                    min={remoteState.exposureCaps.min}
                    max={remoteState.exposureCaps.max}
                    step={remoteState.exposureCaps.step || 0.1}
                    value={remoteState.exposure ?? 0}
                    onChange={(e) => setSetting('exposure', parseFloat(e.target.value))}
                    style={{ width: '110px' }}
                  />
                </label>
              )}
            </div>
          )}
        </div>
      )}

      {!connected ? (
        <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-secondary)', fontSize: '0.88rem', lineHeight: 1.5 }}>
          <p style={{ margin: '0 0 0.5rem 0', color: 'var(--text-strong)', fontWeight: 700 }}>
            Open the scanner camera on your phone while logged into the same account.
          </p>
          <p style={{ margin: 0 }}>
            Live viewfinder and keyboard controls will appear here automatically as soon as the phone camera is active.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {/* Left: Live Viewfinder + Controls */}
          <div style={{ flex: '0 0 250px', display: 'flex', flexDirection: 'column', gap: '0.6rem', margin: '0 auto' }}>
            <div style={{
              width: '250px', aspectRatio: '0.714', borderRadius: '10px', overflow: 'hidden',
              background: '#0b0f17', border: '1px solid var(--border-glass-hover)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative',
            }}>
              {previewImg ? (
                <img src={previewImg} alt="Live phone viewfinder" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Starting live view…</span>
              )}
              {remoteState.loading && (
                <div style={{ position: 'absolute', bottom: 8, left: '50%', transform: 'translateX(-50%)', background: 'rgba(15,23,42,0.85)', color: '#fff', fontSize: '0.72rem', fontWeight: 700, padding: '0.25rem 0.65rem', borderRadius: '999px' }}>
                  Scanning…
                </div>
              )}
            </div>

            {/* Action buttons */}
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => cmd('capture')}
                disabled={!!remoteState.loading}
                style={{ flex: 1, fontSize: '0.82rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}
              >
                <Camera size={15} /> Capture (Space)
              </button>
              {mode === 'sports' && remoteState.cardsightUsage && (
                <span
                  title={`CardSight API calls this month (${remoteState.cardsightUsage.month})`}
                  style={{
                    fontSize: '0.7rem', fontWeight: 700, padding: '0.12rem 0.45rem', borderRadius: '999px',
                    background: remoteState.cardsightUsage.quotaExhausted || remoteState.cardsightUsage.count >= remoteState.cardsightUsage.limit
                      ? 'rgba(239,68,68,0.2)'
                      : remoteState.cardsightUsage.count >= remoteState.cardsightUsage.limit * 0.8
                        ? 'rgba(251,191,36,0.2)'
                        : 'rgba(255,255,255,0.08)',
                    color: remoteState.cardsightUsage.quotaExhausted || remoteState.cardsightUsage.count >= remoteState.cardsightUsage.limit
                      ? '#f87171'
                      : remoteState.cardsightUsage.count >= remoteState.cardsightUsage.limit * 0.8
                        ? '#fbbf24'
                        : 'var(--text-secondary)',
                  }}
                >
                  CardSight: {remoteState.cardsightUsage.count}/{remoteState.cardsightUsage.limit}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-sm ${remoteState.autoScan ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => cmd('pause')}
                style={{ flex: 1, fontSize: '0.74rem' }}
              >
                {remoteState.autoScan ? <Pause size={13} /> : <Play size={13} />}
                {remoteState.autoScan ? ' Auto (P)' : ' Paused (P)'}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${remoteState.standMode ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => cmd('stand')}
                style={{ flex: 1, fontSize: '0.74rem' }}
              >
                Stand (S)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => cmd('rearm')}
                title="Re-arm scan (R)"
                style={{ fontSize: '0.74rem' }}
              >
                <RefreshCw size={13} />
              </button>
            </div>

            {/* Hashed crop + ranked candidate scores & decision diagnostics */}
            {mode === 'tcg' && (remoteState.debugHashImg || (remoteState.debugCandidates && remoteState.debugCandidates.length > 0) || remoteState.debugDecision) && (
              <div style={{
                padding: '0.55rem 0.65rem', borderRadius: '8px',
                background: 'rgba(0,0,0,0.28)', border: '1px dashed var(--border-glass-hover)',
                display: 'flex', gap: '0.6rem', alignItems: 'flex-start',
              }}>
                {remoteState.debugHashImg && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.2rem', flexShrink: 0 }}>
                    <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>Hashed crop</span>
                    <img
                      src={remoteState.debugHashImg}
                      alt="Hashed crop"
                      style={{ width: '52px', maxHeight: '76px', objectFit: 'contain', background: '#111', borderRadius: '3px', border: '1px solid var(--border-glass-hover)' }}
                    />
                  </div>
                )}
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.16rem' }}>
                  {remoteState.debugScoped !== null && remoteState.debugScoped !== undefined && (
                    <span style={{ fontSize: '0.64rem', fontWeight: 700, color: remoteState.debugScoped ? 'var(--type-grass)' : 'var(--accent-red)' }}>
                      {remoteState.debugScoped ? `Scoped: ${remoteState.debugScoped}` : 'Global catalog'}
                    </span>
                  )}
                  {remoteState.debugDecision && (
                    <span style={{
                      fontSize: '0.68rem', fontWeight: 700,
                      color: remoteState.debugDecision.outcome === 'auto'
                        ? 'var(--type-grass)'
                        : remoteState.debugDecision.outcome === 'confirm'
                          ? 'var(--accent-yellow)'
                          : 'var(--accent-red)',
                    }}>
                      {remoteState.debugDecision.reason}
                    </span>
                  )}
                  <span style={{ fontSize: '0.63rem', color: 'var(--text-muted)' }}>
                    {remoteState.debugCandidates?.[0]?.verified ? 'Top matches (inliers)' : 'Top matches (similarity)'}
                  </span>
                  {(!remoteState.debugCandidates || remoteState.debugCandidates.length === 0) ? (
                    <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>No candidates</span>
                  ) : remoteState.debugCandidates.slice(0, 5).map((cd, i) => {
                    const pass = cd.verified
                      ? (cd.inliers ?? 0) >= SCAN_MATCH_MIN_INLIERS
                      : (cd.score ?? 0) >= SCAN_MATCH_MIN_SCORE;
                    const label = cd.verified
                      ? `${cd.inliers} inl${cd.score != null ? ` (${cd.score.toFixed(2)})` : ''}`
                      : (cd.score != null ? cd.score.toFixed(2) : '?');
                    return (
                      <div key={i} style={{ fontSize: '0.69rem', color: i === 0 ? '#fff' : 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <span style={{ color: pass ? 'var(--type-grass)' : 'var(--accent-red)', fontWeight: 700 }}>{label}</span>
                        {' '}{cd.name} <span style={{ color: 'var(--text-muted)' }}>({cd.set} #{cd.number})</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {mode === 'sports' && remoteState.captureMode === 'stack' && (
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.76rem', color: 'var(--text-secondary)', padding: '0.35rem 0.5rem', borderRadius: '6px', background: 'rgba(0,0,0,0.2)' }}>
                <span><Layers size={12} style={{ verticalAlign: 'middle' }} /> {remoteState.stackPhase}: {remoteState.stackFrontsCount}F / {remoteState.stackBacksCount}B</span>
                {remoteState.stackPhase === 'fronts' && remoteState.stackFrontsCount > 0 && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => cmd('stack_backs')} style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}>
                    Backs (B)
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right: Live Prompt / Decision / Recent Scans */}
          <div style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {remoteState.debugDecision && (
              <div style={{
                fontSize: '0.78rem', fontWeight: 700, padding: '0.45rem 0.65rem', borderRadius: '6px',
                background: 'rgba(0,0,0,0.25)', border: '1px solid var(--border-glass)',
                color: remoteState.debugDecision.outcome === 'auto' ? 'var(--type-grass)'
                  : remoteState.debugDecision.outcome === 'confirm' ? 'var(--accent-yellow)' : 'var(--accent-red)',
              }}>
                {remoteState.debugDecision.reason}
              </div>
            )}

            {remoteState.scanStatus && (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', padding: '0.4rem 0.65rem', borderRadius: '6px', borderLeft: '3px solid var(--accent-red)', background: 'rgba(0,0,0,0.2)' }}>
                {remoteState.scanStatus}
              </div>
            )}

            {/* TCG Confirm Match */}
            {mode === 'tcg' && remoteState.confirmCard && (
              <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--accent-red)', background: 'rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--accent-yellow)' }}>Confirm Match</div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                  {remoteState.confirmCard.image_url && (
                    <img
                      src={remoteState.confirmCard.image_url}
                      alt={remoteState.confirmCard.name}
                      onClick={() => setZoomedCard({ card: remoteState.confirmCard, onPick: () => cmd('approve'), pickLabel: 'Add Now' })}
                      title="Click to view larger"
                      style={{ width: '76px', borderRadius: '5px', cursor: 'zoom-in' }}
                    />
                  )}
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{remoteState.confirmCard.name}</div>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>#{remoteState.confirmCard.number} · {remoteState.confirmCard.set_name}</div>
                    {remoteState.confirmCard.price != null && (
                      <div style={{ fontSize: '0.88rem', fontWeight: 800, color: 'var(--accent-yellow)', marginTop: '0.2rem' }}>
                        <Price value={remoteState.confirmCard.price} currency={remoteState.confirmCard.price_currency} />
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="btn btn-primary" onClick={() => cmd('approve')} style={{ flex: 1 }}>
                    <Check size={14} /> Add Now (Space / 1)
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => cmd('cancel')}>
                    Cancel (Esc)
                  </button>
                </div>
                {Array.isArray(remoteState.confirmAlternatives) && remoteState.confirmAlternatives.length > 0 && (
                  <div style={{ display: 'flex', gap: '0.45rem', overflowX: 'auto', paddingTop: '0.25rem' }}>
                    {remoteState.confirmAlternatives.slice(0, 7).map((alt, i) => (
                      <div
                        key={alt.id || i}
                        style={{ position: 'relative', flex: '0 0 68px', width: '68px', minWidth: '68px', maxWidth: '68px' }}
                      >
                        <button
                          type="button"
                          onClick={() => cmd('pick_alt', { index: i })}
                          style={{ width: '100%', background: 'none', border: '1px solid var(--border-glass)', borderRadius: '5px', padding: '0.2rem', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: '0.65rem' }}
                          title={`${alt.name} #${alt.number}`}
                        >
                          <div style={{ fontWeight: 800, color: 'var(--text-strong)', textAlign: 'left' }}>[{i + 2}]</div>
                          {alt.image_url && <img src={alt.image_url} alt={alt.name} style={{ width: '100%', aspectRatio: '0.718', objectFit: 'cover', borderRadius: '3px' }} />}
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>#{alt.number}</div>
                        </button>
                        {alt.image_url && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setZoomedCard({ card: alt, onPick: () => cmd('pick_alt', { index: i }), pickLabel: `Pick [${i + 2}]` }); }}
                            title="View larger"
                            style={{ position: 'absolute', top: 3, right: 3, width: 18, height: 18, borderRadius: '4px', border: 'none', background: 'rgba(15,23,42,0.82)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0 }}
                          >
                            <ZoomIn size={11} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TCG Duplicate Prompt */}
            {mode === 'tcg' && remoteState.dupCard && (
              <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--accent-yellow)', background: 'rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--accent-yellow)' }}>Same Card Again?</div>
                <div style={{ fontWeight: 800, color: 'var(--text-strong)' }}>
                  {remoteState.dupCard.name} #{remoteState.dupCard.number} ({remoteState.dupCard.set_name}) — Qty: {remoteState.dupQty || 1}
                </div>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('dup_qty', { delta: -1 })}>−</button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('dup_qty', { delta: 1 })}>+</button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => cmd('dup_add')} style={{ flex: 1 }}>
                    Add {remoteState.dupQty || 1} (Space)
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('dup_discard')}>
                    Discard (D)
                  </button>
                </div>
              </div>
            )}

            {/* TCG Candidate Picker */}
            {mode === 'tcg' && Array.isArray(remoteState.pickerMatches) && remoteState.pickerMatches.length > 0 && (
              <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--border-glass-hover)', background: 'rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-strong)' }}>Select Match (Keys 1–8)</span>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('dismiss_picker')}>Rescan (R)</button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: '0.5rem' }}>
                  {remoteState.pickerMatches.slice(0, 8).map((card, i) => (
                    <div key={card.id || i} style={{ position: 'relative', minWidth: 0 }}>
                      <button
                        type="button"
                        onClick={() => cmd('pick', { index: i })}
                        style={{ width: '100%', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)', borderRadius: '6px', padding: '0.35rem', cursor: 'pointer', textAlign: 'center', color: 'var(--text-strong)' }}
                      >
                        <div style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--accent-yellow)', marginBottom: '0.2rem', textAlign: 'left' }}>[{i + 1}]</div>
                        {card.image_url && <img src={card.image_url} alt={card.name} style={{ width: '100%', aspectRatio: '0.718', objectFit: 'cover', borderRadius: '4px' }} />}
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, marginTop: '0.25rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{card.name}</div>
                        <div style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>#{card.number}</div>
                        {card.price != null && (
                          <div style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--accent-yellow)', marginTop: '0.1rem' }}>
                            <Price value={card.price} currency={card.price_currency} />
                          </div>
                        )}
                      </button>
                      {card.image_url && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setZoomedCard({ card, onPick: () => cmd('pick', { index: i }), pickLabel: `Select [${i + 1}]` }); }}
                          title="View larger"
                          style={{ position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: '5px', border: 'none', background: 'rgba(15,23,42,0.85)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0 }}
                        >
                          <ZoomIn size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* TCG Quick Add Drawer open on phone */}
            {mode === 'tcg' && remoteState.drawerCard && (
              <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--type-grass)', background: 'rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--type-grass)' }}>Add to Collection</div>
                <div style={{ fontWeight: 800, color: 'var(--text-strong)' }}>
                  {remoteState.drawerCard.name} #{remoteState.drawerCard.number} ({remoteState.drawerCard.set_name})
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="btn btn-primary" onClick={() => cmd('drawer_submit')} style={{ flex: 1 }}>
                    <Check size={14} /> Add Card (Space)
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => cmd('drawer_close')}>
                    Close (Esc)
                  </button>
                </div>
              </div>
            )}

            {/* Sports Needs Review */}
            {mode === 'sports' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Queue: {remoteState.queueLength || 0} · Needs Review: {remoteState.reviewCount || 0}</span>
                  {(remoteState.reviewCount || 0) > 0 && !remoteState.activeReview && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => cmd('review_open')}>
                      Open Review (V)
                    </button>
                  )}
                </div>
                {remoteState.activeReview && (
                  <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--accent-yellow)', background: 'rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <div style={{ fontWeight: 800, color: 'var(--text-strong)' }}>
                      {remoteState.activeReview.player || 'Unknown Player'}
                      {remoteState.activeReview.set_name ? ` — ${remoteState.activeReview.set_name}` : ''}
                      {remoteState.activeReview.number ? ` #${remoteState.activeReview.number}` : ''}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                      {remoteState.activeReview.year} {remoteState.activeReview.brand} · {remoteState.activeReview.parallel || 'Base'}
                    </div>
                    {Array.isArray(remoteState.activeReview.suggestions) && remoteState.activeReview.suggestions.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                        {remoteState.activeReview.suggestions.slice(0, 5).map((s, idx) => (
                          <button key={idx} type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('review_suggestion', { index: idx })} style={{ fontSize: '0.72rem' }}>
                            [{idx + 1}] {s.player} {s.set_name} #{s.number}
                          </button>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => cmd('review_confirm')} style={{ flex: 1 }}>
                        <Check size={13} /> Confirm & Add (Space)
                      </button>
                      {remoteState.activeReview.hasBack && (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('review_swap')}>
                          <ArrowLeftRight size={13} /> Swap (F)
                        </button>
                      )}
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('review_discard')}>
                        Discard (D)
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => cmd('review_close')}>
                        Close (Esc)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Recent Scans */}
            {Array.isArray(remoteState.recentScans) && remoteState.recentScans.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Recent Scans</div>
                  {remoteState.recentScans[0]?.entry_id && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => cmd('delete_recent', { latest: true })}
                      title={`Delete last scanned card (${remoteState.recentScans[0].name})`}
                      style={{ fontSize: '0.68rem', padding: '0.18rem 0.45rem', color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                    >
                      <Trash2 size={11} /> Delete Last
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', overflowX: 'auto', paddingBottom: '0.2rem' }}>
                  {remoteState.recentScans.slice(0, 6).map((s, idx) => (
                    <div
                      key={s.entry_id || s.id || idx}
                      style={{ position: 'relative', flex: '0 0 78px', width: '78px', minWidth: '78px', maxWidth: '78px' }}
                    >
                      {s.entry_id && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); cmd('delete_recent', { entry_id: s.entry_id }); }}
                          title={`Delete ${s.name} from collection`}
                          aria-label={`Delete ${s.name}`}
                          style={{
                            position: 'absolute', top: '3px', right: '3px', zIndex: 10,
                            width: '20px', height: '20px', borderRadius: '50%', padding: 0,
                            background: 'rgba(220, 38, 38, 0.92)', border: '1px solid rgba(255,255,255,0.45)',
                            color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                            boxShadow: '0 2px 6px rgba(0,0,0,0.55)',
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setZoomedCard({
                          card: s,
                          onDelete: s.entry_id ? () => cmd('delete_recent', { entry_id: s.entry_id }) : null,
                        })}
                        title={`${s.name}${s.set_name ? ` — ${s.set_name}` : ''}${s.number ? ` #${s.number}` : ''} (click to view larger)`}
                        style={{
                          width: '78px',
                          background: 'none', border: 'none', padding: 0, cursor: 'zoom-in',
                          textAlign: 'center', fontSize: '0.66rem', color: 'var(--text-secondary)',
                        }}
                      >
                        {s.image_url && (
                          <img
                            src={s.image_url}
                            alt={s.name}
                            onError={(e) => {
                              const cur = e.currentTarget.src || '';
                              if (cur.endsWith('/low.webp')) e.currentTarget.src = cur.replace(/\/low\.webp$/, '/high.webp');
                              else if (cur.endsWith('/high.webp')) e.currentTarget.src = cur.replace(/\/high\.webp$/, '/low.png');
                            }}
                            style={{ width: '78px', height: '109px', objectFit: 'cover', borderRadius: '5px', border: '1px solid var(--border-glass)', display: 'block' }}
                          />
                        )}
                        <div style={{ width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-strong)', fontWeight: 600, marginTop: '0.2rem' }}>{s.name}</div>
                        <div
                          style={{ fontSize: '0.7rem', fontWeight: 800, color: s.price_suspect ? 'var(--accent-yellow)' : (Number(s.price) >= 5 ? 'var(--type-grass)' : 'var(--accent-yellow)'), marginTop: '0.05rem' }}
                          title={s.price_suspect ? `Questionable price: ${s.price_suspect_reason || 'low sample / asking prices only'}` : undefined}
                        >
                          <Price value={s.price} currency={s.price_currency} />
                          {s.price_suspect && <span style={{ marginLeft: '0.2rem' }}>⚠</span>}
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Click-to-zoom Card Lightbox */}
      {zoomedCard?.card && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomedCard(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 1200,
            background: 'rgba(5, 8, 16, 0.84)', backdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.25rem',
          }}
        >
          <div
            className="glass-panel"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '380px', width: '100%', padding: '1rem',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.65rem', textAlign: 'center',
            }}
          >
            {zoomedCard.card.image_url && (
              <img
                src={zoomedCard.card.image_url}
                alt={zoomedCard.card.name}
                style={{ width: '100%', maxHeight: '68vh', objectFit: 'contain', borderRadius: '8px', boxShadow: '0 10px 30px rgba(0,0,0,0.6)' }}
              />
            )}
            <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{zoomedCard.card.name}</div>
            {(zoomedCard.card.set_name || zoomedCard.card.number) && (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {zoomedCard.card.set_name || ''}{zoomedCard.card.number ? ` · #${zoomedCard.card.number}` : ''}
              </div>
            )}
            {zoomedCard.card.price != null && (
              <div style={{ fontSize: '1rem', fontWeight: 800, color: zoomedCard.card.price_suspect ? 'var(--accent-yellow)' : (Number(zoomedCard.card.price) >= 5 ? 'var(--type-grass)' : 'var(--accent-yellow)') }}>
                <Price value={zoomedCard.card.price} currency={zoomedCard.card.price_currency} />
                {zoomedCard.card.price_suspect && (
                  <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--accent-yellow)', marginTop: '0.15rem' }}>
                    ⚠ Questionable estimate: {zoomedCard.card.price_suspect_reason || 'low sample / asking prices only'}
                  </div>
                )}
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', width: '100%', marginTop: '0.2rem' }}>
              {zoomedCard.onPick && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  onClick={() => { const fn = zoomedCard.onPick; setZoomedCard(null); fn(); }}
                >
                  <Check size={14} /> {zoomedCard.pickLabel || 'Select'}
                </button>
              )}
              {zoomedCard.onDelete && (
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}
                  onClick={() => { const fn = zoomedCard.onDelete; setZoomedCard(null); fn(); }}
                >
                  <Trash2 size={14} /> Delete Scan
                </button>
              )}
              <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setZoomedCard(null)}>
                Close (Esc)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
