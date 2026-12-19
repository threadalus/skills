#!/usr/bin/env node
// Lists every skill an agent on this machine can load: where it lives, which harness loads it, whether it can start on
// its own, what it costs, and how often it ran. Then it groups the skills that share a name or a job and flags the
// ones likely to fire at the wrong time. It matches words, so every group is a candidate, not a finding. It changes
// nothing. SKILL.md says what to read, test, and score next.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_DEPTH = 12;
const NESTED_DEPTH = 4;
const HISTORY_DAYS = 90;
const HISTORY_FILE_BYTES = 32 * 1024 * 1024;
const FILE_BYTES = 2 * 1024 * 1024;
const SCRIPTS_READ = 20;
const COPY_SIMILARITY = 0.6;
const TOPIC_SCORE = 0.2;
const TOPIC_SHARED_WORDS = 3;
const RARE_PHRASE_SKILLS = 5;
const THIN_DESCRIPTION_WORDS = 8;
const DRIFT_SHARE = 0.4;
const DRIFT_MIN_WORDS = 5;
const RULE_REPEAT_SHARE = 0.6;
const RULE_REPEAT_MIN_WORDS = 10;
const CHARS_PER_TOKEN = 4;
// Claude Code cuts each listing entry at this many characters and gives the whole listing 1% of the context window.
// Codex gives its listing 2% of the window, or 8,000 characters when it does not know the window. Cursor documents no limit.
const CLAUDE_ENTRY_CHARS = 1536;
const CLAUDE_LISTING_SHARE = 0.01;
const CODEX_LISTING_SHARE = 0.02;
const CODEX_LISTING_FALLBACK_CHARS = 8000;
const WINDOWS = [200_000, 1_000_000];
const SKIP_DIRS = new Set(['node_modules', '.git', 'evals', '.trash']);
const BUILD_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'out']);
// Which harness loads each folder, from each harness's own docs. Codex's docs name `.agents/skills`. Older Codex
// installs keep skills in `~/.codex/skills`, with the bundled ones under `.system`, so that folder counts for Codex too.
const SKILL_ROOTS = [
  { sub: '.cursor/skills', hosts: ['cursor'] },
  { sub: '.claude/skills', hosts: ['claude', 'cursor'] },
  { sub: '.codex/skills', hosts: ['cursor', 'codex'] },
  { sub: '.agents/skills', hosts: ['codex'] },
];
const USER_ONLY_ROOTS = [
  { sub: '.cursor/skills-cursor', hosts: ['cursor'], source: 'built-in' },
  { sub: '.cursor/plugins', hosts: ['cursor'], source: 'plugin' },
  { sub: '.claude/plugins', hosts: ['claude'], source: 'plugin' },
  { sub: '.codex/plugins', hosts: ['codex'], source: 'plugin' },
];
const ADMIN_ROOTS = [{ path: '/etc/codex/skills', hosts: ['codex'], source: 'admin' }];
const COMMAND_DIRS = ['.cursor/commands', '.claude/commands', '.codex/prompts'];
const ALWAYS_ON_FILES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'CLAUDE.local.md', '.cursorrules'];
const USER_ALWAYS_ON = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.codex/AGENTS.override.md'];
const RULE_DIRS = ['.cursor/rules', '.claude/rules'];
const HOOK_FILES = ['.cursor/hooks.json', '.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json'];
const CLAUDE_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];
const HISTORY_ROOTS = [
  { sub: '.claude/projects', host: 'claude', keep: () => true },
  { sub: '.cursor/projects', host: 'cursor', keep: path => path.includes(`${sep}agent-transcripts${sep}`) },
  { sub: '.codex/sessions', host: 'codex', keep: () => true },
];
const SESSION_EVENTS = /sessionstart|session_start|beforesubmitprompt|userpromptsubmit/i;
const FORCING = /\b(always|must|never|before|first|every|required|mandatory)\b/i;
// Words in a skill's body that say it changes something outside the conversation.
const ACTIONS = [
  ['pushes or rewrites git history', /\bgit\s+(push|reset\s+--hard|rebase|commit)\b|\bforce[- ]push/i],
  ['opens or merges a pull request', /\bgh\s+pr\s+(create|merge)\b/i],
  ['deletes files or data', /\brm\s+-[a-z]*[rf]|\b(delete|drop)s?\s+(the\s+)?(table|database|branch|bucket|files?)\b/i],
  ['deploys or publishes', /\b(deploy|publish|release)\s+(to|the|it|a)\b|\bnpm\s+publish\b/i],
  ['sends a message', /\b(send|post)s?\s+(an?\s+|the\s+)?(e-?mail|message|comment|notification)/i],
  ['installs software', /\b(npm|pnpm|yarn|pip3?|brew|apt(-get)?|cargo)\s+(install|add)\b/i],
];
// States in which a harness holds a skill's files but will not run that copy.
const INACTIVE = new Set(['off', 'shadowed', 'unreachable']);
const WRITE_TOOLS = /\b(Bash|Write|Edit|MultiEdit|NotebookEdit)\b/;
const UNSAFE_TO_PRINT = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const UNSAFE_IN_JSON = /[\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const MISSING = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);
const STOP = new Set(('a an and any are as at be before but by can do does each for from has have how if in into is it its '
  + 'more not of on one only or other out over run runs so than that the their them then these this to up use used uses '
  + 'user users using what when where which who why will with without you your skill skills agent agents').split(' '));

function parseArgs(argv) {
  const args = {
    roots: [], json: false, history: true, days: HISTORY_DAYS, cwd: process.cwd(), home: homedir(),
    codexHome: process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : null,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json') args.json = true;
    else if (flag === '--no-history') args.history = false;
    else if (flag === '--days') args.days = Number(argv[++i]);
    else if (flag === '--root') args.roots.push(resolve(argv[++i]));
    else if (flag === '--cwd') args.cwd = resolve(argv[++i]);
    else if (flag === '--home') args.home = resolve(argv[++i]);
    else if (flag === '--codex-home') args.codexHome = resolve(argv[++i]);
    else throw new Error(`Unknown argument ${flag}. Use --root <dir>, --cwd <dir>, --home <dir>, --codex-home <dir>, --days <n>, --no-history, --json.`);
  }
  if (!Number.isFinite(args.days) || args.days <= 0) throw new Error('--days takes a number of days above 0.');
  return args;
}

// Paths the current scan could not read. `scan` empties the list when it starts and returns it, so a partial scan never looks clean.
const skipped = [];
const skip = (path, why) => { if (!skipped.some(entry => entry.path === path)) skipped.push({ path, why }); };

/** A file's text, or null. Only a regular file under the size limit is read, so a link to a device or a pipe cannot stall the scan. */
function read(path, limit = FILE_BYTES) {
  try {
    const info = statSync(path);
    if (info.isDirectory()) return null;
    if (!info.isFile()) { skip(path, 'not a regular file'); return null; }
    if (info.size > limit) { skip(path, `larger than ${limit} bytes`); return null; }
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!MISSING.has(error.code)) skip(path, error.code || error.message);
    return null;
  }
}

/** The real path of something a folder listing just named, or null when it has gone since. */
function realOf(path) {
  try { return realpathSync(path); } catch (error) {
    skip(path, MISSING.has(error.code) ? 'changed during the scan' : error.code || error.message);
    return null;
  }
}

function isDir(path) {
  try { return statSync(path).isDirectory(); } catch (error) {
    if (!MISSING.has(error.code)) skip(path, error.code || error.message);
    return false;
  }
}

function readJson(path) {
  const text = read(path);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { skip(path, 'not valid JSON'); return null; }
}

/** Text from scanned files with control and direction characters as visible escapes, so it cannot drive the terminal. */
export const printable = text => text.replace(UNSAFE_TO_PRINT, char => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);

function unquote(value) {
  const text = value.trim();
  if (text.length > 1 && text[0] === '"' && text.at(-1) === '"') return text.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (text.length > 1 && text[0] === "'" && text.at(-1) === "'") return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

/** A one-line YAML value without its quotes or its trailing comment. */
function scalar(value) {
  const text = value.trim();
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?:#.*)?$/.exec(text);
  return unquote(quoted ? quoted[1] : text.replace(/(^|\s)#.*$/, ''));
}

/** Top-level `key: value` pairs of a YAML frontmatter block, with folded and literal block scalars joined to one line. */
export function parseFrontmatter(text) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const fields = {};
  if (!match) return { fields, body: text, found: false };
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const pair = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!pair) continue;
    const header = scalar(pair[2]);
    if (/^[>|][+-]?$/.test(header) || header === '') {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim());
      fields[pair[1]] = unquote(block.join(' ').trim());
    } else fields[pair[1]] = header;
  }
  return { fields, body: text.slice(match[0].length), found: true };
}

function walk(dir, visit, depth = 0, seen = new Set()) {
  let real;
  try { real = realpathSync(dir); } catch (error) {
    if (!MISSING.has(error.code)) skip(dir, error.code || error.message);
    return;
  }
  if (seen.has(real)) return;
  if (depth > MAX_DEPTH) { skip(dir, `more than ${MAX_DEPTH} folders deep`); return; }
  seen.add(real);
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (error) { skip(dir, error.code || error.message); return; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (isDir(path)) {
      if (!SKIP_DIRS.has(entry.name)) walk(path, visit, depth + 1, seen);
    } else visit(path, entry.name);
  }
}

/** Instruction files below a repo root, to a fixed depth, leaving out hidden and build folders. Symlinked folders are not followed. */
function nestedFiles(dir, names, depth = NESTED_DEPTH) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (error) { skip(dir, error.code || error.message); return []; }
  return entries.flatMap(entry => {
    const path = join(dir, entry.name);
    if (!entry.isDirectory()) return names.includes(entry.name) ? [path] : [];
    return depth > 0 && !entry.name.startsWith('.') && !BUILD_DIRS.has(entry.name) ? nestedFiles(path, names, depth - 1) : [];
  });
}

const stem = word => word.replace(/(ing|ed|es|s)$/, ending => (word.length - ending.length >= 4 ? '' : ending));

/** Content words of a text as a map from stem to the first spelling seen. */
function words(text) {
  const found = new Map();
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9+#-]*[a-z0-9+#]|[a-z]/g) || []) {
    if (word.length > 1 && !STOP.has(word) && !found.has(stem(word))) found.set(stem(word), word);
  }
  return found;
}

function jaccard(a, b) {
  let shared = 0;
  for (const item of a.keys()) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared || 1);
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** Why two different names could be taken for each other, or null. */
export function nearName(a, b) {
  if (a === b) return null;
  const [ta, tb] = [a.split('-'), b.split('-')];
  const initials = tokens => tokens.map(token => token[0]).join('');
  if ((ta.length > 2 && initials(ta) === b) || (tb.length > 2 && initials(tb) === a)) return 'one is the initials of the other';
  if ([...ta].sort().join('-') === [...tb].sort().join('-')) return 'same words, different order';
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const sameStart = short.every((token, i) => token === long[i]);
  const sameEnd = short.every((token, i) => token === long[long.length - short.length + i]);
  if ((sameStart || sameEnd) && long.length - short.length <= 2) return 'one name is the start or end of the other';
  const distance = editDistance(a, b);
  const length = Math.min(a.length, b.length);
  if ((length >= 4 && distance === 1) || (length >= 6 && distance === 2)) return `${distance} letter${distance > 1 ? 's' : ''} apart`;
  return null;
}

/** Phrases a description offers as triggers: quoted text and slash names. */
export function triggers(description) {
  const found = new Set();
  for (const match of description.matchAll(/(?<![\w])["'“‘]([^"'“”‘’]{3,60})["'”’](?![\w])/g)) found.add(match[1].toLowerCase().trim());
  for (const match of description.matchAll(/(?<![\w/])\/([a-z][a-z0-9-]{1,40})(?![\w/.])/g)) found.add(`/${match[1]}`);
  return [...found];
}

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrasePattern = phrase => new RegExp(`(?<![\\w/-])${escapeRegex(phrase)}(?![\\w-])`, 'i');

const PLUGIN_MANIFESTS = { claude: '.claude-plugin/plugin.json', cursor: '.cursor-plugin/plugin.json', codex: '.codex-plugin/plugin.json' };

/**
 * The plugin a skill file sits in, and whether the harness loads skills from that folder. Each harness reads its own
 * manifest. Without a `skills` key it scans `skills/`. With one, Claude Code scans the listed folders as well as
 * `skills/`, and Cursor scans the listed folders instead of it.
 */
function pluginOf(path, stop, host) {
  const skillDir = dirname(path);
  for (let dir = skillDir; dir.length >= stop.length && dir !== dirname(dir); dir = dirname(dir)) {
    const files = [PLUGIN_MANIFESTS[host], ...Object.values(PLUGIN_MANIFESTS), 'plugin.json'].filter(Boolean).map(file => join(dir, file));
    if (!files.some(file => existsSync(file))) continue;
    const parse = file => { try { return JSON.parse(read(file) || 'null'); } catch { return undefined; } };
    const hostManifest = join(dir, PLUGIN_MANIFESTS[host] || 'plugin.json');
    const own = parse(hostManifest) || parse(join(dir, 'plugin.json')) || {};
    const name = [own, ...files.map(parse)].map(json => json && json.name).find(Boolean);
    // The harness does not load a plugin whose own manifest it cannot parse.
    if (parse(hostManifest) === undefined) { skip(hostManifest, 'not valid JSON'); return { name: name ? String(name) : basename(dir), loaded: false }; }
    const listed = [].concat(own.skills || []).filter(entry => typeof entry === 'string').map(entry => entry.replace(/^\.\/?/, '').replace(/\/+$/, ''));
    const scanned = host === 'cursor' && listed.length ? listed : ['skills', ...listed];
    const inside = relative(dir, skillDir).split(sep).join('/');
    const loaded = scanned.some(folder => folder === '' || inside === folder || inside.startsWith(`${folder}/`)) || (inside === '' && !existsSync(join(dir, 'skills')));
    return { name: name ? String(name) : basename(dir), loaded };
  }
  return { name: null, loaded: true };
}

/** The other files in a skill's folder: how many, how big, and which sit under `scripts`. */
function folderFiles(dir) {
  const tally = { files: 0, bytes: 0, scriptPaths: [] };
  walk(dir, (path, file) => {
    if (path === join(dir, 'SKILL.md')) return;
    tally.files++;
    try { tally.bytes += statSync(path).size; } catch { /* gone since the listing */ }
    if (relative(dir, path).split(sep)[0] === 'scripts' && !/\.test\.[a-z]+$/.test(file)) tally.scriptPaths.push(path);
  });
  return tally;
}

/** What a skill does outside the conversation, from its own text and from the scripts it ships. */
function actionsIn(body, dir, scriptPaths) {
  const found = ACTIONS.filter(([, pattern]) => pattern.test(body)).map(([label]) => label);
  for (const path of scriptPaths.slice(0, SCRIPTS_READ)) {
    const text = read(path) || '';
    for (const [label, pattern] of ACTIONS) if (pattern.test(text)) found.push(`${label} (in ${relative(dir, path).split(sep).join('/')})`);
  }
  return found;
}

/** Relative links in a skill's markdown that point at a file its folder does not hold. */
function brokenLinks(body, dir) {
  const broken = new Set();
  for (const match of body.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:|^\/|^<|\$\{/i.test(target)) continue;
    let file = target;
    try { file = decodeURIComponent(target); } catch { /* a bad percent escape names no file */ }
    if (!existsSync(resolve(dir, file))) broken.add(target);
  }
  return [...broken];
}

function loadSkill(path, root) {
  const plugin = root.source === 'plugin' ? pluginOf(path, root.path, root.hosts[0]) : null;
  if (plugin && !plugin.loaded) return { notLoaded: path };
  const text = read(path);
  const real = text === null ? null : realOf(path);
  if (real === null) return null;
  const { fields, body, found } = parseFrontmatter(text);
  const dir = dirname(path);
  const description = [fields.description, fields.when_to_use].filter(Boolean).join(' ');
  const policy = read(join(dir, 'agents', 'openai.yaml')) || '';
  let modified = null;
  try { modified = statSync(path).mtime.toISOString().slice(0, 10); } catch { /* gone since the listing */ }
  const descriptionWords = words(description);
  const bodyWords = words(body);
  const folder = folderFiles(dir);
  return {
    name: (fields.name || basename(dir)).trim(), folder: basename(dir), path, real, root: root.path, hosts: root.hosts, source: root.source,
    plugin: plugin && plugin.name,
    description, descriptionWords, bodyWords, modified,
    frontmatter: found, hasDescription: Boolean(fields.description),
    nameOnlyByFlag: fields['disable-model-invocation'] === 'true',
    hiddenFromUser: fields['user-invocable'] === 'false',
    implicitOffInCodex: /^[ \t]*allow_implicit_invocation[ \t]*:[ \t]*false[ \t]*(?:#.*)?$/m.test(policy),
    allowedTools: fields['allowed-tools'] || '', paths: fields.paths || '',
    bodyBytes: Buffer.byteLength(body), bodyLines: body.split('\n').length,
    hash: createHash('sha256').update(body.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 12),
    actions: actionsIn(body, dir, folder.scriptPaths),
    brokenLinks: brokenLinks(body, dir), files: folder.files, bytes: folder.bytes, scripts: folder.scriptPaths.length,
  };
}

function projectDirs(cwd) {
  const dirs = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    dirs.push(dir);
    if (existsSync(join(dir, '.git')) || dir === dirname(dir)) break;
  }
  return dirs;
}

/** A path under the user's home. Codex's own files come from its active home, which `CODEX_HOME` can move. */
const userPath = (home, codexDir, sub) => (sub.startsWith('.codex/') ? join(codexDir, sub.slice('.codex/'.length)) : join(home, sub));

/** Skills switched off or made name-only in Codex's config: the `[[skills.config]]` blocks with `enabled = false`. */
export function codexDisabled(toml) {
  const off = { paths: new Set(), names: new Set() };
  for (const block of toml.split(/^\s*\[\[skills\.config\]\]\s*$/m).slice(1)) {
    const own = block.split(/^\s*\[/m)[0];
    if (!/^\s*enabled\s*=\s*false\b/m.test(own)) continue;
    const path = /^\s*path\s*=\s*["']([^"']+)["']/m.exec(own);
    const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(own);
    if (path) off.paths.add(path[1]);
    if (name) off.names.add(name[1]);
  }
  return off;
}

/**
 * What each harness that loads a skill lets it do: `auto` (the model can start it), `manual` (by name only), `off`,
 * `name-only` (listed without its description), or `unreachable`. A flag counts only in a harness whose docs name it.
 */
function states(skill, settings) {
  const state = {};
  for (const host of skill.hosts) {
    if (host === 'cursor') state.cursor = skill.nameOnlyByFlag ? 'manual' : 'auto';
    if (host === 'claude') {
      const override = skill.source === 'plugin' ? undefined : settings.claudeOverrides[skill.name];
      const switches = skill.source === 'plugin' ? Object.entries(settings.claudePlugins).filter(([key]) => key === skill.plugin || key.startsWith(`${skill.plugin}@`)).map(([, on]) => on) : [];
      if (override === 'off' || (switches.length && switches.every(on => on === false))) state.claude = 'off';
      else if (skill.nameOnlyByFlag || override === 'user-invocable-only') state.claude = skill.hiddenFromUser ? 'unreachable' : 'manual';
      else state.claude = override === 'name-only' ? 'name-only' : 'auto';
    }
    if (host === 'codex') {
      const off = settings.codexOff.paths.has(skill.path) || settings.codexOff.paths.has(skill.real) || settings.codexOff.names.has(skill.name);
      state.codex = off ? 'off' : skill.implicitOffInCodex ? 'manual' : 'auto';
    }
  }
  return state;
}

/**
 * Every sign of a skill in the session history each harness keeps: a path to its SKILL.md, a Skill-tool call, or a
 * name the user typed. A line that carries its own timestamp is dated by it. Other lines take the file's date.
 */
function readHistory(home, codexDir, days, now) {
  const since = now - days * 24 * 60 * 60 * 1000;
  const result = { days, files: 0, hosts: [], oldest: null, uses: [] };
  for (const root of HISTORY_ROOTS) {
    let filesHere = 0;
    walk(userPath(home, codexDir, root.sub), (path, file) => {
      if (!file.endsWith('.jsonl') || !root.keep(path)) return;
      let info;
      try { info = statSync(path); } catch (error) {
        if (!MISSING.has(error.code)) skip(path, error.code || error.message);
        return;
      }
      if (info.mtimeMs < since) return;
      const text = read(path, HISTORY_FILE_BYTES);
      if (text === null) return;
      filesHere++;
      const fileDay = info.mtime.toISOString().slice(0, 10);
      if (!result.oldest || fileDay < result.oldest) result.oldest = fileDay;
      const seen = new Set();
      const note = (use, when) => {
        const day = new Date(when).toISOString().slice(0, 10);
        const key = JSON.stringify(use);
        if (!seen.has(key)) { seen.add(key); result.uses.push({ ...use, file: path, host: root.host, day }); }
      };
      for (const line of text.split('\n')) {
        const stamp = /"timestamp\\?"\s*:\s*\\?"(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(line);
        const when = stamp && Number.isFinite(Date.parse(stamp[1])) ? Date.parse(stamp[1]) : info.mtimeMs;
        if (when < since) continue;
        for (const match of line.matchAll(/([^\s"'<>|\\]*\/([\w.-]+)\/SKILL\.md)/g)) note({ type: 'path', path: match[1].replace(/^~(?=\/)/, home), folder: match[2] }, when);
        for (const match of line.matchAll(/\\?"skill\\?"\s*:\s*\\?"(?:([\w.-]+):)?([\w.-]+)/g)) note({ type: 'name', prefix: match[1] || '', name: match[2] }, when);
        for (const match of line.matchAll(/<command-name>\/?(?:([\w.-]+):)?([\w.-]+)<\/command-name>/g)) note({ type: 'typed', prefix: match[1] || '', name: match[2] }, when);
      }
    });
    if (filesHere) { result.hosts.push(root.host); result.files += filesHere; }
  }
  return result;
}

export function scan(options) {
  const { home, cwd } = options;
  skipped.length = 0;
  // Codex reads one home: `CODEX_HOME` when it is set, `~/.codex` otherwise. Cursor reads `~/.codex/skills` either way.
  const defaultCodex = join(home, '.codex');
  const codexDir = options.codexHome ? resolve(options.codexHome) : defaultCodex;
  const tilde = path => (path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path);
  const projects = projectDirs(cwd);
  const inHome = sub => userPath(home, codexDir, sub);
  const places = dirs => [...projects.flatMap(dir => dirs.map(sub => join(dir, sub))), ...dirs.map(inHome)];
  const personalRoot = root => (root.sub !== '.codex/skills' || codexDir === defaultCodex
    ? [{ path: join(home, root.sub), hosts: root.hosts, source: 'personal' }]
    : [{ path: join(defaultCodex, 'skills'), hosts: ['cursor'], source: 'personal' }, { path: join(codexDir, 'skills'), hosts: ['codex'], source: 'personal' }]);

  const roots = [
    ...projects.flatMap(dir => SKILL_ROOTS.map(root => ({ path: join(dir, root.sub), hosts: root.hosts, source: 'project' }))),
    ...SKILL_ROOTS.flatMap(personalRoot),
    ...USER_ONLY_ROOTS.map(root => ({ path: inHome(root.sub), hosts: root.hosts, source: root.source })),
    ...ADMIN_ROOTS,
    ...(options.roots || []).map(path => ({ path, hosts: [], source: 'extra' })),
  ];

  const settings = { claudeOverrides: {}, claudePlugins: {}, codexOff: codexDisabled(read(join(codexDir, 'config.toml')) || '') };
  for (const file of [join(home, '.claude/settings.json'), ...[...projects].reverse().flatMap(dir => CLAUDE_SETTINGS.map(sub => join(dir, sub)))]) {
    const json = readJson(file) || {};
    Object.assign(settings.claudeOverrides, json.skillOverrides || {});
    Object.assign(settings.claudePlugins, json.enabledPlugins || {});
  }

  const scanned = [];
  const skills = [];
  const notLoaded = [];
  const seenReal = new Map();
  for (const root of roots) {
    if (!isDir(root.path)) continue;
    scanned.push(tilde(root.path));
    walk(root.path, (path, file) => {
      if (file !== 'SKILL.md') return;
      const skill = loadSkill(path, root);
      if (!skill) return;
      if (skill.notLoaded) { notLoaded.push(tilde(path)); return; }
      const first = seenReal.get(skill.real);
      if (first) { first.hosts = [...new Set([...first.hosts, ...skill.hosts])]; return; }
      if (skill.source !== 'project' && path.includes(`${sep}.system${sep}`)) skill.source = 'built-in';
      seenReal.set(skill.real, skill);
      skills.push(skill);
    });
  }
  skills.forEach((skill, index) => {
    skill.id = index + 1;
    skill.state = states(skill, settings);
  });
  // Claude Code runs the personal copy of a name and not the project copy. Plugin copies keep their own prefix.
  const personalInClaude = new Set(skills.filter(skill => skill.source === 'personal' && skill.state.claude && skill.state.claude !== 'off').map(skill => skill.name));
  for (const skill of skills) {
    if (skill.source === 'project' && skill.state.claude && skill.state.claude !== 'off' && personalInClaude.has(skill.name)) skill.state.claude = 'shadowed';
    skill.fires = Object.keys(skill.state).filter(host => ['auto', 'name-only'].includes(skill.state[host]));
    if (!skill.hosts.length) skill.fires = skill.nameOnlyByFlag ? [] : ['unknown'];
  }
  const firesAlone = skill => skill.fires.length > 0;
  const live = skill => !Object.values(skill.state).length || Object.values(skill.state).some(state => !INACTIVE.has(state));
  const sharedHosts = (a, b) => (a.hosts.length && b.hosts.length ? a.hosts.filter(host => b.hosts.includes(host)) : ['unknown']);
  const clashHosts = (a, b) => sharedHosts(a, b).filter(host => host === 'unknown' || (!INACTIVE.has(a.state[host]) && !INACTIVE.has(b.state[host])));
  const bothFireIn = (a, b) => clashHosts(a, b).filter(host => host === 'unknown' ? firesAlone(a) && firesAlone(b) : a.fires.includes(host) && b.fires.includes(host));
  const label = skill => `${skill.name}#${skill.id}`;
  const allPairs = [];
  for (let i = 0; i < skills.length; i++) for (let j = i + 1; j < skills.length; j++) if (live(skills[i]) && live(skills[j])) allPairs.push([skills[i], skills[j]]);
  // Identical copies in the same harnesses and the same state would repeat every other finding once per copy, so the
  // first of them stands for the rest after COPIES. A copy in another harness or another state stands for itself.
  const sameAs = skill => `${skill.hash}|${skill.hosts.join()}|${Object.values(skill.state).join()}`;
  const firstLike = new Map();
  for (const skill of skills) if (!firstLike.has(sameAs(skill))) firstLike.set(sameAs(skill), skill.id);
  const stands = skill => firstLike.get(sameAs(skill)) === skill.id;
  const pairs = allPairs.filter(([a, b]) => stands(a) && stands(b));

  // Copies: the same body, or bodies that share most of their words, whatever the two are called.
  const group = new Map(skills.map(skill => [skill.id, skill.id]));
  const find = id => { while (group.get(id) !== id) id = group.get(id); return id; };
  const similarity = new Map();
  for (const [a, b] of allPairs) {
    const same = a.hash === b.hash ? 1 : (a.bodyWords.size >= DRIFT_MIN_WORDS ? jaccard(a.bodyWords, b.bodyWords) : 0);
    if (same >= COPY_SIMILARITY) { group.set(find(a.id), find(b.id)); similarity.set(`${a.id}:${b.id}`, same); }
  }
  const copyGroups = new Map();
  for (const skill of skills) {
    const key = find(skill.id);
    copyGroups.set(key, [...(copyGroups.get(key) || []), skill]);
  }
  const copies = [...copyGroups.values()].filter(members => members.length > 1).map(members => ({
    skills: members.map(label),
    loadsTwo: ['claude', 'cursor', 'codex'].filter(host => members.filter(member => member.state[host] && !INACTIVE.has(member.state[host])).length > 1),
    identical: members.every(member => member.hash === members[0].hash),
    newest: label([...members].sort((a, b) => String(b.modified).localeCompare(String(a.modified)))[0]),
  }));
  const inOneCopyGroup = (a, b) => find(a.id) === find(b.id);

  // Same name: what each harness that loads both does with the pair, where its docs say.
  const byName = new Map();
  for (const skill of skills.filter(skill => live(skill) || Object.values(skill.state).includes('shadowed'))) byName.set(skill.name, [...(byName.get(skill.name) || []), skill]);
  const sameName = [];
  for (const [name, members] of byName) {
    if (members.length < 2) continue;
    const notes = [];
    const inHost = host => members.filter(member => member.hosts.includes(host) && member.state[host] !== 'off');
    const claude = inHost('claude').filter(member => member.source !== 'plugin');
    if (claude.length > 1) {
      const winner = claude.find(member => member.source === 'personal') || claude[0];
      notes.push(`Claude Code: personal beats project, so ${label(winner)} runs. Plugin copies have their own prefix.`);
    }
    if (inHost('cursor').length > 1) notes.push('Cursor: its docs do not say which copy runs.');
    if (inHost('codex').length > 1) notes.push('Codex: both are listed.');
    if (notes.length || members.some(member => !member.hosts.length)) sameName.push({ name, skills: members.map(label), notes });
  }

  const nearNames = [];
  for (const [a, b] of pairs) {
    const why = a.name === b.name || !clashHosts(a, b).length ? null : nearName(a.name, b.name);
    if (why) nearNames.push({ a: label(a), b: label(b), why });
  }

  // Same job: one skill's description uses a phrase another offers as its trigger, or the two descriptions share rare words.
  const descriptions = skills.map(skill => skill.description.toLowerCase());
  const rare = phrase => descriptions.filter(description => phrasePattern(phrase).test(description)).length <= RARE_PHRASE_SKILLS;
  const frequency = new Map();
  for (const skill of skills) for (const word of skill.descriptionWords.keys()) frequency.set(word, (frequency.get(word) || 0) + 1);
  const weight = word => Math.log(1 + skills.length / frequency.get(word));
  const sameJob = [];
  for (const [a, b] of pairs) {
    if (inOneCopyGroup(a, b) || !clashHosts(a, b).length) continue;
    const phrases = [];
    for (const [owner, reader] of [[a, b], [b, a]]) {
      for (const phrase of [...triggers(owner.description), ...(owner.name.includes('-') ? [owner.name] : [])]) {
        if (phrase !== reader.name && rare(phrase) && phrasePattern(phrase).test(reader.description)) phrases.push(phrase);
      }
    }
    const shared = [...a.descriptionWords.keys()].filter(word => b.descriptionWords.has(word));
    const total = [...new Set([...a.descriptionWords.keys(), ...b.descriptionWords.keys()])].reduce((sum, word) => sum + weight(word), 0);
    const score = shared.length >= TOPIC_SHARED_WORDS ? shared.reduce((sum, word) => sum + weight(word), 0) / total : 0;
    if (!phrases.length && score < TOPIC_SCORE) continue;
    const both = bothFireIn(a, b);
    sameJob.push({
      a: label(a), b: label(b), score: Number(score.toFixed(2)), phrases: [...new Set(phrases)],
      shared: shared.sort((x, y) => weight(y) - weight(x)).slice(0, 6).map(word => a.descriptionWords.get(word)),
      risk: both.length ? `either can fire in ${both.join(', ')}` : firesAlone(a) || firesAlone(b) ? 'one fires alone' : 'both manual',
    });
  }
  sameJob.sort((x, y) => (y.risk.startsWith('either') - x.risk.startsWith('either')) || y.phrases.length - x.phrases.length || y.score - x.score);

  const firesAndActs = skills.filter(skill => firesAlone(skill) && live(skill) && stands(skill)).map(skill => ({
    skill: label(skill), fires: skill.fires,
    signals: [...skill.actions, ...(WRITE_TOOLS.test(skill.allowedTools) ? [`pre-approved tools: ${skill.allowedTools}`] : [])],
  })).filter(row => row.signals.length);

  // An automatic skill the model cannot match, by a reason that does not depend on wording taste.
  const weakTrigger = [];
  for (const skill of skills.filter(skill => stands(skill) && (live(skill) || Object.values(skill.state).includes('unreachable')))) {
    const reasons = [];
    if (Object.values(skill.state).includes('unreachable')) reasons.push('manual and hidden from the user in Claude Code, so nothing can start it');
    if (firesAlone(skill)) {
      if (!skill.frontmatter) reasons.push('no frontmatter');
      else if (!skill.hasDescription) reasons.push('no description');
      else if (skill.descriptionWords.size < THIN_DESCRIPTION_WORDS) reasons.push(`description has ${skill.descriptionWords.size} content words`);
      if (skill.fires.includes('claude') && skill.description.length > CLAUDE_ENTRY_CHARS) reasons.push(`description is ${skill.description.length} characters and Claude Code cuts it at ${CLAUDE_ENTRY_CHARS}`);
      if (skill.state.claude === 'name-only') reasons.push('set to name-only in Claude Code, so its description is not listed');
      if (skill.fires.includes('cursor') && skill.name !== skill.folder) reasons.push(`name does not match its folder "${skill.folder}", which Cursor requires`);
    }
    if (reasons.length) weakTrigger.push({ skill: label(skill), reasons });
  }

  const drift = skills.filter(skill => live(skill) && stands(skill) && skill.descriptionWords.size >= DRIFT_MIN_WORDS).map(skill => {
    const inBody = [...skill.descriptionWords.keys()].filter(word => skill.bodyWords.has(word)).length;
    return { skill: label(skill), share: Number((inBody / skill.descriptionWords.size).toFixed(2)), missing: [...skill.descriptionWords].filter(([word]) => !skill.bodyWords.has(word)).slice(0, 6).map(([, shown]) => shown) };
  }).filter(row => row.share < DRIFT_SHARE).sort((a, b) => a.share - b.share);

  // The listing each harness puts in front of the model: names and descriptions of the skills that can fire on their own.
  const listing = {};
  for (const host of ['claude', 'codex', 'cursor']) {
    const listed = skills.filter(skill => ['auto', 'name-only'].includes(skill.state[host]));
    if (!listed.length) continue;
    const cost = skill => skill.name.length + (skill.state[host] === 'name-only' ? 0 : host === 'claude' ? Math.min(skill.description.length, CLAUDE_ENTRY_CHARS) : skill.description.length);
    for (const skill of listed) skill.listing = { ...skill.listing, [host]: cost(skill) };
    const chars = listed.reduce((sum, skill) => sum + cost(skill), 0);
    const share = host === 'claude' ? CLAUDE_LISTING_SHARE : host === 'codex' ? CODEX_LISTING_SHARE : null;
    listing[host] = {
      skills: listed.length, chars,
      budgets: share ? WINDOWS.map(tokens => ({ window: tokens, chars: Math.round(tokens * share * CHARS_PER_TOKEN), over: chars > tokens * share * CHARS_PER_TOKEN })) : [],
      ...(host === 'codex' ? { fallbackChars: CODEX_LISTING_FALLBACK_CHARS, overFallback: chars > CODEX_LISTING_FALLBACK_CHARS } : {}),
      largest: [...listed].sort((a, b) => cost(b) - cost(a)).slice(0, 5).map(skill => `${label(skill)} ${cost(skill)}`),
    };
  }

  // Rule and instruction files: lines that force a skill, and skills whose body repeats a file every session already loads.
  const names = [...new Set(skills.map(skill => skill.name))];
  const commands = [];
  const commandFiles = [];
  const checkCommand = (path, file) => {
    if (!file.endsWith('.md')) return;
    commandFiles.push(path);
    if (names.includes(file.slice(0, -3))) commands.push({ command: `/${file.slice(0, -3)}`, path: tilde(path) });
  };
  for (const dir of places(COMMAND_DIRS)) walk(dir, checkCommand);
  const ruleFiles = new Map();
  const addRule = (path, file) => {
    const fields = /\.mdc?$/.test(file) ? parseFrontmatter(read(path) || '').fields : null;
    if (!fields) return;
    const scope = fields.globs || fields.paths || '';
    if (file.endsWith('.md') || fields.alwaysApply === 'true' || scope) ruleFiles.set(path, fields.alwaysApply === 'true' ? '' : scope);
  };
  for (const path of [...projects.flatMap(dir => ALWAYS_ON_FILES.map(file => join(dir, file))), ...USER_ALWAYS_ON.map(inHome)]) ruleFiles.set(path, '');
  const repoRoot = projects.at(-1);
  const nested = existsSync(join(repoRoot, '.git')) ? nestedFiles(repoRoot, ALWAYS_ON_FILES) : [];
  for (const path of nested) if (!ruleFiles.has(path)) ruleFiles.set(path, `${relative(repoRoot, dirname(path))}/`);
  for (const dir of places(RULE_DIRS)) walk(dir, addRule);

  // A name with a hyphen is matched as written. A one-word name is an everyday word, so it counts only where the text
  // says "skill" or writes it as `/name` or in backticks.
  const patterns = new Map(names.map(name => [name, {
    phrase: phrasePattern(name),
    slash: new RegExp(`(?<![\\w/.])/(?:[\\w.-]+:)?${escapeRegex(name)}(?![\\w/-])`),
    nearSkill: new RegExp(`\\bskills?\\b[^.\\n]{0,24}(?<![\\w/-])${escapeRegex(name)}(?![\\w-])|(?<![\\w/-])${escapeRegex(name)}(?![\\w-])[^.\\n]{0,12}\\bskills?\\b`, 'i'),
  }]));
  const marked = (name, text) => /\bskills?\b/i.test(text) || text.includes(`\`${name}\``);
  const namedIn = (name, line, around) => patterns.get(name).slash.test(line) || (patterns.get(name).phrase.test(line) && (name.includes('-') || marked(name, around)));
  // A reference is stricter than a rule line: the name as `/name`, in backticks, beside the word "skill", or a name of three or more words.
  const refersTo = (name, line) => patterns.get(name).slash.test(line) || line.includes(`\`${name}\``) || patterns.get(name).nearSkill.test(line)
    || (name.split('-').length > 2 && patterns.get(name).phrase.test(line));
  const routing = [];
  const repeats = [];
  let rulesRead = 0;
  for (const [path, scope] of ruleFiles) {
    const text = read(path);
    if (text === null) continue;
    rulesRead++;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      const around = [lines[index - 1], line, lines[index + 1]].filter(Boolean).join(' ');
      if (!FORCING.test(around)) return;
      const named = names.filter(name => namedIn(name, line, around));
      if (named.length) routing.push({ path: `${tilde(path)}:${index + 1}`, scope, line: line.trim().slice(0, 160), names: named });
    });
    const ruleWords = words(text);
    for (const skill of skills) {
      if (skill.bodyWords.size < RULE_REPEAT_MIN_WORDS) continue;
      const share = [...skill.bodyWords.keys()].filter(word => ruleWords.has(word)).length / skill.bodyWords.size;
      if (share >= RULE_REPEAT_SHARE) repeats.push({ skill: label(skill), file: tilde(path), share: Number(share.toFixed(2)) });
    }
  }

  // What else names each skill. A skill other skills call cannot go without breaking them.
  const referencedBy = new Map();
  const texts = [
    ...skills.filter(stands).map(skill => ({ from: label(skill), name: skill.name, lines: (read(skill.path) || '').split(/\r?\n/) })),
    ...commandFiles.map(path => ({ from: tilde(path), name: null, lines: (read(path) || '').split(/\r?\n/) })),
  ];
  for (const skill of skills) {
    const callers = texts.filter(other => other.name !== skill.name && other.lines.some(line => refersTo(skill.name, line))).map(other => other.from);
    const rules = routing.filter(row => row.names.includes(skill.name)).map(row => row.path);
    if (callers.length || rules.length) referencedBy.set(skill.id, [...new Set([...callers, ...rules])]);
  }

  const hooks = [];
  const hookFiles = [...places(HOOK_FILES)];
  for (const root of USER_ONLY_ROOTS.map(entry => inHome(entry.sub))) walk(root, (path, file) => { if (file === 'hooks.json') hookFiles.push(path); });
  for (const path of [...new Set(hookFiles)]) {
    const json = readJson(path);
    const events = Object.keys((json && json.hooks) || {}).filter(event => SESSION_EVENTS.test(event));
    if (events.length) hooks.push({ path: tilde(path), events });
  }

  // Use is pinned to one skill where the history allows it: an exact path, a plugin prefix, or the harness that wrote
  // the session. Evidence that fits several skills is counted for each and marked as shared.
  const history = options.history === false ? null : readHistory(home, codexDir, options.days || HISTORY_DAYS, options.now || Date.now());
  const use = new Map(skills.map(skill => [skill.id, { files: new Set(), typed: new Set(), last: null, shared: false }]));
  if (history) {
    const byPath = new Map(skills.flatMap(skill => [[skill.path, skill], [skill.real, skill]]));
    for (const seen of history.uses) {
      let targets;
      if (seen.type === 'path') targets = byPath.has(seen.path) ? [byPath.get(seen.path)] : skills.filter(skill => skill.folder === seen.folder);
      else {
        const named = skills.filter(skill => skill.name === seen.name && (!skill.hosts.length || skill.hosts.includes(seen.host)));
        // Claude Code calls a plugin's skill as `plugin:name`, so a bare name there is not a plugin's skill.
        const narrowed = seen.prefix ? named.filter(skill => skill.plugin === seen.prefix) : seen.host === 'claude' ? named.filter(skill => skill.source !== 'plugin') : [];
        targets = narrowed.length ? narrowed : named;
      }
      for (const skill of targets) {
        const record = use.get(skill.id);
        record.files.add(seen.file);
        if (seen.type === 'typed') record.typed.add(seen.file);
        if (!record.last || seen.day > record.last) record.last = seen.day;
        if (targets.length > 1) record.shared = true;
      }
    }
  }
  const inactive = skill => Object.values(skill.state).length > 0 && !live(skill);

  return {
    scanned, counts: {
      skills: skills.length, firesAlone: skills.filter(firesAlone).length,
      manual: skills.filter(skill => !firesAlone(skill) && !inactive(skill)).length, inactive: skills.filter(inactive).length,
      bySource: Object.fromEntries([...new Set(skills.map(skill => skill.source))].map(source => [source, skills.filter(skill => skill.source === source).length])),
    },
    rules: { read: rulesRead, nestedDepth: NESTED_DEPTH },
    history: history && { days: history.days, sessions: history.files, hosts: history.hosts, oldest: history.oldest },
    listing,
    skills: skills.map(skill => ({
      id: skill.id, name: skill.name, path: tilde(skill.path), source: skill.source, plugin: skill.plugin, hosts: skill.hosts,
      state: skill.state, fires: skill.fires, hiddenFromUser: skill.hiddenFromUser, paths: skill.paths, allowedTools: skill.allowedTools,
      descriptionChars: skill.description.length, listing: skill.listing || {}, listingChars: Math.max(0, ...Object.values(skill.listing || {})), bodyLines: skill.bodyLines, bodyBytes: skill.bodyBytes,
      files: skill.files, fileBytes: skill.bytes, scripts: skill.scripts, brokenLinks: skill.brokenLinks, modified: skill.modified,
      sessions: history ? use.get(skill.id).files.size : null, typed: history ? use.get(skill.id).typed.size : null,
      lastUsed: history ? use.get(skill.id).last : null, useShared: history ? use.get(skill.id).shared : null,
      referencedBy: referencedBy.get(skill.id) || [],
    })),
    sameName, copies, nearName: nearNames, sameJob, firesAndActs, weakTrigger, drift, repeatsRules: repeats, commands, routing, hooks, notLoaded,
    skipped: skipped.map(entry => ({ path: tilde(entry.path), why: entry.why })),
  };
}

/** The scan as JSON. JSON.stringify already escapes the low control characters. This escapes the rest. */
export const toJson = result => JSON.stringify(result, null, 2).replace(UNSAFE_IN_JSON, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

export function report(result) {
  const lines = [];
  const out = { push: (...added) => lines.push(...added.map(printable)) };
  const section = (title, rows, line, limit = 40) => {
    out.push('', `${title} (${rows.length})`);
    rows.slice(0, limit).forEach(row => out.push(`  ${line(row)}`));
    if (rows.length > limit) out.push(`  ... ${rows.length - limit} more. Run with --json for all of them.`);
  };
  const { counts, history } = result;
  out.push(`${counts.skills} skills: ${counts.firesAlone} can fire on their own, ${counts.manual} run by name only, ${counts.inactive} are off, shadowed, or unreachable`);
  out.push(`sources: ${Object.entries(counts.bySource).map(([source, count]) => `${count} ${source}`).join(', ') || 'none'}`);
  out.push(`scanned ${result.scanned.length} folders: ${result.scanned.join(', ') || 'none found'}`);
  out.push(`read ${result.rules.read} rule and instruction file${result.rules.read === 1 ? '' : 's'}, nested ones down to ${result.rules.nestedDepth} folders below the repo root`);
  out.push(history
    ? `use: ${history.sessions} session file${history.sessions === 1 ? '' : 's'} from the last ${history.days} days${history.hosts.length ? ` (${history.hosts.join(', ')}), oldest ${history.oldest}` : ''}. A count of 0 means no file named the skill.`
    : 'use: not read (--no-history)');
  if (result.notLoaded.length) out.push(`left out ${result.notLoaded.length} skill files in plugin folders the harness does not scan. --json lists them.`);
  if (result.skipped.length) out.push(`INCOMPLETE: ${result.skipped.length} paths were not read. See NOT SCANNED.`);

  section('LISTING THE MODEL SEES', Object.entries(result.listing), ([host, row]) => `${host}: ${row.skills} skills, ${row.chars} characters`
    + row.budgets.map(budget => `. Budget at a ${budget.window >= 1e6 ? `${budget.window / 1e6}M` : `${budget.window / 1e3}K`} window is about ${budget.chars}${budget.over ? ' (OVER)' : ''}`).join('')
    + (row.fallbackChars ? `. ${row.fallbackChars} when the window is unknown${row.overFallback ? ' (OVER)' : ''}` : '')
    + `. Largest: ${row.largest.join(', ')}`);
  const fires = skill => (skill.fires.length ? `auto in ${skill.fires.join('+')}`
    : Object.values(skill.state).length && Object.values(skill.state).every(state => ['off', 'shadowed', 'unreachable'].includes(state)) ? [...new Set(Object.values(skill.state))].join('+') : 'manual');
  const used = skill => (skill.sessions === null ? '' : `  used ${skill.sessions}${skill.useShared ? ' (shared with a same-named skill)' : ''}${skill.lastUsed ? ` (last ${skill.lastUsed})` : ''}`);
  section('SKILLS', result.skills, skill => `${skill.name}#${skill.id}  ${skill.source}${skill.plugin ? `:${skill.plugin}` : ''}  ${fires(skill)}`
    + `  listing ${skill.listingChars}  body ${skill.bodyLines} lines  files ${skill.files}${used(skill)}  ${skill.path}`, 300);
  section('SAME NAME', result.sameName, row => `${row.skills.join(' = ')}  ${row.notes.join(' ')}`);
  section('COPIES', result.copies, row => `${row.skills.join(' = ')}  ${row.identical ? 'identical' : 'near copies'}, newest ${row.newest}. ${row.loadsTwo.length ? `Loaded twice by ${row.loadsTwo.join(', ')}` : 'No harness loads two of these'}`);
  section('NEAR NAME', result.nearName, row => `${row.a} ~ ${row.b}  (${row.why})`);
  section('SAME JOB', result.sameJob, row => `${row.a} ~ ${row.b}  ${row.risk}  ${row.phrases.length ? `shares "${row.phrases.join('", "')}"` : `score ${row.score}`}  [${row.shared.join(', ')}]`);
  section('FIRES ALONE AND ACTS', result.firesAndActs, row => `${row.skill}  auto in ${row.fires.join('+')}  ${row.signals.join('; ')}`);
  section('WEAK TRIGGER', result.weakTrigger, row => `${row.skill}  ${row.reasons.join('; ')}`);
  section('DESCRIPTION DRIFT', result.drift, row => `${row.skill}  ${Math.round(row.share * 100)}% of the description's words are in the body. Missing: ${row.missing.join(', ')}`);
  section('REPEATS A RULE FILE', result.repeatsRules, row => `${row.skill}  ${Math.round(row.share * 100)}% of its words are in ${row.file}`);
  section('REFERENCED BY', result.skills.filter(skill => skill.referencedBy.length), skill => `${skill.name}#${skill.id}  <-  ${skill.referencedBy.slice(0, 6).join(', ')}${skill.referencedBy.length > 6 ? `, +${skill.referencedBy.length - 6}` : ''}`);
  section('BROKEN LINKS', result.skills.filter(skill => skill.brokenLinks.length), skill => `${skill.name}#${skill.id}  ${skill.brokenLinks.join(', ')}`);
  section('COMMAND WITH A SKILL\'S NAME', result.commands, row => `${row.command}  ${row.path}`);
  section('RULE LINE THAT NAMES A SKILL', result.routing, row => `${row.path}${row.scope ? `  (only for ${row.scope})` : ''}  [${row.names.join(', ')}]  ${row.line}`);
  section('SESSION HOOK', result.hooks, row => `${row.path}  ${row.events.join(', ')}`);
  section('NOT SCANNED', result.skipped, row => `${row.path}  (${row.why})`);
  return lines.join('\n');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = scan(options);
    console.log(options.json ? toJson(result) : report(result));
  } catch (error) {
    console.error(error.message.split('\n').map(printable).join('\n'));
    process.exit(1);
  }
}
