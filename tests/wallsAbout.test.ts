import { expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { WallsAbout } from '@metro/sim/ecs/driving/wallsAbout';
import { isPost } from '@metro/sim/engine/posts';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { lineOfSightClear } from '@metro/sim/game/roadRoute';

test('it says of every line what the full check says', () => {
  const city = createCitySim(bakeLevel(getLevel('midtown'), GAME_CONTENT));
  const random = createRng(5);
  const walls = new WallsAbout();
  const reachM = 50;
  let blocked = 0;
  for (let i = 0; i < 300; i++) {
    const node = city.roadGraph.nodes[Math.floor(random() * city.roadGraph.nodes.length)];
    const wheelsY = random() < 0.5 ? 0 : (node.y ?? 0);
    walls.look(city, node.x, node.z, wheelsY, reachM);
    const all = city.spatialGrid.queryRadius(node.x, node.z, reachM, []).filter((c) => !isPost(c));
    for (let k = 0; k < 20; k++) {
      const at = (): number => (random() - 0.5) * reachM;
      const [ax, az, bx, bz] = [node.x + at(), node.z + at(), node.x + at(), node.z + at()];
      const clear = lineOfSightClear(all, ax, az, bx, bz, wheelsY, wheelsY);
      if (!clear) blocked++;
      expect(walls.clear(ax, az, bx, bz)).toBe(clear);
    }
  }
  expect(blocked).toBeGreaterThan(300);
});
