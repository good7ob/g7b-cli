# Changelog

Releases are built by `.github/workflows/release.yml` when a `v<semver>` tag is pushed; the tarball is
`good7ob-cli.tgz` on the GitHub release (see [README](README.md#install)). The version lives in `package.json`.

## Unreleased

- Default forward command follows the run step hand-off of the 1-27 templates (backend #2291 / #2300): the prompt
  reads `currentStep` from `good7ob pm task get {taskId} --json` and does only that step (later steps are dispatched
  separately); a branch and a PR only for a step that writes code; progress with
  `good7ob run log append --text '<进度>'`; `run step done` / `agent end` end the step, used once after the step is
  done; git as `git -C <仓库目录>`. The whitelist adds `Bash(mkdir *)` (Gemini CLI: `run_shell_command(mkdir)`);
  `node` and `python3` still need approval. **Only for newly enrolled runners**: a profile that already has a forward
  command keeps it, also through a re-enroll into the same profile or `good7ob setup`. To switch an enrolled runner,
  `good7ob agent enroll` it into a new profile, or edit the command by hand with
  `good7ob --profile <name> config set agent.forward.command '…'`.

## 0.5.3（2026-12-30）

BUG-236（生产任务 1-36）: the CLI says what status the task actually got, not the one it asked for.

- `agent done` prints the status the server stored instead of the requested one (#179; BUG-236 C-1; backend #1634): a
  completion routed to acceptance says 「已提交验收，当前为完成待验收；验收人在「成果验证」或「推进 › 等我的」中通过后，任务才算完成」,
  another actual status is shown as 「当前状态为 x（请求的是 y）」, and a matching status keeps the old line. A held run
  step whose `taskStatus` is `awaiting_completion_approval` gets the same hint on a second line (also `agent end --done`).
  New `--json`: `{ taskId, requestedStatus, status, acceptanceRequired }`, or `{ taskId, stepReport }` for a run step.
- `run step done` gets the same hint (#180; BUG-236, 1-36): when the response's `taskStatus` is `awaiting_completion_approval`
  a second line says 「已提交验收：验收人在「成果验证」或「推进 › 等我的」中通过后，任务才算完成」. `--json` keeps the
  response as it was (`status` is still the step's) and adds `task: { requestedStatus: "completed", status, acceptanceRequired }`
  with `status` = the task status the run engine stored (`null` when not returned).
- The hint ends with 「任务才算完成」 (#181; BUG-236): the built-in run is DEV → TEST → ACCEPTANCE, so testing does not
  wait for acceptance; the unreleased wording of #179 / #180 (「……后续阶段（如测试）才会开始」) is gone.
- `agent end --done` without a run step gets it too (#182; BUG-236, 1-36; help page html #19): when the end response's
  `taskStatus` is `awaiting_completion_approval`, 「已提交验收：验收人在「成果验证」或「推进 › 等我的」中通过后，任务才算完成」
  follows the 「任务状态: 待验收」 line; other statuses print as before. `--json` adds
  `requestedStatus: "completed", status, acceptanceRequired` to the response (`status` = its `taskStatus`, `null` when
  not returned). `--blocked` and an end without a result are unchanged.

## 0.5.2

取代已撤回的 0.6.0，内容包含 0.6.0 的全部，另多了以下 5 项：

- Soft upgrade reminder: when the backend reports a newer release (`X-Latest-CLI-Version`), the CLI prints one line
  to stderr after the command; nothing is blocked and stdout / `--json` / exit codes are unchanged
  (#136; good7ob 生产任务 #8).
- `good7ob update`: one-step upgrade of a git-clone install (refuses on uncommitted changes, reports the failing step
  and the directory state); the reminder now says `good7ob update` for git installs (#137; good7ob 生产任务 #9).
- The soft reminder is quieter: the same latest version at most once per 24 h (recorded in `update-reminder.json` in
  the data dir, 0600), and never when `CI` is set; the forced-upgrade notice (HTTP 426) is unchanged (#177; #176).
- `run step done --pr / --artifact`, `run step fail --artifact`, `run artifacts add --ref`, the `prUrl` in `--files`,
  `run files report --pr` and `agent done --pr` only take links starting with a lowercase `https://` (trimmed; any
  host), as backend #2109 does. Anything else is refused locally with one error (Chinese, English, Japanese), exit 1,
  no request sent (#175; #174).
- `pm project get` prints the progress basis and breakdown next to the progress (已完成 x / 计入 n, 待验收, 按状态估算,
  人工填写, 缺工时; parts the backend does not send are left out); the two old counts are renamed
  「全部任务（含已取消、已保留、父任务）」 and 「已完成（含父任务）」, and a null progress shows 「—」 instead of 0%.
  `pm project recalculate` prints 「进度: a% → b%（口径）」 and is described as recalculating from the tasks'
  effective progress. `--json` output is unchanged (#173).

The rest is what 0.6.0 had:

### Credentials: the 0600 files by default, the keychain only when asked for
- New credentials (`config set api-key`, `agent enroll`, `setup`) go to the 0600 `config.json` / profile `env` file
  again, on every machine. The keychain is not probed or touched unless it is asked for: run
  `good7ob credentials migrate [--profile <n> | --all] --to keychain`, or set `GOOD7OB_CREDENTIAL_STORE=keychain`
  (for a new data dir; an existing one is moved with `migrate`). `GOOD7OB_CREDENTIAL_STORE=keychain` without a working
  keychain is still an error, never a silent file.
- Data dirs already in the keychain (moved there, or a fresh data dir under 0.5.1) keep working from it, and their new
  credentials keep going there. `credentials migrate --to file` brings them back to the files.
- `setup` and `service install` no longer offer to move plaintext into the keychain. They still check that the
  service's own environment can read a key in the keychain. `service install --yes` is still accepted and does
  nothing. The once-a-day hint in a terminal, and the `! 明文` line of `credentials status`, are gone.

### Task executor change reason (#171; backend #1960)
- `pm task update <id> --executor-type HUMAN --executor-id <user> --executor-change-reason <text>`: turning a task that
  has left 未开始 from an AI over to a person needs a reason (1–500 characters; the server answers 1000 without it).
  The option only goes with `--executor-type`; empty or longer than 500 characters is refused locally.

## 0.5.1

**Downgrading** to 0.5.0 or older: run `good7ob credentials migrate --to file` (with `--profile <name>` for each
profile) first. Older versions do not read the keychain and would find no key.

### Credentials in the system keychain (#162, #163, #165, #166; arc-0015)
- The key, the webhook secret (`agent.forward.secret`) and a profile's model keys now live in the system keychain
  (macOS Keychain, Windows Credential Manager, Linux Secret Service; service `good7ob-cli`, one entry per credential,
  account `<scope>/<name>`). `config.json` keeps only `credentials: { store, apiKeyHint, names }`. The 0600 files
  are the fallback: data dirs from before, CI, containers, and machines without a working keychain.
  `GOOD7OB_API_KEY` alone never touches the keychain. `GOOD7OB_CREDENTIAL_STORE=keychain|file` forces a store.
- Nothing moves by itself: existing data dirs keep their files, and an interactive terminal says at most once a day
  how to move them. New `credentials status`, `credentials migrate [--profile <n> | --all] [--to keychain|file]
  [--dry-run]` (each entry written and read back before the plaintext goes; a failure leaves that data dir as it was)
  and `credentials repair [--profile <n>]` (in a terminal: re-writes the entries with the node running now, e.g. after
  a node upgrade made macOS ask for permission on every read).
- `config set api-key` without a value reads the key without echo, or from stdin (the old form with the value still
  works but leaves it in the shell history). `config get / list` show only the last 4 characters and where the key is
  stored. `config clear-credentials` / `config reset` also delete the keychain entries. `setup` and `agent enroll` take
  `--token-stdin`.
- `agent listen` reads its credentials once at start, within 10 s. If it cannot, it sends no request, records the error
  in `listen-status.json` and exits **7**. The service does not restart on 7 (launchd, systemd
  `RestartPreventExitStatus=6 7`, Windows). `service status` then says to run `credentials repair` and
  `service install`. `agent status --json` / `service status --json` carry `credentialStore`, `credentialReadable`
  and `credentialError`.
- `service install` (new `--yes`) and `setup` offer to move a data dir still in plaintext into the keychain, then check
  that the service's own environment can read the key. A fresh move it cannot read goes back to the files.
  `service install` now waits up to 60 s for the first heartbeat. It exits 1 and keeps the service when there is no
  heartbeat, the key is refused (6) or the credentials cannot be read (7).
- `credentials repair` does not lose a key. It reads everything first. A delete that fails leaves that entry in the
  keychain untouched, with nothing written in plaintext. If an entry did leave the keychain, every credential it read
  goes back to the 0600 files and the data dir switches to the file. That covers a delete followed by a failed
  write, or a delete that timed out (60 s) and whose permission prompt was answered later while repair was still
  running. With an entry still not fixed, the last line says to run `repair` again, not `service install`.

### Runner children locked to their profile (#161, security)
- `agent listen` sets `GOOD7OB_PROFILE_LOCK` for the forwarded command. Inside it, a `--profile` or `GOOD7OB_PROFILE`
  naming another profile exits 1 without a request. With neither, the locked profile is used. A locked child uses
  `GOOD7OB_MCP_KEY`, and `setup` there reuses only the locked profile. A process that clears the variable itself is
  not stopped (see README, known limits).

### Agent pause / resume (#164, #167; desktop DF-36)
- `agent pause [--reason <text>]` / `agent resume`: local only (no request, no credential read, so no keychain
  prompt). While paused, `listen` still frees a finished slot and releases a timed-out task but claims nothing. A
  running task keeps its leases. `agent next` (manual claim) is not affected. `agent status --json` and
  `service status --json` carry `paused: {pausedAt, reason?} | null`.
- Every runner heartbeat while paused carries `paused: true` and `pauseReason`. **The platform shows the runner as
  paused only with a backend that supports pausing (backend #1878):** it answers `paused: true`, leases nothing to
  the runner, hands its unclaimed assignments back and keeps it online. **An older backend falls back to taking the
  runner offline once the slot is idle:** listen sends `DELETE /api/v1/me/heartbeat?runnerId=…` once, then only the
  plain employee heartbeat, and the platform shows the runner offline. `resume` brings it back online with the next
  heartbeat.

### Task status sync hooks (#153, #154; prd-0192)
- `agent hooks install | uninstall | status`: Claude Code session hooks, the task-sync skill, a Codex `AGENTS.md`
  block, the repository's project mapping and a git `pre-push` (`--no-git` skips it; `--git-template` for future
  clones, off by default). Uninstall removes only what install added and restores the rest byte for byte. `setup`
  installs the hooks by default (`--no-hooks` skips).
- `agent hook session-start | prompt | session-end` find the task (`GOOD7OB_TASK_ID`, then the prompt, then the branch
  name) and start, renew and end it on the platform. They only signal in linked repositories
  (`git config --local good7ob.projectId`) or with `GOOD7OB_TASK_ID`, and always exit 0 within 3 s.
  `agent hook git-pre-push` reports the not yet pushed commits whose title has `g7b #`, and never blocks a push.
- `agent start / end` accept display numbers. `agent end --done / --blocked` reports the slot's run step. Runner
  claims carry a session id, renewed every 20 minutes while the forwarded process runs.
- Needs a backend with the task-sync endpoints; against an older one the hooks stay silent and `agent start / end`
  work as before.

### PRD review and approvals (#156, #158, #159)
- Submitting a PRD for review no longer runs the AI analysis by default: `prd request-approval` and
  `prd proposal submit` charge nothing unless `--analyze-first` is given. The result line says what the backend
  actually did: an older backend that still judges on submit is reported as having charged.
- `prd analyze` skips a version that already has a valid judgment. New `prd supplement-analyze <approval-id>` adds
  the analysis to a review in progress (asks before charging; `--yes`, `--dry-run`).
- A reused judgment of the same version says 「已有本版本的 AI 分析，没有重复扣费」 instead of 「已扣 Credits」.
- `approval approve --ack-blockers <gate report id>` approves despite blockers. Without it, the blockers are listed
  with the command to use. A judgment made stale by a later delivery-level change is shown as such.

### Competitor analysis (#157)
- Permission errors (2000) tell reads from writes: reading needs 「任务与项目读取」 on an AI employee key, writing
  needs the competitor module enabled.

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
