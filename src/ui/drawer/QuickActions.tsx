import { Camera, Download, Eye, EyeOff, Film, Map as MapIcon, Maximize, Radio, RotateCcw, SkipForward, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import { stationLabel } from '../../game/content/stations';
import { useGameEvent, useGameWorld } from '../../hooks';
import { installPrompt } from '../../pwa/installPrompt';
import { useInstallState } from '../../pwa/useInstallPrompt';
import { isPhone } from '../GameStage';
import { INITIAL_NETWORK } from '../initialState';
import { browserLockHost, lockLandscape } from '../landscapeLock';
import { useTelemetry } from '../useTelemetry';

/** What used to sit in the header while driving: the car's name and the one-press actions, with their keys. */
export function QuickActions({ onClose, onOpenWorldMap }: { onClose: () => void; onOpenWorldMap: () => void }) {
  const world = useGameWorld();
  const installState = useInstallState();
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const t = useTelemetry((s) => ({
    vehicleName: s.vehicleName,
    drivetrain: s.drivetrain,
    topSpeedKmh: s.topSpeedKmh,
    cameraMode: s.cameraMode,
    audioMuted: s.audioMuted,
    rearViewMirror: s.rearViewMirror,
    radioStation: s.radioStation,
    missionTitle: s.mission.title,
    propsSmashed: s.propsSmashed,
    totalProps: s.totalProps,
    replayAvailable: s.replayAvailable,
  }));
  // Landscape on Android comes with full screen, so whoever left it can go back in.
  const canFullScreen = installState !== 'installed' && isPhone() && document.fullscreenEnabled && !document.fullscreenElement;
  const thenClose = (act: () => void) => () => {
    act();
    onClose();
  };

  return (
    <section className="border-b border-white/10 px-4 py-2.5 text-xs" aria-label="Quick actions">
      <div className="mb-2 flex flex-wrap gap-x-3 text-slate-400">
        <span className="text-slate-200">
          {t.vehicleName}, {t.drivetrain}
        </span>
        <span>best {t.topSpeedKmh} km/h</span>
        <span>
          {t.propsSmashed} of {t.totalProps} props smashed
        </span>
        {network.wsState === 'connected' && (
          <span>
            Room {network.roomId}, {network.peers.length + 1} online{network.wsRttMs > 0 ? `, ${network.wsRttMs} ms` : ''}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Action icon={<MapIcon className="h-3.5 w-3.5" />} label="World map" hotkey="Y" onClick={onOpenWorldMap} />
        <Action icon={<RotateCcw className="h-3.5 w-3.5" />} label="Reset car" hotkey="R" onClick={thenClose(() => world?.resetVehicle())} />
        <Action icon={<SkipForward className="h-3.5 w-3.5" />} label="Next event" hotkey="M" title={`Now: ${t.missionTitle}`} onClick={() => world?.cycleMission()} />
        <Action icon={<Camera className="h-3.5 w-3.5" />} label={`Camera: ${t.cameraMode}`} hotkey="C" onClick={() => world?.cycleCamera()} />
        <Action
          icon={t.rearViewMirror ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          label={t.rearViewMirror ? 'Mirror on' : 'Mirror off'}
          hotkey="U"
          onClick={() => world?.toggleRearViewMirror()}
        />
        <Action
          icon={t.audioMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          label={t.audioMuted ? 'Sound off' : 'Sound on'}
          onClick={() => world?.toggleMuteAudio()}
        />
        <Action icon={<Radio className="h-3.5 w-3.5" />} label={stationLabel(t.radioStation)} hotkey="N" onClick={() => world?.cycleRadio()} />
        {t.replayAvailable && (
          <Action
            icon={<Film className="h-3.5 w-3.5" />}
            label="Watch replay"
            onClick={() => {
              if (world?.enterReplayTheatre()) onClose();
            }}
          />
        )}
        {canFullScreen && (
          <Action icon={<Maximize className="h-3.5 w-3.5" />} label="Full screen" onClick={thenClose(() => void lockLandscape(browserLockHost(false)))} />
        )}
        {installState === 'available' && <Action icon={<Download className="h-3.5 w-3.5" />} label="Install" onClick={() => void installPrompt.promptInstall()} />}
      </div>
    </section>
  );
}

function Action({ icon, label, hotkey, title, onClick }: { icon: ReactNode; label: string; hotkey?: string; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="flex min-w-0 cursor-pointer items-center gap-1.5 border border-white/15 bg-slate-900 px-2 py-1.5 text-left text-slate-200 hover:border-amber-400/60 hover:text-white"
    >
      <span className="shrink-0 text-amber-400">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {hotkey && <span className="shrink-0 text-slate-500">{hotkey}</span>}
    </button>
  );
}
