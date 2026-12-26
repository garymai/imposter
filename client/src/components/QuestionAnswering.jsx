import React, { useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { Send, CheckCircle2, Eye, EyeOff, Lock, Users, AlertCircle } from 'lucide-react';
import KickPlayerButton, { useKickConfirm } from './KickPlayerButton';
import PlayerAvatar from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';
import { sortSelfFirst } from '../utils/playerOrder';

export default function QuestionAnswering() {
  const { gameState, submitAnswer, forceAdvance, kickPlayer, isRoomReady, error, errorId } = useSocket();
  const [answerInput, setAnswerInput] = useState('');
  const [isRevealed, setIsRevealed] = useState(true);
  const [pendingAction, setPendingAction] = useState(null); // null | 'primary' | 'secondary'
  const [confirmForceAdvance, setConfirmForceAdvance] = useState(false);
  const forceTimerRef = useRef(null);

  const roleInfo = gameState?.roleInfo;
  const question = roleInfo?.question;
  const category = roleInfo?.category;
  const players = gameState?.players || [];
  const activePlayers = players.filter((p) => !p.hasLeft);
  const sortedPlayers = sortSelfFirst(players, (p) => p.id, gameState?.myPlayerId);
  const myPlayer = players.find((p) => p.id === gameState?.myPlayerId);
  const hasSubmitted = Boolean(myPlayer?.hasAnswered);
  const submittedAnswer = roleInfo?.myAnswer || answerInput.trim();
  const answeredCount = activePlayers.filter((p) => p.hasAnswered).length;
  const totalPlayers = activePlayers.length;
  const isHost = Boolean(gameState?.isHost);
  const { confirmKickId, kickingIds, handleKickClick } = useKickConfirm({
    players,
    isHost,
    isRoomReady,
    error,
    errorId,
    kickPlayer
  });

  useEffect(() => {
    if (hasSubmitted || !isRoomReady || error) {
      setPendingAction(null);
    }
    if (!isRoomReady || error) {
      setConfirmForceAdvance(false);
      if (forceTimerRef.current) {
        clearTimeout(forceTimerRef.current);
        forceTimerRef.current = null;
      }
    }
  }, [hasSubmitted, isRoomReady, error, errorId]);

  useEffect(() => {
    setConfirmForceAdvance(false);
    if (forceTimerRef.current) {
      clearTimeout(forceTimerRef.current);
      forceTimerRef.current = null;
    }
  }, [players.length, isHost, answeredCount >= totalPlayers]);

  useEffect(() => {
    return () => {
      if (forceTimerRef.current) clearTimeout(forceTimerRef.current);
    };
  }, []);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isRoomReady || !answerInput.trim() || pendingAction || hasSubmitted) return;
    setPendingAction('primary');
    submitAnswer(answerInput.trim(), () => {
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

  return (
    <div className="max-w-lg mx-auto w-full p-4 flex-1 flex flex-col justify-between select-none">
      {/* Header */}
      <div className="text-center pt-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full inline-block max-w-full break-words">
          Phase 1: Question Round
        </span>
        <h1 tabIndex={-1} className="text-xl sm:text-2xl font-black text-white mt-1.5 focus:outline-none">
          Your Secret Question
        </h1>
        <p className="text-xs text-slate-400 mt-0.5">
          Answer the question shown on your screen. Keep it private!
        </p>
      </div>

      {/* Secret Question Card */}
      <div className="my-auto py-2">
        <div
          className={`rounded-3xl p-5 sm:p-6 transition-all duration-300 border shadow-2xl relative overflow-hidden min-h-[220px] flex flex-col justify-between ${
            isRevealed
              ? 'bg-gradient-to-b from-indigo-950/70 via-slate-900 to-slate-950 border-indigo-500/50 shadow-indigo-950/50 ring-2 ring-indigo-500/20'
              : 'bg-slate-900/90 border-slate-800'
          }`}
        >
          {isRevealed ? (
            <div className="flex-1 flex flex-col justify-between text-center space-y-4 animate-in fade-in zoom-in-95 duration-200">
              {/* Category Badge */}
              <div className="flex items-center justify-between gap-2 min-w-0">
                {category ? (
                  <div className="inline-flex flex-wrap items-center gap-1.5 min-w-0 max-w-full px-3 py-1 rounded-2xl bg-slate-800/80 border border-slate-700/60 text-xs font-semibold text-slate-300">
                    <span aria-hidden="true" className="flex-shrink-0">{category.icon}</span>
                    <span className="min-w-0 max-w-full break-words">{category.name}</span>
                  </div>
                ) : <div />}
                <button
                  type="button"
                  onClick={() => setIsRevealed(false)}
                  className="flex-shrink-0 min-h-[32px] min-w-[32px] flex items-center justify-center text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition"
                  title="Hide question"
                  aria-label="Hide question"
                >
                  <EyeOff className="w-4 h-4" />
                </button>
              </div>

              {/* Question Text Box */}
              <div className="py-4 px-4 rounded-2xl bg-slate-950/90 border border-slate-800/90 shadow-inner my-2">
                <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-widest block mb-1">
                  Question
                </span>
                <div dir="auto" className="text-lg sm:text-xl font-bold text-white tracking-wide leading-relaxed break-words">
                  &ldquo;<bdi dir="auto">{question || 'Loading question...'}</bdi>&rdquo;
                </div>
              </div>

              {/* Hint */}
              <p className="text-[11px] text-slate-400">
                <span aria-hidden="true">💡</span> Tip: Give an answer that proves you belong without being overly obvious!
              </p>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsRevealed(true)}
              className="w-full flex-1 flex flex-col items-center justify-center text-center py-8 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-2xl"
            >
              <div className="w-16 h-16 mb-3 rounded-2xl bg-slate-800/80 border border-slate-700 flex items-center justify-center text-indigo-400 shadow-lg">
                <Lock className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-black text-white mb-1">Question Is Hidden</h2>
              <p className="text-xs text-slate-400 max-w-xs mb-4">
                Tap anywhere to reveal your secret question
              </p>
              <div className="max-w-full px-4 py-2 rounded-xl bg-indigo-600 text-white font-bold text-xs flex flex-wrap items-center justify-center gap-1.5 shadow-md shadow-indigo-600/30">
                <Eye className="w-4 h-4 flex-shrink-0" />
                <span className="min-w-0 break-words">Tap to Reveal</span>
              </div>
            </button>
          )}
        </div>

        {/* Answering Form or Confirmation */}
        <div className="mt-4">
          {hasSubmitted ? (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl text-center space-y-2 animate-in fade-in">
              <div className="inline-flex flex-wrap items-center justify-center gap-2 max-w-full text-emerald-400 font-bold text-sm">
                <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                <span className="min-w-0 break-words">Answer Submitted!</span>
              </div>
              <div dir="auto" className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-xl text-slate-200 font-semibold text-sm break-words">
                &ldquo;<bdi dir="auto">{submittedAnswer}</bdi>&rdquo;
              </div>
              <p className="text-xs text-slate-400">
                Waiting for remaining players to submit their answers...
              </p>
            </div>
          ) : (
            <form noValidate onSubmit={handleSubmit} className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5 px-1">
                  <label htmlFor="qa-answer-input" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Your Answer
                  </label>
                  <span className="text-xs text-slate-300 font-mono">
                    {answerInput.length}/100
                  </span>
                </div>
                <input
                  id="qa-answer-input"
                  type="text"
                  dir="auto"
                  required
                  maxLength={100}
                  placeholder="Type a short answer..."
                  value={answerInput}
                  disabled={Boolean(pendingAction) || !isRoomReady}
                  onChange={(e) => setAnswerInput(e.target.value)}
                  className="w-full px-4 py-3.5 bg-slate-900 border border-slate-800 rounded-2xl text-white placeholder-slate-400 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-400 transition text-base"
                />
              </div>

              <button
                type="submit"
                disabled={!answerInput.trim() || Boolean(pendingAction) || !isRoomReady}
                className={`w-full px-3 sm:px-4 py-3.5 rounded-2xl font-bold text-base flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition shadow-xl ${
                  answerInput.trim() && !pendingAction && isRoomReady
                    ? 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-indigo-500/25 active:scale-[0.99]'
                    : 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700/60'
                }`}
              >
                <Send className="w-4 h-4 flex-shrink-0" />
                <span className="min-w-0 max-w-full break-words">{pendingAction === 'primary' ? 'Submitting...' : 'Submit Answer'}</span>
              </button>
            </form>
          )}

          {error && (
            <div role="alert" aria-live="assertive" className="mt-3 flex items-center gap-2 p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span className="min-w-0 max-w-full break-words">{error}</span>
            </div>
          )}
        </div>

        {/* Live Submission Progress */}
        <div className="mt-4 p-3 bg-slate-900/60 border border-slate-800/80 rounded-2xl">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-slate-400 mb-2">
            <span className="flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-indigo-400 flex-shrink-0" />
              <span>Answers Submitted</span>
            </span>
            <strong className="text-slate-200">
              {answeredCount} / {totalPlayers}
            </strong>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {sortedPlayers.map((p) => {
              const hasLeft = Boolean(p.hasLeft);
              return (
                <div
                  key={p.id}
                  className={`text-xs px-2 py-1 rounded-lg flex flex-wrap items-center gap-1 max-w-full border transition ${
                    hasLeft
                      ? 'bg-slate-950/80 border-slate-800/80 text-slate-300'
                      : p.hasAnswered
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-950 border-slate-800 text-slate-300'
                  }`}
                >
                  <PlayerAvatar avatar={p.avatar} avatarCustom={p.avatarCustom} size="xs" />
                  <span className="min-w-0 max-w-full break-words"><bdi>{p.name}</bdi></span>
                  {hasLeft && <span className="text-xs text-slate-300 flex-shrink-0">(Left)</span>}
                  {!hasLeft && p.hasAnswered && <CheckCircle2 className="w-3 h-3 text-emerald-400 flex-shrink-0" />}
                  {isHost && p.id !== gameState?.myPlayerId && !hasLeft && (
                    <KickPlayerButton
                      playerId={p.id}
                      playerName={p.name}
                      isArmed={confirmKickId === p.id}
                      isPending={kickingIds.has(p.id)}
                      disabled={!isRoomReady}
                      onKick={handleKickClick}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {gameState?.isHost && totalPlayers > 0 && answeredCount < totalPlayers && (
            <button
              type="button"
              disabled={!isRoomReady || Boolean(pendingAction)}
              onClick={handleForceAdvance}
              className={`mt-2.5 w-full min-h-[36px] px-3 sm:px-4 py-2 rounded-xl text-xs font-bold text-center leading-tight break-words border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                confirmForceAdvance
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-slate-950/60 hover:bg-slate-800 text-slate-300 hover:text-amber-300 border-slate-700'
              }`}
            >
              {pendingAction === 'secondary'
                ? 'Advancing...'
                : confirmForceAdvance
                ? 'Tap Again to Force Advance'
                : 'Host: Skip Waiting (Force Advance)'}
            </button>
          )}
        </div>
      </div>

      {/* Footer info */}
      <div className="text-center text-[11px] text-slate-400 py-1">
        {Boolean(gameState?.settings?.doubleBlind)
          ? 'Once everyone answers, all answers will be revealed — roles and the majority question stay hidden!'
          : 'Once everyone answers, the question and answers will be revealed for group debate!'}
      </div>
      <ScrollFadeBar variant="fixed" />
    </div>
  );
}
