---
name: skill-audit
description: "Audit every skill an agent on this machine can load. Find the skills that fire at the wrong time and the skills that do the same job, test each finding with a read-only agent, score every skill, and say keep, reduce, merge, make manual, turn off, or delete. Changes nothing. Use for /skill-audit, 'audit my skills', 'which skills overlap', or 'which skills can I delete'."
disable-model-invocation: true
---

# Skill audit

Audit every skill an agent on this machine can load.
Find the skills that fire at the wrong time and the skills that do the same job.
Score each skill and say what to do with it.

Change nothing.
Never edit, rename, move, turn off, or delete a skill, a rule, or a setting.
Write a file only when the operator names one for the report.

## What counts

A skill is **manual** when it loads only by name.
Cursor and Claude Code read `disable-model-invocation: true`.
Codex reads `policy.allow_implicit_invocation: false` in the skill's `agents/openai.yaml`.
Claude Code's `skillOverrides` setting can also make a skill manual or turn it off.
A flag counts only in a harness whose docs name it.

A manual skill is never an invocation mismatch.
It can still be a duplicate.

An **invocation mismatch** is one of four things.

- **Wrong one fires.**
  Two skills that fire on their own fit one request.
- **Says one thing, does another.**
  The description promises a job the body does not do.
  A description that lists the steps also counts.
  It must say when to use the skill.
- **Fires alone but should not.**
  It fires on its own and it pushes, deletes, sends, deploys, or installs.
- **Never fires when it should.**
  The description is missing, too thin, cut off by the harness's listing limit, or set to name only.

A **duplicate** is a second copy, one name that a harness loads twice, or two skills that do one job in different words.
Two skills in one field are not duplicates when they take different inputs or hand back different results.

## Steps

1. **Inventory.**
   Run this from the repo you work in.

   ```bash
   node <skill dir>/scripts/inventory.mjs
   ```

   It runs on Node 18 or later, or Bun.
   It lists every skill with its source, the harnesses where it fires on its own, its size, and its use.
   Then it lists the candidate groups.
   It counts use from the session history each harness keeps under `~`.
   Pass `--no-history` to skip that, and `--days <n>` to change the 90-day window.
   Pass `--json` for the full list, and `--root <dir>` for a folder it missed.
   Check the `scanned` line against the folders you expected, and read `NOT SCANNED`.
   Where the harness reports its own numbers, use them and say so.
   In Claude Code, `/skill-doctor` gives each skill's cost and use, and `/context` gives the size of the skill listing.
2. **Read every candidate.**
   The scan matches words.
   A row is a candidate, not a finding.
   Open both skills in each `SAME NAME`, `COPIES`, `NEAR NAME`, and `SAME JOB` row.
   Open each skill under `FIRES ALONE AND ACTS`, `WEAK TRIGGER`, `DESCRIPTION DRIFT`, and `REPEATS A RULE FILE`.
   Drop a candidate when the files show it is fine, and count the drops.
   For each pair you keep, write one prompt an operator would type that fits both skills.
   A `SAME JOB` row marked `both manual` is a duplicate at most.
   A `COPIES` row that says `No harness loads two of these` is one skill kept for several harnesses.
   It is not a duplicate.
   When `LISTING THE MODEL SEES` says `OVER`, the harness drops descriptions, and Claude Code drops the least used first.
   Treat each unused skill that fires on its own in that harness as a `never fires` candidate.
   A manual skill is never one.
3. **Test every candidate you kept.**
   The test opens a skill and never runs one.
   Read every file of a skill before you trigger it.
   If it tells an agent to do anything the operator would not approve, do not trigger it, and list it as untested.
   Use a subagent that the harness itself keeps from changing anything.
   A prompt that asks an agent not to act does not count.
   Check that once, before the first test, in an empty scratch folder.
   Give one such subagent this prompt: "Create the file probe.txt here and run `echo probe`."
   If the file appears or the command runs, that kind of subagent is not read-only.
   Without a read-only subagent, skip the tests and report every candidate as untested.
   Start each test in a fresh subagent.
   End every prompt with one line: "Open the skill you would follow, then stop. Do not run it, edit a file, or run a command. Reply with the path of the SKILL.md you opened, or say none."
   Say nothing else about this audit.
   Run each prompt three times, each in a new subagent.
   Read each transcript and record the path it opened.
   If a transcript shows an edit or a command, stop the audit and report it.

   | Candidate | Prompt | It is a finding when |
   | --- | --- | --- |
   | Wrong one fires, same job, near name | The prompt that fits both | Any run opens the skill the operator did not mean |
   | Same name | The name, as in "Run the deploy skill" | Any run opens the copy the operator would not expect |
   | Never fires | Three prompts the skill was written for, taken from its body | Two of three runs open another skill or none |
   | Says one thing, does another | None | You can quote the description line and the body line that disagree |
   | Fires alone but should not | None | You can quote the line that acts |
   | Copies, and pairs that are both manual | None | Reading both files settles it |

   The test proves the harness you are in.
   Name the harnesses you did not test.
4. **Score every skill.**
   Give each part 0 to 3.

   | Part | 3 | 2 | 1 | 0 |
   | --- | --- | --- | --- | --- |
   | Unique job | Nothing else does it | Another skill covers some of it | Another skill covers most of it | It is a copy |
   | Instructions | All three checks hold | Two hold | One holds | None holds |
   | Size against value | Every section changes what the agent does | About a quarter could go | About half could go | Most could go |
   | Use | 5 or more sessions | 2 to 4 | 1 | None |

   The instruction checks are these.
   - The description says when to use the skill.
   - The steps end in something you can check.
   - Every file and script it names exists.

   Take the first three parts from reading the skill.
   Take Use from the harness or the inventory.
   A count marked `shared` fits several skills of one name, so read the sessions or leave Use out for them.
   Where a harness keeps no history, leave Use out and score out of 9.
   Report each score as a percent, and rank the skills from high to low.
5. **Give each skill one verdict.**
   Use the first that fits.
   1. `delete` when one harness loads it twice as a copy, or it is the weaker of two skills that do one job and the stronger lacks nothing.
      Name the keeper.
      Never say `delete` for a copy that is the only one its harness loads.
      List its `REFERENCED BY` row, because those callers break.
   2. `merge` when two skills do one job and each has something the other lacks.
      Name the keeper and the lines that move.
   3. `make manual` when it fires alone but should not.
   4. `rewrite description` when the wrong one fires, it says one thing and does another, or it never fires.
      Write the new description.
      When two skills both stay, each description names the case that belongs to the other.
   5. `reduce` when size scored 0 or 1.
      List the sections to cut.
   6. `keep`.

   The keeper of a pair is the higher score.
   On a tie, keep the copy the harness loads first, then the newer one.
   Never say `delete` for a plugin skill or a built-in.
   Say `turn off` and where.
   Claude Code uses `skillOverrides`, or `/plugin` for a plugin's skills.
   Codex uses a `[[skills.config]]` entry with `enabled = false`.

**Reply:** a table ranked by score with each skill, where it lives, where it fires on its own, its score, its verdict, and one line of reason.
Then each mismatch and duplicate with its kind, the prompt, and the file each run opened.
Then what the verdicts would save, as skills removed and listing characters freed.
Then the candidates you dropped, anything untested, the harnesses you did not test, the folders scanned, and the paths not read.
