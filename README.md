# skills

My Skills for Agents.
Each folder under `skills/` is one skill: a `SKILL.md` and any scripts it runs.

## Skills

| Skill | Use it when |
| --- | --- |
| [`layout`](./skills/layout/SKILL.md) | you build, restyle, or review a screen. Gives the spacing scale, max widths, grids, alignment, tap targets, and button and form sizes as numbers, and ends with a check on the rendered screen. |
| [`crosstalk`](./skills/crosstalk/SKILL.md) | the wrong skill fired, or [pstack](https://github.com/cursor/plugins/tree/main/pstack) sits beside other skills. Scans every skill folder, command, rule, and hook the agent loads, proves each clash by reading which `SKILL.md` a fresh agent opened, and fixes it where it starts. |
| [`skill-audit`](./skills/skill-audit/SKILL.md) | you want to know which skills to keep. Lists every skill Cursor, Claude Code, and Codex can load, finds the ones that fire at the wrong time or do the same job, tests each finding with a read-only agent, scores every skill, and gives a verdict. Changes nothing. |
| [`compute-wins`](./skills/compute-wins/SKILL.md) | agents keep running this machine out of CPU or RAM. Reads the history of agent runs in the codebase from T3 Code, Claude Code, and Codex, finds the bottlenecks, measures a fix for each, and opens one pull request per win, ranked by size and risk. |

## Install

Copy a skill's folder into the folder your agent loads.

| Agent | Folder |
| --- | --- |
| Cursor | `~/.cursor/skills/` |
| Claude Code | `~/.claude/skills/` |
| Codex | `~/.agents/skills/` |

`crosstalk` needs pstack installed.
`crosstalk` and `skill-audit` need Node 18 or later, or Bun.
`compute-wins` needs Node 22.13 or later, and an authenticated `gh` to open pull requests.

## Test

```bash
node --test skills/crosstalk/scripts/scan.test.mjs
node --test skills/skill-audit/scripts/inventory.test.mjs
node --test skills/compute-wins/scripts/history.test.mjs
```

## Credits

- `layout` takes its numbers and failure examples from Isaac's article [Layout & Composition in Design](https://x.com/isaacdsign/status/2132899493947269622).
- `crosstalk`, `skill-audit`, and `compute-wins` follow the conventions of Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack).
