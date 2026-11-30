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

export abstract class System {
  public abstract readonly name: string;
  public enabled = true;

  public onAttach(_world: ECSWorld): void {}
  public onDetach(_world: ECSWorld): void {}
  public abstract update(world: ECSWorld, ctx: SystemContext): void;
}

export class ECSWorld {
  private nextEntityId = 1;
  private readonly activeEntities = new Set<EntityId>();
  private readonly componentStores = new Map<string, Map<EntityId, object>>();
  private readonly systems: System[] = [];
  private readonly renderSystems: System[] = [];

  public createEntity(): EntityId {
    const id = this.nextEntityId++;
    this.activeEntities.add(id);
    return id;
  }

  public destroyEntity(entityId: EntityId): void {
    if (!this.activeEntities.delete(entityId)) return;
    for (const store of this.componentStores.values()) {
      store.delete(entityId);
    }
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
      store = new Map<EntityId, object>();
      this.componentStores.set(ctor.typeName, store);
    }
    store.set(entityId, component);
    return this;
  }

  public getComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): T | undefined {
    return this.componentStores.get(ctor.typeName)?.get(entityId) as T | undefined;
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
    this.componentStores.get(ctor.typeName)?.delete(entityId);
  }

  public hasComponent<T extends object>(
    entityId: EntityId,
    ctor: ComponentConstructor<T>,
  ): boolean {
    return this.componentStores.get(ctor.typeName)?.has(entityId) ?? false;
  }

  /** Query all active entities that possess every specified component type. */
  public query(...ctors: readonly ComponentConstructor<object>[]): EntityId[] {
    if (ctors.length === 0) return Array.from(this.activeEntities);

    // Pick smallest store for fast intersection
    let smallestStore: Map<EntityId, object> | undefined;
    for (let i = 0; i < ctors.length; i++) {
      const store = this.componentStores.get(ctors[i].typeName);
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
        if (!this.componentStores.get(ctors[i].typeName)?.has(entityId)) {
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
    this.systems.push(system);
    system.onAttach(this);
    return this;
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
      }
    }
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
  }
}
