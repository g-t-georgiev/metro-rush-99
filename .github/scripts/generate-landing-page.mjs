#!/usr/bin/env node
// Renders the branch-preview landing page from branches.json.
// Usage: node generate-landing-page.mjs <branches.json> <index.html>
// Env: REPO ("owner/name")
import fs from 'node:fs';

const [, , inFile = '_site/branches.json', outFile = '_site/index.html'] = process.argv;
const { generatedAt, branches } = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const repo = process.env.REPO || '';
// By name: the repository's default branch is dev, which is not the release.
const TAGS = new Map([['main', 'release'], ['dev', 'integration']]);
const PINNED = [...TAGS.keys()];
const FAVICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0f172a"/><path d="M12 46 22 18h8l-4 12h12l4-12h8L40 46h-8l4-11H24l-4 11z" fill="#f59e0b"/></svg>';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const sorted = [...branches].sort((a, b) => {
  const pa = PINNED.indexOf(a.name);
  const pb = PINNED.indexOf(b.name);
  if (pa !== pb) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
  return b.committedAt.localeCompare(a.committedAt);
});

const row = (b) => {
  const ok = b.status === 'ok';
  const tag = TAGS.has(b.name) ? `<span class="tag">${TAGS.get(b.name)}</span>` : '';
  const commitUrl = repo ? `https://github.com/${repo}/commit/${b.sha}` : '';
  const branchUrl = repo ? `https://github.com/${repo}/tree/${encodeURIComponent(b.name).replace(/%2F/g, '/')}` : '';
  const title = ok
    ? `<a class="play" href="${esc(b.path)}">${esc(b.name)}</a>`
    : `<span class="play broken" title="Build failed for this commit">${esc(b.name)}</span>`;
  return `
      <li class="card${ok ? '' : ' is-broken'}" data-name="${esc(b.name.toLowerCase())}">
        <div class="head">
          ${title}${tag}
          ${ok ? `<a class="btn" href="${esc(b.path)}">Play &#9654;</a>` : '<span class="btn off">Build failed</span>'}
        </div>
        <p class="msg">${esc(b.subject)}</p>
        <div class="meta">
          ${commitUrl ? `<a class="hash" href="${commitUrl}">${esc(b.shortSha)}</a>` : `<span class="hash">${esc(b.shortSha)}</span>`}
          <span>${esc(b.author)}</span>
          <time datetime="${esc(b.committedAt)}" title="${esc(b.committedAt)}">${esc(b.committedAt.replace('T', ' ').slice(0, 16))} UTC</time>
          ${branchUrl ? `<a href="${branchUrl}">source</a>` : ''}
        </div>
      </li>`;
};

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Metro Rush 99 · Branch builds</title>
  <meta name="description" content="Playable builds of every active Metro Rush 99 branch." />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(FAVICON)}" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;700&family=JetBrains+Mono:wght@500&family=Plus+Jakarta+Sans:wght@400;600&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #020617; --panel: #0f172a; --line: #1e293b; --text: #e2e8f0; --muted: #94a3b8;
      --accent: #f59e0b; --accent-ink: #0f172a; --bad: #f87171;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 "Plus Jakarta Sans", system-ui, sans-serif; }
    main { max-width: 880px; margin: 0 auto; padding: 40px 16px 64px; }
    h1 { font: italic 700 clamp(28px, 6vw, 44px)/1.05 "Chakra Petch", sans-serif; margin: 0; letter-spacing: .5px; }
    h1 span { color: var(--accent); }
    .sub { color: var(--muted); margin: 8px 0 24px; }
    input { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--text); font: inherit; }
    input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
    ul { list-style: none; padding: 0; margin: 20px 0 0; display: grid; gap: 12px; }
    .card { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--accent); border-radius: 10px; padding: 14px 16px; }
    .card.is-broken { border-left-color: var(--bad); }
    .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .play { font: 700 17px "Chakra Petch", sans-serif; color: var(--text); text-decoration: none; word-break: break-all; }
    a.play:hover { color: var(--accent); }
    .broken { color: var(--muted); }
    .tag { font: 500 11px "JetBrains Mono", monospace; text-transform: uppercase; color: var(--accent); border: 1px solid currentColor; border-radius: 4px; padding: 1px 6px; }
    .btn { margin-left: auto; font: 700 13px "Chakra Petch", sans-serif; background: var(--accent); color: var(--accent-ink); padding: 6px 12px; border-radius: 6px; text-decoration: none; white-space: nowrap; }
    .btn.off { background: transparent; color: var(--bad); border: 1px solid var(--bad); }
    .msg { margin: 6px 0 8px; overflow-wrap: anywhere; }
    .meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--muted); font-size: 13px; }
    .meta a { color: var(--muted); }
    .hash { font-family: "JetBrains Mono", monospace; color: var(--accent) !important; }
    footer { margin-top: 32px; color: var(--muted); font-size: 12px; }
    .empty { color: var(--muted); }
  </style>
</head>
<body>
  <main>
    <h1>METRO RUSH <span>99</span></h1>
    <p class="sub">Playable build of every active branch. Pick one to drive it.</p>
    <input id="q" type="search" placeholder="Filter branches…" aria-label="Filter branches" />
    <ul id="list">${sorted.map(row).join('')}
    </ul>
    <p class="empty" id="empty" hidden>No branches match.</p>
    <footer>${sorted.length} branch${sorted.length === 1 ? '' : 'es'} · site built <time datetime="${esc(generatedAt)}">${esc(generatedAt)}</time>${repo ? ` · <a href="https://github.com/${esc(repo)}" style="color:inherit">${esc(repo)}</a>` : ''}</footer>
  </main>
  <script>
    (function () {
      var rtf = window.Intl && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
      var units = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
      document.querySelectorAll('time[datetime]').forEach(function (el) {
        var d = new Date(el.getAttribute('datetime'));
        if (isNaN(d)) return;
        var abs = d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        el.title = abs;
        var diff = d.getTime() - Date.now(), rel = abs;
        if (rtf) {
          rel = rtf.format(0, 'minute');
          for (var i = 0; i < units.length; i++) {
            if (Math.abs(diff) >= units[i][1]) { rel = rtf.format(Math.round(diff / units[i][1]), units[i][0]); break; }
          }
        }
        el.textContent = rel + ' · ' + abs;
      });
      var q = document.getElementById('q'), cards = document.querySelectorAll('.card'), empty = document.getElementById('empty');
      q.addEventListener('input', function () {
        var term = q.value.trim().toLowerCase(), shown = 0;
        cards.forEach(function (c) { var hit = c.dataset.name.indexOf(term) !== -1; c.hidden = !hit; if (hit) shown++; });
        empty.hidden = shown !== 0;
      });
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(outFile, html);
console.log(`Wrote ${outFile} with ${sorted.length} branches.`);
