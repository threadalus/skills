---
name: compute-wins
description: "Audit the history of agents in this codebase for work held up by CPU, RAM, or a busy machine, then open one pull request per fix, ranked by size of win and risk. Use for /compute-wins, 'where are we compute bound', 'why do agents slow this machine down', or 'make our builds and tests use less compute'."
disable-model-invocation: true
---

# Compute wins

Find where agents working in this codebase ran short of CPU, RAM, or machine time.
Then open a pull request for every change that makes the codebase or the workflow use less.

A list of slow commands is not the job.
The scan prints that in a second.
The job is to show what each one costs, why it costs that much, and that the change cuts it.

## What counts

A **win** makes the same work cost less, or stops work nobody needed.
It has a number from before and a number from after.

These are not wins.

- Skipping a check that nothing else runs.
  Moving a check is fine when you name where it runs now.
- Raising a memory limit or a timeout.
  That hides the cost.
- Buying a bigger machine.
- Time spent waiting on CI, a network, or a person.

## Steps

1. **Read the history.**
   Run this from the repo.

   ```bash
   node <skill dir>/scripts/history.mjs
   ```

   It needs Node 22.13 or later.
   It reads T3 Code's database, which holds every provider's commands, and the session files Claude Code and Codex keep.
   It opens all of them read-only.
   Never open `~/.t3/userdata` any other way, because T3 Code is using it.
   It covers 30 days.
   Pass `--days <n>` to change that, `--root <dir>` for a checkout it missed, and `--json` for every row.
   Check that `CODEBASE FOLDERS` and `SCANNED` name what you expected, and read `NOT SCANNED`.
   History stays on the machine that ran the agent, so name the machine you scanned.
   If the scan finds no commands, say so and stop.
   Do not guess at bottlenecks from the code alone.
2. **Find the bottlenecks.**
   Read each part of the report for a different problem.

   | Part | What it can show |
   | --- | --- |
   | `COST BY COMMAND` | The few commands that take most of the time |
   | `STRESS` | Runs that were killed, ran out of memory, or timed out |
   | `OVERLAP` | Agents running heavy work on top of each other |
   | `REPEATS IN ONE SESSION` | One agent running the same heavy command again and again |

   The scan matches words, so each row is a candidate.
   Open the session behind it and read what happened around the run.
   In T3 Code, use `t3_thread_read` with the thread ID, or `t3 thread show <id>`.
   Otherwise open the session file.
   A run's time can include a wait for approval, so do not trust one long run.
   Search the sessions for complaints as well, such as "slow", "hang", "freeze", "out of memory", and "too many processes".
   For each bottleneck, write down the command, its cost, the resource that ran out, and two sessions that show it.
   Drop a candidate you cannot tie to a resource, and count the drops.
3. **Find the cause.**
   Look in the codebase and in the workflow, because either can be the cause.
   - **Codebase.**
     No cache or a cache that never hits, a full build where a partial one would do, type checks and tests that cover everything for a one-file change, one worker per core with no cap, duplicate steps, heavy test setup, or unused dependencies.
   - **Workflow.**
     `AGENTS.md`, `CLAUDE.md`, or a skill that orders the full suite after every edit, a hook that repeats what CI runs, a `t3.json` setup script that installs and builds in every worktree, dev servers and simulators left running, or CI jobs that run on changes they do not cover.

   Profile the command before you blame a line.
   Name the limit you saw, such as one core at 100% or memory at its ceiling.
4. **Prove each win.**
   Work in a git worktree of your own, on a branch from the default branch.
   Run one heavy command at a time.
   This audit must not cause the problem it looks for.
   Check the load first with `uptime`, and wait while other agents are busy.
   Cap your own runs in time, and never kill a process you did not start.
   Measure the old way and the new way at least three times each, taking turns, with caches in the same state.
   Record wall time, CPU time, and peak memory.
   `/usr/bin/time -l` gives all three on macOS, and `/usr/bin/time -v` does on Linux.
   Confirm both ways did the same work: the same tests ran, the same files were built, and the same errors were caught.
   A win smaller than the spread between runs is not a win.
   When a full run would swamp the machine, measure a smaller case and say so.
   When the win is fewer runs, not faster ones, count the runs in the history that the change would have removed.
5. **Size it and rate the risk.**
   Size is the share of the timed work in the report that the change removes.

   | Size | It removes |
   | --- | --- |
   | High | 20% or more, or the cause of runs that were killed or ran out of memory |
   | Medium | 5% to 20% |
   | Low | Less than 5% |

   | Risk | It changes |
   | --- | --- |
   | High | Code that ships, or which failures get caught before a merge |
   | Medium | When or where a check runs, or how something is built |
   | Low | Only local speed, with the same checks in the same places |

   When you are between two, take the smaller size and the higher risk.
   Rank by size, then by lower risk.
6. **Open the pull requests.**
   Look for an open pull request or issue that already covers the win, and link it in place of a second one.
   Put one win in each pull request, so any of them can be merged or closed alone.
   Each branches from the default branch.
   If two touch the same lines, open the higher-ranked one and say in it what the other needs.
   Follow the repo's own rules for branches, titles, changelogs, templates, and linked issues.
   Run the checks the repo asks for before you push.
   Open them in rank order.
   The description starts with these lines, above any template.

   ```markdown
   COMPUTE WINS

   **Rank:** <n> of <total> | **Win:** <high, medium, or low> | **Risk:** <high, medium, or low>
   ```

   After them, write the problem and what it cost, what changed, the before and after numbers with the run count, what could go wrong, and how to undo it.
   Keep prompts, session text, secrets, and home folder paths out of it.
   A session ID is enough.
   Never merge one.
   If you cannot push or open a pull request, leave the branches in place, say what refused, and hand over the descriptions.

A win that no file in the repo can hold, such as a T3 Code setting or a limit on how many agents run at once, goes in the reply and not in a pull request.

**Reply:** the machine and the days scanned, then a table in rank order with each pull request's link, its win, its risk, and its before and after.
Then the wins that need a setting changed by hand.
Then the candidates you dropped and why, and the history you could not read.
