# @good7ob/cli

Official command-line interface for the good7ob platform.

## Install

```bash
npm i -g https://github.com/good7ob/g7b-cli/releases/latest/download/good7ob-cli.tgz
good7ob --version
```

Installs the latest GitHub release (a prebuilt tarball; nothing is built on your machine; Node.js `>= 16`). It is not published to npm. A pinned version: `https://github.com/good7ob/g7b-cli/releases/download/v0.3.0/good7ob-cli.tgz`; upgrading is the same command again. Release history: [CHANGELOG.md](CHANGELOG.md). To work on the CLI itself, see [Local development](#local-development).

This repository currently contains the active TypeScript CLI implementation at the repository root (`src/` → `dist/`).

## Features

- `config` — manage local CLI configuration
- `infra` — cloud applications, resources, costs, and bills
- `pm` — projects, tasks, workflows, reports, and tags
- `org` — organizations, members, invitations, products, and subscriptions
- `qc` — QA / bug tracking and quality reports

## Requirements

- Node.js `>= 16`
- npm `>= 8`

## Local development

```bash
npm install
npm run build
node dist/index.js --help
```

To make the command available globally from your local checkout:

```bash
npm link
good7ob --help
```

## Configuration

The CLI stores local configuration in:

```text
~/.good7ob/config.json
```

Default values:

- API address: fixed to `https://api.good7ob.com` (production). It cannot be configured, and `apiUrl` in the file is ignored.
- `apiKey`: empty

### Dev / test installs

A release install always talks to production. To reach another environment, clone the repository a second time and mark
that clone as a dev install by creating `dev-env.json` next to `package.json` (it is git-ignored and not published):

```bash
echo '{"name":"dev","apiUrl":"https://api-dev.good7ob.net"}' > dev-env.json
npm install && npm run build
```

The dev clone talks to that address and keeps its own config and local state in `~/.good7ob-dev` (production uses
`~/.good7ob`), so the two never share a key, an org, a project or a work slot and can be used side by side on one machine.
A dev clone prints `[good7ob] 使用 dev 环境：<地址>` on stderr for every command. Give it its own command name, e.g.
`alias good7ob-dev='node /path/to/dev-clone/dist/index.js'`.

### Common config commands

```bash
# Set API key: without a value it is typed without echo (or read from stdin), so it never sits in the shell history
good7ob config set api-key
printf %s "$KEY" | good7ob config set api-key

# Read one value
good7ob config get api-key

# List current config (API key is masked)
good7ob config list

# Remove only the stored API key
good7ob config clear-credentials

# Reset config to defaults
good7ob config reset
```

> Note: the supported config keys are `api-url`, `api-key`, `user-id`, and `theme`.

### Where credentials are stored (0600 files, or the system keychain)

The key (`api-key`), the webhook secret (`agent.forward.secret`) and a profile's model keys (`ANTHROPIC_API_KEY`,
`CLAUDE_CODE_OAUTH_TOKEN`, …) live in one of these stores (arc-0015):

- **0600 files** (the default): `config.json` and the profile's `env` file.
- **System keychain** (only when asked for): macOS Keychain, Windows Credential Manager, Linux Secret Service (via
  `@napi-rs/keyring`). Service `good7ob-cli`, one entry per credential, account `<scope>/<name>` (scope `default`,
  `flavor:<name>` or `profile:<name>`). `config.json` then keeps only `credentials: { store, apiKeyHint, names }`,
  never the key.
- **Environment (read only)**: `GOOD7OB_API_KEY` (CI: nothing touches the keychain or the disk), and in a Runner child
  `GOOD7OB_MCP_KEY` (see the profile lock below).

New credentials (`config set api-key`, `agent enroll`, `setup`) go to the 0600 files; the keychain is not touched. To use
the keychain, move a data dir with `credentials migrate --to keychain`, or set `GOOD7OB_CREDENTIAL_STORE=keychain` before
a new data dir gets its first credential (keychain without a keychain is an error, never a silent file). A data dir
already in the keychain (e.g. from 0.5.1) keeps reading and writing there. Nothing moves by itself.

```bash
good7ob credentials status [--json]                 # each data dir: store, readable now, …abcd
good7ob credentials migrate [--profile <n> | --all] --to keychain [--dry-run]   # opt in: written + read back, then the plaintext goes
good7ob credentials migrate --to file               # back to the files — do this before downgrading to an older CLI
good7ob credentials repair [--profile <n>]          # in a terminal: re-write entries the Runner cannot read (exit 7)
```

`service install` and `setup` do not offer the keychain; for a profile in the keychain they check that the service's own
environment can read the key, and stop if it cannot. A Runner (`agent listen`) reads its credentials once at start,
within 10 s; if the keychain is locked, an entry is gone or a permission prompt nobody answers blocks it, it exits
**7**, the service does not restart (like exit 6), and `service status` says to run `credentials repair`. macOS: a node from another build (e.g. after an nvm upgrade) may be asked for permission on
read, which is what `repair` fixes; a Mac reached only over SSH (keychain locked) should use the files.
The keychain keeps keys out of `cat`, an agent's Read / Grep, backups and synced folders; it does not stop a program written to
read the keychain as the same OS user.

## Version and forced upgrade

The version lives in `package.json` only. `good7ob --version` prints it and every request reports it as
`User-Agent: good7ob-cli/<version>`; bump it with each release.

The backend can require a minimum version (admin console, system config key `cli.min_version`, e.g. `0.3.0`; empty =
no minimum). A CLI below it gets HTTP 426 on every request, prints both versions with the upgrade steps and exits
with code 1 without running the command:

```text
✗ good7ob CLI 版本过低：当前 0.3.0，服务端要求最低 0.4.0。命令没有执行。
  升级：cd "/path/to/g7b-cli" && git pull --ff-only && npm install && npm run build
```

### Soft reminder for a newer version

The backend can also say what the latest release is: normal responses then carry `X-Latest-CLI-Version: <x.y.z>`
(no `v`). When this CLI is behind, the command runs as usual and, after it finishes, one line goes to **stderr**
(stdout, `--json` output and the exit code are untouched):

```text
提示：good7ob CLI 有新版本 0.4.0（当前 0.3.0），升级：good7ob update
```

At most one line per run, for the highest version seen. Nothing is printed when the header is missing or malformed, the
versions are equal, this CLI is newer, or the version is a pre-release (`0.4.0-rc.1` is never advertised; a pre-release
CLI counts as older than its own release), or the run stopped on the forced-upgrade notice above (it already says how
to upgrade). `--version` and `--help` make no request, so they never remind. A non-git install is pointed at the
reinstall command instead of `good7ob update`.

The same latest version is reminded of at most once every 24 hours: the last one shown is recorded in
`update-reminder.json` in the data dir (`~/.good7ob`, or the profile's directory; a 0600 file). A newer version is
reminded of at once. Nothing is printed when `CI` is set (anything but empty, `false` or `0`). Whether stderr is a
terminal does not matter: the line is mostly read by AI agents.

### `good7ob update`

Upgrades a **git-clone install** in place by running the same steps the forced-upgrade notice prints
(`git pull --ff-only && npm install && npm run build` in the install directory) and prints the version before and after.
It makes no backend request.

- Refuses, without touching anything, when tracked files have uncommitted changes (untracked and git-ignored files such as
  `dev-env.json` do not count and are left alone), when the branch has no upstream, or when the remote cannot be fetched.
- Already up to date (nothing new upstream): says so and exits 0.
- If a step fails it says which step it stopped at, what state the directory is in (code updated or not, `node_modules` /
  `dist` possibly stale) and the commands to continue or to go back; a diverged branch stops at `git pull --ff-only`
  with the checkout unchanged.
- A non-git install (npm global install of the release tarball) is not touched; it prints the reinstall command
  (`npm i -g https://github.com/good7ob/g7b-cli/releases/latest/download/good7ob-cli.tgz`) and exits 1.

## Time fields

The CLI sends `X-Time-Format: epoch-ms` on every request.

- Text output shows date-times as Asia/Tokyo (JST) wall time, `yyyy-MM-dd HH:mm:ss`, whatever the local time zone.
- `--json` passes the backend values through unchanged: date-time fields (`createdAt`, `updatedAt`, `completedAt`, `deadline`, ...) are **epoch milliseconds (a UTC instant)**, not JST strings. Convert with `new Date(ms)`, or add 9 hours for JST wall time. Date-only fields (`LocalDate`, e.g. `startDate` on some endpoints) stay `yyyy-MM-dd` strings.

## Command groups

Top-level help:

```bash
good7ob --help
```

### `config`

```bash
good7ob config --help
```

Manage local CLI configuration.

### `infra`

```bash
good7ob infra --help
good7ob infra resource --help
good7ob infra cost --help
good7ob infra bill --help
good7ob infra app --help
```

Manage cloud infrastructure, resources, costs, and billing.

### `pm`

```bash
good7ob pm --help
good7ob pm project --help
good7ob pm task --help
good7ob pm workflow --help
good7ob pm report --help
good7ob pm tag --help
good7ob pm health --help
good7ob pm activity --project 1 --since 0 --limit 100     # activity feed, cursor mode (footer gives nextSinceId)
good7ob pm activity --task 7                              # page mode
good7ob pm activity post --task 7 --summary "done, please review"
good7ob pm activity delete 13492 --task 7     # remove a manual note you posted
```

Project management commands for projects, tasks, workflows, reports, tags, product health and the task / project activity feed.

```bash
good7ob pm health 10                                   # KPIs: progress, scope vs baseline, velocity, ETA
good7ob pm health config set 10 --basis STORY_POINT --status-completion in_progress=40
good7ob pm health scope-change add 10 --delta -12.5 --reason "drop export"
good7ob pm health burnup 10 --from 2026-09-01           # table + text chart
good7ob pm health snapshots rebuild 10 --days 14
good7ob pm health forecast 10                          # P50/P80 completion dates ("数据不足" when history is too short)
good7ob pm health cost 10                              # budget vs actual vs progress, EAC
good7ob pm health budget set 10 --amount 10000000 --currency CNY --labor-rate 200 --token-price-per-million 7.5
good7ob pm health cost-entry add 10 --category cloud --amount 1200.50 --currency CNY --date 2026-09-01
good7ob pm health what-if 10 --add-scope 100 --deadline 2026-12-01   # simulation only, nothing is saved
good7ob pm health diagnosis 10                         # deterministic findings; `explain` adds AI commentary
good7ob pm health report generate 10 --period week     # then: report list 10 / report get 7 --out weekly.md
```

`pm health` also covers the workload basis config, the scope-change log, burnup and snapshot rebuild, plus progress intelligence: P50/P80 forecast, budget and cost entries, cost progress, what-if, diagnosis, AI explanation (AI-generated, needs human review) and management reports. See `FEATURES.md`.

### `idea`

```bash
good7ob req add make orders exportable           # alias of idea create: title only, source pm, product from GOOD7OB_PRODUCT_ID
good7ob idea list --product 3
good7ob idea get 12
good7ob idea solution add 12 --name "async export" --effort-backend 5 --cost 30000 --confidence medium --kpi "time:5h:2h:hours"
good7ob idea select 12 34 --reason "lowest cost"   # approves the idea, generates a PRD session
good7ob idea select 12 34 --reason "lowest cost" --require-approval   # files an approval instead; idea stays evaluating
good7ob idea comment add 12 --text "go with the backend option"
good7ob idea tag set 12 --tags backend,ai
good7ob idea merge 13 --into 12
good7ob idea generate 12 --count 3 --hints "reuse the export component"   # AI drafts 2-4 solutions (ESTIMATES; spends tokens)
good7ob idea correction 3                                                 # per-product estimate correction factors
good7ob idea change-set create 12 --title "order export rollout"
good7ob idea change-set analyze 5 && good7ob idea change-set item confirm 5 11
good7ob idea change-set submit 5                                          # files an approval
good7ob idea change-set apply 5                                           # creates tasks + trace links; documents are NOT edited
good7ob idea review start 12 && good7ob idea review metrics 12 --metric "NPS:40::pts"
good7ob idea review complete 12                                           # released -> validated
```

Idea pool: capture ideas, compare solutions with structured estimates, pick one (optionally through approval), collaborate with comments / attachments / tags / relations, merge duplicates, AI-generated solutions with historical estimate correction, change sets (impact analysis → approval → Apply into tasks) and post-release effect reviews. See `FEATURES.md`.

### `workspace`

```bash
good7ob workspace queue --limit 50 --status active --action-type PLAN_APPROVAL
good7ob workspace queue --action-type BUG_FIX          # bugs assigned to me
good7ob workspace queue counts
good7ob workspace queue snooze 501 --until +2h        # or an ISO time (no offset = UTC)
good7ob workspace queue approve 501 --comment "LGTM"   # decide in place: approval / task plan / task completion
good7ob workspace queue reject 502 --comment "out of scope"
good7ob workspace queue dismiss 503                    # also: done, reopen
good7ob workspace overview
good7ob workspace tasks --group waiting -p 1 --page-size 20
good7ob workspace products --scope following
good7ob workspace product follow 12                    # or unfollow
good7ob workspace orgs
good7ob workspace queue --sort score                  # highest priority score first (adds a score column)
good7ob workspace ai-team --status error              # my AI employees: state, tasks, queue, stats
good7ob workspace ai-team log 7 --from 2026-09-12 --to 2026-09-19
good7ob workspace daily-report generate --ai          # or: daily-report [--date d] to read the stored one
good7ob workspace next-actions --limit 10             # what to do first, with scores and reasons
```

What is waiting on you (approvals, info requests, blocked/paused tasks, alerts, risks) with snooze / dismiss / done / reopen and in-place approve / reject, plus overview and your tasks, products and organizations, your AI team (state, work log), the AI daily report and ranked next actions. See `FEATURES.md`.

### `release`

```bash
good7ob release create --product 12 --name "v1.2 发布" --version 1.2.0 --end 2026-10-15
good7ob release tasks add 7 --task-ids 101,102,103
good7ob release start 7
good7ob release request-approval 7 --description "ready to ship"   # opens an approval
good7ob release baseline 7 --note "scope frozen"
good7ob release health 7
```

Plan a release, attach tasks, start it, ask for approval; baseline its scope and read its health/velocity. Approving is done with `approval`. See `FEATURES.md`.

### `approval`

```bash
good7ob approval list --mine              # pending requests I can decide
good7ob approval approve 31 --comment "LGTM"
good7ob approval reject 31 --comment "scope unclear"   # --comment is required
```

Decide, inspect or cancel approval requests. There is no create command: features open requests themselves (e.g. `release request-approval`, `prd request-approval`).

### `automation`

```bash
good7ob automation list --status enabled
good7ob automation create --name "夜间开发" --project 7 --trigger periodic --every weekly --weekday mon,wed --at 22:00 --tags auto --max-tasks 2
good7ob automation preview --cron "0 22 * * 1-5"      # next fire times, nothing saved
good7ob automation templates                         # built-in + published org workflows, runnable or not
good7ob automation update 12 --workflow nightly-dev --workflow-version latest   # use a published workflow (key or wf:<id>)
good7ob automation enable 12                          # enable = authorise (owner/admin)
good7ob automation run 12 --wait                      # manual run -> run id (= execution plan id)
good7ob automation pause 12 --reason "maintenance"
good7ob automation settings set --require-enable-approval
# window-loop (prd-0187): one long run per window; the window, --stop-accepting and --hard-deadline are required
good7ob automation create --name "夜间长跑" --project 7 --trigger window-loop --window 22:00-06:00 --stop-accepting 05:30 --hard-deadline 06:00 --max-tasks-per-run 200 --spawn-max-per-run 50 --spawn-require-link true
good7ob automation preview --trigger window-loop --window 22:00-06:00 --stop-accepting 05:30 --hard-deadline 06:00
good7ob automation draft list --status pending        # task drafts AI employees proposed in a run
good7ob automation draft approve 5                    # human key only; creates the task (pending_agent)
```
Organisation automations (prd-0135, backend #989): definitions with a cron / periodic / task-pool / manual trigger (EVENT is phase 2 and rejected client-side), lifecycle (enable / pause / resume / disable / withdraw-approval), runs, events, the plans view and org settings. `--workflow` picks the workflow template (`BUILTIN_LINEAR_V1`, `wf:<id>` or a published workflow key; idea #187 N-2), `--workflow-version` a version or `latest` (fixed when enabled). Org from `--org-id`/`--org`, `GOOD7OB_ORG_ID`, `config set org-id`, or the key's only org. Exit code 3 = skipped / conflict (2702, 2708-2711). Window-loop (`--trigger window-loop`, prd-0187): `--stop-accepting` / `--hard-deadline` / `--max-concurrency` / `--reserve-minutes`, AI self-build limits `--spawn-max-per-run|depth|priority|require-link`; `draft list|approve|reject` handle the tasks a guard turned into drafts (approve / reject need a human key). See `FEATURES.md`.

### `trace`

```bash
good7ob trace create --product 12 --source-type IDEA --source-id 5 --target-type REQUIREMENT --target-id 9 --link-type derived_from
good7ob trace list --product 12 --source-type IDEA --source-id 5
```

Directed trace links between product objects (idea → PRD → task → test). See `FEATURES.md`.

### `template`

```bash
good7ob template search -k login --type TASK --tag Vue --sort popular
good7ob template get 4                                # published version: content, variables
good7ob template create --name "Login flow" --type TASK --tags vue,auth --content-file tasks.json --version 1.0.0
good7ob template version add 21 --version 1.1.0 --content-file tasks.json --variables-file vars.json --changelog "add estimates"
good7ob template diff 21 1.0.0 1.1.0
good7ob template version submit 21 1.1.0              # PRIVATE/ORG publish at once, PUBLIC goes to platform review
good7ob template favorite 4 && good7ob template review add 4 --rating 5 --comment "saved a day"
good7ob template package create --name "Web starter" --item 4:^1.0.0 --item 9
good7ob template install 4 --org 3                     # 指定模版 (specify); list: `template installed`, cancel: `template uninstall 4`
good7ob template use 4 --org 3 --product 9 --module 55 --var feature=Login --dry-run   # preview, creates nothing
good7ob template use 4 --org 3 --product 9 --module 55 --var feature=Login             # tasks / module / release / test cases / PRD / workflow
good7ob template use 8 --org 3 --product 9 --var title=Login --out ./api.md            # document templates: body to a file
good7ob template package use 5 --org 3 --product 9 --var project_name=Shop --item 4:owner=Zhang --item-opt 4:module=56
good7ob template instances --product 9 && good7ob template upgrade 31 --preview        # instances are never modified automatically
good7ob template setting get --scope project --id 12 --org 3        # effective template + mode per type (org-enforced rows are read-only)
good7ob template setting set --scope org --id 3 --type TASK --template 5 --mode enforce   # clear: `template setting clear ...`
good7ob template admin reviews                        # platform admins only (see GOOD7OB_API_KEY below)
good7ob template admin reject 9 --reason "missing description"
```

Template Center: browse the catalog, manage personal / organization templates and their `x.y.z` versions (content and variables are validated locally against the server limits before upload), publish, favorite, review, bundle templates into packages, install and instantiate them (one server transaction; `--dry-run` previews with a local single-pass render, `--out` never overwrites without `--force`; instantiation takes an idempotency key (`--idempotency-key`, auto-generated otherwise), so after a timeout retry with the same key and the server returns the first result instead of creating again), get upgrade hints, and moderate public submissions. Admin commands need an admin-identity token: the CLI has no separate admin credential, so run them with `GOOD7OB_API_KEY=<admin token>`. See `FEATURES.md`.

### `org`

```bash
good7ob org --help
good7ob org ai-employee capabilities 58
good7ob org ai-employee profile 58 7 --role DEVELOPER --tools task_read,comment --products 10
good7ob org ai-employee key issue 58 7                    # raw key printed once; then `good7ob config set api-key` (paste it)
good7ob org ai-employee key disable 58 7                  # or: enable, regenerate
```

Organization management commands for members, invitations, products, subscriptions and AI employees (CLI/MCP key, profile, capability catalogue).

### `whoami`

```bash
good7ob whoami
```

Who the configured API key acts as: a user, or an AI employee (id, nickname, org, role, capabilities, product scope). See `FEATURES.md`.

### `habit`

My work habits and personal workflows (prd-0127 FP-7; endpoints `/api/v1/me/work-habits`, `/me/work-workflows`). Acts as the logged-in user only. Starting a workflow run is not a CLI command — runs are started only by an Agent / AI employee via MCP. `--json` prints the raw `data` (`remove` prints `{id, removed:true}`, `reject` prints `{id, rejected:true}`).

```bash
good7ob habit list [--category PROCESS|CODE|COMMUNICATION|TOOL|OTHER|DECISION] [--level STABLE|LOCAL] [--source MANUAL|AI_EXTRACTED] [--status ENABLED|DISABLED] [--keyword <text>]
good7ob habit add --title "汇报用中文" --content "回复和完成汇报一律用中文" --category COMMUNICATION [--level STABLE]
good7ob habit edit <id> [--title ..] [--content ..] [--category ..] [--level ..] [--version <n>]
good7ob habit enable <id> | disable <id> | remove <id> [--yes]
good7ob habit export [--out habits.md] [--scope enabled|filtered] [--include-workflows|--workflows]   # Markdown to stdout or file (--out/--file overwrites)
good7ob habit candidates | confirm <id> [--title ..] | reject <id>

good7ob habit workflow list [--scene daily|task] | show <id> | enable <id> | disable <id> | default <id> | remove <id> [--yes]
good7ob habit workflow add --name 每日开工 --scene daily --step 看待办 --step 定三件事   # or --from-file steps.json|yaml
good7ob habit workflow edit <id> [--name ..] [--step ..] [--from-file ..] [--version <n>]
```

See `FEATURES.md` (habit) for the file format, error codes and rules.

### `decision`

My personal decision records (prd-0127 FP-19; endpoints `/api/v1/me/decisions`, api-0189). Acts as the logged-in user only. `upload` reads the JSONL produced by the decision-miner scripts (click-style `structured` rows and `implicit` rows extracted from free text, which may be mixed in one file; the `source` field decides, missing means `structured`), redacts it locally again (R1~R9), splits it into <=4 MB requests that share one `batchId`, and never uploads the `project` field. `list` / `get` show the implicit decisions' `confidence`. `--json` prints the raw `data` (`upload` prints the summary object).

```bash
good7ob decision upload <file.jsonl> [--dry-run]       # --dry-run: parse/redact/chunk only, no request
good7ob decision list [--source structured|implicit|platform_question] [--review unreviewed|confirmed|corrected|excluded] [--domain <d>|none] [--from yyyy-MM-dd|ms] [--to ..] [--max-confidence 0-100] [--page n] [--page-size n]
good7ob decision get <id>
good7ob decision update <id> [--rationale <text>] [--domain <d>]   # --domain "" clears it
good7ob decision confirm <id> | exclude <id> | restore <id>
good7ob decision delete <id...> | --batch <batchId>    # soft delete, kept 1 year
good7ob decision purge <id...> | --batch <batchId> --yes   # irreversible; refused without --yes
```

See `FEATURES.md` (decision) for the field mapping, chunking and error codes.

### `agent`

Lets the machine a local agent (Hermes / Claude Code / Codex) runs on pull good7ob AI tasks. One work slot per machine and profile (`~/.good7ob/agent-state.json`, see [profiles](#profiles-and-enrollment---profile-agent-enroll)): no new claim while a task is busy; past `estimatedHours` (or `agent.expectedMinutes`) it is `timeout`, and past that plus `agent.graceMinutes` it is released back to the queue. A task the agent moved out of `in_progress` (plan submitted, question asked, done) frees the slot without a release.

`agent listen` also registers the machine as a **Runner** of the AI employee behind the key (prd-0136, idea #189): `POST /api/v1/me/runners` on start (idempotent on employee + host id), the runner heartbeat every 30 s (`POST /api/v1/me/heartbeat` with `runnerId / runnerKey`, renews the runner's leases), `GET /progress/agent-tasks?runnerId=` so items the scheduler assigned to this runner come first, and `DELETE /api/v1/me/heartbeat?runnerKey=&runnerId=` on Ctrl-C so unclaimed leases go back to the pool. A human key is refused (`仅 AI 员工 Key 可注册 Runner`) and nothing is registered; a network / 5xx failure is retried, never fatal.

```bash
# Forward claimed tasks to a Hermes webhook (HMAC-signed) — or use agent.forward.command instead
good7ob config set agent.forward.url http://127.0.0.1:8644/webhooks/good7ob-task
good7ob config set agent.forward.secret <secret>
# good7ob config set agent.forward.command 'claude -p "处理 good7ob 任务 {taskId}"'   # only {taskId}/{taskNo}

good7ob agent listen [--interval 15] [--once] [--slots 2] [--env dev,test] [--agent-kind CLAUDE_CODE] [--host-id <id>] [--model <id>]
                                                # register runner → heartbeat → poll (assigned first) → claim → forward
good7ob agent next [--model <id>] [--json]                   # for agents that pull: exit 3 = busy, 4 = queue empty, 5 = only tasks assigned to other runners
good7ob agent done <taskId> [--status completed] [--summary …] [--pr <url>] [--no-step] [--json]   # slot with a run step → run step done (kept; agent end --done does the same); prints the status the server stored (a completion routed to acceptance says 已提交验收)
good7ob agent start <task> [--session <uuid>] [--estimate <h>] [--json]   # <task> = internal id or display number (41-5 / #41-5); occupy the task for this session (env G7B_SESSION_ID, then CLAUDE_CODE_SESSION_ID, by default); exit 3 = another session holds it
good7ob agent end <task> [--session <uuid>] [--done [--summary …] | --blocked <reason>] [--force] [--json]   # release it; nothing held = no-op; exit 3 = held by another session; --done routed to acceptance → 已提交验收 hint (--json adds requestedStatus / status / acceptanceRequired)
good7ob agent hooks install|uninstall|status [--scope user|project] …   # task status sync, see below
good7ob agent status [--json]                   # slot + runner registration + pause + config
good7ob agent reset [--release] [--keep-runner] # slot back to idle; forgets the runner registration unless --keep-runner
good7ob agent pause [--reason <text>] [--json]  # listen takes no new task from its next round; a running task carries on
good7ob agent resume [--json]                   # listen takes tasks again
```

`agent pause / resume` (DF-36, for the desktop's resource gate) are local only: no request, no credential read. `pause` writes `<data dir>/agent-pause.json` (`{pausedAt, reason?}`, per profile) and `listen` checks it every round and every heartbeat. While paused it still reconciles the slot (a finished task frees it, a timed-out one is released) but claims nothing. A running task keeps its leases. Every runner heartbeat while paused carries `paused: true` and the reason (`pauseReason`); a backend that answers `paused: true` (backend #1878) leases nothing to the runner, hands its unclaimed assignments back and shows it as paused, so the runner stays online. An older backend (no `paused` in the answer) gets the previous fallback: once the slot is idle, listen takes the runner offline once (`DELETE /api/v1/me/heartbeat?runnerId=…`, so the scheduler stops leasing to it and its unclaimed assignments go back to the pool) and then sends only the plain employee heartbeat; the platform shows it offline. `resume` deletes the flag; the next heartbeat carries no `paused` (the backend clears it) and brings the runner back online. A second `pause` keeps the first one's time and reason; a corrupt flag file still counts as paused. `agent status --json` and `service status --json` carry `paused: {pausedAt, reason?} | null`. `agent next` (manual claim) is not affected.

`agent start / end` (task #2759, backend `POST /progress/tasks/{id}/agent-exec/start|end`, api-agent-exec-lease) keep two windows of the same user off one task and add up the execution time: the task must be `in_progress`, the session id comes from `--session`, else `G7B_SESSION_ID`, else `CLAUDE_CODE_SESSION_ID` (Claude Code already sets the last one in its Bash environment; none of the three = error, no request; shape `[A-Za-z0-9_-]{1,128}`), starting again with the same session renews. When another session holds the task the backend answers HTTP 200 with `code 409` and `data.holder {display, startedAt}`; the CLI prints the holder (`--json`: `{status:"conflict", message, holder}` on stdout) and exits 3. `agent end` with nothing held succeeds (`endReason: null`); `--force` ends somebody else's execution and is answered `403` unless you are the task owner or project admin. With the backend switch off, `start` reports `enforced: false` (a notice, exit 0). A plain `agent end` (no result) never touches the local work slot; `agent end --done / --blocked` on the task in the slot frees it, and when the slot holds a run step of that task it reports the step instead (`run step done`, or `run step fail` `BLOCKED` with the reason; the run engine moves the task) and then releases the lease without a result (prd-0192 DD13). A failed step report exits 1 and sends no `agent-exec/end`. Whenever `G7B_SESSION_ID` (else `CLAUDE_CODE_SESSION_ID`) holds a valid id, every API request also carries the header `X-G7B-Session: <first 10 chars of the id, dashes removed first - the backend's own rule>` (the full id is never sent; `--session` is per command and does not change the header); the backend reads it as the default session id of `agent start / end` when the body has none, and ignores it elsewhere.

Runner flags default to `agent.slots` (1), `agent.envTags` (none; subset of `dev,test,prod`), `agent.agentKind` (`CLAUDE_CODE`), `agent.hostId` (the hostname; the backend `runnerKey`). `--model <id>` (also on `agent next`) is the model this runner will use: flag, then env `GOOD7OB_RUNNER_MODEL`, then `agent.model`; it is sent as `&model=<id>` on `POST /progress/tasks/{id}/claim` so the backend model policy can check it (unset = param omitted, and a policy that requires a model rejects the claim). `agent status` and the listen start line show the effective model. An assigned item is claimed with `?runnerId=`; a `409 ASSIGNED_TO_OTHER` (another runner's assignment) is skipped, never fought over, and `400 JOB_MISMATCH` (employee lacks the node's job) likewise. The claimed task's run context (`assignmentId / runId / stepId / nodeCode` and the node prompt / expected output / exit checklist) is printed and sent to the webhook as `assignment_id / run_id / step_id / node_code`. When the heartbeat answers `stopStepIds`, the matching local step is marked stopped (the backend already released it, so the CLI never releases it again). `--slots` above 1 is announced to the scheduler as capacity; the local executor still runs one task at a time.

Token usage upload (Claude Code): a `Stop` hook sums the session transcript and reports it to the task in the local work slot as a `hook_trace` effort (idempotent per session + task, so every turn just overwrites the cumulative value; only messages since the task was claimed are counted).

```bash
good7ob agent install-hook [--project] [--cli good7ob-dev]   # compatibility alias: only the Stop hook `<cli> agent report-usage --hook` in ~/.claude/settings.json (or ./.claude/settings.json); `agent hooks install` now installs it together with the task sync hooks
good7ob agent report-usage [--task <id>] [--dry-run]   # manual fallback when the hook did not fire / failed
good7ob agent report-usage --transcript <file.jsonl> --task <id> --since <time>   # replay a specific session
```

Which task gets the tokens, in order: `--task`; the task in the local work slot (`agent next/listen`); the task remembered for this session (covers the last turn after `agent done`); the single task `trace.sh` recorded for the session in `.claude/trace/<session>.summary.json` (`refs.tasks`, the `/gjob-exc-task <id>` flow). If trace shows several tasks the hook logs it and skips — pass `--task`. Tokens are reported only here (efforts); don't also pass `--tokens` to `good7ob log save`, or the same usage is counted twice.

The hook never fails the agent; failures are appended to `usage-hook/hook.log` in the install's data dir (`~/.good7ob`, or `~/.good7ob-<name>` for a dev install) — check it, then run the fallback command. Sub-agent (sidechain) transcripts are separate files and are not included.

Other settings: `agent.intervalSeconds` (15), `agent.expectedMinutes` (60), `agent.graceMinutes` (30), `agent.projectId`.

#### Task status sync (`agent hooks`, `agent hook`)

prd-0192: the platform's task status follows what the AI session actually does. One command puts it in place:

```bash
good7ob agent hooks install [--scope user|project] [--no-claude] [--no-codex] [--no-skill] [--no-git] [--git-template] [--project <id>] [--cli good7ob-dev] [--dry-run] [--json]
good7ob agent hooks uninstall [same options except --git-template]   # removes only what install added; files / directories it created are deleted again
good7ob agent hooks status [--scope user|project] [--json]   # each part (已安装 / 未装 / 版本落后), the CLI version and the platform rules version
```

| Part | `--scope user` (default) | `--scope project` |
|---|---|---|
| `claude` — Claude Code hooks `SessionStart` / `UserPromptSubmit` / `SessionEnd` (timeout 5 s) + the usage `Stop` hook (30 s) | `~/.claude/settings.json` | `./.claude/settings.json` (session hooks carry `--scope project`) |
| `skill` — the rules (`assets/skills/good7ob-task-sync/SKILL.md`, `version` = backend rules version) | `~/.claude/skills/good7ob-task-sync/SKILL.md` | `./.claude/skills/good7ob-task-sync/SKILL.md` |
| `codex` — the same rules as a block `<!-- good7ob:task-sync:begin v1 -->` … `<!-- good7ob:task-sync:end -->` | `~/.codex/AGENTS.md` | `./AGENTS.md` |
| `project-map` — links the repository to a platform project | `git config --local good7ob.projectId <id>` (`--project`, else the `pm project use` project; not a repository / no project = skipped) | same |
| `git` — the `pre-push` hook of this repository, shared by its worktrees (only when it is linked) | `$(git rev-parse --git-common-dir)/hooks/pre-push` | same |
| `git-template` — the same hook for repositories created or cloned later (only with `--git-template`) | `~/.good7ob/git-template/hooks/pre-push` + `git config --global init.templateDir` | same |

Install is idempotent (a second run reports 无需改动); other hooks in `settings.json` keep their values and order, its indentation and trailing newline are kept, and an invalid JSON file is left alone (that part fails, exit 1, the other parts still run). Uninstall restores the files byte for byte, using a manifest in `~/.good7ob/task-sync/install-manifest.json` (one per user, whatever the profile; without it uninstall still removes our session hooks and leaves at most the usage `Stop` hook). `--scope project` needs the repository's link (`git config --local good7ob.projectId`) or `--project <id>`, which writes it; otherwise it refuses (exit 1). Nothing written contains a key: the hooks read the CLI's current profile at run time. `good7ob setup` installs it into the profile's work dir (`--scope project`; `--no-hooks` skips it) and `whoami` reminds you while it is not installed.

An existing `pre-push` keeps working. When `pre-commit` or `prek` wrote it, ours goes to `pre-push.legacy`, which they run themselves, so installing them again, from another virtualenv, or uninstalling them works as usual. A shell script (`sh`, `bash`, `dash`, `zsh`, `ksh`) that surely does the same under another name is renamed to `pre-push.good7ob-prev`; our script runs it first with the same arguments and stdin, and when it fails, the push is refused with its exit code. Uninstall puts it back, also when the manifest is lost. In every other case nothing is changed and what to add by hand is printed (`note` and `snippet` with `--json`): `core.hooksPath` is set (husky 5+), `.git/hooks` is a link out of `.git`, the hook uses its own file name or path, sources a file other than the usual environment ones (`nvm.sh`, `~/.profile`, `~/.bashrc`, `~/.cargo/env`, …), is not a shell script, belongs to husky 4, overcommit or lefthook, or `pre-commit` / `prek` already run a `pre-push.legacy` of your own. The snippet fits the hook: shell lines, the husky 4 config entry, or only the command to call from the tool's own config. Together with `pre-commit` or `prek`, a push their checks refuse may have been reported already, as they run `pre-push.legacy` first. The script carries a version and a hash of itself: one from an older version is updated or removed without the manifest, one that somebody edited is neither overwritten nor deleted. `--git-template` leaves an `init.templateDir` that points elsewhere alone; uninstall always removes the template, but not the copies already in other repositories (run uninstall there; they send nothing until the repository is linked). Repositories a runner clones get no git hook.

The hooks run `good7ob agent hook session-start | prompt | session-end` with Claude Code's JSON on stdin. They always exit 0 within 3 s (2.8 s budget from process start; no key = exit at once): the task comes from env `GOOD7OB_TASK_ID`, then the prompt (`#41-5` display number, a task link's `taskId=`; only on prompts), then the branch name; several different tasks = ask, no signal. A found task is started (`agent-exec/start`, `source: HOOK`), a held one is renewed on every prompt, `SessionEnd` releases it without a result (no status change). A hook, user- or project-level, only signals in linked repositories (`good7ob.projectId` in the repository's local git config, not the global `GOOD7OB_PROJECT_ID`; or `GOOD7OB_TASK_ID` from a runner); elsewhere it calls no API, logs `UNLINKED` and at most once a day per repository says how to link it. When both levels are installed for an event only the project-level one runs (the user-level one logs `DEFER_PROJECT`). The session's task is kept in `<dataDir>/task-sync/sessions/<session10>.json` (shared with `agent start / end`), the log is `<dataDir>/task-sync/hook.log` (one line per event: task, outcome, ms, error; never the prompt or a key; rolled at 1 MB). On session start the platform's rules (`GET /progress/task-sync/rules`, cached 24 h) are compared with the CLI and skill versions and an upgrade line is shown when they are too old. An old server without the signal fields just ignores `source / trigger / client`; nothing is injected then.

The git `pre-push` hook runs `good7ob agent hook git-pre-push <remote> <url>` with git's ref lines on stdin, under the same 3 s budget and log. It sends one `POST /progress/code-events` (`kind: PUSHED`) per pushed branch whose name or new commit subjects may name a task (`feat/165-x`, `feat/41-5-x`, `g7b #165`): branch name, repository name (never the URL), push time, CLI and rules version, and of the commits that no remote has yet those whose subject has a `g7b #` number (sha, subject, time; at most 50, always with the first one naming each task, out of the latest 500). Other subjects, commit bodies, authors and file names stay on the machine. Commits merged from `main` or an upstream are not reported as yours; pushing the same commits to a second remote reports only the task in the branch name. The server finds the task numbers; each task gets one line on stderr (`good7ob：#41-5 已转进行中`). Branches without a task number are not sent and the push says so once. Tags, deletions, unlinked repositories and a missing key: nothing sent, nothing printed. It always exits 0; a failure of the platform only reaches `hook.log`. Three limits: when the command is not on the `PATH` git runs with (some GUI clients) or cannot start, nothing is sent and nothing says so; the first push to a brand-new remote in a repository without any other remote reports the old task numbers in its latest commits; and when the platform fails during a push, a number written only in a commit subject is not sent again later (one in the branch name is, with the next push). git runs pre-push before the push itself, also for `git push --dry-run`, so a push the remote refuses has been reported too; `git push --no-verify` skips it.

A registered runner (`agent listen`) claims with `sessionId=r<runnerId base36>_<taskId base36>` (at most 10 characters) (the server opens the lease for that session), the forwarded command gets `GOOD7OB_TASK_ID` and `G7B_SESSION_ID`, and `agent listen` renews the lease every 20 minutes while the slot is busy.

#### Profiles and enrollment (`--profile`, `agent enroll`)

A **profile** is a separate identity on one machine: its own key, API address, work slot, heartbeat entries, `runner.log`, `runs/`, cache, sync and worktree state, all under `~/.good7ob-profiles/<name>/`. Select it with the global `--profile <name>` (before the command) or env `GOOD7OB_PROFILE`; child processes (the heartbeat loop, the forward command and every `good7ob` it runs) inherit it. Without a profile nothing changes: `~/.good7ob` (`~/.good7ob-<flavor>` for a dev clone, e.g. `~/.good7ob-net`). Each profile has its own work slot, so `agent listen` of two profiles can run side by side, one per AI employee. A profile's own key wins over `GOOD7OB_API_KEY`; its API address is the one stored by `agent enroll` (else the install's default). The forward command of `agent listen` also gets `GOOD7OB_PROFILE_LOCK=<profile>` (`-` for a listen without a profile): in it, and in every `good7ob` it runs, a `--profile` (global, or that of `agent enroll` / `setup` / `service`) or a `GOOD7OB_PROFILE` naming anything but the locked profile is refused with exit 1 before any request; with neither, the locked profile is used (a cleared `GOOD7OB_PROFILE` never falls back to `~/.good7ob`), and `GOOD7OB_MCP_KEY` is the key it uses. So an agent on a Runner cannot casually switch to another AI employee's profile and key (#160).

Known limits of the profile lock (it stops casual switching and misuse, it is not isolation; real isolation needs the Runner under its own system user, arc-0015 D4):

- A process that clears or rewrites `GOOD7OB_PROFILE_LOCK` itself is not stopped (an agent allowed to run `npx` can run any code).
- The lock `-` (a listen without a profile) does not name the install: a child that runs another install's `good7ob` (e.g. a dev clone) uses that install's own data dir, `~/.good7ob-<flavor>`, which may hold another key.

```bash
# Redeem a one-time enrollment token (g7e_…, from the admin console or "run on my computer"; valid 24 h, single use)
good7ob agent enroll g7e_… [--profile <name>] [--api-url https://api.good7ob.com] [--agent-kind CLAUDE_CODE] [--no-forward] [--json]
#   → POST /api/v1/runner-enrollments/redeem (no login); writes apiUrl + the employee key + agent.hostId into the profile
#     and the org model keys into <profile>/env (mode 600). Prints employee, org, profile and the next command — never a key.
#   profile name: --profile, else the global --profile / GOOD7OB_PROFILE, else the answer's (org<orgId>-emp<employeeId>)

good7ob --profile org115-emp41 agent listen     # loads <profile>/env into the forward command (ANTHROPIC_API_KEY …); logs also go to <profile>/runner.log
good7ob --profile org115-emp41 agent status
```

- **Host id**: one per machine data root (`~/.good7ob-profiles/host-id`, `<hostname>-<8 hex>`), created before the first redeem and copied to the profile's `agent.hostId`, so `agent listen` registers the runner under the same id. A retry after a lost answer sends the same id: the backend allows one re-redeem from the same host within 15 minutes (it issues a new key and revokes the previous one). A failed redeem always reads `接入令牌无效或已过期，请重新生成`; HTTP 429 = more than 10 tries a minute.
- **Default forward command**: when the agent kind is `CLAUDE_CODE` (default), the profile has no `agent.forward.command` / `agent.forward.url` yet and `--no-forward` is not given, enroll writes one, so `agent listen` works right away: `cd <profile>/work && claude -p "<prompt>" --allowedTools "Bash(good7ob *)" "Bash(git *)" "Bash(gh *)" "Bash(npm *)" "Bash(npx *)" "Bash(mkdir *)" Read Edit Write Glob Grep > <profile>/runs/task-{taskId}.log 2>&1` (`node` / `python3` still ask for approval). The prompt: read `good7ob pm task get {taskId} --json` and do what the task and its `currentStep` (the run step: instructions, expected output, checklist, deliverables, hand-off `note`) ask, that step only; only a step that writes code works in the repo the task / project dev info names, on a new branch, PR titled `g7b #{taskId}` (a step that writes no code opens no branch or PR); git as `git -C <dir>`; progress with `good7ob run log append --text '<进度>'` (`run step done` / `agent end` end the step: once, at the end); a decision that belongs to a person (work on an RP the task is not linked to, delivery level, scope, cost, deleting data, release, accept / reject; prd-0104 rp-pm-wf-0058 / 0059) goes to the task owner with `good7ob question create --task {taskId}` (never `--assignee-employee self`, never answered by the AI), the parts that depend on it are left undone and the run stops with `good7ob agent end {taskId} --blocked '等待 Question #<id> 答复…'`; otherwise run `good7ob agent end {taskId} --done --summary '<交付了什么>'` once, after everything is delivered (`agent end` reports the slot's run step and releases the lease). HOME is not changed (Claude's login stays in the real HOME); the `good7ob` calls inside stay on the profile via `GOOD7OB_PROFILE`. Without `claude` on PATH the command is still written and enroll reminds you to install Claude Code. Change it with `good7ob --profile <name> config set agent.forward.command '…'`. A profile that already has a forward command keeps it (also on a re-enroll into the same profile), so a newer default prompt only reaches newly enrolled profiles; switch an older one by enrolling into a new profile or with `config set`.
- **Re-enrolling** an existing profile overwrites its key; entries of `<profile>/env` that the answer does not carry (e.g. a token `setup` stored) are kept.
- **Key revoked / rotated**: when the backend answers 401 (registering, heartbeat, polling or claiming), `agent listen` stops claiming, prints and logs `这台设备的 Key 已失效，请重新接入` and exits **6**, so a service manager can tell it apart from other failures (1). Generate a new token and enroll again.
- **Hosted in Docker**: `ghcr.io/good7ob/runner` (built from `docker/runner/`, pushed on `v*` tags) runs `agent enroll` on first start (`-e G7B_ENROLL=<token>`) and `agent listen` after that, one AI employee per container. Operator guide: [docker/runner/README.md](docker/runner/README.md).

#### One-command runner setup (`setup`) and the background service (`service`)

`good7ob setup <token>` takes a machine from nothing to an online runner (design: runner onboarding 4.2 / 7.4). The "run on my computer" install script calls it after installing Node and this CLI; operators run it on hosting machines.

```bash
good7ob setup g7e_… [--api-url https://api.good7ob.com] [--profile <name>] [--yes] [--agent claude|gemini|codex] [--no-mcp] [--no-service]
printf %s "$TOKEN" | good7ob setup --token-stdin …   # same, the token kept out of the process arguments (also agent enroll --token-stdin)
```

1. **AI tool**: the first of `claude` → `gemini` → `codex` that answers `--version` (PATH and `~/.local/bin`), or the one `--agent` names. None: asks, then runs the official installer `curl -fsSL https://claude.ai/install.sh | bash` (Windows: `irm https://claude.ai/install.ps1 | iex`); `--yes` installs without asking. Gemini CLI / Codex are never installed, only used when present.
2. **Enrollment**: the same code as `agent enroll` (profile name from the answer unless `--profile`). Running setup again with the same token reuses the profile it filled (`enrollment.tokenSha256`, a fingerprint, never the token) instead of redeeming twice; a new token redeems again (re-enrolling after the key was revoked). A hosted token generated with "the machine brings its own model login" (`hostProvidesModel`) prints `本机需自备模型凭证`.
3. **Login check**: a test prompt that must answer `GOOD7OB_SETUP_OK` (`claude -p` / `gemini -p` / `codex exec`), with the profile's env file visible. Not logged in: Claude Code — log in with `claude` (browser), or paste a `claude setup-token` token / an `ANTHROPIC_API_KEY` (stored in `<profile>/env`, never echoed); Gemini / Codex — log in yourself. Enter retries, `q` quits; `--yes` fails instead of waiting.
4. **Forward command**: Claude Code keeps the default `agent enroll` wrote; Gemini CLI (`gemini -p … --approval-mode auto_edit --allowed-tools "run_shell_command(good7ob)" …`) and Codex (`codex exec --sandbox workspace-write --add-dir <profile> …`) get the same structure (`cd <profile>/work`, log to `<profile>/runs/task-{taskId}.log`) and the same prompt. A webhook or a hand-written command is kept.
5. **MCP**: `npx add-mcp@2.6.1 <api>/mcp --name good7ob -a claude-code|gemini-cli -y --header "Authorization: Bearer ${GOOD7OB_MCP_KEY}"` in `<profile>/work` (project scope, one entry per profile). No file holds the key: `agent listen` sets `GOOD7OB_MCP_KEY` from the profile's key for the forward command. Skipped for Codex (its config cannot expand variables in headers) and with `--no-mcp`; a failure only warns.
6. **Service**: first the test prompt again **in the service's environment** (its PATH and HOME plus `<profile>/env`, nothing from your shell). If Claude's login is not visible there (e.g. the macOS keychain), a `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_API_KEY` of your shell is copied into `<profile>/env`, else setup asks you to run `claude setup-token` and paste the token. Then `service install`, a wait of at most 60 s for the first accepted heartbeat, and `已上线` with the status / stop / uninstall commands. `--no-service` stops before this step (run `good7ob --profile <name> agent listen` yourself, e.g. in a container).

```bash
good7ob service install   [--profile <name>] [--dry-run]   # write + start, then wait ≤ 60 s for the first heartbeat; --dry-run prints the files and commands only
good7ob service status    [--profile <name>] [--lines 10] [--json]
good7ob service uninstall [--profile <name>] [--dry-run]   # stop + remove; the profile and its key stay
```

| OS | Definition | Restart | Key rejected (listen exit 6) |
|---|---|---|---|
| macOS | `~/Library/LaunchAgents/com.good7ob.runner.<profile>.plist` → `<profile>/service/run.sh` | `KeepAlive.SuccessfulExit=false`, 30 s throttle | the wrapper exits 0, launchd leaves it stopped |
| Linux | `~/.config/systemd/user/good7ob-runner-<profile>.service` | `Restart=on-failure`, 30 s | `RestartPreventExitStatus=6` |
| Windows (trial) | scheduled task `good7ob-runner-<profile>` at logon → `<profile>\service\run.cmd` | the script loops, 30 s apart | the script stops |

- `install` waits at most 60 s for the service's first accepted heartbeat and prints `已上线`. No heartbeat in time, a rejected key (listen exit 6) or credentials it cannot read (exit 7): it says why and how to go on, and exits **1** — the service stays installed (it may still come up a little later; `service status` shows it, `service uninstall` removes it).
- The service runs `node <this install>/dist/index.js --profile <name> agent listen` with the real `HOME`, `GOOD7OB_PROFILE` and a fixed `PATH`: node's dir, the dirs of `claude` / `gemini` / `codex` / `git` / `gh` found at install time, `~/.local/bin`, then the system dirs. Secrets are not in these files; listen reads `<profile>/env` itself. Output goes to `<profile>/service.log`. Reinstall after moving node (e.g. an nvm version change).
- Linux: `loginctl enable-linger $USER` keeps a user service running while you are logged out.
- `status` shows whether it runs (pid / last exit code), the last accepted heartbeat (`<profile>/listen-status.json`, written by listen), `这台设备的 Key 已失效，请重新接入` once listen got a 401, and the last log lines. After re-enrolling (`good7ob setup <new token>`) the service is reinstalled and the mark cleared.

Releases: pushing a tag `v<semver>` runs `.github/workflows/release.yml`, which builds, tests and attaches `good7ob-cli.tgz` (+ `.sha256`) to the GitHub release; install command: see [Install](#install). Not published to npm.

### `run`

Automation runs and their steps (prd-0137, idea #188; backend `/api/v1/orgs/{orgId}/runs`). **Runner reports** need the AI employee key that holds the step; `--run / --step` default to the busy local slot (`~/.good7ob/agent-state.json`, written by `agent listen / next` when a scheduler-assigned item was claimed), and the org to the slot's org, `GOOD7OB_ORG_ID`, `config set org-id` or the key's only org.

```bash
# runner side (AI employee key)
good7ob run log append (--file out.log | --stdin | --text "…") [--seq N]   # masked locally, ≤ 1 MB segments, seq idempotent
good7ob run step done --summary "…" [--result completed|partial] [--pr <https url>]... [--tokens N|json] [--artifact TEST_RUN:7]... [--from-git origin/dev]   # task routed to acceptance → 已提交验收 hint; --json adds task {requestedStatus, status, acceptanceRequired}
good7ob run step fail --reason "…" [--retryable] [--code TEST_FAILED|REVIEW_FAILED|AGENT_ERROR|BLOCKED|OTHER] [--message …]
good7ob run tool-calls append --file calls.jsonl        # {tool, startedAt, durationMs, ok, note} per line
good7ob run files report --from-git origin/dev [--pr <https url>]   # git diff --numstat base...HEAD: paths + counts, never contents
good7ob run artifacts add --type PR|REVIEW_REPORT|TEST_RUN|EXTERNAL --ref <https url|id> [--title …]
good7ob log save … [--run-id --step-id --node-code | --no-run-link]   # defaults from the slot's step

# human side
good7ob run list [--automation <id>] [--status running] [--project <id>]
good7ob run show <runId>
good7ob run logs <runId> [--step <id>] [--follow]        # --follow polls /stream every 10 s until the run ends
good7ob run pause|resume <runId>;  good7ob run halt|cancel|abandon <runId> --reason "…"   # version read first
good7ob run step retry <runId> <stepId>;  good7ob run step reassign <runId> <stepId> [--employee <id>]
```

Links (`--pr`, the url of `--artifact <type>:<url>` / `artifacts add --ref`, `prUrl` in `--files`) must start with a lowercase `https://` (any host; trimmed; the server keeps the first 1000 characters). `http://`, `HTTPS://` and the like are refused locally with a zh / en / ja message and nothing is sent (backend #2109 answers the whole report `1001` for them, #174). PR links from `gh` are `https://github.com/…` and pass.

`step done / fail` on the slot's step frees the slot; `agent done <taskId>` on a slot that carries a step reports `run step done` instead of setting the task status (the run engine moves the task; `--no-step` keeps the old path); with `--status blocked` it reports `run step fail` with code `BLOCKED` and the `--summary` as the message instead (waiting on a person, e.g. an open Question; retry the step after answering). Errors: `2718` human key on a runner report, `2000 STEP_NOT_HELD` step not held by this employee, `2719` step ended > 10 min ago, `2722` step log over 50 MB, `2703` AI key on a human operation, `2723` version conflict (re-run the command).

**Step tokens (BUG-634).** When `step done / fail` or `agent done` reports the slot's step without `--tokens` from the Claude Code session `agent listen` forwarded that step (the forward command gets `GOOD7OB_SLOT_STEP_ID=<stepId>`), the CLI reads that session's transcript (`~/.claude/projects/*/<CLAUDE_CODE_SESSION_ID>.jsonl` plus `<session>/subagents/*.jsonl`; the Stop hook is not needed), counts the four token kinds since the slot was claimed, writes one work record on the step (`stepId`, model, four kinds; once per held step, a re-run after a failed report does not write it again) and sends the same tokens with the report. Reporting the step from any other session (a person's own Claude Code, no or another `GOOD7OB_SLOT_STEP_ID`) charges nothing and says so; pass `--tokens` there, or `GOOD7OB_SLOT_STEP_ID=<stepId>` when that session really did the work. `--tokens` wins; `GOOD7OB_STEP_USAGE=off` turns it off. Cost: the record is priced ACTUAL only when its model (the transcript's, e.g. `claude-sonnet-4-6`) is an `ai_model` code with a price in force; otherwise the automation's estimate (ESTIMATED) or no cost (tokens still count). With the Stop hook also installed in the same session, the task-level effort ledger gets the usage from both (step pages are not affected).

### `qc`

```bash
good7ob qc --help
```

Quality-control commands for bug tracking and QA reporting.

### `uc`

User use cases (prd-0180): `list` / `show` / `add` / `update` / `delete`, `actors`, `link-fp` / `unlink-fp`, `link-test` / `unlink-test`, `entry`, `channels set`, `relation`, `candidates`, `status` / `metrics` / `gaps` (derived status, completion figures, P0 gap list), plus `push` and `render` for PlantUML diagrams and `import` for existing PlantUML use case diagrams.

```bash
good7ob uc list --product 10
good7ob uc show UC-3 --product 10                      # UC-n needs --product (or GOOD7OB_PRODUCT_ID); a bare number is the id
good7ob uc update UC-3 --priority P0 --clear note      # reads the use case, merges, PUTs (the PUT replaces every field)
good7ob uc status UC-3 --product 10                    # why it is partial / not started, which gaps
good7ob uc metrics --product 10 --release 3            # P0 first; a rate with nothing to divide shows —
good7ob uc gaps --product 10                           # P0 use cases that are partial / not started
good7ob uc list --product 10 --status partial,not_started --sort status
good7ob uc push UC-3 flow.puml --type SEQUENCE --name invite
good7ob uc render --product 10                         # every stale / unrendered picture; exit code 1 if any one fails
good7ob uc import ./diagrams --product 10 --priority P1 --channels Web   # preview only
good7ob uc import ./diagrams/login.puml --product 10 --priority P1 --channels App --apply
```

`uc import` reads `.puml` files (directories recursively) as text on this machine: nothing is rendered, uploaded or executed. `--priority` and `--channels` are required (never guessed); without `--apply` it only previews. Existing role + goal pairs are skipped, existing use cases are never changed. See `FEATURES.md` (uc section).

Rendering happens on this machine and never uses an online PlantUML service. Install PlantUML, Graphviz and Java yourself, or point `GOOD7OB_PLANTUML_CMD` at `java -jar plantuml.jar` or `docker run --rm -i plantuml/plantuml:latest`. The CLI always renders with `PLANTUML_SECURITY_PROFILE=SANDBOX`; a different value in your environment is overridden. See `FEATURES.md` (uc section) for every command.

### `schema`

Load a live PostgreSQL schema into Forge DB Schema Design (`/forge/schema/*`: module → table → column). Tables are grouped into modules by name prefix (`forge_`, `pm_`, …; unmatched → `其他`). Table/column DB comments become descriptions, and singular/plural pairs such as `pm_task`/`pm_tasks` are flagged `疑似重复`. The import is idempotent: it creates what is missing and updates what changed, and it never deletes. Writes need the `owner`/`admin` role in the org.

```bash
# 1. Export (no DB driver in the CLI; psql runs the query)
good7ob schema export-sql --db-schema good7ob_dev | psql "$DATABASE_URL" -At > schema.json

# 2. Preview grouping, then plan against the org, then write
good7ob schema import --file schema.json --parse-only
good7ob schema import --org 58 --file schema.json --dry-run
good7ob schema import --org 58 --file schema.json
```

A table already registered under a different module is skipped and listed: table names are unique per org, and the API can't move a table between modules.

### `design`

Design documents of a product (`/forge/products/{productId}/designs`): upload Markdown, read it back, send it to review, and propose changes to a published document. `--product <id>` defaults to `GOOD7OB_PRODUCT_ID`. A document number is `<type>-<4+ digits>` (`arc-0003`, `api-0012`, `db-0001`, `other-0002`); the platform assigns it on `create`. There is **no delete command**.

```bash
good7ob design list --product 10 [--type arc|api|db|other] [--status draft|reviewing|published|archived] [-k <text>] [--page n] [--limit n]
good7ob design get arc-0003 --product 10 [--out arc-0003.md] [--json]   # body included; --out saves it byte for byte
good7ob design create --product 10 --type arc --title "总体架构" --file arc.md   # draft; prints the number
good7ob design update arc-0003 --product 10 --file arc.md [--title "新标题"]       # drafts only
good7ob design submit-review arc-0003 --product 10 [--note "请评审"]             # prints the approval ID
good7ob design propose api-0001 --product 10 --file api.md [--note "补充错误码"]   # published documents only
good7ob design versions api-0001 --product 10
```

Life cycle: `create` makes a draft → `update` edits it in place → `submit-review` opens a `DESIGN_DOC` approval, and approving it publishes version 1.0.z. A published document changes only through `propose` (a `DESIGN_PROPOSAL` approval; approving it merges the change as a new version). `update` on a published document is refused (code 1007) with a hint to use `propose`.

The file is sent exactly as it is on disk (UTF-8, no trimming, no newline conversion, BOM kept). An empty file, invalid UTF-8 or a NUL character is refused before any request. After `create` and `update` the CLI fetches the document again and compares the body with the local file character by character; a difference prints the document number (it **is** saved) and exits 1. If the `create` request itself times out (client timeout, any 502 / 503 / 504 whether the body is HTML or JSON, connection reset) the draft may or may not exist, and the platform assigns numbers with no idempotency key: the error tells you to run `good7ob design list --product <id>` first, because a blind retry can create a duplicate draft. `--note` is the approver note (max 2000 characters) on `submit-review` and the change summary (max 500) on `propose`.

## Quick examples

### Project management

```bash
# List projects
good7ob pm project list

# Show one project: progress with its basis and breakdown (completed / counted, awaiting acceptance, estimated, manual, missing hours)
good7ob pm project get 123

# Recalculate a project's progress from its tasks' effective progress: prints before → after and the basis
good7ob pm project recalculate 123

# List tasks in a project
good7ob pm task list 123

# Task dependencies (same project, no cycles; types finish_to_start | start_to_start)
good7ob pm task dep list 1851
good7ob pm task dep add 1851 --on 1850            # 1851 depends on 1850
good7ob pm task dep remove 1851 --on 1850

# Estimate vs actual (time / tokens / cost; cost only shown when you may see it)
good7ob pm task time 1950
good7ob pm task estimate set 1950 --hours 1.5 --tokens 400000 --reason "re-estimate"   # also --seconds, --model, --source
good7ob pm task estimate list 1950
good7ob pm task estimate clear 1950 --reason "cancelled"
good7ob pm task effort add --task 1950:2 --task 1951:1 --work 1h30m --note "pairing"   # one session over several tasks (weights)
good7ob pm task effort list 1950
good7ob pm task effort void 301 --reason "duplicate"
good7ob pm task effort reallocate manual:<session-id> --task 1950:1 --task 1952:1 --reason "missed a task"
good7ob pm project time-deviation 12 --executor-type AGENT --only-completed

# Set expected completion day (independent of the deadline)
good7ob pm task update 456 --planned-end-date 2026-10-25

# Set both planned dates, on update or create
good7ob pm task update 456 --planned-start-date 2026-10-20 --planned-end-date 2026-10-25
good7ob pm task create --project-id 123 --name "Scheduled task" --planned-end-date 2026-10-25

# View planned dates
good7ob pm task get 456

# Sub-task numbers (g7b #3274): a sub-task has no org-level task number; it is shown as "<parent task number>-<sequence>",
# e.g. 1600-3. get / update / delete take that form too, looked up in the organization of --project (or --org,
# or the current project). A bare number is still the internal id.
good7ob pm task get 1600-3 --project 4
good7ob pm task update 1600-3 --project 4 --status completed   # names the task on stderr before writing

# Task tags (idea #245): names are matched exactly; missing ones are created as your tag
good7ob pm task create --project-id 123 --name "Tagged task" --tag backend --tag 想法#245
good7ob pm task update 456 --add-tag urgent --remove-tag later   # keeps the other tags
good7ob pm task update 456 --tag a,b                             # replaces all tags (--clear-tags removes all)
good7ob pm task batch-update --ids 456,457 --add-tag urgent
good7ob pm task list 123 --tag urgent

# AI self-built task in a window-loop run (prd-0187): run context headers come from --run-id/--step-id,
# else from the step `agent listen` holds, only when that run is a window-loop long run (looked up via GET /runs/{id}; lookup failure = warning, no headers; --no-run-context to skip); --fp-id/--rp-id link a function / rule point.
# Output: 已创建任务 #N | 已存在任务 #N（去重） | 已提交草案 #D（原因：…）, all exit 0; 409 SPAWN_CONTEXT_INVALID exits 1
good7ob pm task create --project-id 123 --name "Add tests" --fp-id 12 --rp-id 34 --run-id 7 --step-id 31

# Task templates (prd-0091): default = the effective template; --template <id> picks another, --no-template skips (mutually exclusive).
# Where a template is enforced (org / project / product) a mismatch exits 1 with 创建被拒：…已强制使用模板 and one line per item with a fix;
# recommend-mode hits print 提示：… after the success line (exit 0; --json keeps `warnings`).
good7ob pm task create --project-id 123 --name "[CLI] 新增 导出命令" --template 9
good7ob pm task create --project-id 123 --name "临时记录" --no-template
```

Task planned dates use `YYYY-MM-DD` (Asia/Tokyo), with day precision. Invalid dates
and reversed ranges are rejected. Omitted dates remain unchanged on update; when
only one date is provided, the server validates it against the existing other date.

### Infrastructure

```bash
# List cloud resources
good7ob infra resource list

# Show one resource
good7ob infra resource get i-1234567890
```

### Organization management

```bash
# List my organizations
good7ob org list

# Show one organization
good7ob org get 1001
```

### QA / QC

```bash
good7ob qc bug --help
good7ob qc testcase --help   # alias: qc tc
good7ob qc report --help

# Bugs: every command taking <id> accepts a long id, BUG-12 (any case) or 12
good7ob qc bug get BUG-12 --org 7           # a short number is unique per organization; --project 4 uses that project's organization
good7ob qc bug get 12                       # no --org/--project: current project/org (pm project use / config), else your personal space
good7ob qc bug transition BUG-12 in_progress --org 7   # writes look the number up first, then act on the long id (stderr names the Bug)
good7ob qc bug list 4                       # ID column shows `BUG-12 <long id>`; --json passes bugNo / displayNo / orgId through

# Test case library (prd-0082)
good7ob qc tc list 12 --status Active --mode Automated
good7ob qc tc get 345
good7ob qc tc create --product-id 12 --title "Login succeeds" \
  --step "Submit valid credentials::Dashboard is shown" --priority P1 --rp 101,102
good7ob qc tc import e2e/features --product-id 12 --dry-run   # script path = path relative to --root (default .)
good7ob qc tc import e2e/features --product-id 12             # re-import updates cases with the same path + scenario
good7ob qc tc create-batch cases.json --product-id 12 --dry-run   # [{suite:"A/B", title, steps, ...}]
good7ob qc tc create-batch cases.json --product-id 12             # missing suites are created; --skip N resumes
good7ob qc tc coverage 12          # uncovered RPs; --all for every RP
good7ob qc tc suites 12
```

### Test runs (`test-run`, alias of `qc run upload|latest`)

One call imports a whole report: `POST /qc/runs/import` starts the run, reports every result, uploads the screenshots and finishes it (failed results open bugs, the run is attached to the automation step). Use `qc run start / report / attach / finish` for step-by-step reporting.

```bash
# Playwright JSON or JUnit XML (format detected from extension + content; --format playwright|junit|g7b to force)
good7ob test-run upload --project 7 --type e2e --report playwright-report.json --screenshots test-results \
  [--run <runId> --step <stepId>] [--task <id>] [--test-round <planId>] [--env dev|test|staging|prod] [--build <sha>] [--auto-bug] [--json]
good7ob test-run latest --step 32          # or --task <id> / --project <id>; --json for the raw run
```

- `--type` is `unit|api|e2e|regression`; with `--run/--step` the source is `AUTOMATION_STEP`, otherwise `CLI`.
- Screenshots: the directory is walked recursively; only png/jpg/gif/webp are sent, files over 20 MB are skipped with a warning, 200 MB per upload and 20 per case at most. Files are matched to cases through the Playwright report's attachment paths (absolute path, or result-folder/file name when the report came from another machine); unmatched files are sent as `<folder>__<file>` so the server can match them by scenario prefix.
- Report ≤ 20 MB and ≤ 2000 results (split larger runs). Exit code: 0 all passed, 2 uploaded with failures, 1 argument / parse / upload error.

## Build and test

```bash
npm run build
npm test
```

## Repository notes

- Active source code lives in the repository root under `src/`.
- Build output is generated under `dist/`.
- The historical `node/` directory is retained in the repository, but the root implementation is the current CLI entrypoint used by `package.json`.

## License

MIT
