import React, { useState, useEffect, useRef, useCallback } from 'react';
import { UserX, Loader2 } from 'lucide-react';

export function useKickConfirm({ players, isHost, isRoomReady, error, errorId, kickPlayer }) {
  const [confirmKickId, setConfirmKickId] = useState(null);
  const [kickingIds, setKickingIds] = useState(() => new Set());
  const kickingIdsRef = useRef(new Set());
  const kickTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  const clearTimer = useCallback(() => {
    if (kickTimerRef.current) {
      clearTimeout(kickTimerRef.current);
      kickTimerRef.current = null;
    }
  }, []);

  const resetConfirmKick = useCallback(() => {
    clearTimer();
    setConfirmKickId(null);
  }, [clearTimer]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  // Reset armed kick confirmation and prune in-flight IDs on disconnect/rejoin, host loss, or target removal
  useEffect(() => {
    if (!isRoomReady || !isHost) {
      resetConfirmKick();
      if (kickingIdsRef.current.size > 0) {
        kickingIdsRef.current = new Set();
        setKickingIds(new Set());
      }
      return;
    }
    const list = players || [];
    if (confirmKickId) {
      const target = list.find((p) => p.id === confirmKickId);
      if (!target || target.hasLeft) {
        resetConfirmKick();
      }
    }
    if (kickingIdsRef.current.size > 0) {
      let changed = false;
      const next = new Set(kickingIdsRef.current);
      for (const id of next) {
        const target = list.find((p) => p.id === id);
        if (!target || target.hasLeft) {
          next.delete(id);
          changed = true;
        }
      }
      if (changed) {
        kickingIdsRef.current = next;
        setKickingIds(next);
      }
    }
  }, [isRoomReady, isHost, players, confirmKickId, resetConfirmKick]);

  // Disarm kick confirmation only when a new error arrives (not when arming while an existing toast is visible)
  useEffect(() => {
    if (error) {
      resetConfirmKick();
    }
  }, [error, errorId, resetConfirmKick]);

  useEffect(() => {
    resetConfirmKick();
  }, [players?.length, resetConfirmKick]);

  const handleKickClick = useCallback(
    (targetId) => {
      if (!isRoomReady || !isHost || kickingIdsRef.current.has(targetId)) return;
      if (confirmKickId === targetId) {
        resetConfirmKick();
        const next = new Set(kickingIdsRef.current);
        next.add(targetId);
        kickingIdsRef.current = next;
        setKickingIds(next);
        kickPlayer(targetId, () => {
          if (!isMountedRef.current) return;
          if (!kickingIdsRef.current.has(targetId)) return;
          const updated = new Set(kickingIdsRef.current);
          updated.delete(targetId);
          kickingIdsRef.current = updated;
          setKickingIds(updated);
        });
        return;
      }
      setConfirmKickId(targetId);
      clearTimer();
      kickTimerRef.current = setTimeout(() => {
        setConfirmKickId(null);
        kickTimerRef.current = null;
      }, 3000);
    },
    [isRoomReady, isHost, confirmKickId, resetConfirmKick, kickPlayer, clearTimer]
  );

  return { confirmKickId, kickingIds, handleKickClick, resetConfirmKick };
}

export default function KickPlayerButton({
  playerId,
  playerName,
  isArmed,
  isPending = false,
  disabled,
  onKick
}) {
  return (
    <button
      type="button"
      disabled={disabled || isPending}
      aria-busy={isPending || undefined}
      onClick={() => onKick(playerId)}
      title={
        isPending
          ? `Kicking ${playerName}...`
          : isArmed
          ? `Tap again to kick ${playerName}`
          : `Kick ${playerName}`
      }
      aria-label={
        isPending
          ? `Kicking ${playerName}...`
          : isArmed
          ? `Confirm kick ${playerName}`
          : `Kick ${playerName}`
      }
      className={`min-h-[32px] min-w-[32px] px-1.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 flex-shrink-0 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40 disabled:cursor-not-allowed ${
        isPending
          ? 'bg-rose-600/60 text-white border-rose-400/60 px-2'
          : isArmed
          ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-400 px-2'
          : 'bg-slate-950/60 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border-slate-700 hover:border-rose-500/40'
      }`}
    >
      {isPending ? (
        <>
          <Loader2 className="w-3.5 h-3.5 flex-shrink-0 animate-spin" />
          <span>Kicking...</span>
        </>
      ) : (
        <>
          <UserX className="w-3.5 h-3.5 flex-shrink-0" />
          {isArmed && <span>Kick?</span>}
        </>
      )}
    </button>
  );
}
