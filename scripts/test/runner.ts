import { type ChildProcess, spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** How one test file went. */
export interface FileResult {
  file: string;
  /** Why it failed; null when all is well. */
  problem: string | null;
  pass: number;
  fail: number;
  skip: number;
  sec: number;
  output: string;
}

export interface RunSummary {
  results: FileResult[];
  /** Files that were found but have no result: always a failure. */
  missing: string[];
  ok: boolean;
  sec: number;
}

/** A file that takes longer than this hangs. */
const FILE_LIMIT_SEC = 600;

/** What `bun test` itself takes for a test file. */
const TEST_FILE = /(\.|_)(test|spec)\.[cm]?[jt]sx?$/;

/** Every test file under `dir`, as paths from `root` with forward slashes. */
export function findTestFiles(root: string, dir = 'tests'): string[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .map((name) => `${dir}/${name.replaceAll('\\', '/')}`)
    .filter((file) => TEST_FILE.test(file) && !file.includes('node_modules/'))
    .sort();
}

/** The files with one of `patterns` in their path; all of them without a pattern. */
export function pickFiles(files: readonly string[], patterns: readonly string[]): string[] {
  const wanted = patterns.map((p) => p.replaceAll('\\', '/').replace(/^\.\//, ''));
  return wanted.length === 0 ? [...files] : files.filter((file) => wanted.some((p) => file.includes(p)));
}

/** Those known to be slow first, slowest at the front, then the biggest: a slow one started last would keep everyone waiting. */
export function slowestFirst(root: string, files: readonly string[], slowest: readonly string[]): string[] {
  const place = (file: string) => (slowest.includes(file) ? slowest.indexOf(file) : slowest.length);
  const bytes = new Map(files.map((file) => [file, statSync(join(root, file)).size]));
  return [...files].sort((a, b) => place(a) - place(b) || bytes.get(b)! - bytes.get(a)!);
}

/** About what a file that is not on the list of slow ones takes, s. */
const OTHER_SEC = 1.5;

/** Deals the files out so that each of `count` shares takes about equally long: the slowest first, each to the share with the least so far. */
export function dealOut(files: readonly string[], count: number, seconds: Readonly<Record<string, number>>): string[][] {
  const sec = (file: string) => seconds[file] ?? OTHER_SEC;
  const parts = Array.from({ length: count }, () => ({ files: [] as string[], sec: 0 }));
  for (const file of [...files].sort((a, b) => sec(b) - sec(a) || (a < b ? -1 : 1))) {
    const least = parts.reduce((a, b) => (b.sec < a.sec ? b : a));
    least.files.push(file);
    least.sec += sec(file);
  }
  return parts.map((p) => p.files);
}

/** Reads what `bun test` printed about its one file. Nothing counts as passed unless bun says that it ran the file to its end. */
export function judge(output: string, exitCode: number | null, signal: string | null): Pick<FileResult, 'problem' | 'pass' | 'fail' | 'skip'> {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const count = (what: string) => Number(text.match(new RegExp(`^\\s*(\\d+) ${what}\\s*$`, 'm'))?.[1] ?? 0);
  const [pass, fail, skip] = [count('pass'), count('fail'), count('skip') + count('todo')];
  const ran = text.match(/^Ran (\d+) tests? across (\d+) files?\./m);
  const problem = signal
    ? `was killed (${signal})`
    : fail > 0
      ? `${fail} failed`
      : exitCode !== 0
        ? `ended with exit code ${exitCode}`
        : !ran
          ? 'stopped before its end'
          : ran[2] !== '1'
            ? `ran ${ran[2]} files instead of one`
            : Number(ran[1]) === 0
              ? 'has no tests'
              : null;
  return { problem, pass, fail, skip };
}

function runFile(root: string, file: string, running: Set<ChildProcess>): Promise<FileResult> {
  const from = performance.now();
  return new Promise((done, failed) => {
    // With "./" it is this very file; without, bun takes it as part of a name.
    const child = spawn(process.execPath, ['test', `./${file}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: FILE_LIMIT_SEC * 1000, killSignal: 'SIGKILL' });
    running.add(child);
    const printed: Buffer[] = [];
    child.stdout.on('data', (part: Buffer) => printed.push(part));
    child.stderr.on('data', (part: Buffer) => printed.push(part));
    child.on('error', (e) => {
      running.delete(child);
      failed(e);
    });
    // Not "exit": what it printed last may still be on its way then.
    child.on('close', (exitCode, signal) => {
      running.delete(child);
      const output = Buffer.concat(printed).toString();
      done({ file, ...judge(output, exitCode, signal), sec: (performance.now() - from) / 1000, output });
    });
  });
}

/** Runs each file in a process of its own, `jobs` at a time, in the order given. */
export async function runTestFiles(root: string, files: readonly string[], jobs: number, onDone: (result: FileResult, done: number) => void = () => {}): Promise<RunSummary> {
  const from = performance.now();
  const queue = [...files];
  const results: FileResult[] = [];
  const running = new Set<ChildProcess>();
  const stop = () => {
    for (const child of running) child.kill();
    process.exit(1);
  };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  const worker = async () => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const name = file;
      const result = await runFile(root, name, running).catch((e: unknown): FileResult => ({ file: name, problem: `could not be run: ${e}`, pass: 0, fail: 0, skip: 0, sec: 0, output: '' }));
      results.push(result);
      onDone(result, results.length);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, files.length)) }, worker));
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop);
  }
  const ran = new Set(results.map((r) => r.file));
  const missing = files.filter((file) => !ran.has(file));
  return { results, missing, ok: files.length > 0 && missing.length === 0 && results.length === files.length && results.every((r) => r.problem === null), sec: (performance.now() - from) / 1000 };
}

/** The end of the report: what failed with all it printed, the slowest files, the totals. */
export function report({ results, missing, sec }: RunSummary, found: number): string {
  const failed = results.filter((r) => r.problem !== null);
  const sum = (of: (r: FileResult) => number) => results.reduce((n, r) => n + of(r), 0);
  const slowest = [...results].sort((a, b) => b.sec - a.sec).slice(0, 10);
  const skipped = sum((r) => r.skip);
  return [
    ...failed.map((r) => `\n===== ${r.file} ${r.problem} =====\n${r.output.trimEnd()}`),
    '\nSlowest files:',
    ...slowest.map((r) => `  ${r.sec.toFixed(1).padStart(6)} s  ${r.file}`),
    ...(failed.length + missing.length > 0 ? ['\nFailed:', ...failed.map((r) => `  ${r.file} ${r.problem}`), ...missing.map((file) => `  ${file} was never run`)] : []),
    `\n${sum((r) => r.pass)} pass, ${sum((r) => r.fail)} fail${skipped > 0 ? `, ${skipped} skipped` : ''}`,
    `${results.length} of ${found} files run in ${sec.toFixed(0)} s`,
  ].join('\n');
}
