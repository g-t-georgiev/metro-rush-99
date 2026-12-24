import { GameAction, IGameInputAdapter, InputFrameBuffer, KeyBindingMap } from '@metro/sim/engine/input/types';

export class KeyboardInputAdapter implements IGameInputAdapter {
  public readonly id = 'keyboard';
  public readonly label = 'Keyboard';
  public enabled = true;

  private readonly downCodes = new Set<string>();
  private readonly newlyPressedCodes = new Set<string>();
  private rebindCallback: ((code: string | null) => void) | null = null;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    // Allow normal typing inside inputs/textareas unless capturing a rebind
    const target = e.target as HTMLElement | null;
    if (
      !this.rebindCallback &&
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }

    if (this.rebindCallback) {
      e.preventDefault();
      e.stopPropagation();
      const cb = this.rebindCallback;
      this.rebindCallback = null;
      cb(e.code === 'Escape' ? null : e.code);
      return;
    }

    if (
      e.code === 'Space' ||
      e.code === 'Tab' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (!e.repeat) {
      this.newlyPressedCodes.add(e.code);
    }
    this.downCodes.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.downCodes.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.downCodes.clear();
    this.newlyPressedCodes.clear();
  };

  /** Gives `cb` the next key instead of the game; null when that key is Escape, which calls it off. */
  public captureNextKey(cb: (code: string | null) => void): void {
    this.rebindCallback = cb;
  }

  public get capturing(): boolean {
    return this.rebindCallback !== null;
  }

  public cancelCapture(): void {
    this.rebindCallback = null;
  }

  public attach(): void {
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  public detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  public poll(buffer: InputFrameBuffer, bindings: KeyBindingMap): void {
    if (!this.enabled) {
      this.newlyPressedCodes.clear();
      return;
    }

    const actions = Object.keys(bindings) as GameAction[];
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const codes = bindings[action];
      for (let j = 0; j < codes.length; j++) {
        const code = codes[j];
        if (this.downCodes.has(code)) {
          buffer.analog[action] = 1;
        }
        if (this.newlyPressedCodes.has(code)) {
          buffer.pressed.add(action);
        }
      }
    }

    this.newlyPressedCodes.clear();
  }
}
