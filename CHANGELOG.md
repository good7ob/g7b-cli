# Changelog

Releases are built by `.github/workflows/release.yml` when a `v<semver>` tag is pushed; the tarball is
`good7ob-cli.tgz` on the GitHub release (see [README](README.md#install)). The version lives in `package.json`.

## Unreleased

- `qc testcase update <id> <id> ...` with more than one id now sends 200 cases per request to the new
  `POST /qc/test/cases/batch-update` instead of one request per case, so thousands of cases no longer hit the
  per-user rate limit; a single id works as before. New `qc testcase update-batch <file>` reads JSON Lines
  (`{"id":123,"status":"Active"}`, `{"id":123,"add_tags":["x"]}`), validates every line before sending, prints one
  result per line and can write the failed lines to `--failed-file` for a retry. A 429 waits for the time the server
  names and resends the batch (3 retries); a server without the endpoint falls back to one-by-one updates
  (good7ob 生产任务 #15).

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
