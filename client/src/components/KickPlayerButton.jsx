import React, { useState, useEffect, useRef, useCallback } from 'react';
import { UserX } from 'lucide-react';

export function useKickConfirm({ players, isHost, isRoomReady, error, kickPlayer }) {
  const [confirmKickId, setConfirmKickId] = useState(null);
  const kickTimerRef = useRef(null);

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

  useEffect(() => () => clearTimer(), [clearTimer]);

  // Reset armed kick confirmation on disconnect/rejoin, error, host loss, player count change, or target removal
  useEffect(() => {
    if (!isRoomReady || error || !isHost) {
      resetConfirmKick();
      return;
    }
    if (confirmKickId) {
      const target = (players || []).find((p) => p.id === confirmKickId);
      if (!target || target.hasLeft) {
        resetConfirmKick();
      }
    }
  }, [isRoomReady, error, isHost, players, confirmKickId, resetConfirmKick]);

  useEffect(() => {
    resetConfirmKick();
  }, [players?.length, resetConfirmKick]);

  const handleKickClick = useCallback(
    (targetId) => {
      if (!isRoomReady || !isHost) return;
      if (confirmKickId === targetId) {
        resetConfirmKick();
        kickPlayer(targetId);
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

  return { confirmKickId, handleKickClick, resetConfirmKick };
}

export default function KickPlayerButton({
  playerId,
  playerName,
  isArmed,
  disabled,
  onKick
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onKick(playerId)}
      title={isArmed ? `Tap again to kick ${playerName}` : `Kick ${playerName}`}
      aria-label={isArmed ? `Confirm kick ${playerName}` : `Kick ${playerName}`}
      className={`min-h-[32px] min-w-[32px] px-1.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 flex-shrink-0 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40 disabled:cursor-not-allowed ${
        isArmed
          ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-400 px-2'
          : 'bg-slate-950/60 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border-slate-700 hover:border-rose-500/40'
      }`}
    >
      <UserX className="w-3.5 h-3.5 flex-shrink-0" />
      {isArmed && <span>Kick?</span>}
    </button>
  );
}
