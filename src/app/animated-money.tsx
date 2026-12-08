'use client';

import { useEffect, useRef, useState } from 'react';

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export default function AnimatedMoney({ cents, className = '' }: { cents: string | number; className?: string }) {
  const target = Number(cents);
  const [displayed, setDisplayed] = useState(target);
  const current = useRef(target);
  const previousTarget = useRef(target);

  useEffect(() => {
    if (target === previousTarget.current) return;
    previousTarget.current = target;
    const start = current.current;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !Number.isFinite(target)) {
      const timer = window.setTimeout(() => { current.current = target; setDisplayed(target); }, 0);
      return () => window.clearTimeout(timer);
    }
    const startTime = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / 650);
      const eased = 1 - Math.pow(1 - progress, 3);
      current.current = Math.round(start + (target - start) * eased);
      setDisplayed(current.current);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return <span className={`${className}${displayed !== target ? ' money-changed' : ''}`.trim()}>{formatter.format(displayed / 100)}</span>;
}
