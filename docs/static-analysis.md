# Static analysis

Ten checks read the source, the schema and the history without running the stack. Each runs in a
pinned container or from a pinned lockfile, and each fails on any finding that is not in its
allow-list. Every allow-list entry carries the reason it was accepted. An entry that no longer
matches anything is reported as stale, so delete it: left in place, it would hide the same finding
if it came back.

```bash
npm run lint              # all ten, one after another, with a summary; --skip=NAME,... to leave some out
npm run lint:db           # the Supabase schema (also runs inside npm run test:db)
npm run lint:historian    # the TimescaleDB schema
npm run lint:js           # ESLint
npm run lint:py           # Ruff
npm run lint:sh           # ShellCheck
npm run lint:deno         # deno lint, deno check and deno test
npm run scan:secrets      # gitleaks
npm run scan:config       # trivy config
npm run scan:source       # Semgrep
npm run audit:deps        # npm audit and pip-audit
```

Every check needs Docker. `lint:js` also needs npm, `scan:config` needs helm, and the rulesets,
advisory databases, the first ESLint install and `lint:deno`, which reads the edge functions' npm
registry metadata on every run, need network access.

CI runs all ten on a clean `ubuntu-26.04` runner, in two jobs of [`ci.yml`](../.github/workflows/ci.yml):

- **Secret Scan** runs `scan:secrets --history=head` on every push, documentation included, over a
  full clone (`fetch-depth: 0`), because a secret pasted into a README is the case it exists for.
  It reads the history of the commit under test, so a pull request fails only on what it would add
  to main. [`secret-scan.yml`](../.github/workflows/secret-scan.yml) scans every ref, pull request
  heads included, on each push to main and daily ([`testing.md`](testing.md#the-secret-scans)).
- **Static Analysis** runs the other nine with `node scripts/lint-all.mjs --skip=secrets`, on
  every push that changes more than documentation (the `changes` gate that also guards the
  end-to-end stack). Its setup is Node 24 and Helm 3.16.3; Docker is on the runner already.

Nothing is cached between runs: the pinned ESLint installs into `.cache/lint/eslint` each time.

| Check | Tool | What it reads | What it judges | Allow-list |
| :--- | :--- | :--- | :--- | :--- |
| `lint:db` | splinter, plpgsql_check | The chain migrated into the throwaway Postgres of `test:db` | Studio's Security and Performance Advisors, and every PL/pgSQL body | `scripts/lint/database-allowlist.json`, `splinter` and `plpgsql_check` |
| `lint:historian` | splinter | A throwaway historian built the way the maintenance Job builds it | The same advisors. The TimescaleDB image does not ship plpgsql_check, so its PL/pgSQL is not checked | the same file, `historian_splinter` and `historian_plpgsql_check` |
| `lint:js` | ESLint 9 with the React and Hooks plugins | `frontend/src`, `scripts`, `forge` | `eslint:recommended`, React's recommended rules and the rules of hooks. Missing effect dependencies are a warning. A `title` on an HTML element or an icon in `frontend/src` is an error: the browser's tooltip, which the dashboard replaces with its own (`frontend/README.md`, Tooltips). So is a name `using` in any file it reads: Semgrep reads it as a declaration and skips the file | none: an inline `eslint-disable-next-line RULE -- reason` |
| `lint:py` | Ruff 0.14.0 | Every `.py` | Pyflakes and the pycodestyle errors (`ruff.toml`), not style | none: an inline `# noqa: CODE -- reason` |
| `lint:sh` | ShellCheck 0.10.0 | Every tracked shell script (see *What `lint:sh` reads*) | ShellCheck's rules at every severity: quoting, `A && B || C`, unused variables, a parsed `ls` | none: an inline `# shellcheck disable=SCnnnn # reason`, or a `.shellcheckrc` beside a script the chart mounts |
| `lint:deno` | deno lint 2.5.6, and deno check and deno test with the Deno the functions image builds with | `supabase/functions` | Deno's recommended rules except `no-import-prefix`, type errors, and failing `*_test.ts` | none: an inline `// deno-lint-ignore RULE -- reason` |
| `scan:secrets` | gitleaks 8.30.1 | Every commit on every ref (`--history=head`: the checked-out commit's history), and what is not committed yet | Keys, tokens and passwords, printed redacted | `.gitleaksignore`, by fingerprint, for committed findings only; with `--ignore-union`, every branch's list too, never a pull request head's |
| `scan:config` | trivy config 0.74.0 | The chart rendered three times from `values-prod.yaml.example`: as it stands, with every optional workload on, and with the workloads a switch replaces (see below); and every Dockerfile | HIGH and CRITICAL misconfiguration: security contexts, root users, host mounts | `scripts/lint/config-allowlist.json`, by check and resource |
| `scan:source` | Semgrep 1.140.0, `p/default` and `p/security-audit` | Every tracked file except those `.semgrepignore` lists: generated files and the chart's Go templates | Injection, unsafe APIs, workflow supply chain, Dockerfile users | `scripts/lint/semgrep-allowlist.json`, by rule, file and the text of the line |
| `audit:deps` | npm audit, pip-audit 2.9.0 | `frontend/package-lock.json`, and `ingestion/`, `i3x/` and `test-harness/requirements.txt` | Known advisories, HIGH and above for npm and all of them for Python | `scripts/lint/dependency-allowlist.json`, by advisory id |

## The chart scan's three renders

`scan:config` renders the chart three times, all from `values-prod.yaml.example`:

- **As a site deploys it:** the example as it stands.
- **Every workload on:** the example with `scripts/lint/config-scan-every-workload.yaml` on top.
  That file turns on each workload the example leaves off: the backup service (with every volume
  it can archive, and the Role that reads the CA), the release check, the load test, the
  conformance Jobs, the Alloy log forward and both databases' physical backups.
- **The workloads a switch replaces:** the second render with
  `scripts/lint/config-scan-replaced-workloads.yaml` on top. That file turns off each switch that
  replaces part of a workload, so the part renders with everything else on:
  - The backup service replaces the backup CronJob. Here the CronJob mounts the storage volume,
    which a site gets with `backup.includeStorage` and no backup service. The first render has
    the CronJob without that volume.
  - The default-deny NetworkPolicy layer replaces the one policy the chart renders without it,
    which guards the forge's identity header.
  - `mosquitto.external.plaintext` off binds the broker's 1883 listener to loopback, the end
    state once every gateway is on 8883.

A finding raised by more than one render is one allow-list entry, because its key names the check
and the resource. A new finding says which renders raised it.

Check 130 in `scripts/check-docs-drift.mjs` keeps the second and third renders complete. It fails
when `values.yaml` has an `enabled: false` that the example does not turn on and the second
overlay does not name. So a new optional workload is scanned from its first render. It also fails
when a template reads a switch as off (`not .Values.<switch>`), the example or the second overlay
turns that switch on, and the third overlay does not name it: false, or true with the reason it
hides nothing (`mosquitto.tls.enabled`, read that way only by a render-time refusal). Each render
after the first adds about 15 seconds, and the whole scan takes about 45 seconds on a laptop.

## What lint:sh reads

`lint:sh` runs ShellCheck 0.10.0 from the pinned image `koalaman/shellcheck:v0.10.0` over every
tracked shell script. A script is a file whose name ends in `.sh` or whose first line is a shell
shebang. So `aber-gateway-converge`, which has no suffix, is read with the rest. ShellCheck reads
each script whole, where Semgrep's bash parser stops at some constructs.

It does not read:

- **The copies in the chart's `files/`.** `node scripts/sync-helm-chart-files.mjs --check` holds
  them identical to their sources, and the sources are read.
- **Shell inside a workflow's `run:` step or a chart template.** `actionlint` would read the first.
  The second would need the chart rendered first.
- **Scripts in any other language.**

ShellCheck is GPL-3.0. It runs only as a container, here and in CI, and nothing of it ships with
Aber.

## Accepting a finding

Fix the finding if you can. When the finding is correct but the code is right anyway, add its key
to the allow-list with a reason a reviewer can check. When the finding is a fault being fixed
elsewhere, name the issue: most of `config-allowlist.json` points to #419, so each fix there
deletes entries. Never accept a secret that is not committed yet. Remove it before the commit.

Each key is chosen to survive unrelated edits:

- **Database** keys are splinter's `cache_key` (the lint, the object and its signature) and
  plpgsql_check's function, level and message, never a line number.
- **Semgrep** keys hash the trimmed text of the flagged line. Moving the line keeps its entry, and
  changing it makes the finding new. A line whose text repeats in the same file shares one entry.
- **trivy** keys name the check and the resource (the container of a workload, or the Dockerfile),
  never a line number.

A ShellCheck finding that is not a fault is accepted in the script, above the line:
`# shellcheck disable=SC2016 # the reason`. ShellCheck reads a trailing `# reason`, and reads
`-- reason` as a syntax error. A script the chart mounts is not edited for this, because a change to
it restarts the database pod that mounts it, where physical backup is on. A `.shellcheckrc` in its
folder names the code and the reason instead, as `supabase/db/pgbackrest/.shellcheckrc` does.

A tracked file that Semgrep cannot parse, whole or in part, fails `scan:source`. Semgrep only warns
about such a file, and no rule reads the part it could not parse, so a finding there would pass
unseen. Rewrite the construct the parser stops at. A file left as it is, such as a working shell
script that Semgrep's bash parser does not fully read, is named in
[`scripts/scan-source.mjs`](../scripts/scan-source.mjs) with its reason and the number of places
the parser stops. One more place fails the scan.

Every other error Semgrep reports fails the scan as well. An error on a file, such as a rule that
ran out of time, means no rule may have read all of it. An error that names no file, such as a rule
Semgrep could not load, means the scan did not run as asked. The scan names each file it did not
wholly read on a line of its own, with the reason. A file git does not track is named the same way,
and fails nothing until it is tracked.

Semgrep's bash parser stops at these forms of valid shell. Each has a form it reads, with the same
behaviour:

- A `case` on one line: put each pattern on a line of its own.
- `\"` or `\\` inside a bracket expression, as in `*[[:space:]\"\\]*`: give each its own
  pattern, `*[[:space:]]* | *\"* | *\\*`.
- A bare `|` in a pattern, as in `${slot#*|}`: escape it, `${slot#*\|}`.
- `(` or `<` in the text of `${v:-text}`, `${v:+text}` or `${v:?text}`, as in `${v:-(none)}`: set
  the value on a line of its own, or use `[` and `]`.
- A one-line here-document inside a function, when the line starts with an expansion: split the
  value with `${v%% *}` and `${v#* }` instead.
- `if ! { ...; }`: use a subshell, `if ! ( ... )`, when the group sets no variables.
- `${{ }}` in a workflow's `run:` step, which the workflow rules read as bash: pass it through the
  step's `env:` instead.

A tracked file that Semgrep did not read fails `scan:source` too, by path. Semgrep leaves a file
out without an error in two cases: the file is over its size limit, or its own ignore list names it.
So the scan sets no size limit, and [`.semgrepignore`](../.semgrepignore) replaces Semgrep's list,
which leaves out every `test/` directory. A file the scan should not read goes in `.semgrepignore`,
with its reason.

## Against a running stack

Two scans read what the stack serves rather than its source, so neither is part of `npm run lint`:

- **`npm run scan:http`** runs OWASP ZAP's baseline scan (2.17.0) against every host the release's
  Ingress routes: response headers, cookies and CORS, as a browser meets them, through the real
  Host header and the sign-in redirects between hosts. It needs the development cluster up
  (`npm run dev:up`) and reaches it on the k3d network. Its allow-list is
  `scripts/lint/http-allowlist.json`, keyed by host label and ZAP alert reference (`app 90004-2`),
  with a `hosts` map for a host it skips.
- **`npm run scan:images`** scans the third-party images the chart runs; see
  [`testing.md`](testing.md#keeping-the-pinned-versions-current).

`check-gateway-surface.mjs` proves each route sits behind the authentication it should have.
`scan:http` asks the same surface what it tells a browser. Run it after a change to a route, a
proxy or an image that serves pages, and before a release.

## Query performance

`lint:db` gates splinter's WARN and ERROR findings. Its INFO findings, unused indexes and foreign
keys with no covering index, depend on a workload, and a throwaway database has none. The load run
in [`test-harness/README.md`](../test-harness/README.md#what-the-databases-spend-their-time-on)
measured them against `pg_stat_statements` and `index_advisor`, and records which were acted on and
why the rest stand. Repeat that run after a change to a hot path rather than trusting the INFO list.

## GitHub's own scans

Three of GitHub's scans cover ground the checks above also cover, continuously. They are set under
*Settings → Advanced Security*:

| Scan | Covers | Setting |
| :--- | :--- | :--- |
| CodeQL | `scan:source`, more deeply, for JavaScript, TypeScript, Python and the workflows | *Code scanning → CodeQL analysis*, default setup |
| Dependabot alerts | `audit:deps`, continuously from GitHub's advisory database | *Dependabot alerts* on. *Dependabot security updates* and *version updates* are off: Renovate opens the upgrade pull requests, and a second bot would duplicate them |
| Secret scanning | `scan:secrets`, on every push | *Secret Protection* and *Push protection* on |

The CI jobs above stay. gitleaks reads formats GitHub does not recognise, such as this stack's own
service tokens and the broker's Dynamic Security passwords.

A normal clone does not fetch every ref GitHub serves. To scan everything a visitor can fetch,
scan a mirror clone:

```bash
git clone --mirror https://github.com/Harri-Llewelyn/Aber.git /tmp/aber-mirror.git
node scripts/scan-secrets.mjs --git-dir=/tmp/aber-mirror.git --ignore-union
```
