import React, { useState, useEffect } from 'react';
import { useSocket } from '../context/SocketContext';
import { Mic, ArrowRight, Vote, Check, Sparkles, Eye, EyeOff, AlertCircle } from 'lucide-react';
import KickPlayerButton, { useKickConfirm } from './KickPlayerButton';

export default function ClueRound() {
  const { gameState, nextClue, startVoting, kickPlayer, isRoomReady, error, errorId } = useSocket();
  const [showWordReminder, setShowWordReminder] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // null | 'primary' | 'secondary'

  const isHost = gameState?.isHost;
  const players = gameState?.players || [];
  const clueOrder = gameState?.clueOrder || [];
  const currentIndex = gameState?.currentClueIndex || 0;
  const currentSpeakerId = clueOrder[currentIndex];
  const isMyTurn = currentSpeakerId === gameState?.myPlayerId;
  const hasRemainingConnectedSpeaker = clueOrder
    .slice(currentIndex + 1)
    .some((pid) => {
      const speaker = players.find((p) => p.id === pid);
      return Boolean(speaker && speaker.isConnected && !speaker.hasLeft);
    });
  const isLastSpeaker = !hasRemainingConnectedSpeaker;

  const currentSpeaker = players.find((p) => p.id === currentSpeakerId);
  const currentSpeakerName = currentSpeaker?.name || 'Player';
  const currentSpeakerHasLeft = Boolean(currentSpeaker?.hasLeft);
  const currentSpeakerOffline = !currentSpeakerHasLeft && currentSpeaker?.isConnected === false;
  const roleInfo = gameState?.roleInfo;
  const { confirmKickId, kickingIds, handleKickClick } = useKickConfirm({
    players,
    isHost,
    isRoomReady,
    error,
    errorId,
    kickPlayer
  });

  useEffect(() => {
    setPendingAction(null);
  }, [currentIndex, gameState?.phase]);

  useEffect(() => {
    if (!isRoomReady || error) {
      setPendingAction(null);
    }
  }, [isRoomReady, error, errorId]);

  const handleNextClue = () => {
    if (!isRoomReady || pendingAction) return;
    setPendingAction('primary');
    nextClue(currentIndex, () => {
      setPendingAction(null);
    });
  };

  const handleStartVoting = () => {
    if (!isRoomReady || pendingAction) return;
    setPendingAction('secondary');
    startVoting(() => {
      setPendingAction(null);
    });
  };

  return (
    <div className="max-w-lg mx-auto w-full p-4 flex-1 flex flex-col justify-between">
      {/* Header Info */}
      <div className="pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full max-w-full break-words">
            Phase 2: Clue Round
          </span>
          <div className="text-xs text-slate-400">
            Turn <strong className="text-white">{currentIndex + 1}</strong> of {clueOrder.length}
          </div>
        </div>

        {/* Category Banner */}
        <div className="p-3 bg-slate-900 border border-slate-800 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-sm mb-4">
          <div className="flex items-center gap-2 min-w-0 max-w-full">
            <span aria-hidden="true" className="text-xl flex-shrink-0">{roleInfo?.category?.icon}</span>
            <span className="text-slate-300 font-semibold min-w-0 break-words">{roleInfo?.category?.name}</span>
          </div>

          {/* Quick Word Reminder (Innocents only) */}
          {roleInfo?.role === 'innocent' && (
            <button
              type="button"
              aria-pressed={showWordReminder}
              onClick={() => setShowWordReminder(!showWordReminder)}
              className="min-h-[32px] max-w-full text-xs px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-200 hover:text-white flex items-center gap-1.5 border border-slate-700 text-left"
            >
              {showWordReminder ? <EyeOff className="w-3.5 h-3.5 flex-shrink-0" /> : <Eye className="w-3.5 h-3.5 flex-shrink-0" />}
              <span className="min-w-0 break-words">{showWordReminder ? roleInfo.word : 'Peek Word'}</span>
            </button>
          )}
        </div>

        {/* Current Turn Hero Card */}
        <div
          aria-live="polite"
          className={`text-center p-8 rounded-3xl border transition-all duration-300 shadow-2xl mb-6 ${
            isMyTurn
              ? 'bg-gradient-to-b from-rose-950/70 to-slate-900 border-rose-500 shadow-rose-900/30 ring-2 ring-rose-500/50 animate-pulse-glow'
              : 'bg-slate-900/90 border-slate-800'
          }`}
        >
          <div aria-hidden="true" className="text-6xl mb-3 animate-float inline-block">
            {currentSpeaker?.avatar || '🗣️'}
          </div>

          <div className="text-xs font-bold uppercase tracking-widest text-slate-400 mb-1">
            {isMyTurn ? (
              <><span aria-hidden="true">🚨</span> Your Turn to Speak!</>
            ) : (
              'Currently Speaking'
            )}
          </div>

          <h1 tabIndex={-1} className="text-3xl font-black text-white tracking-tight break-words focus:outline-none">
            {isMyTurn ? 'Say Your Clue!' : <><bdi>{currentSpeakerName}</bdi>&apos;s Turn</>}
          </h1>

          {(currentSpeakerHasLeft || currentSpeakerOffline) && (
            <div className="mt-2 inline-flex flex-wrap items-center justify-center max-w-full px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-bold">
              {currentSpeakerHasLeft ? 'Left' : 'Offline'}
            </div>
          )}

          <p className="text-xs text-slate-300 mt-2 max-w-xs mx-auto break-words">
            {isMyTurn ? (
              'Give a 1-word or short clue out loud to the group!'
            ) : currentSpeakerHasLeft ? (
              <><bdi>{currentSpeakerName}</bdi> has left the game.</>
            ) : currentSpeakerOffline ? (
              <><bdi>{currentSpeakerName}</bdi> is temporarily offline — waiting for reconnect...</>
            ) : (
              <>Listen carefully to <bdi>{currentSpeakerName}</bdi>&apos;s clue to spot any suspicion.</>
            )}
          </p>
        </div>

        {/* Turn Order List */}
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2 px-1">
            Turn Order
          </h2>
          <div className="space-y-1.5">
            {clueOrder.map((pid, idx) => {
              const player = gameState?.players.find((p) => p.id === pid);
              const hasLeft = Boolean(player?.hasLeft);
              const isOffline = !hasLeft && player?.isConnected === false;
              const isPast = idx < currentIndex;
              const isCurrent = idx === currentIndex;

              return (
                <div
                  key={pid}
                  className={`flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border text-sm transition ${
                    hasLeft || isOffline
                      ? 'bg-slate-950/70 border-slate-800/70 text-slate-300'
                      : isCurrent
                      ? 'bg-rose-500/10 border-rose-500/50 text-white font-bold'
                      : isPast
                      ? 'bg-slate-950/60 border-slate-800/50 text-slate-400'
                      : 'bg-slate-900/40 border-slate-800/60 text-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-[min(100%,9rem)] flex-1">
                    <span className="w-5 text-center text-xs font-mono text-slate-300 flex-shrink-0">
                      {idx + 1}.
                    </span>
                    <span aria-hidden="true" className="text-base flex-shrink-0">{player?.avatar}</span>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-1">
                      <span className="min-w-0 max-w-full break-words"><bdi>{player?.name || 'Player'}</bdi></span>
                      {player?.id === gameState.myPlayerId && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 flex-shrink-0">
                          You
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0 ml-auto max-w-full">
                    {hasLeft ? (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                        Left
                      </span>
                    ) : isOffline ? (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                        Offline
                      </span>
                    ) : (
                      <>
                        {isPast && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
                        {isCurrent && (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-rose-600 text-white font-semibold">
                            Speaking
                          </span>
                        )}
                      </>
                    )}
                    {isHost && player && player.id !== gameState.myPlayerId && !hasLeft && (
                      <KickPlayerButton
                        playerId={player.id}
                        playerName={player.name}
                        isArmed={confirmKickId === player.id}
                        isPending={kickingIds.has(player.id)}
                        disabled={!isRoomReady}
                        onKick={handleKickClick}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

      </div>

      {/* Control Actions (Sticky at bottom so always visible) */}
      {(isMyTurn || isHost || error) && (
        <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pt-3 sm:pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-4 px-4 space-y-1.5 sm:space-y-2 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
          {error && (
            <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">{error}</span>
            </div>
          )}
          {(isMyTurn || isHost) && (
            <>
              {/* Next Turn button (visible to current speaker or host) */}
              <button
                disabled={!isRoomReady || Boolean(pendingAction)}
                onClick={handleNextClue}
                className="w-full px-3 sm:px-4 py-2.5 sm:py-3.5 rounded-2xl font-bold text-sm sm:text-base bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-400 text-white shadow-lg shadow-rose-500/25 flex flex-wrap items-center justify-center gap-2 text-center leading-tight active:scale-[0.99] transition"
              >
                {isLastSpeaker ? (
                  <>
                    <Vote className="w-5 h-5 flex-shrink-0" />
                    <span className="min-w-0 max-w-full break-words">{pendingAction === 'primary' ? 'Starting Voting...' : 'Finish Clues & Start Voting'}</span>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 max-w-full break-words">{pendingAction === 'primary' ? 'Advancing...' : 'Done! Next Player'}</span>
                    <ArrowRight className="w-5 h-5 flex-shrink-0" />
                  </>
                )}
              </button>

              {/* Host quick skip to voting */}
              {isHost && !isLastSpeaker && (
                <button
                  disabled={!isRoomReady || Boolean(pendingAction)}
                  onClick={handleStartVoting}
                  className="w-full px-3 sm:px-4 py-2.5 rounded-xl text-xs font-semibold text-center leading-tight break-words text-slate-400 hover:text-white disabled:opacity-50 bg-slate-900 hover:bg-slate-800 border border-slate-800 transition"
                >
                  {pendingAction === 'secondary'
                    ? 'Starting Voting...'
                    : 'Host: Skip Directly to Discussion & Voting'}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
