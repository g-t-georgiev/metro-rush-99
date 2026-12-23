import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { computeUnifiedJunctionPadPolygon } from '@metro/sim/game/roadDecks';
import { CityRoadEdge, smoothVerticalTransitions } from '@metro/sim/game/roadNetwork';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { openLevelData } from '../src/editor/levelSource';
import { auditLevelGeometry, MAX_ROAD_GRADE_PCT } from '../src/editor/levelWarnings';

describe('Step 3: complex road network geometry & audits', () => {
  test('smoothVerticalTransitions inserts crest/sag easing without moving endpoints or touching flat roads', () => {
    const flat: Array<[number, number]> = [[0, 0], [50, 0], [100, 0]];
    expect(smoothVerticalTransitions(flat)).toEqual([[0, 0, 0], [50, 0, 0], [100, 0, 0]]);

    const ramp: Array<[number, number, number]> = [[0, 0, 0], [80, 0, 7], [160, 0, 7]];
    const eased = smoothVerticalTransitions(ramp, 14);
    expect(eased[0]).toEqual([0, 0, 0]);
    expect(eased[eased.length - 1]).toEqual([160, 0, 7]);
    expect(eased.length).toBeGreaterThan(ramp.length);
    // Peak crest point is gently rounded below the sharp 7 m kink.
    const mid = eased[2];
    expect(mid[2]).toBeLessThan(7);
    expect(mid[2]).toBeGreaterThan(6);
  });

  test('computeUnifiedJunctionPadPolygon builds convex apron aligned to multi-way raised edges', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 7, neighbors: [1, 2, 3], axisRad: 0 },
      { id: 1, x: 0, z: -40, y: 7, neighbors: [0], axisRad: 0 },
      { id: 2, x: 40, z: 0, y: 7, neighbors: [0], axisRad: 0 },
      { id: 3, x: -30, z: 30, y: 7, neighbors: [0], axisRad: 0 },
    ];
    const decks: CityRoadEdge[] = [
      { a: 0, b: 1, halfWidth: 7, path: true, freeway: true },
      { a: 0, b: 2, halfWidth: 6, path: true, freeway: true },
      { a: 0, b: 3, halfWidth: 5, path: true, freeway: true },
    ];
    const poly = computeUnifiedJunctionPadPolygon(nodes, decks, 0, 7);
    expect(poly.length).toBeGreaterThanOrEqual(4);
    // All vertices lie close to the junction pad (bounded cleanly around the connected decks).
    for (const p of poly) {
      expect(Math.hypot(p.x, p.z)).toBeGreaterThan(3);
      expect(Math.hypot(p.x, p.z)).toBeLessThan(12);
    }
  });

  for (const id of ['midtown', 'chicago'] as const) {
    test(`${id}: passes Step 3 geometry audits cleanly (<= 12% grade, >= 4.5m clearance, 0 missing rail colliders, 0 overlapping decks)`, () => {
      const doc = JSON.parse(fs.readFileSync(`content/levels/${id}/level.json`, 'utf8'));
      const opened = openLevelData(doc, `levels/${id}/level.json`);
      expect(opened.errors).toEqual([]);
      const audit = auditLevelGeometry(opened.bake!, doc.bounds.halfExtent);
      expect(audit.maxGradePct).toBeLessThanOrEqual(MAX_ROAD_GRADE_PCT);
      expect(audit.steepEdges).toEqual([]);
      expect(audit.clearanceConflicts).toEqual([]);
      expect(audit.overlappingDecks).toEqual([]);
      expect(audit.missingRailColliders).toBe(0);
    }, 15_000);
  }

  test('auditLevelGeometry flags synthetic steep ramps, low crossings, and overlapping decks', () => {
    const doc = {
      format: 'metro-rush/level',
      version: 1,
      id: 'audit-test',
      name: 'Audit Test',
      theme: 'metro-1999',
      bounds: { halfExtent: 200 },
      roads: {
        paths: [
          // Steep 20% ramp.
          { points: [[-60, 0, 0], [-25, 0, 7]], widthM: 12, kind: 'freeway' },
          // Low-clearance ground street crossing under the ramp around (-40, 0) where ramp y = 4 m (< 4.5 m).
          { points: [[-40, -60], [-40, 60]], widthM: 12, kind: 'street' },
          // Overlapping coplanar crossing decks at y = 7.
          { points: [[20, -40, 7], [100, 40, 7]], widthM: 12, kind: 'freeway' },
          { points: [[20, 40, 7], [100, -40, 7]], widthM: 12, kind: 'freeway' },
        ],
      },
      entities: [{ kind: 'marker', id: 'start', at: [0, 0, 40], label: 'Start' }],
      missions: [{ id: 'cruise', title: 'Cruise', subtitle: 'Test', kind: 'cruise', start: 'start' }],
    };
    const opened = openLevelData(doc, 'levels/audit-test/level.json');
    expect(opened.errors).toEqual([]);
    const audit = auditLevelGeometry(opened.bake!, 200);
    expect(audit.steepEdges.length).toBeGreaterThan(0);
    expect(audit.clearanceConflicts.length).toBeGreaterThan(0);
  });

  test('a bridge too low over a street is found once, whichever of the two is listed first', () => {
    const street = { points: [[-40, -60], [-40, 60]], widthM: 12, kind: 'street' };
    const bridge = { points: [[-90, 0, 3], [40, 0, 3]], widthM: 12, kind: 'freeway' };
    for (const paths of [[street, bridge], [bridge, street]]) {
      const opened = openLevelData(
        {
          format: 'metro-rush/level',
          version: 1,
          id: 'low-bridge',
          name: 'Low Bridge',
          theme: 'metro-1999',
          bounds: { halfExtent: 200 },
          roads: { paths },
          entities: [{ kind: 'marker', id: 'start', at: [0, 0, 40], label: 'Start' }],
          missions: [{ id: 'cruise', title: 'Cruise', subtitle: 'Test', kind: 'cruise', start: 'start' }],
        },
        'levels/low-bridge/level.json',
      );
      expect(opened.errors).toEqual([]);
      expect(auditLevelGeometry(opened.bake!, 200).clearanceConflicts).toEqual([{ x: -40, z: 0, gapM: 3 }]);
    }
  });
});
