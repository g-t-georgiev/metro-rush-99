# Game content

Everything the game shows or spawns is moving here as JSON, validated by the
schemas in `packages/content` (`@metro/content`). See the roadmap's
"Data-driven levels" section for the plan.

```
content/
  catalog/      prefabs shared by every city (vehicles, buildings, landmarks, props, pedestrians)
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

Formats: `metro-rush/vehicle`, `metro-rush/pedestrian`, `metro-rush/structure`,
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
  `{ "amateur": 50, "professional": 30 }` for exact limits. The game lists
  the missions in file order.
- A theme (`themes/*.json`) repaints any level. Each material (`brick`,
  `glass`, `asphalt`, `grass` and so on) gets a look: `base`, `accent`,
  `detail` and `highlight` colours for its texture generator (`facade`,
  `road`, `paving`, `hazard`, `concrete`, `grass`, `water`, `steel-deck`), an
  optional `seed`, and a `map` colour for the minimap. A material a theme
  leaves out keeps the Metro 1999 look. `palettes` hold colour lists that
  content names as `palette:<name>`; the commuter's shirts use
  `palette:shirts`. Players pick the level and theme in the World tab; the
  choice is remembered. Sky, fog and sound cues in a theme are not applied yet.
- `src/game/cityBake.ts` bakes a level into the road graph, colliders,
  surfaces, props and minimap without touching the GPU; the game, tests and
  (later) the server all bake the same way.
- `bun run test` validates every JSON file in this folder and fails if the
  generated files are stale. Errors name the file and field, for example
  `levels/midtown/level.json: missions[0].start: no marker "spawn-downtown"`.
