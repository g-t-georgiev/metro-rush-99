import { BookOpen, Camera, Car, Download, Flag, History, Map as MapIcon, Menu, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { useGameWorld } from '../../hooks';
import { installPrompt } from '../../pwa/installPrompt';
import { useInstallState } from '../../pwa/useInstallPrompt';
import { useTelemetry } from '../useTelemetry';

interface HudHeaderProps {
  drawerOpen: boolean;
  onOpenGarage: () => void;
  onOpenEvents: () => void;
  onOpenManual: () => void;
  onOpenWorldMap: () => void;
  onTogglePauseMenu: () => void;
}

/** Slim top-corner brand badge and clean action toolbar (leaves top-center open for mirror). */
export function HudHeader({ drawerOpen, onOpenGarage, onOpenEvents, onOpenManual, onOpenWorldMap, onTogglePauseMenu }: HudHeaderProps) {
  const world = useGameWorld();
  const installState = useInstallState();
  const t = useTelemetry((s) => ({
    vehicleName: s.vehicleName,
    drivetrain: s.drivetrain,
    cameraMode: s.cameraMode,
    audioMuted: s.audioMuted,
    rewinding: s.rewinding,
    rewindAvailableSec: s.rewindAvailableSec,
  }));

  return (
    <header data-hud="header" className="flex flex-wrap items-center justify-between gap-2">
      <div className="pointer-events-auto flex items-center gap-2.5 bg-slate-950/80 backdrop-blur-sm border border-white/15 px-3 py-1.5">
        <span className="font-display text-sm sm:text-base font-bold tracking-wide text-amber-400 whitespace-nowrap shrink-0">
          Metro Rush 99
        </span>
        <span className="hidden lg:inline text-[11px] text-slate-300 whitespace-nowrap font-mono-tabular">
          {t.vehicleName} · {t.drivetrain}
        </span>
      </div>

      <div className="pointer-events-auto flex items-center gap-1 bg-slate-950/80 backdrop-blur-sm border border-white/15 p-1">
        <button
          type="button"
          onClick={() => world?.cycleCamera()}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Cycle Camera (C)"
        >
          <Camera className="w-3.5 h-3.5 text-cyan-400" />
          <span className="hidden md:inline">{t.cameraMode}</span>
        </button>

        <button
          type="button"
          onPointerDown={() => world?.setHudRewindHeld(true)}
          onPointerUp={() => world?.setHudRewindHeld(false)}
          onPointerLeave={() => world?.setHudRewindHeld(false)}
          onPointerCancel={() => world?.setHudRewindHeld(false)}
          disabled={t.rewindAvailableSec < 0.2}
          className={`flex items-center gap-1 px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            t.rewinding
              ? 'bg-cyan-500 text-slate-950 font-semibold cursor-pointer'
              : t.rewindAvailableSec < 0.2
                ? 'text-slate-500 cursor-not-allowed'
                : 'text-slate-200 hover:bg-white/10 cursor-pointer'
          }`}
          title="Hold to Rewind Time (X)"
        >
          <History className="w-3.5 h-3.5 text-cyan-400" />
          <span className="hidden lg:inline">Rewind</span>
        </button>

        <button
          type="button"
          onClick={() => world?.resetVehicle()}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Reset Car (R)"
        >
          <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden lg:inline">Reset</span>
        </button>

        <button
          type="button"
          onClick={() => world?.toggleMuteAudio()}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title={t.audioMuted ? 'Unmute Audio' : 'Mute Audio'}
        >
          {t.audioMuted ? (
            <VolumeX className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
          )}
        </button>

        {installState === 'available' && (
          <button
            type="button"
            onClick={() => void installPrompt.promptInstall()}
            className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Install Metro Rush 99 as an app"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden lg:inline">Install</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenWorldMap}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white/10 text-white hover:bg-cyan-400 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="World Map & Fast Travel (Y)"
        >
          <MapIcon className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Map</span>
        </button>

        <button
          type="button"
          onClick={onOpenGarage}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white/10 text-white hover:bg-amber-500 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Car className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Garage</span>
        </button>

        <button
          type="button"
          onClick={onOpenEvents}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white/10 text-white hover:bg-cyan-400 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Flag className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Events</span>
        </button>

        <button
          type="button"
          onClick={onOpenManual}
          className="flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white/10 text-white hover:bg-amber-500 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Driver's Field Manual"
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Manual</span>
        </button>

        <button
          type="button"
          onClick={onTogglePauseMenu}
          className={`flex items-center gap-1 px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            drawerOpen ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-white/10 text-slate-200 hover:bg-white/20'
          }`}
          title="Pause & Settings Menu (Esc)"
        >
          <Menu className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Menu</span>
        </button>
      </div>
    </header>
  );
}
