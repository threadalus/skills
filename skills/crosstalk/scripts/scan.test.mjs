// Run with `node --test <skill dir>/scripts/scan.test.mjs`. Builds a throwaway home, project, and pstack, plants one clash of
// each kind, and checks that the scan reports every one of them and nothing for the skills that are fine.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findPstack, nearName, parseFrontmatter, printable, report, scan, toJson, triggers } from './scan.mjs';

const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const skill = (name, description, body, byNameOnly = true) =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${byNameOnly ? 'disable-model-invocation: true\n' : ''}---\n\n# ${name}\n\n${body}\n`;
const UNSLOP = 'Cut hedges, filler, and stock phrases from the draft. Keep every fact. Read the result aloud once and cut what you would not say.';

function plant() {
  const top = mkdtempSync(join(tmpdir(), 'crosstalk-'));
  const [pstack, home, project] = [join(top, 'pstack'), join(top, 'home'), join(top, 'project')];
  put(join(pstack, 'plugin.json'), '{"name":"pstack","version":"1.0.0"}');
  put(join(pstack, 'skills/poteto-mode/SKILL.md'), skill('poteto-mode', 'Use for /poteto-mode.', 'Pick a playbook.'));
  put(join(pstack, 'skills/tdd/SKILL.md'), skill('tdd', 'Use only when asked for TDD or a failing test.', 'Write the failing test first.'));
  put(join(pstack, 'skills/unslop/SKILL.md'), skill('unslop', 'Cut AI tells from any writing.', UNSLOP));
  put(join(pstack, 'skills/interrogate/SKILL.md'), skill('interrogate', 'Use for "interrogate", "adversarial review", or "find blind spots".', 'Spawn reviewers.'));
  put(join(pstack, 'skills/how/SKILL.md'), skill('how', 'Use for "how does X work" and code walkthroughs.', 'Trace the code.'));
  put(join(pstack, 'skills/no-prose/SKILL.md'), skill('no-prose', 'Audit unstructured agent-facing prose, replace enforceable rules with lints, and prune remaining text by blinded ablation.', 'Inventory.'));
  put(join(pstack, 'agents/comment-sicko.md'), '---\nname: comment-sicko\n---\nReview comments.\n');

  put(join(home, '.claude/skills/tdd/SKILL.md'), skill('tdd', 'Red, green, refactor for every feature.', 'Always start from a red bar and never skip the refactor step afterwards.', false));
  put(join(home, '.cursor/skills/test-driven-development/SKILL.md'), skill('test-driven-development', 'Strict cycle for new code.', 'Cycle.', false));
  put(join(home, '.cursor/plugins/cache/old/plugin.json'), '{"name":"pstack","version":"0.9.0"}');
  put(join(home, '.cursor/plugins/cache/old/skills/unslop/SKILL.md'), skill('unslop', 'Cut AI tells from any writing.', `${UNSLOP} Then stop.`, false));
  put(join(home, '.codex/skills/reviewer-pro/SKILL.md'), skill('reviewer-pro', 'Runs an adversarial review of a diff before merge.', 'Review.', false));
  put(join(home, '.agents/skills/doc-pruner/SKILL.md'), skill('doc-pruner', 'Prune agent-facing prose and turn enforceable rules into lints, then test what is left by blinded ablation.', 'Prune.', false));
  put(join(home, '.claude/skills/invoice-maker/SKILL.md'), skill('invoice-maker', 'Build a PDF invoice from a spreadsheet of line items.', 'Invoice.', false));
  put(join(home, '.cursor/hooks.json'), '{"hooks":{"sessionStart":[{"command":"echo use reviewer-pro"}]}}');

  put(join(project, '.git/HEAD'), 'ref: refs/heads/main\n');
  put(join(project, '.cursor/commands/how.md'), 'Explain the code.\n');
  put(join(project, '.claude/agents/comment-sicko.md'), '---\nname: comment-sicko\n---\nMine.\n');
  put(join(project, 'AGENTS.md'), '# Rules\n\nAlways run the reviewer-pro skill before any merge.\nKeep functions short.\n');
  put(join(project, '.cursor/rules/style.mdc'), '---\nalwaysApply: false\n---\nYou must use reviewer-pro.\n');
  return { top, options: { pstack, home, cwd: project, roots: [] } };
}

test('one clash of each kind is reported, and an unrelated skill is not', () => {
  const { top, options } = plant();
  try {
    const result = scan(options);
    assert.deepEqual(result.sameName.map(pair => [pair.pstack, pair.other.fires]), [['tdd', 'on its own']]);
    assert.deepEqual(result.copies.map(copy => [copy.version, copy.differ, copy.firesOnItsOwn]), [['0.9.0', ['unslop'], ['unslop']]]);
    assert.deepEqual(result.nearName.map(pair => [pair.pstack, pair.other.name]), [['tdd', 'test-driven-development']]);
    assert.ok(result.claimed.some(hit => hit.phrase === 'adversarial review' && hit.pstack === 'interrogate' && hit.other.name === 'reviewer-pro'));
    assert.deepEqual(result.topic.map(pair => [pair.pstack, pair.other.name]), [['no-prose', 'doc-pruner']]);
    assert.deepEqual(result.commands.map(command => [command.command, command.why]), [['/how', 'same name']]);
    assert.deepEqual(result.agents.map(agent => agent.agent), ['comment-sicko']);
    assert.deepEqual(result.routing.map(line => line.names), [['reviewer-pro']]);
    assert.deepEqual(result.hooks.map(hook => hook.events), [['sessionStart']]);
    assert.ok(!JSON.stringify(result).includes('invoice-maker'));
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('a pstack with no clashes reports none', () => {
  const { top, options } = plant();
  try {
    rmSync(options.home, { recursive: true, force: true });
    rmSync(options.cwd, { recursive: true, force: true });
    mkdirSync(options.cwd, { recursive: true });
    const result = scan(options);
    for (const key of ['sameName', 'copies', 'nearName', 'claimed', 'topic', 'commands', 'agents', 'routing', 'hooks', 'skipped']) assert.deepEqual(result[key], [], key);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('frontmatter: quoted, plain, and folded values', () => {
  const { fields } = parseFrontmatter('---\nname: a-b\ndescription: >-\n  Line one\n  line two.\ndisable-model-invocation: true\nother: "say \\"hi\\""\n---\nBody\n');
  assert.deepEqual(fields, { name: 'a-b', description: 'Line one line two.', 'disable-model-invocation': 'true', other: 'say "hi"' });
});

test('near names and trigger phrases', () => {
  assert.equal(nearName('tdd', 'test-driven-development'), 'one is the initials of the other');
  assert.equal(nearName('unslop', 'deslop'), '2 letters apart');
  assert.equal(nearName('tdd', 'tdd-workflow'), 'one name is the start or end of the other');
  assert.equal(nearName('how', 'why'), null);
  assert.deepEqual(triggers(`Use for /arena, 'arena this', or "throw it in the arena". Don't match it's.`), ['arena this', 'throw it in the arena', '/arena']);
});

test('outside pstack, the scan uses the one install it finds and stops when it finds two', () => {
  const { top, options } = plant();
  try {
    const scriptDir = join(top, 'elsewhere/skills/crosstalk/scripts');
    rmSync(join(options.home, '.cursor/plugins'), { recursive: true, force: true });
    assert.throws(() => findPstack(null, options.home, scriptDir), /No pstack install under/);
    const cursorCopy = join(options.home, '.cursor/plugins/cache/pstack');
    cpSync(options.pstack, cursorCopy, { recursive: true });
    assert.equal(findPstack(null, options.home, scriptDir), cursorCopy);
    cpSync(options.pstack, join(options.home, '.claude/plugins/cache/pstack'), { recursive: true });
    assert.throws(() => findPstack(null, options.home, scriptDir), /Found 2 pstack installs/);
    assert.equal(findPstack(options.pstack, options.home, scriptDir), options.pstack);
    rmSync(join(options.home, '.cursor/plugins'), { recursive: true, force: true });
    rmSync(join(options.home, '.claude/plugins'), { recursive: true, force: true });
    const codexCopy = join(top, 'codex-home/plugins/cache/pstack');
    cpSync(options.pstack, codexCopy, { recursive: true });
    assert.equal(findPstack(null, options.home, scriptDir, join(top, 'codex-home')), codexCopy);
    assert.throws(() => findPstack(null, options.home, scriptDir), /No pstack install under/);
    assert.throws(() => findPstack(join(top, 'missing'), options.home, scriptDir), /No pstack skills under/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

/** Plants the standard home and project, adds the files a test names, scans, and cleans up. */
function scanWith(files, check, extra = {}) {
  const { top, options } = plant();
  try {
    for (const [path, text] of Object.entries(files)) put(join(top, path), text);
    const scanOptions = { ...options, ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, join(top, value)])) };
    check(scan(scanOptions), top);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
}
const routed = (result, file) => result.routing.filter(row => row.path.includes(file)).map(row => [row.names.join(' '), row.scope]);

test('text from scanned files cannot drive the terminal', () => {
  scanWith({ 'project/CLAUDE.md': 'Always run reviewer-pro \x1b[2J\x1b[H first \u009b31m \u202e.\n' }, result => {
    const text = report(result);
    assert.ok(!/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/.test(text), 'the report holds a raw control character');
    assert.ok(text.includes('reviewer-pro \\x1b[2J\\x1b[H first'));
    const json = toJson(result);
    assert.ok(!/[\x7f-\x9f\u202e]/.test(json), 'the JSON holds a raw control character');
    assert.equal(JSON.parse(json).routing.find(row => row.path.includes('CLAUDE.md')).line.includes('\u009b'), true);
  });
  assert.equal(printable('a\rb\tc\nd'), 'a\\x0db\\x09c\\x0ad');
});

test('a folder too deep to read is listed, and the report says the scan is incomplete', () => {
  scanWith({ [`home/.claude/skills/${'level/'.repeat(13)}deep-skill/SKILL.md`]: skill('deep-skill', 'Deep.', 'Deep.', false) }, result => {
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0].why, /^more than \d+ folders deep$/);
    assert.match(report(result), /INCOMPLETE: 1 paths were not read[\s\S]*NOT SCANNED \(1\)/);
  });
});

test('a folder that cannot be opened is listed', { skip: process.getuid?.() === 0 ? 'root can open every folder' : false }, () => {
  const { top, options } = plant();
  const locked = join(options.home, '.claude/skills/locked');
  try {
    put(join(locked, 'inner/SKILL.md'), skill('inner', 'Locked.', 'Locked.', false));
    chmodSync(locked, 0o000);
    assert.deepEqual(scan(options).skipped.map(entry => entry.why), ['EACCES']);
  } finally {
    chmodSync(locked, 0o755);
    rmSync(top, { recursive: true, force: true });
  }
});

test('a Codex home outside the home folder is scanned', () => {
  scanWith({
    'codex/prompts/how.md': 'Explain.\n',
    'codex/agents/sicko.toml': 'name = "comment-sicko"\ndescription = "Mine."\ndeveloper_instructions = "Review."\n',
    'codex/AGENTS.md': 'You must run reviewer-pro on every diff.\n',
  }, result => {
    assert.ok(result.commands.some(row => row.path.endsWith('codex/prompts/how.md')));
    assert.ok(result.agents.some(row => row.path.endsWith('codex/agents/sicko.toml')));
    assert.deepEqual(routed(result, 'codex/AGENTS.md'), [['reviewer-pro', '']]);
  }, { codexHome: 'codex' });
});

test('a Codex subagent in a TOML file is compared by its name key', () => {
  scanWith({ 'project/.codex/agents/reviewer.toml': 'name = "comment-sicko"\ndescription = "Mine."\ndeveloper_instructions = "Review."\n' }, result => {
    assert.ok(result.agents.some(row => row.agent === 'comment-sicko' && row.path.endsWith('reviewer.toml')));
  });
});

test('a pstack-models rule keeps its lines about other skills', () => {
  scanWith({ 'project/.cursor/rules/pstack-models.mdc': '---\nalwaysApply: true\n---\nAlways use reviewer-pro for the review role.\nThe interrogate skill must use two model families.\n' }, result => {
    assert.deepEqual(routed(result, 'pstack-models.mdc'), [['reviewer-pro', '']]);
  });
});

test('a short plain name counts only where the text marks it as a skill', () => {
  scanWith({
    'home/.claude/skills/debug/SKILL.md': skill('debug', 'Find the fault.', 'Bisect.', false),
    'project/CLAUDE.md': [
      'Always use the debug skill first.', '',
      'Always debug before you commit.', '',
      'Every change starts with /how.', '',
      'Explain how it works before every change.', '',
      'You must `interrogate` each diff.', '',
    ].join('\n'),
  }, result => {
    assert.deepEqual(result.routing.filter(row => row.path.includes('CLAUDE.md')).map(row => [row.path.split(':').pop(), row.names.join(' ')]),
      [['1', 'debug'], ['5', 'pstack how'], ['9', 'pstack interrogate']]);
  });
});

test('commands and rules inside another plugin are checked', () => {
  scanWith({
    'home/.claude/plugins/cache/other/commands/how.md': 'Explain.\n',
    'home/.claude/plugins/cache/other/rules/review.mdc': '---\nalwaysApply: true\n---\nAlways use reviewer-pro.\n',
  }, result => {
    assert.ok(result.commands.some(row => row.path.endsWith('other/commands/how.md') && row.why === 'same name'));
    assert.deepEqual(routed(result, 'other/rules/review.mdc'), [['reviewer-pro', '']]);
  });
});

test('an instruction file in a subfolder is read and shown with its folder', () => {
  scanWith({
    'project/packages/api/AGENTS.md': 'Always run reviewer-pro here.\n',
    'project/node_modules/pkg/AGENTS.md': 'Always run reviewer-pro here.\n',
    'project/a/b/c/d/e/AGENTS.md': 'Always run reviewer-pro here.\n',
  }, result => {
    assert.deepEqual(routed(result, 'AGENTS.md').filter(([, scope]) => scope), [['reviewer-pro', 'packages/api/']]);
  });
});

test('a rule split across two lines is found', () => {
  scanWith({ 'project/CLAUDE.md': 'Before any merge,\nrun reviewer-pro.\n\nNotes.\n\nreviewer-pro is installed.\n' }, result => {
    assert.deepEqual(result.routing.filter(row => row.path.includes('CLAUDE.md')).map(row => row.path.split(':').pop()), ['2']);
  });
});

test('a rule limited to some files is read and shown with its file patterns', () => {
  scanWith({
    'project/.cursor/rules/scoped.mdc': '---\nglobs: src/**/*.ts\nalwaysApply: false\n---\nYou must use reviewer-pro.\n',
    'project/.claude/rules/api.md': '---\npaths: api/**\n---\nYou must use reviewer-pro.\n',
  }, result => {
    assert.deepEqual(routed(result, 'scoped.mdc'), [['reviewer-pro', 'src/**/*.ts']]);
    assert.deepEqual(routed(result, 'rules/api.md'), [['reviewer-pro', 'api/**']]);
    assert.deepEqual(routed(result, 'style.mdc'), []);
    assert.match(report(result), /scoped\.mdc:5 {2}\(only for src\/\*\*\/\*\.ts\)/);
  });
});

test('the command line runs the scan and prints JSON, a report, or an error', () => {
  const { top, options } = plant();
  const cli = fileURLToPath(new URL('./scan.mjs', import.meta.url));
  const run = (...flags) => spawnSync(process.execPath, [cli, ...flags], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: '' } });
  const where = ['--pstack', options.pstack, '--cwd', options.cwd, '--home', options.home];
  try {
    put(join(top, 'extra/loose-tdd/SKILL.md'), skill('tdd-loose', 'Loose.', 'Loose.', false));
    put(join(top, 'codex/prompts/how.md'), 'Explain.\n');
    const json = JSON.parse(run(...where, '--json', '--root', join(top, 'extra'), '--codex-home', join(top, 'codex')).stdout);
    assert.equal(json.pstack.version, '1.0.0');
    assert.ok(json.scanned.includes(join(top, 'extra')));
    assert.ok(json.commands.some(row => row.path.endsWith('codex/prompts/how.md')));
    const fromEnv = spawnSync(process.execPath, [cli, ...where, '--json'], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: join(top, 'codex') } });
    assert.ok(JSON.parse(fromEnv.stdout).commands.some(row => row.path.endsWith('codex/prompts/how.md')));
    assert.ok(!JSON.parse(run(...where, '--json').stdout).commands.some(row => row.path.includes('codex/prompts')));
    const text = run(...where);
    assert.equal(text.status, 0);
    assert.match(text.stdout, /^pstack 1\.0\.0 at .*: 6 skills\n[\s\S]*SAME NAME \(1\)\n {2}tdd = tdd /);
    const bad = run('--nope');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^Unknown argument --nope\./);
    assert.equal(bad.stdout, '');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('a pstack installed under a scanned folder is not compared with itself', () => {
  const { top, options } = plant();
  try {
    const installed = join(options.home, '.claude/plugins/cache/pstack');
    cpSync(options.pstack, installed, { recursive: true });
    const result = scan({ ...options, pstack: installed });
    assert.deepEqual(result.copies.map(copy => copy.version), ['0.9.0']);
    assert.deepEqual(result.sameName.map(pair => pair.pstack), ['tdd']);
    assert.equal(result.found.pstackCopies, 1);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('a SKILL.md link that points nowhere is passed over', () => {
  const { top, options } = plant();
  try {
    put(join(options.home, '.claude/skills/broken/.keep'), '');
    symlinkSync(join(top, 'gone/SKILL.md'), join(options.home, '.claude/skills/broken/SKILL.md'));
    const result = scan(options);
    assert.deepEqual(result.sameName.map(pair => pair.pstack), ['tdd']);
    assert.ok(!JSON.stringify(result).includes('broken'));
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('a SKILL.md that is a device or an oversized file is listed and not read', () => {
  const { top, options } = plant();
  try {
    put(join(options.home, '.claude/skills/endless/.keep'), '');
    symlinkSync('/dev/zero', join(options.home, '.claude/skills/endless/SKILL.md'));
    put(join(options.home, '.claude/skills/huge/SKILL.md'), `---\nname: tdd\ndescription: An oversized file.\n---\n${'x'.repeat(2 * 1024 * 1024)}`);
    const result = scan(options);
    const why = Object.fromEntries(result.skipped.map(entry => [entry.path.split('/').at(-2), entry.why]));
    assert.equal(why.endless, 'not a regular file');
    assert.equal(why.huge, 'larger than 2097152 bytes');
    assert.ok(!result.sameName.some(pair => pair.other.path.includes('huge')));
    assert.match(report(result), /NOT SCANNED/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
