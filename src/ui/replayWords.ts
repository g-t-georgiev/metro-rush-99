import type { ReplayFileFault } from '../game/replays/replayFile';
import type { KeepResult } from '../game/replays/ReplayShelf';
import type { ShareResult } from '../game/replays/shareReplay';
import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';

export const FILE_WORDS: Readonly<Record<ReplayFileFault, string>> = {
  'not-a-replay': 'That is not a replay of this game.',
  newer: 'That replay is from a newer version of the game. Update the game first.',
  'too-big': 'That file is too big to be a replay.',
  broken: 'That replay is damaged. Ask for the file again.',
};

export const KEEP_WORDS: Readonly<Record<KeepResult, string>> = {
  kept: 'Kept. You find it in the menu under Events, Replays.',
  full: `You already keep ${REPLAY_RULES.kept} replays. Delete one in the menu under Events, Replays.`,
  failed: 'Not kept: this device has no room left, or the browser does not let the game store anything, as in a private window. Share saves it as a file.',
};

export const SHARE_WORDS: Readonly<Record<ShareResult, string>> = {
  shared: '',
  cancelled: '',
  saved: 'Saved as a file in your downloads.',
  failed: 'That did not work. Try again.',
};
