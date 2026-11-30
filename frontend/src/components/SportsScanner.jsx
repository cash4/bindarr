import { useState, useEffect, useRef } from 'react';
import { Camera, Sparkles, Upload, X, Plus, RotateCcw, CheckCircle2, Info, ScanLine, FileImage, FileSpreadsheet, DollarSign } from 'lucide-react';
import { useT } from '../utils/i18n';
import { fetchJson, sendJson, isAbortError } from '../utils/request';
import { isGameEnabled } from '../utils/games';
import { printingLabel } from '../utils/cardOptions';
import { useFinishes } from '../utils/useCustomFinishes';
import { requestDetect, DETECT_W } from '../utils/cardDetector';
import { localDewarpCard } from './scanner/scanFrame';
import SportsLiveScanner from './SportsLiveScanner';
import SportsSetManager from './SportsSetManager';

const SPORTS = ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Other'];
const CONDITIONS = ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played', 'Damaged'];
const GRADERS = ['Raw', 'PSA', 'BGS', 'CGC', 'SGC', 'TAG'];

const MAX_IMAGE_DIM = 1400;

const EMPTY_FORM = {
  sport: 'Baseball',
  player: '',
  year: '',
  brand: '',
  set_name: '',
  number: '',
  team: '',
  parallel: 'Base',
  serial_number: '',
  is_rookie: false,
  is_auto: false,
  is_relic: false,
  quantity: 1,
  condition: 'Near Mint',
  printing: 'Normal',
  purchase_price: '',
  market_value: '',
  grader: 'Raw',
  grade: '',
  cert_number: '',
  notes: '',
};

// Downscale camera/gallery photos client-side and run the corner detector once
// so we get BOTH:
//   - `original`: full-frame photo with natural margin (best for CardSight AI)
//   - `cropped`:  straightened card-only perspective crop (best for saved art)
function fileToCardImages(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(img.width, img.height, 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const fullCanvas = document.createElement('canvas');
        fullCanvas.width = w;
        fullCanvas.height = h;
        fullCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const original = fullCanvas.toDataURL('image/jpeg', 0.9);

        // Run the ONNX/contour card-corner detector on a 384x384 copy; fall back
        // gracefully to `original` if no card quad is detected or if it times out.
        const detectCanvas = document.createElement('canvas');
        detectCanvas.width = DETECT_W;
        detectCanvas.height = DETECT_W;
        detectCanvas.getContext('2d').drawImage(fullCanvas, 0, 0, DETECT_W, DETECT_W);

        let settled = false;
        const finish = (cropped) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ original, cropped: cropped || original });
        };
        const timer = setTimeout(() => finish(null), 2500);
        const submitted = requestDetect(detectCanvas, (found) => {
          if (found?.detected && Array.isArray(found.quad) && found.quad.length === 4) {
            const scratch = { current: null };
            finish(localDewarpCard(fullCanvas, found.quad, scratch));
          } else {
            finish(null);
          }
        });
        if (!submitted) finish(null);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function PhotoSlot({ label, hint, image, onPick, onClear, disabled }) {
  const { t } = useT();
  const cameraRef = useRef(null);
  const fileRef = useRef(null);

  const handleChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await onPick(file);
  };

  return (
    <div style={{
      flex: '1 1 220px',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.5rem',
      padding: '0.75rem',
      borderRadius: '10px',
      border: '1px dashed var(--border-subtle)',
      background: 'var(--bg-secondary)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <span style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--text-strong)' }}>{label}</span>
        {image && (
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '0.2rem 0.45rem', fontSize: '0.75rem' }}
            onClick={onClear}
            disabled={disabled}
            aria-label={t('sports.clearPhoto')}
          >
            <X size={13} />
          </button>
        )}
      </div>

      {image ? (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '170px', background: 'var(--bg-primary)', borderRadius: '8px', overflow: 'hidden' }}>
          <img src={image} alt={label} style={{ maxHeight: '220px', maxWidth: '100%', objectFit: 'contain' }} />
        </div>
      ) : (
        <div style={{
          minHeight: '170px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '0.5rem',
          color: 'var(--text-secondary)',
          fontSize: '0.8rem',
          textAlign: 'center',
          padding: '0.5rem',
        }}>
          <Camera size={28} style={{ opacity: 0.6 }} />
          <span>{hint}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-secondary"
          style={{ flex: 1, fontSize: '0.8rem', padding: '0.4rem 0.6rem' }}
          onClick={() => cameraRef.current?.click()}
          disabled={disabled}
        >
          <Camera size={14} />
          <span>{t('sports.takePhoto')}</span>
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          style={{ flex: 1, fontSize: '0.8rem', padding: '0.4rem 0.6rem' }}
          onClick={() => fileRef.current?.click()}
          disabled={disabled}
        >
          <Upload size={14} />
          <span>{t('sports.uploadPhoto')}</span>
        </button>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={handleChange} style={{ display: 'none' }} />
        <input ref={fileRef} type="file" accept="image/*" onChange={handleChange} style={{ display: 'none' }} />
      </div>
    </div>
  );
}

export default function SportsScanner({ active = true, onAddSuccess, onOpenSet, showToast }) {
  const { t } = useT();
  const [entryMode, setEntryMode] = useState('live'); // 'live' | 'manual' | 'csv'
  const [status, setStatus] = useState(null);
  const [frontImage, setFrontImage] = useState('');
  const [frontOriginal, setFrontOriginal] = useState('');
  const [backImage, setBackImage] = useState('');
  const [identifying, setIdentifying] = useState(false);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confidence, setConfidence] = useState(null);
  const [identifiedBy, setIdentifiedBy] = useState(null); // { provider, fallbackUsed, fallbackReason }
  const [suggestions, setSuggestions] = useState([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const { finishes: sportsFinishes, addFinish: addSportsFinish } = useFinishes('sports');
  const [addingCustomFinish, setAddingCustomFinish] = useState(false);
  const [customFinishDraft, setCustomFinishDraft] = useState('');
  const [recent, setRecent] = useState([]);

  // CSV Set Checklist import state
  const [csvSetName, setCsvSetName] = useState('');
  const [csvSport, setCsvSport] = useState('Baseball');
  const [csvYear, setCsvYear] = useState('');
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState('');
  const [csvImportOwned, setCsvImportOwned] = useState(true);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvResult, setCsvResult] = useState(null);
  const [csvError, setCsvError] = useState('');
  const [setsRefreshKey, setSetsRefreshKey] = useState(0);

  const sportsEnabled = isGameEnabled('sports');

  useEffect(() => {
    const controller = new AbortController();
    fetchJson('/api/sports/status', { signal: controller.signal })
      .then(({ data }) => setStatus(data))
      .catch((err) => {
        if (!isAbortError(err)) setStatus({ configured: false, model: '' });
      });
    return () => controller.abort();
  }, []);

  const setField = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handlePickPhoto = async (side, file) => {
    setError('');
    try {
      const { original, cropped } = await fileToCardImages(file);
      if (side === 'front') {
        setFrontImage(cropped);
        setFrontOriginal(original);
      } else {
        setBackImage(cropped);
      }
    } catch {
      setError(t('sports.errReadPhoto'));
    }
  };

  const handleIdentify = async () => {
    if (!frontImage) return;
    setIdentifying(true);
    setError('');
    setConfidence(null);
    try {
      const { data } = await sendJson('/api/sports/identify', 'POST', {
        frontImage,
        identifyImage: frontOriginal || undefined,
        backImage: backImage || undefined,
        sport: form.sport,
      });
      const c = data?.card || {};
      const parallel = c.parallel || 'Base';
      setForm((prev) => ({
        ...prev,
        sport: SPORTS.includes(c.sport) ? c.sport : prev.sport,
        player: c.player || prev.player,
        year: c.year || '',
        brand: c.brand || '',
        set_name: c.set_name || '',
        number: c.number || '',
        team: c.team || '',
        parallel,
        serial_number: c.serial_number || '',
        is_rookie: Boolean(c.is_rookie),
        is_auto: Boolean(c.is_auto),
        is_relic: Boolean(c.is_relic),
        printing: parallel.toLowerCase() !== 'base' ? parallel : 'Normal',
        market_value: c.market_value != null ? String(c.market_value) : prev.market_value,
        grader: c.grader || prev.grader,
        grade: c.grade != null ? String(c.grade) : prev.grade,
        cert_number: c.cert_number || prev.cert_number,
        cardsight_id: c.cardsight_id || '',
        cardsight_parallel_id: c.cardsight_parallel_id || '',
        notes: c.notes || '',
      }));
      setConfidence(c.confidence || 'medium');
      setIdentifiedBy({
        provider: data?.provider || 'gemini',
        fallbackUsed: !!data?.fallback_used,
        fallbackReason: data?.fallback_reason || '',
      });
      setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
      showToast && showToast(t('sports.identifiedToast', { player: c.player || t('sports.unknownPlayer') }));
    } catch (err) {
      setError(err.message || t('sports.errIdentify'));
    } finally {
      setIdentifying(false);
    }
  };

  const handleFetchPrice = async () => {
    if (!form.player.trim() && !form.cardsight_id) return;
    setPricingLoading(true);
    setError('');
    try {
      const { data } = await sendJson('/api/sports/price', 'POST', {
        cardsight_id: form.cardsight_id || undefined,
        cardsight_parallel_id: form.cardsight_parallel_id || undefined,
        player: form.player,
        year: form.year,
        brand: form.brand,
        set_name: form.set_name,
        number: form.number,
        parallel: form.parallel,
        sport: form.sport,
        grader: form.grader,
        grade: form.grader !== 'Raw' && form.grade !== '' ? Number(form.grade) : null,
      });
      if (data?.market_value != null) {
        setForm((prev) => ({
          ...prev,
          market_value: String(data.market_value),
          cardsight_id: data.cardsight_id || prev.cardsight_id,
        }));
        showToast && showToast(t('sports.priceFoundToast', {
          price: Number(data.market_value).toFixed(2),
          count: data.sample_size || 1,
        }));
      }
    } catch (err) {
      showToast && showToast(err.message || t('sports.priceNotFound'));
    } finally {
      setPricingLoading(false);
    }
  };

  const resetForm = () => {
    setFrontImage('');
    setFrontOriginal('');
    setBackImage('');
    setConfidence(null);
    setIdentifiedBy(null);
    setSuggestions([]);
    setError('');
    setForm((prev) => ({ ...EMPTY_FORM, sport: prev.sport }));
  };

  const saveCard = async ({ keepForm = false } = {}) => {
    if (!form.player.trim()) {
      setError(t('sports.errPlayerRequired'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { data } = await sendJson('/api/sports/cards', 'POST', {
        ...form,
        quantity: Number(form.quantity) || 1,
        purchase_price: form.purchase_price === '' ? 0 : Number(form.purchase_price),
        market_value: form.market_value === '' ? null : Number(form.market_value),
        grade: form.grader !== 'Raw' && form.grade !== '' ? Number(form.grade) : null,
        frontImage: frontImage || undefined,
        backImage: backImage || undefined,
      });
      showToast && showToast(t('sports.addedToast', { name: data?.card?.name || form.player }));
      setRecent((prev) => [{
        ...data.card,
        preview: frontImage || data.card?.image_url,
        provider: identifiedBy?.provider || null,
        fallback_used: !!identifiedBy?.fallbackUsed,
      }, ...prev].slice(0, 8));
      onAddSuccess && onAddSuccess();
      if (keepForm) {
        // Keep player/set/number/photo so another parallel/finish can be logged in 2 taps.
        setForm((prev) => ({ ...prev, serial_number: '', purchase_price: '', market_value: '', cert_number: '', notes: '' }));
      } else {
        resetForm();
      }
    } catch (err) {
      setError(err.message || t('sports.errSave'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = (e) => {
    e.preventDefault();
    saveCard({ keepForm: false });
  };

  const handleCsvFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCsvFileName(file.name);
    if (!csvSetName.trim()) {
      setCsvSetName(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
    }
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result || ''));
    reader.onerror = () => setCsvError(t('sports.errReadPhoto'));
    reader.readAsText(file);
  };

  const handleCsvImport = async (e) => {
    e.preventDefault();
    if (!csvSetName.trim() || !csvText.trim()) return;
    setCsvImporting(true);
    setCsvError('');
    setCsvResult(null);
    try {
      const { data } = await sendJson('/api/sports/sets/import-csv', 'POST', {
        set_name: csvSetName.trim(),
        sport: csvSport,
        year: csvYear.trim(),
        csv: csvText,
        import_owned: csvImportOwned,
      });
      setCsvResult(data);
      setSetsRefreshKey((k) => k + 1);
      showToast && showToast(t('sports.csvImportedToast', { count: data.imported, set: data.set_name }));
      onAddSuccess && onAddSuccess();
    } catch (err) {
      setCsvError(err.message || t('sports.csvErrImport'));
    } finally {
      setCsvImporting(false);
    }
  };

  const fieldLabelStyle = { display: 'block', fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '0.25rem' };

  return (
    <div style={{ maxWidth: '860px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {!sportsEnabled && (
        <div className="glass-panel" style={{ padding: '0.85rem 1rem', display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          <Info size={16} style={{ color: 'var(--accent-yellow)', flexShrink: 0 }} />
          <span>{t('sports.enableGameHint')}</span>
        </div>
      )}

      {status && !status.configured && (
        <div className="glass-panel" style={{ padding: '0.85rem 1rem', display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          <Sparkles size={16} style={{ color: 'var(--accent-yellow)', flexShrink: 0 }} />
          <span>{t('sports.geminiNotConfigured')}</span>
        </div>
      )}

      <div className="sub-nav-tabs" role="group" style={{ maxWidth: '580px', margin: '0 auto', width: '100%' }}>
        <button
          type="button"
          aria-pressed={entryMode === 'live'}
          className={`sub-nav-tab ${entryMode === 'live' ? 'active' : ''}`}
          onClick={() => setEntryMode('live')}
        >
          <ScanLine size={16} />
          <span>{t('sports.modeLive')}</span>
        </button>
        <button
          type="button"
          aria-pressed={entryMode === 'manual'}
          className={`sub-nav-tab ${entryMode === 'manual' ? 'active' : ''}`}
          onClick={() => setEntryMode('manual')}
        >
          <FileImage size={16} />
          <span>{t('sports.modeManual')}</span>
        </button>
        <button
          type="button"
          aria-pressed={entryMode === 'csv'}
          className={`sub-nav-tab ${entryMode === 'csv' ? 'active' : ''}`}
          onClick={() => setEntryMode('csv')}
        >
          <FileSpreadsheet size={16} />
          <span>{t('sports.modeCsv')}</span>
        </button>
      </div>

      {entryMode === 'live' ? (
        active ? <SportsLiveScanner status={status} onAddSuccess={onAddSuccess} showToast={showToast} /> : null
      ) : entryMode === 'csv' ? (
        <>
          <SportsSetManager cardsightConfigured={!!status?.cardsight} refreshKey={setsRefreshKey} onChanged={onAddSuccess} onOpenSet={onOpenSet} showToast={showToast} />
          <form className="glass-panel" onSubmit={handleCsvImport} style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{t('sports.csvTitle')}</h3>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {t('sports.csvSubtitle')}
            </p>
          </div>

          {csvError && (
            <div style={{
              padding: '0.65rem 0.85rem', borderRadius: '8px',
              background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.35)',
              color: 'var(--text-strong)', fontSize: '0.85rem',
            }}>
              {csvError}
            </div>
          )}

          {csvResult && (
            <div style={{
              padding: '0.7rem 0.9rem', borderRadius: '8px',
              background: 'rgba(34, 197, 94, 0.12)', border: '1px solid rgba(34, 197, 94, 0.35)',
              color: 'var(--text-strong)', fontSize: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <CheckCircle2 size={16} style={{ color: '#22c55e', flexShrink: 0 }} />
                <span>{t('sports.csvSuccessSummary', { count: csvResult.imported, set: csvResult.set_name, owned: csvResult.owned_added })}</span>
              </div>
              {onOpenSet && csvResult.set_id && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.76rem', padding: '0.3rem 0.65rem' }}
                  onClick={() => onOpenSet({ setId: csvResult.set_id, game: 'sports', lang: 'en' })}
                >
                  {t('sports.openInBrowse')}
                </button>
              )}
            </div>
          )}

          <div className="sports-form-grid">
            <div className="sports-form-wide">
              <label style={fieldLabelStyle} htmlFor="sports-csv-set">{t('sports.setName')}</label>
              <input
                id="sports-csv-set"
                className="input-control"
                required
                placeholder="e.g. 2024 Topps Series 1 Baseball"
                value={csvSetName}
                onChange={(e) => setCsvSetName(e.target.value)}
              />
            </div>
            <div>
              <label style={fieldLabelStyle} htmlFor="sports-csv-sport">{t('sports.sport')}</label>
              <select
                id="sports-csv-sport"
                className="select-control"
                value={csvSport}
                onChange={(e) => setCsvSport(e.target.value)}
              >
                {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label style={fieldLabelStyle} htmlFor="sports-csv-year">{t('sports.year')}</label>
              <input
                id="sports-csv-year"
                className="input-control"
                placeholder="2024"
                value={csvYear}
                onChange={(e) => setCsvYear(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <label className="btn btn-secondary" style={{ cursor: 'pointer', fontSize: '0.82rem', margin: 0 }}>
              <Upload size={14} />
              <span>{csvFileName || t('sports.csvChooseFile')}</span>
              <input type="file" accept=".csv,.txt" onChange={handleCsvFile} style={{ display: 'none' }} />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', color: 'var(--text-strong)', cursor: 'pointer' }}>
              <input type="checkbox" checked={csvImportOwned} onChange={(e) => setCsvImportOwned(e.target.checked)} />
              <span>{t('sports.csvImportOwned')}</span>
            </label>
          </div>

          <div className="sports-form-full">
            <label style={fieldLabelStyle} htmlFor="sports-csv-text">{t('sports.csvPasteLabel')}</label>
            <textarea
              id="sports-csv-text"
              className="input-control"
              rows={7}
              required
              placeholder={'Number,Player,Team,Rookie,Owned\n1,Aaron Judge,New York Yankees,No,1\n2,Shohei Ohtani,Los Angeles Dodgers,No,0'}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              style={{ fontFamily: 'monospace', fontSize: '0.8rem', resize: 'vertical' }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary" disabled={csvImporting || !csvSetName.trim() || !csvText.trim()}>
              <FileSpreadsheet size={15} />
              <span>{csvImporting ? t('sports.csvImporting') : t('sports.csvImportBtn')}</span>
            </button>
          </div>
          </form>
        </>
      ) : (
        <>
          <div className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{t('sports.photosTitle')}</h3>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{t('sports.photosSubtitle')}</p>
          </div>
          {confidence && (
            <span
              title={identifiedBy?.fallbackReason || undefined}
              style={{
                fontSize: '0.75rem',
                padding: '0.2rem 0.55rem',
                borderRadius: '999px',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-strong)',
              }}
            >
              {identifiedBy?.provider === 'cardsight' ? 'CardSight · ' : (identifiedBy?.fallbackUsed ? 'Gemini (fallback) · ' : 'Gemini · ')}
              {t('sports.confidence', { level: confidence })}
              {identifiedBy?.fallbackReason ? ` (${identifiedBy.fallbackReason})` : ''}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          <PhotoSlot
            label={t('sports.frontPhoto')}
            hint={t('sports.frontHint')}
            image={frontImage}
            onPick={(file) => handlePickPhoto('front', file)}
            onClear={() => { setFrontImage(''); setFrontOriginal(''); }}
            disabled={identifying || saving}
          />
          <PhotoSlot
            label={t('sports.backPhoto')}
            hint={t('sports.backHint')}
            image={backImage}
            onPick={(file) => handlePickPhoto('back', file)}
            onClear={() => setBackImage('')}
            disabled={identifying || saving}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleIdentify}
            disabled={!frontImage || identifying || saving || !status?.configured}
          >
            <Sparkles size={16} />
            <span>{identifying ? t('sports.identifying') : t('sports.identifyBtn')}</span>
          </button>
          {status?.configured && (
            <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              {status.cardsight && status.gemini
                ? t('sports.providerCardsightWithFallback', { model: status.model })
                : status.cardsight
                  ? t('sports.providerCardsightOnly')
                  : t('sports.modelLabel', { model: status.model })}
            </span>
          )}
        </div>
      </div>

      <form className="glass-panel" onSubmit={handleSave} style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-strong)' }}>{t('sports.detailsTitle')}</h3>

        {suggestions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              {t('sports.cardsightSuggestions')}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
              {suggestions.map((s, sIdx) => (
                <button
                  key={`${s.cardsight_id || s.player}-${sIdx}`}
                  type="button"
                  className="btn btn-secondary"
                  style={{ fontSize: '0.76rem', padding: '0.3rem 0.6rem', textAlign: 'left' }}
                  onClick={() => setForm((prev) => ({
                    ...prev,
                    sport: SPORTS.includes(s.sport) ? s.sport : prev.sport,
                    player: s.player || prev.player,
                    year: s.year || prev.year,
                    brand: s.brand || prev.brand,
                    set_name: s.set_name || prev.set_name,
                    number: s.number || prev.number,
                    team: s.team || prev.team,
                    parallel: s.parallel || 'Base',
                    serial_number: s.serial_number || prev.serial_number,
                    is_rookie: !!s.is_rookie,
                    is_auto: !!s.is_auto,
                    is_relic: !!s.is_relic,
                    cardsight_id: s.cardsight_id || '',
                  }))}
                >
                  <span>{s.player}{s.set_name ? ` — ${s.set_name}` : ''}{s.number ? ` #${s.number}` : ''}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div style={{
            padding: '0.65rem 0.85rem',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: 'var(--text-strong)',
            fontSize: '0.85rem',
          }}>
            {error}
          </div>
        )}

        <div className="sports-form-grid">
          <div className="sports-form-wide">
            <label style={fieldLabelStyle} htmlFor="sports-player">{t('sports.player')}</label>
            <input
              id="sports-player"
              className="input-control"
              type="text"
              required
              placeholder={t('sports.playerPlaceholder')}
              value={form.player}
              onChange={(e) => setField('player', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-sport">{t('sports.sport')}</label>
            <select
              id="sports-sport"
              className="select-control"
              value={form.sport}
              onChange={(e) => setField('sport', e.target.value)}
            >
              {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-year">{t('sports.year')}</label>
            <input
              id="sports-year"
              className="input-control"
              type="text"
              placeholder="2024"
              value={form.year}
              onChange={(e) => setField('year', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-brand">{t('sports.brand')}</label>
            <input
              id="sports-brand"
              className="input-control"
              type="text"
              placeholder="Topps, Panini..."
              value={form.brand}
              onChange={(e) => setField('brand', e.target.value)}
            />
          </div>
          <div className="sports-form-wide">
            <label style={fieldLabelStyle} htmlFor="sports-set">{t('sports.setName')}</label>
            <input
              id="sports-set"
              className="input-control"
              type="text"
              placeholder="2024 Topps Chrome"
              value={form.set_name}
              onChange={(e) => setField('set_name', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-number">{t('sports.cardNumber')}</label>
            <input
              id="sports-number"
              className="input-control"
              type="text"
              placeholder="17"
              value={form.number}
              onChange={(e) => setField('number', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-team">{t('sports.team')}</label>
            <input
              id="sports-team"
              className="input-control"
              type="text"
              placeholder="Los Angeles Dodgers"
              value={form.team}
              onChange={(e) => setField('team', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-parallel">{t('sports.parallel')}</label>
            <input
              id="sports-parallel"
              className="input-control"
              type="text"
              placeholder="Base, Refractor..."
              value={form.parallel}
              onChange={(e) => setField('parallel', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-serial">{t('sports.serialNumber')}</label>
            <input
              id="sports-serial"
              className="input-control"
              type="text"
              placeholder="42/99"
              value={form.serial_number}
              onChange={(e) => setField('serial_number', e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', fontSize: '0.85rem', color: 'var(--text-strong)' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={form.is_rookie} onChange={(e) => setField('is_rookie', e.target.checked)} />
            <span>{t('sports.rookie')}</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={form.is_auto} onChange={(e) => setField('is_auto', e.target.checked)} />
            <span>{t('sports.auto')}</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={form.is_relic} onChange={(e) => setField('is_relic', e.target.checked)} />
            <span>{t('sports.relic')}</span>
          </label>
        </div>

        <div className="sports-form-grid">
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-qty">{t('sports.quantity')}</label>
            <input
              id="sports-qty"
              className="input-control"
              type="number"
              min="1"
              max="999"
              value={form.quantity}
              onChange={(e) => setField('quantity', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-condition">{t('sports.condition')}</label>
            <select
              id="sports-condition"
              className="select-control"
              value={form.condition}
              onChange={(e) => setField('condition', e.target.value)}
            >
              {CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-printing">{t('sports.printing')}</label>
            <select
              id="sports-printing"
              className="select-control"
              value={form.printing}
              onChange={(e) => {
                if (e.target.value === '__add_custom__') {
                  setAddingCustomFinish(true);
                } else {
                  setAddingCustomFinish(false);
                  setField('printing', e.target.value);
                }
              }}
            >
              {(form.printing && !sportsFinishes.some(p => p.value === form.printing)
                ? [...sportsFinishes, { value: form.printing, label: form.printing }]
                : sportsFinishes
              ).map((p) => <option key={p.value} value={p.value}>{printingLabel(t, p.value, 'sports')}</option>)}
              <option value="__add_custom__">+ {t('printing.addCustom')}</option>
            </select>
            {addingCustomFinish && (
              <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.35rem' }}>
                <input
                  type="text"
                  className="input-control"
                  maxLength={60}
                  placeholder={t('printing.customPlaceholder')}
                  value={customFinishDraft}
                  onChange={(e) => setCustomFinishDraft(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const clean = customFinishDraft.trim();
                      if (clean) {
                        try { await addSportsFinish(clean); } catch { /* ignore */ }
                        setField('printing', clean);
                      }
                      setCustomFinishDraft('');
                      setAddingCustomFinish(false);
                    }
                  }}
                  style={{ flex: 1, fontSize: '0.78rem', padding: '0.28rem 0.45rem' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.74rem', padding: '0.28rem 0.5rem' }}
                  onClick={async () => {
                    const clean = customFinishDraft.trim();
                    if (clean) {
                      try { await addSportsFinish(clean); } catch { /* ignore */ }
                      setField('printing', clean);
                    }
                    setCustomFinishDraft('');
                    setAddingCustomFinish(false);
                  }}
                >
                  {t('common.save')}
                </button>
              </div>
            )}
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-paid">{t('sports.purchasePrice')}</label>
            <input
              id="sports-paid"
              className="input-control"
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={form.purchase_price}
              onChange={(e) => setField('purchase_price', e.target.value)}
            />
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-value">{t('sports.marketValue')}</label>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <input
                id="sports-value"
                className="input-control"
                type="number"
                min="0"
                step="0.01"
                placeholder="0.00"
                value={form.market_value}
                onChange={(e) => setField('market_value', e.target.value)}
              />
              {status?.cardsight && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '0.35rem 0.55rem', flexShrink: 0 }}
                  disabled={pricingLoading || (!form.player.trim() && !form.cardsight_id)}
                  onClick={handleFetchPrice}
                  title={t('sports.fetchPriceHint')}
                  aria-label={t('sports.fetchPriceHint')}
                >
                  <DollarSign size={14} />
                </button>
              )}
            </div>
          </div>
          <div>
            <label style={fieldLabelStyle} htmlFor="sports-grader">{t('sports.grader')}</label>
            <select
              id="sports-grader"
              className="select-control"
              value={form.grader}
              onChange={(e) => setField('grader', e.target.value)}
            >
              {GRADERS.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </div>
          {form.grader !== 'Raw' && (
            <>
              <div>
                <label style={fieldLabelStyle} htmlFor="sports-grade">{t('sports.grade')}</label>
                <input
                  id="sports-grade"
                  className="input-control"
                  type="number"
                  min="1"
                  max="10"
                  step="0.5"
                  placeholder="10"
                  value={form.grade}
                  onChange={(e) => setField('grade', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle} htmlFor="sports-cert">{t('sports.certNumber')}</label>
                <input
                  id="sports-cert"
                  className="input-control"
                  type="text"
                  placeholder="12345678"
                  value={form.cert_number}
                  onChange={(e) => setField('cert_number', e.target.value)}
                />
              </div>
            </>
          )}
        </div>

        <div className="sports-form-full">
          <label style={fieldLabelStyle} htmlFor="sports-notes">{t('sports.notes')}</label>
          <input
            id="sports-notes"
            className="input-control"
            type="text"
            placeholder={t('sports.notesPlaceholder')}
            value={form.notes}
            onChange={(e) => setField('notes', e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={resetForm} disabled={saving || identifying}>
            <RotateCcw size={15} />
            <span>{t('sports.reset')}</span>
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => saveCard({ keepForm: true })} disabled={saving || identifying}>
            <Plus size={15} />
            <span>{t('sports.addKeepBtn')}</span>
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || identifying}>
            <Plus size={16} />
            <span>{saving ? t('sports.saving') : t('sports.addBtn')}</span>
          </button>
        </div>
      </form>

          {recent.length > 0 && (
            <div className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-strong)' }}>
                <CheckCircle2 size={15} style={{ color: '#22c55e' }} />
                <span>{t('sports.recentTitle')}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {recent.map((c, idx) => (
                  <div key={`${c.id}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    {(c.preview || c.image_url) && (
                      <img src={c.preview || c.image_url} alt={c.name} style={{ width: '32px', height: '44px', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--border-subtle)' }} />
                    )}
                    <span style={{ color: 'var(--text-strong)', fontWeight: 500 }}>{c.name}</span>
                    <span>{c.set_name}{c.number ? ` #${c.number}` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
