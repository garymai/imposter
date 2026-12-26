import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { io } from 'socket.io-client';

const SocketContext = createContext(null);
const SESSION_STORAGE_KEY = 'imposter_session';
const REJOIN_GUARD_MSG = 'Rejoining room, please wait...';
const MAX_AUTO_REJOIN_ATTEMPTS = 5;
const BASE_REJOIN_DELAY_MS = 1000;
const MAX_REJOIN_DELAY_MS = 8000;

function stripRoomParamFromUrl() {
  try {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('room')) return;
    url.searchParams.delete('room');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore history replaceState errors
  }
}

function getUrlRoomParam() {
  try {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('room');
    const cleaned = raw?.trim().toUpperCase();
    return cleaned || null;
  } catch {
    return null;
  }
}

function inspectStoredSession() {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return { activeSession: null, conflictSession: null, urlRoom: getUrlRoomParam() };
    }
    const urlRoom = getUrlRoomParam();
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return { activeSession: null, conflictSession: null, urlRoom };
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.roomCode || !parsed.playerName) {
      return { activeSession: null, conflictSession: null, urlRoom };
    }

    if (urlRoom && urlRoom !== String(parsed.roomCode).trim().toUpperCase()) {
      // Keep the existing session intact in sessionStorage until the user
      // explicitly rejoins, dismisses, or joins/creates a different room.
      return { activeSession: null, conflictSession: parsed, urlRoom };
    }
    return { activeSession: parsed, conflictSession: null, urlRoom };
  } catch {
    // Ignore sessionStorage read errors
  }
  return { activeSession: null, conflictSession: null, urlRoom: null };
}

export const SocketProvider = ({ children }) => {
  const initialSessionRef = useRef(undefined);
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = inspectStoredSession();
  }
  const [socket, setSocket] = useState(null);
  const [gameState, setGameState] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [rejoinStatus, setRejoinStatus] = useState('idle'); // 'idle' | 'rejoining' | 'failed'
  const [suspendedSession, setSuspendedSession] = useState(
    () => initialSessionRef.current.conflictSession
  );
  const [errorState, setErrorState] = useState(null);
  const rejoinStatusRef = useRef('idle');
  const sessionRef = useRef(initialSessionRef.current.activeSession);
  const suspendedSessionRef = useRef(initialSessionRef.current.conflictSession);
  const joinSeqRef = useRef(0);
  const pendingRoomCodeRef = useRef(null);
  const pendingActionRef = useRef(null);
  const excludedRoomCodesRef = useRef(new Set());
  const isBoundRef = useRef(false);
  const inFlightAutoRejoinRef = useRef(false);
  const rejoinTimerRef = useRef(null);
  const rejoinAttemptRef = useRef(0);
  const attemptAutoRejoinRef = useRef(null);
  const socketRef = useRef(null);
  const wasKickedRef = useRef(false);
  const errorSeqRef = useRef(0);
  const gameStateRef = useRef(null);
  gameStateRef.current = gameState;

  const clearRejoinTimer = useCallback(() => {
    if (rejoinTimerRef.current) {
      clearTimeout(rejoinTimerRef.current);
      rejoinTimerRef.current = null;
    }
  }, []);

  const updateRejoinStatus = useCallback((next) => {
    rejoinStatusRef.current = next;
    setRejoinStatus(next);
  }, []);

  const updateGameState = useCallback((next) => {
    gameStateRef.current = next;
    setGameState(next);
  }, []);

  const updateSuspendedSession = useCallback((next) => {
    suspendedSessionRef.current = next;
    setSuspendedSession(next);
  }, []);

  const reportError = useCallback((msg) => {
    if (!msg) {
      setErrorState(null);
    } else {
      errorSeqRef.current += 1;
      setErrorState({ text: msg, id: errorSeqRef.current });
    }
  }, []);

  const reportErrorIfSamePhase = useCallback((msg, sentCode, sentPhase) => {
    if (!msg) return;
    if (sentCode && sentPhase) {
      const cur = gameStateRef.current;
      if (!cur || cur.code !== sentCode || cur.phase !== sentPhase) return;
    }
    reportError(msg);
  }, [reportError]);

  const saveSession = useCallback((session) => {
    sessionRef.current = session;
    updateSuspendedSession(null);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      }
    } catch {
      // Ignore sessionStorage write errors
    }
    stripRoomParamFromUrl();
  }, [updateSuspendedSession]);

  const clearSession = useCallback(() => {
    sessionRef.current = null;
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // Ignore sessionStorage remove errors
    }
  }, []);

  const emitWithAck = useCallback((sock, event, payload, onDone, timeoutMs = 8000) => {
    if (!sock || !sock.connected) {
      const msg = 'Not connected to server — please wait a moment and try again.';
      if (typeof onDone === 'function') {
        onDone({ error: msg, transportError: true });
      }
      return;
    }
    sock.timeout(timeoutMs).emit(event, payload, (err, res) => {
      if (err) {
        const msg = sock.connected
          ? 'Request timed out — please try again.'
          : 'Connection lost before server responded — please try again.';
        if (typeof onDone === 'function') {
          onDone({ error: msg, transportError: true });
        }
        return;
      }
      if (typeof onDone === 'function') {
        onDone(res || {});
      }
    });
  }, []);

  useEffect(() => {
    let unmounted = false;
    // In dev with Vite proxy, connecting to origin connects through proxy to backend
    const s = io(window.location.origin, {
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000
    });

    const attemptAutoRejoin = (sock, attempt = 0) => {
      if (unmounted || !sock || !sock.connected) return;
      const activeSession = sessionRef.current;
      if (!activeSession) {
        clearRejoinTimer();
        inFlightAutoRejoinRef.current = false;
        updateRejoinStatus('idle');
        return;
      }
      const normalizedActiveCode =
        String(activeSession.roomCode || '').trim().toUpperCase() || null;
      clearRejoinTimer();
      inFlightAutoRejoinRef.current = true;
      rejoinAttemptRef.current = attempt;
      // Clear any superseded create/join intent and un-exclude this room so
      // subsequent room_state broadcasts for the rejoined room are never dropped.
      pendingActionRef.current = null;
      if (normalizedActiveCode) {
        excludedRoomCodesRef.current.delete(normalizedActiveCode);
      }
      updateRejoinStatus('rejoining');
      const reqSeq = ++joinSeqRef.current;
      pendingRoomCodeRef.current = normalizedActiveCode;

      emitWithAck(sock, 'join_room', activeSession, (res) => {
        if (joinSeqRef.current !== reqSeq) return;
        inFlightAutoRejoinRef.current = false;
        if (res?.error) {
          if (!res.transportError) {
            pendingActionRef.current = null;
            pendingRoomCodeRef.current = null;
            isBoundRef.current = false;
            rejoinAttemptRef.current = 0;
            clearRejoinTimer();
            updateRejoinStatus('idle');
            clearSession();
            updateGameState(null);
            reportError(res.error);
            return;
          }
          // Transport timeout: keep pendingRoomCodeRef and sessionRef intact
          if (isBoundRef.current) {
            clearRejoinTimer();
            rejoinAttemptRef.current = 0;
            updateRejoinStatus('idle');
            return;
          }
          if (unmounted || !sock.connected) return;
          if (attempt < MAX_AUTO_REJOIN_ATTEMPTS) {
            const delay = Math.min(
              BASE_REJOIN_DELAY_MS * Math.pow(2, attempt),
              MAX_REJOIN_DELAY_MS
            );
            updateRejoinStatus('rejoining');
            rejoinTimerRef.current = setTimeout(() => {
              rejoinTimerRef.current = null;
              attemptAutoRejoin(sock, attempt + 1);
            }, delay);
          } else {
            updateRejoinStatus('failed');
          }
        } else if (res?.state) {
          pendingActionRef.current = null;
          pendingRoomCodeRef.current = null;
          excludedRoomCodesRef.current.clear();
          isBoundRef.current = true;
          rejoinAttemptRef.current = 0;
          clearRejoinTimer();
          updateRejoinStatus('idle');
          reportError(null);
          const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
          saveSession({
            roomCode: res.roomCode || res.state.code,
            playerName: myPlayer?.name || activeSession.playerName,
            avatar: myPlayer?.avatar || activeSession.avatar,
            avatarCustom: myPlayer && 'avatarCustom' in myPlayer ? (myPlayer.avatarCustom ?? null) : (activeSession.avatarCustom ?? null),
            reconnectToken: res.reconnectToken || res.state.myReconnectToken || activeSession.reconnectToken || null
          });
          updateGameState(res.state);
        }
      });
    };
    attemptAutoRejoinRef.current = attemptAutoRejoin;

    const handleWakeReconnect = (e) => {
      if (unmounted) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (s.connected) {
        s.io?.engine?._hasPingExpired?.();
        if (
          sessionRef.current &&
          (!isBoundRef.current || rejoinStatusRef.current === 'failed') &&
          !inFlightAutoRejoinRef.current
        ) {
          attemptAutoRejoin(s, 0);
        }
        return;
      }
      const ioMgr = s.io;
      const isStuckOpeningOnOnline = e?.type === 'online' && ioMgr?._readyState === 'opening';
      if ((ioMgr?._reconnecting && ioMgr._readyState === 'closed') || isStuckOpeningOnOnline) {
        s.disconnect();
      }
      if (!s.active || ioMgr?._readyState === 'closed') {
        s.connect();
      }
    };
    const handlePageHide = () => {
      if (unmounted) return;
      isBoundRef.current = false;
      inFlightAutoRejoinRef.current = false;
      clearRejoinTimer();
      s.disconnect();
    };
    const handlePageShow = (e) => {
      if (unmounted) return;
      if (!e?.persisted) {
        if (!s.connected && !s.active) {
          s.connect();
        }
        return;
      }
      const { activeSession, conflictSession } = inspectStoredSession();
      if (conflictSession) {
        joinSeqRef.current += 1;
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = null;
        isBoundRef.current = false;
        inFlightAutoRejoinRef.current = false;
        clearRejoinTimer();
        sessionRef.current = null;
        updateSuspendedSession(conflictSession);
        updateGameState(null);
        updateRejoinStatus('idle');
      } else if (activeSession) {
        updateSuspendedSession(null);
        const prevCode = sessionRef.current?.roomCode;
        sessionRef.current = activeSession;
        if (prevCode && prevCode !== activeSession.roomCode) {
          isBoundRef.current = false;
          inFlightAutoRejoinRef.current = false;
          clearRejoinTimer();
        }
        if (!s.connected) {
          updateRejoinStatus('rejoining');
        }
      } else {
        joinSeqRef.current += 1;
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = null;
        isBoundRef.current = false;
        inFlightAutoRejoinRef.current = false;
        clearRejoinTimer();
        sessionRef.current = null;
        updateSuspendedSession(null);
        updateGameState(null);
        updateRejoinStatus('idle');
      }
      if (s.connected) {
        if (activeSession && !isBoundRef.current && !inFlightAutoRejoinRef.current) {
          attemptAutoRejoin(s, 0);
        }
      } else {
        s.connect();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWakeReconnect);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleWakeReconnect);
      window.addEventListener('pagehide', handlePageHide);
      window.addEventListener('pageshow', handlePageShow);
    }

    s.on('connect', () => {
      if (import.meta.env.DEV) {
        console.log('🔌 Connected to game server:', s.id);
      }
      isBoundRef.current = false;
      inFlightAutoRejoinRef.current = false;
      clearRejoinTimer();
      setIsConnected(true);
      if (sessionRef.current) {
        attemptAutoRejoin(s, 0);
      } else {
        updateRejoinStatus('idle');
      }
    });

    s.on('kicked', (payload) => {
      if (import.meta.env.DEV) {
        console.log('🚫 Removed from room:', payload);
      }
      wasKickedRef.current = true;
      if (sessionRef.current?.roomCode) {
        excludedRoomCodesRef.current.add(String(sessionRef.current.roomCode).trim().toUpperCase());
      }
      if (gameStateRef.current?.code) {
        excludedRoomCodesRef.current.add(String(gameStateRef.current.code).trim().toUpperCase());
      }
      joinSeqRef.current += 1;
      pendingRoomCodeRef.current = null;
      pendingActionRef.current = null;
      isBoundRef.current = false;
      inFlightAutoRejoinRef.current = false;
      clearRejoinTimer();
      updateRejoinStatus('idle');
      updateSuspendedSession(null);
      clearSession();
      updateGameState(null);
      reportError(payload?.reason || 'You were removed from the room by the host.');
    });

    s.on('disconnect', (reason) => {
      if (import.meta.env.DEV) {
        console.log('❌ Disconnected from game server:', reason);
      }
      const wasKicked = wasKickedRef.current;
      wasKickedRef.current = false;
      pendingRoomCodeRef.current = null;
      pendingActionRef.current = null;
      isBoundRef.current = false;
      inFlightAutoRejoinRef.current = false;
      clearRejoinTimer();
      updateRejoinStatus('idle');
      setIsConnected(false);
      if (reason === 'io server disconnect') {
        if (wasKicked) {
          s.connect();
          return;
        }
        joinSeqRef.current += 1;
        clearSession();
        updateGameState(null);
        reportError('Your session was moved to another tab or window.');
        s.connect();
      }
    });

    s.on('room_state', (state) => {
      if (!state) return;
      const activeCode = sessionRef.current?.roomCode;
      const pendingCode = pendingRoomCodeRef.current;
      const pending = pendingActionRef.current;
      if (!activeCode && !pendingCode) return;

      if (pending) {
        if (!state.myPlayerId) return;
        const codeUpper = String(state.code || '').trim().toUpperCase();
        if (pending.type === 'create') {
          if (
            excludedRoomCodesRef.current.has(codeUpper) ||
            state.phase !== 'lobby' ||
            !state.isHost ||
            state.players?.length !== 1
          ) {
            return;
          }
        } else if (pendingCode !== '*' && state.code !== pendingCode) {
          return;
        }
        const myPlayer = state.players?.find((p) => p.id === state.myPlayerId);
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = null;
        excludedRoomCodesRef.current.clear();
        isBoundRef.current = true;
        updateRejoinStatus('idle');
        saveSession({
          roomCode: state.code,
          playerName: myPlayer?.name || pending.playerName,
          avatar: myPlayer?.avatar || pending.avatar,
          avatarCustom: myPlayer && 'avatarCustom' in myPlayer ? (myPlayer.avatarCustom ?? null) : (pending.avatarCustom ?? null),
          reconnectToken: state.myReconnectToken || null
        });
        if (import.meta.env.DEV) {
          console.log('🔄 Room state reconciled session:', state);
        }
        updateGameState(state);
        return;
      }

      if (activeCode && state.code !== activeCode) return;
      if (!activeCode && pendingCode !== '*' && state.code !== pendingCode) return;

      if (activeCode && state.code === activeCode) {
        if (
          state.myReconnectToken &&
          sessionRef.current &&
          sessionRef.current.reconnectToken !== state.myReconnectToken
        ) {
          saveSession({
            ...sessionRef.current,
            reconnectToken: state.myReconnectToken
          });
        }
        if (!isBoundRef.current) {
          isBoundRef.current = true;
          clearRejoinTimer();
          rejoinAttemptRef.current = 0;
          updateRejoinStatus('idle');
        }
      }

      if (import.meta.env.DEV) {
        console.log('🔄 Room state updated:', state);
      }
      updateGameState(state);
    });

    s.on('connect_error', (err) => {
      console.warn('Socket connect error:', err.message);
    });

    socketRef.current = s;
    setSocket(s);

    return () => {
      unmounted = true;
      attemptAutoRejoinRef.current = null;
      socketRef.current = null;
      clearRejoinTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWakeReconnect);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleWakeReconnect);
        window.removeEventListener('pagehide', handlePageHide);
        window.removeEventListener('pageshow', handlePageShow);
      }
      s.disconnect();
    };
  }, [clearRejoinTimer, clearSession, emitWithAck, reportError, saveSession, updateGameState, updateRejoinStatus, updateSuspendedSession]);

  // Clear error after 4 seconds (each new error gets a unique id so repeats reset timer)
  useEffect(() => {
    if (errorState) {
      const timer = setTimeout(() => setErrorState(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [errorState]);

  // Clear stale errors when switching rooms or advancing game phases
  useEffect(() => {
    if (!gameState) return;
    setErrorState(null);
  }, [gameState?.phase, gameState?.code]);

  const retryRejoin = useCallback(() => {
    const s = socketRef.current;
    if (!s) return;
    if (!s.connected) {
      s.connect();
      return;
    }
    if (sessionRef.current && !isBoundRef.current && typeof attemptAutoRejoinRef.current === 'function') {
      attemptAutoRejoinRef.current(s, 0);
    }
  }, []);

  const createRoom = useCallback((playerName, avatar, avatarCustomOrCallback, maybeCallback) => {
    const avatarCustom =
      typeof avatarCustomOrCallback === 'function' ? undefined : avatarCustomOrCallback;
    const callback =
      typeof avatarCustomOrCallback === 'function' ? avatarCustomOrCallback : maybeCallback;
    if (!socket || !socket.connected) {
      const msg = 'Not connected to server — please wait a moment and try again.';
      reportError(msg);
      if (typeof callback === 'function') callback({ error: msg });
      return;
    }
    wasKickedRef.current = false;
    reportError(null);
    const prevSession = sessionRef.current;
    const prevRejoinStatus = rejoinStatusRef.current;
    const prevPendingRoomCode = pendingRoomCodeRef.current;
    const prevIsBound = isBoundRef.current;
    clearRejoinTimer();
    inFlightAutoRejoinRef.current = false;
    isBoundRef.current = false;

    const addedExcluded = [];
    const addTempExclude = (code) => {
      const upper = String(code || '').trim().toUpperCase();
      if (!upper || upper === '*') return;
      if (!excludedRoomCodesRef.current.has(upper)) {
        excludedRoomCodesRef.current.add(upper);
        addedExcluded.push(upper);
      }
    };
    addTempExclude(prevSession?.roomCode);
    addTempExclude(gameStateRef.current?.code);
    addTempExclude(prevPendingRoomCode);

    const reqSeq = ++joinSeqRef.current;
    pendingRoomCodeRef.current = '*';
    pendingActionRef.current = {
      type: 'create',
      roomCode: null,
      playerName,
      avatar,
      avatarCustom: avatarCustom ?? null,
      reqSeq
    };
    emitWithAck(socket, 'create_room', { playerName, avatar, avatarCustom: avatarCustom ?? null }, (res) => {
      if (joinSeqRef.current !== reqSeq) return;
      if (res?.error) {
        if (
          pendingActionRef.current === null &&
          sessionRef.current &&
          gameStateRef.current?.code === sessionRef.current.roomCode
        ) {
          pendingActionRef.current = null;
          pendingRoomCodeRef.current = null;
          excludedRoomCodesRef.current.clear();
          isBoundRef.current = true;
          updateRejoinStatus('idle');
          if (typeof callback === 'function') {
            callback({
              success: true,
              roomCode: sessionRef.current.roomCode,
              state: gameStateRef.current,
              reconciled: true
            });
          }
          return;
        }
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = prevPendingRoomCode;
        isBoundRef.current = prevIsBound;
        for (const code of addedExcluded) {
          excludedRoomCodesRef.current.delete(code);
        }
        // Only emit unscoped leave_room cleanup when there is no preserved session;
        // otherwise a delayed rejoin could have bound the socket to prevSession.
        if (res.transportError && !gameStateRef.current && !prevSession && socket.connected) {
          socket.emit('leave_room');
        }
        reportError(res.error);
        if (
          prevRejoinStatus === 'rejoining' &&
          prevSession &&
          !prevIsBound &&
          sessionRef.current?.roomCode === prevSession.roomCode
        ) {
          const activeSocket = socketRef.current || socket;
          if (activeSocket.connected && typeof attemptAutoRejoinRef.current === 'function') {
            attemptAutoRejoinRef.current(activeSocket, 0);
          } else {
            updateRejoinStatus('idle');
          }
        } else {
          updateRejoinStatus(prevRejoinStatus === 'rejoining' ? 'idle' : prevRejoinStatus);
        }
      } else if (res?.state) {
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = null;
        excludedRoomCodesRef.current.clear();
        isBoundRef.current = true;
        updateRejoinStatus('idle');
        const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
        saveSession({
          roomCode: res.roomCode || res.state.code,
          playerName: myPlayer?.name || playerName,
          avatar: myPlayer?.avatar || avatar,
          avatarCustom: myPlayer && 'avatarCustom' in myPlayer ? (myPlayer.avatarCustom ?? null) : (avatarCustom ?? null),
          reconnectToken: res.reconnectToken || res.state.myReconnectToken || null
        });
        updateGameState(res.state);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, clearRejoinTimer, emitWithAck, reportError, saveSession, updateGameState, updateRejoinStatus]);

  const joinRoom = useCallback((roomCode, playerName, avatar, avatarCustomOrCallback, maybeCallback) => {
    const avatarCustom =
      typeof avatarCustomOrCallback === 'function' ? undefined : avatarCustomOrCallback;
    const callback =
      typeof avatarCustomOrCallback === 'function' ? avatarCustomOrCallback : maybeCallback;
    if (!socket || !socket.connected) {
      const msg = 'Not connected to server — please wait a moment and try again.';
      reportError(msg);
      if (typeof callback === 'function') callback({ error: msg });
      return;
    }
    wasKickedRef.current = false;
    reportError(null);
    const prevSession = sessionRef.current;
    const prevRejoinStatus = rejoinStatusRef.current;
    const prevPendingRoomCode = pendingRoomCodeRef.current;
    const prevIsBound = isBoundRef.current;
    clearRejoinTimer();
    inFlightAutoRejoinRef.current = false;
    isBoundRef.current = false;
    const normalizedCode = String(roomCode || '').trim().toUpperCase() || null;
    const hadExcludedNormalized = normalizedCode
      ? excludedRoomCodesRef.current.has(normalizedCode)
      : false;
    if (normalizedCode) {
      excludedRoomCodesRef.current.delete(normalizedCode);
    }
    const reqSeq = ++joinSeqRef.current;
    pendingRoomCodeRef.current = normalizedCode;
    pendingActionRef.current = {
      type: 'join',
      roomCode: normalizedCode,
      playerName,
      avatar,
      avatarCustom: avatarCustom ?? null,
      reqSeq
    };
    emitWithAck(socket, 'join_room', { roomCode, playerName, avatar, avatarCustom: avatarCustom ?? null }, (res) => {
      if (joinSeqRef.current !== reqSeq) return;
      if (res?.error) {
        if (
          pendingActionRef.current === null &&
          sessionRef.current &&
          gameStateRef.current?.code === sessionRef.current.roomCode
        ) {
          pendingActionRef.current = null;
          pendingRoomCodeRef.current = null;
          excludedRoomCodesRef.current.clear();
          isBoundRef.current = true;
          updateRejoinStatus('idle');
          if (typeof callback === 'function') {
            callback({
              success: true,
              roomCode: sessionRef.current.roomCode,
              state: gameStateRef.current,
              reconciled: true
            });
          }
          return;
        }
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = prevPendingRoomCode;
        isBoundRef.current = prevIsBound;
        if (hadExcludedNormalized && normalizedCode) {
          excludedRoomCodesRef.current.add(normalizedCode);
        }
        // Only emit unscoped leave_room cleanup when there is no preserved session;
        // otherwise a delayed rejoin could have bound the socket to prevSession.
        if (res.transportError && !gameStateRef.current && !prevSession && socket.connected) {
          socket.emit('leave_room');
        }
        reportError(res.error);
        if (
          prevRejoinStatus === 'rejoining' &&
          prevSession &&
          !prevIsBound &&
          sessionRef.current?.roomCode === prevSession.roomCode
        ) {
          const activeSocket = socketRef.current || socket;
          if (activeSocket.connected && typeof attemptAutoRejoinRef.current === 'function') {
            attemptAutoRejoinRef.current(activeSocket, 0);
          } else {
            updateRejoinStatus('idle');
          }
        } else {
          updateRejoinStatus(prevRejoinStatus === 'rejoining' ? 'idle' : prevRejoinStatus);
        }
      } else if (res?.state) {
        pendingActionRef.current = null;
        pendingRoomCodeRef.current = null;
        excludedRoomCodesRef.current.clear();
        isBoundRef.current = true;
        updateRejoinStatus('idle');
        const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
        saveSession({
          roomCode: res.roomCode || res.state.code,
          playerName: myPlayer?.name || playerName,
          avatar: myPlayer?.avatar || avatar,
          avatarCustom: myPlayer && 'avatarCustom' in myPlayer ? (myPlayer.avatarCustom ?? null) : (avatarCustom ?? null),
          reconnectToken: res.reconnectToken || res.state.myReconnectToken || null
        });
        updateGameState(res.state);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, clearRejoinTimer, emitWithAck, reportError, saveSession, updateGameState, updateRejoinStatus]);

  const updateAvatar = useCallback((avatar, avatarCustom, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    emitWithAck(socket, 'update_avatar', { avatar, avatarCustom: avatarCustom ?? null }, (res) => {
      if (res?.error) {
        reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      } else if (res?.success) {
        const nextAvatar = res.avatar || avatar;
        const nextCustom = res.avatarCustom ?? null;
        if (sessionRef.current) {
          saveSession({
            ...sessionRef.current,
            avatar: nextAvatar,
            avatarCustom: nextCustom
          });
        }
        const cur = gameStateRef.current;
        if (
          cur &&
          cur.code === sentCode &&
          cur.phase === 'lobby' &&
          cur.myPlayerId &&
          Array.isArray(cur.players)
        ) {
          let changed = false;
          const nextPlayers = cur.players.map((p) => {
            if (p.id !== cur.myPlayerId) return p;
            changed = true;
            return { ...p, avatar: nextAvatar, avatarCustom: nextCustom };
          });
          if (changed) {
            updateGameState({ ...cur, players: nextPlayers });
          }
        }
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportErrorIfSamePhase, saveSession, updateGameState]);

  const updateSettings = useCallback((newSettings, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    emitWithAck(socket, 'update_settings', { newSettings }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportErrorIfSamePhase]);

  const startGame = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'start_game', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const playerReady = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'player_ready', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitAnswer = useCallback((answer, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_answer', { answer }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const addCustomQuestion = useCallback((normalQuestion, imposterQuestion, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    emitWithAck(socket, 'add_custom_question', { normalQuestion, imposterQuestion }, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const removeCustomQuestion = useCallback((questionId, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    emitWithAck(socket, 'remove_custom_question', { questionId }, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const clearCustomQuestions = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    emitWithAck(socket, 'clear_custom_questions', {}, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const nextClue = useCallback((expectedIndex, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const cleanIndex = typeof expectedIndex === 'number' ? expectedIndex : undefined;
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(
      socket,
      'next_clue',
      cleanIndex !== undefined ? { expectedIndex: cleanIndex } : {},
      (res) => {
        if (
          res?.error &&
          (cleanIndex === undefined || gameStateRef.current?.currentClueIndex === cleanIndex)
        ) {
          reportErrorIfSamePhase(res.error, sentCode, sentPhase);
        }
        if (typeof callback === 'function') callback(res);
      }
    );
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const startVoting = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'start_voting', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitVote = useCallback((targetIds, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_vote', { targetIds }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitImposterGuess = useCallback((guessedWord, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_imposter_guess', { guessedWord }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const skipImposterGuess = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'skip_imposter_guess', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const kickPlayer = useCallback((targetPlayerId, callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'kick_player', { targetPlayerId }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const forceAdvance = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'force_advance', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const playAgain = useCallback((callback) => {
    if (rejoinStatusRef.current !== 'idle') {
      const res = { error: REJOIN_GUARD_MSG };
      if (typeof callback === 'function') callback(res);
      return res;
    }
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'play_again', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const rejoinSuspendedSession = useCallback(() => {
    const target = suspendedSessionRef.current;
    if (!target) return;
    wasKickedRef.current = false;
    reportError(null);
    excludedRoomCodesRef.current.delete(String(target.roomCode || '').trim().toUpperCase());
    sessionRef.current = target;
    updateSuspendedSession(null);
    stripRoomParamFromUrl();
    const s = socketRef.current;
    if (!s) return;
    if (s.connected) {
      if (typeof attemptAutoRejoinRef.current === 'function') {
        attemptAutoRejoinRef.current(s, 0);
      }
    } else {
      updateRejoinStatus('rejoining');
      s.connect();
    }
  }, [reportError, updateRejoinStatus, updateSuspendedSession]);

  const dismissSuspendedSession = useCallback(() => {
    updateSuspendedSession(null);
    clearSession();
  }, [clearSession, updateSuspendedSession]);

  const leaveRoom = useCallback(() => {
    wasKickedRef.current = false;
    if (sessionRef.current?.roomCode) {
      excludedRoomCodesRef.current.add(String(sessionRef.current.roomCode).trim().toUpperCase());
    }
    if (gameStateRef.current?.code) {
      excludedRoomCodesRef.current.add(String(gameStateRef.current.code).trim().toUpperCase());
    }
    joinSeqRef.current += 1;
    pendingRoomCodeRef.current = null;
    pendingActionRef.current = null;
    isBoundRef.current = false;
    inFlightAutoRejoinRef.current = false;
    clearRejoinTimer();
    updateRejoinStatus('idle');
    updateSuspendedSession(null);
    clearSession();
    stripRoomParamFromUrl();
    updateGameState(null);
    reportError(null);
    if (socket && socket.connected) {
      socket.emit('leave_room');
    }
  }, [socket, clearRejoinTimer, clearSession, reportError, updateGameState, updateRejoinStatus, updateSuspendedSession]);

  const isRoomReady = isConnected && rejoinStatus === 'idle';

  return (
    <SocketContext.Provider
      value={{
        socket,
        gameState,
        isConnected,
        isRoomReady,
        rejoinStatus,
        isRejoining: rejoinStatus === 'rejoining',
        rejoinFailed: rejoinStatus === 'failed',
        retryRejoin,
        suspendedSession,
        rejoinSuspendedSession,
        dismissSuspendedSession,
        error: errorState?.text || null,
        errorId: errorState?.id || 0,
        setError: reportError,
        createRoom,
        joinRoom,
        updateAvatar,
        updateSettings,
        startGame,
        playerReady,
        submitAnswer,
        addCustomQuestion,
        removeCustomQuestion,
        clearCustomQuestions,
        nextClue,
        startVoting,
        submitVote,
        submitImposterGuess,
        skipImposterGuess,
        kickPlayer,
        forceAdvance,
        playAgain,
        leaveRoom
      }}
    >
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) throw new Error('useSocket must be used within a SocketProvider');
  return context;
};
