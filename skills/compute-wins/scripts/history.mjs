#!/usr/bin/env node
// Lists the shell commands that agents ran in this codebase, from T3 Code's database and the session files that Claude
// Code and Codex keep. Groups them by what they cost: time, kills, runs that overlapped, and repeats. It opens
// everything read-only. It matches words, so a stress row is a candidate, not a finding. SKILL.md says what to do next.
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const DEFAULT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HEAVY_MS = 10 * 1000;
const SAME_RUN_MS = 5 * 1000;
const OUTPUT_TAIL_CHARS = 8000;
const COMMAND_CHARS = 160;
const EXCERPT_CHARS = 160;
const REPEAT_MIN = 3;
const ROWS = 20;
const MAX_DEPTH = 8;
const EXIT_KILLED = 137;
const EXIT_TIMEOUT = 124;
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx', 'pnpx', 'vp', 'uv', 'poetry', 'cargo', 'swift', 'go', 'docker', 'make', 'turbo', 'nx']);
const PASS_THROUGH = new Set(['run', 'exec', 'dlx', 'x', 'compose']);
const WRAPPERS = new Set(['time', 'nohup', 'nice', 'sudo', 'env', 'command', 'exec', 'caffeinate', 'then', 'do', 'else']);
const SETUP = new Set(['cd', 'export', 'set', 'source', '.', 'echo', 'printf', 'mkdir', 'pwd', 'true', 'unset', 'trap', 'ulimit', 'pushd', 'popd', 'for', 'while', 'if', 'fi', 'done', '[', 'test']);
// Commands that show text. Words such as "out of memory" in their output describe a file, not this run.
const VIEWERS = new Set(['cat', 'rg', 'grep', 'sed', 'awk', 'head', 'tail', 'less', 'ls', 'find', 'jq', 'git', 'gh', 'diff', 'nl', 'wc', 'curl', 'sqlite3']);
// Time spent here is waiting, not computing.
const WAITS = new Set(['sleep', 'gh', 'wait', 'curl', 'ssh', 'tail']);
const SIGNALS = [
  ['out of memory', /heap out of memory|OutOfMemoryError|cannot allocate memory|\bENOMEM\b|\bMemoryError\b|\boom-?kill|std::bad_alloc|memory pressure/i],
  ['killed', /\bKilled(: 9)?\s*$|\bSIGKILL\b|\bsignal: 9\b|exit code 137\b/im],
  ['timed out', /command timed out|timed out after|timeout exceeded/i],
  ['out of disk', /\bENOSPC\b|no space left on device/i],
  ['out of processes or files', /\bEMFILE\b|\bEAGAIN\b|too many open files|resource temporarily unavailable/i],
];
const SECRETS = [
  [/\b(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA)[\w-]{8,}/g, '[redacted]'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [redacted]'],
  [/([\w-]*(?:token|secret|passw(?:or)?d|api[_-]?key|credential)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"']+)/gi, '$1[redacted]'],
  [/(--(?:token|password|secret|api-key)\s+)\S+/gi, '$1[redacted]'],
  [/(:\/\/[^\s/:@]+:)[^\s@/]+@/g, '$1[redacted]@'],
];
const UNSAFE_TO_PRINT = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]+/g;

export function parseArgs(argv, env = process.env) {
  const home = homedir();
  const args = {
    cwd: process.cwd(), days: DEFAULT_DAYS, json: false, roots: [],
    t3Home: env.T3CODE_HOME || join(home, '.t3'),
    claudeHome: env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    codexHome: env.CODEX_HOME || join(home, '.codex'),
  };
  const paths = { '--cwd': 'cwd', '--t3-home': 't3Home', '--claude-home': 'claudeHome', '--codex-home': 'codexHome' };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json') { args.json = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${flag} is unknown or has no value.`);
    if (paths[flag]) args[paths[flag]] = resolve(value);
    else if (flag === '--root') args.roots.push(resolve(value));
    else if (flag === '--days') args.days = Number(value);
    else throw new Error(`Unknown argument ${flag}. Use --days <n>, --root <dir>, --cwd <dir>, --t3-home <dir>, --claude-home <dir>, --codex-home <dir>, --json.`);
  }
  if (!Number.isFinite(args.days) || args.days <= 0) throw new Error('--days takes a number above 0.');
  return args;
}

const real = path => { try { return realpathSync(path); } catch { return path; } };
const under = (path, roots) => roots.some(root => path === root || path.startsWith(root + sep));
const time = value => { const ms = Date.parse(value ?? ''); return Number.isNaN(ms) ? null : ms; };

/** Text from history with secrets removed and control characters flattened, cut to `limit`. */
export function clean(text, limit) {
  let out = text;
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement);
  out = out.replace(UNSAFE_TO_PRINT, ' ').trim();
  return out.length > limit ? `${out.slice(0, limit - 1)}…` : out;
}

/** The command inside a `/bin/zsh -lc '…'` wrapper, which Codex records and Claude Code does not. */
export function unwrap(command) {
  const match = /^\s*(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(command);
  if (!match) return command.trim();
  const inner = match[1].trim();
  if (inner[0] === "'" && inner.at(-1) === "'") return inner.slice(1, -1).replace(/'\\''/g, "'").trim();
  if (inner[0] === '"' && inner.at(-1) === '"') return inner.slice(1, -1).replace(/\\(["\\$`])/g, '$1').trim();
  return inner;
}

/** What a command does, short enough to group by: `pnpm run test`, `vitest run`, `xcodebuild test`. */
export function family(command) {
  let fallback = null;
  for (const segment of unwrap(command).split(/&&|\|\||[;|\n]/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    for (;;) {
      if (/^\w+=/.test(words[0] ?? '') || WRAPPERS.has(words[0])) words.shift();
      else if (words[0] === 'timeout' || words[0] === 'gtimeout') {
        words.shift();
        while (words[0]?.startsWith('-')) if (/^-[ks]$/.test(words.shift())) words.shift();
        words.shift();
      } else break;
    }
    if (words.length === 0 || words[0].startsWith('#')) continue;
    const program = words[0].split('/').at(-1);
    fallback ??= program;
    if (SETUP.has(program)) continue;
    const keep = [program];
    let room = RUNNERS.has(program) ? 1 : 0;
    if (program === 'xcodebuild') return `xcodebuild ${words.find(word => /^(test|build|archive|clean|test-without-building|build-for-testing)$/.test(word)) ?? 'build'}`;
    if (!VIEWERS.has(program) && room === 0) room = 1;
    for (const word of words.slice(1)) {
      if (room === 0) break;
      if (word.startsWith('-')) continue;
      if (!/^[@\w:-]+(\/[\w-]+)?$/.test(word) || /^\d+$/.test(word)) break;
      keep.push(word);
      if (!PASS_THROUGH.has(word)) room--;
    }
    return clean(keep.join(' '), COMMAND_CHARS);
  }
  return clean(fallback ?? 'empty', COMMAND_CHARS);
}

const program = event => event.family.split(' ')[0];

/** The first sign in a run that the machine ran short, or null. */
export function stress(event) {
  if (event.exitCode === EXIT_KILLED) return { kind: 'killed', excerpt: 'exit code 137' };
  if (event.exitCode === EXIT_TIMEOUT) return { kind: 'timed out', excerpt: 'exit code 124' };
  if (VIEWERS.has(program(event))) return null;
  for (const [kind, pattern] of SIGNALS) {
    const match = pattern.exec(event.output);
    if (!match) continue;
    const start = event.output.lastIndexOf('\n', match.index) + 1;
    const end = event.output.indexOf('\n', match.index + match[0].length);
    return { kind, excerpt: clean(event.output.slice(start, end < 0 ? undefined : end), EXCERPT_CHARS) };
  }
  return null;
}

function run(source, session, command, start) {
  return { source, session, command: unwrap(command), family: family(command), start, end: null, exitCode: null, output: '', background: false };
}

/** The repo folder and every worktree git still knows, each as given and as its real path. */
function codebaseRoots(cwd, extra) {
  const git = (...words) => spawnSync('git', ['-C', cwd, ...words], { encoding: 'utf8' });
  const list = git('worktree', 'list', '--porcelain');
  const found = list.status === 0 ? [...list.stdout.matchAll(/^worktree (.+)$/gm)].map(match => match[1]) : [cwd];
  return [...new Set([...found, ...extra].flatMap(path => [path, real(path)]))];
}

async function readT3(args, since, roots, report) {
  const path = join(args.t3Home, 'userdata', 'statev2.sqlite');
  if (!existsSync(path)) { report.notScanned.push({ path, why: 'no T3 Code database here' }); return []; }
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch {
    report.notScanned.push({ path, why: 'needs Node 22.13 or later to read SQLite' });
    return [];
  }
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const projects = db.prepare('SELECT project_id, workspace_root FROM projection_projects').all()
      .filter(row => roots.includes(row.workspace_root) || roots.includes(real(row.workspace_root))).map(row => row.project_id);
    const threads = db.prepare(`SELECT thread_id, project_id, json_extract(payload_json, '$.worktreePath') AS worktree
      FROM orchestration_v2_projection_threads`).all()
      .filter(row => projects.includes(row.project_id) || (row.worktree && under(row.worktree, roots)));
    // T3 remembers worktrees that git has since removed, so their session files can still be matched.
    for (const row of threads) if (row.worktree && !roots.includes(row.worktree)) roots.push(row.worktree);
    const items = db.prepare(`SELECT status,
        json_extract(payload_json, '$.input') AS input,
        json_extract(payload_json, '$.startedAt') AS startedAt,
        json_extract(payload_json, '$.completedAt') AS completedAt,
        json_extract(payload_json, '$.exitCode') AS exitCode,
        json_extract(payload_json, '$.monitor') AS monitor,
        substr(json_extract(payload_json, '$.output'), -${OUTPUT_TAIL_CHARS}) AS output
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'command_execution' AND updated_at >= ? AND json_valid(payload_json)`);
    const events = [];
    for (const thread of threads) {
      for (const row of items.iterate(thread.thread_id, new Date(since).toISOString())) {
        const start = time(row.startedAt);
        if (start === null || start < since || !row.input || row.input === 'Preparing workspace') continue;
        const event = run('t3', thread.thread_id, row.input, start);
        events.push(Object.assign(event, { end: time(row.completedAt), exitCode: row.exitCode, output: row.output ?? '', background: row.monitor === 1 }));
      }
    }
    report.scanned.push({ path, sessions: threads.length, commands: events.length });
    return events;
  } catch (error) {
    report.notScanned.push({ path, why: error.message });
    return [];
  } finally { db?.close(); }
}

function sessionFiles(dir, since, report, depth = 0) {
  if (!existsSync(dir)) return [];
  if (depth > MAX_DEPTH) { report.notScanned.push({ path: dir, why: 'too deep' }); return []; }
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (error) {
    report.notScanned.push({ path: dir, why: error.code });
    return [];
  }
  return entries.flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sessionFiles(path, since, report, depth + 1);
    if (!entry.isFile() || !/\.jsonl(\.zst)?$/.test(entry.name)) return [];
    try { return statSync(path).mtimeMs >= since ? [path] : []; } catch { return []; }
  });
}

/** Each JSON record of a session file. A line that a crash cut short is skipped. */
async function* records(path) {
  const raw = createReadStream(path);
  let input = raw;
  if (path.endsWith('.zst')) {
    if (!zlib.createZstdDecompress) { raw.destroy(); throw new Error('needs Node 22.15 or later to read a compressed session'); }
    input = raw.pipe(zlib.createZstdDecompress());
    raw.on('error', error => input.destroy(error));
  }
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      try { yield JSON.parse(line); } catch { /* A cut line holds no usable record. */ }
    }
  } finally { raw.destroy(); }
}

const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : '';

async function readClaudeFile(path, since, roots) {
  const open = new Map();
  const events = [];
  for await (const record of records(path)) {
    const at = time(record.timestamp);
    const parts = Array.isArray(record.message?.content) ? record.message.content : [];
    for (const part of parts) {
      if (part.type === 'tool_use' && part.name === 'Bash' && at !== null && at >= since && record.cwd && under(record.cwd, roots) && part.input?.command) {
        const event = run('claude', record.sessionId ?? path, part.input.command, at);
        event.background = part.input.run_in_background === true;
        open.set(part.id, event);
        events.push(event);
      } else if (part.type === 'tool_result' && open.has(part.tool_use_id)) {
        const event = open.get(part.tool_use_id);
        const text = textOf(part.content);
        const code = /^(?:Error: )?Exit code (\d+)/.exec(text);
        Object.assign(event, { end: at, output: text.slice(-OUTPUT_TAIL_CHARS), exitCode: code ? Number(code[1]) : part.is_error ? null : 0 });
        open.delete(part.tool_use_id);
      }
    }
  }
  return events;
}

/** The text and exit code of a Codex tool result. Its wording changed between versions, so each known form is tried. */
function codexResult(output) {
  let text = textOf(output);
  let exitCode = null;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.output === 'string') { text = parsed.output; exitCode = parsed.metadata?.exit_code ?? null; }
  } catch { /* Plain text is the usual form. */ }
  const code = /(?:Process exited with code|^Exit code:) (-?\d+)/m.exec(text);
  const live = /Process running with session ID (\d+)/.exec(text);
  return { text, exitCode: exitCode ?? (code ? Number(code[1]) : null), live: live ? live[1] : null };
}

async function readCodexFile(path, since, roots, report) {
  const open = new Map();
  const live = new Map();
  const events = [];
  let session = path;
  let cwd = null;
  for await (const { timestamp, type, payload } of records(path)) {
    if (!payload) continue;
    if (type === 'session_meta') { session = payload.id ?? session; cwd = payload.cwd ?? cwd; }
    if (type === 'turn_context') cwd = payload.cwd ?? cwd;
    if (type !== 'response_item' || !cwd || !under(cwd, roots)) continue;
    const at = time(timestamp);
    if (at === null || at < since) continue;
    if (payload.type === 'custom_tool_call' && payload.name === 'exec') report.unparsed++;
    if (payload.type === 'function_call') {
      let input;
      try { input = JSON.parse(payload.arguments); } catch { continue; }
      if (payload.name === 'write_stdin' && live.has(String(input.session_id))) { open.set(payload.call_id, live.get(String(input.session_id))); continue; }
      const command = input.cmd ?? input.command;
      if (!command || (!Array.isArray(command) && typeof command !== 'string')) continue;
      const event = run('codex', session, Array.isArray(command) ? (/sh$/.test(command[0]) ? command.at(-1) : command.join(' ')) : command, at);
      open.set(payload.call_id, event);
      events.push(event);
    } else if (payload.type === 'function_call_output' && open.has(payload.call_id)) {
      const event = open.get(payload.call_id);
      const result = codexResult(payload.output);
      Object.assign(event, { end: at, exitCode: result.exitCode, output: (event.output + result.text).slice(-OUTPUT_TAIL_CHARS) });
      if (result.live) live.set(result.live, event);
      open.delete(payload.call_id);
    }
  }
  return events;
}

async function readFiles(label, dirs, reader, since, report) {
  const events = [];
  let sessions = 0;
  for (const path of dirs.flatMap(dir => sessionFiles(dir, since, report))) {
    try {
      const found = await reader(path);
      if (found.length > 0) sessions++;
      events.push(...found);
    } catch (error) { report.notScanned.push({ path, why: error.message }); }
  }
  report.scanned.push({ path: label, sessions, commands: events.length });
  return events;
}

/** Drops a session-file run that T3 Code also recorded: the same command within a few seconds. */
export function dedupe(t3, others) {
  const starts = new Map();
  for (const event of t3) starts.set(event.command, [...(starts.get(event.command) ?? []), event.start]);
  return [...t3, ...others.filter(event => {
    const seen = starts.get(event.command);
    const index = seen ? seen.findIndex(start => Math.abs(start - event.start) <= SAME_RUN_MS) : -1;
    if (index < 0) return true;
    seen.splice(index, 1);
    return false;
  })];
}

const duration = event => event.end === null || event.background ? null : Math.max(0, event.end - event.start);
const minutes = ms => Math.round(ms / MINUTE_MS * 10) / 10;
const seconds = ms => Math.round(ms / 100) / 10;
const median = values => { const sorted = [...values].sort((a, b) => a - b); const mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };

/** How long heavy runs shared the machine, the most at once, and which kinds met. */
export function overlaps(events) {
  const heavy = events.filter(event => duration(event) >= HEAVY_MS && !WAITS.has(program(event)));
  const edges = heavy.flatMap(event => [[event.start, 1, event], [event.end, -1, event]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const active = new Set();
  const pairs = new Map();
  let [peak, peakAt, shared, last] = [0, null, 0, 0];
  for (const [at, step, event] of edges) {
    if (active.size > 1) {
      shared += at - last;
      const kinds = [...active].map(entry => entry.family).sort().join(' + ');
      pairs.set(kinds, (pairs.get(kinds) ?? 0) + at - last);
    }
    last = at;
    if (step > 0) active.add(event); else active.delete(event);
    if (active.size > peak) [peak, peakAt] = [active.size, at];
  }
  return {
    peak, peakAt: peakAt === null ? null : new Date(peakAt).toISOString(), sharedMinutes: minutes(shared),
    together: [...pairs].sort((a, b) => b[1] - a[1]).slice(0, ROWS).map(([kinds, ms]) => ({ kinds, minutes: minutes(ms) })),
  };
}

export function summarise(events) {
  const groups = Map.groupBy(events, event => event.family);
  const timed = events.filter(event => duration(event) !== null && !WAITS.has(program(event)));
  const total = timed.reduce((sum, event) => sum + duration(event), 0);
  const cost = [...groups].map(([name, runs]) => {
    const times = runs.map(duration).filter(ms => ms !== null);
    const sum = times.reduce((a, b) => a + b, 0);
    const waits = WAITS.has(name.split(' ')[0]);
    return {
      family: name, runs: runs.length, sessions: new Set(runs.map(event => event.session)).size, minutes: minutes(sum),
      share: waits || total === 0 ? null : Math.round(sum / total * 1000) / 10,
      medianSeconds: times.length ? seconds(median(times)) : null, maxSeconds: times.length ? seconds(Math.max(...times)) : null,
      failed: runs.filter(event => event.exitCode !== null && event.exitCode !== 0).length,
      untimed: runs.length - times.length, waits,
    };
  }).sort((a, b) => b.minutes - a.minutes || b.runs - a.runs);
  const repeats = [...Map.groupBy(events.filter(event => duration(event) >= HEAVY_MS && !WAITS.has(program(event))), event => `${event.session}\n${event.command}`).values()]
    .filter(runs => runs.length >= REPEAT_MIN)
    .map(runs => ({ command: clean(runs[0].command, COMMAND_CHARS), session: runs[0].session, source: runs[0].source, runs: runs.length, minutes: minutes(runs.reduce((sum, event) => sum + duration(event), 0)) }))
    .sort((a, b) => b.minutes - a.minutes);
  const stressed = events.map(event => ({ event, hit: stress(event) })).filter(row => row.hit).sort((a, b) => b.event.start - a.event.start)
    .map(({ event, hit }) => ({ kind: hit.kind, at: new Date(event.start).toISOString(), source: event.source, session: event.session, command: clean(event.command, COMMAND_CHARS), excerpt: hit.excerpt }));
  return { commands: events.length, computeMinutes: minutes(total), cost, overlap: overlaps(events), repeats, stressed };
}

export async function scan(args, now = Date.now()) {
  const since = now - args.days * DAY_MS;
  const roots = codebaseRoots(args.cwd, args.roots);
  const report = { days: args.days, roots, scanned: [], notScanned: [], unparsed: 0 };
  const t3 = await readT3(args, since, roots, report);
  // Claude Code names a project folder after its path, with every other character turned into a dash.
  const slugs = roots.map(root => root.replace(/[^a-zA-Z0-9]/g, '-'));
  const projects = join(args.claudeHome, 'projects');
  const claudeDirs = existsSync(projects) ? readdirSync(projects).filter(name => slugs.some(slug => name.startsWith(slug))).map(name => join(projects, name)) : [];
  const claude = await readFiles(projects, claudeDirs, path => readClaudeFile(path, since, roots), since, report);
  const codexDirs = ['sessions', 'archived_sessions'].map(name => join(args.codexHome, name));
  const codex = await readFiles(codexDirs[0], codexDirs, path => readCodexFile(path, since, roots, report), since, report);
  return { ...report, ...summarise(dedupe(t3, [...claude, ...codex])) };
}

function section(title, rows, line, empty) {
  const shown = rows.slice(0, ROWS).map(row => `  ${line(row)}`);
  if (rows.length > ROWS) shown.push(`  and ${rows.length - ROWS} more, listed by --json`);
  return [`\n${title}`, ...(shown.length ? shown : [`  ${empty}`])];
}

export function print(result) {
  const { overlap } = result;
  return [
    `${result.commands} commands in ${result.days} days, ${result.computeMinutes} minutes of timed work`,
    ...section('CODEBASE FOLDERS', result.roots, root => root, 'none'),
    ...section('SCANNED', result.scanned, row => `${row.path}: ${row.commands} commands, ${row.sessions} sessions`, 'nothing'),
    ...section('NOT SCANNED', result.notScanned, row => `${row.path}: ${row.why}`, 'nothing'),
    ...(result.unparsed ? [`  ${result.unparsed} Codex script calls, whose commands this scan cannot read. T3 Code's database holds them when they ran in T3 Code.`] : []),
    ...section('COST BY COMMAND', result.cost, row => `${row.family}: ${row.minutes} min${row.share === null ? ' (waiting)' : `, ${row.share}%`}, ${row.runs} runs in ${row.sessions} sessions, median ${row.medianSeconds ?? '?'} s, max ${row.maxSeconds ?? '?'} s, ${row.failed} failed${row.untimed ? `, ${row.untimed} untimed` : ''}`, 'no commands'),
    ...section('STRESS', result.stressed, row => `${row.kind}: ${row.command}\n    ${row.excerpt}\n    ${row.at} ${row.source} ${row.session}`, 'no signs'),
    `\nOVERLAP\n  ${overlap.peak} heavy runs at once at most${overlap.peakAt ? ` (${overlap.peakAt})` : ''}, ${overlap.sharedMinutes} minutes with two or more`,
    ...overlap.together.map(row => `  ${row.minutes} min: ${row.kinds}`),
    ...section('REPEATS IN ONE SESSION', result.repeats, row => `${row.runs} times, ${row.minutes} min: ${row.command}\n    ${row.source} ${row.session}`, 'none'),
  ].join('\n');
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = await scan(args);
    console.log(args.json ? JSON.stringify(result, null, 2) : print(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
