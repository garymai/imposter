import React, { useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { Sparkles, Send, AlertTriangle, AlertCircle } from 'lucide-react';
import ScrollFadeBar from './ScrollFadeBar';

export default function ImposterGuess() {
  const { gameState, submitImposterGuess, skipImposterGuess, isRoomReady, error, errorId } = useSocket();
  const [customGuess, setCustomGuess] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmSkipGuess, setConfirmSkipGuess] = useState(false);
  const skipTimerRef = useRef(null);

  const isImposter = gameState?.roleInfo?.role === 'imposter';
  const isDoubleBlind = Boolean(gameState?.settings?.doubleBlind);
  const decoyWord = gameState?.roleInfo?.decoyWord;
  const category = gameState?.roleInfo?.category;
  const isMultiImposter = (gameState?.settings?.imposterCount || 1) > 1;

  useEffect(() => {
    if (!isRoomReady || error) {
      setIsSubmitting(false);
      setConfirmSkipGuess(false);
      if (skipTimerRef.current) {
        clearTimeout(skipTimerRef.current);
        skipTimerRef.current = null;
      }
    }
  }, [isRoomReady, error, errorId]);

  useEffect(() => {
    setConfirmSkipGuess(false);
    if (skipTimerRef.current) {
      clearTimeout(skipTimerRef.current);
      skipTimerRef.current = null;
    }
  }, [gameState?.players?.length, gameState?.isHost]);

  useEffect(() => {
    return () => {
      if (skipTimerRef.current) clearTimeout(skipTimerRef.current);
    };
  }, []);

  const handleCustomSubmit = (e) => {
    e.preventDefault();
    if (!isRoomReady || !customGuess.trim() || isSubmitting) return;
    setIsSubmitting(true);
    submitImposterGuess(customGuess.trim(), () => {
      setIsSubmitting(false);
    });
  };

  const handleSkipGuess = () => {
    if (!isRoomReady || isSubmitting) return;
    if (!confirmSkipGuess) {
      setConfirmSkipGuess(true);
      if (skipTimerRef.current) clearTimeout(skipTimerRef.current);
      skipTimerRef.current = setTimeout(() => {
        setConfirmSkipGuess(false);
        skipTimerRef.current = null;
      }, 3000);
      return;
    }
    if (skipTimerRef.current) {
      clearTimeout(skipTimerRef.current);
      skipTimerRef.current = null;
    }
    setConfirmSkipGuess(false);
    setIsSubmitting(true);
    skipImposterGuess(() => {
      setIsSubmitting(false);
    });
  };

  if (!isImposter) {
    // Innocent view: waiting for imposter to guess
    return (
      <div className="max-w-md mx-auto w-full p-4 flex-1 flex flex-col items-center justify-center text-center">
        <div className="w-20 h-20 rounded-3xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 mb-6 animate-pulse">
          <AlertTriangle className="w-10 h-10" />
        </div>

        <span className="text-xs font-semibold uppercase tracking-wider text-amber-400 bg-amber-500/10 border border-amber-500/20 px-3 py-1 rounded-full mb-3 max-w-full break-words">
          Suspense Round
        </span>

        <h1 tabIndex={-1} className="text-3xl font-black text-white mb-2 focus:outline-none">
          {isMultiImposter ? 'Imposters Were Caught!' : 'Imposter Was Caught!'}
        </h1>
        <p className="text-slate-400 text-sm max-w-sm mb-6">
          {isDoubleBlind
            ? isMultiImposter
              ? 'The Innocents correctly identified all Imposters. They just learned they had a decoy word and now get one shared last-chance attempt to guess the real secret word and steal the victory!'
              : 'The Innocents correctly identified the Imposter. They just learned they had a decoy word and now get one last-chance attempt to guess the real secret word and steal the victory!'
            : isMultiImposter
            ? 'The Innocents correctly identified all Imposters. However, they get one shared last-chance attempt to guess the secret word and steal the victory!'
            : 'The Innocents correctly identified the Imposter. However, the Imposter gets one last-chance attempt to guess the secret word and steal the victory!'}
        </p>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-2xl flex items-center gap-3 text-slate-300 text-sm">
          <div className="w-3 h-3 rounded-full bg-rose-500 animate-ping flex-shrink-0" />
          <span>
            {isMultiImposter
              ? "Waiting for Imposters' secret guess..."
              : "Waiting for Imposter's secret guess..."}
          </span>
        </div>

        {gameState?.isHost && (
          <button
            type="button"
            disabled={!isRoomReady || isSubmitting}
            onClick={handleSkipGuess}
            className={`mt-4 max-w-full px-4 sm:px-5 py-2.5 rounded-2xl font-bold text-xs sm:text-sm text-center leading-tight break-words border transition disabled:opacity-40 disabled:cursor-not-allowed ${
              confirmSkipGuess
                ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-400 shadow-lg shadow-rose-500/25'
                : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
            }`}
          >
            {confirmSkipGuess
              ? 'Tap Again to Confirm Skip'
              : isMultiImposter
              ? "Host: Skip Imposters' Guess (AFK)"
              : "Host: Skip Imposter's Guess (AFK)"}
          </button>
        )}

        {error && (
          <div role="alert" aria-live="assertive" className="mt-4 max-w-full flex items-center gap-2 p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
        <ScrollFadeBar variant="fixed" />
      </div>
    );
  }

  // Imposter view: Guess the word
  return (
    <div className="max-w-md mx-auto w-full p-4 flex-1 flex flex-col justify-between pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <div>
        <div className="text-center pt-4 mb-6">
          <div className="w-16 h-16 mx-auto rounded-3xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 mb-3 shadow-lg shadow-rose-950/50">
            <Sparkles className="w-8 h-8" />
          </div>

          <span className="text-xs font-semibold uppercase tracking-wider text-rose-400 bg-rose-500/10 border border-rose-500/20 px-3 py-1 rounded-full inline-block max-w-full break-words">
            Last Chance
          </span>

          <h1 tabIndex={-1} className="text-3xl font-black text-white mt-2 focus:outline-none">
            {isDoubleBlind ? 'Plot Twist — Steal the Win!' : 'Steal the Win!'}
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            {isDoubleBlind
              ? "Surprise — you were the Imposter! Guess the Innocents' real secret word to steal the victory!"
              : 'You were accused! If you guess the secret word correctly, you win!'}
          </p>

          {isDoubleBlind && decoyWord && (
            <div className="mt-3 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs break-words">
              Your decoy word was:{' '}
              <strong dir="auto" className="text-white break-words">
                &ldquo;<bdi dir="auto">{decoyWord}</bdi>&rdquo;
              </strong>
            </div>
          )}

          {isMultiImposter && (
            <div className="mt-3 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold">
              <span aria-hidden="true">🤝</span> All imposters share ONE guess — coordinate before submitting!
            </div>
          )}

          {category && (
            <div className="mt-3 inline-flex flex-wrap items-center justify-center gap-2 max-w-full px-3 py-1 rounded-xl bg-slate-900 border border-slate-800 text-xs font-semibold text-slate-300">
              <span aria-hidden="true" className="flex-shrink-0">{category.icon}</span>
              <span className="min-w-0 max-w-full break-words">Category: {category.name}</span>
            </div>
          )}
        </div>

        {/* Typed guess form */}
        <form onSubmit={handleCustomSubmit} className="space-y-3">
          <label htmlFor="imposter-guess-input" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider px-1">
            Type Your Guess
          </label>
          <input
            id="imposter-guess-input"
            type="text"
            dir="auto"
            maxLength={100}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Type the secret word..."
            value={customGuess}
            disabled={isSubmitting || !isRoomReady}
            onChange={(e) => setCustomGuess(e.target.value)}
            className="w-full px-4 py-3.5 bg-slate-900 border border-slate-800 rounded-2xl text-white placeholder-slate-400 text-base focus:outline-none focus:border-rose-400 focus:ring-2 focus:ring-indigo-400 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!customGuess.trim() || isSubmitting || !isRoomReady}
            aria-label="Submit guess"
            className="w-full px-4 py-3.5 rounded-2xl font-bold text-base bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-700 hover:to-pink-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-400 disabled:cursor-not-allowed text-white shadow-lg shadow-rose-500/25 flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition active:scale-[0.99]"
          >
            <Send className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{isSubmitting ? 'Submitting...' : 'Submit Guess'}</span>
          </button>
        </form>

        {error && (
          <div role="alert" aria-live="assertive" className="mt-4 flex items-center gap-2 p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-xs">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="min-w-0 max-w-full break-words">{error}</span>
          </div>
        )}
      </div>

      <div className="mt-5 pt-2 pb-4 text-center text-xs text-slate-400">
        Carefully recall the clues given during the round!
      </div>
      <ScrollFadeBar variant="fixed" />
    </div>
  );
}
