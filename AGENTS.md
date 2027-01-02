# Metro Rush 99 — Project Agent Instructions

This repository is a monorepo for **Metro Rush 99**, a custom vanilla WebGL2 +
strict TypeScript open-world arcade city racer inspired by *Midtown Madness*
(1999).

## Project Skills

Before modifying gameplay systems, vehicle physics, AI agents, city streaming,
WebGL2 shaders/effects, or HUD/camera features, read and follow the project
skill:

- **`.agents/skills/midtown-madness-1999-spec/SKILL.md`** — Reference
  specification and implementation directives for 1999 arcade-sim mechanics,
  mass-ratio physics, ESRB "E" pedestrian evasion, open-city routing, and retro
  rendering authenticity.

## Git Conventions

The skills `conventional-branch`, `conventional-commits` and
`conventional-comments` (`.agents/skills/`, and `.claude/skills/` for Claude
Code) describe how to name branches, write commits and word reviews. Where a
skill says something else, these rules win:

- Branch from `dev` and open the pull request into `dev`; `dev` goes to `main`
  as a release. Never push straight to either or rewrite their history.
- Name branches `type/short-desc` (`feat/world-map`, `fix/police-stuck`), never
  with an agent prefix (`claude/`, `ai/`) or a generated name.
- Commits and pull request titles follow Conventional Commits; the title is
  the squash merge's commit message. Agents commit on their own branch
  without asking first.
- Review comments follow Conventional Comments (`issue (blocking): ...`).

## Repository Structure

- `src/engine/` — Custom vanilla WebGL2 renderer (`renderer.ts`), math library
  (`math.ts`), procedural 3D meshes (`mesh.ts`; cars in `vehicleMesh.ts`, one
  shaped body per `bodyStyle` plus wheels, mirrors and lights; `wheelArches.ts`
  cuts the wheel openings into any body for full lock and spring travel, so
  place wheels from `wheelLayoutOf`, never from the spec's own track),
  fixed-timestep loop (`time.ts`),
  raycast vehicle physics & spatial hash grid (`physics.ts`), audio engine
  (`audio.ts`: buses and game cues; `soundPlayer.ts` plays JSON sound
  definitions and audio files), instanced particles (`particles.ts`), and plugin-based
  `GameInputController` (`input/`).
  Graphics (roadmap phase 4): `renderFrame()` draws a sun shadow map
  (`shadowMap.ts`: a box that follows the camera, 3x3 PCF), the sky
  (`sky.ts`) and the scene into the post target, then `present()` runs
  `postProcess.ts` (bloom, colour grade per theme, vignette, FXAA). The
  scene shader is `sceneShader.ts` (per-pixel shadows, up to 16 point or
  spot lights from `lights.ts`, lit windows from the facade alpha, wet
  roads, snow, fog). `environment.ts` turns time of day + weather into
  every lighting number (`environmentFor`), tinted by the theme's sky and
  fog. `GraphicsQuality` low is the 1999 look (blob shadows, no post),
  medium and high set map size, light count and effects
  (`QUALITY_SETTINGS`). Items opt out of the shadow pass with
  `castShadow: false`; see-through items are drawn after the opaque ones.
  Street objects that stand still (lamps, posts, trees, signs, markings) are one instanced batch per kind,
  uploaded with `uploadInCells`: sorted by map square (`instanceCells.ts`), so that each view draws only the
  squares in sight and within the haze, and the shadow pass those in the sun's box. Things that move or are
  switched use `uploadInstancedBatch`. Render items marked `instanced` (people, round shadows) are drawn in one call per
  mesh and pass (`instancedItems.ts`), each with its own matrix, tint and up to three `colors`. The numbers are `content/catalog/drawDistance/default.json` (format
  `metro-rush/draw-distance`). A mesh can bring a simpler one for far away (`MeshData.far`): `meshInView` picks it from
  `simpleFromM` on, by how big the item looks in that view. AI cars have one with plain wheels (`createPlainWheelMesh`); an imported model brings
  its own. It has to look the same at that distance, so change both together. Which blocks to load is worked out every few pictures or meters (`StreamingPace`, same file); their fades and
  uploads go on in each. What an item sets for itself in the scene shaders goes through `ItemUniforms` (`uniformValues.ts`), which sends
  only changes: never set one of those uniforms past it. "Show frame rate" in the settings, or `?perf=1`, shows what a frame costs
  (`FrameMeter`, `FrameReadout`): nothing is measured while it is off. It also names the longest step of
  the last half second and the system that took most of it (`ECSWorld.probe`; one that runs jobs of its own tells it about each). Where the
  browser has no timer for the graphics chip, it shows between which times after the last draw call the chip was done (`GpuTimer`).
  With the setting Sharpness on automatic, `AutoSharpness` (`src/engine/autoSharpness.ts`, pure) finds the size the picture is drawn at
  (`renderer.sharpness`; HUD and maps stay as they are). Each change is a trial, taken back if it does not cut the waiting: so it does not
  react when the game's own calculations are the limit. The size that held up is kept per quality (`DrawnSizePreference`), and the next start
  begins with it. The numbers, and with what quality and sharpness new players start on a phone
  (`isPhone` in `src/config/device.ts`) and elsewhere, are `content/catalog/sharpness/default.json` (format `metro-rush/sharpness`).
  Car lamps are marked in the mesh, never found by color: every vertex has a
  lamp (`MeshData.lamps`, `LampKind` in `lampKinds.ts`: head, rear, signal,
  the two halves of a police roof bar). Draw one with `addLamp` in
  `vehicleMesh.ts`; an imported model names its parts or materials
  `lamp_head_l`, `lamp_rear_r`, `lamp_signal_fl`, `lamp_beacon_red`, ...
  (`lampKindOf`). What is lit comes per item (`braking`, `headlightsOn`,
  `signalState`, `beacon`). When cars signal and how roof bars flash (at most
  three times a second) is `content/catalog/lamps/default.json` (format
  `metro-rush/car-lamps`). A driver's planned turn is `SteeringComponent.signal`
  (set it after `seek`, which clears it) or, in traffic, the brain's
  `signalDir`; `carSignals.ts` flashes them and works out the player's own,
  automatic or by two keys (`SignalPreference`).
  Audio (roadmap 4.5-4.7): the mixer is master plus one bus per
  `SoundBus` (`AudioEngine.setVolume`). A sound played with a `position`
  goes through a PannerNode; the listener is the camera (`setListener`).
  `updateEmitters` keeps keyed world loops (other cars' engines, sirens)
  from step to step. The player's tyres play `tyre-roll`, `tyre-dirt`,
  `tyre-wade` or `screech` by surface (`tyreLevels`). `music.ts`
  (`MusicPlayer`) plays a radio station definition live, scheduling notes
  ahead of the audio clock, with an intensity (speed, police chase) that
  switches tracks and opens a filter.
  Whatever starts a sound or a note hands its nodes to `unwireWhenOver` (`audioNodes.ts`), or they pile up in the mixer until a phone's
  sound breaks up. A loop that is always there tells how loud it is (`heardAt`, or a `Plug` in `dynamicAudioDsp.ts`): a silent one is
  unplugged after a while, as a mixer works on silence as hard as on sound. How much sound is kept ready, how far ahead the radio plans,
  the echo and how loud the announcer starts, on a phone and elsewhere, is `content/catalog/mixer/default.json` (format
  `metro-rush/mixer`). What steps leave to be seen or heard only (uploads, the listener, the mix) is handed on once a picture, in
  `GameWorld.handOnSteps`, never in a step: a slow phone runs four or more of them for one picture. New sounds of the world (sirens,
  engines) start there one a picture, and so do lines of the police radio.
  The announcer (`src/game/announcer/`) speaks with the device's own voice (`DeviceSpeaker` in `src/engine/speech.ts`: only
  voices on the device, nothing before the first key or touch). What it says and when is
  `content/catalog/announcer/default.json` (format `metro-rush/announcer`): our own lines per moment (`ANNOUNCER_MOMENTS`).
  `MomentWatcher` finds most moments by comparing telemetry; `forget` it whenever time jumps. The rest call
  `announcer.say(moment)`. One line at a time, and one that has to wait is dropped.
  Walls (`meetWall` in `physics.ts`, for buildings, rails, map edge and
  raised edges) take only the speed into them, rub gently along and turn the
  nose to run beside them. Keep every part of a contact smooth (fade it,
  never switch it): the server drives each run again and refuses one that
  drifts 0.25 m within a second.
  Nitro is seen and heard through `BoostLookSystem` (`src/ecs/boostLookSystem.ts`): a wider view and a
  blur toward the edges (`SpeedBlur` in `postProcess.ts`, part of the last pass; the mirror stays sharp,
  low quality and reduced motion have none). Its `lit` also drives the sound cues `nitro-start`, `nitro`
  and `nitro-end`; use it, not `isNitroActive`, which flickers on an empty tank. The numbers are
  `content/catalog/boost/default.json` (format `metro-rush/boost-look`).
  A phone shakes on the player's own crashes and as nitro lights: `Haptics` (`src/engine/haptics.ts`), nothing where the browser has no
  `navigator.vibrate`, with reduced motion, a menu open or in replays. The numbers are `content/catalog/vibration/default.json` (format
  `metro-rush/vibration`).
  Slipstream is one rule for the player, race rivals, street racers and cops: `packages/sim/src/game/slipstream.ts`
  (where the pull is, how it builds up and fades) and `SlipstreamSystem`, which runs before any car is stepped and sets
  `RaycastVehicle.pull`. Whoever should get it carries a `SlipstreamComponent`. The numbers, with each kind of driver's
  share per difficulty, are `content/catalog/slipstream/default.json` (format `metro-rush/slipstream`). The player has
  none where their inputs are driven again without the other cars (time trials, server-run cars: `agentCollisions` off).
  It shows as streaks of air past the car (`src/game/slipstreamWind.ts`, `renderer.streaks`), a wider view, some of
  the nitro blur and the sound cue `slipstream`; their numbers are `slipstream` in the boost look.
  What damage does to a car is `content/catalog/damage/default.json` (format `metro-rush/damage-handling`).
  Dents on one side pull the player's car to it (`dentSteer`, `packages/sim/src/engine/dentPull.ts`): worked out from
  `deformLevels` alone, so nothing more is sent, saved or rewound, and set only by `PlayerCar`, so AI cars have none.
  A wreck loses the wheel at its worst corner until it is repaired; that is only looks: `LostWheelSystem`
  (`src/ecs/lostWheelSystem.ts`) for the player, AI cars and replays, `packages/sim/src/game/looseWheel.ts` for the way
  the wheel rolls (worked out at once, so it can be shown backward). AI cars have their wheels baked in, last in the
  mesh (`wheelIndices`), and are drawn without one by `RenderItem.lostWheel`.
  Spray on wet roads is soft mist, not cubes: `RoadSpray` (`src/game/roadSpray.ts`) lets every car near the
  camera throw it up, in replays and while time runs back too (a puff's place follows from its age,
  `MistPuffs` in `src/engine/mist.ts`), and `renderer.mist` draws it over the solid things of each view. The numbers
  are `content/catalog/spray/default.json` (format `metro-rush/road-spray`).
  Smoke from tires and damaged cars is `SmokePuffs` (`src/engine/smoke.ts`, a puff's place follows from its age) and is drawn by
  `SmokePass` (`smokePass.ts`), over the solid things of each view, as soft balls worked out per pixel, with a lit and a shaded side and
  noise made by code; thinner near the camera, so that none fills the picture. Its numbers are
  `content/catalog/smoke/default.json` (format `metro-rush/smoke-look`). Sparks, dirt, rain and debris are `ParticleSystem`, solid.
- `src/ecs/` — data-only ECS: sim components (`components.ts`), client-only
  ones for drawing, the camera and engine voices (`presentationComponents.ts`), world resources
  (`resources.ts`), per-step ECS events (`events.ts`), the sim's own fixed
  systems (`simSystems.ts`: vehicle physics, props, mission), the client's
  input, network and render systems (`systems.ts`), AI brains that only write `SteeringComponent`
  (`aiSystems.ts`), shared single-job agent systems for locomotion and
  collision (`agentSystems.ts`), and the client's agent pose sync and police
  lights (`agentVisualSystems.ts`). Fixed systems run in phases:
  `input` → `simulation` → `collision` → `gameplay` → `presentation`.
- `src/editor/` — The level editor (roadmap phase 2), its own page at
  `/editor/` (`editor/index.html`, a second Vite input). `levelSource.ts`
  opens a bundled level or a JSON file and validates it like the content
  build; `levelEdits.ts` holds the pure edits (roads, block painting) on
  the level as written in its file; `pathEdits.ts` the edits for roads at
  any angle (`roads.paths`: points, heights, width, kind, curves) and for
  outlines of any shape (water, river channels, parks, plazas), used by the
  plan's Roads (P) and Areas (A) tools; `entityPick.ts` outlines and picks
  entities; `schemaFields.ts` reads field specs from the zod level schema
  and `SchemaForm.tsx` renders them (the inspector, mission, population and
  level forms); `levelWarnings.ts` finds valid-but-wrong layouts (it runs on
  every step of a drag: look things up in a `PlaceIndex`, never pass over the
  whole city per item);
  `roadOverlaps.ts` finds roads drawn over each other (forks and merges are
  fine) and narrows them, for the warnings and for OSM imports;
  the page opens in Select: a click selects (Shift adds, Shift-drag boxes),
  only what is selected can be dragged, and any other drag pans;
  `SelectionBar.tsx` is the Move/Turn/Copy/Delete buttons by the selection,
  `groupEdits.ts` the edits on all of it as one undo step, `editNames.ts` what
  the Undo button says (by comparing the two levels). A drag only changes
  `pending` (the outlines are drawn from it) and becomes the open level, checked
  and baked, on the drop: never commit an edit per pointer move. Cars, markers
  and structures all face (-sin yaw, -cos yaw);
  `gateEdits.ts` gives the plan its race gates from the game's own
  `raceCourse` and edits a marker's `gate` with handles on the map (a
  checkpoint's own yaw means nothing in a race);
  the Shortcuts tool (K, `shortcutTool.ts`, its edits in `shortcutEdits.ts`) draws ways across open ground, as curves that follow a dragged point
  at once, on the plan and in 3D; the warnings name one that cars cannot drive (`shortcutFaults`);
  the Lights tool (L) shows a crossing's light plan as phases in order (`SignalPanel.tsx`, `SignalPreview.tsx`, `signalDraw.ts`);
  its pure edits are `signalEdits.ts`, judged by the game's own `ownPlan` (`signalPlans.ts`, faults told per turn): a plan with
  a fault never gets into the level, and one that is what `automaticPlan` gives is taken out of it again (seconds set by hand stay,
  even if they are the same, as waiting cars may not cut them short);
  `viewport.ts` is the 2D plan camera; `Preview3D.tsx` is the 3D view
  (Plan / Split / 3D in the toolbar), built with the game's own
  `createCityWorld` and `WebGL2Renderer` from the editor's bake and rebuilt
  after each edit; `orbit.ts` is its camera and picking rays, `gizmo.ts` its
  move (x, z, free) and turn handles, and `pickEntity3D` in `entityPick.ts`
  picks by each outline raised to its height;
  `buildingSetback.ts` keeps buildings off the sidewalks (all 4 m free, at least
  2.5 m on a shallow lot): the OSM import draws their sides back, the warnings
  find any that is too near, `scripts/levels/clearSidewalks.ts <id>` mends a level;
  `osm/` turns OpenStreetMap data (OSM XML or Overpass JSON, `osmData.ts`)
  into a level (`osmToLevel.ts`: roads with bridge heights, water and
  coastline, parks, plazas, buildings as our own prefabs; the only names taken
  from OSM are those of streets, never of a business, a brand or a building),
  used by the editor's "Import OSM…" dialog (`OsmImportDialog.tsx`, which
  can also fetch an area from Overpass, and expand the open level with it:
  `mergeOsmLevel` carries cut-off roads on from the old edge and, with
  `keepInside`, leaves the area already mapped as it is) and by `bun run osm:import <file>
  --id <id>`; an imported level carries the ODbL credit in its
  `attribution` field, shown by `MapCredit` on the loading screen, the Map page, in Settings and in the editor,
  not on the driving screen (Georgi's choice, Dec 2026). Keep that credit on any level built from OSM data;
  `planDraw.ts` draws the bake; `devSave.ts` talks to the dev-only save
  endpoint (`scripts/devLevelApi.ts`, a Vite plugin: `PUT
  /api/dev/levels/:id` writes `content/levels/<id>/level.json` with
  `formatContentJson` from `@metro/content`, so saved files diff cleanly).
  Play-test hands the level to the game through local storage
  (`src/game/content/playtest.ts`); the game opened with `?playtest` runs a
  `PlaytestSession` (`src/game/playtestSession.ts`) that loads it and calls
  `GameHost.reloadLevel()` on each newer write.
- `src/game/` — Vehicle roster (`vehicles.ts`), the city bake (`cityBake.ts`:
  level JSON to road graph, colliders, surfaces, props and minimap, no GPU;
  roads at any angle and raised decks come from `roadNetwork.ts` and
  `roadDecks.ts`, water and ground of any shape from `areas.ts`, with a
  railed bridge wherever a ground road crosses water; the rails at raised
  junctions come from `openCorners`, each junction's slab is one outline
  (`bake.deckPads`) for drawing, physics and rails, side rails are drawn from
  `bake.deckSideRails`; rails keep off every lane (`onWayThrough`), and
  are `barrier` colliders, which cars are never lifted onto; `bareOutline`
  then rails whatever edge of all the raised roads together is still bare, and
  `keepOnRaisedRoads` in `physics.ts` holds a car inside that same outline, so
  change both together; no raised edge that holds a car may be left without a
  rail (`tests/rampRails.test.ts` allows 0 m in both cities), and the short
  joint where two raised roads part is a `nose`, which leads a car round;
  a junction's slab is not flat: `slabHeightAt` (`engine/slabSurface.ts`) is its
  height for drawing, physics, rails and AI alike, never below a road that
  meets there; where one raised road lies up to 1.75 m over another's lane,
  `deckWedges.ts` lays a gentle slope between them (none if there is only room
  for a steep one);
  a raised road's outline is its ribbon (`deckRibbon.ts`, `bake.deckRibbons`):
  two that run on into each other share one slanted end line and one width, and
  a wide road narrows over 4 m per metre before a narrow one, at a junction only
  on the side where the narrow one goes on (`endHalves`), so that no junction rail
  stands across a lane (`tests/rampRails.test.ts` allows none). Drawing
  (`src/engine/deckMesh.ts`), rails, colliders, wedges, walls and lamps all read
  it, so take an edge from `ribbonPoint` and never from `halfWidth` alone;
  `deckBends.ts` rounds sharp bends into short pieces when the road graph is
  built (less where another raised road lies beside), so a graph has more nodes
  than the level has points; `dropLoneRails` takes out short rails that guard
  nothing; `tests/deckBends.test.ts` allows no corner that sticks out and no
  rail piece under 4.1 m on its own;
  `deckWalls.ts` closes the space under a raised road wherever the tallest
  vehicle has no room (`DECK_HEADROOM_M`): walls along its sides and one across,
  the same list drawn and solid, never across a street. Its last piece up to the map edge (`elevatedEdgeExits`) is closed the same
  way, and past the edge it comes down to the ground (`exitHeightAt`, `exits.downGrade` in the street rules) before it meets another
  way out: whatever stands or drives there takes its height from that. A road more than
  `CAR_CLIMB_M` above a car's wheels is over it: AI code that asks
  `groundHeightAt` where a car stands passes the wheels' height and that limit; `scripts/levels/levelForks.ts <id>` levels the ramps of a
  city where they split and join (run it on a freshly imported level, not on its
  own output, and bump `revision`); `scripts/levels/repairRoads.ts <id>` then mends
  the layout (joins raised ends to the road beside them, levels and narrows
  roads that lie over each other, takes out what nothing leads to and, last,
  ramps that still run inside a road and that nobody needs; never a race route
  or a road with a marker on it) and keeps every road level until its edge is clear
  of the roads it meets, so none seems to come out from under another
  (`--joins` does only that), `roadFaults.ts <id>` lists what is wrong, and
  `tests/roadFaults.test.ts` allows none of it in either city;
  `scripts/levels/laneSteps.ts <id>` takes out steps left in the lanes, but no
  go that makes a ramp too steep or a passage too low (bump `revision` after it);
  `tests/junctionLedges.test.ts` allows
  no step over 10 cm in a lane of either city (look at `deckWedges.ts` first if one comes back);
  ground roads that end
  within 20 m of the map edge are exits from `edgeExits.ts`: the visuals run
  them on past a striped barrier gap in the wall, and traffic that drives
  into one unseen re-enters at another exit away from the player)
  the simulated city over it (`citySim.ts`: colliders, props, drawbridge and
  train as plain data) and the city's visuals drawn over that same object
  (`cityBuilder.ts`, `createCityWorld`),
  missions (`missions.ts`: `MissionManager` and `missionsFromLevel`, which
  resolves a level's missions and marker ids), camera controller (`chaseCamera.ts`),
  `EntityFactory` (`prefabs.ts`, spawns a resolved level population; the
  client passes an `AgentDresser` from `agentVisuals.ts` that adds meshes,
  shadows and engine voices), services
  (`services/SettingsService.ts` for world/presentation settings,
  `services/PlaySettingsPreference.ts` for those remembered on the device: quality,
  camera, lights, wide view, low-res and gearbox,
  `services/ProgressionService.ts` for garage unlocks), the HUD snapshot
  builder (`telemetry.ts`), the browser client (`gameWorld.ts`: wraps a
  `Simulation` with renderer, camera, particles, audio, input and network),
  `GameHost.ts` (owns the world and its loop outside React) and the typed game
  event bus (`events/`).
  A world is built in steps, so the page never stands still: long work is a
  generator (`Steps`, `packages/sim/src/engine/steps.ts`) that yields the part
  it is on, and `runSteps` runs the same code in one go for the server, the
  tests and the editor (`bakeLevel` and `bakeLevelSteps`, `createCityWorld` and
  `cityWorldSteps`, ...). `loading/BuildRunner.ts` runs `gameWorldSteps` in
  10 ms slices for every start, city or theme change, play-test reload and
  restored graphics context; a newer request cancels it, and what was made is
  freed in the generators' `finally` (hand anything the renderer does not own to
  `own`). `loading/buildParts.ts` holds each part's share of the bar and its
  line; a new part must be listed there. In a loop that takes over about 20 ms,
  add a `yield`, never change the order of the work. A change that only makes
  the bake quicker must not move anything: `bun run bake:fingerprint` before and
  after, on one computer, has to print the same lines. Shaders are all started
  first and compiled in parallel (`engine/programs.ts`: a pass lists its own in
  `..._PROGRAMS`), and `engine/warmUp.ts` draws each program and state once
  behind the loading screen: add a new material or blend state to its card.
  What a race needs at its start is made there too: the rivals' lines (`Simulation.prepareRaces`, `RivalLines`; one
  worked out at the start is the same) and the cars for class races (`GameWorld.prepareClassCars`).
  The world's first steps are run there as well (`GameWorld.firstSteps`; `firstSteps` in the catch-up numbers), as the first steps take many times as long as
  later ones. While playing, a frame stops catching up once its steps took far longer than usual on that device (`CatchUpLimit` in
  `engine/time.ts`, numbers in `content/catalog/catchUp/default.json`, format `metro-rush/catch-up`): after a slow moment the game
  runs slower for a bit, and does not freeze. Never with others in the room, who share the clock.
  `ui/LoadingScreen.tsx` shows the bar from the page's first picture on (`App` draws no HUD while no world is running) and, if a
  step throws, the error with a Reload button.
- `packages/sim` (`@metro/sim`) — the game with no presentation:
  `sim/Simulation.ts` (city, player car, AI and mission, stepped from player
  inputs), the city bake and sim, road graph, missions, vehicles, content
  loading, the sim's ECS components and systems, and the pure engine parts
  (math, physics, propGrid, scene, input types). Its `src/` keeps the same
  `sim/`, `game/`, `ecs/`, `engine/` folders as the client's `src/`, and the
  client, server, scripts and tests import it as `@metro/sim/<folder>/<file>`
  (no relative paths into it). It runs in Bun as is; `tests/simulation.test.ts`
  fails if it imports anything outside itself, `@metro/shared`,
  `@metro/content` and the content JSON, type-only imports included. Keep
  GPU, DOM and presentation code (even its types) in `src/`: render
  components are `src/ecs/presentationComponents.ts`, a theme's look
  `src/game/content/themeLooks.ts`, AI meshes `src/game/agentVisuals.ts`.
- `src/sim/` — client-side recording of runs (`runRecorder.ts`).
- `src/hooks/` — the only bridge from React to the game: `useGameCanvas`,
  `useGameEvent`, `useGameSelector`, `useGameWorld`, `useMenuOpen`, etc.
  They subscribe to `GameHost.events`; nothing in the game loop calls React.
- `src/ui/` — HUD panels (`hud/`) and the full-screen menu (`menu/`).
  Each panel reads only the telemetry fields it shows via `useTelemetry`, so
  `App.tsx` is just layout and menu state.
  The driving HUD (Georgi's design, Dec 31, 2026) is numbers straight on the picture round a gauge, everything out at
  the edges. Dark glass (`hud-glass`) is only under what has several lines to read. Its rules:
  - `hud/hudLayout.ts` (`hudLayout(screen)`, pure) places everything: read-outs,
    map, mirror, touch buttons, messages. Never give a HUD part its own screen
    position; add a rect there, and `tests/hud.test.ts` checks that nothing
    overlaps on 30 screens. Every part keeps its place whether it shows or not. Sizes
    grow with the screen between a smallest and a largest one.
  - There is one arrangement each for desktop, tablet and phone (and one for touch windows higher than wide, such as half a tablet). Desktop and tablet
    are alike: goals, best run and rivals at the left, `events` at the right, small map, clock and gauge along the bottom. On phones
    the goals are at the right under Map and Menu, the rivals under the small map, and the clock at the bottom center shares its
    place with the racer's card (`RaceOffer`), as no race is offered during an event. Phones use the strips beside the camera; only
    what is as high up as the camera (`cameras`) steps inward, on the one side it is on (`cameraSide` in `stage.ts`).
  - `Toolbar` over the steering has the switches of touch screens: next camera, mirror, small map.
  - The player can move and resize the touch buttons: `hud/ownButtons.ts` (pure) puts them over `hudLayout`'s usual places, kept as shares of
    the usable screen (`services/ButtonPreference.ts`, sideways and upright apart), only where no read-out, message or other button is.
    `ButtonEditor` is the screen for it. What each button shows is `components/touchButtonFaces.tsx`. The limits are
    `content/catalog/touchButtons/default.json` (format `metro-rush/touch-buttons`).
  - How long each short message stays is `content/catalog/messages/default.json` (format
    `metro-rush/message-times`); a message that follows a game event uses `useNotice`.
  - `hudReadouts.ts` decides what is shown (only what applies: no damage bar on
    an undamaged car, no clock in cruise), `hudPainter.ts` draws it on one
    canvas and repaints a region only when its value changes. `DriveHud` feeds
    it from TELEMETRY without React.
  - `gaugePainter.ts` draws the gauge's two arcs in its own units: revs from yellow to red, and N2O in blue over them, with a bottle left of their start (part of the gauge's width).
  - `gaps` is the run to beat, which is the ghost's in a time trial and else the player's best (seconds to other cars are in the
    standings). Best runs are kept with every
    gate's time by `services/BestRunStore.ts` (local storage, per layout and `runKey`; not in a play-test).
  - The sign to change up (manual, gears 1 to 4) starts at `shiftFromRpm` in `content/catalog/hud/default.json`
    (format `metro-rush/hud-tuning`); past the redline the gear turns red.
  - Text is Archivo Narrow, white (amber for a warning) with a dark outline
    and a soft shadow: `HudPainter` on the canvas, the `hud-text`,
    `hud-accent` and `hud-button` classes in the DOM. It has to read on snow
    and at noon, so check there.
  - `RaceStandingsList` is the race standings: `game/raceStandings.ts` (pure)
    ranks the cars and works out the seconds between them, and telemetry
    carries the rows only in a race against others. How see-through they are is
    `STANDINGS_OPACITY`. Where not all of them fit, `rowsAround` picks those round the player.
  - Short messages go in the one centred notices stack in `App.tsx`, never in
    a place of their own. Actions that are not for driving go in the menu.
  The menu (`menu/GameMenu.tsx`, Georgi's choice, Dec 2026) is one full-screen
  page with Map, Events, Missions, Garage, Online and Settings along the top and Drive at
  the right; Map (M) and Menu (Esc) at the top right of the HUD open it, and
  there is no Pause button. `GameHost.setMenuOpen` stops the world only while
  the player is alone (`GameWorld.canPause`); with others in the room it goes
  on, `GameInputController` keeps the keys from the car and `InputSystem`
  drives `stoppingInputs`. `game/menuLock.ts` says when there is no car change,
  repair or fast travel (an event, a police chase); `GameWorld` refuses them
  then and `LockNote` says why. `menu/mapView.ts` (pure) turns places into
  points of the big map and back; `cityMapDrawing.ts` draws the city on it and `useMapCamera.ts` moves it (Map page and race maker). Test tools (theme, time, weather, traffic,
  editor link, every car) show only with `DEV_TOOLS` (`config/runtime.ts`):
  development, or a build made with `VITE_DEV_TOOLS=1`, as the Pages previews
  of every branch but `main` are. Without them a city
  always loads in its own theme.
  The garage is `menu/garage/` (the page, the turntable, one file per tab); its buttons are `Choice` and
  `Swatch` in `parts.tsx`. The replay's controls (`hud/ReplayOverlay.tsx`) are bare on the picture.
  Sliders are `hud-slider` with `--done`. No replay camera stands in or behind a wall: `ReplayCameraDirector`
  asks `clearShare` (`game/replayView.ts`), so give a new camera its place before that check.
  Replays are kept and shared by `src/game/replays/`: `replayFile.ts` packs one (gzip; as text for a phone's share sheet)
  and reads it back, `ReplayShelf.ts` keeps them in IndexedDB `metro_rush_99_replays`, `shareReplay.ts` shares or saves. A
  file may come from anybody: whatever is added to a recording goes through the schema in `replayFile.ts` or, for the packed
  frames, `indexReplayFrames`, and nothing in it may say who drove. A change to the frames' layout raises `FILE_VERSION`
  and has to keep reading the old ones. Nothing in a recording may be an entity's id. `GameHost.watchReplay` shows one, in
  its own city; `GameWorld` puts the player's car in costume and `SettingsService.setScene` gives the light and weather of
  then, both only until it closes. Of a long drive the recorder holds the last minutes (`dropBefore` in `raceReplay.ts`, from
  an anchor on; whatever has a state of its own has to stay right there). Limits: `content/catalog/replays/default.json` (format `metro-rush/replay-rules`).
  The game sits in a stage (`GameStage.tsx`, `stage.ts`): the window, or on a
  phone or tablet held upright the window turned a quarter, so both always play in
  landscape (touch laptops, tall desktop windows and half of a tablet's screen are never
  turned). The first tap also asks Android for full screen and a landscape
  lock (`landscapeLock.ts`). Inside the stage never ask the window: use `cqw`
  and `cqh` for `vw` and `vh`, `stage-sm:`, `stage-md:`, `stage-lg:` and
  `stage-wide:` for `sm:`, `md:`, `lg:` and `landscape:`, `useStage()` for the
  size, and pass every `clientX`/`clientY` through `toStage` (rects through
  `rectOnStage`). Never render UI outside `GameStage`.
- `src/components/` — React UI overlays (`Minimap2D.tsx`, `TouchControls.tsx`).
  The small map's streets are drawn once onto a sheet round the car (`MapSheet`, `src/ui/minimap/mapSheet.ts`), which is then only
  turned and moved: what never moves goes on the sheet, marks are drawn over it in every picture.
  Gas and N2O are worked by one thumb (`ThumbPedals` in `src/engine/input/`, by the thumb's place, as the button first touched
  keeps the pointer): N2O alone gives gas too, and Brake ends both. With automatic gas (`GasPreference`) the car drives by itself from
  the first touch on; `restGas` whenever the car is put somewhere (`GameWorld.snapCamera` does).
- `src/pwa/` — install as an app (roadmap 6.1): `public/manifest.webmanifest`
  (relative URLs, so it works at the root and under a Pages preview path;
  fullscreen, landscape, an editor shortcut) and its icons in
  `public/icons/` (`icon.svg` and `icon-maskable.svg` are the sources of the
  PNGs; re-render them at the sizes the manifest names if the mark
  changes). `installPrompt.ts` keeps Chromium's `beforeinstallprompt`
  offer (imported in `main.tsx` so an early offer is not missed) and
  `useInstallState` shows the Install button in the menu's Settings while one is open.
  Safari has no offer: Share → Add to Home Screen uses the
  `apple-touch-icon` and meta tags in `index.html`.
  Offline (roadmap 6.2): `src/pwa/sw.ts` is a third build input, written
  as `sw.js` with no imports (`vite.config.ts` `entryFileNames`; never import
  `swRoutes.ts` from page code or it splits into a shared chunk, and the
  build fails). `scripts/pwaServiceWorker.ts` fills its
  `__PRECACHE_MANIFEST__` with every built and `public/` file (no `.md`,
  maps or server bundle) and a version hashed from their contents. Rules in
  `swRoutes.ts`: page loads get the cached game or editor page whatever the
  query, the game's files are cache-first, `/api/` and `/ws` always go to
  the network, the web fonts named in `index.html` are fetched at install (`keepFonts`) and refreshed as used. Cache names carry the scope
  (`metro-rush:<path>:<version>`), so Pages previews on one origin keep
  their own. `registerServiceWorker.ts` registers it in production builds
  only (dev unregisters any left over), checks for a new build hourly and
  when the tab comes back, and `UpdateNotice` says "works offline" after the
  first install or offers Restart when a new build waits (the worker takes
  over on `SKIP_WAITING`, then the page reloads once).
- Level packs (roadmap 6.4): `content/packs/<id>/level.json` are levels
  the server hands out but the app does not bundle (`gen-content` skips
  `packs/`; the content test still validates them; `old-midtown`, the
  original hand-made city with its own mission ids, is the first).
  `apps/server/src/content/levelPacks.ts` reads `content/levels` and
  `content/packs`, checks each with `checkLevelPack` (`@metro/content`: the
  level schema, and every car, prefab, structure and theme it names must be
  in the app's catalog), adds packs to the server's `GAME_CONTENT` (rooms,
  races, time trials) and serves `GET /api/levels` (`LevelPackInfo`, hidden
  levels left out) and `GET /api/levels/:id` (ETag = `levelVersion`, a
  16-hex fingerprint of the parsed level, the same in browser and server);
  the dev server re-reads them per request. The city a race needs is baked ahead (`bakeAhead` in
  `apps/server/src/content/bakedLevels.ts`, in slices after the start), as a whole bake at once keeps every room waiting;
  get one with `bakedLevel`, never with `bakeLevel`. On the client
  `src/game/content/levelPacks.ts` (`levelPacks`) keeps downloads in IndexedDB
  `metro_rush_99_packs` and adds them to `GAME_CONTENT` in `main.tsx` before
  the first render; the Events page's `LevelPacksPanel` downloads, updates (a
  bundled city whose server layout differs, same or newer revision) and
  removes them (a removed update brings back the bundled layout). Joining a
  room on a city this device lacks downloads it first (`GameHost` takes an
  `ensureLevel`). City lists and `ProgressionService`'s win cap read the
  catalog when used, never once at import, so a download shows at once.
- `tests/` — unit tests for `bun test`; CI runs them. `bun run test` (`scripts/runTests.ts`, `scripts/test/`) runs
  each file in a process of its own, several at a time (`--jobs N`; else half the cores, at most 3), and fails unless
  every file it found ran to its end. `bun run test race hud` runs the files with that in their names; with an option
  of bun's own (`-t "name"`) it is plain `bun test`. So a test file must not need another one, a fixed port (listen
  on 0) or a fixed folder (`mkdtemp`). `scripts/test/slowest.json` has the seconds the slow files take on GitHub: they start
  first, and CI deals the files out by it (`--part 1/3`, `dealOut`). Bring it up to date from a CI log when that changes.
- `packages/shared/` — Shared ECS runtime (`ECSWorld`, `Component`, `System`)
  and network/storage DTOs (`@metro/shared`).
- `packages/content/` — Content formats (`@metro/content`): entity kinds and
  other closed sets as `as const` enums (`kinds.ts`), zod schemas per format
  (vehicle, pedestrian, structure, level, theme, sound, station, traffic, mood, police, racers, characters, people, difficulty), `parseContent` with
  file + field-path errors and level cross-reference checks, and JSON Schema
  generation.
- `content/` — Game data as JSON (catalog, themes, sounds, levels) plus the
  generated `schema/` folder. Run `bun run content:build` after adding a file
  or changing a schema (it also regenerates
  `packages/sim/src/game/content/contentFiles.generated.ts`, the bundled index that
  `GAME_CONTENT` in `packages/sim/src/game/content/catalog.ts` loads); tests validate every
  file and fail on stale generated files. A built page trusts those files and
  only fills in their defaults (`fillDefaults`, held to the full check by a
  test); level packs, play-tests and the editor are always checked in full. Vehicles live in
  `content/catalog/vehicles/*.json`; `packages/sim/src/game/vehicles.ts` flattens them into
  `VEHICLE_CATALOG` (all) and `VEHICLE_ROSTER` (the `player` role, for the
  garage), and `visual.bodyStyle` picks the mesh builder. A car with
  the `police` role is for cops only (and the player): never put anyone else in
  one (`isPoliceCar`; `tests/policeCars.test.ts`). Every player car
  has a `class` (compact, sport, heavy, special; the content check enforces
  it). A mission with `carClass` is a class race: `GameWorld` swaps the
  player into the first unlocked car of the class (`CAR_SWAPPED` event,
  `ClassRaceNotice`), only population rivals with that `class` race (rivals
  without one race the open races), and the server refuses other cars
  (`RaceRoom.setReady` takes the client's `vehicleId`; `replayRun` for time
  trials). `physics.offroadGrip` (0..1) keeps grip and pace on grass. Traffic, police,
  rival and pedestrian spawns come from `population` in
  `content/levels/midtown/level.json`; `packages/sim/src/game/content/population.ts`
  resolves it with the level's seeded RNG (`createRng` in `@metro/content`).
  The city layout is that level's `entities`, placing structure prefabs from
  `content/catalog/structures/`; its `missions` name `marker` entities for
  their start and checkpoints. `packages/sim/src/game/content/levels.ts` loads the level.
  Checkpoints are race gates (`packages/sim/src/game/raceGates.ts`), one set of
  pure rules for the player's mission, the AI rivals and the server's referee:
  never test a checkpoint's distance yourself. `raceCourse(mission, roadGraph)`
  gives the fixed part (each gate's direction and width from the road route,
  the road between them), `advanceGates` moves one racer's `GateProgress` along
  a segment (nothing is jumped over, the crossing time is interpolated, laps
  need every gate in order) and `courseDistance` ranks racers. Only circuits
  mind which way a gate is passed; a marker's optional `gate` (`yawRad`,
  `widthM`, `anyWay`) overrides. Split times compare with the ghost in a time
  trial, else with the player's best run.
  A mission with `"order": "any"` (the open checkpoint races) takes its checkpoints in any order, the last one last, and
  has no laps. `course.open` (`packages/sim/src/game/openOrder.ts`) knows which gates count now (`GateProgress.taken`, one
  bit per gate) and measures every car alike by the shortest road through the gates it has left (`roadField.ts`), so never
  ask `checkpointIndex` for the next gate there: `GateRun.next` is the one pointed at. Rivals keep the listed order
  (`inOrder`), so list the shortest one. A best run is compared with only where both have passed the same gates.
  A race as the player wants it (laps, opponents, weather; `packages/sim/src/game/raceSetup.ts`, chosen in
  `RaceSetupPanel`) is the standard mission with a `setup` holding only what differs (`withSetup`). It has its own
  `runKey`, so its best time is apart, and `GameWorld` counts no win for it. Retry, rewinds and a rebuilt world keep it;
  every other start (next event, map, time trial, online race) is the standard race, so pass a setup only from the
  menu. Who races is `RivalBrainComponent.racesIn(carClass, opponents)`: never compare a rival's class yourself. An open
  race with more opponents than it has drivers borrows the city's class drivers of about their speed (`rivalRanks`). The
  chosen weather lies over the setting (`SettingsService.setRaceWeather`) and takes the same grip from the player, rivals
  and police. What is on offer, and the grip in each weather, is `content/catalog/raceChoices/default.json` (format
  `metro-rush/race-choices`).
  Practice (the button beside Start) is such a setup too, `practice: true`: the same course with no rivals and no limits,
  so nothing ends it before the finish. `practised` in `raceSetup.ts` takes them out of the mission's blocks; whether there
  are traffic and police is `practice` in the race choices. It counts for nothing but its own best time (`allSplits` is
  the list at the end), and `raceAfter` gives the race it was for. `RaceSetup.opponents` may be set in it: that is for then.
  A race the player draws on the map (`packages/sim/src/game/ownRace.ts`: junctions on the ground, `planOwnRace` gives
  the mission or what is wrong) is a `checkpoint` mission with `own`: no win, no small goals, leaderboard, time trial or
  online race, and not where the server drives the cars (`GameWorld.canDriveOwnRaces`). It is in no list:
  `MissionManager.find` asks `ownRace` for it, so look events up with `find`, never in `list()`. It races along its `roads`,
  the very ones drawn, not a route worked out again. Its id is its route, so its best time goes with that.
  `services/OwnRaces.ts` keeps them on the device by city; `menu/RaceMaker.tsx` draws them (`raceDraft.ts`, pure). The limits
  are `own` in the race choices.
  Small goals (`smallGoals` of a mission: more to try, never needed for the win) are one judge per type in
  `packages/sim/src/game/mission/smallGoals.ts`, reading what a run counts anyway (`MissionCounters`, so a rewind puts them
  back). The type is what a finished one is saved under (`ProgressionService.recordSmallGoals`), kept only with a win of the
  standard race: `withSetup` drops them, and `MissionManager.smallGoalsCount` is off online and in time trials. They unlock
  nothing. A new type needs its schema (`smallGoals.ts` in `@metro/content`), its judge and its line in `src/ui/smallGoalWords.ts`.
  Three things can be added to a mission along gates, each a field of its own and part of a block. `slalom` (rows of
  cone gates between two markers, `packages/sim/src/game/slalom.ts`): a missed gate adds its seconds to the mission clock
  at once, so splits, best times and the server's check all agree; the same row driven back has to have an even number of
  gates to use the same cones, and says `after` which checkpoint it counts (the content check asks for it), or backing up
  on the way out would drive it. `timeBonus`: the time a checkpoint gives, worked out from the gates passed
  (`timeAllowed`), never kept. `pits` (`pits.ts`): driving into one repairs the car and fills its nitro
  (`missions.takePit`, called by `MissionSystem` and by `ghostReplay.ts`: change both together). `traffic: "off"` empties
  the streets. An event with a slalom or a pit gate is driven alone, never raced online (`racesOnline` in
  `packages/shared/src/race.ts`), as the referee knows neither. Numbers are `slalom` and `pit` in the mission rules.
  Cones and police barriers are props kept in store (`PropStore`): put out when needed, away once unseen, ground level only.
  The gates that stand in the world are only looks: `RaceGateMarks` (`src/game/raceGateMarks.ts`) says where the next
  one, the one after it, the finish, pit gates and slalom gates stand (as wide as the road, posts out of buildings), `GateMarkerSystem`
  (`src/ecs/gateMarkerSystem.ts`) places them; their numbers and colors are `content/catalog/gates/default.json`
  (format `metro-rush/gate-look`), their meshes `src/engine/gateMesh.ts`.
  Missions are made of blocks (`packages/content/src/schemas/missionBlocks.ts`: goals,
  limits, scene, car). `missionSteps` (`missionPlan.ts` beside it) is the one place that says
  which blocks a `kind` is made of; the `kind` form stays readable for good, as downloaded
  cities and saved play-tests use it. A new block goes in `CONTROLS` there with what it
  controls, and `stepClashes` fails the content build when two control the same thing.
  In the game `stepOf` (`packages/sim/src/game/mission/blocks.ts`) gives a mission's blocks and
  one judge per goal and limit (`goals.ts`, `limits.ts` beside it) says how it stands. A judge
  keeps nothing (counts are plain data in `MissionCounters`) and never ends a mission: only
  `MissionManager` does. Ask for a block (`goalOf`, `limitOf`, `closesStreets`), never for a
  mission's kind.
  A mission of the kind `steps` lists its steps (`steps`: id, title, blocks, and from the second
  one on a `start` marker). `stagesOf` (`mission/stages.ts`) makes each a mission of its own with
  the same id, and `MissionManager` runs one at a time: `mission.stages` are all of them, `stage` says
  which one a definition is. File anything that is kept per run (best times, tailed cars, lines)
  under `runKey(mission)`, never the id. Every step has to be done, a race among them has to be won.
  Going straight on keeps the car as it is (`Simulation.setNextStep`; cops for it come from streets
  out of sight, `escape.onRoad` in the police JSON); coming back later starts at the step's own start,
  repaired. `ProgressionService` saves finished steps by mission and step id (so never rename a step's
  id), whatever the difficulty, until the mission is won. A rewind never goes back past a finished
  step. What a list of steps may not hold is in `stepListFaults` (`missionPlan.ts`); the markers of any
  mission come from `missionMarkers`.
  In the editor `MissionBlocks.tsx` shows what a mission is made of (words in `missionWords.ts`: a new
  block needs its line there) with its clashes; blocks that go together but hardly should are
  `stepDoubts` in `missionPlan.ts`, shown as warnings. The forms edit any list of the schema item by item
  and any union told apart by `type` as blocks (`each`, `blocks`, `least` of a `FieldSpec`), so a new
  block shows up by itself; ids to choose from are in `fieldChoices.ts`. A level whose parts only do not
  fit together stays open to be mended; `checkedEdit` refuses an edit that the schema does not take.
  `splitIntoSteps` (`stepEdits.ts`) makes a mission of one step the first of two, `addStep` adds one; what the new
  one can be is `STEP_KINDS` (one entry per goal type). `routeEdits.ts` holds the edits on checkpoints, of a mission or of
  one of its steps (`RoutePlace`): the goal that leads somewhere (`gates`, `smash`, `follow`) has them. A new step leads
  to its own start until the first place is picked, which takes its place.
  What an arrest leads to is the mission's `arrest` (`off`, `failed`, `restart-nearby`; left
  out: `failed` in an escape, else none): `arrestResult` in `mission/arrest.ts` says which rule
  holds now, free roam's included, and `copBeside` is the one test for being caught.
  What the police do is the scene's `police` (`off`: they mind nothing; `hunt`: they look for the
  player, whatever they did; left out: `off` on a
  circuit, by `POLICE_ON_CLOSED_STREETS` in `missionPlan.ts`, else `normal`) and `policeShift`
  (steps harder than the player's difficulty). Only `PolicePursuitSystem.begin` reads them.
  Mission kinds beyond the races: `delivery` (checkpoints; damage times
  `fragility` cracks the cargo), `escape` (`copCount` cops start behind the
  line and chase at once, interceptor or not; slow with a cop within 8 m for
  3 s is a bust; win after `escapeSec` with no cop chasing), `hide` (goal `stay-hidden`: the
  clock runs while no cop is after the player and stands still, never back, while one is; how
  long is the difficulty's `hideSec`), `stunt` (air time
  and drifts score with a chain multiplier, `packages/sim/src/game/stuntScore.ts`,
  up to `targetScore`) and `tail` (a `tail.prefab` car spawned per mission,
  driven by `TailTargetSystem` from its `tail.start` marker through the
  checkpoints; stay between `minDistanceM` and `maxDistanceM`). `MissionSystem`
  fills a `MissionWorldState` (damage, stunt points, cops, the tailed car)
  that `MissionManager.step` judges them by.
  Walkers live round the player: `PeopleStream` (`packages/sim/src/ecs/pedestrians/peopleStream.ts`) puts who is far off down on
  a sidewalk nearer to them, only if neither place is in view, mirror included. Crowds and whoever is on a crossing stay. How near,
  and how many are out by time of day, is `around` in the people tuning, times `people` in the difficulty's file (`peopleOut` in
  `game/streetFullness.ts`); who is not out is inactive, so ask `isAbout` (`ecs/walkersNear.ts`). A rewind puts everybody back
  (`sim/peopleMemory.ts`): a list or an object in `PedestrianBrainComponent` that must go back needs its own line there.
  Pedestrian prefabs (`content/catalog/pedestrians/`) give a build, height
  range, shirt, trousers and skin; `population.ts` picks each person's look,
  and the client has one mesh per build (height is a scale,
  `PedestrianBodyComponent`; clothes and skin are the item's `colors`, for the parts the mesh marks with `paint`). `population.pedestrians.crowds` gathers people
  round a point: they stand facing it (`pauseSec`, `facing` on the brain) and
  shuffle a step now and then. `AgentVisualSyncSystem` adds the walk bob and
  the standing sway.
  Distances in code that thinks for drivers, police and people are `flatLength(x, z)` (`engine/math.ts`), as `Math.hypot` is five times
  as slow. The player's car, race gates and the bake keep `Math.hypot`: the two differ in the last digit, and recorded runs are checked.
  Ways by road are found with `game/roadSearch.ts`: `OpenJunctions` for the search, `lookAtRoadsNear` for the road under a car.
  Never go through all roads or junctions of a city in a step: one such look takes milliseconds on a phone.
  Drivers in traffic and people think less often the further they are from the player (`thinksNow` in `ecs/thinkTurns.ts`, `think` in the
  street rules and the people tuning), each in their own turn; everybody moves in every step, and
  who brakes, leaps, is on the street or has a car in the way thinks in every step too. So in that code count time with the
  `dt` since the last thought, never a step's (people plan their way until their next turn, `stepsToNextTurn`, but mind cars and horns in every step), and set `thinksAtOnce` for whoever is put somewhere. Police, race rivals and street racers
  think in every step.
  Quicker code for people or traffic must not change what anybody does: `bun run drive:fingerprint` before and after, on one
  computer, has to print the same lines. A quick look may only rule out what the full one would (`tests/quickLooks.test.ts`).
  A city's walls are kept packed as numbers (`bake.walls`, `engine/packedWalls.ts`), shared by all rooms of a server, and `WallGrid`
  (`engine/wallGrid.ts`) opens them square by square when somebody asks. That is only a store: an answer must never depend on what is open, so
  never hold on to a wall from one step to the next, tell two apart by `===` or change one (only the drawbridge's move, `partsOf`).
  `bake.walls.list()` and `city.allWalls()` make all of them anew: ask once. How many squares stay open is
  `content/catalog/cityStore/default.json` (format `metro-rush/city-store`).
  Which roads are near a place (`edgesNear`) is kept the same way: numbers by square (`SquareLists`), opened when asked for (`OpenSquares`).
  What only drawing a city needs is `bake.looks` (`looksOf`): the game lets go of it once the city is drawn and a server at once (`forgetLooks`),
  and whatever draws a city again bakes it again. Whatever a function that lives on uses of the one it is made in keeps all that any
  function in there uses, so work out big things for drawing in a function of their own, as `roadTileSteps` (`src/game/roadTiles.ts`) does.
  Ask for the walls about with `spatialGrid.near`, which hands out a list the grid keeps: read it, never change it (`queryRadius` copies into a
  list of your own). Wheels on a road are told by `onPlainRoad` (`game/plainRoad.ts`) first; `tests/innerCalls.test.ts` holds such shortcuts to the long way.
  `packages/sim/src/ecs/pedestrians/` has one class per job (hazards, reflexes, fear,
  shouts, companions, walking); `PedestrianAISystem` runs them. Nobody is ever run
  over: after everything else `keepClear` (`stepClear` in `pedestrianRules.ts`) moves
  whoever a vehicle would still touch, so keep it last; `PedestrianClearSystem` does it once more after the collisions, as a crash can shove a car aside. Friends
  (`PedestrianCompanionComponent`) walk beside the first of their group. Fear
  (`PedestrianBrainComponent.fear`, 0..1) spreads to those near, fades, hurries people
  and turns them round. A pedestrian's `voice` is the sound of their shout
  (`ShoutEvent`, played by `GameWorld`). The numbers of groups, fear, leaps, startles and
  shouts are in `content/catalog/people/default.json` (format `metro-rush/people-tuning`); shouts
  are mixed for the camera, not the car, and have to carry over the player's own engine.
  Numbers that change how the game feels or how hard it is belong in content, never in
  code: besides the files named here, `content/catalog/missionRules/default.json` (format
  `metro-rush/mission-rules`: what each kind of mission goes by unless a mission says
  otherwise, and stunt points) and `content/catalog/streets/default.json` (format
  `metro-rush/street-rules`: traffic lights, horns, making way, parked cars).
  `ecs/traffic/makeWay.ts` is how drivers make way: only for a player right behind them, in their
  path and going their way, who honks or comes up fast; signal first, over on the side away from the
  player, never toward one beside them. How soon is `makeWay` in the difficulty's file.
  A road path can have a `name`, the real street's as on its signs (Georgi's choice, Dec 2026); it goes on to the graph's edges and
  changes nothing else, so naming roads needs no new `revision`. `scripts/levels/nameRoads.ts <id> <OSM files>` names the roads the files
  cover and leaves the rest as they are. Say where something is with `StreetNames` (`packages/sim/src/game/streetNames.ts`): `placeAt`
  finds the street and the next crossing by road, `placeWords` says it ("on Spring Street near 5th Street", brief "on Spring near 5th").
  Ways across open ground (`roads.shortcuts`, `packages/sim/src/game/shortcuts.ts`) are control points with a smooth curve through them, each
  with its height and width. They are no roads: the bake keeps them apart (`bake.shortcuts`), nobody draws them in the game, and parked cars and
  trees keep off them (`onShortcut`). Racing drivers and chasing cops plan on `roadsFor(city, rules)` (`game/shortcutRoads.ts`), the city's roads with
  the shortcuts added: its new nodes come after the city's own, so never look one of its numbers up in `city.roadGraph`. How many meters one has to save
  is `shortcuts` in the driving rules. No driver ever works out a way across open ground of its own, and there are none on closed circuits.
  `scripts/levels/findShortcuts.ts <id>` looks for places for more. `bun scripts/raceDrive.ts` prints how the rivals of a race drove. `sampleSpline` (`engine/spline.ts`, centripetal Catmull-Rom) is the one curve function: whatever is drawn,
  driven or checked along a curve samples it there, never with a curve of its own.
  A road path can be `oneWay` (first point to last; `osm:import` reads it from
  OSM's tags). `packages/sim/src/game/oneWay.ts` works out where traffic and
  patrolling cops may go from each junction (`trafficWays`, `patrolWays`):
  they never drive against a one-way road or into one they can't leave. A lost car joins such a road (`laneToJoin`)
  only with no other near, as it would have to come back along it.
  How each type of traffic drives is content: `content/catalog/traffic/*.json`
  (format `metro-rush/traffic-profile`; `default` for cars, and `pickup`,
  `truck` and `bus` extend it) holds its speeds, corners and swing, gaps,
  swerving, horn and what turns cost it. A vehicle names one in
  `ai.trafficProfile`; `TrafficAISystem` reads it from the car's
  `TrafficBrainComponent.profile`, so a new type is a JSON file, never a branch
  in the system. Cops on patrol corner by the `default` one. A car behind the
  player at a light or in a queue just waits (`waitsItsTurn`); it goes round a
  parked one only when `canPass` finds the oncoming lane clear for the whole
  manoeuvre and room to be back in its lane before the stop line. After `swerve.fedUpSec` behind the
  player's standing car at a green light (`heldSec`, counted on through the reds, of which only the first seconds count) it may end in the junction, or that one car shuts
  the streets round it: only while it stays green, with nobody crossing or coming.
  How a driver gets past the player's standing car is `ecs/traffic/wayPast.ts`: on its right where the road has room (at once
  if that is still its own lane), else on the left. It drives the way in its head first, on the circle the car really turns, and
  backs a little if it is too near to swing out; `roadFree` minds only cars that move, as those that stand are in the way or
  not. Of two who come from both sides the one who has waited longest goes first. Seen in time (`wayPastAhead`, once
  the car has stood for `swerve.aheadSec`, from `swerve.aheadM` on), it is passed without stopping behind it first, and the driver is back in its lane as soon as
  its tail is clear; on the way past everybody minds who goes past before them (`passBehindMs`). Who ends in the junction is past the car by `PAST_MIDDLE_M` after its
  middle at the latest, as there is no lane to be back in there yet. No driver may ever push that car: whatever it
  steers for, `drivesInto` stops it short.
  Parked cars are traffic entities with a `ParkedCarComponent`, more than the usual number: `ParkedCarSystem`
  (`ecs/traffic/parkedCarSystem.ts`) puts them on the places of `game/curbSpots.ts` round the player, out of sight, and has
  one drive off now and then, which is then ordinary traffic. A place leaves the lane beside it free, so drivers who keep
  to their lane take no notice of a car there (`TrafficObstacle.parked`) and only those who leave it do (racers, cops,
  making way). There are none on closed streets, with traffic off, or where the player's inputs are driven again without
  the other cars (`agentCollisions` off). Whatever is put on a street out of sight calls `clearCurb` first. Where they stand
  and how often one leaves is `parked` in the street rules. How full the streets are goes by the time of day: `parked.share`,
  `parked.cars` and, for moving cars, `moving`, times `cars` in the difficulty's file; ask `game/streetFullness.ts`.
  What each kind of driver minds on the road (red lights, the drawbridge, people crossing, one-way roads, lanes, giving
  way, ground beside the road, shortcuts) is `content/catalog/driving/<kind>.json` (format `metro-rush/driving-rules`, kinds in `DRIVER_KINDS`; `off-duty` is a
  cop who gave up a chase). The course of a race (`raceCourse`, `raceLine`) is no driver's way and never asks them. Systems ask the rules through `game/drivingRules.ts` or the key itself, never what kind of
  driver it is. Which rules a cop goes by follows from what it does now, so nothing is kept for rewinds. A key that does
  nothing for a kind is settled in the schema (`SETTLED`), which then refuses any other value: take it out there once the
  code for it exists. `tests/drivingRules.test.ts` has one scene per key.
  Whoever waits for a junction to clear wears out their patience (`wearOutPatience`), or two could wait for each other for good.
  How the driver of an ordinary car feels is content too: `content/catalog/moods/*.json` (format
  `metro-rush/driver-mood`), dealt by `share` when the population is resolved. `profileInMood` works a mood into
  the car's own `profile`, so the traffic system never asks for a mood by name. All moods together have to average 1
  (`tests/trafficMoods.test.ts`), or the whole city gets quicker or slower.
  Where drivers go is `game/townTrips.ts`: a few dozen places and roads out of town, with the way there by road from
  every junction, worked out over the first seconds. `ecs/traffic/tripPlanner.ts` gives each car a place (the one whose
  way leads nearest past the player, so the streets in view stay busy) and adds detours to what a way on costs, but never so
  much that a vehicle takes a turn it does not fit through. The
  numbers are `trips` in the street rules.
  The three difficulties are content: `content/catalog/difficulty/<easy|normal|hard>.json`
  (format `metro-rush/difficulty`, read with `difficultyLevel(tier)`) holds the time and
  damage factors and how rivals drive; what the police do on each is under `tiers` in
  their own file, whose other numbers are normal's. Never compare a tier's name in code.
  `DifficultyPreference` remembers the choice, normal is the default, and
  `runDifficulty` reads the names saved runs and records had before (`amateur` is
  easy, `professional` is hard).
  The line rivals drive in an open race is `raceLine` (`packages/sim/src/sim/raceLine.ts`):
  the course's roads, a loop as wide as the asphalt allows where they turn back at a gate,
  lap after lap, and the road on past the finish, where `rollOut` parks those who are done, first ones furthest.
  How the police notice, chase, lose and look for the player is
  `content/catalog/police/default.json` (format `metro-rush/police-tuning`,
  read as `POLICE_TUNING`): put their numbers there. A chase lasts as long as
  any cop sees the player (`PoliceSightSystem.look`: range and walls);
  unseen, they search ever further round the last place (`searchPlace`) and
  give up after `lose.hiddenSec` for the heat. The file's `tiers`
  hold what differs per difficulty; systems read `police.tuning`
  (`policeTuningFor(tier)`), never `POLICE_TUNING` or a tier's name, so another
  difficulty is only data. So is another heat: one more entry in each list of `heat`
  (`heatLevels`); read a list by heat with `atHeat`, whose last entry counts for all heats
  above it, and a roadblock's rules with `roadblockAt` (`roadblock.tighter`). From `team.minHeat` cops work together
  (`TeamDesk`): one behind, one either side, the rest in reserve; they
  squeeze in from the sides or nudge a rear wheel, with pauses between.
  A cop who comes at the player from the front has no place in that team until they are past, and never turns round ahead of
  them: `FrontDesk` decides (`PoliceBrainComponent.front`) whether it stands across the street, if there is time enough for the
  player to see it, brakes in its lane or goes straight for them, and `FrontDriver` drives it (`front` in the police JSON;
  `game/policeFront.ts` works out the time). One across the street counts as a roadblock: never beside another.
  A chase starts only from what a cop sees itself (`PoliceSightSystem.offends`:
  `notice.overLimitMs` over the road's own limit, see `speedLimitAt`, or driving
  into something) or from being hit, wherever it stands (not from what it sees within
  `notice.afterEventSec` of the end of an event, as the player is still fast from the finish); once one is on,
  every cop who sees the player joins. `CallDesk` calls the nearest
  free cars, from further off the longer it lasts and more of them while nobody
  gets near (`dispatch`). Free cops cruise or wait at the kerb, clear of the lane
  (`PoliceStandbySystem`, `standby`). A rewind (`rewindBuffer.ts` in
  `packages/sim/src/sim/`: the player, the mission, props and the cars nearby, 20 times a second) also
  puts back what every driver had in mind and how hurt their cars were, the chase, its heat and its
  roadblock (`rewindMemory.ts`, 5 times a second). What the drivers had in mind is kept as numbers in a `CellStore`
  (`cellStore.ts`), and what is the same as in the memory before only once. Plain fields of the brains and of `PoliceState` are kept
  by themselves; a list or an object that must go back needs its own line there. Smoke goes on while time
  runs back (`rewindSmoke` in `src/game/damageSmoke.ts`).
  A chasing cop goes no faster than `PoliceDriving.limitMs`: what its own tyres hold in
  the bends ahead (`corner`: `gripShare` and how often it misjudges one, per heat level). What stands or drives on its way
  is for `WayChooser` (below). No driver's car is ever better than it is, but for
  `helpFor` (`game/help.ts`): a share more engine, grip and top speed for who is far behind the player, and only while the player cannot see
  them. It is one rule for race rivals, a street racer who races the player, and cops who follow them while the police see them; how much is
  `help` in the difficulty's file, the least for cops. Never give anybody more in another way.
  Their way ends on a road at the player's own height (`toTheirLevel` in `roadRoute.ts`; the junctions they search too), and only with none near on the
  nearest one, so that a raised road or ramp beside the player does not draw them up.
  Nobody knows where the player is unless a cop or the helicopter sees them (`sight.rangeM`, per tier, and a clear line), which then tells all on
  the chase (`PoliceStep.felt`): never have one notice them through a wall (Georgi's choice, Jan 2027). Once lost, the two nearest come to the last
  place from both its sides (`search.sidesSec`, `farSide`). Round a player who stands in a gap or a yard, `GapEntry` (`ecs/police/behaviors/gapEntry.ts`, `gap`) has
  one cop drive in by the ways `game/waysIn.ts` finds and the others wait at the ends (one pushed into a mouth backs out again). Whoever is left in such a place backs out tail first:
  `YardExit` (`ecs/police/yardExit.ts`, `patrol.backOut`).
  Who is on the road is one list for every AI driver: `CarsOnRoad` (`ecs/driving/carsOnRoad.ts`), which traffic, police, race rivals and street
  racers each `collect` at their turn. Traffic asks it once per thought for the cars `near` and decides everything on its way from those (`LOOK` in
  `aiSystems.ts`): a new rule that looks further has to raise it. Traffic's choices (lanes, lights, giving way, going round somebody) are rules of
  their own and not the `WayChooser`'s.
  What a chasing cop decides about other cars and posts comes from one look a step: `PoliceState.carsAbout` (`SurroundingsReader` in
  `ecs/driving/surroundings.ts`) and `addPostsNear` there, over the posts the wall grid keeps (`postsNear`). The look only tells what is
  there, never what to do: give the chooser more to weigh, never add a check of the way after it.
  `WayChooser` (`ecs/driving/wayChooser.ts`) chooses a driver's way from that look: it drives the way to the goal and some beside it in its
  head (`DriveInHead`, fitted to how the cars really answer the wheel) and adds up what each costs, cars, walls, posts and people in
  one sum. It knows no kind of driver: that is in the rules (`WayRules` in `@metro/content`) and in `SteeringComponent.contact`, which whoever
  sets the goal sets after `seek` (`avoid`, `ignore` or `wanted`; it comes with the job, never with the car). `PoliceWays` asks it for the
  cops; round a player slower than `gentleMs` whoever has no order to hit them goes past. `WallsAbout` holds its ways against the walls: a
  shortcut that says what `lineOfSightClear` says. A cop looks every few steps (`everySteps`, `calmSteps`), and at once when its goal jumps (`jumpM`).
  The numbers are `ways` in the police JSON, per tier; some cops do not look out for other cars for a while (`missShare`), which is how to balance
  it. `bun scripts/policeDrive.ts` prints what cops run into: drive the same seeds before and after a change, and many, as single drives swing widely.
  In a `hunt` mission `PoliceHuntSystem` has the player reported every so often, roughly, and the
  nearest free cars search round that place; how eagerly is `hunt` in the police JSON, per tier.
  They look at junctions and into dead ends and yards (`game/hidingPlaces.ts`: walls most of the way round,
  and the way in for a car; `findWaysIn` looks at a few bits of ground a step, never the whole area at once).
  Just before it begins `PoliceRecoverySystem.bringHunters` puts them on streets
  near the player, out of sight.
  `src/ecs/police/` in `@metro/sim` has one system per job (sight, heat,
  roadblock, standby, patrol, hunt, chase, radio) over one `PoliceState`; `PolicePursuitSystem`
  runs them in that order and is what the rest of the game talks to.
  A cop's job is its order (`PoliceBrainComponent.order`, `game/policeOrders.ts`: patrol, wait, chase, block or search,
  why, where to, and what it goes on with after a roadblock). Only `PoliceControlRoom` (`ecs/police/policeControlRoom.ts`)
  gives one, as a new object, never changed in place, since rewinds keep it (`tests/policeOrders.test.ts`); `chasing`,
  `roadblock` and `hunting` are read from it. Each order that changes something goes out as a `PoliceOrderEvent`, with the
  unit's number, the reason and the places (position and road node); what is told back is a `PoliceReportEvent`.
  Tests that need a cop with a job use `tests/policeJobs.ts`.
  What a cop on the chase does is a list of behaviors (`ecs/police/behaviors/`, one class each: hold beside, pull up, go into
  a gap, search, meet from the front, take a place in the team, ram, pursue), the most pressing first: `PoliceChaseSystem` has each
  cop do the first that fits (`CopTurn` is what all of them ask about). Something new a cop can do is a class in that folder and a
  line in the list, never a branch in the system; who gets which part stays with the desks.
  Who goes is decided by its desks (`ecs/police/desks/`), one per question: `EventDesk` (how many are on duty,
  who hunts in an escape), `ChaseDesk` (who joins a chase, who gives
  up, everyone's part in it), `TeamDesk` (the places round the player, when to squeeze or nudge), `CallDesk` (more cars for a chase),
  `SpecialDesk`, `BlockDesk` (who stands in a roadblock and when they leave), `SearchDesk`, `CurbDesk`, `BackupDesk`
  (who is brought near, or is not needed any more) and `AirDesk` (when the helicopter comes and goes). The systems only see to it: they find places, put cars there unseen and drive them. A new
  choice of units goes in a desk, never in a system.
  Patrols see the player's car through `PatrolPass` (`ecs/police/patrolPass.ts`) alone, as it is not among `state.obstacles`
  (a chase may ram it): they queue behind it and go round one left standing by the drivers' rules in `wayPast.ts`,
  also at a light: part of the wait at red counts, and on a green that stays they may end by the middle of the junction.
  Calls for one more car, a special one or a roadblock take an operator (`control.operators.take(call, units)`, `ecs/police/operators.ts`), who is
  busy for `callSec` and leads `unitsEach` cars, those who joined by themselves among them. A chase begins with one or two; while a call waits one more
  comes every `moreEverySec`, up to the most drawn for that chase. Then a new car goes only for one that is wrecked or gave up. Whoever is turned away asks
  again (`ASK_AGAIN_SEC`) and keeps its turn. In an escape the mission says how many cars there are. Numbers: `operators` in the police JSON, per tier.
  What the player hears of the police radio is made from these alone: `PoliceRadioSystem` has one side call and the other answer
  (`PoliceRadioEvent`, `answerSec` later, only if that car still has the order it was called for; at most `linesPerMin`, and nothing that is no news: `lostAgainSec`, `sameCarSec`), and
  `PoliceRadioTalk` (`src/game/policeRadio.ts`) words it. The lines are `content/catalog/radio/default.json` (format `metro-rush/police-radio`),
  with several wordings each; whatever is filled in must be so at that moment. Places are said by street, ways by the compass (north is -z, as on
  the maps), never left or right. No line is longer than `maxChars`. The place it names gets a mark on the small map for
  `radioMarkSec` (message times): four corners, with a bar across for a roadblock (`src/ui/minimap/radioMark.ts`), on the rim if it is out of range.
  From heat 2 on `InterceptDesk` has a cop cut the player off (`PoliceBrainComponent.cutNode`, role `interceptor`, behavior `CutOff`): at a junction
  down their street as it was when a cop last saw them, never where they really go, and only if it is there first. It is one far off in the chase, a free
  one where the chase is short of cars, or a car `PoliceRecoverySystem` brings back anyway, which then comes out of a side street, unseen until then.
  In an escape nobody is brought for it. The numbers are `intercept` in the police JSON; `cars` 0 switches it off.
  With nobody seeing the player an old sighting counts for less by the second (`doubt`, `trustSec`). Roads with a queue, a wreck, a stuck cop or a roadblock
  count as longer for cops on a chase (`PoliceState.tolls`, kept by `PoliceJamSystem`, `jams`; pass it on as `RouteHeights.tolls`).
  A cop who wants to drive and gets nowhere says so and is given no part for a while, so that another takes it (`HandOverDesk`, `outSec`, `stuck`): whoever
  deals out parts has to ask `outSec`.
  The start of a chase is told once (`PoliceSpottedSystem`, `PoliceSpottedEvent`; not in an escape): a short
  sign, the sound cue `spotted` and the radio. The camera does nothing then (Georgi's choice, Dec 2026). A setting
  turns the burst of siren off (`SpottedPreference`).
  "Race them" sounds the cue `race-on` and shows `RaceOnNotice`. The camera does nothing then either (Georgi's choice, Dec 2026).
  Whom the player races is `racing` on a map marker (`collectMinimapMarkers`: rivals of a running event, the street
  racer picked, the players of an online race). Both maps draw it as a pink diamond, `drawRacerMark`
  (`src/ui/minimap/racerMark.ts`); all other marks are round.
  Street racers in a race of their own have `racesOthers` instead: their usual round mark with a pink middle.
  Heavier and faster police cars come only in a hot chase: `reserve` in the police JSON names each one's vehicle, how
  many are out by heat, their speed and their place in the team (`letSpecialsIn` in `desks/teamDesk.ts`).
  `PoliceReserveSystem` brings them and sends them away out of sight; till then they are inactive. They carry
  `PoliceBrainComponent.reserve`, come after all other cops in every list and stay out of patrols' standby, roadblocks,
  dispatch and escapes. Whoever puts a police car somewhere unseen does it with `UnseenStreets`.
  The helicopter of heat 4 is an entity with a `HelicopterComponent` and no body: `PoliceHelicopterSystem` runs right
  after the sight system, and what it sees counts as seen by the police. `game/helicopterFlight.ts` flies it: in front of
  the player along a straight street, else back over the way they took, over the roofs only when no way is free, and never through a building (`keepOffWalls`, `roofAt`). A raised
  road or a building in between hides from it (`sightLine.ts`, shared with the cops). Numbers: `helicopter` in the police
  JSON, per tier. Drawn by `HelicopterLookSystem` (`src/engine/helicopterMesh.ts`), kept in rewinds by `rewindMemory.ts`
  and in replays by `replayHelicopter.ts` (parked cars by `replayParkedCars.ts`, the people near the player by `replayPeople.ts`, who are hidden where a file has none, the traffic lights by `replaySignals.ts`: the
  game's clock at the start and each crossing's calls for green; files without them show the plans); switching the police off has to call `callOffHelicopter`.
  `PoliceRecoverySystem` puts cops left behind back on a street out of sight
  (or drops them when enough others are near) and wrecked ones back on patrol;
  it never moves a car in view. A wrecked cop (`PoliceBrainComponent.wrecked`)
  ignores everything until then, so it must look it: smoke (`src/game/damageSmoke.ts`),
  dents, dark paint and lamps (`headlightsOn` -1), and no dot on the map. The race
  replay notes `wrecked` and `repaired` events and draws the same look (`src/ecs/wreckLook.ts`).
  A cop that is not wrecked and sees the player or is hit in a running chase joins it
  within a second (`tests/policeWreck.test.ts`); rails and lamp posts hide nobody. Roadblocks (`policeTactics.ts` picks the site,
  `roadblockShape.ts` how the cars stand) follow the street the player is on
  along the road graph and span its real width, seeded and different each
  time, with one way through `openMarginM` wider than the player's car. When
  there are too few cars for that there is no block. Where `closeBesideM` says so
  (the harder tier) `roadBarriers.ts` also closes that much ground beside the
  kerbs with police barriers: breakable props kept in store (`stored`) in
  `city.props`, which take a car's speed by weight and go back once unseen. Its cops join the chase
  once they see the player pass, stop or turn round (`leavesRoadblock`).
  The game opens in free roam, which is no mission: `MissionManager.freeRoam` is what it is
  driven as, `list()` leaves it out, and a level's `cruise` mission only says where it starts
  (cops and robbers too; without one, where the first mission starts). `Simulation.leaveEvent`
  goes back to it from where the car is.
  Free roam means no event is running: ask `MissionManager.eventRunning` (or
  `isEventRunning` on the HUD's mission), never the mission's kind. An event
  won or lost ends there and then: `FreeRoamSystem` opens its closed streets
  and puts its result away once the player has driven off (`eventEndHeld`
  keeps both for online races and time trials), and its rivals leave unseen.
  On hard the police learn (`learn` in the police JSON; `streets` 0 switches it off): `PoliceLearnSystem` notes by which
  exit the player leaves each junction, and when they get away those around that moment go into `PoliceState.exits`
  (`game/escapeStreets.ts`; kept until the city changes or the game is closed). Roadblocks then follow the known exits to
  the first place out of sight (`way` of `pickRoadblockSite`), and cops who search look there first. Both lists are
  replaced, never changed in place, as rewinds keep them.
  "Busted" (`policeBustSystem.ts`, `bustSpot.ts`) is what an arrest that restarts
  nearby does: in an event that says so, off in free roam (`bust.inFreeRoam` in the police
  JSON), and only for a player alone in the room: a cop beside a car that hardly moves
  fills the meter, then the car is repaired and put on a street nearby.
  Without it the chase goes on until the police lose the player; round a car
  that stands still they stop, leave a gap and wait (`holdBeside`).
  `game/trafficRouting.ts` prices each way on at a junction: turns the body
  would cut the kerb in, and short links that lead straight back. A dear way is
  picked less often but never ruled out, or there would be dead ends.
  `game/turnCurve.ts` is the curve every driver takes a turn on; it looks along all the short pieces a road is drawn
  in. Right turns sharper than a square corner have an arc of their own (`game/sharpTurn.ts`), begun early enough to come out in
  the lane. `game/railSweep.ts` drives a vehicle's body through a raised turn on that curve once and remembers whether it
  touches a rail: such a way costs `routing.railCost`.
  On a one-way road a turn is taken from the lane on its side and ends in it (`game/turnLanes.ts`): `LaneChooser`
  (`ecs/traffic/laneChooser.ts`, traffic and patrols) has a driver get over in time (`RouteFollowerComponent.side`), if that lane is
  free, and else go on by a way their own lane leads to. Where the road after the junction is too short to get over on, it picks the turn
  after that too (`thenNodeId`) and has them in its lane one street before; change a route's plan with `goOnTo` and `advance` only. A long vehicle never swings out before a turn: it comes out of a right one
  wide (`turning.swingM`) and lets whoever comes there go first. Where two one-way roads are drawn so close that the left lane of one
  runs into the other (`leftIsMet`, from `markMetLanes`), drivers keep to the right lane but for a left turn just ahead. The numbers are `lanes` in the street rules.
  `game/lanes.ts` holds a driver's lane, where cars start in it and which road
  a lost car joins; traffic and patrolling cops share the corner speeds, turn
  curves and braking for people on crossings (`turnSpeedLimit`, `turnCurveAim`,
  `crossersSpeedLimit` in `aiSystems.ts`), so change them for both.
  `game/laneKeeping.ts` gets a car that was pushed, spun or came wide out of a turn
  back to its own side (traffic and patrols; `lane` in the traffic profile; in traffic, one that stands nose to nose there backs off, `noseToNose`), and
  traffic that comes to the end of a one-way road out of town drives on past the edge (at the others it turns round) (`driveOnOut`, `TrafficBrainComponent.leavesBy`: only such a
  car passes it, and only on the road as it is drawn) and is put back in elsewhere as soon as nobody sees it. The barrier lifts for it:
  `src/game/exitGates.ts` and `src/ecs/exitGateSystem.ts`, looks only, as the edge holds the player whether a gate is open or not. The numbers
  are `exits` in the street rules; with `gate: false` the barriers stay shut, and `game/townExits.ts` closes a one-way road
  out of town while the player could see cars leave by it: drivers take another way before it, or they would queue there.
  A driver pushed past their turn into another road takes that one at once and plans on from there (`takeRoadShovedOnto`); only where it
  leads to a closed gate do they turn back.
  `ecs/carPasser.ts` gets a driver in a hurry past the cars in its way (chasing cops,
  street racers), the player's among them; what street racers and race rivals do is in
  `content/catalog/racers/default.json` (format `metro-rush/racer-tuning`).
  Rivals and street racers drive a racing line (`packages/sim/src/sim/racingLine.ts`): wide in, past the inside, wide out
  (the line that bends least, `leastCurvature.ts`; it swings out over `line.swingM`, else it is in the middle),
  in the room `RoadCorridor` (`roadCorridor.ts`) gives it: the asphalt and a strip beside it (`besideM` in the driving
  rules) where that is dry, level and clear. `ecs/linePilot.ts` is the one place that drives a car along it among others;
  the line keeps clear of where a rail begins further on, as it must never leave a road beside which the ground is not level for long. A driver's
  `currentLateralOffsetM` is metres to the right of the line, not of the road's middle. The line's own speeds brake for
  bends: steer with `SteeringComponent.follow` there, as `seek` brakes for them a second time. Its place on
  the road among others comes from the same `WayChooser` as the cops': `LineWays` (`ecs/driving/lineWays.ts`) asks it for the best place beside
  the line (`LineCourse` in `courses.ts`, a cop's straight way is a `GoalCourse`), and for a tight gap once nothing else is free. The head drives by the line's own
  speeds and is fitted to racing cars (`ON_LINE` in `driveInHead.ts`; `tests/lineWays.test.ts` holds it to the real car). The numbers are `ways` in the racer
  tuning. A way it found free is free of moving cars as well: only without one does `behindOnLine` (`sim/linePass.ts`) brake for those ahead, or a driver would
  brake in the middle of passing. `keepRight` beside it says where a driver would rather be with somebody coming. Never add a check of the way after the chooser. Rivals have one line per
  race; `ecs/streetPilot.ts` gives each street racer theirs along the next stretch of its way, one at a
  time and only `line.pointsPerStep` points of it a step (they keep to the old one until it is done), as a whole one took several times as
  long as the rest of the step.
  Now and then two or three street racers race each other: `ecs/streetRaces.ts` (`StreetRaces`, run by the roamer system)
  picks them near the player, has them close up on the way (`gather`), race to one place and part. While
  `RoamerBrainComponent.race` is set nobody can challenge them, and enough others are always left (`leaveFree`). An event,
  a time trial, other players in the room, the player's own street race or a rewind ends it. The numbers are `among` in the
  racer tuning; how fast they are then is `duel`, as against the player.
  Street racers never push the player's standing car: `ecs/playerCarGuard.ts` drives each one's way on in its head as far as it
  takes to stop (its car follows the wheel only after `steerSec`), brakes it for that car and backs it off for room to go round; its numbers are `standing.player` in the racer
  tuning. A moving player is raced as before.
  Race rivals mind it the same way, with the same guard. Where others right behind keep one from backing off, `letOut` in
  `ecs/rivals/standoff.ts` has the last of the queue make room first, and one that does not get past for `race.squeeze` squeezes
  through, so that none is ever stuck (`tests/rivalsAndStandingPlayer.test.ts`).
  How far one way is free is worked out in `ecs/lookAhead.ts` (pure: `freeFor` drives a way in the head on the circle the car
  really turns, with full outlines, against cars beside and behind too and to where the moving ones will be), for the guard's braking. Which way
  to take is for `WayChooser` alone. Never write another check of this kind beside them.
  Street racers pick the next place before they get to the last (`RouteKeeper.goOn`), only junctions a road leads on from
  (`junctionsWithWaysOn`), so that the line goes on and they never turn round. How fast street racers are on each
  difficulty is `street` in its file, on their own and against the player.
  How racing drivers differ is `content/catalog/characters/*.json` (format
  `metro-rush/racer-character`): a rival names one in the level's population
  (`character`), street racers get one each in turn. A character's numbers are times what
  the difficulty gives (`racePaceOf`, `paceAt`), and all of them together average 1, so
  that only the difficulty decides how good rivals are. The last three of `race` are habits, not
  strength: `room` (how close they follow and pass), `defends` (closing the inside of a bend) and
  `slips` (bends they get wrong: `ecs/rivals/bendSlips.ts`, `race.slip` in the racer tuning). A bend
  taken wrong has to cost ground, so its lost time counts from when the car stops slowing down.
  `ecs/rivals/rivalRaceSystem.ts` races the rivals; `wayRound.ts` beside it gets one round
  a car that stands on its line (brake, pass, or back off when nose to nose; the
  `standing` numbers of the racer tuning). Rivals who are done
  roll out by `evaluateRibbonOvertake`; nobody races by it any more.
  `ecs/routeKeeper.ts` keeps street racers on their way by road, and rivals who lost the race line (`takeDetour`): it plans
  from the road the car can get onto (its height, its heading, nothing in between) and again once a turn is missed, the car
  is wedged or on another level; after two tries in one place it goes another way. Never send a racer straight for a
  `nearestRoadNode`. `ecs/rivals/standoff.ts` is what two cars do that ran into each other: one backs off, the other waits,
  and in a queue they stand and never push. `ecs/rivals/raceManners.ts` has rivals turn back at a gate one after another and
  brake for cars that come at them. A race drawn on the map goes on round the block where that is not much further
  (`aroundBlock` in the race choices). The numbers are `route`, `standoff` and `race` in the racer tuning.
  `ecs/rivals/rivalRecovery.ts` puts a rival that gets no further (beside a ramp it missed) back on the line, only unseen;
  its numbers are `race.lost` in the racer tuning, and `count` says how often it had to.
  `game/junctions.ts` lays out each junction from its roads' real widths and
  angles: where a road's mouth is, its crossing (`roadCrosswalks`) and where
  cars stop (`approachOf`). The paint, the walkers, traffic and patrols all
  read it, so never use a fixed distance from a junction's middle. A junction
  is only signalled when every road into it can see a light. All lights of a crossing follow one plan
  (`CityRoadNode.signals`, `game/signalPlans.ts`): the bake lists the ways over it, puts roads that do not cross or merge into
  one phase and works out the red pauses; `planFaults` is the check that no two that do ever have green together. Crossings
  with room for fewer than `signals.plan.closeCars` cars between them (street rules) are one crossing with one plan, and nobody
  waits inside; a group that would keep somebody waiting over `maxRedSec` is split. All cycles are the shared one or twice that. Ask `signalLight(node, from, t)`, `from` being the junction's
  neighbor the road comes from (`Approach.from`), never the cycle's constants; which roads have to be red before people cross is
  `CrosswalkSpan.stops`. A level can give a crossing its own phases (`signals`, named by places on the map, never node numbers):
  one that is not safe, or keeps somebody waiting over `maxRedSec`, is refused, `bake.signalFaults` says why and the editor warns. The same roads named again get another turn.
  The lights react (`ecs/traffic/signalControlSystem.ts`, numbers are `signals.react` and `signals.onCall` in the street rules):
  whoever drives up to a light says so in `SignalDemand` (`game/signalDemand.ts`), `game/signalReact.ts` picks the road that gets
  green sooner, and `withGreenNow` gives it: a `SignalCall` over the plan, which goes on after it where it would have been. A call
  never shortens an amber, a red pause or a green under its least length. Never change a plan's `slots` while the game runs; calls
  are linked (`before`), so that a rewind shows the lights as they were. In a level's own plan (`own`) the order stays and seconds
  set by hand are kept (`leastSec`); only somebody on a call (`SignalDemand.onCall`) may break both. Nobody is
  on one for now: police in a chase change no light, as `signals.onCall.police` is off. Where the player's inputs are
  driven again without the other cars (`agentCollisions` off), as with server-run cars, all lights follow the plan, the same for
  everybody; in other rooms each player has their own traffic and their own lights. A light faces a road that cars arrive by, never one they only
  leave by; its post is solid, so moving posts raises `DRIVE_RULES`. Who stops at red asks `signalSpeedLimit` with its own
  speed, and goes on to the next road only once `waitsAtJunction` (`game/stopAtLight.ts`) lets it. Cops with their lights off stop too.
  What is painted at a junction is `game/roadMarkings.ts`: a road's lines end where its cars stop (`bake.bareEnds`; the
  junction itself is bare), `roadGraph.stopLines` has a line wherever drivers stop, with a crosswalk or not, and `setApart`
  (`junctions.ts`) sets the crossing of one of two roads at a sharp angle further back. A light stands past the stop line
  where the waiting driver looks, on the right if there is room; on the left (`SignalHead.left`) its arm is mirrored.
  `tests/junctionMarkings.test.ts` allows no exception to any of this in either city.
  A road has a second light across the crossing (`SignalHead.far`, `game/farLights.ts`; numbers are `signals.far` in the street
  rules), on the same phase and with a solid post like the near one, which stays. It has none where crossings work as one, where it could be taken for the
  next crossing's, where there is no room, or in a level with `farLights: false` (the original hand-made city): `tests/junctionMarkings.test.ts` holds the exact counts per city.
  `src/game/signalLights.ts` draws all of them, only those near the camera (`signals.drawn`): give `updateVisuals` the camera's place.
  Between the strips of a bend or junction `src/game/roadCaps.ts` fills only the gaps: never lay asphalt under a strip with lines,
  as layers a millimeter apart show through each other from afar.
  Players, racers and cops in pursuit go any way. Walkers keep to sidewalk
  strips cut clear of every road (`pedestrianRules.ts`) and cross only on
  crosswalks. Nothing may be moved into or out of the player's view, mirror
  included: ask `isSpotVisibleToPlayer` (`trafficBubble.ts`) first.
  Midtown is real downtown Los Angeles imported from OpenStreetMap (streets,
  freeway ramps, parks and building footprints; keep its `attribution`),
  with the missions, circuit barriers, props and walker paths laid on by
  hand; its mission ids are the original ones so saved wins carry over.
  The second city is the Chicago Loop (`content/levels/chicago/`), also from
  OpenStreetMap: `scripts/levels/chicagoDesign.ts` lays its missions (ids
  start `chicago-`), Grant Park ramps, prop pile, walker paths, crowds and
  population onto the `osm:import` output (steps in the script's header; the
  extract in `data/osm/` is git-ignored). Garage unlocks count wins from
  every listed city.
  Both cities are 3.6 km a side. `scripts/levels/expandCity.ts <id> <OSM
  folder>` grew them from the 2.2 km the design scripts made (old streets and
  missions stay as they were, so `revision` did too): it merges map data round
  them, repairs ramp heights (`roadHeights.ts`), drops roads nothing leads to
  and lays the outer missions, walkers and crowds. Anything in the bake or the
  visuals that asks "what is near here" must use an index (`boxGrid.ts`,
  `NetworkIndex` in `roadNetwork.ts`), never a pass over the whole city.
  The original hand-made city is `content/levels/midtown-classic/`, kept
  with `hidden: true` (out of level select, still in the editor): tests that
  need a fixed layout use it through `tests/midtown.ts`. Streets drawn as
  paths get a sidewalk `SIDEWALK_M` wide either side (`bake.sidewalkEdges`:
  surface, 3D and the editor plan); freeways do not.
  Themes (`content/themes/*.json`) recolour materials through the texture
  generators in `src/engine/textures.ts` (`packages/sim/src/game/content/themes.ts` maps
  them); `GameHost.selectCity` rebuilds the world for a chosen level and
  theme, and `services/CityPreference.ts` remembers it.
  `src/game/content/kindRegistry.ts` maps each entity kind to its components
  and systems.
  Sounds (`content/sounds/`) are Web Audio voices as data; a theme maps
  game cues to them, and anything that is not a cue is taken as a sound
  id, so a vehicle's `audio.engine` names its own engine voice. Radio
  stations (`content/stations/`, format `metro-rush/station`) are tempo,
  key, a chord progression and step patterns per instrument, all original;
  `src/game/content/stations.ts` is the dial (N cycles it), and the mixer
  and station are remembered by `services/AudioPreference.ts`.
  `src/game/worldSounds.ts` picks the nearest AI and remote engines and
  chasing sirens each step (AI cars carry `EngineSoundComponent`, added
  only by the client's `AgentDresser`, so the headless sim has none).
  `src/game/streetLights.ts` places street lamps along the kerbs from the
  bake (visual only). `streetTrees.ts` places the trees and `signalMasts.ts` says
  how tall a traffic light is drawn. Anything put up on the street asks
  `RaisedRoadIndex` (`raisedRoads.ts`) first: no tree with a leaf under or in a
  raised road, whatever its height, and no lamp arm or mast up into one.
  `oneWaySigns.ts` places the arrows painted on one-way roads and the signs at their
  junctions (visual only; meshes in `src/engine/oneWayMeshes.ts`): never in a lane.
- `packages/storage/` — Pluggable `StorageController` with IndexedDB, HTTP
  SQLite API, Memory, and Server SQLite adapters (`@metro/storage`).
- `apps/server/` & `server.ts` — Express + WebSocket (`/ws`) signaling hub and
  SQLite REST API, serving Vite middleware in dev and `dist/` in production.
  `linkConditioner.ts` can add latency, jitter and loss to every hub link
  (`RealtimeHubOptions.netConditions`); off unless `dev:mp` asks for it.
  Rooms play one level: the first player whose `room:join` names a
  `levelId` sets it (`getRoomSummaries` and `/api/rooms` show it), a join
  from another level gets `room:refused` with `reason: 'other_level'` and
  the room's `levelId`, and race picks and `input:frames` for other levels
  are dropped (a player alone in a room may take it to another level). The
  client follows: `RealtimeClient.onRoomOnOtherLevel` makes `GameHost`
  load that level in its own theme and join the room from it. Each city
  has an open room, `openRoomId(levelId)` (`midtown-open`,
  `chicago-open`), joined when the URL names no `room`; picking another
  city moves the player to its open room, and a rebuild on the same level
  (theme, editor reload, lost context) stays in the room
  (`GameWorld.roomOnStart`).
  Online races are server-owned (`apps/server/src/race/`): `RaceRoom` is the
  pure state machine per room (lobby → countdown → racing → results → lobby)
  that judges checkpoints from the car states the hub relays, refuses
  impossible jumps (a distance budget refilled at 110 m/s; checkpoints do
  not count for 3 s after a refused state), orders the finish by the
  server clock and hands the record to `onRaceFinished`, which saves it in
  the server-only `races` store (`GET /api/races`; HTTP writes refused).
  `raceTrack.ts` reads the mission from the bundled levels; only blitz,
  checkpoint and circuit missions race. Protocol types and `raceGridPose`
  live in `packages/shared/src/race.ts`. On the client,
  `src/game/onlineRace.ts` (`OnlineRaceSync`) starts the mission, holds the
  car on its grid slot (`Simulation.holdAt`) until GO and turns the AI
  rivals off; `src/ui/hud/RacePanel.tsx` is the lobby, countdown,
  standings and results.
  Two players who meet on the road can race each other: `DuelRoom` beside it (messages `duel:*`, state
  `DuelStateDTO` in `packages/shared/src/duel.ts`, told only to the two) asks, counts and judges, with the
  finish from `pickStreetFinish`, the same as for a street racer. Not while the room's race runs, nor for
  who is in an event: `OnlineDuelSync` (`src/game/onlineDuel.ts`) says no by itself then. Its numbers are
  `duel` and `duel.online` in the racer tuning. Both referees tell a jump from driving with `MoveBudget`.
  Cops and robbers is the same room in `mode: 'pursuit'` (`race:select`
  with `mode`; any mission of the level, only its start is used, the
  client picks the cruise mission): 2+ players, the robber taken in turn
  and put on pole, cops held on the grid for 5 s after GO. `RaceRoom`
  smooths each car's speed from its accepted positions; a cop within 8 m of
  a robber under 40 km/h fills the bust meter (3 s, drains at the same
  rate, sent in 5% steps), full is a bust, 3 minutes is an escape, and one
  side leaving ends it. Winners take place 1, losers 2; the saved record
  has `mode` and each result's `role`. Bots chase the robber
  (`dev:mp --pursuit`).
  Server-authoritative cars are opt-in (`RealtimeHubOptions.authority =
  'server'`, `dev:mp --authority server`; protocol in
  `packages/shared/src/netsim.ts`). Clients send `input:frames` (seq-numbered
  steps, each batch repeating the newest 8, plus unacknowledged teleports
  and the grid hold pose); `apps/server/src/authority/AuthorityRoom.ts` runs
  one `PlayerCar` per player on its own `CitySim` at 60 Hz, repeats a
  missing input for up to 6 steps then waits, runs two steps a tick to
  catch up a backlog, only places cars on mission spawns or grid slots, and
  sends `sim:state` (full car state, ack, world time) 20 times a second; the
  race referee then reads the server's positions and ignores `ws:state`.
  On the client `packages/sim/src/sim/predictedCar.ts` drives each step at once, keeps it
  with its inputs, and when the server's state for an acknowledged step is
  off by more than 2 cm snaps to it and replays the later steps with
  `PlayerCar.step` (`RaycastVehicle.saveDynamics`/`loadDynamics` hold
  everything a step reads). AI traffic does not push the player's car in
  this mode (`Simulation.agentCollisions`), and props stay per client.
  `sim:state` goes out per client through `SimStateEncoder`
  (`packages/shared/src/simCodec.ts`): each car is a row of whole numbers
  (mm, 1e-4 quaternion, ...) sent as changes from the newest state that
  client acknowledged (`simAck` on `input:frames`), full rows when it has
  none in the last 32; `SimStateDecoder` reverses it. A correction to the
  player's own car glides: `Simulation.smoothCorrection` keeps drawing it
  where it was and `VehiclePhysicsSystem` fades the offset
  (`PlayerVehicleComponent.renderOffset`/`renderTurn`, ~0.1 s). Remote cars
  in both modes are drawn a little in the past between received states
  (`src/engine/snapshotBuffer.ts`: Hermite on position and velocity, short
  extrapolation, a per-car `PlaybackClock` whose delay grows with jitter).
  Each car state names the sender's car (`vehicleId` on `ws:state`; in
  `sim:state` a row's `v`, sent only with a full row or a change), so
  remote cars and ghosts are drawn in their own car (`dressRemoteCar`:
  that car's body in white, tinted by the player's colour, its wheels
  where they sit) and heard with its engine.
- Time trials, leaderboards and ghosts (roadmap 3.7): a race mission driven
  alone (`src/game/timeTrial.ts`: no traffic bumps, police or AI rivals,
  props put back) is recorded by `src/sim/runRecorder.ts` as each step's
  quantized inputs (run-length encoded) plus the car's full state once a
  second (`RunRecordingDTO` in `packages/shared/src/ghost.ts`).
  `POST /api/time-trials` (`apps/server/src/leaderboard/timeTrialRoutes.ts`,
  mounted before the 256 kb JSON parser) re-drives it with
  `packages/sim/src/sim/ghostReplay.ts`: every second must end within
  `KEYFRAME_TOLERANCE` of its keyframe (then the car is put on it, so float
  drift between browser and server never piles up), the mission must be won
  on the last step, and the time is the server's own mission clock. A change to
  how the player's car drives raises `DRIVE_RULES` (`ghost.ts`), so that an older run that no longer
  holds up is told about the update instead of being called impossible. A
  name's best per mission goes in the server-only stores `leaderboard` and
  `ghosts` (a pose every 6 steps on the mission clock);
  `GET /api/leaderboard/:levelId/:missionId` and `GET /api/ghosts/:id` read
  them. Your own best is also kept in the browser (`replays`, `pb.<level>.<mission>`),
  which is all a static build has. A run won while the server cannot be
  reached (`navigator.onLine` false, a network error or a 502-504) is kept by
  `src/game/services/RunOutbox.ts` in local storage (at most 20) and the
  result says so (`queued`); it is sent at start-up, on the browser's
  `online` event and after any run that got through, in order, stopping at
  the first that still cannot be reached. Any verdict, refusals included,
  takes a run out of the queue, and `RUNS_SYNCED` (`SyncNotice`) shows what
  the server made of them (roadmap 6.3). The ghost is a `RemoteVehicleComponent`
  with `ghost: true`, moved by `GhostPlaybackSystem`. Records are kept per
  layout: a level's `revision` past 1 files them under `<level>.r<revision>`
  (`timeTrialTrack`), so bump it when a rebuild makes old times meaningless.
- `scripts/devMultiplayer.ts` — `bun run dev:mp`: the server plus N browser
  clients in one room (`--clients`, each opened as
  `/?room=&name=&color=&rtc=0`, read by `src/network/sessionParams.ts`),
  optional headless bots that drive a `Simulation` round the roads
  (`--bots`, `scripts/mp/headlessBot.ts`), and a simulated network
  (`--net lan|good|wifi|mobile|bad`, `--latency`, `--jitter`, `--loss`).
  WebRTC between browsers is off unless `--rtc`, so every car state goes
  through the server and its conditions. Bots ready up for any race picked
  on their level, and `--race <missionId>` has them pick one themselves.
  `--help` lists the options.

## Engineering & Runtime Standards

1. **100% Original IP**: Never introduce copyrighted car brands, logos, or
   trademarked city/game names into code, assets, or UI copy.
2. **Strict TypeScript**: `tsconfig.json` enforces `strict: true`,
   `noUnusedLocals: true`, and `noUnusedParameters: true`. Run `npm run lint`
   (`tsc --noEmit`) and `npm run build` to verify changes.
3. **Zero External 3D Engine Bloat**: Keep rendering in vanilla WebGL2 + GLSL ES
   3.00 and physics in the custom fixed-timestep (`1/60s`) engine.
4. **Dev & Production Server Rules**:
   - Dev server (`npm run dev` via `tsx server.ts`) must always bind port `3000`
     (ignoring sandbox `PORT=8080` / `K_SERVICE` overrides when
     `NODE_ENV !== 'production'`).
   - Production (`npm run build && npm start` via `node server.ts`) executes the
     bundled `./dist/server.mjs` and serves static assets from `./dist/`.

## Play-tests from your own PC (Cloudflare Tunnel)

- `bun run tunnel` (`scripts/tunnel.ts`, options in `scripts/tunnel/args.ts`)
  builds the client, starts the server with `NODE_ENV=production`,
  `HOST=127.0.0.1` and `TRUST_PROXY=1`, then runs `cloudflared` (a quick
  trycloudflare.com tunnel, or `--name` for a named one) and prints the
  public https address. Setup and limits: `docs/play-test-tunnel.md`.

## Running the server in Docker

- `Dockerfile` builds the game server image (roadmap 3.8): Bun, production
  dependencies, the server's sources and the built client in `dist/`, run
  as `bun apps/server/src/index.ts` with `NODE_ENV=production`. SQLite
  (races, leaderboards, ghosts) lives in `DATA_DIR`, `/data` in the image:
  mount a volume there. `docker build -t metro-rush-99 .` then
  `docker run -p 3000:3000 -v metro-data:/data metro-rush-99`. Behind a
  TLS-intercepting proxy, pass its CA with `--secret id=ca,src=<file>`.
- The image installs production dependencies only, and the server needs
  just `express`, `ws`, `zod` and `dotenv` at runtime. Everything for the
  client build (React, Vite and its plugins, Tailwind, icons) is a
  devDependency: put new client-only packages there too, or the image
  grows by hundreds of MB.
- Settings are environment variables, read and checked by
  `apps/server/src/config.ts` (a bad value stops the server at start):
  `PORT`, `HOST` (listen address, `0.0.0.0` by default), `DATA_DIR`,
  `NET_AUTHORITY` (`client`|`server`), `TRUST_PROXY` (take client
  addresses from `Fly-Client-IP`, `CF-Connecting-IP` or `X-Forwarded-For`;
  only behind a proxy that sets them), `MAX_CONNECTIONS`,
  `MAX_CONNECTIONS_PER_IP`, `MAX_ROOMS`, `MAX_ROOM_PEERS` (at most 8, a race
  grid). Defaults: `DEFAULT_HUB_LIMITS` in `RealtimeHub.ts`.
- Direct WebRTC links between players are **opt-in** (Network tab, saved
  by `NetPreference`; `?rtc=1`/`?rtc=0` overrides per tab, as `dev:mp`
  does) because a link shows each player's IP to the other. They only
  draw other cars sooner: the client always sends its car state to the
  server too, which checks it, runs the race from it and relays it, and
  when a link goes quiet (300 ms) the server's copy is drawn again.
  Peer packets are checked and renamed from the server's peer list. The
  larger peer id offers, retrying 10 s, 20 s, 40 s, then every minute.
  `GET /api/ice-servers` (`apps/server/src/iceServers.ts`) gives STUN,
  plus TURN from `ICE_SERVERS` (JSON array of RTCIceServer, e.g. Metered's
  static credentials) or `CLOUDFLARE_TURN_KEY_ID` +
  `CLOUDFLARE_TURN_KEY_TOKEN` (credentials minted for 24 h, renewed at
  12 h; Cloudflare TURN's first 1,000 GB a month are free).
- `GET /api/healthz` is liveness (the image's `HEALTHCHECK`);
  `GET /api/readyz` answers 503 once the database is down or the server is
  draining. On SIGTERM the server drains: new sockets are turned away,
  players get close code 1001 and reconnect, then the port and database
  close (10 s at most).
- Limits in `RealtimeHub`: a full server or address closes new sockets with
  1013, a full room or the room cap answers `room:refused` (the client
  shows it in the status line and backs off its reconnects up to 30 s), a
  socket over its message budget has messages dropped and is closed with
  1008 if it keeps on, and silent sockets are dropped by a ping every
  `heartbeatSec`.
- CI's `image` job builds the image on PRs and on `dev`/`main`, starts it,
  waits for `/api/readyz` and checks it stops gracefully. No host is picked
  yet (Georgi, Dec 5), so nothing deploys it.

## Branching, CI & Previews

- `main` is the release branch; `dev` is the integration branch. Cut every
  feature branch from `dev`, open its PR into `dev`, and merge `dev` into
  `main` for releases. Never commit directly to `main` or `dev`.
- `.github/workflows/ci.yml` runs `bun install --frozen-lockfile`,
  `bun run lint`, `bun run build` and, in three jobs side by side, `bun run test --part i/3` on every push and on PRs into
  `dev`/`main`. The job "Type check, test & build" fails unless all of them passed: the branch rules ask for that name.
  A newer push cancels a branch's older run; every commit on `dev` and `main` keeps its own.
  Commit `bun.lock` whenever dependencies or workspaces change.
- `.github/workflows/pages.yml` rebuilds GitHub Pages after each CI run and on
  branch deletion: every branch is built under `/b/<branch-slug>/` and the site
  root lists all branches with their last commit. It runs from
  `dev`'s copy of the workflow (the default branch), and tags `main` "release"
  and `dev` "integration" by name. Previews are built with `VITE_BACKEND=none`
  (see `src/config/runtime.ts`): with no backend, the realtime client stays
  `offline` and never opens `/ws`, and the SQLite API storage driver is hidden.
  Reference public assets as `/file` in `index.html` so Vite applies the base.
