import { Lock } from 'lucide-react';
import { MENU_LOCK_TEXT } from '../../game/menuLock';
import { useTelemetry } from '../useTelemetry';

/** Says why a car change, a repair and fast travel are off, while they are. */
export function LockNote() {
  const lock = useTelemetry((s) => s.menuLock);
  if (!lock) return null;
  return (
    <p className="flex items-center gap-2 border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200" role="status">
      <Lock className="h-3.5 w-3.5 shrink-0" />
      {MENU_LOCK_TEXT[lock]}
    </p>
  );
}
