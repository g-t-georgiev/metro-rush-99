import { DifficultyButtons } from './DifficultyButtons';
import { useState } from 'react';
import { listThemes } from '@metro/sim/game/content/themes';
import { Download, Maximize } from 'lucide-react';
import { DEV_TOOLS } from '../../config/runtime';
import { MIXER_CHANNELS, MixerChannel } from '../../engine/audio';
import { WeatherMode } from '../../engine/particles';
import { GRAPHICS_QUALITIES, TimeOfDay } from '../../engine/renderer';
import { radioStations, RADIO_OFF, stationLabel } from '../../game/content/stations';
import { useGameEvent, useGameHost, useGameWorld } from '../../hooks';
import { installPrompt } from '../../pwa/installPrompt';
import { useInstallState } from '../../pwa/useInstallPrompt';
import { isHandheld } from '../../config/device';
import { browserLockHost, lockLandscape } from '../landscapeLock';
import { MapCredit } from '../MapCredit';
import { useTelemetry } from '../useTelemetry';
import { ControlsSection } from './ControlsSection';
import { ManualSection } from './ManualSection';

type Section = 'game' | 'sound' | 'controls' | 'manual' | 'test';

const SECTIONS: ReadonlyArray<{ id: Section; label: string }> = [
  { id: 'game', label: 'Game' },
  { id: 'sound', label: 'Sound' },
  { id: 'controls', label: 'Controls' },
  { id: 'manual', label: 'Manual' },
  ...(DEV_TOOLS ? [{ id: 'test', label: 'Test tools' } as const] : []),
];

const TIMES: TimeOfDay[] = ['morning', 'noon', 'evening', 'night'];
const WEATHERS: WeatherMode[] = ['clear', 'cloudy', 'rain', 'snow'];
const heading = 'mb-1.5 text-xs font-semibold text-amber-400';

function choiceClass(selected: boolean): string {
  return `min-h-9 px-2 py-1.5 text-xs capitalize border cursor-pointer ${
    selected ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold' : 'bg-slate-900 border-slate-700 text-slate-300'
  }`;
}

/** The player's own settings, the key bindings and the manual; test tools only in development builds. */
export function SettingsPage({ touchEnabled, onToggleTouch, onMoveButtons }: { touchEnabled: boolean; onToggleTouch: () => void; onMoveButtons: () => void }) {
  const [section, setSection] = useState<Section>('game');
  const mapCredit = useGameEvent('WORLD_READY')?.mapLayout.attribution;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Settings">
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" onClick={() => setSection(s.id)} aria-pressed={section === s.id} className={`${choiceClass(section === s.id)} min-w-20 flex-1`}>
            {s.label}
          </button>
        ))}
      </div>
      {section === 'game' && <GameSettings />}
      {section === 'sound' && <AudioMixer />}
      {section === 'controls' && <ControlsSection touchEnabled={touchEnabled} onToggleTouch={onToggleTouch} onMoveButtons={onMoveButtons} />}
      {section === 'manual' && <ManualSection />}
      {section === 'test' && DEV_TOOLS && <TestTools />}
      <MapCredit text={mapCredit} className="border-t border-white/10 pt-3 text-xs text-slate-400" />
    </div>
  );
}

function GameSettings() {
  const world = useGameWorld();
  const installState = useInstallState();
  const t = useTelemetry((s) => ({
    cameraMode: s.cameraMode,
    transmissionMode: s.transmissionMode,
    wideFov: s.wideFov,
    rearViewMirror: s.rearViewMirror,
    retroMode: s.retroMode,
    headlightsMode: s.headlightsMode,
    signalMode: s.signalMode,
    spottedSiren: s.spottedSiren,
    frameReadout: s.frameReadout,
    graphicsQuality: s.graphicsQuality,
    sharpness: s.sharpness,
  }));
  // Landscape on Android comes with full screen, so whoever left it can go back in.
  const canFullScreen = installState !== 'installed' && isHandheld() && document.fullscreenEnabled && !document.fullscreenElement;
  return (
    <section className="space-y-4">
      <div>
        <h3 className={heading}>Difficulty</h3>
        <div className="grid grid-cols-3 gap-1.5">
          <DifficultyButtons />
        </div>
      </div>
      <div>
        <h3 className={heading} title="Low: 1999 blob shadows, no effects. Medium and high: sun shadows and the post-processing pass.">
          Graphics quality
        </h3>
        <div className="grid grid-cols-3 gap-1.5">
          {GRAPHICS_QUALITIES.map((q) => (
            <button key={q} type="button" onClick={() => world?.setGraphicsQuality(q)} className={choiceClass(t.graphicsQuality === q)}>
              {q}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1.5 stage-sm:grid-cols-3">
        <Setting label="Sharpness" value={t.sharpness === 'auto' ? 'Automatic' : 'Full'} hotkey="" onClick={() => world?.toggleSharpness()} />
        <Setting label="Camera" value={t.cameraMode} hotkey="C" onClick={() => world?.cycleCamera()} />
        <Setting label="Gearbox" value={t.transmissionMode === 'manual' ? 'Manual (Q/E)' : 'Automatic'} hotkey="G" onClick={() => world?.toggleTransmission()} />
        <Setting label="Lights" value={t.headlightsMode} hotkey="H" onClick={() => world?.cycleHeadlights()} />
        <Setting label="Turn signals" value={t.signalMode === 'manual' ? 'Manual (, .)' : 'Automatic'} hotkey="" onClick={() => world?.toggleSignalMode()} />
        <Setting label="Siren when police spot you" value={t.spottedSiren ? 'On' : 'Off'} hotkey="" onClick={() => world?.toggleSpottedSiren()} />
        <Setting label="Mirror" value={t.rearViewMirror ? 'On' : 'Off'} hotkey="U" onClick={() => world?.toggleRearViewMirror()} />
        <Setting label="Wide view" value={t.wideFov ? 'On' : 'Off'} hotkey="Z" onClick={() => world?.toggleWideFov()} />
        <Setting label="Show frame rate" value={t.frameReadout ? 'On' : 'Off'} hotkey="" onClick={() => world?.toggleFrameReadout()} />
        <Setting label="1999 low-res" value={t.retroMode ? 'On' : 'Off'} hotkey="V" onClick={() => world?.toggleRetroMode()} />
      </div>
      {(canFullScreen || installState === 'available') && (
        <div className="flex flex-wrap gap-1.5">
          {canFullScreen && (
            <button type="button" onClick={() => void lockLandscape(browserLockHost(false))} className={`${choiceClass(false)} flex items-center gap-1.5 px-3`}>
              <Maximize className="h-3.5 w-3.5 text-amber-400" /> Full screen
            </button>
          )}
          {installState === 'available' && (
            <button type="button" onClick={() => void installPrompt.promptInstall()} className={`${choiceClass(false)} flex items-center gap-1.5 px-3`}>
              <Download className="h-3.5 w-3.5 text-amber-400" /> Install
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Setting({ label, value, hotkey, onClick }: { label: string; value: string; hotkey: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 border border-slate-700 bg-slate-900 px-2.5 text-left text-xs hover:border-amber-400">
      <span className="min-w-0 flex-1">
        <span className="block text-slate-400">{label}</span>
        <span className="block truncate font-semibold capitalize text-slate-100">{value}</span>
      </span>
      <span className="shrink-0 text-slate-500">{hotkey}</span>
    </button>
  );
}

/** For trying things out: not in the game players get. */
function TestTools() {
  const host = useGameHost();
  const world = useGameWorld();
  const city = useGameEvent('WORLD_READY')?.city ?? host.getCity();
  const t = useTelemetry((s) => ({
    timeOfDay: s.timeOfDay,
    weather: s.weather,
    trafficPct: Math.round(s.trafficDensity * 100),
    policePct: Math.round(s.policeDensity * 100),
  }));
  return (
    <section className="space-y-4">
      <div>
        <h3 className={heading}>Theme</h3>
        <div className="grid grid-cols-2 gap-1.5 stage-sm:grid-cols-4">
          {listThemes().map((th) => (
            <button key={th.id} type="button" title={th.description} onClick={() => host.selectCity({ levelId: city.levelId, themeId: th.id })} className={choiceClass(city.themeId === th.id)}>
              {th.name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <h3 className={heading}>Time of day</h3>
        <div className="grid grid-cols-4 gap-1.5">
          {TIMES.map((tod) => (
            <button key={tod} type="button" onClick={() => world?.setTimeOfDay(tod)} className={choiceClass(t.timeOfDay === tod)}>
              {tod}
            </button>
          ))}
        </div>
      </div>
      <div>
        <h3 className={heading}>Weather and grip</h3>
        <div className="grid grid-cols-4 gap-1.5">
          {WEATHERS.map((w) => (
            <button key={w} type="button" onClick={() => world?.setWeather(w)} className={choiceClass(t.weather === w)}>
              {w}
            </button>
          ))}
        </div>
      </div>
      <Slider label="Traffic" pct={t.trafficPct} onChange={(v) => world?.setTrafficDensity(v)} />
      <Slider label="Police patrols" pct={t.policePct} onChange={(v) => world?.setPoliceDensity(v)} />
      <a
        href={`${import.meta.env.BASE_URL}editor/`}
        target="_blank"
        rel="noopener"
        className="block border border-slate-700 bg-slate-900 py-2.5 text-center text-xs text-slate-300 hover:border-amber-400 hover:text-amber-300"
      >
        Open the level editor
      </a>
    </section>
  );
}

/** 0 to 100 on the screen, 0..1 in the game. */
function Slider({ label, pct, onChange }: { label: string; pct: number; onChange: (share: number) => void }) {
  return (
    <label className="block text-xs text-slate-300">
      <span className="mb-0.5 flex justify-between">
        <span>{label}</span>
        <span>{pct}%</span>
      </span>
      <input type="range" min={0} max={100} value={pct} onChange={(e) => onChange(Number(e.target.value) / 100)} className="w-full accent-amber-400" />
    </label>
  );
}

const MIXER_LABELS: Record<MixerChannel, string> = {
  master: 'Master',
  engines: 'Engines',
  sfx: 'Effects',
  sirens: 'Sirens',
  ui: 'Interface',
  music: 'Radio',
  voice: 'Announcer',
};

/** The audio mixer (roadmap 4.5) and the radio dial; remembered between sessions. */
function AudioMixer() {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({
    master: Math.round(s.volumes.master * 100),
    engines: Math.round(s.volumes.engines * 100),
    sfx: Math.round(s.volumes.sfx * 100),
    sirens: Math.round(s.volumes.sirens * 100),
    ui: Math.round(s.volumes.ui * 100),
    music: Math.round(s.volumes.music * 100),
    voice: Math.round(s.volumes.voice * 100),
    radioStation: s.radioStation,
    policeRadio: s.policeRadio,
    audioMuted: s.audioMuted,
  }));
  const stations = [...radioStations().map((st) => st.id), RADIO_OFF];
  return (
    <div className="space-y-2">
      <button type="button" onClick={() => world?.toggleMuteAudio()} aria-pressed={!t.audioMuted} className={`${choiceClass(!t.audioMuted)} w-full`}>
        {t.audioMuted ? 'Sound off' : 'Sound on'}
      </button>
      <h3 className={`${heading} pt-1`}>Volume</h3>
      {MIXER_CHANNELS.map((channel) => (
        <Slider key={channel} label={MIXER_LABELS[channel]} pct={t[channel]} onChange={(v) => world?.setVolume(channel, v)} />
      ))}
      {world && !world.announcer.hasVoice && <p className="text-xs text-zinc-400">This device has no English voice of its own, so the announcer stays silent.</p>}
      <h3 className={`${heading} pt-1`} title="N cycles stations while driving">Radio</h3>
      <div className="grid grid-cols-2 gap-1.5">
        {stations.map((id) => (
          <button key={id} type="button" onClick={() => world?.setRadioStation(id)} className={choiceClass(t.radioStation === id)}>
            {stationLabel(id)}
          </button>
        ))}
      </div>
      <button type="button" onClick={() => world?.togglePoliceRadio()} aria-pressed={t.policeRadio} className={`${choiceClass(t.policeRadio)} w-full`}>
        {t.policeRadio ? 'Police radio on' : 'Police radio off'}
      </button>
    </div>
  );
}
