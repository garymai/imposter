import React, { useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { Vote, CheckCircle, AlertCircle, Clock } from 'lucide-react';
import KickPlayerButton, { useKickConfirm } from './KickPlayerButton';
import PlayerAvatar from './PlayerAvatar';
import ScrollFadeBar from './ScrollFadeBar';
import { sortSelfFirst } from '../utils/playerOrder';

const EMPTY_PLAYERS = [];

export default function Voting() {
  const { gameState, submitVote, forceAdvance, kickPlayer, isRoomReady, error, errorId } = useSocket();
  const [selectedIds, setSelectedIds] = useState([]);
  const [pendingAction, setPendingAction] = useState(null); // null | 'primary' | 'secondary'
  const [confirmForceAdvance, setConfirmForceAdvance] = useState(false);
  const prevIdToNameRef = useRef(new Map());
  const forceTimerRef = useRef(null);

  const imposterCount = gameState?.settings?.imposterCount || 1;
  const isQuestionMode =
    gameState?.settings?.gameMode === 'questions' || Boolean(gameState?.revealedQuestion);
  const myPlayerId = gameState?.myPlayerId;
  const players = gameState?.players || EMPTY_PLAYERS;
  const isHost = Boolean(gameState?.isHost);
  const activePlayers = players.filter((p) => !p.hasLeft);
  const sortedPlayers = sortSelfFirst(players, (p) => p.id, myPlayerId);
  const myPlayer = players.find((p) => p.id === myPlayerId);
  const submitted = Boolean(myPlayer?.hasVoted);
  const { confirmKickId, kickingIds, handleKickClick } = useKickConfirm({
    players,
    isHost,
    isRoomReady,
    error,
    errorId,
    kickPlayer
  });

  // Candidates to vote for (active round participants except yourself; departed players excluded)
  const candidates = players.filter((p) => p.id !== myPlayerId && !p.hasLeft);
  const fallbackRequiredVotes = Math.max(1, Math.min(imposterCount, Math.max(1, candidates.length)));
  const serverRequiredVotes = Number(gameState?.requiredVotes);
  const requiredVotes =
    Number.isFinite(serverRequiredVotes) && serverRequiredVotes >= 1
      ? Math.max(1, Math.min(Math.floor(serverRequiredVotes), Math.max(1, candidates.length)))
      : fallbackRequiredVotes;

  useEffect(() => {
    const nextNameToCandidateId = new Map();
    for (const c of candidates) {
      if (c.name) {
        nextNameToCandidateId.set(c.name.trim().toLowerCase(), c.id);
      }
    }
    const candidateIds = new Set(candidates.map((c) => c.id));
    const prevMap = prevIdToNameRef.current;

    setSelectedIds((prev) => {
      let changed = false;
      const mapped = [];
      for (const id of prev) {
        let targetId = id;
        if (!candidateIds.has(targetId)) {
          const prevName = prevMap.get(id);
          const remapped = prevName ? nextNameToCandidateId.get(prevName) : null;
          if (remapped && candidateIds.has(remapped)) {
            targetId = remapped;
            changed = true;
          } else {
            changed = true;
            continue;
          }
        }
        if (!mapped.includes(targetId)) {
          mapped.push(targetId);
        } else {
          changed = true;
        }
      }
      if (mapped.length > requiredVotes) {
        return mapped.slice(0, requiredVotes);
      }
      return changed ? mapped : prev;
    });

    const nextIdToName = new Map();
    for (const c of candidates) {
      if (c.name) {
        nextIdToName.set(c.id, c.name.trim().toLowerCase());
      }
    }
    prevIdToNameRef.current = nextIdToName;
  }, [players, myPlayerId, requiredVotes]);

  useEffect(() => {
    if (submitted || !isRoomReady || error) {
      setPendingAction(null);
    }
    if (!isRoomReady || error) {
      setConfirmForceAdvance(false);
      if (forceTimerRef.current) {
        clearTimeout(forceTimerRef.current);
        forceTimerRef.current = null;
      }
    }
  }, [submitted, isRoomReady, error, errorId]);

  useEffect(() => {
    return () => {
      if (forceTimerRef.current) clearTimeout(forceTimerRef.current);
    };
  }, []);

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

  const handleToggleSelect = (targetId) => {
    if (submitted || pendingAction) return;

    if (requiredVotes === 1) {
      setSelectedIds([targetId]);
      return;
    }

    // Multi-vote mode: use functional updater so rapid/same-tick taps never drop selections
    setSelectedIds((prev) => {
      if (prev.includes(targetId)) {
        return prev.filter((id) => id !== targetId);
      }
      if (prev.length < requiredVotes) {
        return [...prev, targetId];
      }
      // If already selected requiredVotes, replace the oldest selection
      return [...prev.slice(1), targetId];
    });
  };

  const handleConfirmVote = () => {
    if (!isRoomReady || selectedIds.length !== requiredVotes || pendingAction || submitted) return;
    setPendingAction('primary');
    submitVote(selectedIds, () => {
      setPendingAction(null);
    });
  };

  const votedCount = activePlayers.filter((p) => p.hasVoted).length;
  const totalPlayers = activePlayers.length;

  useEffect(() => {
    setConfirmForceAdvance(false);
    if (forceTimerRef.current) {
      clearTimeout(forceTimerRef.current);
      forceTimerRef.current = null;
    }
  }, [players.length, isHost, votedCount >= totalPlayers]);

  return (
    <div className="max-w-lg mx-auto w-full p-4 flex-1 flex flex-col justify-between">
      {/* Header */}
      <div className="pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full max-w-full break-words">
            Phase 3: Voting
          </span>
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />
            <span>Discussion & Ballot</span>
          </div>
        </div>

        <div className="text-center mb-6">
          <h1 tabIndex={-1} className="text-2xl sm:text-3xl font-black text-white tracking-tight focus:outline-none">
            Who is the Imposter?
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {requiredVotes === 1 ? (
              <span>Select <strong>1 suspect</strong> to vote out.</span>
            ) : requiredVotes < imposterCount ? (
              <span>Select <strong>{requiredVotes} suspects</strong> to vote out.</span>
            ) : (
              <span>
                There are <strong>{imposterCount} Imposters</strong>! Select <strong>{requiredVotes} suspects</strong>.
              </span>
            )}
          </p>

          {/* Double Blind indicator */}
          {Boolean(gameState?.settings?.doubleBlind) && (
            <div className="mt-2.5">
              <span className="inline-flex flex-wrap items-center justify-center gap-1.5 max-w-full px-3 py-1 rounded-2xl text-xs font-bold bg-indigo-500/20 text-indigo-200 border border-indigo-500/40 break-words">
                <span aria-hidden="true" className="flex-shrink-0">🙈</span>
                <span className="min-w-0 max-w-full break-words">Double Blind — Roles stay hidden until results</span>
              </span>
            </div>
          )}

          {/* If Question Mode, show reminder of revealed question */}
          {gameState?.revealedQuestion && (
            <div className="mt-3 p-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs text-indigo-300">
              <span className="text-slate-300 font-semibold block text-[11px] uppercase tracking-wider mb-0.5">
                The Question Was:
              </span>
              <span dir="auto" className="font-bold text-white break-words block">&ldquo;<bdi dir="auto">{gameState.revealedQuestion}</bdi>&rdquo;</span>
            </div>
          )}

          {/* Selection counter badge */}
          {!submitted && (
            <div className="inline-flex flex-wrap items-center justify-center gap-2 max-w-full mt-3 px-3.5 py-1 rounded-full text-xs font-bold bg-slate-900 border border-slate-800">
              <span>Selected:</span>
              <span
                className={
                  selectedIds.length === requiredVotes
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }
              >
                {selectedIds.length} / {requiredVotes}
              </span>
            </div>
          )}
        </div>

        {/* Suspect Candidate Cards */}
        <div
          className={`grid gap-2 mb-5 ${
            isQuestionMode
              ? 'grid-cols-1'
              : 'grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))]'
          }`}
        >
          {candidates.map((player) => {
            const isSelected = selectedIds.includes(player.id);

            return (
              <button
                key={player.id}
                type="button"
                aria-pressed={isSelected}
                disabled={submitted || Boolean(pendingAction)}
                onClick={() => handleToggleSelect(player.id)}
                className={`min-w-0 ${
                  isQuestionMode ? 'p-3' : 'p-2.5 sm:p-3'
                } rounded-2xl border text-left flex flex-wrap items-center justify-between gap-2 transition-all duration-200 ${
                  submitted || pendingAction ? 'cursor-default opacity-80' : 'active:scale-[0.98]'
                } ${
                  isSelected
                    ? 'bg-rose-500/15 border-rose-500 shadow-lg shadow-rose-950/40 ring-2 ring-rose-500/40'
                    : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 flex-1 min-w-0">
                  <PlayerAvatar avatar={player.avatar} avatarCustom={player.avatarCustom} size="md" />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                      <span className="font-bold text-white text-sm sm:text-base leading-tight min-w-0 max-w-full break-words">
                        <bdi>{player.name}</bdi>
                      </span>
                    </div>
                    {player.answer ? (
                      <div dir="auto" className="mt-1 px-2 py-1 bg-slate-950/80 rounded-lg border border-slate-800 text-xs text-slate-200 break-words whitespace-normal">
                        &ldquo;<bdi dir="auto">{player.answer}</bdi>&rdquo;
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400">Suspect</span>
                    )}
                  </div>
                </div>

                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center border flex-shrink-0 ml-auto transition ${
                    isSelected
                      ? 'bg-rose-600 border-rose-500 text-white'
                      : 'border-slate-700 bg-slate-950'
                  }`}
                >
                  {isSelected && <Vote className="w-3.5 h-3.5" />}
                </div>
              </button>
            );
          })}
        </div>

        {/* Live Voting Progress */}
        <div className="p-3 sm:p-4 bg-slate-900/60 border border-slate-800/80 rounded-2xl">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-slate-400 mb-2.5">
            <span>Votes Submitted</span>
            <strong className="text-slate-200">
              {votedCount} / {totalPlayers} {totalPlayers === 1 ? 'player' : 'players'}
            </strong>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {sortedPlayers.map((p) => {
              const hasLeft = Boolean(p.hasLeft);
              return (
                <div
                  key={p.id}
                  className={`text-xs px-2 py-1 rounded-lg flex flex-wrap items-center gap-1 max-w-full border ${
                    hasLeft
                      ? 'bg-slate-950/80 border-slate-800/80 text-slate-300'
                      : p.hasVoted
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-slate-950 border-slate-800 text-slate-300'
                  }`}
                >
                  <PlayerAvatar avatar={p.avatar} avatarCustom={p.avatarCustom} size="xs" />
                  <span className="min-w-0 max-w-full break-words"><bdi>{p.name}</bdi></span>
                  {hasLeft && <span className="text-xs text-slate-300 flex-shrink-0">(Left)</span>}
                  {!hasLeft && p.hasVoted && <CheckCircle className="w-3 h-3 text-emerald-400 flex-shrink-0" />}
                  {isHost && p.id !== myPlayerId && !hasLeft && (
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
        </div>

      </div>

      {/* Submit Action (Sticky at bottom so always visible) */}
      <div className="sticky bottom-0 z-20 bg-slate-950/95 backdrop-blur-md pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pt-3 sm:pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-slate-800/80 -mx-4 px-4 shadow-[0_-10px_25px_rgba(0,0,0,0.6)]">
        <ScrollFadeBar variant="sticky" />
        {error && (
          <div role="alert" aria-live="assertive" className="mb-2 flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        {submitted ? (
          <div className="py-3.5 text-center rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-bold flex items-center justify-center gap-2">
            <CheckCircle className="w-5 h-5 flex-shrink-0" />
            <span>Ballot Submitted! Waiting for results...</span>
          </div>
        ) : (
          <button
            onClick={handleConfirmVote}
            disabled={selectedIds.length !== requiredVotes || Boolean(pendingAction) || !isRoomReady}
            className={`w-full px-3 sm:px-4 py-2.5 sm:py-3.5 rounded-2xl font-bold text-sm sm:text-base flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition shadow-xl ${
              selectedIds.length === requiredVotes && !pendingAction && isRoomReady
                ? 'bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 text-white shadow-rose-500/25 active:scale-[0.99]'
                : 'bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700/60'
            }`}
          >
            <Vote className="w-5 h-5 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">
              {pendingAction === 'primary'
                ? 'Submitting Ballot...'
                : selectedIds.length === requiredVotes
                ? `Confirm Vote for ${selectedIds.length} Suspect${selectedIds.length > 1 ? 's' : ''}`
                : `Select ${requiredVotes - selectedIds.length} More Suspect${requiredVotes - selectedIds.length > 1 ? 's' : ''}`}
            </span>
          </button>
        )}
        {gameState?.isHost && totalPlayers > 0 && votedCount < totalPlayers && (
          <button
            type="button"
            disabled={!isRoomReady || Boolean(pendingAction)}
            onClick={handleForceAdvance}
            className={`mt-1.5 sm:mt-2 w-full min-h-[36px] px-3 sm:px-4 py-2 rounded-xl text-xs font-bold text-center leading-tight break-words border transition disabled:opacity-40 disabled:cursor-not-allowed ${
              confirmForceAdvance
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-amber-300 border-slate-700'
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
  );
}
