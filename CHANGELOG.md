# Changelog

All notable changes to this repository are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `layout` skill: layout rules with numbers, and a check on the rendered screen at three widths.
- `crosstalk` skill: finds skills, commands, rules, and hooks that an agent could load in place of a pstack skill, with a scan script and its tests.
- README table of skills, install folders for Cursor, Claude Code, and Codex, and the test command.
- `crosstalk` scan: lists every path it could not read under `NOT SCANNED` and marks the report incomplete.
- `crosstalk` scan: reads a Codex home set by `CODEX_HOME`, Codex subagents in TOML files, commands and rules inside other plugins, instruction files in subfolders, and rules limited to some files.
- `crosstalk` scan: finds a rule whose forcing word and skill name sit on neighbouring lines.
- `crosstalk` scan: reads only regular files up to 2 MB, and lists a device, a pipe, or a larger file under `NOT SCANNED`.
- `skill-audit` skill: audits every skill Cursor, Claude Code, and Codex can load for invocation mismatches and duplicates, scores each skill, and gives a verdict without changing anything, with an inventory script and its tests.
- `compute-wins` skill: finds where agents in a codebase ran short of CPU, RAM, or machine time, and opens one ranked pull request per fix, with a read-only history script and its tests.

### Changed

- `crosstalk` step 3 opens a skill and never runs one: the test subagent is read-only and is told to stop after opening the skill.
- `crosstalk` scan: a short plain skill name in a rule counts only where the text marks it as a skill.
- `crosstalk` scan: a `pstack-models` rule file is read for lines about other skills.

### Security

- `crosstalk` scan: control and direction characters from scanned files are printed as visible escapes in the report and in `--json` output.
