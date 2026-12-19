# skills

My Skills for Agents.
Each folder under `skills/` is one skill: a `SKILL.md` and any scripts it runs.

## Skills

| Skill | Use it when |
| --- | --- |
| [`layout`](./skills/layout/SKILL.md) | you build, restyle, or review a screen. Gives the spacing scale, max widths, grids, alignment, tap targets, and button and form sizes as numbers, and ends with a check on the rendered screen. |
| [`crosstalk`](./skills/crosstalk/SKILL.md) | the wrong skill fired, or [pstack](https://github.com/cursor/plugins/tree/main/pstack) sits beside other skills. Scans every skill folder, command, rule, and hook the agent loads, proves each clash by reading which `SKILL.md` a fresh agent opened, and fixes it where it starts. |
| [`skill-audit`](./skills/skill-audit/SKILL.md) | you want to know which skills to keep. Lists every skill Cursor, Claude Code, and Codex can load, finds the ones that fire at the wrong time or do the same job, tests each finding with a read-only agent, scores every skill, and gives a verdict. Changes nothing. |

## Install

Copy a skill's folder into the folder your agent loads.

| Agent | Folder |
| --- | --- |
| Cursor | `~/.cursor/skills/` |
| Claude Code | `~/.claude/skills/` |
| Codex | `~/.agents/skills/` |

`crosstalk` needs pstack installed.
`crosstalk` and `skill-audit` need Node 18 or later, or Bun.

## Test

```bash
node --test skills/crosstalk/scripts/scan.test.mjs
node --test skills/skill-audit/scripts/inventory.test.mjs
```

## Credits

- `layout` takes its numbers and failure examples from Isaac's article [Layout & Composition in Design](https://x.com/isaacdsign/status/2132899493947269622).
- `crosstalk` and `skill-audit` follow the conventions of Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack).
