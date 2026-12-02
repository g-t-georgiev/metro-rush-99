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
- `bun run test` validates every JSON file in this folder and fails if the
  generated files are stale. Errors name the file and field, for example
  `levels/midtown/level.json: missions[0].start: no marker "spawn-downtown"`.
