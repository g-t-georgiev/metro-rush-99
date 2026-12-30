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
