// Run with `node --test <skill dir>/scripts/history.test.mjs`. Builds a throwaway repo and home with a T3 Code database and
// Claude Code and Codex session files, plants runs of each kind, and checks what the scan reports.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { clean, dedupe, family, overlaps, parseArgs, print, scan, stress, unwrap } from './history.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const at = second => new Date(NOW - 3600_000 + second * 1000).toISOString();
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const lines = rows => `${rows.map(row => JSON.stringify(row)).join('\n')}\n`;
const slug = path => path.replace(/[^a-zA-Z0-9]/g, '-');

function database(path, projects, threads, items) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // The columns the scan reads, as T3 Code's migrations 005 and 055 create them.
  db.exec(`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, type TEXT NOT NULL,
      status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);`);
  for (const [id, root] of projects) db.prepare('INSERT INTO projection_projects VALUES (?, ?)').run(id, root);
  for (const [id, project, worktreePath] of threads) db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?)').run(id, project, JSON.stringify({ worktreePath }));
  items.forEach(([thread, input, start, end, extra = {}], index) => db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
    .run(`item-${index}`, thread, 'command_execution', 'completed', at(end), JSON.stringify({ input, startedAt: at(start), completedAt: at(end), exitCode: 0, ...extra })));
  db.close();
}

async function withHome(check) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'compute-wins-')));
  try {
    const repo = join(top, 'app');
    mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    await check(top, repo, parseArgs(['--cwd', repo, '--t3-home', join(top, 't3'), '--claude-home', join(top, 'claude'), '--codex-home', join(top, 'codex')], {}));
  } finally { rmSync(top, { recursive: true, force: true }); }
}
const cost = (result, name) => result.cost.find(row => row.family === name);

test('T3 Code, Claude Code, and Codex runs are read once each, for this codebase only', () => withHome(async (top, repo, args) => {
  const gone = join(top, 'worktrees/app/old-branch');
  const db = join(args.t3Home, 'userdata/statev2.sqlite');
  database(db, [['p1', repo], ['p2', join(top, 'app-two')]], [['t1', 'p1', null], ['t2', 'p1', gone], ['t3', 'p2', null]], [
    ['t1', "/bin/zsh -lc 'pnpm run test'", 0, 100],
    ['t2', 'pnpm run test', 50, 150, { exitCode: 137 }],
    ['t3', 'pnpm run build', 0, 500],
  ]);
  const claude = (cwd, id, command, start, end, content = 'ok') => [
    { type: 'assistant', cwd, sessionId: 's1', timestamp: at(start), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } },
    { type: 'user', cwd, sessionId: 's1', timestamp: at(end), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } },
  ];
  put(join(args.claudeHome, 'projects', slug(repo), 's1.jsonl'), lines([
    ...claude(repo, 'a', 'pnpm run test', 1, 100),
    ...claude(repo, 'b', 'npx tsc --noEmit', 200, 230, 'Exit code 134\nFATAL ERROR: JavaScript heap out of memory'),
  ]) + '{"cut');
  put(join(args.claudeHome, 'projects', slug(gone), 's2.jsonl'), lines(claude(gone, 'c', 'cargo build', 300, 360)));
  put(join(args.claudeHome, 'projects', slug(join(top, 'app-two')), 's3.jsonl'), lines(claude(join(top, 'app-two'), 'd', 'make all', 0, 900)));
  const codex = (type, payload, second) => ({ timestamp: at(second), type, payload });
  put(join(args.codexHome, 'sessions/2026/12/01/rollout-x.jsonl'), lines([
    codex('session_meta', { id: 'c1', cwd: repo }, 400),
    codex('response_item', { type: 'function_call', name: 'exec_command', call_id: '1', arguments: JSON.stringify({ cmd: 'swift build' }) }, 400),
    codex('response_item', { type: 'function_call_output', call_id: '1', output: 'Wall time: 10 seconds\nProcess running with session ID 7\nOutput:\n' }, 410),
    codex('response_item', { type: 'function_call', name: 'write_stdin', call_id: '2', arguments: JSON.stringify({ session_id: 7 }) }, 411),
    codex('response_item', { type: 'function_call_output', call_id: '2', output: 'Process exited with code 1\nOutput:\nfailed' }, 520),
    codex('response_item', { type: 'custom_tool_call', name: 'exec', call_id: '3', input: 'x' }, 530),
  ]));
  put(join(args.codexHome, 'sessions/2026/12/01/rollout-y.jsonl'), lines([
    codex('session_meta', { id: 'c2', cwd: `${repo}-two` }, 0),
    codex('response_item', { type: 'function_call', name: 'exec_command', call_id: '1', arguments: JSON.stringify({ cmd: 'go test' }) }, 0),
  ]));
  const before = createHash('sha256').update(readFileSync(db)).digest('hex');
  // Session files are chosen by when they last changed, so scan with the clock of the planted runs.
  const result = await scan(args, NOW);

  assert.equal(result.commands, 5);
  assert.equal(cost(result, 'pnpm run test').runs, 2);
  assert.equal(cost(result, 'cargo build').runs, 1);
  assert.equal(cost(result, 'pnpm run build'), undefined);
  assert.equal(cost(result, 'make all'), undefined);
  assert.equal(cost(result, 'go test'), undefined);
  assert.equal(cost(result, 'swift build').maxSeconds, 120);
  assert.equal(cost(result, 'swift build').failed, 1);
  assert.equal(result.unparsed, 1);
  assert.deepEqual(result.stressed.map(row => row.kind).sort(), ['killed', 'out of memory']);
  assert.equal(result.overlap.peak, 2);
  assert.equal(result.overlap.sharedMinutes, 0.8);
  assert.deepEqual(result.overlap.together, [{ kinds: 'pnpm run test + pnpm run test', minutes: 0.8 }]);
  assert.equal(createHash('sha256').update(readFileSync(db)).digest('hex'), before);
  assert.match(print(result), /pnpm run test: 3\.3 min/);
}));

test('missing or unreadable history is reported, never silent', () => withHome(async (top, repo, args) => {
  put(join(args.t3Home, 'userdata/statev2.sqlite'), 'not a database, but long enough to be read as one'.repeat(20));
  const result = await scan(args, NOW);
  assert.equal(result.commands, 0);
  assert.equal(result.notScanned.length, 1);
  assert.match(print(result), /NOT SCANNED\n {2}\S*statev2\.sqlite: /);
}));

test('runs older than the window are left out', () => withHome(async (top, repo, args) => {
  const old = -40 * 24 * 3600;
  database(join(args.t3Home, 'userdata/statev2.sqlite'), [['p1', repo]], [['t1', 'p1', null]], [['t1', 'make all', old, old + 60], ['t1', 'make lint', 0, 60]]);
  assert.deepEqual((await scan(args, NOW)).cost.map(row => row.family), ['make lint']);
}));

test('commands group by what they do', () => {
  const cases = {
    'cd /x && CI=1 pnpm run test -- --watch=false': 'pnpm run test',
    'timeout -k 10 300 npx vitest run src/a.test.ts': 'npx vitest',
    "bash -lc 'cargo test --release'": 'cargo test',
    'xcodebuild -scheme App -destination "x" test': 'xcodebuild test',
    'git status --short': 'git',
    'node scripts/build.mjs': 'node',
    'cd /x': 'cd',
  };
  for (const [command, expected] of Object.entries(cases)) assert.equal(family(command), expected, command);
  assert.equal(unwrap(`/bin/zsh -lc 'echo '\\''hi'\\'''`), "echo 'hi'");
});

test('text about running out of memory is not a run that did', () => {
  const event = (command, output, exitCode = 0) => ({ command, family: family(command), output, exitCode });
  assert.equal(stress(event('cat build.log', 'JavaScript heap out of memory')), null);
  assert.equal(stress(event('pnpm run build', 'JavaScript heap out of memory')).kind, 'out of memory');
  assert.equal(stress(event('git gc', '', 137)).kind, 'killed');
  assert.equal(stress(event('pnpm run build', 'done')), null);
});

test('waiting and background runs are not counted as overlapping work', () => {
  const event = (command, start, end, background = false) => ({ command, family: family(command), start: start * 1000, end: end * 1000, background });
  assert.equal(overlaps([event('sleep 100', 0, 100), event('make all', 0, 100), event('pnpm dev', 0, 100, true)]).peak, 1);
  assert.equal(overlaps([event('make all', 0, 50), event('make lint', 50, 100)]).peak, 1);
});

test('one T3 Code run hides one session-file run, not every later one', () => {
  const event = start => ({ command: 'make', start });
  assert.equal(dedupe([event(0)], [event(1000), event(2000)]).length, 2);
});

test('secrets and control characters never reach the report', () => {
  const text = clean('API_KEY=abc123 curl -H "Authorization: Bearer abcdefghijkl" https://me:hunter2@x.dev ghp_abcdefghijkl --token zzz\u001b[31m', 500);
  for (const secret of ['abc123', 'abcdefghijkl', 'hunter2', 'zzz', '\u001b']) assert.ok(!text.includes(secret), secret);
});

test('a bad argument is refused', () => {
  assert.throws(() => parseArgs(['--days', '0']), /--days/);
  assert.throws(() => parseArgs(['--nope', 'x']), /Unknown argument/);
});
