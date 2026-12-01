import { describe, expect, test } from 'bun:test';
import { Component, ECSWorld, System } from '../packages/shared/src/ecs';

class Position extends Component {
  public static override readonly typeName = 'Position';
  public x = 0;
}
class Velocity extends Component {
  public static override readonly typeName = 'Velocity';
  public vx = 1;
}

class MoveSystem extends System {
  public readonly name = 'Move';
  public update(world: ECSWorld, ctx: { dt: number }): void {
    for (const id of world.query(Position, Velocity)) {
      world.requireComponent(id, Position).x += world.requireComponent(id, Velocity).vx * ctx.dt;
    }
  }
}

describe('ECSWorld', () => {
  test('query returns only entities with every component', () => {
    const w = new ECSWorld();
    const a = w.createEntity();
    const b = w.createEntity();
    w.addComponent(a, Position, new Position()).addComponent(a, Velocity, new Velocity());
    w.addComponent(b, Position, new Position());
    expect(w.query(Position, Velocity)).toEqual([a]);
    expect(w.query(Position).sort()).toEqual([a, b]);
  });

  test('destroyEntity removes all of its components', () => {
    const w = new ECSWorld();
    const a = w.createEntity();
    w.addComponent(a, Position, new Position());
    w.destroyEntity(a);
    expect(w.hasEntity(a)).toBe(false);
    expect(w.query(Position)).toEqual([]);
    expect(() => w.addComponent(a, Position, new Position())).toThrow();
  });

  test('fixed systems run in order and can be disabled', () => {
    const w = new ECSWorld();
    const sys = new MoveSystem();
    w.addFixedSystem(sys);
    const a = w.createEntity();
    w.addComponent(a, Position, new Position()).addComponent(a, Velocity, new Velocity());
    w.stepFixed(0.5, 0.5);
    expect(w.requireComponent(a, Position).x).toBe(0.5);
    sys.enabled = false;
    w.stepFixed(0.5, 1);
    expect(w.requireComponent(a, Position).x).toBe(0.5);
  });
});
