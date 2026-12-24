#!/usr/bin/env node
// Builds the web client of every remote branch into <site>/b/<slug>/ and
// writes <site>/branches.json describing each one. A branch that fails to
// build is still listed (status "failed") so one broken branch never blocks
// the rest of the site from deploying.
//
// Env:
//   BASE_PATH  Pages base path, e.g. "/metro-rush-99" (empty for a root site)
//   SITE_DIR   output directory (default "_site")
//   WORK_DIR   scratch directory for worktrees (default "$RUNNER_TEMP/branch-previews")
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SITE_DIR = path.resolve(process.env.SITE_DIR || '_site');
const WORK_DIR = path.resolve(
  process.env.WORK_DIR || path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'branch-previews'),
);
const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '');
const SKIP = new Set(['HEAD', 'gh-pages']);
/** Built as players get it. Every other branch is for play-tests and keeps the menu's test tools. */
const RELEASE_BRANCH = 'main';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function run(cmd, args, cwd, env = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  return res.status === 0;
}

export function slugify(branch) {
  return branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'branch';
}

function listBranches() {
  git('fetch', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  const SEP = '\x1f';
  const out = git(
    'for-each-ref',
    '--sort=-committerdate',
    `--format=%(refname:lstrip=3)${SEP}%(objectname)${SEP}%(objectname:short=7)${SEP}%(committerdate:iso-strict)${SEP}%(authorname)${SEP}%(contents:subject)`,
    'refs/remotes/origin',
  );
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, sha, shortSha, committedAt, author, subject] = line.split(SEP);
      return { name, sha, shortSha, committedAt, author, subject };
    })
    .filter((b) => !SKIP.has(b.name));
}

function main() {
  fs.rmSync(SITE_DIR, { recursive: true, force: true });
  fs.rmSync(WORK_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(SITE_DIR, 'b'), { recursive: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.writeFileSync(path.join(SITE_DIR, '.nojekyll'), '');

  const used = new Set();
  const results = [];

  for (const branch of listBranches()) {
    let slug = slugify(branch.name);
    for (let i = 2; used.has(slug); i++) slug = `${slugify(branch.name)}-${i}`;
    used.add(slug);

    const wt = path.join(WORK_DIR, slug);
    const outDir = path.join(SITE_DIR, 'b', slug);
    console.log(`::group::Build ${branch.name} -> b/${slug}/`);
    const ok =
      run('git', ['worktree', 'add', '--detach', wt, branch.sha]) &&
      // Not frozen: older branches may carry a stale lockfile and should still preview.
      run('bun', ['install'], wt) &&
      run(
        'bunx',
        ['vite', 'build', '--base', `${BASE_PATH}/b/${slug}/`, '--outDir', outDir, '--emptyOutDir'],
        wt,
        { VITE_DEV_TOOLS: branch.name === RELEASE_BRANCH ? '' : '1' },
      ) &&
      fs.existsSync(path.join(outDir, 'index.html'));
    console.log('::endgroup::');
    if (!ok) {
      console.log(`::warning::Preview build failed for branch "${branch.name}"`);
      fs.rmSync(outDir, { recursive: true, force: true });
    }

    results.push({ ...branch, slug, path: `b/${slug}/`, status: ok ? 'ok' : 'failed' });
    spawnSync('git', ['worktree', 'remove', '--force', wt], { stdio: 'ignore' });
  }

  fs.writeFileSync(
    path.join(SITE_DIR, 'branches.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), branches: results }, null, 2),
  );
  const failed = results.filter((r) => r.status !== 'ok').length;
  console.log(`Built ${results.length - failed}/${results.length} branch previews.`);
}

main();
