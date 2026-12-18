#!/usr/bin/env node
// Lists every skill, command, subagent, rule, and hook on this machine that an agent could load in place of a pstack
// skill, or that a pstack skill could answer for. It judges nothing: SKILL.md says what to read and prove next.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_DEPTH = 7;
const COPY_SIMILARITY = 0.5;
const TOPIC_SCORE = 0.2;
const TOPIC_SHARED_WORDS = 3;
const RARE_PHRASE_SKILLS = 5;
const SKIP_DIRS = new Set(['node_modules', '.git', 'evals']);
const SKILL_ROOTS = ['.cursor/skills', '.claude/skills', '.codex/skills', '.agents/skills'];
const PLUGIN_ROOTS = ['.cursor/plugins', '.claude/plugins', '.codex/plugins'];
const USER_ONLY_ROOTS = ['.cursor/skills-cursor', ...PLUGIN_ROOTS];
const COMMAND_DIRS = ['.cursor/commands', '.claude/commands', '.codex/prompts'];
const AGENT_DIRS = ['.cursor/agents', '.claude/agents', '.codex/agents'];
const ALWAYS_ON_FILES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'CLAUDE.local.md', '.cursorrules'];
const USER_ALWAYS_ON = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.codex/AGENTS.override.md'];
const RULE_DIRS = ['.cursor/rules', '.claude/rules'];
const HOOK_FILES = ['.cursor/hooks.json', '.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json'];
const SESSION_EVENTS = /sessionstart|session_start|beforesubmitprompt|userpromptsubmit/i;
const FORCING = /\b(always|must|never|before|first|every|required|mandatory)\b/i;
const STOP = new Set(('a an and any are as at be before but by can do does each for from has have how if in into is it its '
  + 'more not of on one only or other out over run runs so than that the their them then these this to up use used uses '
  + 'user users using what when where which who why will with without you your skill skills agent agents').split(' '));

function parseArgs(argv) {
  const args = { roots: [], json: false, cwd: process.cwd(), home: homedir(), pstack: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json') args.json = true;
    else if (flag === '--root') args.roots.push(resolve(argv[++i]));
    else if (flag === '--pstack') args.pstack = resolve(argv[++i]);
    else if (flag === '--cwd') args.cwd = resolve(argv[++i]);
    else if (flag === '--home') args.home = resolve(argv[++i]);
    else throw new Error(`Unknown argument ${flag}. Use --pstack <dir>, --root <dir>, --cwd <dir>, --home <dir>, --json.`);
  }
  return args;
}

function read(path) {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}

function isDir(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function unquote(value) {
  const text = value.trim();
  if (text.length > 1 && text[0] === '"' && text.at(-1) === '"') return text.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (text.length > 1 && text[0] === "'" && text.at(-1) === "'") return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

/** Top-level `key: value` pairs of a YAML frontmatter block, with folded and literal block scalars joined to one line. */
export function parseFrontmatter(text) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const fields = {};
  if (!match) return { fields, body: text };
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const pair = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!pair) continue;
    let value = pair[2];
    if (/^[>|][+-]?\s*$/.test(value) || value === '') {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim());
      value = block.join(' ').trim();
    }
    fields[pair[1]] = unquote(value);
  }
  return { fields, body: text.slice(match[0].length) };
}

function walk(dir, visit, depth = 0, seen = new Set()) {
  let real;
  try { real = realpathSync(dir); } catch { return; }
  if (seen.has(real) || depth > MAX_DEPTH) return;
  seen.add(real);
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (isDir(path)) {
      if (!SKIP_DIRS.has(entry.name)) walk(path, visit, depth + 1, seen);
    } else visit(path, entry.name);
  }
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

function phrasePattern(phrase) {
  return new RegExp(`(?<![\\w/-])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i');
}

function nearestVersion(path, stop) {
  for (let dir = dirname(path); dir.length >= stop.length && dir !== dirname(dir); dir = dirname(dir)) {
    for (const manifest of ['.cursor-plugin/plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'plugin.json', 'package.json']) {
      const text = read(join(dir, manifest));
      if (!text) continue;
      try {
        const json = JSON.parse(text);
        if (json.version) return { version: String(json.version), plugin: json.name ? String(json.name) : basename(dir), dir };
      } catch { /* not a manifest */ }
    }
  }
  return null;
}

function loadSkill(path, root) {
  const text = read(path);
  if (text === null) return null;
  const { fields, body } = parseFrontmatter(text);
  const folder = basename(dirname(path));
  const name = (fields.name || folder).trim();
  return {
    name, folder, path, root,
    real: realpathSync(path),
    description: fields.description || '',
    byNameOnly: fields['disable-model-invocation'] === 'true',
    hash: createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 12),
    bodyWords: words(body),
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

const holdsPstack = dir => existsSync(join(dir, 'skills', 'poteto-mode', 'SKILL.md'));

/** The pstack folder to compare against: the one named, the one this script sits in, or the only one a harness installed. */
export function findPstack(named, home, scriptDir) {
  const hint = 'Pass --pstack <the folder that holds skills/poteto-mode/SKILL.md>.';
  if (named) {
    if (!holdsPstack(named)) throw new Error(`No pstack skills under ${named}. ${hint}`);
    return named;
  }
  const own = resolve(scriptDir, '..', '..', '..');
  if (holdsPstack(own)) return own;
  const installs = new Map();
  for (const root of PLUGIN_ROOTS.map(sub => join(home, sub))) {
    walk(root, (path, file) => {
      const dir = resolve(dirname(path), '..', '..');
      if (file === 'SKILL.md' && basename(dirname(path)) === 'poteto-mode' && holdsPstack(dir)) installs.set(realpathSync(dir), dir);
    });
  }
  const found = [...installs.values()].sort();
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new Error(`No pstack install under ${PLUGIN_ROOTS.map(sub => `~/${sub}`).join(', ')}. ${hint}`);
  throw new Error(`Found ${found.length} pstack installs:\n${found.map(dir => `  ${dir}`).join('\n')}\nPass --pstack with the one your harness loads.`);
}

export function scan(options) {
  const { home, cwd } = options;
  const pstack = findPstack(options.pstack, home, dirname(fileURLToPath(import.meta.url)));
  const pstackReal = realpathSync(pstack);
  const tilde = path => (path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path);
  const projects = projectDirs(cwd);
  const places = dirs => [...projects.flatMap(dir => dirs.map(sub => join(dir, sub))), ...dirs.map(sub => join(home, sub))];

  const reference = [];
  walk(join(pstack, 'skills'), (path, file) => { if (file === 'SKILL.md') { const skill = loadSkill(path, pstack); if (skill) reference.push(skill); } });
  const referenceByName = new Map(reference.map(skill => [skill.name, skill]));
  const referenceAgents = [];
  walk(join(pstack, 'agents'), (path, file) => { if (file.endsWith('.md')) referenceAgents.push(parseFrontmatter(read(path) || '').fields.name || file.slice(0, -3)); });

  const roots = [...new Set([
    ...places(SKILL_ROOTS), ...USER_ONLY_ROOTS.map(sub => join(home, sub)),
    ...(process.env.CODEX_HOME ? [join(process.env.CODEX_HOME, 'skills')] : []), ...options.roots,
  ])];
  const scanned = [];
  const others = [];
  const seenReal = new Set(reference.map(skill => skill.real));
  for (const root of roots) {
    if (!isDir(root)) continue;
    scanned.push(tilde(root));
    walk(root, (path, file) => {
      if (file !== 'SKILL.md') return;
      const skill = loadSkill(path, root);
      if (!skill || seenReal.has(skill.real) || skill.real.startsWith(pstackReal + sep)) return;
      seenReal.add(skill.real);
      others.push(skill);
    });
  }

  const copies = [];
  const strangers = [];
  for (const skill of others) {
    const twin = referenceByName.get(skill.name);
    const similarity = twin ? jaccard(twin.bodyWords, skill.bodyWords) : 0;
    if (twin && (skill.hash === twin.hash || similarity >= COPY_SIMILARITY)) copies.push({ skill, twin, similarity });
    else strangers.push(skill);
  }
  const show = skill => ({ name: skill.name, path: tilde(skill.path), fires: skill.byNameOnly ? 'by name only' : 'on its own' });

  const installs = new Map();
  for (const { skill, twin } of copies) {
    const info = nearestVersion(skill.path, skill.root);
    const key = tilde(info ? info.dir : skill.root);
    const install = installs.get(key) || { install: key, version: info ? info.version : 'unknown', skills: 0, differ: [], firesOnItsOwn: [] };
    install.skills++;
    if (skill.hash !== twin.hash) install.differ.push(skill.name);
    if (twin.byNameOnly && !skill.byNameOnly) install.firesOnItsOwn.push(skill.name);
    installs.set(key, install);
  }

  const sameName = strangers.filter(skill => referenceByName.has(skill.name) || referenceByName.has(skill.folder))
    .map(skill => ({ pstack: referenceByName.has(skill.name) ? skill.name : skill.folder, other: show(skill) }));
  const sameNameReal = new Set(sameName.map(pair => pair.other.path));
  const near = [];
  for (const skill of strangers) {
    if (sameNameReal.has(tilde(skill.path))) continue;
    for (const twin of reference) {
      const why = nearName(twin.name, skill.name);
      if (why) near.push({ pstack: twin.name, other: show(skill), why });
    }
  }

  const everyDescription = [...reference, ...strangers].map(skill => skill.description.toLowerCase());
  const rare = phrase => {
    const pattern = phrasePattern(phrase);
    return everyDescription.filter(description => pattern.test(description)).length <= RARE_PHRASE_SKILLS;
  };
  const claimed = [];
  const claim = (owner, ownerSide, phrases, readers, readerSide) => {
    for (const phrase of phrases) {
      if (!rare(phrase)) continue;
      const pattern = phrasePattern(phrase);
      for (const reader of readers) {
        if (!pattern.test(reader.description)) continue;
        claimed.push({ phrase, [ownerSide]: ownerSide === 'pstack' ? owner.name : show(owner), [readerSide]: readerSide === 'pstack' ? reader.name : show(reader), offeredBy: ownerSide });
      }
    }
  };
  for (const twin of reference) claim(twin, 'pstack', [...triggers(twin.description), ...(twin.name.includes('-') ? [twin.name] : [])], strangers, 'other');
  for (const skill of strangers) claim(skill, 'other', [...triggers(skill.description), ...(skill.name.includes('-') ? [skill.name] : [])], reference, 'pstack');
  const bareNames = reference.filter(twin => !twin.name.includes('-')).map(twin => twin.name).filter(rare);
  for (const name of bareNames) claim(referenceByName.get(name), 'pstack', [name], strangers, 'other');

  const frequency = new Map();
  const described = [...reference, ...strangers].map(skill => ({ skill, set: words(skill.description) }));
  for (const { set } of described) for (const word of set.keys()) frequency.set(word, (frequency.get(word) || 0) + 1);
  const weight = word => Math.log(1 + described.length / frequency.get(word));
  const topic = [];
  for (const twin of described.slice(0, reference.length)) {
    for (const other of described.slice(reference.length)) {
      const shared = [...twin.set.keys()].filter(word => other.set.has(word));
      if (shared.length < TOPIC_SHARED_WORDS) continue;
      const total = [...new Set([...twin.set.keys(), ...other.set.keys()])].reduce((sum, word) => sum + weight(word), 0);
      const score = shared.reduce((sum, word) => sum + weight(word), 0) / total;
      if (score >= TOPIC_SCORE) topic.push({ score: Number(score.toFixed(2)), pstack: twin.skill.name, other: show(other.skill), shared: shared.sort((a, b) => weight(b) - weight(a)).slice(0, 6).map(word => twin.set.get(word)) });
    }
  }
  topic.sort((a, b) => b.score - a.score);

  const names = new Set(reference.map(skill => skill.name));
  const commands = [];
  for (const dir of places(COMMAND_DIRS)) {
    walk(dir, (path, file) => {
      if (!file.endsWith('.md')) return;
      const stem = file.slice(0, -3);
      const hit = names.has(stem) ? 'same name' : reference.map(twin => nearName(twin.name, stem) && `near ${twin.name}`).find(Boolean);
      if (hit) commands.push({ command: `/${stem}`, path: tilde(path), why: hit });
    });
  }
  const agents = [];
  for (const dir of [...places(AGENT_DIRS), ...USER_ONLY_ROOTS.map(sub => join(home, sub))]) {
    walk(dir, (path, file) => {
      if (!file.endsWith('.md') || basename(dirname(path)) !== 'agents' || realpathSync(path).startsWith(pstackReal + sep)) return;
      const name = parseFrontmatter(read(path) || '').fields.name || file.slice(0, -3);
      if (referenceAgents.includes(name)) agents.push({ agent: name, path: tilde(path) });
    });
  }

  const alwaysOnFiles = [...projects.flatMap(dir => ALWAYS_ON_FILES.map(file => join(dir, file))), ...USER_ALWAYS_ON.map(file => join(home, file))];
  for (const dir of places(RULE_DIRS)) {
    walk(dir, (path, file) => {
      if (file.endsWith('.md')) alwaysOnFiles.push(path);
      if (file.endsWith('.mdc') && parseFrontmatter(read(path) || '').fields.alwaysApply === 'true') alwaysOnFiles.push(path);
    });
  }
  const strangerNames = [...new Set(strangers.map(skill => skill.name))].filter(name => name.includes('-') || name.length > 5);
  const routing = [];
  for (const path of [...new Set(alwaysOnFiles)]) {
    const text = read(path);
    if (text === null || basename(path) === 'pstack-models.mdc' || basename(path) === 'pstack-models.md') continue;
    text.split(/\r?\n/).forEach((line, index) => {
      if (!FORCING.test(line)) return;
      const named = strangerNames.filter(name => phrasePattern(name).test(line));
      const pstackNamed = [...names].filter(name => (name.includes('-') || /skill|\//i.test(line)) && phrasePattern(name).test(line));
      if (named.length || pstackNamed.length) routing.push({ path: `${tilde(path)}:${index + 1}`, line: line.trim().slice(0, 160), names: [...named, ...pstackNamed.map(name => `pstack ${name}`)] });
    });
  }

  const hooks = [];
  const hookFiles = [...places(HOOK_FILES)];
  for (const root of USER_ONLY_ROOTS.map(sub => join(home, sub))) walk(root, (path, file) => { if (file === 'hooks.json') hookFiles.push(path); });
  for (const path of [...new Set(hookFiles)]) {
    const text = read(path);
    if (!text) continue;
    let json;
    try { json = JSON.parse(text); } catch { continue; }
    const events = Object.keys(json.hooks || {}).filter(event => SESSION_EVENTS.test(event));
    if (events.length) hooks.push({ path: tilde(path), events, pstack: realpathSync(path).startsWith(pstackReal + sep) || /pstack|poteto/i.test(text) });
  }

  const version = nearestVersion(join(pstack, 'skills', 'poteto-mode', 'SKILL.md'), pstack);
  return {
    pstack: { path: tilde(pstack), version: version ? version.version : 'unknown', skills: reference.length, agents: referenceAgents },
    scanned, found: { other: strangers.length, pstackCopies: copies.length },
    sameName, copies: [...installs.values()], nearName: near, claimed, topic, commands, agents, routing, hooks,
  };
}

function report(result) {
  const out = [];
  const section = (title, rows, line, limit = 40) => {
    out.push('', `${title} (${rows.length})`);
    rows.slice(0, limit).forEach(row => out.push(`  ${line(row)}`));
    if (rows.length > limit) out.push(`  ... ${rows.length - limit} more. Run with --json for all of them.`);
  };
  const other = skill => `${skill.name} (${skill.path}, fires ${skill.fires})`;
  out.push(`pstack ${result.pstack.version} at ${result.pstack.path}: ${result.pstack.skills} skills`);
  out.push(`scanned ${result.scanned.length} folders: ${result.scanned.join(', ') || 'none found'}`);
  out.push(`found ${result.found.other} other skills and ${result.found.pstackCopies} copies of pstack skills`);
  section('SAME NAME', result.sameName, row => `${row.pstack} = ${other(row.other)}`);
  section('SECOND COPY OF PSTACK', result.copies, row => `${row.install}  version ${row.version}  ${row.skills} skills`
    + `  ${row.differ.length} differ${row.differ.length ? `: ${row.differ.slice(0, 8).join(', ')}` : ''}`
    + (row.firesOnItsOwn.length ? `  FIRES ON ITS OWN: ${row.firesOnItsOwn.join(', ')}` : ''));
  section('NEAR NAME', result.nearName, row => `${row.pstack} ~ ${other(row.other)}  (${row.why})`);
  section('CLAIMED PHRASE', result.claimed, row => (row.offeredBy === 'pstack'
    ? `"${row.phrase}" triggers pstack ${row.pstack}. Also in the description of ${other(row.other)}`
    : `"${row.phrase}" triggers ${other(row.other)}. Also in the description of pstack ${row.pstack}`));
  section('SAME TOPIC', result.topic, row => `${row.score}  ${row.pstack} ~ ${other(row.other)}  [${row.shared.join(', ')}]`, 30);
  section('COMMAND', result.commands, row => `${row.command}  ${row.path}  (${row.why})`);
  section('SUBAGENT', result.agents, row => `${row.agent}  ${row.path}`);
  section('ALWAYS-ON LINE THAT NAMES A SKILL', result.routing, row => `${row.path}  [${row.names.join(', ')}]  ${row.line}`);
  section('SESSION HOOK', result.hooks, row => `${row.path}  ${row.events.join(', ')}${row.pstack ? '  (pstack)' : ''}`);
  return out.join('\n');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = scan(options);
    console.log(options.json ? JSON.stringify(result, null, 2) : report(result));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
