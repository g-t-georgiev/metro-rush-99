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

- `bun run content:schema` regenerates `schema/` after a schema change.
- `bun run test` validates every JSON file in this folder and fails if
  `schema/` is stale. Errors name the file and field, for example
  `levels/midtown/level.json: missions[0].start: no marker "spawn-downtown"`.
