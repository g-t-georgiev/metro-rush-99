import { BookOpen, Car, CloudRain, Database, Flag, Keyboard, Smartphone, X } from 'lucide-react';
import { GarageTab } from './GarageTab';
import { ManualTab } from './ManualTab';
import { MissionsTab } from './MissionsTab';
import { NetworkTab } from './NetworkTab';
import { QuickActions } from './QuickActions';
import { WorldTab } from './WorldTab';

export type DrawerTab = 'garage' | 'missions' | 'world' | 'network' | 'manual';

const TABS = [
  { id: 'garage', label: 'Garage', Icon: Car },
  { id: 'missions', label: 'Events', Icon: Flag },
  { id: 'world', label: 'World', Icon: CloudRain },
  { id: 'network', label: 'Online', Icon: Database },
  { id: 'manual', label: 'Manual', Icon: BookOpen },
] as const;

interface ControlDrawerProps {
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  onOpenControls: () => void;
  onOpenWorldMap: () => void;
  touchEnabled: boolean;
  onToggleTouch: () => void;
}

/** Pause & Control Panel: Garage, Events, World settings, Online, Manual, Controls & Touch. */
export function ControlDrawer({
  tab,
  onTabChange,
  onClose,
  onOpenControls,
  onOpenWorldMap,
  touchEnabled,
  onToggleTouch,
}: ControlDrawerProps) {
  const wide = tab === 'missions' || tab === 'manual';
  const fullGarage = tab === 'garage';
  return (
    <aside
      className={`absolute z-30 bg-slate-950/95 backdrop-blur-md border border-white/15 text-slate-100 flex flex-col overflow-hidden shadow-2xl shadow-black/80 transition-all duration-150 ${
        fullGarage
          ? 'inset-2 stage-sm:inset-4 max-w-[1440px] mx-auto'
          : `top-3 right-2.5 stage-sm:right-5 bottom-3 ${wide ? 'w-[480px] stage-sm:w-[580px]' : 'w-[390px]'} max-w-[calc(100cqw-1.25rem)]`
      }`}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-bold text-white">Pause &amp; Control</h2>
          <span className="text-[10px] font-mono-tabular text-slate-400 border border-white/10 px-1.5 py-0.5">ESC</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleTouch}
            className={`p-1.5 text-xs border transition-colors cursor-pointer ${
              touchEnabled
                ? 'bg-amber-500/20 border-amber-400/50 text-amber-300'
                : 'border-white/10 text-slate-400 hover:text-white'
            }`}
            title="Toggle On-Screen Touch Pedals"
            aria-label="Toggle touch controls"
          >
            <Smartphone className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenControls}
            className="p-1.5 text-xs border border-white/10 text-slate-300 hover:text-amber-300 hover:border-amber-400/50 transition-colors cursor-pointer"
            title="Key Bindings & Input Adapters"
            aria-label="Key bindings"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Resume game"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-5 border-b border-white/10 text-xs font-medium">
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onTabChange(id)}
            className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              tab === id ? 'border-amber-400 text-amber-400 bg-slate-900/70' : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div key={tab} className="flex-1 overflow-y-auto">
        {tab === 'world' && <QuickActions onClose={onClose} onOpenWorldMap={onOpenWorldMap} />}
        <div className="p-4 space-y-5">
        {tab === 'garage' && <GarageTab />}
        {tab === 'missions' && <MissionsTab onMissionStarted={onClose} />}
        {tab === 'world' && <WorldTab onReplayStarted={onClose} />}
        {tab === 'network' && <NetworkTab />}
        {tab === 'manual' && <ManualTab />}
        </div>
      </div>
    </aside>
  );
}
