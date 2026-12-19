// Run with `node --test <skill dir>/scripts/inventory.test.mjs`. Each test builds a throwaway home and project, plants
// the skills it needs, and checks what the inventory reports for them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codexDisabled, nearName, parseFrontmatter, printable, report, scan, toJson } from './inventory.mjs';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const REVIEW = 'Read the diff line by line. List each defect with its file and line. Rank the defects by harm. Stop when the list is done.';
const INVOICE = 'Read the spreadsheet rows. Total each customer. Lay the totals out as a table. Save the table as a PDF invoice.';

const skill = (name, description, body, extra = '') =>
  `---\nname: ${name}\n${description === null ? '' : `description: ${JSON.stringify(description)}\n`}${extra}---\n\n# ${name}\n\n${body}\n`;

/** Plants files under a new folder, scans it, hands the result to `check`, and removes the folder. */
function audit(files, check, extra = {}) {
  const top = mkdtempSync(join(tmpdir(), 'skill-audit-'));
  try {
    for (const [path, text] of Object.entries({ 'project/.git/HEAD': 'ref: refs/heads/main\n', ...files })) {
      mkdirSync(dirname(join(top, path)), { recursive: true });
      writeFileSync(join(top, path), text);
    }
    if (extra.before) extra.before(top);
    const options = { home: join(top, 'home'), cwd: join(top, 'project'), roots: [], now: NOW, codexHome: null, ...(extra.options ? extra.options(top) : {}) };
    check(scan(options), top, options);
  } finally {
    if (extra.after) extra.after(top);
    rmSync(top, { recursive: true, force: true });
  }
}
const one = (result, name) => result.skills.find(entry => entry.name === name);
const names = rows => rows.map(row => [row.a, row.b].map(side => side.split('#')[0]).sort().join(' ~ '));

test('a manual skill is never half of a wrong-one-fires pair', () => {
  audit({
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects. Use for "code review" or "review this diff".', REVIEW),
    'home/.claude/skills/diff-critic/SKILL.md': skill('diff-critic', 'Critique a diff before merge. Use when asked for a code review.', `${REVIEW} Then sort them.`.replace('Read the diff', 'Open the patch and study every hunk')),
    'home/.claude/skills/diff-gate/SKILL.md': skill('diff-gate', 'Gate a merge on a code review of the diff. Use for "merge gate".', 'Block the merge until a reviewer signs the checklist for this branch and the tests are green.', 'disable-model-invocation: true\n'),
    'home/.claude/skills/diff-audit/SKILL.md': skill('diff-audit', 'Audit whether the merge gate checklist was signed for each release.', 'Sample merged pull requests each month and record which defects escaped to production users.', 'disable-model-invocation: true\n'),
  }, result => {
    const risk = Object.fromEntries(result.sameJob.map((row, index) => [names(result.sameJob)[index], row.risk]));
    assert.equal(risk['diff-critic ~ review-diff'], 'either can fire in claude, cursor');
    assert.equal(risk['diff-gate ~ review-diff'], 'one fires alone');
    assert.equal(risk['diff-audit ~ diff-gate'], 'both manual');
    assert.deepEqual(one(result, 'diff-gate').fires, []);
    assert.equal(result.counts.manual, 2);
  });
});

test('a manual flag counts only in a harness whose docs name it', () => {
  audit({
    'project/.agents/skills/flag-only/SKILL.md': skill('flag-only', 'Runs the release checklist for this repository.', INVOICE, 'disable-model-invocation: true\n'),
    'project/.agents/skills/policy-off/SKILL.md': skill('policy-off', 'Runs the rollback checklist for this repository.', REVIEW),
    'project/.agents/skills/policy-off/agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false\n',
    'project/.agents/skills/switched-off/SKILL.md': skill('switched-off', 'Runs the staging checklist for this repository.', 'Check the staging banner, the feature flags, and the seed data before a demo starts.'),
    'home/.codex/config.toml': '[features]\nx = true\n\n[[skills.config]]\nname = "switched-off"\nenabled = false\n\n[[skills.config]]\nname = "policy-off"\nenabled = true\n',
    'home/.claude/skills/user-only/SKILL.md': skill('user-only', 'Prints the on-call rota for the current week.', 'Read the rota file and print the names for this week with their phone extensions.'),
    'home/.claude/skills/turned-off/SKILL.md': skill('turned-off', 'Prints the holiday calendar for the current year.', 'Read the calendar file and print each public holiday with its weekday and region.'),
    'home/.claude/settings.json': JSON.stringify({ skillOverrides: { 'user-only': 'user-invocable-only', 'turned-off': 'on' } }),
    'project/.claude/settings.local.json': JSON.stringify({ skillOverrides: { 'turned-off': 'off' } }),
  }, result => {
    assert.deepEqual(one(result, 'flag-only').state, { codex: 'auto' });
    assert.deepEqual(one(result, 'policy-off').state, { codex: 'manual' });
    assert.deepEqual(one(result, 'switched-off').state, { codex: 'off' });
    assert.deepEqual(one(result, 'user-only').state, { claude: 'manual', cursor: 'auto' });
    assert.deepEqual(one(result, 'turned-off').state, { claude: 'off', cursor: 'auto' });
    assert.deepEqual(one(result, 'user-only').fires, ['cursor']);
  });
  assert.deepEqual([...codexDisabled('[[skills.config]]\npath = "/a/SKILL.md"\nenabled = false\n[other]\nenabled = false\n[[skills.config]]\nname = "b"\n').paths], ['/a/SKILL.md']);
});

test('copies are grouped once, and an identical copy does not repeat the other findings', () => {
  audit({
    'home/.claude/skills/invoice/SKILL.md': skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', `${INVOICE} Then git push the branch.`),
    'home/.claude/skills/invoice-copy/SKILL.md': skill('invoice-copy', 'Build a PDF invoice from a spreadsheet of line items.', `${INVOICE} Then git push the branch.`).replace('# invoice-copy', '# invoice'),
    'home/.cursor/skills/billing/SKILL.md': skill('billing', 'Produce a billing statement.', `${INVOICE} Email it to the customer afterwards.`),
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects before merge.', REVIEW),
  }, result => {
    assert.equal(result.copies.length, 1);
    assert.deepEqual(result.copies[0].skills.map(label => label.split('#')[0]).sort(), ['billing', 'invoice', 'invoice-copy']);
    assert.equal(result.copies[0].identical, false);
    assert.equal(result.firesAndActs.length, 1);
    assert.match(result.firesAndActs[0].skill, /^invoice(-copy)?#\d+$/);
    assert.deepEqual(result.sameJob, []);
  });
});

test('the same name is reported with what each harness does about it', () => {
  audit({
    'home/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy the service to the staging cluster.', 'Build the image, tag it with the commit, and roll the staging cluster forward one node at a time.'),
    'project/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy this repository with its own script.', 'Run the repository deploy script with the environment name and wait for the health check to pass.'),
    'home/.claude/plugins/cache/ops/plugin.json': '{"name":"ops"}',
    'home/.claude/plugins/cache/ops/skills/deploy/SKILL.md': skill('deploy', 'Deploy through the ops plugin pipeline.', 'Open a pipeline run for the chosen environment and report the run link when it has started.'),
    'home/.claude/skills/deploy-preview/SKILL.md': skill('deploy-preview', 'Create a preview environment for a branch.', 'Create the preview namespace, apply the manifests, and print the preview address for the branch.'),
  }, result => {
    assert.equal(result.sameName.length, 1);
    const [row] = result.sameName;
    assert.equal(row.skills.length, 3);
    const personal = result.skills.find(entry => entry.name === 'deploy' && entry.source === 'personal');
    assert.ok(row.notes.some(note => note.startsWith('Claude Code: personal beats project') && note.includes(`deploy#${personal.id} runs`)));
    assert.ok(row.notes.some(note => note.startsWith('Cursor:')));
    assert.equal(result.skills.find(entry => entry.source === 'plugin').plugin, 'ops');
    assert.ok(result.nearName.some(pair => pair.why === 'one name is the start or end of the other'));
  });
  assert.equal(nearName('tdd', 'test-driven-development'), 'one is the initials of the other');
});

test('only the plugin folders a harness scans are counted', () => {
  const plugin = root => ({
    [`${root}/.claude-plugin/plugin.json`]: '{"name":"figgy","skills":["./more-skills/"]}',
    [`${root}/.cursor-plugin/plugin.json`]: '{"name":"figgy","skills":"./skills-alt/"}',
    [`${root}/skills/draw/SKILL.md`]: skill('draw', 'Draw a diagram from a list of boxes and arrows.', 'Lay the boxes out in a grid, route each arrow, and export the diagram as an image file.'),
    [`${root}/more-skills/trace/SKILL.md`]: skill('trace', 'Trace an image into vector shapes for editing.', 'Find the edges in the image, fit curves to them, and save the shapes as a vector file.'),
    [`${root}/skills-alt/draw/SKILL.md`]: skill('draw', 'Draw a diagram from a list of boxes and arrows.', 'Lay the boxes out in a grid, route each arrow, and export the diagram as an image file.'),
    [`${root}/notes/scratch/SKILL.md`]: skill('scratch', 'Scratch notes that no harness should load.', 'These notes are drafts and nothing in them is an instruction for any agent to follow.'),
  });
  audit({ ...plugin('home/.claude/plugins/cache/figgy'), ...plugin('home/.cursor/plugins/cache/figgy') }, result => {
    const loaded = result.skills.map(entry => `${entry.hosts.join('+')} ${entry.path.split('/figgy/')[1]}`).sort();
    assert.deepEqual(loaded, ['claude more-skills/trace/SKILL.md', 'claude skills/draw/SKILL.md', 'cursor skills-alt/draw/SKILL.md']);
    assert.equal(result.notLoaded.length, 5);
    assert.deepEqual(result.copies.map(row => row.identical), [true]);
    assert.ok(result.skills.every(entry => entry.plugin === 'figgy'));
    assert.match(report(result), /left out 5 skill files in plugin folders the harness does not scan/);
  });
});

test('a skill that fires alone and acts is flagged, and a manual one is not', () => {
  audit({
    'home/.claude/skills/ship/SKILL.md': skill('ship', 'Ship the current branch when the user says it is ready.', 'Run the tests. Then git push the branch and run gh pr merge on the pull request.'),
    'home/.claude/skills/ship-manual/SKILL.md': skill('ship-manual', 'Ship the current branch by hand.', 'Run the linters first. Then git push the branch upstream and confirm the remote accepted it.', 'disable-model-invocation: true\n'),
    'home/.claude/skills/formatter/SKILL.md': skill('formatter', 'Format changed files to the house style.', 'Find the changed files and rewrite each one with the house formatter settings.', 'allowed-tools: Bash(prettier *) Edit\n'),
    'home/.claude/skills/explain/SKILL.md': skill('explain', 'Explain how a module works to a new reader.', 'Trace the entry point through each call and describe what every step hands to the next.'),
  }, result => {
    const flagged = Object.fromEntries(result.firesAndActs.map(row => [row.skill.split('#')[0], row.signals]));
    assert.deepEqual(Object.keys(flagged).sort(), ['formatter', 'ship']);
    assert.deepEqual(flagged.ship, ['pushes or rewrites git history', 'opens or merges a pull request']);
    assert.deepEqual(flagged.formatter, ['pre-approved tools: Bash(prettier *) Edit']);
  });
});

test('a skill the model cannot match is listed with the reason', () => {
  audit({
    'home/.claude/skills/no-words/SKILL.md': skill('no-words', null, 'Count the words in the file the user names and print the total with the file name.'),
    'home/.claude/skills/thin/SKILL.md': skill('thin', 'Helps with stuff.', 'Sort the rows in the open table by the column the user names, smallest value first.'),
    'home/.claude/skills/long/SKILL.md': skill('long', `Use when the user asks for a quarterly revenue forecast. ${'Covers revenue, churn, and margin by region. '.repeat(40)}`, 'Load the ledger, fit the trend for each region, and print the forecast with its range.'),
    'home/.claude/skills/nobody/SKILL.md': skill('nobody', 'Background notes on the legacy billing system and its quirks.', 'The legacy system rounds each line before tax, which differs from the current billing engine.', 'disable-model-invocation: true\nuser-invocable: false\n'),
    'home/.cursor/skills/folder-name/SKILL.md': skill('other-name', 'Rename a symbol across the whole repository safely.', 'Find every reference to the symbol, rename each one, and rerun the type checker afterwards.'),
    'home/.claude/skills/listed-by-name/SKILL.md': skill('listed-by-name', 'Summarise the changes on the current branch for a reviewer.', 'Group the commits on this branch by area and write one sentence for each group of changes.'),
    'home/.claude/settings.json': JSON.stringify({ skillOverrides: { 'listed-by-name': 'name-only' } }),
    'home/.claude/skills/fine/SKILL.md': skill('fine', 'Check a pull request title against the commit convention. Use before opening a pull request.', 'Compare the title with the convention file and print the first rule it breaks, or nothing.'),
  }, result => {
    const why = Object.fromEntries(result.weakTrigger.map(row => [row.skill.split('#')[0], row.reasons.join(' | ')]));
    assert.deepEqual(Object.keys(why).sort(), ['listed-by-name', 'long', 'no-words', 'nobody', 'other-name', 'thin']);
    assert.match(why['no-words'], /no description/);
    assert.match(why.thin, /description has \d content words/);
    assert.match(why.long, /Claude Code cuts it at 1536/);
    assert.match(why.nobody, /nothing can start it/);
    assert.match(why['other-name'], /does not match its folder "folder-name"/);
    assert.match(why['listed-by-name'], /name-only/);
    assert.equal(one(result, 'listed-by-name').listing.claude, 'listed-by-name'.length);
    assert.ok(one(result, 'listed-by-name').listing.cursor > 'listed-by-name'.length);
    assert.equal(one(result, 'long').listing.claude, 'long'.length + 1536);
  });
});

test('a description that names a job the body never mentions is listed as drift', () => {
  audit({
    'home/.claude/skills/drifted/SKILL.md': skill('drifted', 'Translate release notes into French, German, and Spanish for the marketing newsletter.', 'Open the changelog. Collect the entries since the last tag. Sort them by component and print them.'),
    'home/.claude/skills/steady/SKILL.md': skill('steady', 'Collect changelog entries since the last tag and sort them by component.', 'Open the changelog. Collect the entries since the last tag. Sort them by component and print them.'),
  }, result => {
    assert.deepEqual(result.drift.map(row => row.skill.split('#')[0]), ['drifted']);
    assert.ok(result.drift[0].missing.includes('french'));
  });
});

test('the listing each harness shows the model is sized against its budget', () => {
  const big = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
    `home/.claude/skills/big-${index}/SKILL.md`,
    skill(`big-${index}`, `Use for task number ${index}. ${'x'.repeat(800)}`, `Do task number ${index} for the user and report the outcome in one line when it is finished.`),
  ]));
  audit({ ...big, 'home/.claude/skills/quiet/SKILL.md': skill('quiet', 'A manual skill with a long description that must not be counted in any listing.', 'Print the quiet report.', 'disable-model-invocation: true\n') }, result => {
    const { claude } = result.listing;
    assert.equal(claude.skills, 12);
    assert.equal(claude.chars, result.skills.filter(entry => entry.name.startsWith('big-')).reduce((sum, entry) => sum + entry.listingChars, 0));
    assert.deepEqual(claude.budgets.map(budget => [budget.window, budget.chars, budget.over]), [[200000, 8000, true], [1000000, 40000, false]]);
    assert.deepEqual(one(result, 'quiet').listing, {});
    assert.match(report(result), /claude: 12 skills, \d+ characters\. Budget at a 200K window is about 8000 \(OVER\)\. Budget at a 1M window is about 40000\./);
  });
});

test('use is counted from each harness\'s session history, inside the window only', () => {
  const session = lines => `${lines.map(line => JSON.stringify(line)).join('\n')}\n`;
  audit({
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects before merge.', REVIEW),
    'home/.cursor/skills/invoice/SKILL.md': skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', INVOICE),
    'home/.claude/skills/unused/SKILL.md': skill('unused', 'Convert a table of temperatures between Celsius and Fahrenheit.', 'Read the table, convert each reading, and print both scales side by side for every row.'),
    'home/.claude/projects/-work/a.jsonl': session([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'review-diff' } }] } }]),
    'home/.claude/projects/-work/b.jsonl': session([{ type: 'user', message: { content: '<command-name>/review-diff</command-name>' } }]),
    'home/.claude/projects/-work/old.jsonl': session([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'unused' } }] } }]),
    'home/.cursor/projects/work/agent-transcripts/u1/u1.jsonl': session([{ role: 'assistant', text: 'Reading /Users/me/.cursor/skills/invoice/SKILL.md' }]),
    'home/.cursor/projects/work/other/notes.jsonl': session([{ text: '/Users/me/.claude/skills/unused/SKILL.md' }]),
    'home/.codex/sessions/2026/11/rollout.jsonl': session([{ arguments: '{"path":"/Users/me/.cursor/skills/invoice/SKILL.md"}' }]),
  }, (result, top, options) => {
    assert.deepEqual([one(result, 'review-diff').sessions, one(result, 'review-diff').typed], [2, 1]);
    assert.equal(one(result, 'invoice').sessions, 2);
    assert.deepEqual([one(result, 'unused').sessions, one(result, 'unused').lastUsed], [0, null]);
    assert.equal(one(result, 'review-diff').lastUsed, '2026-11-20');
    assert.deepEqual(result.history, { days: 90, sessions: 4, hosts: ['claude', 'cursor', 'codex'], oldest: '2026-11-20' });
    const off = scan({ ...options, history: false });
    assert.equal(off.history, null);
    assert.equal(one(off, 'review-diff').sessions, null);
    assert.match(report(off), /use: not read \(--no-history\)/);
  }, {
    before: top => {
      const stamp = (path, daysAgo) => utimesSync(join(top, path), new Date(NOW - daysAgo * DAY), new Date(NOW - daysAgo * DAY));
      for (const path of ['home/.claude/projects/-work/a.jsonl', 'home/.claude/projects/-work/b.jsonl', 'home/.cursor/projects/work/agent-transcripts/u1/u1.jsonl', 'home/.cursor/projects/work/other/notes.jsonl', 'home/.codex/sessions/2026/11/rollout.jsonl']) stamp(path, 11);
      stamp('home/.claude/projects/-work/old.jsonl', 200);
    },
  });
});

test('what names a skill is listed, so a delete shows what it breaks', () => {
  audit({
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects before merge.', `${REVIEW} See [the rubric](references/rubric.md) and [the missing page](references/gone.md).`),
    'home/.claude/skills/review-diff/references/rubric.md': '# Rubric\n',
    'home/.claude/skills/ship/SKILL.md': skill('ship', 'Ship the current branch when the user says it is ready.', 'Run the `review-diff` skill first. Then open the pull request for the branch and wait for approval.'),
    'home/.claude/skills/notes/SKILL.md': skill('notes', 'Write release notes from merged pull requests.', 'A steady review-diff habit helps here. This file is about release notes and nothing else.'),
    'home/.claude/skills/explain/SKILL.md': skill('explain', 'Explain how a module works to a new reader.', 'Trace the entry point through each call and describe what every step hands to the next.'),
    'project/CLAUDE.md': 'Before any merge,\nrun review-diff.\n\nAlways explain your plan.\n\nUse the explain skill first.\n',
    'project/.claude/commands/ship.md': 'Ship it.\n',
    'project/.cursor/rules/scoped.mdc': '---\nglobs: src/**\nalwaysApply: false\n---\nYou must run /ship here.\n',
  }, result => {
    const review = one(result, 'review-diff');
    assert.equal(review.referencedBy.length, 2);
    assert.ok(review.referencedBy.some(from => from.startsWith('ship#')));
    assert.ok(review.referencedBy.some(from => from.endsWith('CLAUDE.md:2')));
    assert.ok(!review.referencedBy.some(from => from.startsWith('notes#')));
    assert.deepEqual(review.brokenLinks, ['references/gone.md']);
    assert.equal(review.files, 1);
    assert.deepEqual(result.commands.map(row => row.command), ['/ship']);
    const routed = Object.fromEntries(result.routing.map(row => [row.path.split('/').pop(), [row.names.join(' '), row.scope]]));
    assert.deepEqual(routed['CLAUDE.md:2'], ['review-diff', '']);
    assert.deepEqual(routed['CLAUDE.md:6'], ['explain', '']);
    assert.deepEqual(routed['scoped.mdc:5'], ['ship', 'src/**']);
    assert.equal(routed['CLAUDE.md:4'], undefined);
  });
});

test('a skill that repeats a file every session already loads is listed', () => {
  const rules = 'Read the diff line by line. List each defect with its file and line. Rank the defects by harm. Stop when the list is done. Keep commits small and tested.';
  audit({
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects before merge.', REVIEW),
    'home/.claude/skills/invoice/SKILL.md': skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', INVOICE),
    'project/AGENTS.md': `# Rules\n\n${rules}\n`,
  }, result => {
    assert.deepEqual(result.repeatsRules.map(row => [row.skill.split('#')[0], row.file.split('/').pop()]), [['review-diff', 'AGENTS.md']]);
  });
});

test('a machine with no skills reports nothing, and odd files do not stop the scan', () => {
  audit({}, result => {
    assert.equal(result.counts.skills, 0);
    for (const key of ['skills', 'sameName', 'copies', 'nearName', 'sameJob', 'firesAndActs', 'weakTrigger', 'drift', 'repeatsRules', 'commands', 'routing', 'hooks', 'notLoaded', 'skipped']) assert.deepEqual(result[key], [], key);
    assert.match(report(result), /^0 skills: 0 can fire on their own, 0 run by name only, 0 are off, shadowed, or unreachable/);
  });
  audit({
    [`home/.claude/skills/${'level/'.repeat(13)}deep/SKILL.md`]: skill('deep', 'Too deep to reach.', REVIEW),
    'home/.claude/skills/odd/SKILL.md': skill('odd', 'Prints \x1b[2J a banner \u202e for the terminal on request.', 'Print the banner text the user gives, centred in the terminal window, then a blank line.'),
    'home/.claude/settings.json': '{ not json',
  }, (result, top) => {
    assert.deepEqual(result.skipped.map(entry => entry.why).sort(), ['more than 12 folders deep', 'not valid JSON']);
    assert.match(report(result), /INCOMPLETE: 2 paths were not read/);
    mkdirSync(join(top, 'home/.claude/skills/broken'), { recursive: true });
    symlinkSync(join(top, 'gone/SKILL.md'), join(top, 'home/.claude/skills/broken/SKILL.md'));
    const again = scan({ home: join(top, 'home'), cwd: join(top, 'project'), roots: [], now: NOW, history: false });
    assert.equal(again.counts.skills, 1);
    assert.ok(!/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/.test(report(again)));
    assert.ok(!/[\x7f-\x9f\u202e]/.test(toJson(again)));
  });
  assert.equal(printable('a\x1bb'), 'a\\x1bb');
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: >-\n  One\n  two.\n---\nBody\n').fields, { name: 'a', description: 'One two.' });
});

test('a folder that cannot be opened is listed', { skip: process.getuid?.() === 0 ? 'root can open every folder' : false }, () => {
  audit({ 'home/.claude/skills/locked/inner/SKILL.md': skill('inner', 'Locked away.', REVIEW) }, result => {
    assert.deepEqual(result.skipped.map(entry => entry.why), ['EACCES']);
  }, {
    before: top => chmodSync(join(top, 'home/.claude/skills/locked'), 0o000),
    after: top => chmodSync(join(top, 'home/.claude/skills/locked'), 0o755),
  });
});

test('the command line prints a report, JSON, or an error, and reads extra folders', () => {
  const top = mkdtempSync(join(tmpdir(), 'skill-audit-cli-'));
  const cli = fileURLToPath(new URL('./inventory.mjs', import.meta.url));
  const put = (path, text) => { mkdirSync(dirname(join(top, path)), { recursive: true }); writeFileSync(join(top, path), text); };
  const run = (env, ...flags) => spawnSync(process.execPath, [cli, '--home', join(top, 'home'), '--cwd', join(top, 'project'), ...flags], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: '', ...env } });
  try {
    put('home/.claude/skills/review-diff/SKILL.md', skill('review-diff', 'Review a diff for defects before merge.', REVIEW));
    put('extra/invoice/SKILL.md', skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', INVOICE));
    put('codex/skills/rollback/SKILL.md', skill('rollback', 'Roll the last release back to the previous tag.', 'Find the previous tag, check it out, and redeploy that build to every region in order.'));
    put('project/README.md', '# Project\n');
    const text = run({});
    assert.equal(text.status, 0);
    assert.match(text.stdout, /^1 skills: 1 can fire on their own, 0 run by name only, 0 are off, shadowed, or unreachable\n/);
    const json = JSON.parse(run({}, '--json', '--no-history', '--root', join(top, 'extra'), '--codex-home', join(top, 'codex')).stdout);
    assert.deepEqual(json.skills.map(entry => [entry.name, entry.source, entry.fires.join('+')]).sort(), [['invoice', 'extra', 'unknown'], ['review-diff', 'personal', 'claude+cursor'], ['rollback', 'personal', 'codex']]);
    assert.equal(json.history, null);
    const fromEnv = JSON.parse(run({ CODEX_HOME: join(top, 'codex') }, '--json').stdout);
    assert.ok(fromEnv.skills.some(entry => entry.name === 'rollback'));
    assert.equal(run({}, '--days', '0').status, 1);
    const bad = run({}, '--nope');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^Unknown argument --nope\./);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('a YAML comment does not change who can start a skill', () => {
  audit({
    'home/.claude/skills/commented/SKILL.md': skill('commented', 'Tag the release and write its notes. # not a comment inside quotes', 'Create the tag for the release and write the notes from the merged pull requests since the last one.', 'disable-model-invocation: true # run this by hand\n'),
    'project/.agents/skills/policy-commented/SKILL.md': skill('policy-commented', 'Runs the rollback checklist for this repository.', REVIEW),
    'project/.agents/skills/policy-commented/agents/openai.yaml': 'policy:\n  # allow_implicit_invocation: false\n  allow_implicit_invocation: true\n',
    'project/.agents/skills/policy-active/SKILL.md': skill('policy-active', 'Runs the staging checklist for this repository.', INVOICE),
    'project/.agents/skills/policy-active/agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false # by hand only\n',
  }, result => {
    assert.deepEqual(one(result, 'commented').state, { claude: 'manual', cursor: 'manual' });
    assert.equal(one(result, 'commented').descriptionChars, 'Tag the release and write its notes. # not a comment inside quotes'.length);
    assert.deepEqual(one(result, 'policy-commented').state, { codex: 'auto' });
    assert.deepEqual(one(result, 'policy-active').state, { codex: 'manual' });
  });
  assert.deepEqual(parseFrontmatter("---\nname: 'it''s' # c\nflag: true   # c\nplain: a#b\n---\n").fields, { name: "it's", flag: 'true', plain: 'a#b' });
});

test('an automatic copy is checked even when an identical manual copy comes first', () => {
  const body = `${INVOICE} Then git push the branch.`;
  audit({
    'home/.cursor/skills/aaa-manual/SKILL.md': skill('aaa-manual', 'Build a PDF invoice from a spreadsheet of line items.', body, 'disable-model-invocation: true\n').replace('# aaa-manual', '# invoice'),
    'home/.cursor/skills/zzz-auto/SKILL.md': skill('zzz-auto', 'Build a PDF invoice from a spreadsheet of line items.', body).replace('# zzz-auto', '# invoice'),
    'project/.agents/skills/zzz-auto/SKILL.md': skill('zzz-auto', 'Build a PDF invoice from a spreadsheet of line items.', body).replace('# zzz-auto', '# invoice'),
  }, result => {
    assert.deepEqual(result.firesAndActs.map(row => [row.skill.split('#')[0], row.fires.join()]).sort(), [['zzz-auto', 'codex'], ['zzz-auto', 'cursor']]);
    assert.equal(result.copies.length, 1);
    assert.deepEqual(result.copies[0].loadsTwo, ['cursor']);
    assert.match(report(result), /identical, newest \S+\. Loaded twice by cursor/);
  });
  audit({
    'home/.cursor/skills/invoice/SKILL.md': skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', INVOICE),
    'project/.agents/skills/invoice/SKILL.md': skill('invoice', 'Build a PDF invoice from a spreadsheet of line items.', INVOICE),
  }, result => {
    assert.deepEqual(result.copies.map(row => row.loadsTwo), [[]]);
    assert.match(report(result), /No harness loads two of these/);
    assert.deepEqual(result.sameName, []);
  });
});

test('use is pinned to the copy the history names', () => {
  const session = lines => `${lines.map(line => JSON.stringify(line)).join('\n')}\n`;
  const recent = new Date(NOW - 3 * DAY).toISOString();
  const old = new Date(NOW - 300 * DAY).toISOString();
  audit({
    'home/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy the service to the staging cluster.', 'Build the image, tag it with the commit, and roll the staging cluster forward one node at a time.'),
    'project/.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploy this repository with its own script.', 'Run the repository deploy script with the environment name and wait for the health check to pass.'),
    'home/.claude/plugins/cache/ops/.claude-plugin/plugin.json': '{"name":"ops"}',
    'home/.claude/plugins/cache/ops/skills/deploy/SKILL.md': skill('deploy', 'Deploy through the ops plugin pipeline.', 'Open a pipeline run for the chosen environment and report the run link when it has started.'),
    'home/.claude/skills/stale/SKILL.md': skill('stale', 'Print the stale branches older than a month.', 'List every branch with no commit in thirty days and print its last author and date.'),
    'home/.claude/projects/-w/one.jsonl': session([{ timestamp: recent, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'deploy' } }] } }]),
    'home/.claude/projects/-w/two.jsonl': session([{ timestamp: recent, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'ops:deploy' } }] } }]),
    'home/.claude/projects/-w/three.jsonl': session([{ timestamp: old, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'stale' } }] } }, { timestamp: recent, text: 'unrelated' }]),
    'home/.codex/sessions/s.jsonl': 'PLACEHOLDER',
  }, result => {
    const deploys = Object.fromEntries(result.skills.filter(entry => entry.name === 'deploy').map(entry => [entry.source, [entry.sessions, entry.useShared]]));
    assert.deepEqual(deploys, { personal: [1, false], plugin: [1, false], project: [1, false] });
    assert.deepEqual([one(result, 'stale').sessions, one(result, 'stale').lastUsed], [0, null]);
    assert.equal(result.skills.find(entry => entry.source === 'personal' && entry.name === 'deploy').lastUsed, recent.slice(0, 10));
  }, {
    before: top => writeFileSync(join(top, 'home/.codex/sessions/s.jsonl'), session([{ timestamp: recent, arguments: JSON.stringify({ path: join(top, 'project/.agents/skills/deploy/SKILL.md') }) }])),
  });
  audit({
    'home/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy the service to the staging cluster.', 'Build the image, tag it with the commit, and roll the staging cluster forward one node at a time.'),
    'home/.cursor/skills/deploy/SKILL.md': skill('deploy', 'Deploy this repository with its own script.', 'Run the repository deploy script with the environment name and wait for the health check to pass.'),
    'home/.cursor/projects/w/agent-transcripts/u/u.jsonl': session([{ text: 'Reading /somewhere/else/skills/deploy/SKILL.md' }]),
  }, result => {
    assert.deepEqual(result.skills.map(entry => [entry.sessions, entry.useShared]), [[1, true], [1, true]]);
    assert.match(report(result), /used 1 \(shared with a same-named skill\)/);
  });
});

test('a link to a device or an oversized file is passed over, and a bad link escape does not stop the scan', () => {
  audit({
    'home/.claude/skills/fine/SKILL.md': skill('fine', 'Check a pull request title against the commit convention.', 'Compare the title with [the convention](bad%zz.md) and print the first rule it breaks.'),
    'home/.claude/skills/huge/SKILL.md': `---\nname: huge\ndescription: Far too large to be a skill.\n---\n${'x'.repeat(2 * 1024 * 1024 + 10)}`,
  }, (result, top, options) => {
    assert.deepEqual(result.skills.map(entry => [entry.name, entry.brokenLinks]), [['fine', ['bad%zz.md']]]);
    assert.deepEqual(result.skipped.map(entry => entry.why), ['larger than 2097152 bytes']);
    mkdirSync(join(top, 'home/.claude/skills/device'), { recursive: true });
    symlinkSync('/dev/zero', join(top, 'home/.claude/skills/device/SKILL.md'));
    const started = Date.now();
    const again = scan(options);
    assert.ok(Date.now() - started < 5000);
    assert.deepEqual(again.skipped.map(entry => entry.why).sort(), ['larger than 2097152 bytes', 'not a regular file']);
  });
});

test('a command that calls a skill is listed as its caller', () => {
  audit({
    'home/.claude/skills/review-diff/SKILL.md': skill('review-diff', 'Review a diff for defects before merge.', REVIEW),
    'project/.claude/commands/pre-merge.md': 'Run /review-diff on the staged changes, then summarise the result.\n',
    'project/.claude/commands/other.md': 'Print the date.\n',
  }, result => {
    assert.deepEqual(one(result, 'review-diff').referencedBy.map(from => from.split('/').pop()), ['pre-merge.md']);
    assert.deepEqual(result.commands, []);
  });
});

test('a skill that is off, shadowed, or unreachable is not counted as manual', () => {
  audit({
    'home/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy the service to the staging cluster.', 'Build the image, tag it with the commit, and roll the staging cluster forward one node at a time.'),
    'project/.claude/skills/deploy/SKILL.md': skill('deploy', 'Deploy this repository with its own script.', 'Run the repository deploy script with the environment name and wait for the health check to pass.', 'disable-model-invocation: true\n'),
    'home/.claude/plugins/cache/ops/.claude-plugin/plugin.json': '{"name":"ops"}',
    'home/.claude/plugins/cache/ops/skills/pipeline/SKILL.md': skill('pipeline', 'Open a pipeline run for an environment.', 'Open a pipeline run for the chosen environment and report the run link when it has started.'),
    'home/.claude/plugins/cache/live/.claude-plugin/plugin.json': '{"name":"live"}',
    'home/.claude/plugins/cache/live/skills/monitor/SKILL.md': skill('monitor', 'Watch a deployment until it is healthy.', 'Poll the health endpoint every ten seconds and stop when three checks in a row pass.'),
    'home/.claude/plugins/cache/bad/.claude-plugin/plugin.json': '{ not json',
    'home/.claude/plugins/cache/bad/skills/ghost/SKILL.md': skill('ghost', 'A skill in a plugin whose manifest cannot be read.', 'Nothing loads this skill because the plugin manifest beside it is not valid JSON at all.'),
    'home/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'ops@market': false, 'live@market': true } }),
    'project/.agents/skills/by-hand/SKILL.md': skill('by-hand', 'Rotate the signing key for releases.', 'Create the new key, publish its public half, and retire the old key after one release.'),
    'project/.agents/skills/by-hand/agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false\n',
  }, result => {
    const project = result.skills.find(entry => entry.name === 'deploy' && entry.source === 'project');
    assert.deepEqual(project.state, { claude: 'shadowed', cursor: 'manual' });
    assert.deepEqual(one(result, 'pipeline').state, { claude: 'off' });
    assert.deepEqual(one(result, 'monitor').state, { claude: 'auto' });
    assert.equal(one(result, 'ghost'), undefined);
    assert.ok(result.skipped.some(entry => entry.why === 'not valid JSON' && entry.path.endsWith('bad/.claude-plugin/plugin.json')));
    assert.deepEqual(result.counts, { skills: 5, firesAlone: 2, manual: 2, inactive: 1, bySource: { project: 2, personal: 1, plugin: 2 } });
    assert.equal(result.listing.claude.skills, 2);
    assert.match(report(result), /^5 skills: 2 can fire on their own, 2 run by name only, 1 are off, shadowed, or unreachable/);
    assert.equal(result.sameName.length, 1);
  });
});

test('an action in a script the skill ships counts, and the Codex fallback budget is checked', () => {
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
    `project/.agents/skills/big-${index}/SKILL.md`,
    skill(`big-${index}`, `Use for task number ${index}. ${'x'.repeat(800)}`, `Do task number ${index} for the user and report the outcome in one line when it is finished.`),
  ]));
  audit({
    ...many,
    'home/.claude/skills/tidy/SKILL.md': skill('tidy', 'Tidy the working tree after a long session.', 'Run the tidy script in this folder and report what it removed from the working tree.'),
    'home/.claude/skills/tidy/scripts/tidy.sh': '#!/bin/sh\ngit push origin --delete "$1"\n',
    'home/.claude/skills/tidy/scripts/tidy.test.sh': '#!/bin/sh\nrm -rf /tmp/x\n',
  }, result => {
    assert.deepEqual(result.firesAndActs.map(row => row.signals), [['pushes or rewrites git history (in scripts/tidy.sh)']]);
    assert.equal(one(result, 'tidy').scripts, 1);
    assert.equal(result.listing.codex.overFallback, true);
    assert.match(report(result), /8000 when the window is unknown \(OVER\)/);
  });
});

test('only the active Codex home counts for Codex', () => {
  audit({
    'home/.codex/skills/legacy/SKILL.md': skill('legacy', 'Explain the legacy billing rounding rule.', 'The legacy system rounds each line before tax, which differs from the current billing engine.'),
    'home/.codex/config.toml': '[[skills.config]]\nname = "current"\nenabled = false\n',
    'codex/skills/current/SKILL.md': skill('current', 'Explain the current billing rounding rule.', 'The current engine rounds the invoice total after tax and never rounds a single line.'),
    'codex/config.toml': '[[skills.config]]\nname = "legacy"\nenabled = false\n',
  }, result => {
    assert.deepEqual(one(result, 'legacy').state, { cursor: 'auto' });
    assert.deepEqual(one(result, 'current').state, { codex: 'auto' });
  }, { options: top => ({ codexHome: join(top, 'codex') }) });
});
