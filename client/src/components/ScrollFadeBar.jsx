import React, { useEffect, useState } from 'react';

export function useHasMoreBelow(thresholdPx = 12) {
  const [hasMore, setHasMore] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    let rafId = null;
    const check = () => {
      rafId = null;
      const doc = document.documentElement;
      const scrollY = window.scrollY || window.pageYOffset || doc.scrollTop || 0;
      const viewportH = window.innerHeight || doc.clientHeight || 0;
      const scrollH = doc.scrollHeight || 0;
      setHasMore(scrollY + viewportH < scrollH - thresholdPx);
    };

    const scheduleCheck = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(check);
    };

    check();
    window.addEventListener('scroll', scheduleCheck, { passive: true });
    window.addEventListener('resize', scheduleCheck, { passive: true });

    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleCheck);
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
      if (observer) observer.disconnect();
    };
  }, [thresholdPx]);

  return hasMore;
}

export default function ScrollFadeBar({ variant = 'sticky' }) {
  const hasMoreBelow = useHasMoreBelow();

  const positionClass =
    variant === 'fixed'
      ? 'fixed bottom-0 inset-x-0 h-[52px] z-30'
      : 'absolute -top-[44px] inset-x-0 h-[44px]';

  return (
    <div
      aria-hidden="true"
      data-scroll-fade={variant}
      data-has-more={hasMoreBelow ? 'true' : 'false'}
      className={`${positionClass} pointer-events-none transition-opacity duration-200 bg-gradient-to-t from-slate-950 via-indigo-950/85 to-transparent border-b-2 border-indigo-400/50 shadow-[inset_0_-18px_20px_-8px_rgba(99,102,241,0.45)] ${
        hasMoreBelow ? 'opacity-100' : 'opacity-0'
      }`}
    />
  );
}
