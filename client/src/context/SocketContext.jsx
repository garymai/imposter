import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { io } from 'socket.io-client';

const SocketContext = createContext(null);
const SESSION_STORAGE_KEY = 'imposter_session';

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

function readStoredSession() {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.roomCode || !parsed.playerName) return null;

    const urlRoom = new URLSearchParams(window.location.search).get('room')?.trim().toUpperCase();
    if (urlRoom && urlRoom !== String(parsed.roomCode).trim().toUpperCase()) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    // Ignore sessionStorage read errors
  }
  return null;
}

export const SocketProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const [gameState, setGameState] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [errorState, setErrorState] = useState(null);
  const sessionRef = useRef(undefined);
  if (sessionRef.current === undefined) {
    sessionRef.current = readStoredSession();
  }
  const joinSeqRef = useRef(0);
  const pendingRoomCodeRef = useRef(null);
  const errorSeqRef = useRef(0);
  const gameStateRef = useRef(null);
  gameStateRef.current = gameState;

  const updateGameState = useCallback((next) => {
    gameStateRef.current = next;
    setGameState(next);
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
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      }
    } catch {
      // Ignore sessionStorage write errors
    }
    stripRoomParamFromUrl();
  }, []);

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

    const handleWakeReconnect = (e) => {
      if (unmounted) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (s.connected) {
        s.io?.engine?._hasPingExpired?.();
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
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWakeReconnect);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleWakeReconnect);
    }

    s.on('connect', () => {
      console.log('🔌 Connected to game server:', s.id);
      setIsConnected(true);
      const activeSession = sessionRef.current;
      if (activeSession) {
        const reqSeq = ++joinSeqRef.current;
        pendingRoomCodeRef.current =
          String(activeSession.roomCode || '').trim().toUpperCase() || null;
        emitWithAck(s, 'join_room', activeSession, (res) => {
          if (joinSeqRef.current !== reqSeq) return;
          pendingRoomCodeRef.current = null;
          if (res?.error) {
            if (!res.transportError) {
              clearSession();
              updateGameState(null);
            }
            reportError(res.error);
          } else if (res?.state) {
            const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
            saveSession({
              roomCode: res.roomCode || res.state.code,
              playerName: myPlayer?.name || activeSession.playerName,
              avatar: myPlayer?.avatar || activeSession.avatar,
              reconnectToken: res.reconnectToken || activeSession.reconnectToken || null
            });
            updateGameState(res.state);
          }
        });
      }
    });

    s.on('disconnect', (reason) => {
      console.log('❌ Disconnected from game server:', reason);
      pendingRoomCodeRef.current = null;
      setIsConnected(false);
      if (reason === 'io server disconnect') {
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
      if (!activeCode && !pendingCode) return;
      if (activeCode && state.code !== activeCode) return;
      if (!activeCode && pendingCode !== '*' && state.code !== pendingCode) return;
      console.log('🔄 Room state updated:', state);
      updateGameState(state);
    });

    s.on('connect_error', (err) => {
      console.warn('Socket connect error:', err.message);
    });

    setSocket(s);

    return () => {
      unmounted = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWakeReconnect);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleWakeReconnect);
      }
      s.disconnect();
    };
  }, [clearSession, emitWithAck, reportError, saveSession, updateGameState]);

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

  const createRoom = useCallback((playerName, avatar, callback) => {
    if (!socket || !socket.connected) {
      const msg = 'Not connected to server — please wait a moment and try again.';
      reportError(msg);
      if (typeof callback === 'function') callback({ error: msg });
      return;
    }
    reportError(null);
    clearSession();
    const reqSeq = ++joinSeqRef.current;
    pendingRoomCodeRef.current = '*';
    emitWithAck(socket, 'create_room', { playerName, avatar }, (res) => {
      if (joinSeqRef.current !== reqSeq) return;
      pendingRoomCodeRef.current = null;
      if (res?.error) {
        reportError(res.error);
      } else if (res?.state) {
        const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
        saveSession({
          roomCode: res.roomCode || res.state.code,
          playerName: myPlayer?.name || playerName,
          avatar: myPlayer?.avatar || avatar,
          reconnectToken: res.reconnectToken || null
        });
        updateGameState(res.state);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, clearSession, emitWithAck, reportError, saveSession, updateGameState]);

  const joinRoom = useCallback((roomCode, playerName, avatar, callback) => {
    if (!socket || !socket.connected) {
      const msg = 'Not connected to server — please wait a moment and try again.';
      reportError(msg);
      if (typeof callback === 'function') callback({ error: msg });
      return;
    }
    reportError(null);
    clearSession();
    const reqSeq = ++joinSeqRef.current;
    pendingRoomCodeRef.current = String(roomCode || '').trim().toUpperCase() || null;
    emitWithAck(socket, 'join_room', { roomCode, playerName, avatar }, (res) => {
      if (joinSeqRef.current !== reqSeq) return;
      pendingRoomCodeRef.current = null;
      if (res?.error) {
        reportError(res.error);
      } else if (res?.state) {
        const myPlayer = res.state.players?.find((p) => p.id === res.state.myPlayerId);
        saveSession({
          roomCode: res.roomCode || res.state.code,
          playerName: myPlayer?.name || playerName,
          avatar: myPlayer?.avatar || avatar,
          reconnectToken: res.reconnectToken || null
        });
        updateGameState(res.state);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, clearSession, emitWithAck, reportError, saveSession, updateGameState]);

  const updateSettings = useCallback((newSettings) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    emitWithAck(socket, 'update_settings', { newSettings }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
    });
  }, [socket, emitWithAck, reportErrorIfSamePhase]);

  const startGame = useCallback((callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'start_game', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const playerReady = useCallback((callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'player_ready', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitAnswer = useCallback((answer, callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_answer', { answer }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const addCustomQuestion = useCallback((normalQuestion, imposterQuestion, callback) => {
    emitWithAck(socket, 'add_custom_question', { normalQuestion, imposterQuestion }, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const removeCustomQuestion = useCallback((questionId, callback) => {
    emitWithAck(socket, 'remove_custom_question', { questionId }, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const clearCustomQuestions = useCallback((callback) => {
    emitWithAck(socket, 'clear_custom_questions', {}, (res) => {
      if (res?.error && typeof callback !== 'function') {
        reportError(res.error);
      }
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError]);

  const nextClue = useCallback((expectedIndex, callback) => {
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
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'start_voting', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitVote = useCallback((targetIds, callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_vote', { targetIds }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const submitImposterGuess = useCallback((guessedWord, callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'submit_imposter_guess', { guessedWord }, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const skipImposterGuess = useCallback((callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'skip_imposter_guess', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const playAgain = useCallback((callback) => {
    const sentCode = gameStateRef.current?.code;
    const sentPhase = gameStateRef.current?.phase;
    reportError(null);
    emitWithAck(socket, 'play_again', {}, (res) => {
      if (res?.error) reportErrorIfSamePhase(res.error, sentCode, sentPhase);
      if (typeof callback === 'function') callback(res);
    });
  }, [socket, emitWithAck, reportError, reportErrorIfSamePhase]);

  const leaveRoom = useCallback(() => {
    joinSeqRef.current += 1;
    pendingRoomCodeRef.current = null;
    clearSession();
    stripRoomParamFromUrl();
    updateGameState(null);
    reportError(null);
    if (socket && socket.connected) {
      socket.emit('leave_room');
    }
  }, [socket, clearSession, reportError, updateGameState]);

  return (
    <SocketContext.Provider
      value={{
        socket,
        gameState,
        isConnected,
        error: errorState?.text || null,
        setError: reportError,
        createRoom,
        joinRoom,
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
