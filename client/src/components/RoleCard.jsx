import React, { useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { Eye, EyeOff, ShieldCheck, Skull, Sparkles, CheckCircle2, Lock, AlertCircle } from 'lucide-react';
import PlayerAvatar from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';

const HINT_LEVEL_NAMES = { 1: 'Vague', 2: 'Balanced', 3: 'Close' };

export default function RoleCard() {
  const { gameState, playerReady, forceAdvance, isRoomReady, error, errorId } = useSocket();
  const [isRevealed, setIsRevealed] = useState(false);
  const [hasRevealedOnce, setHasRevealedOnce] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // null | 'primary' | 'secondary'
  const [confirmForceAdvance, setConfirmForceAdvance] = useState(false);
  const forceTimerRef = useRef(null);

  const roleInfo = gameState?.roleInfo;
  const isDoubleBlind = Boolean(gameState?.settings?.doubleBlind) || roleInfo?.role === 'player';
  const isImposter = !isDoubleBlind && roleInfo?.role === 'imposter';
  const imposterCount = gameState?.settings?.imposterCount || 1;
  const players = gameState?.players || [];
  const activePlayers = players.filter((p) => !p.hasLeft);
  const myPlayer = players.find((p) => p.id === gameState?.myPlayerId);
  const hasConfirmed = Boolean(myPlayer?.ready);
  const readyCount = activePlayers.filter((p) => p.ready).length;
  const totalPlayers = activePlayers.length;
  const clueHint = !isDoubleBlind && isImposter && roleInfo?.hint ? roleInfo.hint : null;
  const clueHintLevelLabel = HINT_LEVEL_NAMES[roleInfo?.hintLevel] || null;

  useEffect(() => {
    if (hasConfirmed || !isRoomReady || error) {
      setPendingAction(null);
    }
    if (!isRoomReady || error) {
      setConfirmForceAdvance(false);
      if (forceTimerRef.current) {
        clearTimeout(forceTimerRef.current);
        forceTimerRef.current = null;
      }
    }
  }, [hasConfirmed, isRoomReady, error, errorId]);

  useEffect(() => {
    setConfirmForceAdvance(false);
    if (forceTimerRef.current) {
      clearTimeout(forceTimerRef.current);
      forceTimerRef.current = null;
    }
  }, [players.length, gameState?.isHost, readyCount >= totalPlayers]);

  useEffect(() => {
    setIsRevealed(false);
    setHasRevealedOnce(false);
  }, [gameState?.code]);

  useEffect(() => {
    return () => {
      if (forceTimerRef.current) clearTimeout(forceTimerRef.current);
    };
  }, []);

  const handleConfirmReady = () => {
    if (!isRoomReady || hasConfirmed || pendingAction || !hasRevealedOnce) return;
    setPendingAction('primary');
    playerReady(() => {
      setPendingAction(null);
    });
  };

  const handleForceAdvance = () => {
    if (!isRoomReady || pendingAction) return;
    if (!confirmForceAdvance) {
      setConfirmForceAdvance(true);
      if (forceTimerRef.current) clearTimeout(forceTimerRef.current);
      forceTimerRef.current = setTimeout(() => {
        setConfirmForceAdvance(false);
        forceTimerRef.current = null;
      }, 3000);
      return;
    }
    if (forceTimerRef.current) {
      clearTimeout(forceTimerRef.current);
      forceTimerRef.current = null;
    }
    setConfirmForceAdvance(false);
    setPendingAction('secondary');
    forceAdvance(() => {
      setPendingAction(null);
    });
  };

  const toggleReveal = () => {
    setIsRevealed((prev) => {
      const next = !prev;
      if (next) setHasRevealedOnce(true);
      return next;
    });
  };

  return (
    <div className="max-w-lg mx-auto w-full px-4 pt-2 pb-0 sm:p-4 flex-1 flex flex-col justify-between select-none">
      {/* Header */}
      <div className="text-center pt-0 sm:pt-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full inline-block max-w-full break-words">
          Phase 1: Secret Roles
        </span>
        <h1 tabIndex={-1} className="text-lg min-[360px]:text-xl sm:text-2xl font-black text-white mt-1 sm:mt-1.5 focus:outline-none">
          Your Secret Assignment
        </h1>
        <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5">
          {isRevealed
            ? 'Keep your screen hidden from other players!'
            : 'Make sure no one is looking, then tap to reveal.'}
        </p>
      </div>

      {/* Secret Card (Interactive Tap to Reveal / Hide) */}
      <div className="my-auto py-1.5 sm:py-2">
        <div
          role="button"
          tabIndex={0}
          aria-pressed={isRevealed}
          aria-label={
            isDoubleBlind
              ? isRevealed ? 'Hide secret word' : 'Reveal secret word'
              : isRevealed ? 'Hide secret role' : 'Reveal secret role'
          }
          onClick={toggleReveal}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleReveal();
            }
          }}
          className={`cursor-pointer rounded-3xl p-4 sm:p-6 transition-all duration-300 border shadow-2xl relative overflow-hidden min-h-[220px] sm:min-h-[250px] flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
            isRevealed
              ? isDoubleBlind
                ? 'bg-gradient-to-b from-indigo-950/90 via-slate-900 to-slate-950 border-indigo-500/60 shadow-indigo-950/60 ring-2 ring-indigo-500/30'
                : isImposter
                ? 'bg-gradient-to-b from-rose-950/90 via-slate-900 to-slate-950 border-rose-500/60 shadow-rose-950/60 ring-2 ring-rose-500/30'
                : 'bg-gradient-to-b from-emerald-950/90 via-slate-900 to-slate-950 border-emerald-500/60 shadow-emerald-950/60 ring-2 ring-emerald-500/30'
              : 'bg-slate-900/90 hover:bg-slate-900 border-slate-800 hover:border-slate-700'
          }`}
        >
          {isRevealed ? (
            <div className="flex-1 flex flex-col justify-between text-center space-y-2.5 sm:space-y-4 animate-in fade-in zoom-in-95 duration-200">
              {/* Role Header Badge */}
              <div>
                <div
                  className={`inline-flex flex-wrap items-center justify-center gap-2 max-w-full px-3.5 sm:px-4 py-1 sm:py-1.5 rounded-2xl text-xs sm:text-sm font-black tracking-wide uppercase border shadow-md ${
                    isDoubleBlind
                      ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                      : isImposter
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  }`}
                >
                  {isDoubleBlind ? (
                    <>
                      <Sparkles className="w-4 h-4 text-indigo-300 flex-shrink-0" />
                      <span className="min-w-0 max-w-full break-words">Double Blind — Secret Word</span>
                    </>
                  ) : isImposter ? (
                    <>
                      <Skull className="w-4 h-4 text-rose-400 flex-shrink-0" />
                      <span className="min-w-0 max-w-full break-words">{imposterCount > 1 ? 'You are an Imposter' : 'You are the Imposter'}</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                      <span className="min-w-0 max-w-full break-words">You are Innocent</span>
                    </>
                  )}
                </div>

                {/* Category */}
                <div className="mt-2 sm:mt-3">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest block mb-0.5">
                    Category
                  </span>
                  <div className="text-sm sm:text-lg font-bold text-slate-200 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 min-w-0">
                    <span aria-hidden="true" className="text-lg sm:text-xl flex-shrink-0">{roleInfo?.category?.icon}</span>
                    <span className="min-w-0 max-w-full break-words">{roleInfo?.category?.name}</span>
                  </div>
                </div>
              </div>

              {/* Secret Word Display Box */}
              <div className="py-3 sm:py-5 px-3 sm:px-4 rounded-2xl bg-slate-950/90 border border-slate-800 shadow-inner my-auto">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest block mb-1">
                  {isDoubleBlind ? 'Your Assigned Word' : isImposter ? 'Secret Word' : 'The Secret Word Is'}
                </span>
                {isImposter ? (
                  <div className="text-xl min-[360px]:text-2xl sm:text-3xl font-black text-rose-400 tracking-wider break-words">
                    ??? HIDDEN ???
                  </div>
                ) : (
                  <div
                    className={`text-2xl min-[360px]:text-3xl sm:text-4xl font-black tracking-wider break-words ${
                      isDoubleBlind ? 'text-indigo-200' : 'text-emerald-300'
                    }`}
                  >
                    {roleInfo?.word}
                  </div>
                )}
                {clueHint && (
                  <div className="mt-3 pt-3 border-t border-slate-800/90">
                    <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-200 max-w-full">
                      <span aria-hidden="true" className="text-sm flex-shrink-0">💡</span>
                      <span className="text-[11px] font-bold uppercase tracking-wider">
                        Clue Hint{clueHintLevelLabel ? ` (${clueHintLevelLabel})` : ''}:
                      </span>
                      <strong className="text-sm sm:text-base font-black text-amber-100 break-words">
                        {clueHint}
                      </strong>
                    </div>
                  </div>
                )}
              </div>

              {/* Strategy / Bluff Tips */}
              <div className="p-2.5 sm:p-3 bg-slate-900/90 border border-slate-800 rounded-2xl text-[11px] sm:text-xs text-left text-slate-300 leading-snug">
                {isDoubleBlind ? (
                  <div>
                    <strong className="text-indigo-300 block mb-0.5">Double Blind Strategy:</strong>
                    You don&apos;t know if you&apos;re Innocent or an Imposter with a decoy word! Give a clue that fits your word and listen closely to everyone else.
                  </div>
                ) : isImposter ? (
                  <div>
                    <strong className="text-rose-400 block mb-0.5">Bluff Strategy:</strong>
                    You don't know the word! Listen carefully to earlier clues, stay calm, and give a related hint.
                    {roleInfo?.fellowImposters?.length > 0 && (
                      <div className="mt-1.5 pt-1.5 border-t border-slate-800 text-amber-300 break-words">
                        <span aria-hidden="true">🤝</span> Fellow {roleInfo.fellowImposters.length > 1 ? 'Imposters' : 'Imposter'}:{' '}
                        <strong>
                          {roleInfo.fellowImposters.map((name, i) => (
                            <React.Fragment key={`${name}-${i}`}>
                              {i > 0 && ', '}
                              <bdi>{name}</bdi>
                            </React.Fragment>
                          ))}
                        </strong>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <strong className="text-emerald-400 block mb-0.5">Innocent Strategy:</strong>
                    Give a subtle clue to prove you know the word without making it obvious to{' '}
                    {imposterCount > 1 ? 'the Imposters' : 'the Imposter'}!
                  </div>
                )}
              </div>

              {/* Tap to Hide Indicator */}
              <div className="pt-1">
                <span className="text-[11px] text-slate-400 flex flex-wrap items-center justify-center gap-1.5">
                  <EyeOff className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="min-w-0 break-words">Tap card anytime to hide</span>
                </span>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-8">
              <div className="w-20 h-20 mb-4 rounded-3xl bg-slate-800/80 border border-slate-700/60 flex items-center justify-center text-rose-400 shadow-xl group-hover:scale-105 transition">
                <Lock className="w-9 h-9" />
              </div>
              {myPlayer && (
                <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1 mb-2.5 rounded-2xl bg-slate-800/90 border border-slate-700/70 text-xs font-semibold text-slate-200 max-w-full min-w-0">
                  <PlayerAvatar avatar={myPlayer.avatar} avatarCustom={myPlayer.avatarCustom} size="xs" />
                  <span className="min-w-0 max-w-full break-words"><bdi>{myPlayer.name}</bdi></span>
                </div>
              )}
              <h2 className="text-2xl font-black text-white mb-2">
                {isDoubleBlind ? 'Word Is Hidden' : 'Role Is Hidden'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-400 max-w-xs mx-auto mb-6">
                {isDoubleBlind
                  ? 'Tap anywhere on this card to reveal your secret word.'
                  : 'Tap anywhere on this card to reveal your secret word and role.'}
              </p>
              <div className="max-w-full px-5 py-2.5 rounded-xl bg-rose-600 text-white font-bold text-xs flex flex-wrap items-center justify-center gap-2 shadow-lg shadow-rose-500/25">
                <Eye className="w-4 h-4 flex-shrink-0" />
                <span className="min-w-0 break-words">Tap to Reveal</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Action Footer (Sticky at bottom so always visible) */}
      <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pt-3 sm:pb-[calc(1rem+env(safe-area-inset-bottom))] [@media(max-height:500px)]:pt-1.5 [@media(max-height:500px)]:pb-[calc(0.25rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-4 px-4 space-y-1.5 sm:space-y-2 [@media(max-height:500px)]:space-y-1 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
        <ScrollFadeBar variant="sticky" />

        {/* Ready Button */}
        {error && (
          <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        <button
          onClick={handleConfirmReady}
          disabled={!hasRevealedOnce || hasConfirmed || Boolean(pendingAction) || !isRoomReady}
          className={`w-full min-h-[44px] px-3 sm:px-4 py-3 sm:py-3.5 [@media(max-height:500px)]:py-2 rounded-2xl font-black text-base [@media(max-height:500px)]:text-sm flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition shadow-xl ${
            hasConfirmed
              ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 cursor-not-allowed shadow-none'
              : !hasRevealedOnce || pendingAction || !isRoomReady
              ? 'bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed shadow-none'
              : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/25 active:scale-[0.99]'
          }`}
        >
          {hasConfirmed ? (
            <>
              <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">Ready! Waiting for others...</span>
            </>
          ) : pendingAction === 'primary' ? (
            <span className="min-w-0 max-w-full break-words">Confirming...</span>
          ) : !hasRevealedOnce ? (
            <>
              <Lock className="w-4 h-4 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">
                {isDoubleBlind ? 'Reveal Word First' : 'Reveal Role First'}
              </span>
            </>
          ) : (
            <span className="min-w-0 max-w-full break-words">Ready</span>
          )}
        </button>

        <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400">
          <span className="whitespace-nowrap">
            Ready: <strong className="text-slate-200">{readyCount}</strong> / {totalPlayers}{' '}
            {totalPlayers === 1 ? 'player' : 'players'}
          </span>
          {gameState?.isHost && totalPlayers > 0 && readyCount < totalPlayers && (
            <button
              type="button"
              disabled={!isRoomReady || Boolean(pendingAction)}
              onClick={handleForceAdvance}
              className={`min-h-[32px] max-w-full px-2.5 py-1 rounded-lg text-[11px] font-bold text-center leading-tight break-words border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                confirmForceAdvance
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-amber-300 border-slate-700'
              }`}
            >
              {pendingAction === 'secondary'
                ? 'Advancing...'
                : confirmForceAdvance
                ? 'Tap Again to Skip Wait'
                : 'Force Advance'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
