import { Camera, Download, Keyboard, RotateCcw, SlidersHorizontal, Smartphone, Volume2, VolumeX } from 'lucide-react';
import { useGameWorld } from '../../hooks';
import { installPrompt } from '../../pwa/installPrompt';
import { useInstallState } from '../../pwa/useInstallPrompt';
import { useTelemetry } from '../useTelemetry';

interface HudHeaderProps {
  touchEnabled: boolean;
  drawerOpen: boolean;
  onToggleTouch: () => void;
  onOpenControls: () => void;
  onToggleDrawer: () => void;
}

/** Title strip (car, FPS, drawbridge) and the action toolbar. */
export function HudHeader({ touchEnabled, drawerOpen, onToggleTouch, onOpenControls, onToggleDrawer }: HudHeaderProps) {
  const world = useGameWorld();
  const installState = useInstallState();
  const t = useTelemetry((s) => ({
    vehicleName: s.vehicleName,
    drivetrain: s.drivetrain,
    fps: s.fps,
    drawbridgeLifted: s.drawbridgeOpenRatio > 0.15,
    hasDrawbridge: s.hasDrawbridge,
    cameraMode: s.cameraMode,
    audioMuted: s.audioMuted,
  }));

  return (
    <header className="flex items-center justify-between gap-2">
      <div className="pointer-events-auto flex items-center gap-3 bg-slate-950/80 backdrop-blur-sm border border-white/10 px-3 py-1.5 sm:px-4 sm:py-2">
        <span className="font-display text-sm sm:text-lg font-bold tracking-wide text-amber-400 whitespace-nowrap shrink-0">
          Metro Rush 99
        </span>
        <span className="hidden lg:inline text-xs text-slate-300 whitespace-nowrap font-mono-tabular">
          {t.vehicleName} ({t.drivetrain}) · {t.fps} FPS{t.hasDrawbridge ? ` · Drawbridge ${t.drawbridgeLifted ? 'LIFTED' : 'FLAT'}` : ''}
        </span>
      </div>

      <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 bg-slate-950/80 backdrop-blur-sm border border-white/10 p-1">
        <button
          type="button"
          onClick={() => world?.cycleCamera()}
          className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Cycle Camera (C)"
        >
          <Camera className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">{t.cameraMode}</span>
        </button>

        <button
          type="button"
          onClick={() => world?.resetVehicle()}
          className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Reset / Repair Car (R)"
        >
          <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden md:inline">Reset</span>
        </button>

        <button
          type="button"
          onClick={() => world?.toggleMuteAudio()}
          className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title={t.audioMuted ? 'Unmute Audio' : 'Mute Audio'}
        >
          {t.audioMuted ? (
            <VolumeX className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-amber-400" />
          )}
        </button>

        {installState === 'available' && (
          <button
            type="button"
            onClick={() => void installPrompt.promptInstall()}
            className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Install Metro Rush 99 as an app"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden md:inline">Install</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleTouch}
          className={`flex items-center gap-1 px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            touchEnabled ? 'bg-amber-500/20 text-amber-300' : 'text-slate-300 hover:bg-white/10'
          }`}
          title="Toggle Touch Controls"
        >
          <Smartphone className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenControls}
          className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Key Bindings & Input Plugins"
        >
          <Keyboard className="w-3.5 h-3.5 text-amber-400" />
        </button>

        <button
          type="button"
          onClick={onToggleDrawer}
          className={`flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            drawerOpen ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-white/10 text-white hover:bg-white/20'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Garage &amp; Race</span>
        </button>
      </div>
    </header>
  );
}
