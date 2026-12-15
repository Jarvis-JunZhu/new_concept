import React from 'react';
import type { DiffToken } from '../utils/diffEngine';

interface DiffDisplayProps {
  tokens: DiffToken[];
}

export const DiffDisplay: React.FC<DiffDisplayProps> = ({ tokens }) => {
  if (tokens.length === 0) return null;

  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-2 font-mono-code text-base leading-relaxed">
      {tokens.map((t, idx) => {
        if (t.status === 'correct') {
          return (
            <span
              key={idx}
              className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-medium"
            >
              {t.word}
            </span>
          );
        }
        if (t.status === 'wrong') {
          return (
            <span key={idx} className="inline-flex items-center gap-1">
              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-500 line-through">
                {t.word}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-semibold">
                {t.expected}
              </span>
            </span>
          );
        }
        if (t.status === 'missing') {
          return (
            <span
              key={idx}
              className="px-1.5 py-0.5 rounded border border-dashed border-amber-500 text-amber-500 font-medium"
              title="漏写单词"
            >
              [{t.word}]
            </span>
          );
        }
        return (
          <span
            key={idx}
            className="px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-400 line-through"
            title="多余单词"
          >
            {t.word}
          </span>
        );
      })}
    </div>
  );
};
