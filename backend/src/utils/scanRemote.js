// Per-user in-memory SSE relay for two-device Remote Scanner Control.
// Lets a phone sitting in a scanning box stream its live viewfinder + scanner
// state to a desktop/second device logged into the same account, and receive
// capture/approve/pick/mode commands back over LAN.
'use strict';

const users = new Map(); // userId -> { cameras: Set<res>, remotes: Set<res>, state: object|null }

function getRoom(userId) {
  let room = users.get(userId);
  if (!room) {
    room = { cameras: new Set(), remotes: new Set(), state: null };
    users.set(userId, room);
  }
  return room;
}

function sendEvent(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch { /* closed stream */ }
}

function peerCounts(room) {
  return { cameras: room.cameras.size, remotes: room.remotes.size };
}

function broadcastPeers(room) {
  const peers = peerCounts(room);
  for (const res of room.cameras) sendEvent(res, 'peers', peers);
  for (const res of room.remotes) sendEvent(res, 'peers', peers);
}

function subscribe(userId, role, res) {
  const room = getRoom(userId);
  const bucket = role === 'camera' ? room.cameras : room.remotes;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  bucket.add(res);
  sendEvent(res, 'hello', {
    role,
    peers: peerCounts(room),
    state: role === 'remote' ? room.state : null,
  });
  broadcastPeers(room);

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* ignore */ }
  }, 20000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const cleanup = () => {
    clearInterval(heartbeat);
    bucket.delete(res);
    if (role === 'camera' && room.cameras.size === 0) {
      room.state = null;
      for (const r of room.remotes) sendEvent(r, 'state', null);
    }
    broadcastPeers(room);
    if (room.cameras.size === 0 && room.remotes.size === 0) {
      users.delete(userId);
    }
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function sendCommand(userId, cmd) {
  const room = users.get(userId);
  if (!room || room.cameras.size === 0) return 0;
  let delivered = 0;
  for (const res of room.cameras) {
    sendEvent(res, 'command', cmd);
    delivered += 1;
  }
  return delivered;
}

function publishState(userId, state) {
  const room = getRoom(userId);
  room.state = state || null;
  for (const res of room.remotes) sendEvent(res, 'state', room.state);
  return room.remotes.size;
}

function publishPreview(userId, image) {
  const room = users.get(userId);
  if (!room || room.remotes.size === 0) return 0;
  for (const res of room.remotes) sendEvent(res, 'preview', { image, ts: Date.now() });
  return room.remotes.size;
}

module.exports = { subscribe, sendCommand, publishState, publishPreview };
