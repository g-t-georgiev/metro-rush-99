import type { ReactNode } from 'react';

/** A button in a message over the game. `large` is for one that is only there for a moment: easy to hit with a thumb. */
export function NoteButton({ onClick, large = false, children }: { onClick: () => void; large?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`hud-button hud-text pointer-events-auto rounded-full text-[1em] font-semibold ${large ? 'min-h-12 min-w-32 px-6' : 'px-3.5 py-1'}`}
    >
      {children}
    </button>
  );
}
