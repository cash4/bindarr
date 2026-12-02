import { useEffect, useRef, useState } from 'react';
import { connectScanRemote, pushRemotePreview, pushRemoteState } from '../../utils/scanRemoteClient';

// Host-side hook for a phone/device running the live camera.
// Connects to /api/scan-remote/events as role=camera, streams low-res (~240x336)
// JPEG previews at ~4 fps ONLY while a remote controller is connected, pushes
// scanner state snapshots, and executes incoming remote commands.
export function useScanRemoteHost({ active, videoRef, buildFramedCanvas, state, onCommand }) {
  const [remoteCount, setRemoteCount] = useState(0);
  const remoteCountRef = useRef(0);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const buildCanvasRef = useRef(buildFramedCanvas);
  buildCanvasRef.current = buildFramedCanvas;
  const latestStateRef = useRef(state);
  latestStateRef.current = state;

  // Connect SSE as camera host while camera is active.
  useEffect(() => {
    if (!active) {
      setRemoteCount(0);
      remoteCountRef.current = 0;
      return undefined;
    }
    const updatePeers = (peers) => {
      const n = Number(peers?.remotes || 0);
      const prev = remoteCountRef.current;
      remoteCountRef.current = n;
      setRemoteCount(n);
      if (n > 0 && prev === 0 && latestStateRef.current) {
        pushRemoteState(latestStateRef.current);
      }
    };
    const disconnect = connectScanRemote({
      role: 'camera',
      onHello: (msg) => updatePeers(msg?.peers),
      onPeers: (peers) => updatePeers(peers),
      onCommand: (cmd) => {
        if (cmd?.type) onCommandRef.current?.(cmd);
      },
    });
    return () => {
      disconnect();
      remoteCountRef.current = 0;
      setRemoteCount(0);
    };
  }, [active]);

  // Push lightweight state snapshots whenever state changes and a remote is watching.
  const stateJson = active && remoteCount > 0 ? JSON.stringify(state) : '';
  useEffect(() => {
    if (!active || remoteCount <= 0 || !stateJson) return;
    pushRemoteState(JSON.parse(stateJson));
  }, [active, remoteCount, stateJson]);

  // Stream ~4 fps framed guide-box JPEG preview ONLY while a remote is connected.
  useEffect(() => {
    if (!active || remoteCount <= 0) return undefined;
    const W = 240;
    const H = 336;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    let inFlight = false;
    let stopped = false;

    const timer = setInterval(async () => {
      if (stopped || inFlight || remoteCountRef.current <= 0) return;
      const v = videoRef.current;
      const guideEl = document.querySelector('.scan-card-guide');
      if (!v?.videoWidth || v.readyState < 2 || !guideEl) return;
      try {
        const framed = buildCanvasRef.current?.(v, guideEl, W);
        if (!framed) return;
        ctx.clearRect(0, 0, W, H);
        ctx.drawImage(framed, 0, 0, W, H);
        const jpeg = canvas.toDataURL('image/jpeg', 0.55);
        inFlight = true;
        await pushRemotePreview(jpeg);
      } catch { /* ignore transient frame error */ } finally {
        inFlight = false;
      }
    }, 250);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, remoteCount, videoRef]);

  return { remoteCount };
}
