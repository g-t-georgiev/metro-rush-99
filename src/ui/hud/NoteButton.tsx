import type { ReactNode } from 'react';

/** How big it is: beside text, as much as a finger needs, or easy to hit with a thumb while it is there for a moment. */
const SIZES = { small: 'px-3.5 py-1', touch: 'min-h-11 px-5', large: 'min-h-12 min-w-32 px-6' } as const;

/** A button in a message over the game. */
export function NoteButton({ onClick, size = 'small', children }: { onClick: () => void; size?: keyof typeof SIZES; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`hud-button hud-text pointer-events-auto rounded-full text-[1em] font-semibold ${SIZES[size]}`}
    >
      {children}
    </button>
  );
}
