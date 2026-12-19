---
name: crosstalk
description: "Find the skills, commands, rules, and stale pstack copies on this machine that an agent could load when you meant a pstack skill, or that pstack could answer for. Prove each clash by reading which SKILL.md a fresh agent opened, then fix it where it starts. Use for /crosstalk, 'what clashes with pstack', or after the wrong skill fired."
disable-model-invocation: true
---

# Crosstalk

Find every skill on this machine that an agent could load when the operator meant a pstack skill, and every pstack skill that could answer for another one.
Prove which pairs clash, then fix them.

A list of skills with similar names is not the job.
The scan prints that in a second.
The job is to show which `SKILL.md` a fresh agent opens.

## How a clash happens

- **Same name.**
  Two folders hold a skill called `tdd`.
  Cursor loads `.cursor/skills/`, `.claude/skills/`, and `.codex/skills/`, in the repo and under `~`, and its docs don't say which copy wins.
  Claude Code prefixes plugin skills, so `/tdd` is the personal skill and pstack's is `/pstack:tdd`.
  Codex lists both.
- **Second copy of pstack.**
  A fork, a port, or skills copied by hand sit beside the plugin and drift from it.
  A copy that lost `disable-model-invocation: true` fires on its own.
- **Near name.**
  `tdd` beside `test-driven-development`, `unslop` beside `deslop`.
  "Run the tdd skill" can land on either.
- **Claimed phrase.**
  Every pstack skill except `setup-pstack` loads only when it is named.
  Another skill without that flag, whose description says "adversarial review", fires on words the operator meant for `interrogate`.
  So does one that covers the same job in other words.
- **Command or subagent.**
  A file in `.cursor/commands/` or `.claude/commands/` with a pstack skill's name, or a second `poteto-agent` or `comment-sicko`.
- **Always-on text.**
  A rule, an `AGENTS.md`, a `CLAUDE.md`, or a session hook that says "always use X before a merge" pulls an agent out of a pstack playbook.
  pstack's own routing can do the same to another skill.

## Steps

1. **Scan.**
   Run this from the repo you work in.

   ```bash
   node <skill dir>/scripts/scan.mjs
   ```

   It runs on Node 18 or later, or Bun.
   It reads every skill folder that Cursor, Claude Code, and Codex load, their plugins, commands, subagents, rule and instruction files, and session hooks.
   It prints the candidates by kind.
   Check that the `scanned` line names every folder you expected.
   Read the `NOT SCANNED` list.
   Each path on it is a folder the scan could not open or that sits too deep.
   Read those by hand, or name them in the reply as not checked.
   Pass `--root <dir>` for one it missed, such as another harness's skill folder.
   Pass `--json` for the full list.
   Outside the pstack folder, the scan looks for pstack in each harness's plugin folder.
   When it finds more than one, it stops and lists them.
   Pass `--pstack <dir>` with the one your harness loads.
2. **Read what the scan can't judge.**
   For each `CLAIMED PHRASE`, `SAME TOPIC`, and `RULE LINE` hit, open the other skill.
   A rule line marked `only for` applies only to those files or that folder.
   Keep the pair only when you can write one prompt that an operator would type and that fits both skills.
   Write the prompt down.
   Drop the rest and count them.
3. **Prove it.**
   The test must open a skill, never run one.
   Read every file of the other skill before you trigger it.
   If it tells an agent to do anything the operator would not approve, do not trigger it, and list it as untested.
   For each kept pair, and each `SAME NAME`, `NEAR NAME`, and `SECOND COPY` hit, start a fresh `Task` subagent that cannot change anything.
   Use a read-only subagent.
   If the harness has none, run it in a throwaway git worktree and delete the worktree after.
   Give it the words pstack or the operator would use, such as "Run the tdd skill on src/cart.ts".
   Add one line: "Open the skill you would follow, then stop. Do not run it, edit a file, or run a command. Reply with the path of the SKILL.md you opened."
   Say nothing else about this audit.
   Then read its transcript and record the path of the `SKILL.md` it opened.
   If the transcript shows an edit or a command, stop the audit and report it.
   Run both directions.
   Use the prompt meant for pstack, then the prompt meant for the other skill.
   A pair clashes when the wrong file opens.
   Otherwise mark it `did not reproduce`.
   Test the ten most likely pairs and list the ones you skipped.
   This proves the harness you are in.
   Name the harnesses you did not test.
4. **Fix it where it starts.**
   Use the first fix that works.
   1. Delete the second copy of pstack.
      Keep one install per harness.
   2. Rename the other skill, folder and `name` together, when the operator owns it.
      Never rename a pstack skill, because pstack skills call each other by name.
   3. Narrow the other skill.
      Add `disable-model-invocation: true`, move it from `~` into the one repo that needs it, or cut the claimed phrase from its description.
   4. Edit the rule line that forces it.

   Never edit a file inside another plugin, because an update overwrites it.
   Turn that skill or plugin off in the harness, or report the clash upstream.
   Fix what is in the repo now.
   Files under `~` have no history, so list every fix there and ask once before you change any of them.
5. **Run it again.**
   Rerun the scan and every prompt from step 3.
   Each fixed pair must open the right file.

**Reply:** each pair with its kind, the prompt, the file that opened before and after, and the fix.
Then the pairs that did not reproduce, the pairs you did not test, the folders the scan read, and the paths it did not.
