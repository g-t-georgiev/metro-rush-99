import { useGameWorld, useHostState } from '../../hooks';

/** With others in the room the menu does not stop the city. */
export function OnlineNote() {
  const world = useGameWorld();
  const { paused } = useHostState();
  if (!world || paused) return null;
  return (
    <p className="mb-2 bg-white/5 px-3 py-1.5 text-xs text-slate-300" role="status">
      Others are in this room, so the city goes on while you are here. Your car brakes to a stop.
    </p>
  );
}
