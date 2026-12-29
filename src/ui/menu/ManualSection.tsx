import { useMemo, useState } from 'react';
import { DIFFICULTY_LEVELS } from '@metro/sim/game/content/difficulty';
import { BookOpen, Car, Compass, Gamepad2, Globe, Radio, Search, ShieldAlert, Wrench } from 'lucide-react';
import { CAR_CLASS_LABELS, VEHICLE_ROSTER } from '@metro/sim/game/vehicles';

type ManualSectionId = 'quickstart' | 'controls' | 'modes' | 'vehicles' | 'physics' | 'world' | 'multiplayer' | 'workshop';

const SECTIONS: readonly { id: ManualSectionId; label: string; Icon: typeof BookOpen }[] = [
  { id: 'quickstart', label: 'Start', Icon: Compass },
  { id: 'controls', label: 'Controls', Icon: Gamepad2 },
  { id: 'modes', label: 'Modes', Icon: ShieldAlert },
  { id: 'vehicles', label: 'Cars', Icon: Car },
  { id: 'physics', label: 'Physics', Icon: Wrench },
  { id: 'world', label: 'City & AI', Icon: Globe },
  { id: 'multiplayer', label: 'Online & AV', Icon: Radio },
  { id: 'workshop', label: 'Workshop', Icon: BookOpen },
];

const DRIVING_BINDS: readonly { action: string; keys: readonly string[]; note: string }[] = [
  { action: 'Throttle / Brake / Steer', keys: ['W', 'A', 'S', 'D'], note: 'Arrow keys also bound · auto/manual gear response' },
  { action: 'Handbrake / Drift', keys: ['Space'], note: 'Locks rear wheels to initiate corner drifts & stunt chains' },
  { action: 'Gear Down / Up', keys: ['Q', 'E'], note: 'Manual shifts (clean shifts build streaks; redline adds heat)' },
  { action: 'Toggle Auto / Manual', keys: ['G'], note: 'Switches 5-speed automatic and manual M1–M5' },
  { action: 'Horn & Street Challenge', keys: ['B'], note: 'Honks traffic; challenges a nearby AI Roamer in Cruise' },
  { action: 'Rewind Time (Hold)', keys: ['X'], note: 'Scrubs backward through up to 30 s of buffered states' },
  { action: 'Reset Car / Reset Props', keys: ['R', 'T'], note: 'R sets car upright on lane · T restores smashed props' },
];

const CAMERA_WORLD_BINDS: readonly { action: string; keys: readonly string[]; note: string }[] = [
  { action: 'Cycle Camera View', keys: ['C'], note: 'Near Chase → Far Chase → Hood/Bumper → 3D Cockpit' },
  { action: 'Wide FOV / Mirror', keys: ['Z', 'U'], note: 'Toggles wide chase FOV and top-center rear-view mirror' },
  { action: 'Map & Fast Travel', keys: ['M'], note: 'Opens the menu on the city map, with every event beside it' },
  { action: 'Minimap / Next Event', keys: ['Tab', 'J'], note: 'Shows or hides the round map · J goes to the next event' },
  { action: 'Headlights / Radio', keys: ['H', 'N'], note: 'Cycles Auto/On/Off lights · N switches radio station' },
  { action: '1999 Mode / Distance Fog', keys: ['V', 'F'], note: 'Toggles retro low-res aesthetic and linear horizon fog' },
  { action: 'Menu', keys: ['Esc'], note: 'Map, Events, Garage, Online and Settings. Alone, the city waits; with others it goes on and your car stops' },
];

const MODES: readonly { name: string; tag: string; detail: string }[] = [
  { name: 'Free Cruise', tag: 'Open World', detail: 'Explore Midtown or Chicago Loop freely with custom weather, traffic & police. Pull near an AI Roamer and press B to race Head-to-Head.' },
  { name: 'Blitz', tag: 'Solo Sprint', detail: 'Beat the clock through checkpoints across the city, in order, and reach the last one before time runs out.' },
  { name: 'Checkpoint', tag: 'Open-City Race', detail: 'Race AI rivals through open traffic. Take the checkpoints in any order; the finish appears after the last one. Cut through parks, alleys, and freeway ramps.' },
  { name: 'Circuit', tag: 'Closed Track', detail: 'Multi-lap city GP closed off with race barriers. Manage brake balance and cornering lines over every lap.' },
  { name: 'Class Races', tag: 'Restricted', detail: 'Compact Cup, Sport Circuit Trophy, Heavy Haul Derby, and Oddball Sprint swap you into matching class machinery.' },
  { name: 'Fragile Delivery', tag: 'Precision', detail: 'Haul breakable cargo across the city; high-impulse crashes crack integrity.' },
  { name: 'Escape (Heat)', tag: 'Pursuit', detail: 'Outrun locked-on interceptors. Do not get pinned below speed within 8 m for 3 s; break line-of-sight until heat clears.' },
  { name: 'Stunt Show', tag: 'Score Attack', detail: 'Chain big air jumps and drifts before the timer expires to build score multipliers.' },
  { name: 'Tail the Courier', tag: 'Shadow', detail: 'Stay within the min/max distance envelope behind a fleeing courier without blowing cover.' },
  { name: 'Rampage', tag: 'Destruction', detail: 'Smash parking meters, barriers, benches, and hydrants across downtown within the timer.' },
  { name: 'Time Trials & Ghosts', tag: 'Verified PB', detail: 'Solo runs record server-verified replays and spawn a non-solid translucent racing ghost.' },
  { name: 'Online & Cops/Robbers', tag: 'Multiplayer', detail: 'Lobby races plus pursuit tag where one robber gets a 5 s head start against pursuing player cruisers.' },
  { name: 'Difficulty', tag: DIFFICULTY_LEVELS.map((l) => l.name).join(' · '), detail: `Chosen in Events or Settings; wins and unlocks count the same on each. ${DIFFICULTY_LEVELS.map((l) => `${l.name}: ${l.description}`).join(' ')}` },
];

function KeyCap({ label }: { label: string }) {
  return (
    <kbd className="inline-block border border-white/20 bg-slate-900 px-1.5 py-0.5 text-[10px] font-mono-tabular font-semibold text-amber-300 leading-none">
      {label}
    </kbd>
  );
}

/** The manual, on the menu's Settings page. */
export function ManualSection() {
  const [section, setSection] = useState<ManualSectionId>('quickstart');
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();

  const filteredRoster = useMemo(() => {
    if (!q) return VEHICLE_ROSTER;
    return VEHICLE_ROSTER.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.carClass.toLowerCase().includes(q) ||
        v.drivetrain.toLowerCase().includes(q) ||
        v.tagline.toLowerCase().includes(q),
    );
  }, [q]);

  const filteredModes = useMemo(() => {
    if (!q) return MODES;
    return MODES.filter(
      (m) => m.name.toLowerCase().includes(q) || m.tag.toLowerCase().includes(q) || m.detail.toLowerCase().includes(q),
    );
  }, [q]);

  const filteredBinds = useMemo(() => {
    const all = [...DRIVING_BINDS, ...CAMERA_WORLD_BINDS];
    if (!q) return null;
    return all.filter(
      (b) =>
        b.action.toLowerCase().includes(q) ||
        b.note.toLowerCase().includes(q) ||
        b.keys.some((k) => k.toLowerCase().includes(q)),
    );
  }, [q]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col stage-sm:flex-row stage-sm:items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div>
          <h3 className="font-display text-sm font-bold text-white">Driver&apos;s Field Manual</h3>
          <p className="text-[11px] text-slate-400">Metro Rush 99 · Midtown &amp; Chicago Loop · Reference Guide</p>
        </div>
        <label className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter cars, keys, modes…"
            className="w-full stage-sm:w-52 bg-slate-900/90 border border-white/15 pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
          />
        </label>
      </div>

      {!q && (
        <div className="grid grid-cols-4 gap-1">
          {SECTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                section === id
                  ? 'border-amber-400/70 bg-amber-500/15 text-amber-300'
                  : 'border-white/10 bg-slate-900/60 text-slate-300 hover:text-white hover:border-white/25'
              }`}
            >
              <Icon className="w-3 h-3 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {q && filteredBinds && filteredBinds.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-400">Matching Controls</h4>
          <div className="border border-white/10 divide-y divide-white/10 bg-slate-900/50">
            {filteredBinds.map((b) => (
              <div key={b.action} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <div>
                  <div className="font-medium text-white">{b.action}</div>
                  <div className="text-[11px] text-slate-400">{b.note}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {b.keys.map((k) => (
                    <KeyCap key={k} label={k} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {(section === 'quickstart' || (q && 'quickstart cruise rewind fast travel cockpit'.includes(q))) && (
        <section className="space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-2">
            <h4 className="font-display text-sm font-bold text-white">Getting on the Road</h4>
            <p>
              Drive immediately with <KeyCap label="W" /> <KeyCap label="A" /> <KeyCap label="S" /> <KeyCap label="D" /> or{' '}
              <KeyCap label="Arrows" /> and tap <KeyCap label="Space" /> to throw the tail into a drift. Cycle all four
              camera rigs with <KeyCap label="C" /> including the live <strong>3D Cockpit</strong> with working steering wheel,
              speedometer, and rain wipers.
            </p>
            <div className="grid stage-sm:grid-cols-2 gap-2 pt-1 text-[11px]">
              <div className="border border-white/10 bg-slate-950/60 p-2.5">
                <div className="font-semibold text-amber-300">Fast Travel · M</div>
                <p className="text-slate-400 mt-0.5">Open the map and go to any street or event. Not during an event or a police chase.</p>
              </div>
              <div className="border border-white/10 bg-slate-950/60 p-2.5">
                <div className="font-semibold text-cyan-300">Rewind Buffer · Hold X</div>
                <p className="text-slate-400 mt-0.5">Scrub smoothly backward through 30 seconds of live chassis &amp; world state.</p>
              </div>
            </div>
          </div>

          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">Progression &amp; Unlocks</h4>
            <p className="text-slate-400">
              7 vehicles are unlocked at launch. Win Blitz, Checkpoint, Circuit, Delivery, Escape, Stunt, Tail, or Rampage
              events in <strong>Midtown</strong> or <strong>Chicago Loop</strong> to unlock all 16 machines. Driving the{' '}
              <strong className="text-slate-200">Interceptor GT</strong> grants police pursuit immunity outside Escape events.
            </p>
          </div>
        </section>
      )}

      {!q && section === 'controls' && (
        <section className="space-y-4">
          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-400 mb-2">Driving &amp; Gearbox</h4>
            <div className="border border-white/10 divide-y divide-white/10 bg-slate-900/50">
              {DRIVING_BINDS.map((b) => (
                <div key={b.action} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div>
                    <div className="font-medium text-white">{b.action}</div>
                    <div className="text-[11px] text-slate-400">{b.note}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {b.keys.map((k) => (
                      <KeyCap key={k} label={k} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">Camera, Audio &amp; World</h4>
            <div className="border border-white/10 divide-y divide-white/10 bg-slate-900/50">
              {CAMERA_WORLD_BINDS.map((b) => (
                <div key={b.action} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div>
                    <div className="font-medium text-white">{b.action}</div>
                    <div className="text-[11px] text-slate-400">{b.note}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {b.keys.map((k) => (
                      <KeyCap key={k} label={k} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {(section === 'modes' || (q && filteredModes.length > 0)) && (
        <section className="space-y-2">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-400">Events &amp; Game Modes</h4>
          <div className="grid stage-sm:grid-cols-2 gap-2">
            {filteredModes.map((m) => (
              <div key={m.name} className="border border-white/10 bg-slate-900/60 p-2.5 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold text-white">{m.name}</span>
                  <span className="text-[10px] font-mono-tabular text-cyan-300">{m.tag}</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{m.detail}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {(section === 'vehicles' || (q && filteredRoster.length > 0)) && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-400">
              Vehicle Roster ({filteredRoster.length} / {VEHICLE_ROSTER.length})
            </h4>
            <span className="text-[11px] text-slate-400 font-mono-tabular">Sorted by Garage Order</span>
          </div>
          <div className="border border-white/10 overflow-x-auto bg-slate-900/50">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-white/10 text-slate-400 bg-slate-950/60">
                <tr>
                  <th className="px-2.5 py-2 font-medium">Vehicle</th>
                  <th className="px-2 py-2 font-medium">Class · Drive</th>
                  <th className="px-2 py-2 font-medium text-right">Top</th>
                  <th className="px-2 py-2 font-medium text-right">Mass</th>
                  <th className="px-2.5 py-2 font-medium text-right">Unlock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {filteredRoster.map((v) => (
                  <tr key={v.id} className="hover:bg-white/5">
                    <td className="px-2.5 py-1.5">
                      <div className="font-semibold text-white">
                        {v.name}
                        {v.policeImmune ? ' · Patrol' : ''}
                      </div>
                      <div className="text-[10px] text-slate-400">{v.tagline}</div>
                    </td>
                    <td className="px-2 py-1.5 text-slate-300 whitespace-nowrap">
                      {CAR_CLASS_LABELS[v.carClass]} · {v.drivetrain}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-tabular text-amber-300 whitespace-nowrap">
                      {Math.round(v.topSpeedMs * 3.6)} km/h
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-tabular text-slate-300 whitespace-nowrap">
                      {v.mass.toLocaleString()} kg
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono-tabular text-slate-300 whitespace-nowrap">
                      {v.unlockWinsRequired === 0 ? 'Starter' : `${v.unlockWinsRequired}W`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!q && section === 'physics' && (
        <section className="space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-2">
            <h4 className="font-display text-sm font-bold text-white">180–240 Hz Suspension &amp; Surface Coupling</h4>
            <p className="text-slate-400">
              Each wheel runs an independent suspension raycast resolving spring stiffness, damping, camber/toe, lateral
              cornering slip, and drivetrain bias (FWD understeer pull, RWD throttle oversteer, AWD traction). Surface tags
              under every tire drive physics grip, kick-up particles, and Web Audio foley simultaneously.
            </p>
          </div>
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-2">
            <h4 className="font-display text-sm font-bold text-white">Mass Ratios, Deformation &amp; Pro Tuning</h4>
            <p className="text-slate-400">
              Heavy rigs (<strong className="text-slate-200">Hauler C120</strong>, <strong className="text-slate-200">Metro Titan Bus</strong>)
              carry massive kinetic momentum through traffic and roadblocks. Collisions deform 5 chassis zones and can
              detach spoilers, bumpers, or hoods. Open <strong>Garage → Paint &amp; Parts</strong>,{' '}
              <strong>Tuning Bay</strong>, and <strong>Repair Bay</strong> to customize paint, stripes, wheel spokes,
              rim finishes, final drive ratio, suspension stiffness, ride height, drift/grip balance, brake force, and
              chassis/engine repairs.
            </p>
          </div>
        </section>
      )}

      {!q && section === 'world' && (
        <section className="space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">Midtown &amp; Chicago Loop</h4>
            <p className="text-slate-400">
              Both cities preserve open routing across urban avenues, multi-level freeway decks, Grant Park ramps, overhead
              &apos;L&apos; train lines, and bascule river drawbridges (which double as high-speed jump ramps when rising).
            </p>
          </div>
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">Concentric Traffic Bubble &amp; AI Roamers</h4>
            <p className="text-slate-400">
              Civilian traffic flows along road splines inside a velocity-biased bubble around your car—running lightweight
              kinematic steering until struck, when it promotes instantly to full rigid-body vehicle physics. Named{' '}
              <strong className="text-slate-200">AI Roamers</strong> patrol the city in player cars; pull near one in Cruise
              and tap <KeyCap label="B" /> to launch an impromptu Head-to-Head sprint.
            </p>
          </div>
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">ESRB &quot;E&quot; Pedestrian Protection</h4>
            <p className="text-slate-400">
              Sidewalk and crosswalk pedestrians automatically trigger evasive dives whenever any fast-moving vehicle enters
              their proximity radius.
            </p>
          </div>
        </section>
      )}

      {!q && section === 'multiplayer' && (
        <section className="space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">Spatial Relevancy &amp; Non-Solid Ghosting</h4>
            <p className="text-slate-400">
              The multiplayer hub streams the nearest 8–12 drivers inside your local bubble (plus active race competitors)
              and smoothly interpolates incoming telemetry at 60+ FPS. Any player phasing
              into your bubble fades semi-transparent with collisions disabled to prevent phantom high-speed crashes.
            </p>
          </div>
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-1.5">
            <h4 className="font-display text-sm font-bold text-white">Modern PBR &amp; 1999 Retro Mode · Audio Mixer</h4>
            <p className="text-slate-400">
              <strong>High / Medium</strong> graphics render PCF sun shadows, clearcoat car paint, live road wetness/snow,
              thermal glowing brake discs, and bloom. Press <KeyCap label="V" /> or pick <strong>Low</strong> in World for the
              1999 software look. Press <KeyCap label="N" /> to switch live procedural radio stations.
            </p>
          </div>
        </section>
      )}

      {!q && section === 'workshop' && (
        <section className="space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="border border-white/10 bg-slate-900/60 p-3 space-y-2">
            <h4 className="font-display text-sm font-bold text-white">Level Editor, OSM Import &amp; Asset Cook</h4>
            <p className="text-slate-400">
              Open <span className="font-mono-tabular text-amber-300">/editor/</span> to author road splines, bridge elevations,
              districts, and missions in 2D Plan + 3D Orbit preview, or import OpenStreetMap extracts directly.
            </p>
            <div className="border border-white/10 bg-slate-950/70 p-2.5 font-mono-tabular text-[11px] text-slate-200 space-y-1">
              <div>bun run content:build · Validate &amp; bundle catalog JSON</div>
              <div>bun run assets:cook · Cook modular vehicle/prop rigs</div>
              <div>bun run osm:import &lt;file&gt; --id &lt;city&gt; · Convert OSM city</div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
