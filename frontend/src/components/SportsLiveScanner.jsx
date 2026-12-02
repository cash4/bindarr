import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera, RefreshCw, AlertTriangle, X, Zap, ZapOff, SwitchCamera,
  Sparkles, Layers, FlipHorizontal, CheckCircle2, ArrowRight, ArrowLeftRight,
  Pause, Play, Trash2, Plus, Wifi,
} from 'lucide-react';
import { useT } from '../utils/i18n';
import { isScreenFlipped, toggleScreenFlip, SCREEN_FLIP_EVENT } from '../utils/flipScreen';
import { onActivateKey } from '../utils/a11y';
import { nextCamera } from '../utils/cameraPick';
import { sendJson } from '../utils/request';
import { printingLabel } from '../utils/cardOptions';
import { useFinishes } from '../utils/useCustomFinishes';
import { useCameraStream } from './scanner/useCameraStream';
import { useScanPipeline } from './scanner/useScanPipeline';
import { useGuideGesture } from './scanner/useGuideGesture';
import { useStableCallback } from '../utils/useStableCallback';
import { openModals } from '../utils/modalBehavior';
import { quadSignature, signatureDistance } from '../utils/cardSignature';
import { buildFramedCanvas as frameCanvas, buildFullVideoCanvas, localDewarpCard } from './scanner/scanFrame';
import { DetectOutline, AutoStatePill } from './scanner/LiveOverlays';
import RemoteScannerPanel from './scanner/RemoteScannerPanel';
import { useScanRemoteHost } from './scanner/useScanRemoteHost';

const STAND_FULL_QUAD = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];
const STAND_MODE_KEY = 'bindarr_sports_stand_mode';

const SPORTS = ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Other'];
const CONDITIONS = ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played', 'Damaged'];
const GRADERS = ['Raw', 'PSA', 'BGS', 'CGC', 'SGC', 'TAG'];

let nextItemId = 1;
const uid = () => `sp-${Date.now()}-${nextItemId++}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function SportsLiveScanner({ status, onAddSuccess, showToast }) {
  const { t } = useT();
  const { finishes: sportsFinishes } = useFinishes('sports');

  // Capture mode: 'single' (Front -> Flip -> Back) or 'stack' (All Fronts -> All Backs)
  const [captureMode, setCaptureMode] = useState('single');
  const [scanSport, setScanSport] = useState('Baseball');
  const [autoAdd, setAutoAdd] = useState(true);
  const [autoScan, setAutoScan] = useState(true);
  const [remoteMode, setRemoteMode] = useState(false);
  const [standMode, setStandMode] = useState(() => {
    try { return localStorage.getItem(STAND_MODE_KEY) === '1'; } catch { return false; }
  });
  const [standPill, setStandPill] = useState(null);
  const [scanFlash, setScanFlash] = useState(null);

  // Single-card state
  const [pendingFront, setPendingFront] = useState(null); // cropped data URL

  // Stack mode state
  const [stackPhase, setStackPhase] = useState('fronts'); // 'fronts' | 'backs' | 'pair'
  const [stackOrder, setStackOrder] = useState('reverse'); // 'reverse' (flipped pile) | 'same'
  const [stackFronts, setStackFronts] = useState([]); // [{ id, image }]
  const [stackBacks, setStackBacks] = useState([]); // [{ id, image }]

  // Background Gemini identification queue & review/recent lists
  const [queue, setQueue] = useState([]); // [{ id, frontImage, backImage }]
  const processingRef = useRef(false);
  const unmountedRef = useRef(false);
  const [reviewItems, setReviewItems] = useState([]); // [{ id, frontImage, backImage, card, error }]
  const [activeReviewId, setActiveReviewId] = useState(null);
  const [reviewForm, setReviewForm] = useState(null);
  const [savingReview, setSavingReview] = useState(false);
  const [recent, setRecent] = useState([]);
  const [cardsightUsage, setCardsightUsage] = useState(() => status?.cardsight_usage || null);
  const [screenFlipped, setScreenFlippedState] = useState(() => isScreenFlipped());
  useEffect(() => {
    const onFlip = (e) => setScreenFlippedState(!!e.detail);
    window.addEventListener(SCREEN_FLIP_EVENT, onFlip);
    return () => window.removeEventListener(SCREEN_FLIP_EVENT, onFlip);
  }, []);
  useEffect(() => {
    if (status?.cardsight_usage) setCardsightUsage(status.cardsight_usage);
  }, [status?.cardsight_usage]);

  const guide = useGuideGesture();
  const dewarpCanvasRef = useRef(null);
  const beepCtxRef = useRef(null);
  const handleCaptureRef = useRef(null);
  const loadingRef = useRef(false);
  const captureBlockedRef = useRef(false);
  const resolvedDupIdRef = useRef(null);
  const lastCapturedSigRef = useRef(null);
  const lastAutoCaptureAtRef = useRef(0);

  // Mirror state in refs for the camera auto-capture callback
  const captureModeRef = useRef(captureMode);
  captureModeRef.current = captureMode;
  const pendingFrontRef = useRef(pendingFront);
  pendingFrontRef.current = pendingFront;
  const stackPhaseRef = useRef(stackPhase);
  stackPhaseRef.current = stackPhase;
  const stackFrontsLenRef = useRef(stackFronts.length);
  stackFrontsLenRef.current = stackFronts.length;
  const stackBacksLenRef = useRef(stackBacks.length);
  stackBacksLenRef.current = stackBacks.length;
  const autoAddRef = useRef(autoAdd);
  autoAddRef.current = autoAdd;
  const scanSportRef = useRef(scanSport);
  scanSportRef.current = scanSport;

  const standModeRef = useRef(standMode);
  standModeRef.current = standMode;
  const toggleStandMode = (checked) => {
    setStandMode(checked);
    try { localStorage.setItem(STAND_MODE_KEY, checked ? '1' : '0'); } catch { /* ignore */ }
  };

  // Pause auto-capture while viewing the Pair Check screen
  captureBlockedRef.current = captureMode === 'stack' && stackPhase === 'pair';

  const beepCtx = () => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = beepCtxRef.current || (beepCtxRef.current = new AC());
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  };

  useEffect(() => {
    unmountedRef.current = false;
    const holder = beepCtxRef;
    return () => {
      unmountedRef.current = true;
      const ctx = holder.current;
      holder.current = null;
      if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
    };
  }, []);

  const signal = useCallback((type) => {
    setScanFlash(type);
    setTimeout(() => setScanFlash(null), type === 'capture' ? 350 : 900);
    if (type === 'capture' && navigator.vibrate) navigator.vibrate(25);
    try {
      const ctx = beepCtx();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === 'capture' ? 'square' : 'sine';
      osc.frequency.value = type === 'done' ? 880 : (type === 'error' ? 300 : 660);
      osc.connect(gain);
      gain.connect(ctx.destination);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.start();
      osc.stop(ctx.currentTime + 0.09);
    } catch {
      // Ignore audio errors when blocked by autoplay policy.
    }
  }, []);

  const {
    cameraActive, cameraErrorKey, isTorchOn, videoInputs, activeCameraId,
    zoomCaps, zoom, changeZoom, exposureCaps, exposure, changeExposure,
    videoRef, startCamera, stopCamera, switchCamera, toggleTorch, cameraLabel,
  } = useCameraStream({
    showToast,
    t,
    onBeforeOpen: () => { beepCtx(); },
  });

  const buildFramedCanvas = useCallback((video, guideEl, maxW = 0, target = null, square = false) => (
    frameCanvas(video, guideEl, { angle: guide.guideAngle, scale: guide.guideScale }, maxW, target, square)
  ), [guide.guideAngle, guide.guideScale]);

  const {
    detectQuadStore, autoStateStore, detectorDown, bestFrame,
    autoArmed, capturedQuad, lastRawQuad, lastSig, capturedSig, changedFrames,
    sawSlide, slideSettled, lastCaptureAt, autoScanRef, minFillRef, minSteadyRef, steadyDriftRef, refreshAutoState,
  } = useScanPipeline({
    cameraActive, autoScan: autoScan && !standMode, videoRef, buildFramedCanvas,
    handleCaptureRef, loadingRef, captureBlockedRef, resolvedDupIdRef, t,
  });
  autoScanRef.current = autoScan && !standMode;
  // Chrome/refractor sports cards (e.g. Topps Finest / Chrome) shimmer slightly
  // along metallic borders between frames, so relax corner drift (0.035 vs 0.012),
  // steady frame count (2 vs 4), and fill (0.28) — duplicate captures are still
  // blocked by the 1.8s cooldown + appearance signature guard below.
  minFillRef.current = 0.28;
  minSteadyRef.current = 2;
  steadyDriftRef.current = 0.035;

  const rearmFromPill = useStableCallback(() => {
    autoArmed.current = true;
    capturedQuad.current = null;
    refreshAutoState();
  });

  const enqueuePair = useCallback((frontImage, backImage = null, identifyImage = null) => {
    setQueue((prev) => [...prev, { id: uid(), frontImage, backImage, identifyImage }]);
  }, []);

  // Capture current card from camera:
  // - `cropped`: perspective-straightened card-only JPEG for saving as collection art
  // - `framed`: FULL oriented camera frame (like a normal phone photo) for CardSight AI
  const captureCurrentCard = useCallback((manual = false) => {
    const v = videoRef.current;
    const guideEl = document.querySelector('.scan-card-guide');
    if (!v?.videoWidth || !guideEl) return;

    const now = Date.now();
    // Guard against auto-capture firing repeatedly on a stationary card in a
    // stand (e.g. glossy chrome shimmer or a single dropped corner frame).
    if (!manual) {
      if (now - lastAutoCaptureAtRef.current < 1800) {
        autoArmed.current = false;
        return;
      }
      if (lastCapturedSigRef.current && lastSig.current
        && signatureDistance(lastCapturedSigRef.current, lastSig.current) < 0.11) {
        autoArmed.current = false;
        capturedSig.current = lastCapturedSigRef.current;
        refreshAutoState();
        return;
      }
    }

    const fullCanvas = buildFramedCanvas(v, guideEl, 0);
    if (!fullCanvas) return;

    const wholeFrameCanvas = buildFullVideoCanvas(v, 1400);
    const framed = (wholeFrameCanvas || fullCanvas).toDataURL('image/jpeg', 0.9);
    // Perspective-warp the detected 4 corners to a straight, card-only rectangle
    // ONLY when not in Stand Mode and the detected quad actually covers the card
    // (fill >= 0.30). Borderless geometric chrome cards (like 2018 Finest) can
    // produce small interior triangles — fall back to the full guide frame instead.
    const quad = standModeRef.current ? null : lastRawQuad.current;
    const quadFill = bestFrame.current?.fill ?? 0;
    const useQuad = quad && quadFill >= 0.30;
    const cropped = (useQuad && localDewarpCard(fullCanvas, quad, dewarpCanvasRef))
      || fullCanvas.toDataURL('image/jpeg', 0.9);

    // Disarm auto-capture until card slides out or flips
    autoArmed.current = false;
    lastCaptureAt.current = now;
    lastAutoCaptureAtRef.current = now;
    lastCapturedSigRef.current = lastSig.current;
    capturedQuad.current = quad ? quad.map(p => ({ ...p })) : null;
    capturedSig.current = lastSig.current;
    changedFrames.current = 0;
    sawSlide.current = false;
    slideSettled.current = 0;
    refreshAutoState();

    signal('capture');

    if (captureModeRef.current === 'single') {
      if (!pendingFrontRef.current) {
        setPendingFront({ cropped, framed });
      } else {
        const front = pendingFrontRef.current;
        setPendingFront(null);
        enqueuePair(front.cropped, cropped, front.framed);
        signal('done');
      }
      return;
    }

    // Stack mode
    if (stackPhaseRef.current === 'fronts') {
      setStackFronts((prev) => [...prev, { id: uid(), image: cropped, framed }]);
    } else if (stackPhaseRef.current === 'backs') {
      setStackBacks((prev) => {
        const next = [...prev, { id: uid(), image: cropped }];
        if (next.length >= stackFrontsLenRef.current && stackFrontsLenRef.current > 0) {
          setStackPhase('pair');
          signal('done');
        }
        return next;
      });
    }
  }, [
    videoRef, buildFramedCanvas, lastRawQuad, bestFrame, autoArmed, lastCaptureAt,
    capturedQuad, capturedSig, lastSig, changedFrames, sawSlide, slideSettled,
    refreshAutoState, signal, enqueuePair,
  ]);

  handleCaptureRef.current = () => captureCurrentCard(false);

  // Stand Mode auto-capture loop: bypasses the corner detector completely (ideal
  // for fixed scanning boxes and borderless/chrome cards like Topps Finest where
  // geometric patterns confuse corner detection). Triggers when the frame settles
  // on a new card/side whose appearance differs from the last captured frame.
  useEffect(() => {
    if (!cameraActive || !standMode || !autoScan) {
      setStandPill(null);
      return undefined;
    }
    const W = 120;
    const H = 168;
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = W;
    probeCanvas.height = H;
    const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });

    let prevSig = null;
    let baselineSig = null;
    let steadyCount = 0;
    let armed = false;

    const timer = setInterval(() => {
      if (captureBlockedRef.current) {
        setStandPill({ label: t('sports.standPaused'), color: '#fbbf24' });
        return;
      }
      const v = videoRef.current;
      const guideEl = document.querySelector('.scan-card-guide');
      if (!v?.videoWidth || v.readyState < 2 || !guideEl) return;

      const framed = buildFramedCanvas(v, guideEl, W);
      if (!framed) return;
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(framed, 0, 0, W, H);
      const { data } = ctx.getImageData(0, 0, W, H);
      const sig = quadSignature(data, W, H, STAND_FULL_QUAD);

      if (!sig) {
        // Empty / flat mat — re-arm for the next card.
        prevSig = null;
        steadyCount = 0;
        armed = true;
        setStandPill({ label: t('sports.standWaiting'), color: 'rgba(255,255,255,0.65)' });
        return;
      }

      const frameDiff = prevSig ? signatureDistance(prevSig, sig) : 1;
      prevSig = sig;

      if (frameDiff < 0.08) {
        steadyCount += 1;
      } else {
        steadyCount = 0;
        setStandPill({ label: t('sports.standSettling'), color: '#fbbf24' });
        return;
      }

      // First settled frame after activating Stand Mode is the empty scanning
      // box baseline — remember it instead of photographing the empty box.
      if (!baselineSig) {
        if (steadyCount >= 2) {
          baselineSig = sig;
          armed = true;
          steadyCount = 0;
        }
        setStandPill({ label: t('sports.standWaiting'), color: 'rgba(255,255,255,0.65)' });
        return;
      }

      // Empty box returned (card removed) — re-arm and wait for a card, never
      // photograph the empty box itself.
      if (signatureDistance(baselineSig, sig) < 0.10) {
        armed = true;
        steadyCount = 0;
        lastCapturedSigRef.current = null;
        setStandPill({ label: t('sports.standWaiting'), color: 'rgba(255,255,255,0.65)' });
        return;
      }

      const lastCap = lastCapturedSigRef.current;
      const distFromLast = lastCap ? signatureDistance(lastCap, sig) : 1;

      if (!armed) {
        if (distFromLast >= 0.14) {
          armed = true;
        } else {
          setStandPill({ label: t('sports.standNextCard'), color: '#fbbf24' });
          return;
        }
      }

      if (armed && steadyCount >= 2 && distFromLast >= 0.14) {
        const now = Date.now();
        if (now - lastAutoCaptureAtRef.current >= 1600) {
          lastSig.current = sig;
          armed = false;
          steadyCount = 0;
          setStandPill({ label: t('sports.standCaptured'), color: 'var(--type-grass)' });
          handleCaptureRef.current?.();
        }
      } else if (armed) {
        setStandPill({ label: t('sports.standReady'), color: 'var(--type-grass)' });
      }
    }, 250);

    return () => clearInterval(timer);
  }, [cameraActive, standMode, autoScan, videoRef, buildFramedCanvas, lastSig, t]);

  // Background sequential Gemini worker with automatic 429 retry/backoff.
  // Uses processingRef + unmountedRef so appending new items to `queue` never
  // cancels an in-flight Gemini request.
  useEffect(() => {
    if (processingRef.current || queue.length === 0) return;
    const item = queue[0];
    processingRef.current = true;

    (async () => {
      try {
        let data = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const resp = await sendJson('/api/sports/identify', 'POST', {
              frontImage: item.frontImage,
              identifyImage: item.identifyImage || undefined,
              backImage: item.backImage || undefined,
              sport: scanSportRef.current,
            });
            data = resp.data;
            if (data?.cardsight_usage) setCardsightUsage(data.cardsight_usage);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (err.status === 429 && attempt < 2) {
              await sleep(4000 * (attempt + 1));
              if (unmountedRef.current) return;
              continue;
            }
            break;
          }
        }
        if (unmountedRef.current) return;

        if (lastErr || !data?.card) {
          setReviewItems((prev) => [...prev, {
            id: item.id,
            frontImage: item.frontImage,
            backImage: item.backImage,
            card: { sport: 'Baseball', player: '', parallel: 'Base', confidence: 'low', front_back_match: true },
            error: lastErr?.message || t('sports.errIdentify'),
          }]);
          return;
        }

        const c = data.card;
        const scanLogId = data.scanLogId || null;
        const provider = data.provider || 'gemini';
        const fallbackUsed = !!data.fallback_used;
        const fallbackReason = data.fallback_reason || '';
        const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
        const providerLabel = provider === 'cardsight'
          ? 'CardSight'
          : (fallbackUsed ? 'Gemini (fallback)' : 'Gemini');
        const logSportsEvent = (event, extra = {}) => {
          if (!scanLogId) return;
          fetch('/api/scan-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scanLogId,
              event,
              game: 'sports',
              profile: providerLabel,
              autoAdd: autoAddRef.current,
              ...extra,
            }),
          }).catch(() => {});
        };
        // Never auto-add when we fell back from CardSight to Gemini — route to
        // Needs Review so the user verifies and can tap any CardSight suggestion.
        const canAutoAdd = autoAddRef.current
          && !fallbackUsed
          && c.confidence === 'high'
          && c.front_back_match !== false
          && !!c.player;

        if (canAutoAdd) {
          try {
            const { data: saved } = await sendJson('/api/sports/cards', 'POST', {
              ...c,
              quantity: 1,
              condition: 'Near Mint',
              printing: (c.parallel && c.parallel.toLowerCase() !== 'base' && c.parallel.toLowerCase() !== String(c.insert_name || '').toLowerCase())
                ? c.parallel
                : (c.is_insert || c.insert_name ? 'Insert' : 'Normal'),
              market_value: c.market_value ?? null,
              grader: c.grader || 'Raw',
              grade: c.grade ?? null,
              cert_number: c.cert_number || '',
              frontImage: item.frontImage,
              backImage: item.backImage || undefined,
            });
            if (unmountedRef.current) return;
            logSportsEvent('sports_auto_added', {
              outcome: 'auto',
              cardId: saved.card?.id || null,
              cardName: saved.card?.name || c.player || null,
            });
            setRecent((prev) => [{
              ...saved.card,
              entry_id: saved.id || null,
              member_ids: Array.isArray(saved.ids) ? saved.ids : (saved.id ? [saved.id] : []),
              preview: item.frontImage,
              provider,
              fallback_used: fallbackUsed,
              fallback_reason: fallbackReason,
              market_value: c.market_value ?? null,
              price_suspect: !!c.price_suspect,
              price_suspect_reason: c.price_suspect_reason || null,
            }, ...prev].slice(0, 12));
            showToast && showToast(t('sports.autoAddedToast', {
              name: `${saved.card?.name || c.player} (${providerLabel})`,
            }));
            onAddSuccess && onAddSuccess();
            return;
          } catch (saveErr) {
            if (unmountedRef.current) return;
            logSportsEvent('sports_review_queued', {
              outcome: 'review',
              reason: `save_error: ${saveErr.message || 'unknown'}`,
              cardName: c.player || null,
            });
            setReviewItems((prev) => [...prev, {
              id: item.id,
              scanLogId,
              frontImage: item.frontImage,
              backImage: item.backImage,
              card: c,
              suggestions,
              provider,
              fallback_used: fallbackUsed,
              fallback_reason: fallbackReason,
              error: saveErr.message || t('sports.errSave'),
            }]);
            return;
          }
        }

        const reviewReasons = [];
        if (!autoAddRef.current) reviewReasons.push('auto_add_off');
        if (fallbackUsed) reviewReasons.push('fallback_used');
        if (c.confidence !== 'high') reviewReasons.push(`confidence:${c.confidence || 'unknown'}`);
        if (c.front_back_match === false) reviewReasons.push('front_back_mismatch');
        if (!c.player) reviewReasons.push('no_player');
        logSportsEvent('sports_review_queued', {
          outcome: 'review',
          reason: reviewReasons.join(', ') || 'review',
          cardName: c.player || null,
        });

        // Needs validation (medium/low confidence, front/back mismatch, fallback, or auto-add off)
        setReviewItems((prev) => [...prev, {
          id: item.id,
          scanLogId,
          frontImage: item.frontImage,
          backImage: item.backImage,
          card: c,
          suggestions,
          provider,
          fallback_used: fallbackUsed,
          fallback_reason: fallbackReason,
          error: '',
        }]);
      } finally {
        processingRef.current = false;
        if (!unmountedRef.current) {
          setQueue((prev) => prev.filter((q) => q.id !== item.id));
        }
      }
    })();
  }, [queue, onAddSuccess, showToast, t]);

  // Open a review item into the editable form
  const openReview = (item) => {
    const c = item.card || {};
    const parallel = c.parallel || 'Base';
    const insertName = c.insert_name || '';
    const isInsert = Boolean(c.is_insert || insertName);
    const hasRealParallel = parallel.toLowerCase() !== 'base' && parallel.toLowerCase() !== insertName.toLowerCase();
    setActiveReviewId(item.id);
    setReviewForm({
      sport: SPORTS.includes(c.sport) ? c.sport : 'Baseball',
      player: c.player || '',
      year: c.year || '',
      brand: c.brand || '',
      set_name: c.set_name || '',
      number: c.number || '',
      team: c.team || '',
      parallel,
      insert_name: insertName,
      is_insert: isInsert,
      serial_number: c.serial_number || '',
      is_rookie: !!c.is_rookie,
      is_auto: !!c.is_auto,
      is_relic: !!c.is_relic,
      quantity: 1,
      condition: 'Near Mint',
      printing: hasRealParallel ? parallel : (isInsert ? 'Insert' : 'Normal'),
      purchase_price: '',
      market_value: c.market_value != null ? String(c.market_value) : '',
      grader: c.grader || 'Raw',
      grade: c.grade != null ? String(c.grade) : '',
      cert_number: c.cert_number || '',
      notes: c.notes || '',
      cardsight_id: c.cardsight_id || '',
      frontImage: item.frontImage,
      backImage: item.backImage || '',
    });
  };

  const dismissReview = (id, { saved = false } = {}) => {
    if (!saved) {
      const target = reviewItems.find((r) => r.id === id);
      if (target?.scanLogId) {
        fetch('/api/scan-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scanLogId: target.scanLogId,
            event: 'sports_review_dismissed',
            game: 'sports',
            profile: target.provider || null,
            cardName: target.card?.player || null,
          }),
        }).catch(() => {});
      }
    }
    setReviewItems((prev) => prev.filter((r) => r.id !== id));
    if (activeReviewId === id) {
      setActiveReviewId(null);
      setReviewForm(null);
    }
  };

  const confirmReview = async (e) => {
    e.preventDefault();
    if (!reviewForm || !reviewForm.player.trim()) return;
    setSavingReview(true);
    try {
      const origCard = activeReviewItem?.card || {};
      const origPrice = origCard.market_value != null ? String(origCard.market_value) : '';
      const priceUnchanged = String(reviewForm.market_value ?? '') === origPrice;
      const { data: saved } = await sendJson('/api/sports/cards', 'POST', {
        ...reviewForm,
        quantity: Number(reviewForm.quantity) || 1,
        purchase_price: reviewForm.purchase_price === '' ? 0 : Number(reviewForm.purchase_price),
        market_value: reviewForm.market_value === '' ? null : Number(reviewForm.market_value),
        price_suspect: priceUnchanged ? !!origCard.price_suspect : false,
        price_suspect_reason: priceUnchanged ? (origCard.price_suspect_reason || '') : '',
        grade: reviewForm.grader !== 'Raw' && reviewForm.grade !== '' ? Number(reviewForm.grade) : null,
        frontImage: reviewForm.frontImage || undefined,
        backImage: reviewForm.backImage || undefined,
      });
      if (activeReviewItem?.scanLogId) {
        const orig = activeReviewItem.card || {};
        const edited = ['player', 'year', 'brand', 'set_name', 'number', 'parallel']
          .filter((k) => String(orig[k] || '').trim() !== String(reviewForm[k] || '').trim());
        fetch('/api/scan-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scanLogId: activeReviewItem.scanLogId,
            event: 'sports_review_confirmed',
            game: 'sports',
            profile: activeReviewItem.provider || null,
            outcome: edited.length ? 'edited' : 'accepted',
            reason: edited.length ? `edited: ${edited.join(',')}` : 'unedited',
            cardId: saved.card?.id || null,
            cardName: saved.card?.name || reviewForm.player || null,
          }),
        }).catch(() => {});
      }
      setRecent((prev) => [{
        ...saved.card,
        entry_id: saved.id || null,
        member_ids: Array.isArray(saved.ids) ? saved.ids : (saved.id ? [saved.id] : []),
        preview: reviewForm.frontImage || saved.card?.image_url,
        provider: activeReviewItem?.provider || 'manual',
        fallback_used: !!activeReviewItem?.fallback_used,
        market_value: reviewForm.market_value !== '' ? Number(reviewForm.market_value) : null,
        price_suspect: !!saved.card?.price_suspect,
        price_suspect_reason: saved.card?.price_suspect_reason || null,
      }, ...prev].slice(0, 12));
      showToast && showToast(t('sports.addedToast', { name: saved.card?.name || reviewForm.player }));
      onAddSuccess && onAddSuccess();
      dismissReview(activeReviewId, { saved: true });
    } catch (err) {
      showToast && showToast(err.message || t('sports.errSave'));
    } finally {
      setSavingReview(false);
    }
  };

  // Compute paired rows for Stack Mode
  const orderedBacks = stackOrder === 'reverse' ? [...stackBacks].reverse() : stackBacks;
  const pairCount = Math.max(stackFronts.length, orderedBacks.length);
  const stackPairs = Array.from({ length: pairCount }, (_, idx) => ({
    index: idx,
    front: stackFronts[idx] || null,
    back: orderedBacks[idx] || null,
  }));
  const countsMatch = stackFronts.length > 0 && stackFronts.length === stackBacks.length;

  // Expected Front preview while scanning Backs in Stack Mode
  const expectedFrontIndex = stackOrder === 'reverse'
    ? stackFronts.length - 1 - stackBacks.length
    : stackBacks.length;
  const expectedFront = (captureMode === 'stack' && stackPhase === 'backs'
    && expectedFrontIndex >= 0 && expectedFrontIndex < stackFronts.length)
    ? stackFronts[expectedFrontIndex]
    : null;

  const submitStackPairs = (frontsOnly = false) => {
    if (frontsOnly) {
      stackFronts.forEach((f) => enqueuePair(f.image, null, f.framed || null));
    } else {
      stackPairs.forEach((p) => {
        if (p.front) enqueuePair(p.front.image, p.back?.image || null, p.front.framed || null);
      });
    }
    setStackFronts([]);
    setStackBacks([]);
    setStackPhase('fronts');
  };

  const activeReviewItem = reviewItems.find((r) => r.id === activeReviewId) || null;

  const startStackBacks = () => {
    // Pause auto-scan when switching to Backs so the camera doesn't snap hands
    // or the empty table while the user grabs and flips the stack.
    setAutoScan(false);
    lastCapturedSigRef.current = null;
    autoArmed.current = true;
    capturedQuad.current = null;
    setStackPhase('backs');
  };

  // Bluetooth/hardware keyboard shortcuts (same layout as CameraScanner):
  // Live camera: Space/Enter captures, P toggles Pause/Resume Auto, S toggles
  // Stand Mode, R re-arms, B switches Stack Mode to Backs (paused), V opens
  // first Needs Review item.
  // Open review form: Enter (or Ctrl/Cmd+Enter inside fields) confirms & adds,
  // 1-5 applies CardSight suggestions, F swaps front/back, D/Backspace discards,
  // Esc closes.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.repeat || e.altKey) return;
      if (openModals.length > 0) return;
      const el = typeof document !== 'undefined' ? document.activeElement : null;
      const inField = !!(el && typeof el.closest === 'function' && el.closest('input, select, textarea, [contenteditable="true"]'));

      if (activeReviewId && activeReviewItem && reviewForm) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setActiveReviewId(null);
          setReviewForm(null);
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          if (!savingReview) confirmReview({ preventDefault: () => {} });
          return;
        }
        if (e.ctrlKey || e.metaKey || inField) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!savingReview) confirmReview({ preventDefault: () => {} });
        } else if (e.key === 'd' || e.key === 'D' || e.key === 'Backspace') {
          e.preventDefault();
          dismissReview(activeReviewId);
        } else if ((e.key === 'f' || e.key === 'F') && reviewForm.backImage) {
          e.preventDefault();
          setReviewForm((f) => (f ? { ...f, frontImage: f.backImage, backImage: f.frontImage } : f));
        } else if (e.key >= '1' && e.key <= '5') {
          const s = (activeReviewItem.suggestions || [])[Number(e.key) - 1];
          if (s) {
            e.preventDefault();
            setReviewForm((f) => (f ? {
              ...f,
              sport: SPORTS.includes(s.sport) ? s.sport : f.sport,
              player: s.player || f.player,
              year: s.year || f.year,
              brand: s.brand || f.brand,
              set_name: s.set_name || f.set_name,
              number: s.number || f.number,
              team: s.team || f.team,
              parallel: s.parallel || 'Base',
              serial_number: s.serial_number || f.serial_number,
              is_rookie: !!s.is_rookie,
              is_auto: !!s.is_auto,
              is_relic: !!s.is_relic,
              cardsight_id: s.cardsight_id || '',
            } : f));
          }
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || inField) return;
      if ((e.key === 'v' || e.key === 'V') && reviewItems.length > 0) {
        e.preventDefault();
        openReview(reviewItems[0]);
        return;
      }
      if (!cameraActive) return;
      if (captureModeRef.current === 'stack' && stackPhaseRef.current === 'pair') return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (el && typeof el.blur === 'function') el.blur();
        captureCurrentCard(true);
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        setAutoScan((a) => !a);
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        toggleStandMode(!standModeRef.current);
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        lastCapturedSigRef.current = null;
        rearmFromPill();
      } else if ((e.key === 'b' || e.key === 'B') && captureModeRef.current === 'stack' && stackPhaseRef.current === 'fronts' && stackFrontsLenRef.current > 0) {
        e.preventDefault();
        startStackBacks();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraActive, activeReviewId, activeReviewItem, reviewForm, reviewItems, savingReview, captureCurrentCard, rearmFromPill]);

  const deleteSportsRecent = async (item) => {
    if (!item) return;
    const ids = Array.isArray(item.member_ids) && item.member_ids.length
      ? item.member_ids
      : (item.entry_id ? [item.entry_id] : []);
    if (!ids.length) return;
    try {
      const results = await Promise.all(
        ids.map((id) => fetch(`/api/collection/${id}?trash=0`, { method: 'DELETE' }))
      );
      if (results.some((r) => !r.ok)) {
        showToast && showToast('Failed to delete scan from collection');
        return;
      }
      setRecent((prev) => prev.filter((r) => r.entry_id !== item.entry_id));
      onAddSuccess && onAddSuccess();
      showToast && showToast(`Deleted ${item.name || 'card'} from collection`);
    } catch {
      showToast && showToast('Failed to delete scan from collection');
    }
  };

  const { remoteCount } = useScanRemoteHost({
    active: cameraActive && !remoteMode,
    videoRef,
    buildFramedCanvas,
    state: {
      mode: 'sports',
      scanSport,
      sports: SPORTS,
      cardsightUsage,
      autoAdd,
      isTorchOn,
      zoom,
      zoomCaps,
      exposure,
      exposureCaps,
      loading: queue.length > 0,
      autoScan,
      standMode,
      captureMode,
      stackPhase,
      stackFrontsCount: stackFronts.length,
      stackBacksCount: stackBacks.length,
      queueLength: queue.length,
      reviewCount: reviewItems.length,
      activeReview: activeReviewItem && reviewForm ? {
        player: reviewForm.player,
        year: reviewForm.year,
        brand: reviewForm.brand,
        set_name: reviewForm.set_name,
        number: reviewForm.number,
        parallel: reviewForm.parallel,
        hasBack: !!reviewForm.backImage,
        suggestions: (activeReviewItem.suggestions || []).slice(0, 5).map((s) => ({
          player: s.player, set_name: s.set_name, number: s.number,
        })),
      } : null,
      recentScans: recent.slice(0, 6).map((r) => ({
        id: r.entry_id || r.id,
        entry_id: r.entry_id || null,
        name: r.name,
        image_url: r.preview || r.image_url,
        price: r.market_value ?? r.price_trend ?? null,
        price_currency: 'USD',
        price_suspect: !!r.price_suspect,
        price_suspect_reason: r.price_suspect_reason || null,
      })),
    },
    onCommand: (cmd) => {
      switch (cmd.type) {
        case 'capture':
          captureCurrentCard(true);
          break;
        case 'pause':
          setAutoScan((a) => !a);
          break;
        case 'stand':
          toggleStandMode(!standModeRef.current);
          break;
        case 'rearm':
          lastCapturedSigRef.current = null;
          rearmFromPill();
          break;
        case 'stack_backs':
          if (captureModeRef.current === 'stack' && stackPhaseRef.current === 'fronts' && stackFrontsLenRef.current > 0) {
            startStackBacks();
          }
          break;
        case 'review_open':
          if (reviewItems.length > 0) openReview(reviewItems[0]);
          break;
        case 'review_confirm':
          if (activeReviewId && reviewForm && !savingReview) confirmReview({ preventDefault: () => {} });
          break;
        case 'review_discard':
          if (activeReviewId) dismissReview(activeReviewId);
          break;
        case 'review_close':
          setActiveReviewId(null);
          setReviewForm(null);
          break;
        case 'delete_recent': {
          const targetId = cmd.payload?.entry_id;
          const target = cmd.payload?.latest
            ? recent[0]
            : recent.find((r) => Number(r.entry_id) === Number(targetId) || String(r.entry_id || r.id) === String(targetId));
          if (target) deleteSportsRecent(target);
          break;
        }
        case 'review_swap':
          if (reviewForm?.backImage) {
            setReviewForm((f) => (f ? { ...f, frontImage: f.backImage, backImage: f.frontImage } : f));
          }
          break;
        case 'review_suggestion': {
          const s = (activeReviewItem?.suggestions || [])[cmd.payload?.index];
          if (s && reviewForm) {
            setReviewForm((f) => (f ? {
              ...f,
              sport: SPORTS.includes(s.sport) ? s.sport : f.sport,
              player: s.player || f.player,
              year: s.year || f.year,
              brand: s.brand || f.brand,
              set_name: s.set_name || f.set_name,
              number: s.number || f.number,
              team: s.team || f.team,
              parallel: s.parallel || 'Base',
              serial_number: s.serial_number || f.serial_number,
              is_rookie: !!s.is_rookie,
              is_auto: !!s.is_auto,
              is_relic: !!s.is_relic,
              cardsight_id: s.cardsight_id || '',
            } : f));
          }
          break;
        }
        case 'set_setting': {
          const { key, value } = cmd.payload || {};
          if (key === 'sport' && SPORTS.includes(value)) setScanSport(value);
          else if (key === 'autoAdd') setAutoAdd(!!value);
          else if (key === 'captureMode' && (value === 'single' || value === 'stack')) {
            setCaptureMode(value);
            setStackPhase('fronts');
          } else if (key === 'torch') toggleTorch();
          else if (key === 'zoom' && Number.isFinite(Number(value))) changeZoom(Number(value));
          else if (key === 'exposure' && Number.isFinite(Number(value))) changeExposure(Number(value));
          break;
        }
        default:
          break;
      }
    },
  });

  const fieldLabelStyle = { display: 'block', fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.2rem' };

  if (remoteMode) {
    return <RemoteScannerPanel onClose={() => setRemoteMode(false)} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
      {/* Top control bar: Mode + Auto-add + Queue status */}
      <div className="glass-panel" style={{ padding: '0.85rem 1rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn ${captureMode === 'single' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.82rem', padding: '0.4rem 0.75rem' }}
            onClick={() => { setCaptureMode('single'); setStackPhase('fronts'); }}
          >
            <FlipHorizontal size={15} />
            <span>{t('sports.liveSingleMode')}</span>
          </button>
          <button
            type="button"
            className={`btn ${captureMode === 'stack' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.82rem', padding: '0.4rem 0.75rem' }}
            onClick={() => { setCaptureMode('stack'); setPendingFront(null); }}
          >
            <Layers size={15} />
            <span>{t('sports.liveStackMode')}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', fontSize: '0.82rem' }}>
          <select
            className="select-control"
            style={{ width: 'auto', fontSize: '0.8rem', padding: '0.32rem 0.6rem' }}
            value={scanSport}
            onChange={(e) => setScanSport(e.target.value)}
            aria-label={t('sports.sport')}
          >
            {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', color: 'var(--text-strong)' }}>
            <input type="checkbox" checked={autoAdd} onChange={(e) => setAutoAdd(e.target.checked)} />
            <span>{t('sports.autoAddHigh')}</span>
          </label>
          <label
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', color: 'var(--text-strong)' }}
            title={t('sports.standModeHint')}
          >
            <input type="checkbox" checked={standMode} onChange={(e) => toggleStandMode(e.target.checked)} />
            <span>{t('sports.standMode')}</span>
          </label>
          <button
            type="button"
            className={`btn ${screenFlipped ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => toggleScreenFlip()}
            title="Flip app & camera 180° (for upside-down phone stands)"
            style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem', minHeight: 'unset', fontWeight: 700 }}
          >
            180°
          </button>
          {cardsightUsage && (
            <span
              title={`CardSight API calls this month (${cardsightUsage.month})`}
              style={{
                display: 'inline-flex', alignItems: 'center',
                padding: '0.18rem 0.55rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 600,
                background: cardsightUsage.quotaExhausted || cardsightUsage.count >= cardsightUsage.limit
                  ? 'rgba(239,68,68,0.18)'
                  : cardsightUsage.count >= cardsightUsage.limit * 0.8
                    ? 'rgba(251,191,36,0.18)'
                    : 'var(--bg-secondary)',
                color: cardsightUsage.quotaExhausted || cardsightUsage.count >= cardsightUsage.limit
                  ? '#f87171'
                  : cardsightUsage.count >= cardsightUsage.limit * 0.8
                    ? '#fbbf24'
                    : 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              CardSight: {cardsightUsage.count}/{cardsightUsage.limit}
            </span>
          )}
          {queue.length > 0 && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
              padding: '0.2rem 0.55rem', borderRadius: '999px',
              background: 'var(--bg-secondary)', border: '1px solid var(--border-subtle)',
              color: 'var(--accent-yellow)', fontSize: '0.78rem',
            }}>
              <Sparkles size={13} />
              <span>{t('sports.queueProcessing', { count: queue.length })}</span>
            </span>
          )}
        </div>
      </div>

      {/* Prompt banner for current step */}
      <div className="glass-panel" style={{ padding: '0.75rem 1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}>
        {captureMode === 'single' ? (
          pendingFront ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <img src={pendingFront.cropped} alt="Front" style={{ width: '34px', height: '48px', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--border-subtle)' }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--accent-yellow)' }}>{t('sports.flipForBackTitle')}</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{t('sports.flipForBackHint')}</div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
                  disabled={!status?.configured}
                  onClick={() => {
                    const f = pendingFront;
                    setPendingFront(null);
                    enqueuePair(f.cropped, null, f.framed);
                  }}
                >
                  <Sparkles size={13} />
                  <span>{t('sports.skipBackBtn')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ fontSize: '0.78rem', padding: '0.35rem 0.55rem' }}
                  onClick={() => setPendingFront(null)}
                >
                  <X size={13} />
                </button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: '0.85rem', color: 'var(--text-strong)' }}>
              {t('sports.slideFrontPrompt')}
            </div>
          )
        ) : (
          /* Stack Mode step banner */
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              {expectedFront && (
                <img
                  src={expectedFront.image}
                  alt="Expected front"
                  style={{ width: '40px', height: '56px', objectFit: 'cover', borderRadius: '5px', border: '2px solid var(--accent-yellow)' }}
                />
              )}
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-strong)' }}>
                  {stackPhase === 'fronts' && t('sports.stackFrontsTitle', { count: stackFronts.length })}
                  {stackPhase === 'backs' && t('sports.stackBacksTitle', { current: Math.min(stackBacks.length + 1, stackFronts.length), total: stackFronts.length })}
                  {stackPhase === 'pair' && t('sports.stackPairTitle', { fronts: stackFronts.length, backs: stackBacks.length })}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  {stackPhase === 'fronts' && t('sports.stackFrontsHint')}
                  {stackPhase === 'backs' && t('sports.stackBacksHint', { index: expectedFrontIndex + 1 })}
                  {stackPhase === 'pair' && (countsMatch ? t('sports.stackPairReady') : t('sports.stackPairMismatch'))}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
              {stackPhase === 'fronts' && stackFronts.length > 0 && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.8rem', padding: '0.4rem 0.7rem' }}
                    onClick={startStackBacks}
                  >
                    <span>{t('sports.nowScanBacks', { count: stackFronts.length })}</span>
                    <ArrowRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: '0.8rem', padding: '0.4rem 0.7rem' }}
                    disabled={!status?.configured}
                    onClick={() => submitStackPairs(true)}
                  >
                    <Sparkles size={14} />
                    <span>{t('sports.identifyFrontsOnly')}</span>
                  </button>
                </>
              )}
              {stackPhase === 'backs' && (
                <>
                  <select
                    className="select-control"
                    style={{ width: 'auto', fontSize: '0.78rem', padding: '0.32rem 0.55rem' }}
                    value={stackOrder}
                    onChange={(e) => setStackOrder(e.target.value)}
                    aria-label={t('sports.stackOrderLabel')}
                  >
                    <option value="reverse">{t('sports.orderReverse')}</option>
                    <option value="same">{t('sports.orderSame')}</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.8rem', padding: '0.4rem 0.7rem' }}
                    onClick={() => setStackPhase('pair')}
                  >
                    <span>{t('sports.reviewPairsBtn')}</span>
                  </button>
                </>
              )}
              {stackPhase === 'pair' && (
                <>
                  <select
                    className="select-control"
                    style={{ width: 'auto', fontSize: '0.78rem', padding: '0.32rem 0.55rem' }}
                    value={stackOrder}
                    onChange={(e) => setStackOrder(e.target.value)}
                    aria-label={t('sports.stackOrderLabel')}
                  >
                    <option value="reverse">{t('sports.orderReverse')}</option>
                    <option value="same">{t('sports.orderSame')}</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: '0.8rem', padding: '0.4rem 0.65rem' }}
                    onClick={startStackBacks}
                  >
                    <span>{t('sports.backToScanBacks')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
                    disabled={!status?.configured || stackFronts.length === 0}
                    onClick={() => submitStackPairs(false)}
                  >
                    <Sparkles size={14} />
                    <span>{t('sports.identifyStackBtn', { count: stackFronts.length })}</span>
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Camera Window (hidden on Stack Pair Check screen) */}
      {!(captureMode === 'stack' && stackPhase === 'pair') && (
        <div className="scanner-container" style={{ maxWidth: '520px', margin: '0 auto', width: '100%' }}>
          {!cameraActive ? (
            <div
              className="camera-preview-wrapper"
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
              role="button"
              tabIndex={0}
              onClick={startCamera}
              onKeyDown={onActivateKey(startCamera)}
            >
              {cameraErrorKey ? (
                <div style={{ textAlign: 'center', padding: '2rem' }}>
                  <AlertTriangle size={44} style={{ color: 'var(--accent-yellow)', marginBottom: '0.8rem' }} />
                  <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
                    {t(cameraErrorKey, { origin: window.location.origin, port: window.location.port || '80' })}
                  </p>
                  <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-primary" onClick={startCamera}>
                      <RefreshCw size={14} /> {t('scan.activateCamera')}
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={(e) => { e.stopPropagation(); setRemoteMode(true); }}>
                      <Wifi size={14} /> Remote Control
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: '2rem' }}>
                  <Camera size={44} style={{ color: 'var(--accent-red)', marginBottom: '0.8rem', opacity: 0.85 }} />
                  <p style={{ fontSize: '0.95rem', color: 'var(--text-primary)', marginBottom: '0.4rem' }}>{t('sports.liveReadyTitle')}</p>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1.2rem' }}>{t('sports.liveReadyHint')}</p>
                  <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-primary">{t('scan.activateCamera')}</button>
                    <button type="button" className="btn btn-secondary" onClick={(e) => { e.stopPropagation(); setRemoteMode(true); }}>
                      <Wifi size={14} /> Remote Control
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div className="camera-preview-wrapper camera-active">
                <video ref={videoRef} autoPlay playsInline muted className="camera-video" />

                <button
                  type="button"
                  className={`btn ${isTorchOn ? 'btn-primary' : 'btn-secondary'}`}
                  style={{
                    position: 'absolute', top: '1rem', right: '1rem', zIndex: 20,
                    borderRadius: '50%', padding: '0.6rem', display: 'flex',
                    alignItems: 'center', justifyContent: 'center', boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                  }}
                  onClick={(e) => { e.stopPropagation(); toggleTorch(); }}
                  aria-label="Torch"
                >
                  {isTorchOn ? <Zap size={18} /> : <ZapOff size={18} />}
                </button>

                {videoInputs.length >= 2 && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    title={t('scan.switchCamera')}
                    aria-label={t('scan.switchCamera')}
                    style={{
                      position: 'absolute', top: 'calc(1rem + 46px)', right: '1rem', zIndex: 20,
                      borderRadius: '50%', padding: '0.6rem', display: 'flex',
                      alignItems: 'center', justifyContent: 'center', boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      const id = nextCamera(videoInputs, activeCameraId);
                      const i = videoInputs.findIndex(d => d.deviceId === id);
                      if (id) { switchCamera(id); showToast && showToast(cameraLabel(videoInputs[i], i)); }
                    }}
                  >
                    <SwitchCamera size={18} />
                  </button>
                )}

                {autoScan && !standMode && <AutoStatePill store={autoStateStore} onRearm={rearmFromPill} />}
                {autoScan && standMode && standPill && (
                  <button
                    type="button"
                    onClick={() => { lastCapturedSigRef.current = null; }}
                    title={t('sports.standModeHint')}
                    style={{
                      position: 'absolute', top: '0.75rem', left: '0.75rem', zIndex: 12,
                      display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                      padding: '0.28rem 0.65rem', borderRadius: '999px',
                      background: 'rgba(15, 23, 42, 0.82)', border: '1px solid rgba(255,255,255,0.14)',
                      color: '#fff', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: standPill.color }} />
                    <span>{standPill.label}</span>
                  </button>
                )}
                {remoteCount > 0 && (
                  <div style={{
                    position: 'absolute', bottom: '0.75rem', left: '0.75rem', zIndex: 12,
                    display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                    padding: '0.22rem 0.55rem', borderRadius: '999px',
                    background: 'rgba(15, 23, 42, 0.82)', border: '1px solid rgba(34,197,94,0.45)',
                    color: 'var(--type-grass)', fontSize: '0.7rem', fontWeight: 700,
                  }}>
                    <Wifi size={12} /> Remote linked
                  </div>
                )}
                {scanFlash === 'capture' && <div className="scan-flash" />}

                <div className="camera-overlay">
                  <div
                    className="scan-card-guide"
                    onPointerDown={guide.onGuidePointerDown}
                    onPointerMove={guide.onGuidePointerMove}
                    onPointerUp={guide.onGuidePointerUp}
                    onPointerCancel={guide.onGuidePointerUp}
                    style={{
                      pointerEvents: 'auto',
                      cursor: 'move',
                      touchAction: 'none',
                      transform: `translate(${guide.guideOffset.x}px, ${guide.guideOffset.y}px) rotate(${guide.guideAngle}deg) scale(${guide.guideScale})`,
                    }}
                  >
                    {!standMode && <DetectOutline store={detectQuadStore} />}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ fontSize: '0.82rem' }}
                  onClick={() => captureCurrentCard(true)}
                >
                  <Camera size={15} />
                  <span>{t('sports.captureNow')}</span>
                </button>
                {!detectorDown && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: '0.82rem' }}
                    onClick={() => setAutoScan((a) => !a)}
                  >
                    {autoScan ? <Pause size={15} /> : <Play size={15} />}
                    <span>{autoScan ? t('sports.pauseAuto') : t('sports.resumeAuto')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ fontSize: '0.82rem' }}
                  onClick={stopCamera}
                >
                  <X size={15} />
                  <span>{t('sports.stopCamera')}</span>
                </button>
              </div>

              {(zoomCaps || exposureCaps) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', justifyContent: 'center', fontSize: '0.76rem', color: 'var(--text-secondary)', padding: '0.25rem 0.5rem' }}>
                  {zoomCaps && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <span>{t('scan.zoom')} {Number(zoom).toFixed(1)}×</span>
                      <input
                        type="range"
                        min={zoomCaps.min}
                        max={zoomCaps.max}
                        step={zoomCaps.step || 0.1}
                        value={zoom}
                        onChange={(e) => changeZoom(parseFloat(e.target.value))}
                        style={{ width: '110px' }}
                      />
                    </label>
                  )}
                  {exposureCaps && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <span>{t('scan.exposure')} {Number(exposure).toFixed(1)}</span>
                      <input
                        type="range"
                        min={exposureCaps.min}
                        max={exposureCaps.max}
                        step={exposureCaps.step || 0.1}
                        value={exposure}
                        onChange={(e) => changeExposure(parseFloat(e.target.value))}
                        style={{ width: '110px' }}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Stack Mode Filmstrip while capturing fronts or backs */}
      {captureMode === 'stack' && stackPhase !== 'pair' && (
        (stackPhase === 'fronts' ? stackFronts : stackBacks).length > 0 && (
          <div className="glass-panel" style={{ padding: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              <span>
                {stackPhase === 'fronts'
                  ? t('sports.capturedFronts', { count: stackFronts.length })
                  : t('sports.capturedBacks', { count: stackBacks.length, total: stackFronts.length })}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                onClick={() => (stackPhase === 'fronts' ? setStackFronts([]) : setStackBacks([]))}
              >
                <Trash2 size={12} />
                <span>{t('sports.clearList')}</span>
              </button>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', overflowX: 'auto', paddingBottom: '0.25rem' }}>
              {(stackPhase === 'fronts' ? stackFronts : stackBacks).map((item, idx) => (
                <div key={item.id} style={{ position: 'relative', flexShrink: 0, textAlign: 'center' }}>
                  <img
                    src={item.image}
                    alt={`#${idx + 1}`}
                    style={{ width: '64px', height: '90px', objectFit: 'cover', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}
                  />
                  <button
                    type="button"
                    aria-label={t('sports.clearPhoto')}
                    onClick={() => {
                      if (stackPhase === 'fronts') setStackFronts((prev) => prev.filter((x) => x.id !== item.id));
                      else setStackBacks((prev) => prev.filter((x) => x.id !== item.id));
                    }}
                    style={{
                      position: 'absolute', top: '-5px', right: '-5px',
                      width: '20px', height: '20px', borderRadius: '50%',
                      border: 'none', background: 'rgba(239,68,68,0.9)', color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                    }}
                  >
                    <X size={11} />
                  </button>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>#{idx + 1}</div>
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {/* Stack Mode Pair Check Screen */}
      {captureMode === 'stack' && stackPhase === 'pair' && (
        <div className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {!countsMatch && (
            <div style={{
              padding: '0.65rem 0.85rem', borderRadius: '8px',
              background: 'rgba(251, 191, 36, 0.14)', border: '1px solid rgba(251, 191, 36, 0.4)',
              color: 'var(--text-strong)', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '0.5rem',
            }}>
              <AlertTriangle size={16} style={{ color: 'var(--accent-yellow)', flexShrink: 0 }} />
              <span>{t('sports.countMismatchWarning', { fronts: stackFronts.length, backs: stackBacks.length })}</span>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: '0.65rem' }}>
            {stackPairs.map((pair) => (
              <div key={pair.index} style={{
                padding: '0.55rem', borderRadius: '8px', background: 'var(--bg-secondary)',
                border: `1px solid ${pair.front && pair.back ? 'var(--border-subtle)' : 'rgba(251, 191, 36, 0.6)'}`,
                display: 'flex', flexDirection: 'column', gap: '0.4rem',
              }}>
                <div style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>#{pair.index + 1}</div>
                <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'center' }}>
                  {pair.front ? (
                    <div style={{ position: 'relative' }}>
                      <img src={pair.front.image} alt="Front" style={{ width: '72px', height: '100px', objectFit: 'cover', borderRadius: '5px' }} />
                      <button
                        type="button"
                        aria-label={t('sports.clearPhoto')}
                        onClick={() => setStackFronts((prev) => prev.filter((x) => x.id !== pair.front.id))}
                        style={{
                          position: 'absolute', top: '-4px', right: '-4px', width: '18px', height: '18px',
                          borderRadius: '50%', border: 'none', background: 'rgba(239,68,68,0.9)', color: '#fff',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                        }}
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ) : (
                    <div style={{ width: '72px', height: '100px', borderRadius: '5px', border: '1px dashed var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                      {t('sports.missingSide')}
                    </div>
                  )}
                  {pair.back ? (
                    <div style={{ position: 'relative' }}>
                      <img src={pair.back.image} alt="Back" style={{ width: '72px', height: '100px', objectFit: 'cover', borderRadius: '5px' }} />
                      <button
                        type="button"
                        aria-label={t('sports.clearPhoto')}
                        onClick={() => setStackBacks((prev) => prev.filter((x) => x.id !== pair.back.id))}
                        style={{
                          position: 'absolute', top: '-4px', right: '-4px', width: '18px', height: '18px',
                          borderRadius: '50%', border: 'none', background: 'rgba(239,68,68,0.9)', color: '#fff',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                        }}
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ) : (
                    <div style={{ width: '72px', height: '100px', borderRadius: '5px', border: '1px dashed var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                      {t('sports.missingSide')}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Needs Review Queue */}
      {reviewItems.length > 0 && (
        <div className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem', border: '1px solid rgba(251, 191, 36, 0.45)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600, fontSize: '0.92rem', color: 'var(--accent-yellow)' }}>
              <AlertTriangle size={16} />
              <span>{t('sports.needsReviewTitle', { count: reviewItems.length })}</span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {reviewItems.map((item) => {
              const isMismatch = item.card?.front_back_match === false;
              const isOpen = activeReviewId === item.id;
              return (
                <div key={item.id} style={{ padding: '0.65rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: `1px solid ${isMismatch ? 'rgba(239,68,68,0.55)' : 'var(--border-subtle)'}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <img src={item.frontImage} alt="Front" style={{ width: '36px', height: '50px', objectFit: 'cover', borderRadius: '4px' }} />
                      {item.backImage && (
                        <img src={item.backImage} alt="Back" style={{ width: '36px', height: '50px', objectFit: 'cover', borderRadius: '4px' }} />
                      )}
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.86rem', color: 'var(--text-strong)', display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <span>
                            {item.card?.player || t('sports.unknownPlayer')}
                            {item.card?.set_name ? ` — ${item.card.set_name}` : ''}
                            {item.card?.number ? ` #${item.card.number}` : ''}
                          </span>
                          {item.provider && (
                            <span style={{
                              fontSize: '0.68rem', padding: '0.1rem 0.4rem', borderRadius: '999px',
                              background: item.provider === 'cardsight' ? 'rgba(34,197,94,0.16)' : 'rgba(251,191,36,0.16)',
                              color: item.provider === 'cardsight' ? '#4ade80' : '#fbbf24',
                              border: `1px solid ${item.provider === 'cardsight' ? 'rgba(34,197,94,0.4)' : 'rgba(251,191,36,0.4)'}`,
                            }}>
                              {item.provider === 'cardsight' ? 'CardSight' : (item.fallback_used ? 'Gemini (fallback)' : 'Gemini')}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: isMismatch || item.error ? '#f87171' : 'var(--text-secondary)' }}>
                          {isMismatch
                            ? (item.card.mismatch_reason || t('sports.mismatchWarning'))
                            : (item.error || `${t('sports.confidence', { level: item.card?.confidence || 'low' })}${item.fallback_reason ? ` · ${item.fallback_reason}` : ''}`)}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ fontSize: '0.78rem', padding: '0.32rem 0.65rem' }}
                        onClick={() => (isOpen ? (setActiveReviewId(null), setReviewForm(null)) : openReview(item))}
                      >
                        <span>{isOpen ? t('sports.closeReview') : t('sports.reviewBtn')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.78rem', padding: '0.32rem 0.5rem' }}
                        onClick={() => dismissReview(item.id)}
                        aria-label={t('sports.discardBtn')}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>

                  {isOpen && activeReviewItem && reviewForm && (
                    <form onSubmit={confirmReview} style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <img src={reviewForm.frontImage} alt="Front" style={{ maxHeight: '140px', borderRadius: '6px', border: '1px solid var(--border-subtle)' }} />
                        {reviewForm.backImage && (
                          <>
                            <img src={reviewForm.backImage} alt="Back" style={{ maxHeight: '140px', borderRadius: '6px', border: '1px solid var(--border-subtle)' }} />
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ fontSize: '0.76rem', padding: '0.35rem 0.6rem' }}
                              onClick={() => setReviewForm((f) => ({ ...f, frontImage: f.backImage, backImage: f.frontImage }))}
                            >
                              <ArrowLeftRight size={13} />
                              <span>{t('sports.swapFrontBack')}</span>
                            </button>
                          </>
                        )}
                      </div>

                      {Array.isArray(activeReviewItem.suggestions) && activeReviewItem.suggestions.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                            {t('sports.cardsightSuggestions')}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                            {activeReviewItem.suggestions.map((s, sIdx) => (
                              <button
                                key={`${s.cardsight_id || s.player}-${sIdx}`}
                                type="button"
                                className="btn btn-secondary"
                                style={{ fontSize: '0.75rem', padding: '0.3rem 0.55rem', textAlign: 'left' }}
                                onClick={() => setReviewForm((f) => ({
                                  ...f,
                                  sport: SPORTS.includes(s.sport) ? s.sport : f.sport,
                                  player: s.player || f.player,
                                  year: s.year || f.year,
                                  brand: s.brand || f.brand,
                                  set_name: s.set_name || f.set_name,
                                  number: s.number || f.number,
                                  team: s.team || f.team,
                                  parallel: s.parallel || 'Base',
                                  serial_number: s.serial_number || f.serial_number,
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

                      <div className="sports-form-grid">
                        <div className="sports-form-wide">
                          <label style={fieldLabelStyle}>{t('sports.player')}</label>
                          <input className="input-control" required value={reviewForm.player} onChange={(e) => setReviewForm((f) => ({ ...f, player: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.sport')}</label>
                          <select className="select-control" value={reviewForm.sport} onChange={(e) => setReviewForm((f) => ({ ...f, sport: e.target.value }))}>
                            {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.year')}</label>
                          <input className="input-control" value={reviewForm.year} onChange={(e) => setReviewForm((f) => ({ ...f, year: e.target.value }))} />
                        </div>
                        <div className="sports-form-wide">
                          <label style={fieldLabelStyle}>{t('sports.setName')}</label>
                          <input className="input-control" value={reviewForm.set_name} onChange={(e) => setReviewForm((f) => ({ ...f, set_name: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.cardNumber')}</label>
                          <input className="input-control" value={reviewForm.number} onChange={(e) => setReviewForm((f) => ({ ...f, number: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.team')}</label>
                          <input className="input-control" value={reviewForm.team} onChange={(e) => setReviewForm((f) => ({ ...f, team: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.parallel')}</label>
                          <input className="input-control" value={reviewForm.parallel} onChange={(e) => setReviewForm((f) => ({ ...f, parallel: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.serialNumber')}</label>
                          <input className="input-control" value={reviewForm.serial_number} onChange={(e) => setReviewForm((f) => ({ ...f, serial_number: e.target.value }))} />
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.condition')}</label>
                          <select className="select-control" value={reviewForm.condition} onChange={(e) => setReviewForm((f) => ({ ...f, condition: e.target.value }))}>
                            {CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.printing')}</label>
                          <select className="select-control" value={reviewForm.printing} onChange={(e) => setReviewForm((f) => ({ ...f, printing: e.target.value }))}>
                            {(reviewForm.printing && !sportsFinishes.some(p => p.value === reviewForm.printing)
                              ? [...sportsFinishes, { value: reviewForm.printing, label: reviewForm.printing }]
                              : sportsFinishes
                            ).map((p) => <option key={p.value} value={p.value}>{printingLabel(t, p.value, 'sports')}</option>)}
                          </select>
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>{t('sports.grader')}</label>
                          <select className="select-control" value={reviewForm.grader} onChange={(e) => setReviewForm((f) => ({ ...f, grader: e.target.value }))}>
                            {GRADERS.map((g) => <option key={g} value={g}>{g}</option>)}
                          </select>
                        </div>
                        {reviewForm.grader !== 'Raw' && (
                          <div>
                            <label style={fieldLabelStyle}>{t('sports.grade')}</label>
                            <input className="input-control" type="number" min="1" max="10" step="0.5" value={reviewForm.grade} onChange={(e) => setReviewForm((f) => ({ ...f, grade: e.target.value }))} />
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', fontSize: '0.82rem' }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                          <input type="checkbox" checked={reviewForm.is_rookie} onChange={(e) => setReviewForm((f) => ({ ...f, is_rookie: e.target.checked }))} />
                          <span>{t('sports.rookie')}</span>
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                          <input type="checkbox" checked={reviewForm.is_auto} onChange={(e) => setReviewForm((f) => ({ ...f, is_auto: e.target.checked }))} />
                          <span>{t('sports.auto')}</span>
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                          <input type="checkbox" checked={reviewForm.is_relic} onChange={(e) => setReviewForm((f) => ({ ...f, is_relic: e.target.checked }))} />
                          <span>{t('sports.relic')}</span>
                        </label>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                        <button type="button" className="btn btn-secondary" onClick={() => dismissReview(item.id)} disabled={savingReview}>
                          <span>{t('sports.discardBtn')}</span>
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={savingReview}>
                          <Plus size={14} />
                          <span>{savingReview ? t('sports.saving') : t('sports.confirmAddBtn')}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Session receipt */}
      {recent.length > 0 && (
        <div className="glass-panel" style={{ padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-strong)' }}>
            <CheckCircle2 size={15} style={{ color: '#22c55e' }} />
            <span>{t('sports.recentTitle')}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {recent.map((c, idx) => (
              <div key={`${c.id}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', fontSize: '0.82rem', color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
                {(c.preview || c.image_url) && (
                  <img
                    src={c.preview || c.image_url}
                    alt={c.name}
                    style={{ width: '32px', height: '44px', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--border-subtle)', flexShrink: 0 }}
                  />
                )}
                <span style={{ color: 'var(--text-strong)', fontWeight: 500 }}>{c.name}</span>
                <span>{c.set_name}{c.number ? ` #${c.number}` : ''}</span>
                {c.provider && (
                  <span
                    title={c.fallback_reason || undefined}
                    style={{
                      fontSize: '0.68rem', padding: '0.1rem 0.45rem', borderRadius: '999px',
                      background: c.provider === 'cardsight' ? 'rgba(34,197,94,0.16)' : 'rgba(251,191,36,0.16)',
                      color: c.provider === 'cardsight' ? '#4ade80' : '#fbbf24',
                      border: `1px solid ${c.provider === 'cardsight' ? 'rgba(34,197,94,0.4)' : 'rgba(251,191,36,0.4)'}`,
                    }}
                  >
                    {c.provider === 'cardsight' ? 'CardSight' : (c.fallback_used ? 'Gemini (fallback)' : 'Gemini')}
                  </span>
                )}
                {c.fallback_reason && (
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', opacity: 0.85 }}>
                    ({c.fallback_reason})
                  </span>
                )}
                {c.market_value != null && c.market_value > 0 && (
                  <span
                    title={c.price_suspect ? `Questionable price (${c.price_suspect_reason || 'low sample / listing-skewed'})` : undefined}
                    style={{ fontSize: '0.74rem', color: c.price_suspect ? '#fbbf24' : '#4ade80', fontWeight: 600 }}
                  >
                    ${Number(c.market_value).toFixed(2)}{c.price_suspect ? ' ⚠' : ''}
                  </span>
                )}
                {c.entry_id && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => deleteSportsRecent(c)}
                    title="Delete bad scan from collection"
                    style={{ marginLeft: 'auto', fontSize: '0.7rem', padding: '0.2rem 0.45rem', color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                  >
                    <Trash2 size={12} /> Delete
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
