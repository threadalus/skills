# skills

My Skills for Agents.
Each folder under `skills/` is one skill: a `SKILL.md` and any scripts it runs.

## Skills

| Skill | Use it when |
| --- | --- |
| [`layout`](./skills/layout/SKILL.md) | you build, restyle, or review a screen. Gives the spacing scale, max widths, grids, alignment, tap targets, and button and form sizes as numbers, and ends with a check on the rendered screen. |
| [`crosstalk`](./skills/crosstalk/SKILL.md) | the wrong skill fired, or [pstack](https://github.com/cursor/plugins/tree/main/pstack) sits beside other skills. Scans every skill folder, command, rule, and hook the agent loads, proves each clash by reading which `SKILL.md` a fresh agent opened, and fixes it where it starts. |

## Install

Copy a skill's folder into the folder your agent loads.

| Agent | Folder |
| --- | --- |
| Cursor | `~/.cursor/skills/` |
| Claude Code | `~/.claude/skills/` |
| Codex | `~/.agents/skills/` |

`crosstalk` needs pstack installed, and Node 18 or later or Bun.

## Test

```bash
node --test skills/crosstalk/scripts/scan.test.mjs
```

## Credits

- `layout` takes its numbers and failure examples from Isaac's article [Layout & Composition in Design](https://x.com/isaacdsign/status/2132899493947269622).
- `crosstalk` follows the conventions of Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack).
