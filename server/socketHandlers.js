const net = require('net');
const proxyaddr = require('proxy-addr');
const roomManager = require('./roomManager');

let registeredIo = null;
const RATE_MAP_MAX_ENTRIES = 5000;
const RATE_MAP_PRUNE_INTERVAL_MS = 30 * 1000;

const CREATE_ROOM_WINDOW_MS = 60 * 1000;
const CREATE_ROOM_MAX_PER_WINDOW =
  Number(process.env.CREATE_ROOM_MAX_PER_MINUTE) > 0
    ? Number(process.env.CREATE_ROOM_MAX_PER_MINUTE)
    : 15;

const JOIN_ROOM_WINDOW_MS = 60 * 1000;
const JOIN_ROOM_FAIL_MAX_PER_WINDOW =
  Number(process.env.JOIN_ROOM_FAIL_MAX_PER_MINUTE) > 0
    ? Number(process.env.JOIN_ROOM_FAIL_MAX_PER_MINUTE)
    : 20;
const JOIN_ROOM_MAX_PER_WINDOW =
  Number(process.env.JOIN_ROOM_MAX_PER_MINUTE) > 0
    ? Number(process.env.JOIN_ROOM_MAX_PER_MINUTE)
    : 60;

const SOCKET_EVENT_WINDOW_MS = 5 * 1000;
const SOCKET_EVENT_MAX_PER_WINDOW =
  Number(process.env.SOCKET_EVENT_MAX_PER_5S) > 0
    ? Number(process.env.SOCKET_EVENT_MAX_PER_5S)
    : 20;

const RATE_LIMITED_ERROR = 'Too many requests. Please slow down.';
const BROADCAST_COALESCE_MS = 20;

const pendingBroadcastTimers = new Map(); // roomCode -> Timeout
const lastBroadcastPhase = new Map(); // roomCode -> string

function clearPendingBroadcasts(roomCode) {
  if (roomCode !== undefined && roomCode !== null) {
    const timer = pendingBroadcastTimers.get(roomCode);
    if (timer) {
      clearTimeout(timer);
      pendingBroadcastTimers.delete(roomCode);
    }
    lastBroadcastPhase.delete(roomCode);
    return;
  }
  for (const timer of pendingBroadcastTimers.values()) {
    clearTimeout(timer);
  }
  pendingBroadcastTimers.clear();
  lastBroadcastPhase.clear();
}

roomManager.onRoomDeleted(clearPendingBroadcasts);

function emitRoomStateNow(io, room) {
  if (!io || !room || !room.code) return;
  const liveRoom = roomManager.rooms.get(room.code);
  if (liveRoom && liveRoom !== room) {
    clearPendingBroadcasts(room.code);
    return;
  }
  if (!liveRoom && roomManager.rooms.size > 0 && !room.players) {
    clearPendingBroadcasts(room.code);
    return;
  }
  const targetRoom = liveRoom || room;
  lastBroadcastPhase.set(targetRoom.code, targetRoom.phase);
  targetRoom.players.forEach(player => {
    if (!player.isConnected) return;
    const clientState = roomManager.getClientState(targetRoom, player.id);
    io.to(player.id).emit('room_state', clientState);
  });
}

function parseTrustProxySetting(val) {
  if (val === undefined || val === null || val === '') return false;
  const normalized = String(val).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false;
  }
  if (normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (/^\d+$/.test(normalized)) {
    return Number(normalized);
  }
  return String(val).trim();
}

function canonicalizeIpv6(rawIpv6) {
  const pctIdx = rawIpv6.indexOf('%');
  let addr = pctIdx !== -1 ? rawIpv6.slice(0, pctIdx) : rawIpv6;

  // Convert trailing embedded IPv4 dotted-quad (e.g. ::ffff:203.0.113.55) into two 16-bit hex groups
  const lastColon = addr.lastIndexOf(':');
  const tail = lastColon !== -1 ? addr.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const octets = tail.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = addr.split('::');
  const left = parts[0] ? parts[0].split(':').map((g) => parseInt(g, 16)) : [];
  const right = parts.length === 2 && parts[1]
    ? parts[1].split(':').map((g) => parseInt(g, 16))
    : [];
  const groups = parts.length === 2
    ? [...left, ...new Array(8 - left.length - right.length).fill(0), ...right]
    : left;

  // Unwrap any RFC 4291 ::ffff:0:0/96 IPv4-mapped IPv6 address to canonical dotted IPv4
  if (
    groups.length === 8 &&
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  }

  // RFC 5952 canonical lowercase IPv6 compression (compress longest run of >= 2 zero hextets; leftmost on tie)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen += 1;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const head = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
  const rest = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
  return `${head}::${rest}`;
}

function normalizeIp(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const version = net.isIP(trimmed);
  if (version === 0 || version === 4) {
    return trimmed;
  }
  return canonicalizeIpv6(trimmed);
}

let cachedTrustProxyRaw;
let cachedTrustProxyFn = () => false;

function compileTrustProxy(val) {
  if (typeof val === 'function') return val;
  if (val === false || val === null || val === undefined) {
    return () => false;
  }
  if (val === true) {
    return () => true;
  }
  if (typeof val === 'number') {
    return (addr, i) => i < val;
  }
  if (typeof val === 'string') {
    const entries = val
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    return proxyaddr.compile(entries);
  }
  return proxyaddr.compile(val || []);
}

function getTrustProxyFn(rawVal) {
  if (rawVal !== cachedTrustProxyRaw) {
    cachedTrustProxyFn = compileTrustProxy(parseTrustProxySetting(rawVal));
    cachedTrustProxyRaw = rawVal;
  }
  return cachedTrustProxyFn;
}

function getClientIp(socket) {
  const peer = typeof socket?.handshake?.address === 'string'
    ? socket.handshake.address.trim()
    : '';
  if (!peer) {
    return socket?.id || 'unknown';
  }
  const trustProxy = parseTrustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy === false) {
    return normalizeIp(peer) || socket?.id || 'unknown';
  }
  const trustFn = getTrustProxyFn(process.env.TRUST_PROXY);
  const headers = socket?.handshake?.headers || {};
  const xff = headers['x-forwarded-for'];
  const hasXff = typeof xff === 'string' && xff.trim() !== '';
  if (!hasXff && trustFn(peer, 0)) {
    const realIp = headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      const normalized = normalizeIp(realIp);
      if (normalized && net.isIP(normalized) !== 0) return normalized;
    }
  }
  const resolved = proxyaddr({ headers, socket: { remoteAddress: peer } }, trustFn);
  const normalizedResolved = normalizeIp(resolved);
  if (normalizedResolved && net.isIP(normalizedResolved) !== 0) {
    return normalizedResolved;
  }
  return normalizeIp(peer) || socket?.id || 'unknown';
}

function createBoundedRateLimiter({
  windowMs,
  maxPerWindow,
  maxEntries = RATE_MAP_MAX_ENTRIES,
  pruneIntervalMs = RATE_MAP_PRUNE_INTERVAL_MS
}) {
  const map = new Map(); // key -> number[] (timestamps)
  let lastPruneAt = 0;

  function maybePrune(now) {
    if (map.size <= maxEntries) return;
    const cutoff = now - windowMs;
    if (now - lastPruneAt >= pruneIntervalMs) {
      lastPruneAt = now;
      for (const [k, list] of map.entries()) {
        const fresh = list.filter((t) => t > cutoff);
        if (fresh.length === 0) map.delete(k);
        else map.set(k, fresh);
      }
    }
    while (map.size > maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  function isLimited(key, now = Date.now()) {
    const cutoff = now - windowMs;
    const existing = map.get(key);
    if (!existing) return false;
    const fresh = existing.filter((t) => t > cutoff);
    if (fresh.length === 0) {
      map.delete(key);
      return false;
    }
    map.delete(key);
    map.set(key, fresh);
    return fresh.length >= maxPerWindow;
  }

  function record(key, now = Date.now()) {
    const cutoff = now - windowMs;
    const existing = map.get(key);
    const fresh = existing ? existing.filter((t) => t > cutoff) : [];
    fresh.push(now);
    if (existing) map.delete(key);
    map.set(key, fresh);
    maybePrune(now);
  }

  function consume(key, now = Date.now()) {
    const cutoff = now - windowMs;
    const existing = map.get(key);
    const fresh = existing ? existing.filter((t) => t > cutoff) : [];
    if (fresh.length >= maxPerWindow) {
      if (existing) map.delete(key);
      map.set(key, fresh);
      return false;
    }
    fresh.push(now);
    if (existing) map.delete(key);
    map.set(key, fresh);
    maybePrune(now);
    return true;
  }

  return { map, isLimited, record, consume };
}

const createRoomLimiter = createBoundedRateLimiter({
  windowMs: CREATE_ROOM_WINDOW_MS,
  maxPerWindow: CREATE_ROOM_MAX_PER_WINDOW
});
const joinRoomFailLimiter = createBoundedRateLimiter({
  windowMs: JOIN_ROOM_WINDOW_MS,
  maxPerWindow: JOIN_ROOM_FAIL_MAX_PER_WINDOW
});
const joinRoomLimiter = createBoundedRateLimiter({
  windowMs: JOIN_ROOM_WINDOW_MS,
  maxPerWindow: JOIN_ROOM_MAX_PER_WINDOW
});

function checkCreateRoomRateLimit(socket) {
  return createRoomLimiter.consume(getClientIp(socket));
}

function broadcastRoomState(io, room, options = {}) {
  if (!io || !room || !room.code) return;
  const roomCode = room.code;
  const liveRoom = roomManager.rooms.get(roomCode);
  if (liveRoom && liveRoom !== room) {
    clearPendingBroadcasts(roomCode);
    return;
  }
  const prevPhase = lastBroadcastPhase.get(roomCode);
  const immediate =
    Boolean(options && options.immediate) ||
    prevPhase === undefined ||
    prevPhase !== room.phase;

  if (immediate) {
    const pending = pendingBroadcastTimers.get(roomCode);
    if (pending) {
      clearTimeout(pending);
      pendingBroadcastTimers.delete(roomCode);
    }
    emitRoomStateNow(io, liveRoom || room);
    return;
  }

  if (pendingBroadcastTimers.has(roomCode)) {
    return;
  }

  const timer = setTimeout(() => {
    pendingBroadcastTimers.delete(roomCode);
    const currentRoom = roomManager.rooms.get(roomCode);
    if (!currentRoom) {
      lastBroadcastPhase.delete(roomCode);
      return;
    }
    emitRoomStateNow(io, currentRoom);
  }, BROADCAST_COALESCE_MS);
  if (timer.unref) timer.unref();
  pendingBroadcastTimers.set(roomCode, timer);
}

function parsePayload(payload, callback) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const cb = typeof payload === 'function' ? payload : callback;
  return { data, cb };
}

function registerSocketHandlers(io, socket) {
  if (registeredIo !== io) {
    registeredIo = io;
    roomManager.setOnRoomUpdated((room) => broadcastRoomState(io, room));
    roomManager.onRoomDeleted(clearPendingBroadcasts);
  }

  let socketEventTimestamps = [];
  function checkSocketEventRateLimit() {
    const now = Date.now();
    const cutoff = now - SOCKET_EVENT_WINDOW_MS;
    if (socketEventTimestamps.length > 0) {
      socketEventTimestamps = socketEventTimestamps.filter((t) => t > cutoff);
    }
    if (socketEventTimestamps.length >= SOCKET_EVENT_MAX_PER_WINDOW) {
      return false;
    }
    socketEventTimestamps.push(now);
    return true;
  }

  // 1. Create Room
  socket.on('create_room', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      if (!checkCreateRoomRateLimit(socket)) {
        if (typeof cb === 'function') {
          cb({ error: 'Too many rooms created recently. Please wait a moment and try again.' });
        }
        return;
      }

      const prevCode = roomManager.socketToRoom.get(socket.id);
      const room = roomManager.createRoom(socket.id, data.playerName, data.avatar, data.avatarCustom);

      if (prevCode && prevCode !== room.code) {
        socket.leave(`room_${prevCode}`);
        const prevRoom = roomManager.rooms.get(prevCode);
        if (prevRoom) {
          broadcastRoomState(io, prevRoom, { immediate: true });
        } else {
          clearPendingBroadcasts(prevCode);
        }
      }

      socket.join(`room_${room.code}`);
      const clientState = roomManager.getClientState(room, socket.id);
      const reconnectToken = room.players[0]?.reconnectToken;
      if (typeof cb === 'function') {
        cb({ success: true, roomCode: room.code, reconnectToken, state: clientState });
      }
      broadcastRoomState(io, room, { immediate: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 2. Join Room
  socket.on('join_room', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const clientIp = getClientIp(socket);
      const now = Date.now();
      if (
        joinRoomFailLimiter.isLimited(clientIp, now) ||
        !joinRoomLimiter.consume(clientIp, now)
      ) {
        if (typeof cb === 'function') {
          cb({ error: 'Too many join attempts recently. Please wait a moment and try again.' });
        }
        return;
      }

      const prevCode = roomManager.socketToRoom.get(socket.id);
      const res = roomManager.joinRoom(
        data.roomCode,
        socket.id,
        data.playerName,
        data.avatar,
        data.reconnectToken,
        data.avatarCustom
      );
      if (res.error) {
        if (/room not found/i.test(res.error)) {
          joinRoomFailLimiter.record(clientIp, now);
        }
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      if (prevCode && prevCode !== res.room.code) {
        socket.leave(`room_${prevCode}`);
        const prevRoom = roomManager.rooms.get(prevCode);
        if (prevRoom) {
          broadcastRoomState(io, prevRoom, { immediate: true });
        } else {
          clearPendingBroadcasts(prevCode);
        }
      }

      if (res.replacedSocketId) {
        const oldSocket = io.sockets.sockets.get(res.replacedSocketId);
        if (oldSocket) {
          oldSocket.leave(`room_${res.room.code}`);
          oldSocket.disconnect(true);
        }
      }

      socket.join(`room_${res.room.code}`);
      const clientState = roomManager.getClientState(res.room, socket.id);
      if (typeof cb === 'function') {
        cb({
          success: true,
          roomCode: res.room.code,
          reconnectToken: res.reconnectToken,
          state: clientState,
          reconnected: res.reconnected
        });
      }
      broadcastRoomState(io, res.room);
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 3. Update Settings (Host only)
  socket.on('update_settings', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.updateSettings(roomCode, socket.id, data.newSettings);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 3b. Update Player Avatar (Lobby only)
  socket.on('update_avatar', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.updatePlayerAvatar(roomCode, socket.id, data.avatar, data.avatarCustom);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      if (res.changed) {
        broadcastRoomState(io, res.room);
      }
      if (typeof cb === 'function') {
        cb({
          success: true,
          avatar: res.player.avatar,
          avatarCustom: res.player.avatarCustom || null
        });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 4. Start Game (Host only)
  socket.on('start_game', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.startGame(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      broadcastRoomState(io, res.room, { immediate: true });
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5. Player Ready (viewed role)
  socket.on('player_ready', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const alreadyReady = roomManager.rooms.get(roomCode)?.readyPlayers?.has(socket.id) ?? false;
      const room = roomManager.playerReady(roomCode, socket.id);
      if (room) {
        if (!alreadyReady || room.phase !== 'role_reveal') {
          broadcastRoomState(io, room);
        }
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot mark ready right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5b. Submit Answer (Question Imposter Mode)
  socket.on('submit_answer', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitAnswer(roomCode, socket.id, data.answer);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5c. Add Custom Question Pair
  socket.on('add_custom_question', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.addCustomQuestion(roomCode, socket.id, {
        normalQuestion: data.normalQuestion,
        imposterQuestion: data.imposterQuestion
      });
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true, customPair: res.customPair });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5d. Remove Custom Question Pair
  socket.on('remove_custom_question', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.removeCustomQuestion(roomCode, socket.id, data.questionId);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5e. Clear Custom Questions in Room (Host only)
  socket.on('clear_custom_questions', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.clearCustomQuestions(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 6. Next Clue / Clues Done
  socket.on('next_clue', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const room = roomManager.nextClue(roomCode, socket.id, data.expectedIndex);
      if (room) {
        broadcastRoomState(io, room, { immediate: true });
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot advance clue right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 7. Start Voting
  socket.on('start_voting', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const room = roomManager.startVoting(roomCode, socket.id);
      if (room) {
        broadcastRoomState(io, room, { immediate: true });
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot start voting right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 8. Submit Vote (Supports 1 to 4 suspect IDs)
  socket.on('submit_vote', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitVote(roomCode, socket.id, data.targetIds);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9. Imposter Word Guess
  socket.on('submit_imposter_guess', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitImposterGuess(roomCode, socket.id, data.guessedWord);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true, isCorrect: res.isCorrect });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9b. Skip Imposter Guess (Host only — works for disconnected or AFK imposter)
  socket.on('skip_imposter_guess', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.skipImposterGuess(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room, { immediate: true });
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9c. Kick Player (Host only — works in lobby and mid-game)
  socket.on('kick_player', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.kickPlayer(roomCode, socket.id, data.targetPlayerId);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      if (res.kickedSocketId) {
        const targetSocket = io.sockets.sockets.get(res.kickedSocketId);
        if (targetSocket) {
          targetSocket.emit('kicked', {
            roomCode,
            reason: 'You were removed from the room by the host.'
          });
          targetSocket.leave(`room_${roomCode}`);
          const disconnectTimer = setTimeout(() => {
            try {
              if (!roomManager.socketToRoom.has(targetSocket.id)) {
                targetSocket.disconnect(true);
              }
            } catch {
              // Ignore disconnect cleanup error
            }
          }, 50);
          if (disconnectTimer.unref) disconnectTimer.unref();
        }
      }

      broadcastRoomState(io, res.room, { immediate: true });
      if (typeof cb === 'function') {
        cb({ success: true, kickedPlayerName: res.kickedPlayerName });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9d. Force Advance Phase (Host only — unstick role_reveal, question_answering, voting)
  socket.on('force_advance', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.forceAdvancePhase(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room, { immediate: true });
      if (typeof cb === 'function') cb({ success: true, phase: res.room.phase });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 10. Play Again (Host only)
  socket.on('play_again', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    if (!checkSocketEventRateLimit()) {
      if (typeof cb === 'function') cb({ error: RATE_LIMITED_ERROR });
      return;
    }
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.playAgain(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room, { immediate: true });
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 10b. Leave Room explicitly
  socket.on('leave_room', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (roomCode) {
        socket.leave(`room_${roomCode}`);
      }
      const res = roomManager.leaveRoom(socket.id, { explicit: true });
      if (res && res.room && !res.deleted) {
        broadcastRoomState(io, res.room, { immediate: true });
      } else if (roomCode && (!res || res.deleted || !roomManager.rooms.has(roomCode))) {
        clearPendingBroadcasts(roomCode);
      }
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 11. Disconnect
  socket.on('disconnect', () => {
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      const res = roomManager.leaveRoom(socket.id);
      if (res && res.room && !res.deleted) {
        broadcastRoomState(io, res.room, { immediate: true });
      } else if (roomCode && (!res || res.deleted || !roomManager.rooms.has(roomCode))) {
        clearPendingBroadcasts(roomCode);
      }
    } catch (err) {
      console.error('Error during disconnect cleanup:', err.message);
    }
  });
}

module.exports = {
  registerSocketHandlers,
  broadcastRoomState,
  clearPendingBroadcasts,
  getClientIp,
  createBoundedRateLimiter
};
