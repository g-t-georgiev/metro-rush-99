type EndingNode = Pick<AudioScheduledSourceNode, 'onended'>;
type WiredNode = Pick<AudioNode, 'disconnect'>;

/**
 * Takes `nodes` out of the mixer once every one of `sources` has ended.
 * Without that a finished sound stays wired in and is mixed as silence until
 * the browser happens to tidy up its memory: within a minute thousands of
 * them, more than a phone can mix in time, and all sound breaks up.
 */
export function unwireWhenOver(sources: readonly EndingNode[], nodes: readonly WiredNode[]): void {
  let left = sources.length;
  for (const source of sources) {
    source.onended = () => {
      source.onended = null;
      if (--left === 0) for (const node of nodes) node.disconnect();
    };
  }
}

export interface RestRules {
  /** At this level or less it is silent. */
  silentBelow: number;
  /** Silent for so long, it is unplugged, s. */
  restSec: number;
}

/**
 * The plug of something that runs all the time and is mostly silent. A mixer
 * works on a silent sound as hard as on a loud one, but not on one that leads
 * nowhere: so it is unplugged once it has faded out, and plugged in again
 * before it is heard.
 */
export class Plug {
  private plugged = true;
  private silentSince: number | null = null;

  constructor(
    private readonly from: Pick<AudioNode, 'connect' | 'disconnect'>,
    private readonly to: AudioNode,
    private readonly rules: Readonly<RestRules>,
  ) {}

  /** Call with each new level, at `now` on the audio clock. */
  public level(level: number, now: number): void {
    if (level > this.rules.silentBelow) {
      this.silentSince = null;
      this.plugIn();
      return;
    }
    this.silentSince ??= now;
    if (!this.plugged || now - this.silentSince < this.rules.restSec) return;
    this.from.disconnect(this.to);
    this.plugged = false;
  }

  /** A sound only ends while it is worked on, so plug it in before stopping it. */
  public plugIn(): void {
    if (this.plugged) return;
    this.from.connect(this.to);
    this.plugged = true;
  }
}
