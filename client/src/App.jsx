import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { SocketProvider, useSocket } from './context/SocketContext';
import Lobby from './components/Lobby';
import { WifiOff, LogOut, RotateCcw, RefreshCw } from 'lucide-react';

const RoleCard = lazy(() => import('./components/RoleCard'));
const ClueRound = lazy(() => import('./components/ClueRound'));
const QuestionAnswering = lazy(() => import('./components/QuestionAnswering'));
const QuestionReveal = lazy(() => import('./components/QuestionReveal'));
const Voting = lazy(() => import('./components/Voting'));
const ImposterGuess = lazy(() => import('./components/ImposterGuess'));
const Results = lazy(() => import('./components/Results'));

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

function GameContainer() {
  const { gameState, isConnected, isRoomReady, rejoinStatus, retryRejoin, leaveRoom, playAgain } = useSocket();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmEndRound, setConfirmEndRound] = useState(false);
  const [isEndingRound, setIsEndingRound] = useState(false);
  const leaveTimerRef = useRef(null);
  const endTimerRef = useRef(null);
  const prevConnectedRef = useRef(isConnected);
  const isMountedRef = useRef(true);
  const mainRef = useRef(null);
  const prevViewKeyRef = useRef(null);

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

    switch (gameState.phase) {
      case 'role_reveal':
        return <RoleCard />;
      case 'clue_round':
        return <ClueRound />;
      case 'question_answering':
        return <QuestionAnswering />;
      case 'question_reveal':
        return <QuestionReveal />;
      case 'voting':
        return <Voting />;
      case 'imposter_guess':
        return <ImposterGuess />;
      case 'results':
        return <Results />;
      default:
        return <Lobby />;
    }
  };

  const myPlayer = gameState?.players?.find((p) => p.id === gameState?.myPlayerId);
  const showMidGameBar =
    gameState && gameState.phase !== 'lobby' && gameState.phase !== 'results';
  const viewKey = `${gameState?.code || 'home'}:${gameState?.phase || 'lobby'}`;

  useEffect(() => {
    const isInitialMount = prevViewKeyRef.current === null;
    const viewChanged = prevViewKeyRef.current !== viewKey;
    prevViewKeyRef.current = viewKey;
    if (isInitialMount || !viewChanged) return;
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
  }, [viewKey]);

  return (
    <div className="relative min-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col justify-between overflow-x-clip">
      {/* Offline / Rejoining Alert Bar */}
      {(!isConnected || rejoinStatus !== 'idle') && (
        <div
          role="status"
          className={`px-4 py-2 text-xs font-bold flex items-center justify-center gap-2 sticky top-0 z-[60] ${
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
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* Mid-Game Controls */}
      {showMidGameBar && (
        <header className="w-full border-b border-slate-800/70 bg-slate-950/90 px-3 sm:px-4 py-2">
          <div className="max-w-lg mx-auto flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-400 min-w-0 truncate">
              <span className="hidden sm:inline">Room </span>
              <strong className="font-mono text-slate-200 tracking-wider">
                {gameState.code}
              </strong>
              {myPlayer && (
                <span className="text-slate-400">
                  {' · '}
                  <span className="text-slate-300 font-medium">
                    <span aria-hidden="true">{myPlayer.avatar}</span> <bdi>{myPlayer.name}</bdi>
                  </span>
                </span>
              )}
            </span>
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
        <Suspense fallback={<PhaseLoadingFallback />}>
          {renderCurrentPhase()}
        </Suspense>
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
