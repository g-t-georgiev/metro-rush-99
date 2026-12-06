import { describe, expect, test } from 'bun:test';
import { buildCatalog, Level, parseContent } from '@metro/content';
import { bakeLevel, surfaceAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { bakeMidtown, MIDTOWN_LEVEL } from './midtown';

function tinyLevel(entities: unknown[]): Level {
  const result = parseContent(
    {
      format: 'metro-rush/level',
      version: 1,
      id: 'tiny',
      name: 'Tiny',
      theme: 'metro-1999',
      bounds: { halfExtent: 100 },
      roads: { grid: { avenuesX: [-50, 50], streetsZ: [-50, 50] } },
      entities,
    },
    'tiny.json',
  );
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.value as Level;
}

describe('city bake', () => {
  test('Midtown bakes with no GPU: roads, colliders, props and map', () => {
    const bake = bakeMidtown();
    expect(bake.roadGraph.nodes).toHaveLength(36);
    expect(bake.mapLayout.blocks.filter((b) => b.kind === 'building')).toHaveLength(34);
    expect(bake.circuitColliders).toHaveLength(11);
    const count = (kind: string) => bake.props.filter((p) => p.kind === kind).length;
    expect([count('hydrant'), count('pole'), count('crate'), count('barrel')]).toEqual([20, 40, 18, 18]);
    expect(bake.transit?.pillars).toHaveLength(10);
    expect(bake.drawbridge).toEqual({ x: 192, z: 60, halfSpan: 26, width: 20 });
  });

  test('the river cuts the grid except where a bridge carries a street over it', () => {
    const { nodes } = bakeMidtown().roadGraph;
    const across = nodes.filter((n) => n.x === 148 && n.neighbors.some((m) => nodes[m].x === 260)).map((n) => n.z);
    expect(across).toEqual([-120, 60]);
  });

  test('the junction under the stunt deck is closed to AI routing', () => {
    const closed = bakeMidtown().roadGraph.nodes.find((n) => n.x === -120 && n.z === 150)!;
    expect(closed.neighbors).toEqual([]);
  });

  test('surfaces: water, bridge deck, lawn, plaza, road', () => {
    const bake = bakeMidtown();
    expect(surfaceAt(bake, 192, 0, 0)).toBe('water');
    expect(surfaceAt(bake, 192, -120, 0)).toBe('asphalt');
    expect(surfaceAt(bake, 192, 60, 0)).toBe('asphalt');
    expect(surfaceAt(bake, 192, 60, 1)).toBe('water'); // drawbridge raised
    expect(surfaceAt(bake, 30, 30, 0)).toBe('grass');
    expect(surfaceAt(bake, 60, 30, 0)).toBe('asphalt'); // avenue through the park
    expect(surfaceAt(bake, -150, 120, 0)).toBe('sidewalk');
  });

  test('two bakes share no mutable colliders', () => {
    const a = bakeMidtown();
    const b = bakeMidtown();
    a.drawbridgeColliders!.westWall.max.y = 99;
    expect(b.drawbridgeColliders!.westWall.max.y).not.toBe(99);
  });

  test('a level without river or rail bakes a plain linked grid', () => {
    const bake = bakeLevel(
      tinyLevel([
        { kind: 'building', prefab: 'brick_block', at: [0, 0, 0], size: [20, 30, 20] },
        { kind: 'prop', prefab: 'crate', at: [10, 0, 10], repeat: { count: 3, step: [0, 1.3, 0] } },
      ]),
      GAME_CONTENT,
    );
    expect(bake.river).toBeNull();
    expect(bake.mapLayout.elLoopRect).toBeNull();
    for (const n of bake.roadGraph.nodes) expect(n.neighbors).toHaveLength(2);
    expect(bake.props.map((p) => Math.round(p.y * 100) / 100)).toEqual([0.65, 1.95, 3.25]);
    expect(bake.baseColliders.some((c) => c.kind === 'box' && c.max.y === 30)).toBe(true);
  });

  test('a structure placed as the wrong kind is reported', () => {
    const base = CONTENT_FILES.find((f) => f.source.endsWith('levels/midtown-classic/level.json'))!;
    const n = MIDTOWN_LEVEL.entities.length;
    const bad = [
      { kind: 'building', prefab: 'hazard_ramp', at: [0, 0, 0] },
      { kind: 'prop', prefab: 'nope', at: [0, 0, 0] },
    ];
    const data = { ...MIDTOWN_LEVEL, entities: [...MIDTOWN_LEVEL.entities, ...bad] };
    const { errors } = buildCatalog([...CONTENT_FILES.filter((f) => f !== base), { source: base.source, data }]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(`entities[${n}].prefab: structure "hazard_ramp" is a ramp, placed as a building`);
    expect(errors[1]).toContain(`entities[${n + 1}].prefab: no structure "nope"`);
  });
});

describe('ground under AI cars', () => {
  test('a fixed bridge deck stands above the street; elsewhere the ground is the street', async () => {
    const { bakeMidtown } = await import('./midtown');
    const { groundHeightAt } = await import('@metro/sim/game/cityBake');
    const bake = bakeMidtown();
    expect(bake.bridges.length).toBeGreaterThan(0);
    const b = bake.bridges[0];
    expect(groundHeightAt(bake, b.x, b.z)).toBeGreaterThan(0.5);
    expect(groundHeightAt(bake, b.x + b.lengthM, b.z)).toBe(0);
  });
});
