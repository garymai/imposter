import React, { useState, useEffect, useRef } from 'react';
import { useSocket } from '../context/SocketContext';
import { X, Sparkles, Plus, Trash2, Star, BookmarkCheck, Check, AlertCircle } from 'lucide-react';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';

export default function CustomQuestionModal({ isOpen, onClose }) {
  const { gameState, addCustomQuestion, removeCustomQuestion, clearCustomQuestions, isConnected } = useSocket();
  const [normalQuestion, setNormalQuestion] = useState('');
  const [imposterQuestion, setImposterQuestion] = useState('');
  const [tab, setTab] = useState('new'); // 'new' | 'my_questions' | 'saved'
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [feedbackMsg, setFeedbackMsg] = useState(null);
  const [modalError, setModalError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const feedbackTimerRef = useRef(null);
  const confirmClearTimerRef = useRef(null);
  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  const tabRef = useRef(tab);
  isOpenRef.current = isOpen;
  tabRef.current = tab;

  const myQuestions = gameState?.myCustomQuestions || [];
  const roomCount = gameState?.customQuestionsCount || 0;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
      if (confirmClearTimerRef.current) {
        clearTimeout(confirmClearTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setModalError(null);
    setFeedbackMsg(null);
    setConfirmClearAll(false);
    if (confirmClearTimerRef.current) {
      clearTimeout(confirmClearTimerRef.current);
      confirmClearTimerRef.current = null;
    }
    if (!isOpen && feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, [isOpen, tab]);

  useEffect(() => {
    setConfirmClearAll(false);
    if (confirmClearTimerRef.current) {
      clearTimeout(confirmClearTimerRef.current);
      confirmClearTimerRef.current = null;
    }
  }, [roomCount]);

  useEffect(() => {
    if (!isConnected) {
      requestSeqRef.current += 1;
      setIsSubmitting(false);
      setConfirmClearAll(false);
      if (confirmClearTimerRef.current) {
        clearTimeout(confirmClearTimerRef.current);
        confirmClearTimerRef.current = null;
      }
    }
  }, [isConnected]);

  // Lock background body scrolling while modal is open
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  // Load saved templates from localStorage on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem('imposter_saved_questions');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setSavedTemplates(
            parsed.filter(
              (t) =>
                t &&
                typeof t === 'object' &&
                typeof t.normalQuestion === 'string' &&
                typeof t.imposterQuestion === 'string'
            )
          );
        }
      }
    } catch (e) {
      console.warn('Could not read saved questions from localStorage', e);
    }
  }, []);

  const updateSavedTemplates = (updater) => {
    setSavedTemplates((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      try {
        localStorage.setItem('imposter_saved_questions', JSON.stringify(next));
      } catch (e) {
        console.warn('Could not save to localStorage', e);
      }
      return next;
    });
  };

  const handleAdd = (e) => {
    e.preventDefault();
    const cleanNorm = normalQuestion.trim();
    const cleanImp = imposterQuestion.trim();
    if (isSubmitting || !isConnected) return;

    if (!cleanNorm || !cleanImp) {
      setModalError('Both Normal Question and Imposter Question are required!');
      return;
    }

    if (cleanNorm.toLowerCase() === cleanImp.toLowerCase()) {
      setModalError('Normal Question and Imposter Question must be different!');
      return;
    }

    setModalError(null);
    setFeedbackMsg(null);
    setIsSubmitting(true);
    const reqSeq = ++requestSeqRef.current;
    addCustomQuestion(cleanNorm, cleanImp, (res) => {
      if (!isMountedRef.current || requestSeqRef.current !== reqSeq) return;
      setIsSubmitting(false);
      if (res?.error) {
        if (isOpenRef.current) setModalError(res.error);
        return;
      }
      if (res?.success) {
        // Save via functional updater so concurrent deletions are never resurrected
        updateSavedTemplates((prev) => {
          const exists = prev.some(
            (t) =>
              t.normalQuestion.toLowerCase() === cleanNorm.toLowerCase() &&
              t.imposterQuestion.toLowerCase() === cleanImp.toLowerCase()
          );
          if (exists) return prev;
          return [{ normalQuestion: cleanNorm, imposterQuestion: cleanImp }, ...prev].slice(0, 30);
        });

        setNormalQuestion((prev) => (prev.trim() === cleanNorm ? '' : prev));
        setImposterQuestion((prev) => (prev.trim() === cleanImp ? '' : prev));
        if (isOpenRef.current && tabRef.current === 'new') {
          setFeedbackMsg('Added to room! ⭐');
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) setFeedbackMsg(null);
            feedbackTimerRef.current = null;
          }, 2500);
        }
      }
    });
  };

  const handleRemoveQuestion = (questionId) => {
    if (isSubmitting || !isConnected) return;
    setModalError(null);
    setIsSubmitting(true);
    const reqSeq = ++requestSeqRef.current;
    removeCustomQuestion(questionId, (res) => {
      if (!isMountedRef.current || requestSeqRef.current !== reqSeq) return;
      setIsSubmitting(false);
      if (res?.error && isOpenRef.current) {
        setModalError(res.error);
      }
    });
  };

  const handleClearAllRoomQuestions = () => {
    if (isSubmitting || !isConnected) return;
    if (!confirmClearAll) {
      setConfirmClearAll(true);
      if (confirmClearTimerRef.current) clearTimeout(confirmClearTimerRef.current);
      confirmClearTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) setConfirmClearAll(false);
        confirmClearTimerRef.current = null;
      }, 3000);
      return;
    }
    if (confirmClearTimerRef.current) {
      clearTimeout(confirmClearTimerRef.current);
      confirmClearTimerRef.current = null;
    }
    setConfirmClearAll(false);
    setModalError(null);
    setFeedbackMsg(null);
    setIsSubmitting(true);
    const reqSeq = ++requestSeqRef.current;
    clearCustomQuestions((res) => {
      if (!isMountedRef.current || requestSeqRef.current !== reqSeq) return;
      setIsSubmitting(false);
      if (res?.error && isOpenRef.current) {
        setModalError(res.error);
      }
    });
  };

  const handleLoadTemplate = (tpl) => {
    if (isSubmitting) return;
    setNormalQuestion(tpl.normalQuestion);
    setImposterQuestion(tpl.imposterQuestion);
    setModalError(null);
    setFeedbackMsg(null);
    setTab('new');
  };

  const handleDeleteTemplate = (index) => {
    updateSavedTemplates((prev) => prev.filter((_, i) => i !== index));
  };

  const dialogRef = useModalFocusTrap(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-questions-modal-title"
        tabIndex={-1}
        className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] focus:outline-none"
      >
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Star className="w-5 h-5 fill-current" />
            </div>
            <div>
              <h3 id="custom-questions-modal-title" className="font-black text-white text-base sm:text-lg leading-tight">
                Custom Question Pairs
              </h3>
              <span className="text-xs text-slate-400">
                {roomCount} custom question{roomCount !== 1 ? 's' : ''} in room
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close custom questions modal"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="px-5 pt-3">
          <div
            role="tablist"
            aria-label="Custom question sections"
            className="grid grid-cols-3 p-1 bg-slate-950 rounded-2xl border border-slate-800 text-xs font-bold"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'new'}
              onClick={() => setTab('new')}
              className={`py-2 rounded-xl transition ${
                tab === 'new'
                  ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Submit New
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'my_questions'}
              onClick={() => setTab('my_questions')}
              className={`py-2 rounded-xl transition ${
                tab === 'my_questions'
                  ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {gameState?.isHost && roomCount > 0 ? `Room (${roomCount})` : `Yours (${myQuestions.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'saved'}
              onClick={() => setTab('saved')}
              className={`py-2 rounded-xl transition ${
                tab === 'saved'
                  ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Saved ({savedTemplates.length})
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {modalError && (
            <div role="alert" aria-live="assertive" className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-2xl text-xs font-semibold text-rose-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{modalError}</span>
            </div>
          )}

          {tab === 'new' && (
            <form noValidate onSubmit={handleAdd} className="space-y-4">
              {/* Normal Question */}
              <div>
                <label htmlFor="cq-normal-question" className="block text-xs font-bold uppercase tracking-wider text-emerald-400 mb-1.5 flex items-center justify-between">
                  <span>🛡️ Normal Question (Innocents)</span>
                  <span className="text-[11px] text-slate-300 font-mono">
                    {normalQuestion.length}/150
                  </span>
                </label>
                <textarea
                  id="cq-normal-question"
                  required
                  rows={2}
                  maxLength={150}
                  disabled={isSubmitting}
                  placeholder="e.g. What is Gary's most iconic catchphrase?"
                  value={normalQuestion}
                  onChange={(e) => setNormalQuestion(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-2xl text-white placeholder-slate-400 text-base sm:text-sm focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-indigo-400 transition resize-none disabled:opacity-60"
                />
              </div>

              {/* Imposter Question */}
              <div>
                <label htmlFor="cq-imposter-question" className="block text-xs font-bold uppercase tracking-wider text-rose-400 mb-1.5 flex items-center justify-between">
                  <span>🕵️‍♂️ Imposter Question (Secret)</span>
                  <span className="text-[11px] text-slate-300 font-mono">
                    {imposterQuestion.length}/150
                  </span>
                </label>
                <textarea
                  id="cq-imposter-question"
                  required
                  rows={2}
                  maxLength={150}
                  disabled={isSubmitting}
                  placeholder="e.g. What is a famous quote from a movie supervillain?"
                  value={imposterQuestion}
                  onChange={(e) => setImposterQuestion(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-2xl text-white placeholder-slate-400 text-base sm:text-sm focus:outline-none focus:border-rose-400 focus:ring-2 focus:ring-indigo-400 transition resize-none disabled:opacity-60"
                />
              </div>

              {/* Strategy Tip */}
              <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-2xl text-xs text-slate-400 space-y-1">
                <div className="font-bold text-slate-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>Pro Tip for Great Questions</span>
                </div>
                <p>
                  Make the questions subtly related so answers can overlap! If the questions are totally unrelated, the Imposter is caught too easily.
                </p>
              </div>

              {feedbackMsg && (
                <div role="status" aria-live="polite" className="p-3 bg-emerald-500/15 border border-emerald-500/30 rounded-2xl text-center text-xs font-bold text-emerald-400 flex items-center justify-center gap-1.5">
                  <Check className="w-4 h-4" />
                  <span>{feedbackMsg}</span>
                </div>
              )}

              {/* Submit Button */}
              <button
                type="submit"
                disabled={!normalQuestion.trim() || !imposterQuestion.trim() || isSubmitting || !isConnected}
                className="w-full py-3.5 rounded-2xl font-bold text-sm bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 text-slate-950 shadow-lg shadow-amber-500/20 flex items-center justify-center gap-2 transition active:scale-[0.99]"
              >
                <Plus className="w-4 h-4 text-slate-950" />
                <span>{isSubmitting ? 'Adding...' : 'Add Question to Room'}</span>
              </button>
            </form>
          )}

          {tab === 'my_questions' && (
            <div className="space-y-3">
              {gameState?.isHost && roomCount > 0 && (
                <button
                  type="button"
                  disabled={isSubmitting || !isConnected}
                  onClick={handleClearAllRoomQuestions}
                  className={`w-full py-2.5 px-3 rounded-xl text-xs font-bold disabled:opacity-40 border flex items-center justify-center gap-1.5 transition ${
                    confirmClearAll
                      ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-400 shadow-md shadow-rose-500/20'
                      : 'text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/30'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {confirmClearAll
                      ? `Tap Again to Confirm Clear All (${roomCount})`
                      : `Host: Clear All Room Custom Questions (${roomCount})`}
                  </span>
                </button>
              )}

              {myQuestions.length > 0 && roomCount > myQuestions.length && (
                <div className="p-2.5 bg-slate-950/60 border border-slate-800/80 rounded-xl text-[11px] text-slate-400">
                  {roomCount - myQuestions.length} other custom question
                  {roomCount - myQuestions.length !== 1 ? 's are' : ' is'} active in this room (hidden to prevent spoilers).
                </div>
              )}

              {myQuestions.length === 0 ? (
                <div className="text-center py-8 text-slate-400 text-sm">
                  <Star className="w-8 h-8 mx-auto mb-2 text-slate-700" />
                  <p>
                    {roomCount > 0
                      ? `${roomCount} custom question${roomCount !== 1 ? 's are' : ' is'} active in this room (hidden to prevent spoilers). You haven't added any of your own yet.`
                      : "You haven't submitted any questions to this room yet."}
                  </p>
                  <button
                    onClick={() => setTab('new')}
                    className="mt-3 px-4 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-bold hover:bg-amber-500/20 transition"
                  >
                    Submit One Now
                  </button>
                </div>
              ) : (
                myQuestions.map((q) => (
                  <div
                    key={q.id}
                    className="p-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl space-y-2 relative group"
                  >
                    <div className="pr-10 min-w-0">
                      <span className="text-[11px] uppercase font-bold text-emerald-400 block mb-0.5">
                        🛡️ Normal
                      </span>
                      <p className="text-xs font-medium text-slate-200 break-words">"{q.normalQuestion}"</p>
                    </div>
                    <div className="pr-10 min-w-0">
                      <span className="text-[11px] uppercase font-bold text-rose-400 block mb-0.5">
                        🕵️‍♂️ Imposter
                      </span>
                      <p className="text-xs font-medium text-slate-300 break-words">"{q.imposterQuestion}"</p>
                    </div>

                    <button
                      type="button"
                      disabled={isSubmitting || !isConnected}
                      onClick={() => handleRemoveQuestion(q.id)}
                      title="Remove from room"
                      aria-label="Remove question from room"
                      className="absolute top-3 right-3 min-h-[32px] min-w-[32px] flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 disabled:opacity-40 transition"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'saved' && (
            <div className="space-y-3">
              {savedTemplates.length === 0 ? (
                <div className="text-center py-8 text-slate-400 text-sm">
                  <BookmarkCheck className="w-8 h-8 mx-auto mb-2 text-slate-700" />
                  <p>Questions you submit are automatically saved here so you can reuse them in future games!</p>
                </div>
              ) : (
                savedTemplates.map((tpl, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl flex items-center justify-between gap-3"
                  >
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className="text-xs font-medium text-slate-200 break-words">
                        🛡️ "{tpl.normalQuestion}"
                      </p>
                      <p className="text-xs font-medium text-slate-300 break-words">
                        🕵️‍♂️ "{tpl.imposterQuestion}"
                      </p>
                    </div>

                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => handleLoadTemplate(tpl)}
                        className="min-h-[32px] px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-bold hover:bg-amber-500/25 disabled:opacity-40 transition"
                      >
                        Use
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTemplate(idx)}
                        aria-label="Delete saved question"
                        className="min-h-[32px] min-w-[32px] flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
