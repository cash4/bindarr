// Authenticated SSE client + helpers for two-device Remote Scanner Control.
// Uses fetch() + ReadableStream so App.jsx's auth header injection works
// automatically (EventSource cannot send custom Authorization headers).

export function connectScanRemote({ role, onHello, onPeers, onCommand, onState, onPreview, onStatus }) {
  let stopped = false;
  let controller = null;
  let retryTimer = null;

  const dispatch = (eventName, rawData) => {
    let data = null;
    try { data = JSON.parse(rawData); } catch { return; }
    if (eventName === 'hello') onHello?.(data);
    else if (eventName === 'peers') onPeers?.(data);
    else if (eventName === 'command') onCommand?.(data);
    else if (eventName === 'state') onState?.(data);
    else if (eventName === 'preview') onPreview?.(data);
  };

  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    onStatus?.('connecting');
    try {
      const resp = await fetch(`/api/scan-remote/events?role=${encodeURIComponent(role)}`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }
      onStatus?.('connected');
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let eventName = 'message';
      let dataLines = [];

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (line === '') {
            if (dataLines.length > 0) {
              dispatch(eventName, dataLines.join('\n'));
              eventName = 'message';
              dataLines = [];
            }
          } else if (line.startsWith(':')) {
            // heartbeat comment
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
    } catch {
      // Reconnect below unless stopped.
    }
    if (!stopped) {
      onStatus?.('reconnecting');
      retryTimer = setTimeout(connect, 1500);
    }
  };

  connect();

  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    try { controller?.abort(); } catch { /* ignore */ }
  };
}

export function sendRemoteCommand(type, payload) {
  return fetch('/api/scan-remote/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ? { type, payload } : { type }),
  }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
}

export function pushRemoteState(state) {
  return fetch('/api/scan-remote/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state),
  }).catch(() => {});
}

export function pushRemotePreview(image) {
  return fetch('/api/scan-remote/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
  }).catch(() => {});
}
