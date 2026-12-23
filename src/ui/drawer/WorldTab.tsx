import { listLevels } from '@metro/sim/game/content/levels';
import { listThemes } from '@metro/sim/game/content/themes';
import { useGameEvent, useGameHost, useGameWorld } from '../../hooks';
import { WeatherMode } from '../../engine/particles';
import { GRAPHICS_QUALITIES, TimeOfDay } from '../../engine/renderer';
import { useTelemetry } from '../useTelemetry';
import { MIXER_CHANNELS, MixerChannel } from '../../engine/audio';
import { radioStations, RADIO_OFF, stationLabel } from '../../game/content/stations';
import { LevelPacksPanel, useLevelPacksRevision } from './LevelPacksPanel';

const TIMES: TimeOfDay[] = ['morning', 'noon', 'evening', 'night'];
const THEMES = listThemes();
const WEATHERS: WeatherMode[] = ['clear', 'cloudy', 'rain', 'snow'];

function choiceClass(selected: boolean): string {
  return `py-1.5 text-xs capitalize border cursor-pointer ${
    selected ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold' : 'bg-slate-900 border-slate-700 text-slate-300'
  }`;
}

function toggleClass(on: boolean): string {
  return `py-2 px-2.5 border cursor-pointer ${
    on ? 'bg-amber-500/20 border-amber-400 text-amber-300' : 'bg-slate-900 border-slate-700 text-slate-200'
  }`;
}

/** Level select and theme picker: either one rebuilds the world. */
function CityPicker() {
  const host = useGameHost();
  const city = useGameEvent('WORLD_READY')?.city ?? host.getCity();
  // A downloaded city joins the list as soon as it arrives.
  useLevelPacksRevision();
  const levels = listLevels();
  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs font-semibold text-amber-400 mb-1.5">City</div>
        <div className="grid grid-cols-2 gap-1.5">
          {levels.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => host.selectCity({ levelId: l.id, themeId: city.themeId })}
              className={choiceClass(city.levelId === l.id)}
            >
              {l.name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="text-xs font-semibold text-amber-400 mb-1.5">Theme</div>
        <div className="grid grid-cols-2 gap-1.5">
          {THEMES.map((th) => (
            <button
              key={th.id}
              type="button"
              title={th.description}
              onClick={() => host.selectCity({ levelId: city.levelId, themeId: th.id })}
              className={choiceClass(city.themeId === th.id)}
            >
              {th.name}
            </button>
          ))}
        </div>
      </div>
      <LevelPacksPanel />
      <a
        href={`${import.meta.env.BASE_URL}editor/`}
        target="_blank"
        rel="noopener"
        className="block text-center py-1.5 text-xs border border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-400 hover:text-amber-300"
      >
        Open the level editor
      </a>
    </div>
  );
}

export function WorldTab({ onReplayStarted }: { onReplayStarted?: () => void } = {}) {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({
    timeOfDay: s.timeOfDay,
    weather: s.weather,
    trafficPct: Math.round(s.trafficDensity * 100),
    policePct: Math.round(s.policeDensity * 100),
    transmissionMode: s.transmissionMode,
    wideFov: s.wideFov,
    rearViewMirror: s.rearViewMirror,
    retroMode: s.retroMode,
    headlightsMode: s.headlightsMode,
    graphicsQuality: s.graphicsQuality,
    replayAvailable: s.replayAvailable,
    replayDurationSec: s.replayDurationSec,
    replayMemoryKb: s.replayMemoryKb,
    replayCarCount: s.replayCarCount,
  }));

  return (
    <section className="space-y-4">
      <div className="border border-white/15 bg-slate-900/70 p-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-amber-400">Replay Theatre</span>
          <span className="font-mono-tabular text-[11px] text-slate-400">
            {t.replayAvailable ? `${t.replayDurationSec.toFixed(1)}s · ${t.replayCarCount} cars · ${t.replayMemoryKb} KB` : 'Drive to record'}
          </span>
        </div>
        <button
          type="button"
          disabled={!t.replayAvailable}
          onClick={() => {
            if (world?.enterReplayTheatre()) {
              onReplayStarted?.();
            }
          }}
          className={`w-full py-2 px-3 text-xs font-semibold border transition-colors whitespace-nowrap ${
            t.replayAvailable
              ? 'bg-cyan-500 border-cyan-400 text-slate-950 hover:bg-cyan-400 cursor-pointer'
              : 'bg-slate-900 border-slate-800 text-slate-500 cursor-not-allowed'
          }`}
        >
          Open Replay Theatre
        </button>
      </div>

      <CityPicker />

      <div className="border-t border-white/10 pt-3">
        <div className="text-xs font-semibold text-amber-400 mb-1.5">Time of Day</div>
        <div className="grid grid-cols-4 gap-1.5">
          {TIMES.map((tod) => (
            <button key={tod} type="button" onClick={() => world?.setTimeOfDay(tod)} className={choiceClass(t.timeOfDay === tod)}>
              {tod}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="text-xs font-semibold text-amber-400 mb-1.5" title="Low: 1999 blob shadows, no effects. Medium and high: sun shadows and the post-processing pass.">
          Graphics Quality
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {GRAPHICS_QUALITIES.map((q) => (
            <button key={q} type="button" onClick={() => world?.setGraphicsQuality(q)} className={choiceClass(t.graphicsQuality === q)}>
              {q}
            </button>
          ))}
        </div>
      </div>

      <AudioMixer />

      <div>
        <div className="text-xs font-semibold text-amber-400 mb-1.5">Weather &amp; Surface Grip</div>
        <div className="grid grid-cols-4 gap-1.5">
          {WEATHERS.map((w) => (
            <button key={w} type="button" onClick={() => world?.setWeather(w)} className={choiceClass(t.weather === w)}>
              {w}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3 border-t border-white/10 pt-3">
        <label className="block text-xs text-slate-300">
          <div className="flex justify-between font-mono-tabular mb-1">
            <span>Traffic Density</span>
            <span>{t.trafficPct}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={t.trafficPct}
            onChange={(e) => world?.setTrafficDensity(Number(e.target.value) / 100)}
            className="w-full accent-amber-400"
          />
        </label>

        <label className="block text-xs text-slate-300">
          <div className="flex justify-between font-mono-tabular mb-1">
            <span>Police Patrol Density</span>
            <span>{t.policePct}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={t.policePct}
            onChange={(e) => world?.setPoliceDensity(Number(e.target.value) / 100)}
            className="w-full accent-amber-400"
          />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-2 border-t border-white/10 pt-3 text-xs">
        <button
          type="button"
          onClick={() => world?.toggleTransmission()}
          className="py-2 px-2.5 bg-slate-900 border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
        >
          Gearbox: {t.transmissionMode === 'manual' ? 'Manual (Q/E)' : 'Auto'}
        </button>
        <button type="button" onClick={() => world?.toggleWideFov()} className={toggleClass(t.wideFov)}>
          Wide FOV (Z): {t.wideFov ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          onClick={() => world?.toggleRearViewMirror()}
          className={toggleClass(t.rearViewMirror)}
        >
          Rear-view Mirror: {t.rearViewMirror ? 'ON' : 'OFF'}
        </button>
        <button type="button" onClick={() => world?.toggleRetroMode()} className={toggleClass(t.retroMode)}>
          1999 Low-Res: {t.retroMode ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          onClick={() => world?.cycleHeadlights()}
          className="py-2 px-2.5 bg-slate-900 border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
        >
          Lights (H): {t.headlightsMode.toUpperCase()}
        </button>
      </div>
    </section>
  );
}

const MIXER_LABELS: Record<MixerChannel, string> = {
  master: 'Master',
  engines: 'Engines',
  sfx: 'Effects',
  sirens: 'Sirens',
  ui: 'Interface',
  music: 'Radio',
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
    radioStation: s.radioStation,
  }));
  const stations = [...radioStations().map((st) => st.id), RADIO_OFF];
  return (
    <div className="border-t border-white/10 pt-3 space-y-2">
      <div className="text-xs font-semibold text-amber-400">Audio Mixer</div>
      {MIXER_CHANNELS.map((channel) => (
        <label key={channel} className="block text-xs">
          <div className="flex justify-between mb-0.5">
            <span>{MIXER_LABELS[channel]}</span>
            <span>{t[channel]}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={t[channel]}
            onChange={(e) => world?.setVolume(channel, Number(e.target.value) / 100)}
            className="w-full accent-amber-400"
          />
        </label>
      ))}
      <div className="text-xs font-semibold text-amber-400 pt-1" title="N cycles stations while driving">Radio</div>
      <div className="grid grid-cols-2 gap-1.5">
        {stations.map((id) => (
          <button key={id} type="button" onClick={() => world?.setRadioStation(id)} className={choiceClass(t.radioStation === id)}>
            {stationLabel(id)}
          </button>
        ))}
      </div>
    </div>
  );
}
