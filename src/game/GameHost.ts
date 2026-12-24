import { DEV_TOOLS } from '../config/runtime';
import { GameEventBus } from './events/GameEventBus';
import type {
  GameEventMap,
  GameEvents,
  GameStateEventKey,
  HostState,
} from './events/gameEvents';
import { GameSessionState, GameWorld } from './gameWorld';
import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { openRoomId } from '../network/sessionParams';
import { levelPacks } from './content/levelPacks';
import { CityPreference, CitySelection, validCity } from './services/CityPreference';

type WorldFactory = (canvas: HTMLCanvasElement, events: GameEvents, city: CitySelection) => GameWorld;

const DETACHED: HostState = { status: 'detached', paused: false, errorMessage: null };

/**
 * Owns the game's lifecycle outside React: it builds the `GameWorld` (and its
 * fixed-step loop) on a canvas, wires window and WebGL context events, rebuilds
 * the world after a context restore, and publishes everything on one event bus.
 *
 * React only hands over a canvas (`attach`) and reads state through the hooks
 * in `src/hooks`, which subscribe to `events`. Nothing in the loop calls React.
 */
export class GameHost {
  public readonly events: GameEvents = new GameEventBus<GameEventMap>();

  private world: GameWorld | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasSize: ResizeObserver | null = null;
  private readonly latest = new Map<GameStateEventKey, unknown>();
  private menuOpen = false;
  private readonly worldListeners = new Set<() => void>();
  private teardownWorldBindings: (() => void) | null = null;
  /** Captured when the WebGL context is lost, replayed into the rebuilt world. */
  private pendingRestore: GameSessionState | null = null;
  /** Like `pendingRestore`, but for a new level: only the car, difficulty and settings carry over. */
  private pendingPreferences: GameSessionState | null = null;
  private readonly createWorld: WorldFactory;
  private city: CitySelection;
  /** The online room the next world joins; null lets the world pick (URL, else the city's open room). */
  private nextRoom: string | null = null;

  constructor(
    createWorld: WorldFactory = (canvas, events, city) => new GameWorld(canvas, events, city),
    private readonly cityPreference: CityPreference = new CityPreference(undefined, undefined, DEV_TOOLS),
    /** Gets a level this device lacks (a downloadable city a room plays); true once it is in the catalog. */
    private readonly ensureLevel: (levelId: string) => Promise<boolean> = (id) => levelPacks.ensureLevel(id),
  ) {
    this.createWorld = createWorld;
    this.city = cityPreference.load();
    this.latest.set('HOST_STATE', DETACHED);
    // Cache every state event so late subscribers (and useSyncExternalStore) see the latest value.
    const stateKeys: GameStateEventKey[] = ['HOST_STATE', 'WORLD_READY', 'TELEMETRY', 'NETWORK_STATUS', 'STORAGE_STATUS'];
    for (const key of stateKeys) {
      this.events.on(key, (payload) => {
        this.latest.set(key, payload);
      });
    }
  }

  /** Latest payload of a state event, or undefined before the first emit. */
  public getLatest<K extends GameStateEventKey>(key: K): GameEventMap[K] | undefined {
    return this.latest.get(key) as GameEventMap[K] | undefined;
  }

  public getState(): HostState {
    return this.getLatest('HOST_STATE') ?? DETACHED;
  }

  /** The level and theme the world is (or will be) built from. */
  public getCity(): CitySelection {
    return this.city;
  }

  /**
   * Switch level or theme. The world is rebuilt; with the same level the run
   * carries on where it was (car, mission, rivals), on a new level only the
   * car, difficulty and settings carry over. The choice is remembered.
   *
   * Online rooms play one level, so a new level also moves the player to a
   * room on it: `roomId` when given, else that city's open room. The same
   * level keeps the room the player is in.
   */
  public selectCity(selection: CitySelection, roomId?: string): void {
    const next = validCity(selection);
    if (next.levelId === this.city.levelId && next.themeId === this.city.themeId) return;
    const sameLevel = next.levelId === this.city.levelId;
    this.city = next;
    this.cityPreference.save(next);
    if (!sameLevel) this.nextRoom = roomId ?? openRoomId(next.levelId);
    if (!this.world) return;
    const state = this.world.captureSessionState();
    if (sameLevel) this.pendingRestore = state;
    else this.pendingPreferences = state;
    this.stopWorld();
    this.startWorld();
  }

  /**
   * A room the player tried to join plays another level: load that level
   * (in its own theme) and join the room from it, downloading it first when
   * the server has it as a level pack. A level neither has leaves the player
   * where they are, with the refusal shown.
   */
  private followRoom(roomId: string, levelId: string): void {
    if (levelId === this.city.levelId) return;
    const go = () => {
      const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
      if (!level) return;
      const next = validCity({ levelId, themeId: level.theme });
      if (next.levelId === levelId) this.selectCity(next, roomId);
    };
    if (GAME_CONTENT.get(ContentFormat.Level, levelId)) {
      go();
      return;
    }
    // A city this device lacks: download it from the server's level packs, then follow.
    void this.ensureLevel(levelId).then((ok) => {
      if (ok) go();
    });
  }

  /**
   * Rebuild the world from the current level's content, keeping the run where
   * it was. The level editor's play-test calls this after changing the level
   * in the catalog.
   */
  public reloadLevel(): void {
    if (!this.world) return;
    this.pendingRestore = this.world.captureSessionState();
    this.stopWorld();
    this.startWorld();
  }

  /** The running world, for issuing commands. Replaced after a context restore. */
  public getWorld(): GameWorld | null {
    return this.world;
  }

  public subscribeWorld(listener: () => void): () => void {
    this.worldListeners.add(listener);
    return () => {
      this.worldListeners.delete(listener);
    };
  }

  public attach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) return;
    if (this.canvas) this.detach();
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    window.addEventListener('resize', this.onWindowResize);
    // The canvas can also change size on its own: a phone turned upright turns the stage it is in.
    this.canvasSize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.onResize);
    this.canvasSize?.observe(canvas);
    this.startWorld();
  }

  public detach(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    this.pendingRestore = null;
    this.pendingPreferences = null;
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    window.removeEventListener('resize', this.onWindowResize);
    this.canvasSize?.disconnect();
    this.canvasSize = null;
    this.stopWorld();
    this.canvas = null;
    this.setState({ status: 'detached', errorMessage: null });
  }

  /**
   * The menu covers the road. Alone, the world stops for it; with others in
   * the room it goes on and the car brakes to a stop by itself. Survives a
   * world rebuild.
   */
  public setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.applyMenu();
  }

  private applyMenu(): void {
    this.world?.setMenuOpen(this.menuOpen);
    const paused = this.menuOpen && (this.world?.canPause ?? true);
    this.world?.setPaused(paused);
    if (this.getState().paused !== paused) {
      this.setState({ paused });
    }
  }

  private startWorld(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    let world: GameWorld;
    try {
      world = this.createWorld(canvas, this.events, this.city);
    } catch (err) {
      this.setState({
        status: 'error',
        errorMessage: err instanceof Error ? err.message : 'Unable to initialize WebGL2 context.',
      });
      return;
    }

    if (this.pendingRestore) {
      try {
        world.restoreSessionState(this.pendingRestore);
      } catch (err) {
        console.error('[GameHost] could not restore the previous session; starting fresh', err);
      }
      this.pendingRestore = null;
    }
    if (this.pendingPreferences) {
      try {
        world.restorePreferences(this.pendingPreferences);
      } catch (err) {
        console.error('[GameHost] could not carry settings over to the new level', err);
      }
      this.pendingPreferences = null;
    }

    world.roomOnStart = this.nextRoom;
    this.nextRoom = null;
    world.realtime.onRoomOnOtherLevel = (roomId, levelId) => this.followRoom(roomId, levelId);
    this.world = world;
    const unsubNet = world.realtime.subscribe((snap) => {
      this.events.emit('NETWORK_STATUS', snap);
      // Somebody joined or left while the menu is open.
      if (this.menuOpen) this.applyMenu();
    });
    const unsubStorage = world.storage.subscribe((snap) => this.events.emit('STORAGE_STATUS', snap));
    this.teardownWorldBindings = () => {
      unsubNet();
      unsubStorage();
    };

    this.events.emit('WORLD_READY', { mapLayout: world.getMapLayout(), city: this.city });
    world.start();
    this.applyMenu();
    this.setState({ status: 'running', errorMessage: null });
    this.notifyWorld();
  }

  private stopWorld(): void {
    this.teardownWorldBindings?.();
    this.teardownWorldBindings = null;
    if (this.world) {
      // A rebuild on the same level (theme, editor reload, lost context) stays in the room.
      this.nextRoom ??= this.world.realtime.joinedRoom();
      this.world.stop();
      this.world = null;
      this.notifyWorld();
    }
  }

  private setState(patch: Partial<HostState>): void {
    this.events.emit('HOST_STATE', { ...this.getState(), ...patch });
  }

  private notifyWorld(): void {
    for (const listener of Array.from(this.worldListeners)) listener();
  }

  /** Measured on the next frame: a turned phone's stage takes its new shape only after this event. */
  private readonly onWindowResize = (): void => {
    requestAnimationFrame(this.onResize);
  };

  private readonly onResize = (): void => {
    this.world?.handleResize();
  };

  private readonly onContextLost = (e: Event): void => {
    // preventDefault tells the browser we will handle restoration.
    e.preventDefault();
    // CPU-side state is still intact: keep it so the rebuilt world picks up where this one was.
    if (this.world) this.pendingRestore = this.world.captureSessionState();
    this.stopWorld();
    this.setState({ status: 'context-lost' });
  };

  private readonly onContextRestored = (): void => {
    // Every GPU buffer, texture and program died with the old context: build a fresh world.
    this.stopWorld();
    this.startWorld();
  };
}
