import React, { useState, useEffect } from 'react';
import { useSocket } from '../context/SocketContext';
import { MessageSquare, Vote, AlertTriangle, ShieldCheck, Skull, Eye, EyeOff, AlertCircle } from 'lucide-react';
import KickPlayerButton, { useKickConfirm } from './KickPlayerButton';
import PlayerAvatar from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';
import { sortSelfFirst } from '../utils/playerOrder';

export default function QuestionReveal() {
  const { gameState, startVoting, kickPlayer, isRoomReady, error, errorId } = useSocket();
  const [isPending, setIsPending] = useState(false);
  const [showMyQuestion, setShowMyQuestion] = useState(false);

  const isHost = gameState?.isHost;
  const players = gameState?.players || [];
  const revealedQuestion = gameState?.revealedQuestion;
  const answers = gameState?.answers || [];
  const roleInfo = gameState?.roleInfo;
  const isDoubleBlind = Boolean(gameState?.settings?.doubleBlind) || roleInfo?.role === 'player';
  const isImposter = !isDoubleBlind && roleInfo?.role === 'imposter';
  const myPlayerId = gameState?.myPlayerId;
  const sortedAnswers = sortSelfFirst(answers, (a) => a.playerId, myPlayerId);
  const imposterCount = gameState?.settings?.imposterCount || 1;
  const { confirmKickId, kickingIds, handleKickClick } = useKickConfirm({
    players,
    isHost,
    isRoomReady,
    error,
    errorId,
    kickPlayer
  });

  useEffect(() => {
    setIsPending(false);
  }, [gameState?.phase]);

  useEffect(() => {
    if (!isRoomReady || error) {
      setIsPending(false);
    }
  }, [isRoomReady, error, errorId]);

  const handleStartVoting = () => {
    if (!isRoomReady || isPending) return;
    setIsPending(true);
    startVoting(() => {
      setIsPending(false);
    });
  };

  return (
    <div className="max-w-lg mx-auto w-full p-4 flex-1 flex flex-col justify-between">
      <div className="pb-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full max-w-full break-words">
            Phase 2: Discussion
          </span>
          <div className="text-xs text-indigo-400 flex items-center gap-1 font-semibold">
            <MessageSquare className="w-3.5 h-3.5 flex-shrink-0" />
            <span>Debate Time!</span>
          </div>
        </div>

        {/* Revealed Normal Question Hero Card */}
        <div className="p-5 sm:p-6 rounded-3xl bg-gradient-to-b from-indigo-950/80 via-slate-900 to-slate-950 border border-indigo-500/40 shadow-xl mb-4 text-center">
          <span className="text-[11px] font-black uppercase tracking-widest text-indigo-400 block mb-1">
            {isDoubleBlind ? 'Double Blind Discussion' : 'The Revealed Question Is'}
          </span>
          {isDoubleBlind ? (
            <h1 tabIndex={-1} className="text-xl sm:text-2xl font-black text-white tracking-tight leading-snug break-words focus:outline-none">
              Who Had the Odd Question?
            </h1>
          ) : (
            <h1 tabIndex={-1} dir="auto" className="text-xl sm:text-2xl font-black text-white tracking-tight leading-snug break-words focus:outline-none">
              &ldquo;<bdi dir="auto">{revealedQuestion}</bdi>&rdquo;
            </h1>
          )}

          <div className="mt-3 p-2.5 bg-slate-950/80 border border-slate-800 rounded-xl text-xs text-slate-300 flex items-center justify-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <span className="min-w-0 break-words">
              {isDoubleBlind ? (
                <>
                  {imposterCount > 1 ? `${imposterCount} players` : 'One player'} answered a{' '}
                  <strong>different secret question</strong> — and nobody knows who! Compare answers and debate to figure out who stands out.
                </>
              ) : (
                <>
                  {imposterCount > 1 ? `${imposterCount} players` : 'One player'} answered a{' '}
                  <strong>completely different secret question</strong>!
                </>
              )}
            </span>
          </div>
        </div>

        {/* Private Role Alert OR Double Blind Private Prompt Reminder */}
        <div className="mb-4">
          {isDoubleBlind ? (
            <div className="p-3.5 rounded-2xl bg-indigo-500/15 border border-indigo-500/40 text-left space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-indigo-200 min-w-0 break-words">
                  Your Secret Question (Keep Private)
                </span>
                <button
                  type="button"
                  aria-pressed={showMyQuestion}
                  onClick={() => setShowMyQuestion((prev) => !prev)}
                  className="min-h-[32px] max-w-full text-xs px-2.5 py-1.5 rounded-lg bg-slate-900/90 text-slate-200 hover:text-white flex items-center gap-1.5 border border-slate-700 flex-shrink-0"
                >
                  {showMyQuestion ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Hide Question</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Peek Question</span>
                    </>
                  )}
                </button>
              </div>
              {showMyQuestion && (
                <p dir="auto" className="text-xs text-slate-200 bg-slate-950/80 border border-slate-800 rounded-xl px-3 py-2 break-words">
                  &ldquo;<bdi dir="auto">{roleInfo?.myQuestion}</bdi>&rdquo;
                </p>
              )}
            </div>
          ) : isImposter ? (
            <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/40 text-left">
              <div className="flex items-center gap-2 text-rose-400 font-bold text-xs uppercase tracking-wide mb-1">
                <Skull className="w-4 h-4 flex-shrink-0" />
                <span>{imposterCount > 1 ? 'You are an Imposter!' : 'You are the Imposter!'}</span>
              </div>
              <p className="text-xs text-slate-300 break-words">
                Your question was: <strong dir="auto" className="text-white">&ldquo;<bdi dir="auto">{roleInfo?.myQuestion}</bdi>&rdquo;</strong>.
              </p>
              {roleInfo?.fellowImposters?.length > 0 && (
                <p className="text-xs text-amber-300 mt-1 break-words">
                  <span aria-hidden="true">🤝</span> Fellow {roleInfo.fellowImposters.length > 1 ? 'Imposters' : 'Imposter'}:{' '}
                  <strong>
                    {roleInfo.fellowImposters.map((name, i) => (
                      <React.Fragment key={`${name}-${i}`}>
                        {i > 0 && ', '}
                        <bdi>{name}</bdi>
                      </React.Fragment>
                    ))}
                  </strong>
                </p>
              )}
              <p className="text-[11px] text-rose-300/90 mt-1 font-medium">
                Bluff! Defend your answer and convince the group it makes sense for the revealed question!
              </p>
            </div>
          ) : (
            <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 text-emerald-400 font-semibold">
                <ShieldCheck className="w-4 h-4 flex-shrink-0" />
                <span className="min-w-0 break-words">You are Innocent. Find out whose answer is suspicious!</span>
              </div>
            </div>
          )}
        </div>

        {/* Answers List */}
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5 px-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <span>Submitted Answers ({answers.length})</span>
            <span className="text-[11px] text-slate-400 font-normal">Cross-examine each other!</span>
          </h2>

          <div className="space-y-2">
            {sortedAnswers.map((item) => {
              const isMe = item.playerId === myPlayerId;
              const playerObj = gameState?.players?.find((p) => p.id === item.playerId);
              const hasLeft = Boolean(playerObj?.hasLeft);

              return (
                <div
                  key={item.playerId}
                  className={`p-3 sm:p-4 rounded-2xl border transition-all ${
                    hasLeft
                      ? 'bg-slate-950/80 border-slate-800/80'
                      : isMe
                      ? 'bg-indigo-950/20 border-indigo-500/40 shadow-sm'
                      : 'bg-slate-900/90 border-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 min-w-0">
                    <div className="flex items-center gap-2 min-w-[min(100%,9rem)] flex-1">
                      <PlayerAvatar avatar={item.avatar} avatarCustom={item.avatarCustom} size="sm" />
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-1">
                        <span className="font-bold text-sm text-white min-w-0 max-w-full break-words"><bdi>{item.name}</bdi></span>
                        {isMe && (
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
                    </div>
                    {isHost && !isMe && !hasLeft && (
                      <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0 ml-auto max-w-full">
                        <KickPlayerButton
                          playerId={item.playerId}
                          playerName={item.name}
                          isArmed={confirmKickId === item.playerId}
                          isPending={kickingIds.has(item.playerId)}
                          disabled={!isRoomReady}
                          onKick={handleKickClick}
                        />
                      </div>
                    )}
                  </div>

                  <div dir="auto" className="text-sm sm:text-base font-bold text-slate-100 bg-slate-950/80 px-3 py-2 rounded-xl border border-slate-800/80 tracking-wide break-words">
                    {item.answer ? (
                      <>&ldquo;<bdi dir="auto">{item.answer}</bdi>&rdquo;</>
                    ) : (
                      <span className="italic text-slate-300 text-sm font-medium">
                        {hasLeft ? 'Left — no answer submitted' : 'No answer submitted'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

      </div>

      {/* Control Actions (Sticky at bottom) */}
      <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-4 px-4 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
        <ScrollFadeBar variant="sticky" />
        {error && (
          <div role="alert" aria-live="assertive" className="mb-2 flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        {isHost ? (
          <button
            disabled={!isRoomReady || isPending}
            onClick={handleStartVoting}
            className="w-full px-3 sm:px-4 py-3.5 sm:py-4 rounded-2xl font-bold text-base bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-400 text-white shadow-lg shadow-rose-500/25 flex flex-wrap items-center justify-center gap-2 text-center leading-tight active:scale-[0.99] transition"
          >
            <Vote className="w-5 h-5 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{isPending ? 'Starting Voting...' : 'Start Imposter Voting'}</span>
          </button>
        ) : (
          <div className="text-center py-3 bg-slate-900 border border-slate-800 rounded-2xl animate-pulse">
            <p className="text-slate-400 text-xs sm:text-sm font-medium">
              Discuss with your friends! The host will start voting when everyone is ready.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
