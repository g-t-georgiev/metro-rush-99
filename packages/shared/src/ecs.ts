export type EntityId = number;

export interface ComponentConstructor<T extends object> {
  readonly typeName: string;
  new (...args: never[]): T;
}

export abstract class Component {
  public static readonly typeName: string = 'Component';
}

export interface SystemContext {
  dt: number;
  alpha: number;
  elapsedTime: number;
}

/**
 * Fixed-step systems run grouped by phase, in this order. Within a phase they
 * keep registration order.
 */
export const SYSTEM_PHASES = ['input', 'simulation', 'collision', 'gameplay', 'presentation'] as const;
export type SystemPhase = (typeof SYSTEM_PHASES)[number];

/** A class used as a key for resources and events, the same way components are keyed. */
export interface TypeKey<T extends object> {
  readonly typeName: string;
  prototype: T;
}

/**
 * Double-buffered per-step event queue. Events sent during step N can be read
 * by any later system in step N and by every system in step N+1; then they
 * are dropped. Systems never call each other: they send and read events.
 */
export class WorldEvents {
  private current = new Map<string, object[]>();
  private previous = new Map<string, object[]>();

  public send<T extends object>(type: TypeKey<T>, event: T): void {
    const key = type.typeName;
    let list = this.current.get(key);
    if (!list) {
      list = [];
      this.current.set(key, list);
    }
    list.push(event);
  }

  /** Events of this type from the previous step, then from the current one, oldest first. */
  public read<T extends object>(type: TypeKey<T>): readonly T[] {
    const prev = this.previous.get(type.typeName);
    const cur = this.current.get(type.typeName);
    if (!prev || prev.length === 0) return (cur ?? []) as T[];
    if (!cur || cur.length === 0) return prev as T[];
    return [...prev, ...cur] as T[];
  }

  /** Called once at the end of every fixed step. */
  public swap(): void {
    const recycled = this.previous;
    this.previous = this.current;
    recycled.clear();
    this.current = recycled;
  }

  public clear(): void {
    this.current.clear();
    this.previous.clear();
  }
}

export abstract class System {
  public abstract readonly name: string;
  /** Which fixed-step phase this system belongs to (ignored for render systems). */
  public readonly phase: SystemPhase = 'simulation';
  public enabled = true;

  public onAttach(_world: ECSWorld): void {}
  public onDetach(_world: ECSWorld): void {}
  public abstract update(world: ECSWorld, ctx: SystemContext): void;
}

interface QueryNode {
  result: EntityId[] | null;
  readonly next: Map<string, QueryNode>;
}

/** Told after each part of a step, to find out which one takes long. */
export interface StepProbe {
  ran(part: string): void;
}

/** One kind of component: who has it, in the order they got it, and the same by the entity's number, which is quicker to look up. */
class ComponentStore {
  public readonly byEntity = new Map<EntityId, object>();
  public readonly at: (object | undefined)[] = [];

  public set(id: EntityId, component: object): void {
    this.byEntity.set(id, component);
    while (this.at.length <= id) this.at.push(undefined);
    this.at[id] = component;
  }

  public delete(id: EntityId): boolean {
    if (!this.byEntity.delete(id)) return false;
    this.at[id] = undefined;
    return true;
  }
}

export class ECSWorld {
  private nextEntityId = 1;
  private readonly activeEntities = new Set<EntityId>();
  private readonly componentStores = new Map<string, ComponentStore>();
  private readonly systems: System[] = [];
  private readonly renderSystems: System[] = [];
  private readonly resources = new Map<string, object>();
  /** Query results by the listed components, one level per component. */
  private queryCache: QueryNode = { result: null, next: new Map() };
  /** Bumped on every structural change (entity or component added/removed). */
  private structureVersion = 0;
  private cachedAtVersion = 0;

  public readonly events = new WorldEvents();

  /** Only while somebody wants to know what a step's time goes to. */
  public probe: StepProbe | null = null;

  /** World-wide singletons (the city, the mission manager, settings). */
  public setResource<T extends object>(key: TypeKey<T>, value: T): this {
    this.resources.set(key.typeName, value);
    return this;
  }

  public getResource<T extends object>(key: TypeKey<T>): T | undefined {
    return this.resources.get(key.typeName) as T | undefined;
  }

  public requireResource<T extends object>(key: TypeKey<T>): T {
    const value = this.getResource(key);
    if (!value) throw new Error(`Missing required resource ${key.typeName}`);
    return value;
  }

  public removeResource<T extends object>(key: TypeKey<T>): void {
    this.resources.delete(key.typeName);
  }

  private touchStructure(): void {
    this.structureVersion++;
  }

  public createEntity(): EntityId {
    const id = this.nextEntityId++;
    this.activeEntities.add(id);
    this.touchStructure();
    return id;
  }

  public destroyEntity(entityId: EntityId): void {
    if (!this.activeEntities.delete(entityId)) return;
    for (const store of this.componentStores.values()) {
      store.delete(entityId);
    }
    this.touchStructure();
  }

  public hasEntity(entityId: EntityId): boolean {
    return this.activeEntities.has(entityId);
  }

  public addComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
    component: T,
  ): this {
    if (!this.activeEntities.has(entityId)) {
      throw new Error(`Cannot add component ${ctor.typeName} to inactive entity ${entityId}`);
    }
    let store = this.componentStores.get(ctor.typeName);
    if (!store) {
      store = new ComponentStore();
      this.componentStores.set(ctor.typeName, store);
    }
    if (!store.byEntity.has(entityId)) this.touchStructure();
    store.set(entityId, component);
    return this;
  }

  public getComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): T | undefined {
    return this.componentStores.get(ctor.typeName)?.at[entityId] as T | undefined;
  }

  public requireComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): T {
    const comp = this.getComponent(entityId, ctor);
    if (!comp) {
      throw new Error(`Missing required component ${ctor.typeName} on entity ${entityId}`);
    }
    return comp;
  }

  public removeComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): void {
    if (this.componentStores.get(ctor.typeName)?.delete(entityId)) this.touchStructure();
  }

  public hasComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): boolean {
    return this.componentStores.get(ctor.typeName)?.at[entityId] !== undefined;
  }

  /**
   * All active entities that have every listed component, in insertion order.
   * The result is cached until the world's structure changes: treat it as
   * read-only and copy it before sorting or mutating.
   */
  public query(...ctors: readonly ComponentConstructor<object>[]): readonly EntityId[] {
    if (this.cachedAtVersion !== this.structureVersion) {
      this.queryCache = { result: null, next: new Map() };
      this.cachedAtVersion = this.structureVersion;
    }
    let node = this.queryCache;
    for (let i = 0; i < ctors.length; i++) {
      let next = node.next.get(ctors[i].typeName);
      if (!next) node.next.set(ctors[i].typeName, (next = { result: null, next: new Map() }));
      node = next;
    }
    return (node.result ??= this.runQuery(ctors));
  }

  private runQuery(ctors: readonly ComponentConstructor<object>[]): EntityId[] {
    if (ctors.length === 0) return Array.from(this.activeEntities);

    // Pick smallest store for fast intersection
    let smallestStore: Map<EntityId, object> | undefined;
    for (let i = 0; i < ctors.length; i++) {
      const store = this.componentStores.get(ctors[i].typeName)?.byEntity;
      if (!store || store.size === 0) return [];
      if (!smallestStore || store.size < smallestStore.size) {
        smallestStore = store;
      }
    }

    if (!smallestStore) return [];
    const results: EntityId[] = [];
    for (const entityId of smallestStore.keys()) {
      let matchesAll = true;
      for (let i = 0; i < ctors.length; i++) {
        if (!this.componentStores.get(ctors[i].typeName)?.byEntity.has(entityId)) {
          matchesAll = false;
          break;
        }
      }
      if (matchesAll) {
        results.push(entityId);
      }
    }
    return results;
  }

  public addFixedSystem(system: System): this {
    // Insert after the last system of the same or an earlier phase (stable within a phase).
    const rank = SYSTEM_PHASES.indexOf(system.phase);
    let at = this.systems.length;
    while (at > 0 && SYSTEM_PHASES.indexOf(this.systems[at - 1].phase) > rank) at--;
    this.systems.splice(at, 0, system);
    system.onAttach(this);
    return this;
  }

  /** Fixed systems in run order (phase, then registration). */
  public getFixedSystems(): readonly System[] {
    return this.systems;
  }

  public addRenderSystem(system: System): this {
    this.renderSystems.push(system);
    system.onAttach(this);
    return this;
  }

  public stepFixed(dt: number, elapsedTime: number): void {
    const ctx: SystemContext = { dt, alpha: 1, elapsedTime };
    for (let i = 0; i < this.systems.length; i++) {
      const sys = this.systems[i];
      if (sys.enabled) {
        sys.update(this, ctx);
        this.probe?.ran(sys.name);
      }
    }
    this.events.swap();
  }

  public stepRender(alpha: number, dt: number, elapsedTime: number): void {
    const ctx: SystemContext = { dt, alpha, elapsedTime };
    for (let i = 0; i < this.renderSystems.length; i++) {
      const sys = this.renderSystems[i];
      if (sys.enabled) {
        sys.update(this, ctx);
      }
    }
  }

  public getEntityCount(): number {
    return this.activeEntities.size;
  }

  public dispose(): void {
    for (const sys of this.systems) sys.onDetach(this);
    for (const sys of this.renderSystems) sys.onDetach(this);
    this.systems.length = 0;
    this.renderSystems.length = 0;
    this.componentStores.clear();
    this.activeEntities.clear();
    this.resources.clear();
    this.queryCache = { result: null, next: new Map() };
    this.events.clear();
    this.touchStructure();
  }
}
