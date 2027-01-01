import type { StaticCollider } from './physics';

/** Posts and poles are no thicker than this, half of it, m; anything more is a wall. */
const POST_HALF_M = 0.6;

/** A lamp post, a traffic light or the like, as something a driver goes round: it stands, `minY` to `maxY` high. */
export interface Post {
  readonly x: number;
  readonly z: number;
  readonly headingRad: 0;
  readonly speedMs: 0;
  readonly halfWidth: number;
  readonly halfLength: number;
  readonly minY: number;
  readonly maxY: number;
}

/** Whether something solid is a lamp post, a traffic light or the like. */
export function isPost(c: Readonly<StaticCollider>): boolean {
  return c.kind === 'box' && Math.max(c.max.x - c.min.x, c.max.z - c.min.z) / 2 <= POST_HALF_M;
}

/** The posts among `walls`, in their order. */
export function postsAmong(walls: readonly StaticCollider[]): Post[] {
  const posts: Post[] = [];
  for (const c of walls) {
    if (c.kind !== 'box' || !isPost(c)) continue;
    const [halfWidth, halfLength] = [(c.max.x - c.min.x) / 2, (c.max.z - c.min.z) / 2];
    posts.push({ x: c.min.x + halfWidth, z: c.min.z + halfLength, headingRad: 0, speedMs: 0, halfWidth, halfLength, minY: c.min.y, maxY: c.max.y });
  }
  return posts;
}

/** Whether a car at height `y` would hit it. */
export function isInCarsWay({ minY, maxY }: Readonly<Post>, y: number): boolean {
  return maxY >= y && minY <= y + 1;
}
