import { availableParallelism } from 'node:os';

/** `bun run test`: every test file, several at a time. */
export interface TestOptions {
  /** How many files run at the same time. */
  jobs: number;
  /** Run only files with one of these in their path; none: all of them. */
  patterns: string[];
  /** Run only this share of the files: the `index`th (from 1) of `count`. */
  part: { index: number; count: number } | null;
  /** Options for `bun test` itself (-t, --watch, ...): then it runs alone, in one process. */
  bunArgs: string[] | null;
  help: boolean;
}

/** More than this at once slows single tests so much on an everyday computer that they run into their time limits. */
export const MOST_JOBS = 3;

/**
 * Half of what the system calls cores: they are mostly two threads of one real core. On GitHub's machines (4) three
 * files at once took each test twice as long, some past their time limits.
 */
export const defaultJobs = (cores = availableParallelism()): number => Math.min(MOST_JOBS, Math.max(1, Math.floor(cores / 2)));

export const TEST_USAGE = `bun run test [options] [files]

Runs every test file in tests/, each in a process of its own, several at a time.
Name files, or parts of their names, to run only those.

  --jobs N   files at the same time (default: half the cores, at most ${MOST_JOBS})
  --part I/N only the Ith of N shares that take about equally long (for CI)
  --help     this text

With any other option (-t "name", --watch, ...) it is plain "bun test".
`;

export function parseTestArgs(given: string[]): TestOptions {
  // On Windows `bun run` passes on what has a slash in it with the quotes it put round it.
  const argv = given.map((arg) => arg.replace(/^"(.*)"$/, '$1'));
  const opts: TestOptions = { jobs: defaultJobs(), patterns: [], part: null, bunArgs: null, help: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--jobs' || arg.startsWith('--jobs=')) {
      const text = arg === '--jobs' ? argv[++i] : arg.slice('--jobs='.length);
      const jobs = Number(text);
      if (!text || !Number.isInteger(jobs) || jobs < 1) throw new Error(`--jobs needs a whole number from 1 up, not "${text ?? ''}"`);
      opts.jobs = jobs;
    } else if (arg === '--part' || arg.startsWith('--part=')) {
      const text = arg === '--part' ? argv[++i] : arg.slice('--part='.length);
      const [index, count] = (/^(\d+)\/(\d+)$/.exec(text ?? '') ?? []).slice(1).map(Number);
      if (!index || index > count) throw new Error(`--part needs something like 1/3, not "${text ?? ''}"`);
      opts.part = { index, count };
    } else rest.push(arg);
  }
  if (rest.some((arg) => arg.startsWith('-'))) {
    if (opts.part) throw new Error('--part does not go with options of bun itself: they run every file');
    opts.bunArgs = rest;
  } else opts.patterns = rest;
  return opts;
}
