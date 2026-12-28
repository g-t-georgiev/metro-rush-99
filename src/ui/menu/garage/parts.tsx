import type { ReactNode } from 'react';

/** One of several to choose from; the chosen one is lit. */
export function Choice({ chosen, onClick, children, className = '' }: { chosen: boolean; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      className={`min-h-10 cursor-pointer rounded-full px-3 text-base font-semibold ${chosen ? 'bg-[#ffc02e] text-[#0b0e11]' : 'bg-white/10 text-slate-200 hover:bg-white/20'} ${className}`}
    >
      {children}
    </button>
  );
}

/** A round sample of a color; its name stands over the row while it is the chosen one. */
export function Swatch({ color, label, chosen, onClick }: { color: string; label: string; chosen: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`h-10 w-10 cursor-pointer rounded-full border-2 border-[#0b0e12] outline-2 ${chosen ? 'outline-[#ffc02e]' : 'outline-white/25 hover:outline-white'}`}
      style={{ backgroundColor: color }}
    />
  );
}

export function Group({ title, value, children }: { title: string; value?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-base">
        <h3 className="font-semibold text-white">{title}</h3>
        {value && <span className="text-slate-400">{value}</span>}
      </div>
      {children}
    </div>
  );
}
