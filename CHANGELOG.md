# Changelog

Releases are built by `.github/workflows/release.yml` when a `v<semver>` tag is pushed; the tarball is
`good7ob-cli.tgz` on the GitHub release (see [README](README.md#install)). The version lives in `package.json`.

## 0.5.0

### Task progress (`pm task`) (#150)
Needs a backend that has the task-progress API (production has it since 2026-12-16). Against an older backend the
progress source is simply not shown and the other commands behave as before.
- `pm task update <task> --progress <0-100|auto>`: a number sets the manual progress, `auto` clears it so the
  progress is estimated / rolled up again; leaving the flag out does not touch the progress.
- `pm task create --progress <0-100>` sets the progress when the task is created (`auto` is not accepted there).
  The value is checked locally (integer 0–100, or `auto` for update); an invalid value is a usage error and no
  request is sent.
- `pm task get` / `list` show the effective progress and where it comes from: `30%（估）` for an estimate,
  `（汇总）` for a roll-up, a plain number for manual / completed. `--json` passes `progressSource` /
  `manualProgress` through unchanged; `list --csv` appends `Progress,ProgressSource` columns.
- `pm task create` prints the `hints` the backend returns, one line each after the result (known codes add the
  `pm task update <id> …` command that fills the gap). `--json` does not print hint text; the backend's `hints` stay in
  the JSON as they are. No hints from the backend, nothing printed.
- Help text spells out the formats of `--deadline` (`YYYY-MM-DD` means 23:59, or give a time) and
  `--planned-*-date` (`YYYY-MM-DD` only).

## 0.4.1

### Design documents
- New `design` command group for the platform's design documents: `design list` / `get` (`--out <file>` saves the
  body) / `create` / `update` / `submit-review` / `propose` / `versions`. `create` and `update` read the document back
  and compare the body with the local file character by character, and exit non-zero on any difference. `update` on a
  published document points to `design propose`. There is no delete command.
- `design create`: when the create request times out (client timeout, any 502 / 503 / 504 whether the body is HTML or JSON, connection reset) the error now
  tells you to run `design list` before retrying, since the draft may already exist and a retry can create a duplicate.

## 0.4.0

### PRD
- `prd import-file` sends the document version: `--version <x.y.z>`, or by default the 「文档信息 / 版本」 line of the
  file, so the platform version follows the document (#141).
- `prd sync-structure` is registered: diff sync of the requirement tree (marks ids that left the document as removed),
  one file at a time; it stops on `NEEDS_CONFIRMATION` or an error unless `--confirm` is given (#140).
- `prd import-structure` / `prd sync-structure` read the RPs of old-format PRDs (files without a `## FP-` heading,
  `需求ID:` lines, three-column RP tables) and list every skipped FP / RP instead of dropping it silently (#139).
- `prd import-structure` / `prd sync-structure` take `prdVersion` from 「文档信息 / 版本」, the same value
  `import-file` writes (#142).
- New batch commands for the review flow: `prd analyze` (AI analysis, uses Credits), `prd gate-ignore --reason`
  and `prd proposal submit` (uses Credits). They accept PRD numbers, ranges (`prd-0001..prd-0138`) and `--file`
  lists, support `--dry-run` and `--json`, and print one result line per PRD (#143).

### Agent
- `agent start <taskId> --estimate <hours>`; `agent end <taskId> --done [--summary]` / `--blocked <reason>` (#145).
- Step reports read the Claude Code session and report step-level token usage (BUG-634, #144).
- The default hand-over prompt asks the task owner a Question and stops; `agent done --status blocked` reports
  BLOCKED for a run step (#135).

## 0.3.0

First release with a downloadable tarball (0.2.0 had no attachment). Highlights since 0.2.0:

### Install, setup and runner
- `good7ob setup <token>` onboarding wizard, background service (`service install / status`) and `--profile <name>`
  configuration profiles; `agent enroll` redeems a runner enrollment token (needs a backend with
  `/api/v1/runner-enrollments`).
- Prebuilt release tarball `good7ob-cli.tgz` (+ `.sha256`) on GitHub Releases; hosted runner image
  `ghcr.io/good7ob/runner`.
- Release installs always talk to production; dev is a second clone with `dev-env.json`.
- The CLI reports its real version (`User-Agent: good7ob-cli/<version>`); the backend can force an upgrade (HTTP 426).

### New command groups
`agent` (claim / start / end / listen, token-usage Stop hook), `run`, `automation`, `idea`, `decision`, `habit`,
`uc`, `ui`, `cache`, `kb`, `file`, `question`, `competitor`, `eval`, `estimate`, `deliverable`, `artifact`, `github`,
`heartbeat`, `sync`, `dev-info`, `content`, `req`, `feat`, `template`, `trace`, `workspace`, `qc run / pipeline / gate`,
`test-run`.

### Existing groups
- `pm`: task tags, dependencies (`dep`), planned dates, time / estimate / effort, `parent-seq` task numbers,
  `submit-acceptance`, `task verifier --verifier-id`, requirement-drift checks, `pm health` (forecast, budget, what-if,
  diagnosis, reports), `pm activity`.
- `qc`: `bug` accepts `BUG-12` / `12` short numbers and shows `displayNo`, `bug create --product-id`, `bug update`,
  testcase update / automation assessment.
- `infra`: `X-Org-Id` on every call, bill schedule endpoints, bind-resource fixes, 64-bit ids kept as strings.
- All requests send `X-Time-Format: epoch-ms`; text output shows JST.

### Fixes and security
- Local commands run with argument arrays, credential files are mode-restricted, downloads refuse non-https redirects,
  CSV output is escaped, dependencies upgraded.
- `github sync` no longer misses PRs on large repositories; long ids no longer lose precision.

## 0.2.0
Previous tag; no release attachments.
