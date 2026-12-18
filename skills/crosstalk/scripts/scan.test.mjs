// Run with `node --test <skill dir>/scripts/scan.test.mjs`. Builds a throwaway home, project, and pstack, plants one clash of
// each kind, and checks that the scan reports every one of them and nothing for the skills that are fine.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cpSync } from 'node:fs';
import { findPstack, nearName, parseFrontmatter, scan, triggers } from './scan.mjs';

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
    for (const key of ['sameName', 'copies', 'nearName', 'claimed', 'topic', 'commands', 'agents', 'routing', 'hooks']) assert.deepEqual(result[key], [], key);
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
    assert.throws(() => findPstack(join(top, 'missing'), options.home, scriptDir), /No pstack skills under/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
