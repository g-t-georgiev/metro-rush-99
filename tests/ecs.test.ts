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
    expect([...w.query(Position)].sort()).toEqual([a, b]);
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

class CityRes {
  public static readonly typeName = 'CityRes';
  constructor(public readonly name: string) {}
}

class HitEvent {
  public static readonly typeName = 'HitEvent';
  constructor(public readonly power: number) {}
}

class Recorder extends System {
  constructor(
    public readonly name: string,
    public override readonly phase: 'input' | 'simulation' | 'collision' | 'gameplay' | 'presentation',
    private readonly log: string[],
  ) {
    super();
  }
  public update(): void {
    this.log.push(this.name);
  }
}

describe('ECSWorld resources, events, phases, query cache', () => {
  test('resources are typed singletons', () => {
    const w = new ECSWorld();
    expect(w.getResource(CityRes)).toBeUndefined();
    expect(() => w.requireResource(CityRes)).toThrow();
    w.setResource(CityRes, new CityRes('midtown'));
    expect(w.requireResource(CityRes).name).toBe('midtown');
  });

  test('events live for the step they are sent in and the next one', () => {
    const w = new ECSWorld();
    const seen: number[][] = [];
    class Sender extends System {
      public readonly name = 'Sender';
      public override readonly phase = 'collision' as const;
      public sendNext = true;
      public update(world: ECSWorld): void {
        if (this.sendNext) world.events.send(HitEvent, new HitEvent(7));
        this.sendNext = false;
      }
    }
    class Reader extends System {
      public readonly name = 'Reader';
      public override readonly phase = 'input' as const;
      public update(world: ECSWorld): void {
        seen.push(world.events.read(HitEvent).map((e) => e.power));
      }
    }
    w.addFixedSystem(new Sender()).addFixedSystem(new Reader());
    w.stepFixed(1, 1); // reader (input) runs before sender (collision): nothing yet
    w.stepFixed(1, 2); // sees last step's event
    w.stepFixed(1, 3); // gone
    expect(seen).toEqual([[], [7], []]);
  });

  test('fixed systems run by phase, stable within a phase', () => {
    const w = new ECSWorld();
    const log: string[] = [];
    w.addFixedSystem(new Recorder('mission', 'gameplay', log))
      .addFixedSystem(new Recorder('physics', 'simulation', log))
      .addFixedSystem(new Recorder('input', 'input', log))
      .addFixedSystem(new Recorder('props', 'simulation', log))
      .addFixedSystem(new Recorder('collide', 'collision', log));
    w.stepFixed(1, 1);
    expect(log).toEqual(['input', 'physics', 'props', 'collide', 'mission']);
  });

  test('query results are cached until the structure changes', () => {
    const w = new ECSWorld();
    const a = w.createEntity();
    w.addComponent(a, Position, new Position());
    const first = w.query(Position);
    expect(w.query(Position)).toBe(first);
    const b = w.createEntity();
    w.addComponent(b, Position, new Position());
    const second = w.query(Position);
    expect(second).not.toBe(first);
    expect(second).toEqual([a, b]);
    expect(first).toEqual([a]); // an iterated result is never mutated under the caller
    w.removeComponent(a, Position);
    expect(w.query(Position)).toEqual([b]);
  });
});
