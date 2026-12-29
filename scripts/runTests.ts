import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseTestArgs, TEST_USAGE } from './test/args';
import { findTestFiles, pickFiles, report, runTestFiles, slowestFirst } from './test/runner';
// Only the order they start in: from the list of slowest files a run prints.
import slowest from './test/slowest.json';

/** `bun run test`: see `TEST_USAGE`. */
async function main(): Promise<number> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const opts = parseTestArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(TEST_USAGE);
    return 0;
  }
  if (opts.bunArgs) {
    const named = opts.bunArgs.some((arg) => arg.includes('tests/') || arg.includes('tests\\'));
    return spawnSync(process.execPath, ['test', ...opts.bunArgs, ...(named ? [] : ['tests'])], { cwd: root, stdio: 'inherit' }).status ?? 1;
  }
  const files = pickFiles(findTestFiles(root), opts.patterns);
  if (files.length === 0) {
    console.error(`No test file ${opts.patterns.length > 0 ? `matches ${opts.patterns.join(', ')}` : 'found'}.`);
    return 1;
  }
  console.log(`${files.length} test files, ${Math.min(opts.jobs, files.length)} at a time`);
  const summary = await runTestFiles(root, slowestFirst(root, files, slowest), opts.jobs, (r, done) =>
    console.log(`${String(done).padStart(String(files.length).length)}/${files.length} ${r.problem === null ? 'ok  ' : 'FAIL'} ${r.file} (${r.problem ?? `${r.pass} pass`}, ${r.sec.toFixed(1)} s)`),
  );
  console.log(report(summary, files.length));
  return summary.ok ? 0 : 1;
}

process.exit(await main());
