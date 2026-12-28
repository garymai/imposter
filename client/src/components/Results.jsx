import React, { useState, useEffect } from 'react';
import { useSocket } from '../context/SocketContext';
import { RotateCcw, ShieldCheck, Skull, Vote, Award, AlertCircle, LogOut } from 'lucide-react';
import PlayerAvatar from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';
import { sortSelfFirst } from '../utils/playerOrder';

const HINT_LEVEL_NAMES = { 1: 'Vague', 2: 'Balanced', 3: 'Close' };

export default function Results() {
  const { gameState, playAgain, leaveRoom, isRoomReady, error, errorId } = useSocket();
  const [isResetting, setIsResetting] = useState(false);

  const isHost = gameState?.isHost;
  const innocentsWon = gameState?.winner === 'innocents';
  const isMultiImposter = (gameState?.settings?.imposterCount || 1) > 1;
  const winReason = gameState?.winReason;
  const secretWord = gameState?.secretWord;
  const imposterHintLevelLabel = HINT_LEVEL_NAMES[gameState?.imposterHintLevel] || null;
  const players = gameState?.players || [];
  const sortedPlayers = sortSelfFirst(players, (p) => p.id, gameState?.myPlayerId);
  const winningGroup = innocentsWon
    ? (() => {
        const activeInnocents = players.filter((p) => p.role !== 'imposter' && !p.hasLeft);
        return activeInnocents.length > 0
          ? activeInnocents
          : players.filter((p) => p.role !== 'imposter');
      })()
    : players.filter((p) => p.role === 'imposter');
  const winnerAvatarSize =
    winningGroup.length <= 1 ? '2xl' : winningGroup.length <= 4 ? 'xl' : 'md';
  const voteResults = gameState?.voteResults;
  const voteCounts = voteResults?.voteCounts || {};

  useEffect(() => {
    if (!isRoomReady || error || gameState?.phase !== 'results') {
      setIsResetting(false);
    }
  }, [isRoomReady, error, errorId, gameState?.phase]);

  const handlePlayAgain = () => {
    if (!isRoomReady || isResetting) return;
    setIsResetting(true);
    playAgain(() => {
      setIsResetting(false);
    });
  };

  useEffect(() => {
    // Respect user reduced-motion preference before firing confetti
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) return;

    // Trigger celebratory confetti on victory without spawning a blob: worker (blocked by strict CSP)
    let cancelled = false;
    let fire = null;
    import('canvas-confetti')
      .then((mod) => {
        if (cancelled) return;
        const confetti = mod.default || mod;
        fire = confetti.create(null, {
          resize: true,
          useWorker: false
        });
        fire({
          particleCount: 80,
          spread: 70,
          origin: { y: 0.6 },
          disableForReducedMotion: true
        });
      })
      .catch((e) => {
        if (import.meta.env.DEV) {
          console.log('Confetti effect ignored:', e);
        }
      });
    return () => {
      cancelled = true;
      try {
        if (fire) {
          fire.reset();
        }
      } catch {
        // Ignore confetti cleanup errors
      }
    };
  }, []);

  return (
    <div className="max-w-lg mx-auto w-full p-3 sm:p-4 flex-1 flex flex-col justify-between">
      <div className="pb-5">
        {/* Victory Hero Banner */}
        <div
          className={`p-4 sm:p-6 rounded-3xl text-center border shadow-2xl mb-6 relative overflow-hidden ${
            innocentsWon
              ? 'bg-gradient-to-b from-emerald-950/80 to-slate-900 border-emerald-500/50 shadow-emerald-950/50'
              : 'bg-gradient-to-b from-rose-950/80 to-slate-900 border-rose-500/50 shadow-rose-950/50'
          }`}
        >
          {winningGroup.length > 0 ? (
            <div
              aria-hidden="true"
              data-testid="results-winner-avatars"
              className="flex flex-wrap items-center justify-center gap-3 mb-4 pt-4 pb-1"
            >
              {winningGroup.map((winner, idx) => (
                <div
                  key={winner.id}
                  style={{ animationDelay: `${(idx % 6) * 0.18}s` }}
                  className={`p-2 rounded-3xl ring-2 shadow-lg animate-winner-dance ${
                    innocentsWon
                      ? 'bg-emerald-500/10 ring-emerald-400/60 shadow-emerald-950/60'
                      : 'bg-rose-500/10 ring-rose-400/60 shadow-rose-950/60'
                  }`}
                >
                  <PlayerAvatar
                    avatar={winner.avatar}
                    avatarCustom={winner.avatarCustom}
                    size={winnerAvatarSize}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div aria-hidden="true" className="w-20 h-20 mx-auto mb-3 mt-2 rounded-3xl bg-slate-900/60 border border-slate-700/50 flex items-center justify-center text-4xl shadow-inner animate-winner-dance">
              {innocentsWon ? '🎉' : '🕵️‍♂️'}
            </div>
          )}

          <span
            className={`text-xs font-black uppercase tracking-widest px-3 py-1 rounded-full border mb-2 inline-block max-w-full break-words ${
              innocentsWon
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
            }`}
          >
            Game Concluded
          </span>

          <h1 tabIndex={-1} className="text-[clamp(1.25rem,7vw,2.25rem)] leading-tight break-words font-black text-white tracking-tight mt-1 focus:outline-none">
            {innocentsWon ? 'Innocents Win!' : isMultiImposter ? 'Imposters Win!' : 'Imposter Wins!'}
          </h1>

          <p dir="auto" className="text-xs sm:text-sm text-slate-300 mt-2 max-w-sm mx-auto leading-relaxed break-words">
            {winReason}
          </p>

          {/* Revealed Secret Word OR Paired Questions */}
          {gameState?.settings?.gameMode === 'questions' ? (
            <div className="mt-5 space-y-2.5 text-left">
              <div className="p-3.5 bg-slate-950/90 border border-slate-800 rounded-2xl">
                <span className="text-[11px] uppercase tracking-widest font-black text-emerald-400 block mb-0.5">
                  <span aria-hidden="true">🛡️</span> Normal Question (Innocents)
                </span>
                <span dir="auto" className="text-sm sm:text-base font-bold text-white block leading-snug break-words">
                  &ldquo;<bdi dir="auto">{gameState.revealedQuestion}</bdi>&rdquo;
                </span>
              </div>
              <div className="p-3.5 bg-slate-950/90 border border-rose-500/40 rounded-2xl">
                <span className="text-[11px] uppercase tracking-widest font-black text-rose-400 block mb-0.5">
                  <span aria-hidden="true">🕵️‍♂️</span> Imposter Question (Secret)
                </span>
                <span dir="auto" className="text-sm sm:text-base font-bold text-rose-200 block leading-snug break-words">
                  &ldquo;<bdi dir="auto">{gameState.imposterQuestion}</bdi>&rdquo;
                </span>
              </div>

              {gameState?.questionAuthor && (
                <div className="text-center pt-1">
                  <span className="inline-flex flex-wrap items-center justify-center gap-1.5 max-w-full px-3 py-1 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-bold">
                    <span aria-hidden="true" className="flex-shrink-0">⭐</span>
                    <span className="min-w-0 max-w-full break-words">Prompt written by <bdi>{gameState.questionAuthor}</bdi></span>
                  </span>
                </div>
              )}
            </div>
          ) : gameState?.imposterWord ? (
            <div className="mt-5 space-y-2.5 text-left">
              <div className="p-3.5 bg-slate-950/90 border border-slate-800 rounded-2xl">
                <span className="text-[11px] uppercase tracking-widest font-black text-emerald-400 block mb-0.5">
                  <span aria-hidden="true">🛡️</span> Innocent Word
                </span>
                <span dir="auto" className="text-xl sm:text-2xl font-black text-white tracking-wider break-words block">
                  <bdi dir="auto">{secretWord}</bdi>
                </span>
              </div>
              <div className="p-3.5 bg-slate-950/90 border border-rose-500/40 rounded-2xl">
                <span className="text-[11px] uppercase tracking-widest font-black text-rose-400 block mb-0.5">
                  <span aria-hidden="true">🕵️‍♂️</span> Imposter Decoy Word
                </span>
                <span dir="auto" className="text-xl sm:text-2xl font-black text-rose-200 tracking-wider break-words block">
                  <bdi dir="auto">{gameState.imposterWord}</bdi>
                </span>
              </div>
            </div>
          ) : gameState?.imposterHint ? (
            <div className="mt-5 space-y-2.5 text-left">
              <div className="p-3.5 bg-slate-950/90 border border-slate-800 rounded-2xl">
                <span className="text-[11px] uppercase tracking-widest font-black text-emerald-400 block mb-0.5">
                  <span aria-hidden="true">🛡️</span> Secret Word
                </span>
                <span dir="auto" className="text-xl sm:text-2xl font-black text-white tracking-wider break-words block">
                  <bdi dir="auto">{secretWord}</bdi>
                </span>
              </div>
              <div
                data-testid="results-hero-imposter-hint"
                className="p-3.5 bg-slate-950/90 border border-amber-500/40 rounded-2xl"
              >
                <span className="text-[11px] uppercase tracking-widest font-black text-amber-300 block mb-0.5">
                  <span aria-hidden="true">💡</span> {isMultiImposter ? 'Imposters’ Clue Hint' : 'Imposter Clue Hint'}
                  {imposterHintLevelLabel ? ` (${imposterHintLevelLabel})` : ''}
                </span>
                <span dir="auto" className="text-xl sm:text-2xl font-black text-amber-100 tracking-wider break-words block">
                  <bdi dir="auto">{gameState.imposterHint}</bdi>
                </span>
              </div>
            </div>
          ) : (
            <div className="mt-5 p-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl inline-block w-full">
              <span className="text-xs uppercase tracking-widest font-semibold text-slate-400 block mb-1">
                The Secret Word Was
              </span>
              <span dir="auto" className="text-2xl sm:text-3xl font-black text-white tracking-wider break-words block">
                {secretWord}
              </span>
            </div>
          )}
        </div>

        {/* Players & Roles Breakdown */}
        <div className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3 px-1 flex items-center gap-1.5">
            <Award className="w-4 h-4 text-slate-400 flex-shrink-0" />
            <span>Players, Roles & Votes</span>
          </h2>

          <div className="space-y-2">
            {sortedPlayers.map((player) => {
              const isImp = player.role === 'imposter';
              const votesReceived = voteCounts[player.id] || 0;
              const isAccused = voteResults?.accusedIds?.includes(player.id);
              const isTied = voteResults?.tied && voteResults?.tiedIds?.includes(player.id);

              const hasLeft = Boolean(player.hasLeft);

              return (
                <article
                  key={player.id}
                  className={`p-2.5 sm:p-3 rounded-2xl border flex flex-col gap-1.5 transition ${
                    hasLeft
                      ? 'bg-slate-950/80 border-slate-800/80'
                      : isImp
                      ? 'bg-rose-950/20 border-rose-500/40'
                      : 'bg-slate-900 border-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2.5 flex-1 min-w-[min(100%,10rem)]">
                      <PlayerAvatar avatar={player.avatar} avatarCustom={player.avatarCustom} size="md" />
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                          <h3 className="font-bold text-white text-sm min-w-0 max-w-full break-words">
                            <bdi>{player.name}</bdi>
                          </h3>
                          {player.id === gameState.myPlayerId && (
                            <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 flex-shrink-0">
                              You
                            </span>
                          )}
                          {hasLeft && (
                            <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 flex-shrink-0">
                              Left
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-0.5">
                          {isImp ? (
                            <span className="text-xs font-bold text-rose-400 flex items-center gap-1">
                              <Skull className="w-3 h-3 flex-shrink-0" /> Imposter
                            </span>
                          ) : (
                            <span className="text-xs font-bold text-emerald-400 flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3 flex-shrink-0" /> Innocent
                            </span>
                          )}
                          {isAccused && (
                            <span className="text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-1.5 rounded">
                              Accused
                            </span>
                          )}
                          {isTied && (
                            <span className="text-[11px] font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/20 px-1.5 rounded">
                              Tied
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Vote Count Badge */}
                    <div className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-xl bg-slate-950 border border-slate-800 text-xs font-bold flex-shrink-0 max-w-full ml-auto">
                      <Vote className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                      <span className="text-slate-200 min-w-0 break-words">{votesReceived} vote{votesReceived !== 1 ? 's' : ''}</span>
                    </div>
                  </div>

                  {/* Display answer full width below header row */}
                  {player.answer && (
                    <div className="w-full px-2.5 py-1.5 bg-slate-950/80 rounded-lg border border-slate-800/80 text-xs text-slate-200 break-words">
                      <span className="text-slate-300 font-semibold text-[11px] block">Answer:</span>
                      <span dir="auto" className="font-bold block">&ldquo;<bdi dir="auto">{player.answer}</bdi>&rdquo;</span>
                    </div>
                  )}

                  {/* Display Classic imposter clue hint full width below header row */}
                  {isImp && player.imposterHint && (
                    <div
                      data-testid="results-player-imposter-hint"
                      className="w-full px-2.5 py-1.5 bg-amber-950/30 rounded-lg border border-amber-500/30 text-xs text-amber-100 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 break-words"
                    >
                      <span aria-hidden="true" className="flex-shrink-0">💡</span>
                      <span className="text-amber-300 font-semibold text-[11px] uppercase tracking-wider">
                        Clue Hint{imposterHintLevelLabel ? ` (${imposterHintLevelLabel})` : ''}:
                      </span>
                      <span dir="auto" className="font-bold text-amber-100 min-w-0 max-w-full break-words">
                        <bdi dir="auto">{player.imposterHint}</bdi>
                      </span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </div>

      {/* Host Rematch Button (Sticky at bottom so always visible) */}
      <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pt-3 sm:pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-3 px-3 sm:-mx-4 sm:px-4 space-y-1.5 sm:space-y-2 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
        <ScrollFadeBar variant="sticky" />
        {error && (
          <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        {isHost ? (
          <button
            disabled={!isRoomReady || isResetting}
            onClick={handlePlayAgain}
            className="w-full px-3 sm:px-4 py-2.5 sm:py-4 rounded-2xl font-bold text-sm sm:text-base bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-400 text-white shadow-xl shadow-rose-500/25 flex flex-wrap items-center justify-center gap-2 text-center leading-tight active:scale-[0.99] transition"
          >
            <RotateCcw className="w-5 h-5 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{isResetting ? 'Returning to Lobby...' : 'Play Again (Same Room)'}</span>
          </button>
        ) : (
          <div className="text-center py-2.5 sm:py-3 bg-slate-900 border border-slate-800 rounded-2xl animate-pulse">
            <p className="text-slate-300 text-xs sm:text-sm font-medium">
              Waiting for the host to start another round...
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={leaveRoom}
          className="w-full min-h-[36px] px-3 sm:px-4 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:text-rose-300 bg-slate-900 hover:bg-slate-800 border border-slate-800 flex flex-wrap items-center justify-center gap-1.5 text-center leading-tight transition"
        >
          <LogOut className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="min-w-0 max-w-full break-words">Leave Room</span>
        </button>
      </div>
    </div>
  );
}
