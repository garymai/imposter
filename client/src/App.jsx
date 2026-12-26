import React, { Suspense, lazy, useState, useEffect, useRef, useCallback } from 'react';
import { SocketProvider, useSocket } from './context/SocketContext';
import Lobby from './components/Lobby';
import ErrorBoundary from './components/ErrorBoundary';
import PlayerAvatar from './components/PlayerAvatar';
import { WifiOff, LogOut, RotateCcw, RefreshCw, AlertCircle } from 'lucide-react';

const PHASE_LOADERS = {
  role_reveal: () => import('./components/RoleCard'),
  clue_round: () => import('./components/ClueRound'),
  question_answering: () => import('./components/QuestionAnswering'),
  question_reveal: () => import('./components/QuestionReveal'),
  voting: () => import('./components/Voting'),
  imposter_guess: () => import('./components/ImposterGuess'),
  results: () => import('./components/Results')
};

function createLazyPhaseComponents() {
  return Object.fromEntries(
    Object.entries(PHASE_LOADERS).map(([phase, loader]) => [phase, lazy(loader)])
  );
}

function PhaseLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex-1 flex items-center justify-center p-6 text-sm text-slate-400"
    >
      Loading phase...
    </div>
  );
}

function PhaseErrorFallback({ onRetry }) {
  return (
    <div className="flex-1 flex items-center justify-center p-3 sm:p-6">
      <div
        role="alert"
        aria-live="assertive"
        className="w-full max-w-md min-w-0 bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl text-center space-y-4"
      >
        <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
          <AlertCircle className="w-6 h-6" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h1 tabIndex={-1} className="text-xl font-extrabold text-white break-words focus:outline-none">
            Couldn&apos;t load this screen
          </h1>
          <p className="text-sm text-slate-300 break-words">
            Check your connection and try again, or reload the page.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={onRetry}
            className="min-w-0 max-w-full px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <RefreshCw className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">Retry</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-w-0 max-w-full px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-semibold text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            <span className="min-w-0 break-words">Reload Page</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function GameContainer() {
  const { gameState, isConnected, isRoomReady, rejoinStatus, retryRejoin, leaveRoom, playAgain } = useSocket();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmEndRound, setConfirmEndRound] = useState(false);
  const [isEndingRound, setIsEndingRound] = useState(false);
  const [phaseComponents, setPhaseComponents] = useState(createLazyPhaseComponents);
  const [phaseRetrySeq, setPhaseRetrySeq] = useState(0);
  const leaveTimerRef = useRef(null);
  const endTimerRef = useRef(null);
  const prevConnectedRef = useRef(isConnected);
  const isMountedRef = useRef(true);
  const mainRef = useRef(null);
  const prevFocusTriggerRef = useRef(null);
  const failedPhasesRef = useRef(new Set());
  const prevRoomCodeRef = useRef(gameState?.code);

  const handleRetryPhase = useCallback((phase) => {
    const loader = PHASE_LOADERS[phase];
    if (loader) {
      failedPhasesRef.current.delete(phase);
      setPhaseComponents((prev) => ({ ...prev, [phase]: lazy(loader) }));
    }
    setPhaseRetrySeq((seq) => seq + 1);
  }, []);

  useEffect(() => {
    if (!isRoomReady || !gameState?.isHost) {
      setConfirmEndRound(false);
      setIsEndingRound(false);
      if (endTimerRef.current) {
        clearTimeout(endTimerRef.current);
        endTimerRef.current = null;
      }
    }
  }, [isRoomReady, gameState?.isHost]);

  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = isConnected;
    if (wasConnected && !isConnected) {
      setConfirmLeave(false);
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
    }
  }, [isConnected]);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
    setConfirmLeave(false);
    setConfirmEndRound(false);
    setIsEndingRound(false);
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (endTimerRef.current) {
      clearTimeout(endTimerRef.current);
      endTimerRef.current = null;
    }
    const roomChanged = prevRoomCodeRef.current !== gameState?.code;
    prevRoomCodeRef.current = gameState?.code;
    if (failedPhasesRef.current.size > 0) {
      const currentPhase = gameState?.phase;
      const toReset = [];
      for (const p of failedPhasesRef.current) {
        if ((roomChanged || p !== currentPhase) && PHASE_LOADERS[p]) {
          toReset.push(p);
        }
      }
      if (toReset.length > 0) {
        for (const p of toReset) failedPhasesRef.current.delete(p);
        setPhaseComponents((prev) => {
          const next = { ...prev };
          for (const p of toReset) next[p] = lazy(PHASE_LOADERS[p]);
          return next;
        });
      }
    }
  }, [gameState?.code, gameState?.phase]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
    };
  }, []);

  const handleLeaveClick = () => {
    if (confirmLeave) {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      setConfirmLeave(false);
      leaveRoom();
      return;
    }
    setConfirmLeave(true);
    setConfirmEndRound(false);
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setConfirmLeave(false);
      leaveTimerRef.current = null;
    }, 3000);
  };

  const handleEndRoundClick = () => {
    if (!isRoomReady || isEndingRound) return;
    if (confirmEndRound) {
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      setConfirmEndRound(false);
      setIsEndingRound(true);
      playAgain(() => {
        if (isMountedRef.current) setIsEndingRound(false);
      });
      return;
    }
    setConfirmEndRound(true);
    setConfirmLeave(false);
    if (endTimerRef.current) clearTimeout(endTimerRef.current);
    endTimerRef.current = setTimeout(() => {
      setConfirmEndRound(false);
      endTimerRef.current = null;
    }, 3000);
  };

  const renderCurrentPhase = () => {
    if (!gameState || gameState.phase === 'lobby') {
      return <Lobby />;
    }

    const PhaseComponent = phaseComponents[gameState.phase];
    if (!PhaseComponent) {
      return <Lobby />;
    }

    return <PhaseComponent />;
  };

  const myPlayer = gameState?.players?.find((p) => p.id === gameState?.myPlayerId);
  const showMidGameBar =
    gameState && gameState.phase !== 'lobby' && gameState.phase !== 'results';
  const viewKey = `${gameState?.code || 'home'}:${gameState?.phase || 'lobby'}`;
  const focusTrigger = `${viewKey}#${phaseRetrySeq}`;

  useEffect(() => {
    const isInitialMount = prevFocusTriggerRef.current === null;
    const triggerChanged = prevFocusTriggerRef.current !== focusTrigger;
    prevFocusTriggerRef.current = focusTrigger;
    if (isInitialMount || !triggerChanged) return;
    if (typeof window === 'undefined') return;
    let observer = null;
    const focusHeading = (onlyIfMainFocused = false) => {
      const mainEl = mainRef.current;
      if (!mainEl) return false;
      const heading = mainEl.querySelector('h1');
      if (heading) {
        if (
          onlyIfMainFocused &&
          document.activeElement !== mainEl &&
          document.activeElement !== document.body
        ) {
          return true;
        }
        if (!heading.hasAttribute('tabindex')) {
          heading.setAttribute('tabindex', '-1');
        }
        heading.focus({ preventScroll: true });
        return true;
      }
      if (!onlyIfMainFocused) {
        mainEl.focus({ preventScroll: true });
      }
      return false;
    };
    const raf = window.requestAnimationFrame(() => {
      if (focusHeading(false)) return;
      const mainEl = mainRef.current;
      if (!mainEl || typeof MutationObserver === 'undefined') return;
      observer = new MutationObserver(() => {
        if (focusHeading(true) && observer) {
          observer.disconnect();
          observer = null;
        }
      });
      observer.observe(mainEl, { childList: true, subtree: true });
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
    };
  }, [focusTrigger]);

  return (
    <div className="relative min-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col justify-between overflow-x-clip">
      {/* Offline / Rejoining Alert Bar */}
      {(!isConnected || rejoinStatus !== 'idle') && (
        <div
          role="status"
          className={`px-4 py-2 text-xs font-bold flex flex-wrap items-center justify-center gap-2 sticky top-0 z-40 ${
            rejoinStatus === 'failed'
              ? 'bg-rose-600 text-white'
              : 'bg-amber-500/90 text-slate-950'
          }`}
        >
          <WifiOff className="w-4 h-4 flex-shrink-0" />
          <span>
            {!isConnected
              ? 'Connecting to game server...'
              : rejoinStatus === 'failed'
              ? 'Disconnected from room'
              : 'Rejoining room...'}
          </span>
          {isConnected && rejoinStatus !== 'idle' && (
            <button
              type="button"
              onClick={retryRejoin}
              className={`ml-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold flex items-center gap-1 border transition ${
                rejoinStatus === 'failed'
                  ? 'bg-white/20 hover:bg-white/30 border-white/40 text-white'
                  : 'bg-slate-950/15 hover:bg-slate-950/25 border-slate-950/30 text-slate-950'
              }`}
            >
              <RefreshCw className="w-3 h-3 flex-shrink-0" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* Mid-Game Controls */}
      {showMidGameBar && (
        <header className="relative z-[25] w-full border-b border-slate-800/70 bg-slate-950/90 px-3 sm:px-4 py-2">
          <div className="max-w-lg mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-xs text-slate-400 min-w-0 max-w-full overflow-visible">
              <span className="flex-shrink-0">
                <span className="hidden sm:inline">Room </span>
                <strong className="font-mono text-slate-200 tracking-wider">
                  {gameState.code}
                </strong>
              </span>
              {myPlayer && (
                <>
                  <span aria-hidden="true" className="flex-shrink-0 text-slate-400">·</span>
                  <PlayerAvatar avatar={myPlayer.avatar} avatarCustom={myPlayer.avatarCustom} size="xs" />
                  <span className="text-slate-300 font-medium min-w-0 truncate">
                    <bdi>{myPlayer.name}</bdi>
                  </span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              {gameState.isHost && (
                <button
                  type="button"
                  disabled={!isRoomReady || isEndingRound}
                  aria-busy={isEndingRound || undefined}
                  onClick={handleEndRoundClick}
                  className={`min-h-[32px] max-w-full px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                    confirmEndRound
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-800'
                  }`}
                >
                  <RotateCcw className={`w-3 h-3 flex-shrink-0 ${isEndingRound ? 'animate-spin' : ''}`} />
                  <span className="min-w-0 break-words">
                    {isEndingRound ? 'Ending...' : confirmEndRound ? 'Tap to Confirm' : 'End Round'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleLeaveClick}
                className={`min-h-[32px] max-w-full px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 border transition ${
                  confirmLeave
                    ? 'bg-rose-600 text-white border-rose-400'
                    : 'bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-rose-300 border-slate-800'
                }`}
              >
                <LogOut className="w-3 h-3 flex-shrink-0" />
                <span className="min-w-0 break-words">{confirmLeave ? 'Confirm Leave?' : 'Leave'}</span>
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Main Game Phase View */}
      <main ref={mainRef} tabIndex={-1} key={viewKey} className="flex-1 w-full flex flex-col focus:outline-none">
        <ErrorBoundary
          resetKeys={[viewKey]}
          onError={() => {
            const phase = gameState?.phase;
            if (phase && PHASE_LOADERS[phase]) {
              failedPhasesRef.current.add(phase);
            }
          }}
          onReset={() => handleRetryPhase(gameState?.phase)}
          fallback={({ resetErrorBoundary }) => (
            <PhaseErrorFallback onRetry={resetErrorBoundary} />
          )}
        >
          <Suspense fallback={<PhaseLoadingFallback />}>
            {renderCurrentPhase()}
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <SocketProvider>
      <GameContainer />
    </SocketProvider>
  );
}
