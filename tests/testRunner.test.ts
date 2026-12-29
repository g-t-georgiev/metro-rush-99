import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defaultJobs, MOST_JOBS, parseTestArgs } from '../scripts/test/args';
import { dealOut, findTestFiles, judge, pickFiles, report, runTestFiles, slowestFirst } from '../scripts/test/runner';
import seconds from '../scripts/test/slowest.json';

const slowest = Object.keys(seconds);
const ROOT = resolve(import.meta.dir, '..');
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A folder of its own with these files in it. */
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'metro-runner-'));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}
const file = (body: string) => `import { expect, test } from 'bun:test';\n${body}\n`;
const GOOD = file("test('good', () => expect(1).toBe(1));");
const run = (dir: string, jobs = 2) => runTestFiles(dir, findTestFiles(dir), jobs);

describe('a run', () => {
  test('is fine when every file is, and has run each of them once', async () => {
    const dir = folder({ 'tests/a.test.ts': GOOD, 'tests/aa.test.ts': GOOD, 'tests/sub/a.test.ts': GOOD, 'tests/helper.ts': 'throw new Error("no test file");' });
    const summary = await run(dir);
    expect(summary.ok).toBe(true);
    expect(summary.results.map((r) => r.file).sort()).toEqual(['tests/a.test.ts', 'tests/aa.test.ts', 'tests/sub/a.test.ts']);
    expect(summary.results.map((r) => r.pass)).toEqual([1, 1, 1]);
    expect(report(summary, 3)).toContain('3 pass, 0 fail\n3 of 3 files run');
  }, 30_000);

  test.each([
    ['a failing test', "test('bad', () => expect('the-reason').toBe('other'));", '1 failed'],
    ['a file that throws', "test('ok', () => {}); throw new Error('the-reason');", ''],
    ['a file that ends the process as if all were well', "console.log('the-reason'); test('ok', () => process.exit(0));", 'stopped before its end'],
    ['a process that is killed', "console.log('the-reason'); test('ok', () => { process.kill(process.pid, 'SIGKILL'); });", ''],
    ['a file without tests', "console.log('the-reason', typeof test);", ''],
  ])('fails for %s, and shows what it printed; the others still run', async (_what, body, problem) => {
    const summary = await run(folder({ 'tests/a.test.ts': GOOD, 'tests/b.test.ts': file(body), 'tests/c.test.ts': GOOD }), 1);
    expect(summary.ok).toBe(false);
    expect(summary.results).toHaveLength(3);
    const bad = summary.results.filter((r) => r.problem !== null);
    expect(bad.map((r) => r.file)).toEqual(['tests/b.test.ts']);
    expect(bad[0].problem).toContain(problem);
    const text = report(summary, 3);
    expect(text).toContain('the-reason');
    expect(text).toContain(`  tests/b.test.ts ${bad[0].problem}`);
  }, 30_000);

  test('of nothing is no success, and a file without a result is named', async () => {
    expect((await runTestFiles(ROOT, [], 2)).ok).toBe(false);
    expect(report({ results: [], missing: ['tests/lost.test.ts'], ok: false, sec: 0 }, 1)).toContain('tests/lost.test.ts was never run');
  });
});

describe('what bun printed', () => {
  const end = (tests: number, files = 1) => ` ${tests} pass\n 0 fail\nRan ${tests} tests across ${files} file${files === 1 ? '' : 's'}. [1.00s]\n`;
  test('counts only with a clean end', () => {
    expect(judge(end(3), 0, null)).toEqual({ problem: null, pass: 3, fail: 0, skip: 0 });
    expect(judge(`\x1b[32m 3 pass\x1b[0m\n${end(3)}`, 0, null).problem).toBeNull();
    expect(judge(end(3), 1, null).problem).toContain('exit code 1');
    expect(judge(end(3), null, 'SIGSEGV').problem).toContain('SIGSEGV');
    expect(judge(' 3 pass\n 0 fail\n', 0, null).problem).toBe('stopped before its end');
    expect(judge(end(3, 2), 0, null).problem).toContain('2 files');
    expect(judge(end(0), 0, null).problem).toBe('has no tests');
  });
});

describe('the command', () => {
  test('runs on half the cores, and no more than a few files at once', () => {
    expect([1, 2, 4, 64].map(defaultJobs)).toEqual([1, 1, 2, MOST_JOBS]);
  });

  test('takes a number of jobs and names, and gives any other option to bun', () => {
    expect(parseTestArgs(['--jobs', '5', 'race'])).toMatchObject({ jobs: 5, patterns: ['race'], bunArgs: null });
    expect(parseTestArgs(['--jobs=2'])).toMatchObject({ jobs: 2, patterns: [] });
    expect(parseTestArgs(['-t', 'some name', 'tests/a.test.ts']).bunArgs).toEqual(['-t', 'some name', 'tests/a.test.ts']);
    for (const bad of [['--jobs'], ['--jobs', '0'], ['--jobs=x']]) expect(() => parseTestArgs(bad)).toThrow('--jobs');
  });

  test('finds the files by part of their names, with either slash', () => {
    const files = ['tests/race.test.ts', 'tests/raceGates.test.ts', 'tests/hud.test.ts'];
    expect(pickFiles(files, ['race'])).toEqual(files.slice(0, 2));
    expect(pickFiles(files, ['.\\tests\\hud.test.ts'])).toEqual(['tests/hud.test.ts']);
    expect(pickFiles(files, [])).toEqual(files);
    expect(pickFiles(files, ['nothing'])).toEqual([]);
  });

  test('sees this file, and the files known as slow are there and start first', () => {
    const files = findTestFiles(ROOT);
    expect(files).toContain('tests/testRunner.test.ts');
    for (const slow of slowest) expect([slow, existsSync(join(ROOT, slow))]).toEqual([slow, true]);
    const order = slowestFirst(ROOT, files, slowest);
    expect(order.slice(0, slowest.length)).toEqual(slowest);
    expect([...order].sort()).toEqual(files);
  });

  test('takes a share of the files, but not together with options of bun', () => {
    expect(parseTestArgs(['--part', '2/3']).part).toEqual({ index: 2, count: 3 });
    expect(parseTestArgs(['--part=1/1']).part).toEqual({ index: 1, count: 1 });
    expect(parseTestArgs([]).part).toBeNull();
    for (const bad of ['0/3', '4/3', '2', '1/0', 'x/3', '1/3/5']) expect(() => parseTestArgs(['--part', bad])).toThrow('--part');
    expect(() => parseTestArgs(['--part'])).toThrow('--part');
    expect(parseTestArgs(['--part', '"2/3"']).part).toEqual({ index: 2, count: 3 });
    expect(() => parseTestArgs(['--part', '1/3', '--bail'])).toThrow('--part');
  });

  test('gets the part as CI writes it, through the script in package.json', () => {
    const { exitCode, stdout } = Bun.spawnSync([process.execPath, 'run', 'test', '--part', '1/2', 'tests/carLamps', 'tests/waterAreas'], { cwd: ROOT });
    expect(stdout.toString()).toContain('Part 1 of 2: 1 of 2 files');
    expect(exitCode).toBe(0);
  }, 60_000);

  test('says no with an exit code when nothing matches', () => {
    const { exitCode, stderr } = Bun.spawnSync([process.execPath, 'scripts/runTests.ts', 'no-such-test'], { cwd: ROOT });
    expect(exitCode).toBe(1);
    expect(stderr.toString()).toContain('No test file matches no-such-test');
  });
});

describe('the parts CI runs side by side', () => {
  const files = [...findTestFiles(ROOT), 'tests/brandNew.test.ts', 'tests/anotherNew.test.ts'];

  test('hold every file once between them, new ones too', () => {
    for (const count of [1, 2, 3, 7]) {
      const parts = dealOut(files, count, seconds);
      expect(parts.length).toBe(count);
      expect(parts.flat().sort()).toEqual([...files].sort());
    }
  });

  test('are the same on every machine, whatever order the files are found in', () => {
    expect(dealOut([...files].reverse(), 3, seconds)).toEqual(dealOut(files, 3, seconds));
  });

  test('take about equally long', () => {
    const known: Record<string, number> = seconds;
    const sums = dealOut(files, 3, seconds).map((part) => part.reduce((sum, f) => sum + (known[f] ?? 1.5), 0));
    expect(Math.max(...sums) - Math.min(...sums)).toBeLessThan(5);
  });

  test('are all run, and the check that merging needs waits for them and for the build', () => {
    const { jobs } = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
      jobs: Record<string, { name: string; if?: string; needs?: string[]; strategy?: { matrix: { part: number[] } }; steps: { run?: string }[] }>;
    };
    const { part } = jobs.tests.strategy!.matrix;
    expect(part).toEqual(part.map((_, i) => i + 1));
    expect(jobs.tests.steps.some((s) => s.run === 'bun run test --part ${{ matrix.part }}/${{ strategy.job-total }}')).toBe(true);
    const required = Object.values(jobs).filter((j) => j.name === 'Type check, test & build');
    expect(required.map((j) => [j.if, [...j.needs!].sort()])).toEqual([['always()', ['check', 'tests']]]);
  });
});
