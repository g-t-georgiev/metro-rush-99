import { Car, CloudRain, Database, Flag, X } from 'lucide-react';
import { GarageTab } from './GarageTab';
import { MissionsTab } from './MissionsTab';
import { NetworkTab } from './NetworkTab';
import { WorldTab } from './WorldTab';

export type DrawerTab = 'garage' | 'missions' | 'world' | 'network';

const TABS = [
  { id: 'garage', label: 'Garage', Icon: Car },
  { id: 'missions', label: 'Races', Icon: Flag },
  { id: 'world', label: 'World', Icon: CloudRain },
  { id: 'network', label: 'Net/DB', Icon: Database },
] as const;

interface ControlDrawerProps {
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
}

/** Garage, races, world settings and network/storage. Only the open tab is mounted. */
export function ControlDrawer({ tab, onTabChange, onClose }: ControlDrawerProps) {
  return (
    <aside className="absolute top-14 right-2.5 sm:right-5 bottom-4 z-30 w-[370px] max-w-[calc(100vw-1.25rem)] bg-slate-950/95 backdrop-blur-md border border-white/15 text-slate-100 flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <h2 className="font-display text-base font-bold text-white">Midtown Control Panel</h2>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-white cursor-pointer"
          aria-label="Close panel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-4 border-b border-white/10 text-xs font-medium">
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onTabChange(id)}
            className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition-colors cursor-pointer ${
              tab === id ? 'border-amber-400 text-amber-400 bg-slate-900/70' : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {tab === 'garage' && <GarageTab />}
        {tab === 'missions' && <MissionsTab onMissionStarted={onClose} />}
        {tab === 'world' && <WorldTab />}
        {tab === 'network' && <NetworkTab />}
      </div>
    </aside>
  );
}
