import { useState } from 'react';
import { Briefcase, Car, Flag, Map as MapIcon, Settings, Users } from 'lucide-react';
import { useStage } from '../stage';
import { EventsPage, type EventsPageKind } from './EventsPage';
import { GaragePage } from './garage/GaragePage';
import { MapPage } from './MapPage';
import { OnlineNote } from './OnlineNote';
import { OnlinePage } from './OnlinePage';
import { RaceMaker } from './RaceMaker';
import { ReplaysPage } from './ReplaysPage';
import { SettingsPage } from './SettingsPage';
import { menuHeaderPx } from './menuLayout';

export type MenuPage = 'map' | EventsPageKind | 'garage' | 'online' | 'settings';

const PAGES = [
  { id: 'map', label: 'Map', Icon: MapIcon },
  { id: 'events', label: 'Events', Icon: Flag },
  { id: 'missions', label: 'Missions', Icon: Briefcase },
  { id: 'garage', label: 'Garage', Icon: Car },
  { id: 'online', label: 'Online', Icon: Users },
  { id: 'settings', label: 'Settings', Icon: Settings },
] as const;

interface GameMenuProps {
  page: MenuPage;
  onPage: (page: MenuPage) => void;
  /** Close the menu and drive on. */
  onDrive: () => void;
  touchEnabled: boolean;
  onToggleTouch: () => void;
  /** Close the menu and move the touch buttons about. */
  onMoveButtons: () => void;
}

/** The one menu: full screen, its pages along the top and Drive at the right to leave it. */
export function GameMenu({ page, onPage, onDrive, touchEnabled, onToggleTouch, onMoveButtons }: GameMenuProps) {
  const stage = useStage();
  const { safe } = stage;
  const header = menuHeaderPx(stage);
  /** The kept replays, in place of the Events page. */
  const [replays, setReplays] = useState(false);
  /** The race being drawn on the Events page: a saved one by its id, null for a new one. */
  const [making, setMaking] = useState<{ editId: string | null } | null>(null);
  /** The one just saved, to show. */
  const [madeId, setMadeId] = useState<string | null>(null);
  const maker = page === 'events' ? making : null;
  const fills = page === 'map' || maker !== null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      className="absolute inset-0 z-40 flex flex-col bg-[#0b0e12] text-slate-100 [color-scheme:dark]"
      style={{ padding: `${safe.top}px ${safe.right}px ${safe.bottom}px ${safe.left}px` }}
    >
      <nav className="flex shrink-0 items-stretch gap-1 border-b border-white/15 px-2 stage-md:px-4" style={{ height: header }} aria-label="Menu pages">
        {PAGES.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setReplays(false);
              setMaking(null);
              onPage(id);
            }}
            aria-current={page === id ? 'page' : undefined}
            className={`flex min-w-0 cursor-pointer items-center gap-2 border-b-3 px-2.5 font-hud text-lg font-semibold stage-lg:px-4 stage-lg:text-xl ${
              page === id ? 'border-[#ffc02e] text-white' : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Icon className="hidden h-5 w-5 shrink-0 stage-md:block" />
            <span className="truncate">{label}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={onDrive}
          title="Back to the road (Esc)"
          className="my-auto ml-auto shrink-0 cursor-pointer rounded-full bg-[#ffc02e] px-5 font-hud text-lg font-bold text-[#0b0e11] hover:bg-[#ffd15c] stage-md:px-7 stage-md:text-xl"
          style={{ height: Math.min(44, header - 4) }}
        >
          Drive
        </button>
      </nav>
      <div key={page} className={`min-h-0 flex-1 ${fills ? '' : 'overflow-y-auto overscroll-contain'}`} style={{ touchAction: fills ? undefined : 'pan-y' }}>
        {page === 'map' ? (
          <MapPage onDrive={onDrive} />
        ) : maker ? (
          <RaceMaker
            key={maker.editId}
            editId={maker.editId}
            onDrive={onDrive}
            onClose={(saved) => {
              if (saved) setMadeId(saved);
              setMaking(null);
            }}
          />
        ) : (
          <div className="mx-auto h-full max-w-[1440px] p-3 stage-md:p-5">
            <OnlineNote />
            {page === 'events' && replays && <ReplaysPage onClose={() => setReplays(false)} onDrive={onDrive} />}
            {((page === 'events' && !replays) || page === 'missions') && (
              <EventsPage page={page} onDrive={onDrive} selected={madeId} onMakeRace={(editId) => setMaking({ editId })} onReplays={() => setReplays(true)} />
            )}
            {page === 'garage' && <GaragePage />}
            {page === 'online' && <OnlinePage />}
            {page === 'settings' && <SettingsPage touchEnabled={touchEnabled} onToggleTouch={onToggleTouch} onMoveButtons={onMoveButtons} />}
          </div>
        )}
      </div>
    </div>
  );
}
