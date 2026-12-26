import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { Crown, Users, Play, Settings2, QrCode, Copy, Check, Sparkles, AlertCircle, LogOut, PenTool, Loader2, RefreshCw, X, Pencil, ChevronDown, Search } from 'lucide-react';
import KickPlayerButton, { useKickConfirm } from './KickPlayerButton';
import ErrorBoundary from './ErrorBoundary';
import PlayerAvatar, { AVATARS, AVATAR_LABELS } from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';
import { sortSelfFirst } from '../utils/playerOrder';
import { copyToClipboard } from '../utils/clipboard';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';

const loadQRCodeModal = () => import('./QRCodeModal');
const loadCustomQuestionModal = () => import('./CustomQuestionModal');
const loadAvatarCustomizerModal = () => import('./AvatarCustomizerModal');

const HINT_LEVEL_STOPS = [
  { value: 0, label: 'Off', desc: 'No clue hint — pure bluffing for the Imposter.' },
  { value: 1, label: 'Vague', desc: 'A broad vibe or loose association.' },
  { value: 2, label: 'Balanced', desc: 'A fair associative clue (recommended).' },
  { value: 3, label: 'Close', desc: 'A strong hint without revealing the word.' }
];

const DOUBLE_BLIND_LEVEL_STOPS = [
  { value: 0, label: 'Random', desc: 'Two random words from the same category for extra chaos.' },
  { value: 1, label: 'Vague', desc: 'Loosely related decoy word from the same category.' },
  { value: 2, label: 'Balanced', desc: 'Moderately related decoy word — clues partly overlap.' },
  { value: 3, label: 'Close', desc: 'Near-twin decoy word — clues overlap tightly.' }
];

function areSettingValuesEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return false;
}

function getSelectedWordIds(settings) {
  if (Array.isArray(settings?.categoryIds)) return settings.categoryIds;
  if (settings?.categoryId && settings.categoryId !== 'all' && settings.categoryId !== 'multi') {
    return [settings.categoryId];
  }
  return [];
}

function getSelectedQuestionCats(settings) {
  if (Array.isArray(settings?.questionCategoryIds)) return settings.questionCategoryIds;
  if (
    settings?.questionCategoryId &&
    settings.questionCategoryId !== 'all' &&
    settings.questionCategoryId !== 'multi'
  ) {
    return [settings.questionCategoryId];
  }
  return [];
}

function getQuestionCategoryIcon(catName) {
  if (catName === 'Custom Questions') return '⭐';
  if (catName === 'After Dark (18+)') return '🌶️';
  return null;
}

function ModalLoadingFallback({ label, closeLabel, onClose, returnFocusRef, shouldRestoreFocus }) {
  const dialogRef = useModalFocusTrap(true, onClose, returnFocusRef, { shouldRestoreFocus });
  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 [@media(max-height:500px)]:p-2 bg-slate-950/80 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-label={label}
        tabIndex={-1}
        className="w-full max-w-xs min-w-0 max-h-[92dvh] [@media(max-height:500px)]:max-h-[95dvh] overflow-y-auto bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl text-center space-y-4 focus:outline-none"
      >
        <div className="flex items-center justify-center gap-2.5 text-slate-200 min-w-0">
          <Loader2 className="w-5 h-5 animate-spin text-rose-400 flex-shrink-0" aria-hidden="true" />
          <span role="status" aria-live="polite" className="text-sm font-medium min-w-0 break-words">
            {label}...
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          className="min-w-0 max-w-full px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold inline-flex flex-wrap items-center justify-center gap-1.5 text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
        >
          <X className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">Close</span>
        </button>
      </div>
    </div>
  );
}

function ModalErrorFallback({
  titleId,
  descId,
  title,
  message,
  onRetry,
  onClose,
  returnFocusRef,
  shouldRestoreFocus
}) {
  const dialogRef = useModalFocusTrap(true, onClose, returnFocusRef, { shouldRestoreFocus });
  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 [@media(max-height:500px)]:p-2 bg-slate-950/80 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className="w-full max-w-sm min-w-0 max-h-[92dvh] [@media(max-height:500px)]:max-h-[95dvh] overflow-y-auto bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl text-center space-y-4 focus:outline-none"
      >
        <div className="flex items-start justify-between gap-2 text-left min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="hidden sm:flex w-9 h-9 flex-shrink-0 rounded-xl bg-rose-500/15 border border-rose-500/30 items-center justify-center text-rose-400">
              <AlertCircle className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 id={titleId} className="min-w-0 flex-1 text-base font-extrabold text-white leading-tight break-words">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex-shrink-0 p-1.5 sm:p-2 text-slate-400 hover:text-white rounded-full bg-slate-800/60 hover:bg-slate-800 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <p id={descId} className="text-sm text-slate-300 text-left break-words">
          {message}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onRetry}
            className="min-w-0 max-w-full px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex flex-wrap items-center justify-center gap-1.5 text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <RefreshCw className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">Retry</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-w-0 max-w-full px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            <span className="min-w-0 break-words">Close</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-w-0 max-w-full px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            <span className="min-w-0 break-words">Reload Page</span>
          </button>
        </div>
      </div>
    </div>
  );
}

const MIN_PLAYERS_BY_IMPOSTERS = { 1: 3, 2: 5, 3: 9, 4: 12 };

export default function Lobby() {
  const {
    gameState,
    isConnected,
    isRoomReady,
    suspendedSession,
    rejoinSuspendedSession,
    dismissSuspendedSession,
    createRoom,
    joinRoom,
    updateAvatar,
    updateSettings,
    startGame,
    kickPlayer,
    leaveRoom,
    error,
    errorId,
    setError
  } = useSocket();

  const [tab, setTab] = useState('join'); // 'join' | 'create'
  const [playerName, setPlayerName] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [avatar, setAvatar] = useState(AVATARS[0]);
  const [avatarCustom, setAvatarCustom] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showQR, setShowQR] = useState(false);
  const [copyStatus, setCopyStatus] = useState('idle'); // 'idle' | 'copied' | 'failed'
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showAvatarModal, setShowAvatarModal] = useState(false);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);
  const [avatarModalError, setAvatarModalError] = useState(null);
  const [QRCodeModalComp, setQRCodeModalComp] = useState(() => lazy(loadQRCodeModal));
  const [CustomQuestionModalComp, setCustomQuestionModalComp] = useState(() =>
    lazy(loadCustomQuestionModal)
  );
  const [AvatarCustomizerModalComp, setAvatarCustomizerModalComp] = useState(() =>
    lazy(loadAvatarCustomizerModal)
  );
  const [isStarting, setIsStarting] = useState(false);
  const [showQuestionCategories, setShowQuestionCategories] = useState(false);
  const [questionCategoryFilter, setQuestionCategoryFilter] = useState('');
  const [wordSelectionCleared, setWordSelectionCleared] = useState(false);
  const [questionSelectionCleared, setQuestionSelectionCleared] = useState(false);
  const [pendingSettings, setPendingSettings] = useState({});
  const [pendingSettingKeys, setPendingSettingKeys] = useState({});
  const copyTimerRef = useRef(null);
  const pendingSettingsRef = useRef({});
  const settingsSeqRef = useRef({});
  const wordSelectionClearedRef = useRef(false);
  const questionSelectionClearedRef = useRef(false);

  const setWordCleared = (val) => {
    wordSelectionClearedRef.current = val;
    setWordSelectionCleared(val);
  };

  const setQuestionCleared = (val) => {
    questionSelectionClearedRef.current = val;
    setQuestionSelectionCleared(val);
  };
  const isMountedRef = useRef(true);
  const qrTriggerRef = useRef(null);
  const customTriggerRef = useRef(null);
  const avatarTriggerRef = useRef(null);
  const showQRRef = useRef(showQR);
  showQRRef.current = showQR;
  const showCustomModalRef = useRef(showCustomModal);
  showCustomModalRef.current = showCustomModal;
  const showAvatarModalRef = useRef(showAvatarModal);
  showAvatarModalRef.current = showAvatarModal;
  const qrErrorRef = useRef(false);
  const customErrorRef = useRef(false);
  const avatarErrorRef = useRef(false);

  const handleOpenQR = (e) => {
    qrTriggerRef.current =
      e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.activeElement;
    showQRRef.current = true;
    setShowQR(true);
  };

  const handleCloseQR = () => {
    showQRRef.current = false;
    setShowQR(false);
  };

  const handleOpenCustomModal = (e) => {
    customTriggerRef.current =
      e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.activeElement;
    showCustomModalRef.current = true;
    setShowCustomModal(true);
  };

  const handleCloseCustomModal = () => {
    showCustomModalRef.current = false;
    setShowCustomModal(false);
  };

  const handleOpenAvatarModal = (e) => {
    avatarTriggerRef.current =
      e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.activeElement;
    setAvatarModalError(null);
    showAvatarModalRef.current = true;
    setShowAvatarModal(true);
  };

  const handleCloseAvatarModal = () => {
    setAvatarModalError(null);
    showAvatarModalRef.current = false;
    setShowAvatarModal(false);
  };

  const handleRetryQR = () => {
    qrErrorRef.current = false;
    setQRCodeModalComp(() => lazy(loadQRCodeModal));
  };

  const handleRetryCustomModal = () => {
    customErrorRef.current = false;
    setCustomQuestionModalComp(() => lazy(loadCustomQuestionModal));
  };

  const handleRetryAvatarModal = () => {
    avatarErrorRef.current = false;
    setAvatarCustomizerModalComp(() => lazy(loadAvatarCustomizerModal));
  };
  const { confirmKickId, kickingIds, handleKickClick } = useKickConfirm({
    players: gameState?.players,
    isHost: Boolean(gameState?.isHost),
    isRoomReady,
    error,
    errorId,
    kickPlayer
  });

  // Check URL query parameters for ?room=ABCD (and resync on bfcache restore)
  useEffect(() => {
    const syncRoomParam = () => {
      const params = new URLSearchParams(window.location.search);
      const codeParam = params.get('room');
      if (codeParam) {
        const sanitized = codeParam.trim().slice(0, 4).toUpperCase();
        if (sanitized) {
          setRoomCode(sanitized);
          setTab('join');
        }
      }
    };
    syncRoomParam();
    const handlePageShow = (e) => {
      if (e?.persisted) syncRoomParam();
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    if (!isConnected || error || gameState) {
      setIsSubmitting(false);
    }
    if (!isRoomReady || error || !gameState || gameState.phase !== 'lobby') {
      setIsStarting(false);
    }
  }, [isConnected, isRoomReady, error, errorId, gameState]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setShowQR(false);
    setShowCustomModal(false);
    setShowAvatarModal(false);
    setIsSavingAvatar(false);
    setAvatarModalError(null);
    if (qrErrorRef.current) {
      qrErrorRef.current = false;
      setQRCodeModalComp(() => lazy(loadQRCodeModal));
    }
    if (customErrorRef.current) {
      customErrorRef.current = false;
      setCustomQuestionModalComp(() => lazy(loadCustomQuestionModal));
    }
    if (avatarErrorRef.current) {
      avatarErrorRef.current = false;
      setAvatarCustomizerModalComp(() => lazy(loadAvatarCustomizerModal));
    }
    setCopyStatus('idle');
    pendingSettingsRef.current = {};
    settingsSeqRef.current = {};
    setPendingSettings({});
    setPendingSettingKeys({});
    setShowQuestionCategories(false);
    setQuestionCategoryFilter('');
    setWordCleared(false);
    setQuestionCleared(false);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [gameState?.code]);

  useEffect(() => {
    if (!isRoomReady) {
      setIsSavingAvatar(false);
    }
  }, [isRoomReady]);

  useEffect(() => {
    if (!isRoomReady || !gameState?.isHost) {
      pendingSettingsRef.current = {};
      settingsSeqRef.current = {};
      setPendingSettings({});
      setPendingSettingKeys({});
      setWordCleared(false);
      setQuestionCleared(false);
    }
  }, [isRoomReady, gameState?.isHost]);

  // Clear optimistic setting overrides once authoritative gameState.settings catches up
  useEffect(() => {
    const authSettings = gameState?.settings;
    if (!authSettings) return;
    const current = pendingSettingsRef.current;
    const keys = Object.keys(current);
    if (keys.length === 0) return;
    let changed = false;
    const next = { ...current };
    for (const key of keys) {
      if (areSettingValuesEqual(authSettings[key], current[key])) {
        delete next[key];
        changed = true;
      }
    }
    if (changed) {
      pendingSettingsRef.current = next;
      setPendingSettings(next);
    }
  }, [gameState?.settings]);

  useEffect(() => {
    if (gameState?.settings?.gameMode !== 'questions') {
      setShowCustomModal(false);
      setShowQuestionCategories(false);
      setQuestionCategoryFilter('');
      setQuestionCleared(false);
      if (customErrorRef.current) {
        customErrorRef.current = false;
        setCustomQuestionModalComp(() => lazy(loadCustomQuestionModal));
      }
    } else {
      setWordCleared(false);
    }
  }, [gameState?.settings?.gameMode]);

  const handleTabSwitch = (nextTab) => {
    setTab(nextTab);
    setError(null);
  };

  const handleCreate = (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!playerName.trim()) {
      setError('Please enter a nickname!');
      return;
    }
    if (!isConnected) {
      setError('Not connected to server — please wait a moment and try again.');
      return;
    }
    setIsSubmitting(true);
    createRoom(playerName.trim(), avatar, avatarCustom, () => {
      setIsSubmitting(false);
    });
  };

  const handleJoin = (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!playerName.trim()) {
      setError('Please enter a nickname!');
      return;
    }
    if (roomCode.trim().length < 4) {
      setError('Please enter a valid 4-letter room code!');
      return;
    }
    if (!isConnected) {
      setError('Not connected to server — please wait a moment and try again.');
      return;
    }
    setIsSubmitting(true);
    joinRoom(roomCode.trim().toUpperCase(), playerName.trim(), avatar, avatarCustom, () => {
      setIsSubmitting(false);
    });
  };

  const handleSavePreJoinAvatar = (nextAvatar, nextCustom) => {
    setAvatar(nextAvatar);
    setAvatarCustom(nextCustom);
    handleCloseAvatarModal();
  };

  const handleSaveLobbyAvatar = (nextAvatar, nextCustom) => {
    if (isSavingAvatar) return;
    if (!isRoomReady) {
      setAvatarModalError('Reconnecting to room — please wait until connected to save your avatar.');
      return;
    }
    setAvatarModalError(null);
    setIsSavingAvatar(true);
    updateAvatar(nextAvatar, nextCustom, (res) => {
      if (!isMountedRef.current) return;
      setIsSavingAvatar(false);
      if (res?.error) {
        setAvatarModalError(res.error);
        return;
      }
      setAvatar(res?.avatar || nextAvatar);
      setAvatarCustom(res?.avatarCustom ?? null);
      handleCloseAvatarModal();
    });
  };

  const renderAvatarCustomizerModal = (
    initialAvatarVal,
    initialCustomVal,
    onSaveHandler,
    saveDisabled = false
  ) => {
    if (!showAvatarModal) return null;
    return (
      <ErrorBoundary
        onError={() => { avatarErrorRef.current = true; }}
        onReset={handleRetryAvatarModal}
        fallback={({ resetErrorBoundary }) => (
          <ModalErrorFallback
            titleId="avatar-customizer-error-title"
            descId="avatar-customizer-error-desc"
            title="Couldn't load avatar customizer"
            message="Check your connection and try again, or reload the page."
            onRetry={resetErrorBoundary}
            onClose={() => {
              handleRetryAvatarModal();
              handleCloseAvatarModal();
            }}
            returnFocusRef={avatarTriggerRef}
            shouldRestoreFocus={() => !showAvatarModalRef.current}
          />
        )}
      >
        <Suspense
          fallback={
            <ModalLoadingFallback
              label="Loading avatar customizer"
              closeLabel="Close avatar customizer"
              onClose={handleCloseAvatarModal}
              returnFocusRef={avatarTriggerRef}
              shouldRestoreFocus={() => !showAvatarModalRef.current}
            />
          }
        >
          <AvatarCustomizerModalComp
            isOpen={showAvatarModal}
            onClose={handleCloseAvatarModal}
            onSave={onSaveHandler}
            initialAvatar={initialAvatarVal}
            initialCustom={initialCustomVal}
            isSaving={isSavingAvatar}
            saveDisabled={saveDisabled}
            error={avatarModalError}
            returnFocusRef={avatarTriggerRef}
          />
        </Suspense>
      </ErrorBoundary>
    );
  };

  const handleCopyCode = async () => {
    if (!gameState?.code) return;
    const ok = await copyToClipboard(gameState.code);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    setCopyStatus(ok ? 'copied' : 'failed');
    if (!ok) {
      setError('Could not copy room code — please copy it manually.');
    }
    copyTimerRef.current = setTimeout(() => {
      setCopyStatus('idle');
      copyTimerRef.current = null;
    }, ok ? 2000 : 2500);
  };

  const handleStartGame = () => {
    if (!canStart || !isRoomReady || isStarting) return;
    setIsStarting(true);
    startGame(() => {
      setIsStarting(false);
    });
  };

  const handleUpdateSetting = (patch) => {
    if (!isRoomReady || !gameState?.settings) return;
    const currentEffective = { ...gameState.settings, ...pendingSettingsRef.current };
    const filtered = {};
    for (const [key, value] of Object.entries(patch)) {
      if (!areSettingValuesEqual(currentEffective[key], value)) {
        filtered[key] = value;
      }
    }
    const keys = Object.keys(filtered);
    if (keys.length === 0) return;

    const seqs = {};
    const nextPending = { ...pendingSettingsRef.current };
    const nextInFlight = {};
    for (const key of keys) {
      const nextSeq = (settingsSeqRef.current[key] || 0) + 1;
      settingsSeqRef.current[key] = nextSeq;
      seqs[key] = nextSeq;
      nextPending[key] = filtered[key];
      nextInFlight[key] = true;
    }
    pendingSettingsRef.current = nextPending;
    setPendingSettings(nextPending);
    setPendingSettingKeys((prev) => ({ ...prev, ...nextInFlight }));

    updateSettings(filtered, (res) => {
      if (!isMountedRef.current) return;
      const latestPending = { ...pendingSettingsRef.current };
      let pendingChanged = false;
      const finishedKeys = {};
      for (const key of keys) {
        if (settingsSeqRef.current[key] !== seqs[key]) continue;
        finishedKeys[key] = false;
        if (res?.error) {
          delete latestPending[key];
          pendingChanged = true;
        }
      }
      if (pendingChanged) {
        pendingSettingsRef.current = latestPending;
        setPendingSettings(latestPending);
      }
      if (Object.keys(finishedKeys).length > 0) {
        setPendingSettingKeys((prev) => {
          const updated = { ...prev };
          for (const key of Object.keys(finishedKeys)) {
            delete updated[key];
          }
          return updated;
        });
      }
    });
  };

  // If not inside a room, show Join/Create screens
  if (!gameState) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-4">
        {/* Game Title */}
        <div className="text-center mb-5 sm:mb-6">
          <div
            aria-hidden="true"
            className="inline-flex items-center justify-center w-16 h-16 sm:w-20 sm:h-20 rounded-3xl bg-rose-500/10 border border-rose-500/20 mb-3 shadow-xl text-4xl animate-float"
          >
            🕵️‍♂️
          </div>
          <h1 className="max-w-full break-words leading-tight text-[clamp(1.25rem,11vw,2.25rem)] sm:text-5xl font-extrabold tracking-tight bg-gradient-to-r from-rose-400 via-pink-400 to-amber-400 bg-clip-text text-transparent focus:outline-none">
            THE IMPOSTER
          </h1>
          <p className="text-slate-400 text-sm sm:text-base mt-2 font-medium">
            Find the imposter among your friends — or bluff your way to victory!
          </p>
        </div>

        {/* Active session switch notice */}
        {suspendedSession && (
          <div
            role="status"
            className="w-full max-w-md mb-4 p-3.5 bg-amber-500/10 border border-amber-500/40 rounded-2xl flex flex-col gap-2.5 text-amber-100 shadow-lg"
          >
            <p className="text-xs sm:text-sm leading-snug">
              Active session in{' '}
              <strong className="font-mono tracking-wider text-amber-300">
                {suspendedSession.roomCode}
              </strong>
              {roomCode
                ? ` — rejoin it, or enter ${roomCode} to switch.`
                : ' — rejoin it, or join/create a room to switch.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!isConnected}
                onClick={rejoinSuspendedSession}
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-bold text-xs transition"
              >
                Rejoin {suspendedSession.roomCode}
              </button>
              <button
                type="button"
                onClick={dismissSuspendedSession}
                className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white font-semibold text-xs transition"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Auth / Entry Card */}
        <div className="w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl backdrop-blur-xl">
          {/* Tab Switcher */}
          <div
            role="tablist"
            aria-label="Join or host a game"
            className="flex flex-wrap gap-1.5 p-1.5 bg-slate-950 rounded-2xl mb-5 border border-slate-800/80"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'join'}
              onClick={() => handleTabSwitch('join')}
              className={`flex-1 min-w-[min(100%,6rem)] max-w-full px-2.5 py-2.5 font-bold text-sm rounded-xl text-center whitespace-normal break-words leading-tight transition ${
                tab === 'join'
                  ? 'bg-rose-600 text-white shadow-lg shadow-rose-500/25'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Join Game
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'create'}
              onClick={() => handleTabSwitch('create')}
              className={`flex-1 min-w-[min(100%,6rem)] max-w-full px-2.5 py-2.5 font-bold text-sm rounded-xl text-center whitespace-normal break-words leading-tight transition ${
                tab === 'create'
                  ? 'bg-rose-600 text-white shadow-lg shadow-rose-500/25'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Host Game
            </button>
          </div>

          {/* Form */}
          <form noValidate onSubmit={tab === 'join' ? handleJoin : handleCreate} className="space-y-4">
            {/* Player Name */}
            <div>
              <label htmlFor="lobby-player-name" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                Your Nickname
              </label>
              <input
                id="lobby-player-name"
                type="text"
                required
                maxLength={15}
                placeholder="Enter your name"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                className="w-full px-4 py-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl text-white placeholder-slate-400 focus:outline-none focus:border-rose-400 focus:ring-2 focus:ring-indigo-400 transition text-base"
              />
            </div>

            {/* Avatar Picker & Customizer */}
            <div className="space-y-2.5">
              <span id="lobby-avatar-label" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Choose Avatar
              </span>
              <div className="flex items-center gap-3.5 p-2.5 bg-slate-950/60 rounded-2xl border border-slate-800/80">
                <button
                  type="button"
                  onClick={handleOpenAvatarModal}
                  aria-label="Customize avatar"
                  title="Customize avatar"
                  className="relative p-1.5 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-indigo-400/60 flex-shrink-0 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  <PlayerAvatar avatar={avatar} avatarCustom={avatarCustom} size="lg" />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-1.5 -right-1.5 w-6 h-6 rounded-full bg-indigo-500 border-2 border-slate-950 text-white flex items-center justify-center shadow-md"
                  >
                    <Pencil className="w-3 h-3" />
                  </span>
                </button>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs font-bold text-white break-words">
                    {AVATAR_LABELS[avatar] || 'Avatar'}
                    {avatarCustom?.hat ? ' · With Accessory' : ''}
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug">
                    {avatarCustom?.drawing
                      ? 'Custom drawing applied · Tap icon to edit.'
                      : 'Tap icon to add hats or draw on your emoji.'}
                  </p>
                </div>
              </div>
              <div
                role="group"
                aria-labelledby="lobby-avatar-label"
                className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1.5 p-2 bg-slate-950/60 rounded-2xl border border-slate-800/80"
              >
                {AVATARS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`Select ${AVATAR_LABELS[emoji] || emoji} avatar`}
                    aria-pressed={avatar === emoji}
                    onClick={() => setAvatar(emoji)}
                    className={`h-10 flex items-center justify-center text-2xl rounded-xl transition ${
                      avatar === emoji
                        ? 'bg-rose-500/20 border border-rose-500/50 scale-105 shadow-sm'
                        : 'hover:bg-slate-800/60'
                    }`}
                  >
                    <span aria-hidden="true">{emoji}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Room Code (at bottom of Join form) */}
            {tab === 'join' && (
              <div>
                <label htmlFor="lobby-room-code" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                  4-Letter Room Code
                </label>
                <input
                  id="lobby-room-code"
                  type="text"
                  required
                  maxLength={4}
                  placeholder="e.g. GAME"
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                  className="w-full px-2 sm:px-4 py-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl text-white text-center font-mono font-bold tracking-widest text-[clamp(1.125rem,7.5vw,1.5rem)] placeholder-slate-400 focus:outline-none focus:border-rose-400 focus:ring-2 focus:ring-indigo-400 transition uppercase"
                />
              </div>
            )}

            {/* Error Banner */}
            {error && (
              <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-3.5 bg-rose-500/10 border border-rose-500/20 rounded-2xl text-rose-300 text-sm">
                <AlertCircle className="w-5 h-5 flex-shrink-0" />
                <span className="min-w-0 max-w-full break-words">{error}</span>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={!isConnected || isSubmitting}
              className={`w-full px-3 sm:px-4 py-4 rounded-2xl font-bold text-base shadow-lg transition flex flex-wrap items-center justify-center gap-2 text-center leading-tight ${
                !isConnected || isSubmitting
                  ? 'bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700/50 shadow-none'
                  : 'bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 text-white shadow-rose-500/25 active:scale-[0.99]'
              }`}
            >
              <Sparkles className="w-5 h-5 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">
                {!isConnected
                  ? 'Connecting...'
                  : isSubmitting
                  ? tab === 'join'
                    ? 'Joining...'
                    : 'Creating...'
                  : tab === 'join'
                  ? 'Enter Room'
                  : 'Create Room'}
              </span>
            </button>
          </form>
        </div>
        <ScrollFadeBar variant="fixed" />
        {renderAvatarCustomizerModal(avatar, avatarCustom, handleSavePreJoinAvatar)}
      </div>
    );
  }

  // Inside Room Lobby
  const isHost = gameState.isHost;
  const effectiveSettings = isHost
    ? { ...gameState.settings, ...pendingSettings }
    : gameState.settings;
  const effectiveGameMode = effectiveSettings.gameMode || 'classic';
  const effectiveHintLevel = Number.isInteger(effectiveSettings.imposterHintLevel)
    ? effectiveSettings.imposterHintLevel
    : 2;
  const isDoubleBlind = Boolean(effectiveSettings.doubleBlind);
  const sliderStops = isDoubleBlind ? DOUBLE_BLIND_LEVEL_STOPS : HINT_LEVEL_STOPS;
  const activeHintStop =
    sliderStops.find((stop) => stop.value === effectiveHintLevel) || sliderStops[2];
  const minPlayers = MIN_PLAYERS_BY_IMPOSTERS[effectiveSettings.imposterCount] || 3;
  const activePlayers = gameState.players.filter((p) => !p.hasLeft);
  const sortedPlayers = sortSelfFirst(activePlayers, (p) => p.id, gameState.myPlayerId);
  const myPlayer = gameState.players.find((p) => p.id === gameState.myPlayerId);
  const hasSelectedCategoryForMode =
    effectiveGameMode === 'questions' ? !questionSelectionCleared : !wordSelectionCleared;
  const canStart = activePlayers.length >= minPlayers && hasSelectedCategoryForMode;
  const wordCategories = gameState.categories || [];
  const questionCategories = gameState.questionCategories || [];
  const nonAdultQuestionCats = questionCategories.filter((c) => c !== 'After Dark (18+)');
  const selectedWordIds = getSelectedWordIds(effectiveSettings);
  const selectedWordIdSet = new Set(selectedWordIds);
  const isAllWordsSelected = !wordSelectionCleared && selectedWordIds.length === 0;
  const checkedWordIdSet = wordSelectionCleared
    ? new Set()
    : isAllWordsSelected
    ? new Set(wordCategories.map((c) => c.id))
    : selectedWordIdSet;
  const checkedWordCount = checkedWordIdSet.size;

  const selectedQuestionCats = getSelectedQuestionCats(effectiveSettings);
  const selectedQuestionCatSet = new Set(selectedQuestionCats);
  const isAllQuestionsSelected = !questionSelectionCleared && selectedQuestionCats.length === 0;
  const checkedQuestionCatSet = questionSelectionCleared
    ? new Set()
    : isAllQuestionsSelected
    ? new Set(
        effectiveSettings.includeAdultQuestions ? questionCategories : nonAdultQuestionCats
      )
    : selectedQuestionCatSet;
  const checkedQuestionCount = checkedQuestionCatSet.size;

  const filteredQuestionCategories = questionCategoryFilter.trim()
    ? questionCategories.filter((catName) =>
        catName.toLowerCase().includes(questionCategoryFilter.trim().toLowerCase())
      )
    : questionCategories;

  const handleToggleWordCategory = (catId) => {
    if (!isRoomReady || wordCategories.length === 0) return;
    const latestEffective = { ...gameState.settings, ...pendingSettingsRef.current };
    const latestIds = getSelectedWordIds(latestEffective);
    const currentSet = wordSelectionClearedRef.current
      ? new Set()
      : latestIds.length === 0
      ? new Set(wordCategories.map((c) => c.id))
      : new Set(latestIds);
    if (currentSet.has(catId)) currentSet.delete(catId);
    else currentSet.add(catId);
    const ordered = wordCategories.map((c) => c.id).filter((id) => currentSet.has(id));
    if (ordered.length === 0) {
      setWordCleared(true);
      return;
    }
    setWordCleared(false);
    const nextIds = ordered.length === wordCategories.length ? [] : ordered;
    handleUpdateSetting({ categoryIds: nextIds });
  };

  const handleSelectAllWordCategories = () => {
    if (!isRoomReady) return;
    setWordCleared(false);
    handleUpdateSetting({ categoryIds: [] });
  };

  const handleClearWordCategories = () => {
    if (!isRoomReady) return;
    setWordCleared(true);
  };

  const handleToggleQuestionCategory = (catName) => {
    if (!isRoomReady || questionCategories.length === 0) return;
    const latestEffective = { ...gameState.settings, ...pendingSettingsRef.current };
    const latestCats = getSelectedQuestionCats(latestEffective);
    const currentSet = questionSelectionClearedRef.current
      ? new Set()
      : latestCats.length === 0
      ? new Set(
          latestEffective.includeAdultQuestions ? questionCategories : nonAdultQuestionCats
        )
      : new Set(latestCats);
    if (currentSet.has(catName)) currentSet.delete(catName);
    else currentSet.add(catName);
    const ordered = questionCategories.filter((name) => currentSet.has(name));
    if (ordered.length === 0) {
      setQuestionCleared(true);
      return;
    }
    setQuestionCleared(false);
    if (ordered.length === questionCategories.length) {
      handleUpdateSetting({ questionCategoryIds: [], includeAdultQuestions: true });
    } else if (
      ordered.length === nonAdultQuestionCats.length &&
      !currentSet.has('After Dark (18+)')
    ) {
      handleUpdateSetting({ questionCategoryIds: [], includeAdultQuestions: false });
    } else {
      handleUpdateSetting({ questionCategoryIds: ordered });
    }
  };

  const handleSelectAllQuestionCategories = () => {
    if (!isRoomReady) return;
    setQuestionCleared(false);
    handleUpdateSetting({ questionCategoryIds: [] });
  };

  const handleClearQuestionCategories = () => {
    if (!isRoomReady) return;
    setQuestionCleared(true);
  };

  const formatQuestionSummary = (names, includeAdult) => {
    if (names.length === 0) {
      return includeAdult ? 'All Topics (incl. 18+)' : 'All Topics';
    }
    if (names.length <= 2) return names.join(', ');
    if (names.length <= 4) return `${names.slice(0, 2).join(', ')} +${names.length - 2} more`;
    return `${names.length} of ${questionCategories.length} topics`;
  };

  const guestSelectedWordIds = getSelectedWordIds(gameState.settings);
  const guestSelectedWordCats = guestSelectedWordIds
    .map((id) => wordCategories.find((c) => c.id === id))
    .filter(Boolean);
  const guestSelectedQuestionCats = getSelectedQuestionCats(gameState.settings);

  return (
    <div className="max-w-2xl mx-auto w-full p-4 sm:p-6 flex-1 flex flex-col justify-between">
      <div>
        {/* Top Bar: Room Code & Quick Actions */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 mb-6 shadow-xl relative overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Room Code
              </span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-1">
                <h1 tabIndex={-1} className="text-3xl min-[360px]:text-4xl sm:text-5xl font-black font-mono tracking-wider text-white break-words focus:outline-none">
                  {gameState.code}
                </h1>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <span className="sr-only" role="status" aria-live="polite">
                    {copyStatus === 'copied' ? 'Room code copied to clipboard.' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    title={copyStatus === 'failed' ? 'Copy failed' : 'Copy Code'}
                    aria-label={
                      copyStatus === 'copied'
                        ? 'Room code copied'
                        : copyStatus === 'failed'
                        ? 'Failed to copy room code'
                        : 'Copy room code'
                    }
                    className={`p-2.5 rounded-xl border transition ${
                      copyStatus === 'failed'
                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border-slate-700'
                    }`}
                  >
                    {copyStatus === 'copied' ? (
                      <Check className="w-5 h-5 text-emerald-400" />
                    ) : copyStatus === 'failed' ? (
                      <AlertCircle className="w-5 h-5 text-rose-400" />
                    ) : (
                      <Copy className="w-5 h-5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenQR}
                    title="Show QR Code"
                    aria-label="Show QR code"
                    className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition"
                  >
                    <QrCode className="w-5 h-5 text-rose-400" />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 pt-3 sm:pt-0 border-t sm:border-t-0 border-slate-800">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-800/80 border border-slate-700/60 text-sm text-slate-300 max-w-full">
                <Users className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span className="font-semibold min-w-0 break-words">
                  {activePlayers.length} {activePlayers.length === 1 ? 'Player' : 'Players'}
                </span>
              </div>
              <button
                type="button"
                onClick={leaveRoom}
                className="p-2 rounded-xl text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
                title="Leave Room"
                aria-label="Leave room"
              >
                <LogOut className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>

        {/* Host Game Settings */}
        {isHost ? (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 mb-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-slate-300">
              <Settings2 className="w-5 h-5 text-rose-400 flex-shrink-0" />
              <h2 className="font-bold text-base">Game Settings (Host)</h2>
            </div>

            {/* Game Mode Selector */}
            <div>
              <span id="lobby-game-mode-label" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                Game Mode
              </span>
              <div role="group" aria-labelledby="lobby-game-mode-label" className="flex flex-wrap gap-2 bg-slate-950 p-1.5 rounded-2xl border border-slate-800">
                <button
                  type="button"
                  aria-pressed={effectiveGameMode === 'classic'}
                  disabled={!isRoomReady}
                  onClick={() => handleUpdateSetting({ gameMode: 'classic' })}
                  className={`flex-auto min-w-0 max-w-full py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm flex flex-wrap items-center justify-center gap-1.5 text-center whitespace-normal break-words leading-tight transition disabled:opacity-50 disabled:cursor-not-allowed ${
                    effectiveGameMode === 'classic'
                      ? 'bg-rose-600 text-white shadow-md shadow-rose-500/25'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <span aria-hidden="true" className="flex-shrink-0">🕵️</span>
                  <span className="min-w-0 max-w-full break-words">Classic Word</span>
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveGameMode === 'questions'}
                  disabled={!isRoomReady}
                  onClick={() => handleUpdateSetting({ gameMode: 'questions' })}
                  className={`flex-auto min-w-0 max-w-full py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm flex flex-wrap items-center justify-center gap-1.5 text-center whitespace-normal break-words leading-tight transition disabled:opacity-50 disabled:cursor-not-allowed ${
                    effectiveGameMode === 'questions'
                      ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/25'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span aria-hidden="true" className="flex-shrink-0">❓</span>
                  <span className="min-w-0 max-w-full break-words">Question Imposter</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5 px-1">
                {effectiveGameMode === 'questions' ? (
                  effectiveSettings.doubleBlind ? (
                    <>
                      <span aria-hidden="true">🙈</span> Everyone answers their secret question. Roles and the majority question stay hidden during discussion!
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true">❓</span> Everyone answers their secret question. Imposter gets a slightly different question. Then debate who gave the odd answer!
                    </>
                  )
                ) : effectiveSettings.doubleBlind ? (
                  <>
                    <span aria-hidden="true">🙈</span> Everyone gets a secret word — Imposters get a decoy word and don&apos;t know they&apos;re the Imposter!
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">🕵️</span> Innocents see the secret word. Imposter bluffs without knowing it!
                  </>
                )}
              </p>
            </div>

            {/* Double Blind Modifier Toggle */}
            <div className="pt-3 border-t border-slate-800/80 space-y-3">
              <label
                htmlFor="lobby-double-blind"
                className={`flex items-center justify-between gap-3 ${
                  !isRoomReady || pendingSettingKeys.doubleBlind
                    ? 'opacity-50 cursor-not-allowed'
                    : 'cursor-pointer'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-bold text-slate-200 block">
                    <span aria-hidden="true">🙈</span> Double Blind Mode
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {effectiveGameMode === 'questions'
                      ? "Hide roles & the majority question during discussion so nobody knows who's the Imposter!"
                      : "Imposters get a decoy word and don't know they're the Imposter!"}
                  </span>
                </div>
                <input
                  id="lobby-double-blind"
                  type="checkbox"
                  disabled={!isRoomReady || Boolean(pendingSettingKeys.doubleBlind)}
                  checked={Boolean(effectiveSettings.doubleBlind)}
                  onChange={(e) =>
                    handleUpdateSetting({ doubleBlind: e.target.checked })
                  }
                  className="w-5 h-5 flex-shrink-0 accent-violet-500 rounded cursor-pointer disabled:cursor-not-allowed"
                />
              </label>

              {effectiveGameMode === 'classic' && (
                <div className="pt-2 border-t border-slate-800/70 space-y-2 @container">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="lobby-imposter-hint"
                      className="text-xs font-semibold text-slate-300 uppercase tracking-wider"
                    >
                      <span aria-hidden="true">{isDoubleBlind ? '🎯' : '💡'}</span>{' '}
                      {isDoubleBlind ? 'Decoy Word Closeness' : 'Imposter Clue Hint'}
                    </label>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${
                        isDoubleBlind
                          ? 'bg-violet-500/15 border-violet-400/40 text-violet-200'
                          : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                      }`}
                    >
                      {activeHintStop.label}
                    </span>
                  </div>
                  <input
                    id="lobby-imposter-hint"
                    type="range"
                    min={0}
                    max={3}
                    step={1}
                    aria-valuetext={activeHintStop.label}
                    disabled={!isRoomReady}
                    value={effectiveHintLevel}
                    onChange={(e) =>
                      handleUpdateSetting({ imposterHintLevel: Number(e.target.value) })
                    }
                    className={`w-full cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      isDoubleBlind ? 'accent-violet-400' : 'accent-amber-400'
                    }`}
                  />
                  <div
                    className="grid grid-cols-1 @min-[140px]:grid-cols-2 @min-[284px]:grid-cols-4 gap-[4px]"
                    role="group"
                    aria-label={isDoubleBlind ? 'Decoy word closeness' : 'Imposter hint strength'}
                  >
                    {sliderStops.map((stop) => (
                      <button
                        key={stop.value}
                        type="button"
                        aria-pressed={effectiveHintLevel === stop.value}
                        disabled={!isRoomReady}
                        onClick={() => handleUpdateSetting({ imposterHintLevel: stop.value })}
                        className={`min-w-0 py-1 px-[4px] rounded-lg text-[11px] font-bold text-center break-words transition disabled:opacity-50 disabled:cursor-not-allowed ${
                          effectiveHintLevel === stop.value
                            ? isDoubleBlind
                              ? 'bg-violet-500/20 text-violet-200 border border-violet-400/50'
                              : 'bg-amber-500/20 text-amber-200 border border-amber-400/50'
                            : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/60'
                        }`}
                      >
                        {stop.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-400 px-0.5">{activeHintStop.desc}</p>
                </div>
              )}
            </div>

            <div className="space-y-4 pt-1 border-t border-slate-800/80">
              {/* Number of Imposters (1 to 4) */}
              <div>
                <span id="lobby-imposters-label" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                  Imposters
                </span>
                <div role="group" aria-labelledby="lobby-imposters-label" className="grid grid-cols-4 gap-1.5 bg-slate-950 p-1.5 rounded-2xl border border-slate-800">
                  {[1, 2, 3, 4].map((count) => (
                    <button
                      key={count}
                      type="button"
                      aria-label={`${count} imposter${count > 1 ? 's' : ''}`}
                      aria-pressed={effectiveSettings.imposterCount === count}
                      disabled={!isRoomReady}
                      onClick={() => handleUpdateSetting({ imposterCount: count })}
                      className={`min-h-[40px] py-2 rounded-xl font-bold text-sm transition disabled:opacity-50 disabled:cursor-not-allowed ${
                        effectiveSettings.imposterCount === count
                          ? effectiveGameMode === 'questions' ? 'bg-indigo-600 text-white shadow-md' : 'bg-rose-600 text-white shadow-md'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {count}
                    </button>
                  ))}
                </div>
                {effectiveSettings.imposterCount > 1 && (
                  <p className="text-xs text-amber-400/90 mt-1.5 flex items-center gap-1 font-medium">
                    <span><span aria-hidden="true">⚠️</span> Requires at least {minPlayers} players</span>
                  </p>
                )}
              </div>

              {/* Multi-Select Categories */}
              <div className="pt-3 border-t border-slate-800/80 @container">
                {effectiveGameMode === 'questions' ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                        Question Categories
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${
                          questionSelectionCleared
                            ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                            : 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200'
                        }`}
                      >
                        {questionSelectionCleared
                          ? `0 of ${questionCategories.length} selected`
                          : isAllQuestionsSelected
                          ? `All (${checkedQuestionCount})`
                          : `${selectedQuestionCats.length} of ${questionCategories.length} selected`}
                      </span>
                    </div>

                    <button
                      id="lobby-question-categories-toggle"
                      type="button"
                      aria-expanded={showQuestionCategories}
                      aria-controls="lobby-question-categories-panel"
                      disabled={!isRoomReady}
                      onClick={() => setShowQuestionCategories((open) => !open)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-950 hover:bg-slate-900 border border-slate-800 rounded-2xl text-left flex items-center justify-between gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                    >
                      <span className="min-w-0 flex-1 text-sm font-semibold text-white break-words">
                        {questionSelectionCleared ? (
                          <span className="text-amber-200">No topics selected</span>
                        ) : (
                          <>
                            {isAllQuestionsSelected && (
                              <span aria-hidden="true" className="mr-1.5">🎲</span>
                            )}
                            {formatQuestionSummary(
                              selectedQuestionCats,
                              Boolean(effectiveSettings.includeAdultQuestions)
                            )}
                          </>
                        )}
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className={`w-4 h-4 flex-shrink-0 text-slate-400 transition-transform ${
                          showQuestionCategories ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {questionSelectionCleared && (
                      <p role="alert" className="text-[11px] text-amber-300 px-0.5 font-medium">
                        Select at least 1 topic (or tap All Topics) to start.
                      </p>
                    )}

                    {!questionSelectionCleared && selectedQuestionCats.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(selectedQuestionCats.length > 6
                          ? selectedQuestionCats.slice(0, 4)
                          : selectedQuestionCats
                        ).map((catName) => {
                          const icon = getQuestionCategoryIcon(catName);
                          return (
                            <span
                              key={catName}
                              className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/40 text-indigo-100 text-xs font-semibold max-w-full min-w-0"
                            >
                              <span className="min-w-0 break-words">
                                {icon && <span aria-hidden="true" className="mr-1">{icon}</span>}
                                {catName}
                              </span>
                              <button
                                type="button"
                                disabled={!isRoomReady}
                                aria-label={`Remove ${catName} category`}
                                onClick={() => handleToggleQuestionCategory(catName)}
                                className="p-0.5 rounded-full hover:bg-indigo-400/30 text-indigo-200 hover:text-white flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          );
                        })}
                        {selectedQuestionCats.length > 6 && (
                          <span className="px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700 text-slate-300 text-xs font-semibold">
                            +{selectedQuestionCats.length - 4} more
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={!isRoomReady}
                          onClick={handleSelectAllQuestionCategories}
                          className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold transition disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                        >
                          Select All
                        </button>
                      </div>
                    )}

                    {showQuestionCategories && (
                      <div
                        id="lobby-question-categories-panel"
                        className="p-3 bg-slate-950 border border-slate-800 rounded-2xl space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            aria-pressed={isAllQuestionsSelected}
                            disabled={!isRoomReady}
                            onClick={handleSelectAllQuestionCategories}
                            className={`px-3 py-1.5 min-h-[38px] rounded-xl text-xs font-bold border transition disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                              isAllQuestionsSelected
                                ? 'bg-indigo-600/25 border-indigo-400 text-indigo-100'
                                : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800'
                            }`}
                          >
                            <span aria-hidden="true" className="mr-1">🎲</span>All Topics
                          </button>
                          <button
                            type="button"
                            disabled={!isRoomReady || checkedQuestionCount === 0}
                            onClick={handleClearQuestionCategories}
                            className="px-3 py-1.5 min-h-[38px] rounded-xl text-xs font-bold border bg-slate-900 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800 transition disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                          >
                            Clear
                          </button>
                          <search className="relative flex-1 min-w-[9rem]">
                            <Search
                              aria-hidden="true"
                              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                            />
                            <input
                              type="search"
                              aria-label="Filter question categories"
                              placeholder="Filter topics..."
                              value={questionCategoryFilter}
                              onChange={(e) => setQuestionCategoryFilter(e.target.value)}
                              className="w-full min-h-[38px] pl-9 pr-8 py-1.5 bg-slate-900 border border-slate-800 rounded-xl text-white placeholder-slate-400 text-base sm:text-sm focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-400"
                            />
                            {questionCategoryFilter && (
                              <button
                                type="button"
                                aria-label="Clear topic filter"
                                onClick={() => setQuestionCategoryFilter('')}
                                className="p-1 rounded-full text-slate-400 hover:text-white absolute right-1.5 top-1/2 -translate-y-1/2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </search>
                        </div>

                        <fieldset className="max-h-60 overflow-y-auto pr-1 min-w-0">
                          <legend className="sr-only">Question Categories</legend>
                          {filteredQuestionCategories.length === 0 ? (
                            <p className="text-xs text-slate-400 text-center py-4">
                              No topics match &ldquo;{questionCategoryFilter.trim()}&rdquo;.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 @min-[18rem]:grid-cols-2 gap-1.5">
                              {filteredQuestionCategories.map((catName) => {
                                const checked = checkedQuestionCatSet.has(catName);
                                const icon = getQuestionCategoryIcon(catName);
                                return (
                                  <label
                                    key={catName}
                                    className={`relative block min-w-0 ${
                                      !isRoomReady ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      className="sr-only peer"
                                      checked={checked}
                                      disabled={!isRoomReady}
                                      onChange={() => handleToggleQuestionCategory(catName)}
                                    />
                                    <span
                                      className={`w-full min-h-[40px] px-2.5 py-2 rounded-xl border flex items-center gap-2 text-xs font-semibold transition peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-slate-950 ${
                                        checked
                                          ? 'bg-indigo-500/20 border-indigo-400 text-white shadow-sm'
                                          : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:bg-slate-800/80 hover:text-white'
                                      }`}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className={`w-4 h-4 flex-shrink-0 rounded border flex items-center justify-center transition ${
                                          checked
                                            ? 'bg-indigo-500 border-indigo-400 text-white'
                                            : 'border-slate-600 bg-slate-950'
                                        }`}
                                      >
                                        {checked && <Check className="w-3 h-3 stroke-[3]" />}
                                      </span>
                                      <span className="min-w-0 flex-1 break-words leading-snug">
                                        {icon && <span aria-hidden="true" className="mr-1">{icon}</span>}
                                        {catName}
                                      </span>
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </fieldset>
                      </div>
                    )}
                  </div>
                ) : (
                  <fieldset className="min-w-0 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <legend className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                        Word Categories
                      </legend>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${
                            wordSelectionCleared
                              ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                              : 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                          }`}
                        >
                          {wordSelectionCleared
                            ? `0 of ${wordCategories.length} selected`
                            : isAllWordsSelected
                            ? `All (${wordCategories.length})`
                            : `${selectedWordIds.length} of ${wordCategories.length} selected`}
                        </span>
                        <button
                          type="button"
                          aria-pressed={isAllWordsSelected}
                          disabled={!isRoomReady}
                          onClick={handleSelectAllWordCategories}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                            isAllWordsSelected
                              ? 'bg-rose-500/25 border-rose-400 text-rose-100'
                              : 'bg-slate-950 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800'
                          }`}
                        >
                          <span aria-hidden="true" className="mr-1">🎲</span>Select All
                        </button>
                        <button
                          type="button"
                          disabled={!isRoomReady || checkedWordCount === 0}
                          onClick={handleClearWordCategories}
                          className="px-2.5 py-1 rounded-full text-[11px] font-bold border bg-slate-950 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800 transition disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 @min-[18rem]:grid-cols-2 @min-[34rem]:grid-cols-3 gap-2">
                      {wordCategories.map((c) => {
                        const checked = checkedWordIdSet.has(c.id);
                        return (
                          <label
                            key={c.id}
                            className={`relative block min-w-0 ${
                              !isRoomReady ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="sr-only peer"
                              checked={checked}
                              disabled={!isRoomReady}
                              onChange={() => handleToggleWordCategory(c.id)}
                            />
                            <span
                              className={`w-full min-h-[44px] px-3 py-2 rounded-2xl border flex items-center gap-2 text-xs font-bold transition peer-focus-visible:ring-2 peer-focus-visible:ring-rose-400 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-slate-900 ${
                                checked
                                  ? 'bg-rose-500/20 border-rose-400 text-white shadow-sm'
                                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-900 hover:text-white'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={`w-4 h-4 flex-shrink-0 rounded border flex items-center justify-center transition ${
                                  checked
                                    ? 'bg-rose-500 border-rose-400 text-white'
                                    : 'border-slate-600 bg-slate-900'
                                }`}
                              >
                                {checked && <Check className="w-3 h-3 stroke-[3]" />}
                              </span>
                              <span aria-hidden="true" className="text-base leading-none flex-shrink-0">
                                {c.icon}
                              </span>
                              <span className="min-w-0 flex-1 break-words leading-snug">
                                {c.name}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    {wordSelectionCleared ? (
                      <p role="alert" className="text-[11px] text-amber-300 px-0.5 font-medium">
                        Select at least 1 category (or tap Select All) to start.
                      </p>
                    ) : isAllWordsSelected ? (
                      <p className="text-[11px] text-slate-400 px-0.5">
                        All {wordCategories.length} categories included — uncheck any to exclude, or tap Clear to pick a few.
                      </p>
                    ) : null}
                  </fieldset>
                )}
              </div>
            </div>

            {effectiveGameMode === 'questions' && isAllQuestionsSelected && (
                <label
                  htmlFor="lobby-include-adult"
                  className={`flex items-center justify-between gap-3 pt-3 border-t border-slate-800/80 ${
                    !isRoomReady || pendingSettingKeys.includeAdultQuestions
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-slate-200 block">
                      <span aria-hidden="true">🌶️</span> Include After Dark (18+)
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Mix spicy 18+ prompts into Random / All Topics
                    </span>
                  </div>
                  <input
                    id="lobby-include-adult"
                    type="checkbox"
                    disabled={!isRoomReady || Boolean(pendingSettingKeys.includeAdultQuestions)}
                    checked={Boolean(effectiveSettings.includeAdultQuestions)}
                    onChange={(e) =>
                      handleUpdateSetting({ includeAdultQuestions: e.target.checked })
                    }
                    className="w-5 h-5 flex-shrink-0 accent-indigo-500 rounded cursor-pointer disabled:cursor-not-allowed"
                  />
                </label>
              )}
          </div>
        ) : (
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 mb-6 text-sm text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <div>
              Mode: <strong className="text-slate-200">
                {gameState.settings.gameMode === 'questions' ? (
                  <><span aria-hidden="true">❓</span> Question Imposter</>
                ) : (
                  <><span aria-hidden="true">🕵️</span> Classic Word</>
                )}
              </strong>{' '}
              ({gameState.settings.imposterCount} Imposter{gameState.settings.imposterCount > 1 ? 's' : ''})
            </div>
            {gameState.settings.doubleBlind && (
              <span className="inline-flex flex-wrap items-center gap-1 px-2.5 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/40 text-violet-200 text-xs font-bold max-w-full break-words">
                <span aria-hidden="true" className="flex-shrink-0">🙈</span>
                <span>
                  Double Blind
                  {gameState.settings.gameMode !== 'questions' &&
                    ` · ${(DOUBLE_BLIND_LEVEL_STOPS.find((s) => s.value === (Number.isInteger(gameState.settings.imposterHintLevel) ? gameState.settings.imposterHintLevel : 2)) || DOUBLE_BLIND_LEVEL_STOPS[2]).label}`}
                </span>
              </span>
            )}
            {gameState.settings.gameMode !== 'questions' && !gameState.settings.doubleBlind && (
              <span className="inline-flex flex-wrap items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-200 text-xs font-bold max-w-full break-words">
                <span aria-hidden="true" className="flex-shrink-0">💡</span>
                <span>
                  Clue Hint: {(HINT_LEVEL_STOPS.find((s) => s.value === (Number.isInteger(gameState.settings.imposterHintLevel) ? gameState.settings.imposterHintLevel : 2)) || HINT_LEVEL_STOPS[2]).label}
                </span>
              </span>
            )}
            <div>
              Topic: <strong className="text-slate-200">
                {gameState.settings.gameMode === 'questions'
                  ? (guestSelectedQuestionCats.length === 0
                      ? gameState.settings.includeAdultQuestions
                        ? <><span aria-hidden="true">🎲</span> All Topics (incl. 18+)</>
                        : <><span aria-hidden="true">🎲</span> All Topics</>
                      : guestSelectedQuestionCats.length === 1
                      ? (
                        <>
                          {getQuestionCategoryIcon(guestSelectedQuestionCats[0]) && (
                            <span aria-hidden="true" className="mr-1">
                              {getQuestionCategoryIcon(guestSelectedQuestionCats[0])}
                            </span>
                          )}
                          {guestSelectedQuestionCats[0]}
                        </>
                      )
                      : formatQuestionSummary(guestSelectedQuestionCats, false))
                  : (guestSelectedWordCats.length === 0
                      ? <><span aria-hidden="true">🎲</span> All Categories</>
                      : guestSelectedWordCats.length <= 2
                      ? guestSelectedWordCats.map((c, idx) => (
                          <React.Fragment key={c.id}>
                            {idx > 0 && ', '}
                            <span aria-hidden="true">{c.icon}</span> {c.name}
                          </React.Fragment>
                        ))
                      : (
                        <>
                          {guestSelectedWordCats.slice(0, 2).map((c, idx) => (
                            <React.Fragment key={c.id}>
                              {idx > 0 && ', '}
                              <span aria-hidden="true">{c.icon}</span> {c.name}
                            </React.Fragment>
                          ))}
                          {` +${guestSelectedWordCats.length - 2} more`}
                        </>
                      ))}
              </strong>
            </div>
          </div>
        )}

        {/* Custom Questions Banner (Question Mode) */}
        {gameState.settings.gameMode === 'questions' && (
          <div className="bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/10 border border-amber-500/30 rounded-3xl p-4 mb-6 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg">
            <div className="flex items-center gap-3 min-w-0">
              <div aria-hidden="true" className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-xl flex-shrink-0">
                ✍️
              </div>
              <div className="min-w-0">
                <h2 className="font-bold text-white text-sm">
                  Add Your Own Question Pairs!
                </h2>
                <p className="text-xs text-slate-400">
                  {gameState.customQuestionsCount > 0 ? (
                    <>
                      <span aria-hidden="true">⭐</span> {gameState.customQuestionsCount} custom question{gameState.customQuestionsCount !== 1 ? 's' : ''} added to this room
                    </>
                  ) : (
                    'Submit inside-joke questions for your group to play!'
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleOpenCustomModal}
              className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 flex flex-wrap items-center justify-center gap-1.5 text-center leading-tight transition active:scale-[0.98] flex-shrink-0 max-w-full"
            >
              <PenTool className="w-4 h-4 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">Submit Questions</span>
            </button>
          </div>
        )}

        {/* Players Grid */}
        <div className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3 px-1">
            Joined Players ({activePlayers.length})
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2">
            {sortedPlayers.map((player) => {
              const isMe = player.id === gameState.myPlayerId;
              return (
                <div
                  key={player.id}
                  className={`min-w-0 p-2 sm:p-2.5 rounded-2xl border flex flex-wrap items-center justify-between gap-2 transition ${
                    isMe
                      ? 'bg-rose-500/10 border-rose-500/40 shadow-sm'
                      : 'bg-slate-900 border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <PlayerAvatar avatar={player.avatar} avatarCustom={player.avatarCustom} size="md" />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 min-w-0">
                        <span className="font-bold text-xs sm:text-sm text-white min-w-0 max-w-full break-words leading-tight">
                          <bdi>{player.name}</bdi>
                        </span>
                        {player.isHost && (
                          <Crown className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" aria-hidden="true" />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-0.5 min-w-0">
                        <span className="text-[11px] text-slate-300 leading-tight">
                          {isMe ? '(You)' : 'Joined'}
                        </span>
                        {isMe && (
                          <button
                            type="button"
                            disabled={!isRoomReady}
                            onClick={handleOpenAvatarModal}
                            aria-label="Customize avatar"
                            className="flex-shrink-0 px-2 py-0.5 min-h-[20px] rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 text-[11px] font-bold leading-tight transition disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Edit
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {isHost && !isMe && (
                    <div className="flex flex-wrap items-center gap-1 flex-shrink-0 ml-auto max-w-full">
                      <KickPlayerButton
                        playerId={player.id}
                        playerName={player.name}
                        isArmed={confirmKickId === player.id}
                        isPending={kickingIds.has(player.id)}
                        disabled={!isRoomReady}
                        onKick={handleKickClick}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

      </div>

      {/* Action Footer (Sticky at bottom so always visible) */}
      <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-4 px-4 sm:mx-0 sm:px-0 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
        <ScrollFadeBar variant="sticky" />
        {/* Error message (kept in sticky footer so visible in large rooms) */}
        {error && (
          <div role="alert" aria-live="assertive" className="mb-2 flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        {isHost ? (
          <div>
            <button
              onClick={handleStartGame}
              disabled={!canStart || !isRoomReady || isStarting}
              className={`w-full px-3 sm:px-4 py-3.5 sm:py-4 rounded-2xl font-bold text-base sm:text-lg flex flex-wrap items-center justify-center gap-3 text-center leading-tight transition shadow-xl ${
                canStart && isRoomReady && !isStarting
                  ? 'bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 text-white shadow-rose-500/25 active:scale-[0.99]'
                  : 'bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700/50'
              }`}
            >
              <Play className="w-5 h-5 fill-current flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">{isStarting ? 'Starting Game...' : 'Start Game'}</span>
            </button>
            {!canStart && (
              <p className="text-center text-xs text-amber-400 mt-1.5 font-medium">
                {activePlayers.length < minPlayers
                  ? `Need at least ${minPlayers} players to start (${activePlayers.length}/${minPlayers} joined).`
                  : 'Select at least 1 category to start.'}
              </p>
            )}
          </div>
        ) : (
          <div className="text-center py-3 bg-slate-900/90 border border-slate-800 rounded-2xl animate-pulse">
            <p className="text-slate-400 text-xs sm:text-sm font-medium">
              Waiting for the host to start the game...
            </p>
          </div>
        )}
      </div>

      {/* QR Code Modal */}
      {showQR && (
        <ErrorBoundary
          onError={() => { qrErrorRef.current = true; }}
          onReset={handleRetryQR}
          fallback={({ resetErrorBoundary }) => (
            <ModalErrorFallback
              titleId="qr-error-title"
              descId="qr-error-desc"
              title="Couldn't load QR code"
              message="Check your connection and try again, or reload the page."
              onRetry={resetErrorBoundary}
              onClose={() => {
                handleRetryQR();
                handleCloseQR();
              }}
              returnFocusRef={qrTriggerRef}
              shouldRestoreFocus={() => !showQRRef.current}
            />
          )}
        >
          <Suspense
            fallback={
              <ModalLoadingFallback
                label="Loading QR code"
                closeLabel="Close QR code modal"
                onClose={handleCloseQR}
                returnFocusRef={qrTriggerRef}
                shouldRestoreFocus={() => !showQRRef.current}
              />
            }
          >
            <QRCodeModalComp
              isOpen={showQR}
              onClose={handleCloseQR}
              roomCode={gameState.code}
              serverIp={gameState.serverIp}
              returnFocusRef={qrTriggerRef}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Custom Questions Modal */}
      {showCustomModal && (
        <ErrorBoundary
          onError={() => { customErrorRef.current = true; }}
          onReset={handleRetryCustomModal}
          fallback={({ resetErrorBoundary }) => (
            <ModalErrorFallback
              titleId="custom-questions-error-title"
              descId="custom-questions-error-desc"
              title="Couldn't load custom questions"
              message="Check your connection and try again, or reload the page."
              onRetry={resetErrorBoundary}
              onClose={() => {
                handleRetryCustomModal();
                handleCloseCustomModal();
              }}
              returnFocusRef={customTriggerRef}
              shouldRestoreFocus={() => !showCustomModalRef.current}
            />
          )}
        >
          <Suspense
            fallback={
              <ModalLoadingFallback
                label="Loading custom questions"
                closeLabel="Close custom questions modal"
                onClose={handleCloseCustomModal}
                returnFocusRef={customTriggerRef}
                shouldRestoreFocus={() => !showCustomModalRef.current}
              />
            }
          >
            <CustomQuestionModalComp
              isOpen={showCustomModal}
              onClose={handleCloseCustomModal}
              returnFocusRef={customTriggerRef}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {/* Custom Avatar Modal (Lobby) */}
      {renderAvatarCustomizerModal(
        myPlayer?.avatar || avatar,
        myPlayer ? (myPlayer.avatarCustom ?? null) : avatarCustom,
        handleSaveLobbyAvatar,
        !isRoomReady
      )}
    </div>
  );
}
