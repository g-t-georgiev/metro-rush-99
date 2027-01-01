import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseTestArgs, TEST_USAGE } from './test/args';
import { dealOut, findTestFiles, pickFiles, report, runTestFiles, slowestFirst } from './test/runner';
// Seconds each slow file takes on GitHub. Only the order they start in, and which part of the run they are in, go by it.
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
  const picked = pickFiles(findTestFiles(root), opts.patterns);
  const files = opts.part ? dealOut(picked, opts.part.count, slowest)[opts.part.index - 1] : picked;
  if (files.length === 0) {
    console.error(`No test file ${opts.patterns.length > 0 ? `matches ${opts.patterns.join(', ')}` : 'found'}.`);
    return 1;
  }
  if (opts.part) console.log(`Part ${opts.part.index} of ${opts.part.count}: ${files.length} of ${picked.length} files`);
  console.log(`${files.length} test files, ${Math.min(opts.jobs, files.length)} at a time`);
  const summary = await runTestFiles(root, slowestFirst(root, files, Object.keys(slowest)), opts.jobs, (r, done) =>
    console.log(`${String(done).padStart(String(files.length).length)}/${files.length} ${r.problem === null ? 'ok  ' : 'FAIL'} ${r.file} (${r.problem ?? `${r.pass} pass`}, ${r.sec.toFixed(1)} s)`),
  );
  console.log(report(summary, files.length));
  return summary.ok ? 0 : 1;
}

process.exit(await main());
