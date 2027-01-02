# Game content

Everything the game shows or spawns is moving here as JSON, validated by the
schemas in `packages/content` (`@metro/content`). See the roadmap's
"Data-driven levels" section for the plan.

```
content/
  catalog/      prefabs shared by every city (vehicles, traffic profiles, difficulty levels, buildings, landmarks, props, pedestrians)
  themes/       swappable skins: palettes, materials, sky, fog, sound cues
  sounds/       sound definitions (JSON Web Audio graphs) and audio files
  levels/       one folder per city: roads, placed entities, markers, missions, populations
  schema/       generated JSON Schema files; do not edit by hand
```

Every file starts with a header that picks its schema:

```json
{
  "$schema": "../schema/vehicle.schema.json",
  "format": "metro-rush/vehicle",
  "version": 1,
  "id": "kestrel_gt"
}
```

Formats: `metro-rush/vehicle`, `metro-rush/traffic-profile`, `metro-rush/driving-rules`, `metro-rush/police-tuning`, `metro-rush/difficulty`, `metro-rush/pedestrian`, `metro-rush/structure`,
`metro-rush/level`, `metro-rush/theme`, `metro-rush/sound`.

- `bun run content:build` after adding, removing or renaming a file, or
  changing a schema. It regenerates `schema/` and
  `src/game/content/contentFiles.generated.ts`, which bundles every file here
  into the game. No other code change is needed: a new file in
  `catalog/vehicles/` shows up in the garage.
- A file can `"extends"` another of the same format by id; nested objects
  merge, arrays and values replace.
- A vehicle's `roles` say who drives it: `player` cars appear in the garage,
  and a level's `population` picks `traffic`, `police` and `rival` cars by
  role. AI variants live in `catalog/vehicles/traffic/` and `rivals/`; each
  `extends` a garage car and changes its colour and `ai.cruiseSpeedMs`.
- A level's `population` says how many of each to spawn. Traffic and
  pedestrians come from weighted pools, and every random choice (which
  variant, which shirt, how fast a walker goes) uses the level's `seed`, so a
  level fills the same way every time. Change the seed to reshuffle.
- A level's `entities` lay out the city. Structures (`building`, `landmark`,
  `ramp`, `prop`) name a prefab in `catalog/structures/` and may override its
  `size`; `repeat` places a row of copies and `onlyIn: "circuit"` keeps a
  piece out of every other mode. `ground` lays sidewalks, plazas and grass
  (grass is cut around crossing roads), `river`, `bridge` and `drawbridge`
  build the waterfront (streets link across the river only where a bridge
  carries them), and `transit` raises the elevated loop and its train.
  Signals, crosswalks, quay walls and the perimeter come from the roads and
  river on their own.
- A level's `missions` refer to `marker` entities by id: `start` is the spawn
  (its `yawRad` faces the car) and each checkpoint marker gives its `radius`
  and `label`. `timeLimitSec` is a base in seconds, scaled per difficulty, or
  `{ "easy": 50, "normal": 40, "hard": 30 }` for exact limits. The game lists
  the missions in file order.
- A theme (`themes/*.json`) repaints any level. Each material (`brick`,
  `glass`, `asphalt`, `grass` and so on) gets a look: `base`, `accent`,
  `detail` and `highlight` colours for its texture generator (`facade`,
  `road`, `paving`, `hazard`, `concrete`, `grass`, `water`, `steel-deck`), an
  optional `seed`, and a `map` colour for the minimap. A material a theme
  leaves out keeps the Metro 1999 look. `palettes` hold colour lists that
  content names as `palette:<name>`; the commuter's shirts use
  `palette:shirts`. Players pick the level and theme in the World tab; the
  choice is remembered. Sky and fog in a theme are not applied yet.
- A sound (`sounds/*.json`) is a Web Audio graph as data, played by
  `src/engine/soundPlayer.ts`. Each voice has a `source` (an `oscillator`
  with `wave`, `freqHz`, optional `jitterCents` and `glide`; `noise` in
  `white`, `pink` or `brown`; or a `sample`, an audio file), an optional
  `filter`, an optional `envelope` (attack, decay to sustain, release; a
  sustain of 1 makes the decay a hold) and a `delayMs` for arpeggios.
  `loop: true` sounds run until stopped and follow their `params`: each
  param maps a game value from its `range` onto audio params such as
  `voices[0].source.freqHz` or `master.gain` (the sound's own level), and
  several params driving one target add up. `variants` randomise pitch and
  gain per play. Audio files go in `public/sounds/` and a sample's `url` is
  relative to the page, e.g. `"sounds/crash.ogg"`.
- A theme's `sounds` maps game cues to sound ids: `engine`, `engine-heavy`,
  `screech`, `siren`, `impact`, `nitro`, `horn`, `checkpoint`, `finish`. A cue a
  theme leaves out plays the Metro 1999 sound; Harbor Dusk only swaps the
  horn.
- `src/game/cityBake.ts` bakes a level into the road graph, colliders,
  surfaces, props and minimap without touching the GPU; the game, tests and
  (later) the server all bake the same way.
- The level editor at `/editor/` (or World tab > Open the level editor)
  opens a bundled level or any level JSON file (pick or drop it), lists its
  problems by file and field, and draws its plan. The Roads tool adds,
  drags and removes avenues and streets (snapped to 5 m, 40 m apart); the
  Blocks tool paints a block as seeded buildings, park, plaza or clear.
  Painting replaces what the painter made before (ids starting `fill-`) and
  unnamed buildings, props and ground in that block; anything with an id of
  its own stays. Select (S) picks anything on the plan: drag it to move
  (1 m snap), drag its handle or press Q/E to turn it, arrows nudge, Del
  deletes (not a marker a mission uses), Ctrl+D duplicates. The inspector
  lists the selected entity's fields straight from the level schema, with
  its problems on top; renaming a marker renames it in the missions. The
  Place palette drops any structure prefab or a marker. The Missions tab
  adds, reorders, edits and deletes missions; "Pick on plan" appends
  markers as checkpoints (a click on empty ground makes a new marker). The
  Population and Level tabs edit those parts with forms built from the
  schema. The Validation panel lists errors and warnings (a building on a
  road, something off the map, a mission starting inside a building or
  racing to no checkpoints); click one to jump to it. Plan / Split / 3D
  switch to a 3D view of the level as the game draws it, rebuilt after each
  edit: drag to orbit, right-drag or Shift-drag to pan, wheel to zoom, click
  to select. The selection gets a gizmo: the red arrow moves it east–west,
  the blue arrow north–south, the white centre (or the selected thing
  itself) anywhere, and the orange ring turns it. Undo, redo and
  Download (the level as JSON, in the same layout as the files here) are
  in the toolbar. Under `bun run dev` (or `dev:web`) the toolbar also has
  Save to repo (Ctrl+S): it writes `levels/<id>/level.json` and, for a new
  id, regenerates the content index. Builds and previews have no save
  endpoint, so Ctrl+S downloads there. Play-test opens the game on the
  level being edited; while that tab is open, every valid edit reloads the
  level in the game and the run carries on.
- `bun run test` validates every JSON file in this folder and fails if the
  generated files are stale. Errors name the file and field, for example
  `levels/midtown/level.json: missions[0].start: no marker "spawn-downtown"`.
