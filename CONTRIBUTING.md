# Contributing

**Comments state what the code does and the constraint a reader changing that line needs**, and no
more. The argument for a design, the history of how a line came to look this way, measurements and
post-mortems belong in the component READMEs and in [`docs/incidents.md`](docs/incidents.md), which
states the rule for what goes where. **Cite the document that holds the substance**, not the work
that produced it: a branch, a pull request or a planning note is stale by the time somebody reads
the line. A GitHub issue is the exception, because its number never changes — `#340` names the same
work in five years. The roadmap's numbers were reading order and never citable, which is one of the
reasons its queue moved to the [1.0 milestone](https://github.com/Harri-Llewelyn/Aber/milestone/1);
[`docs/roadmap.md`](docs/roadmap.md) is the record of what has already left it.

Some logic is **mirrored across languages** and must be kept in step: `frontend/src/utils/` mirrors
generated columns and views in [`supabase/migrations/0001_baseline_schema.sql`](supabase/migrations/0001_baseline_schema.sql),
and the edge functions duplicate two mappers the browser bundle cannot share. CI enforces the pairs
it can compare — [`scripts/check-mirror-drift.mjs`](scripts/check-mirror-drift.mjs),
[`scripts/check-docs-drift.mjs`](scripts/check-docs-drift.mjs), `supabase/functions/aas-export/test_aas_export.py`.
Two directories are mirrored mechanically and the copies are committed: the chart's `files/`
([`scripts/sync-helm-chart-files.mjs`](scripts/sync-helm-chart-files.mjs)) and the platform
playbook's module for the edge runtime
([`scripts/sync-gateway-platform.mjs`](scripts/sync-gateway-platform.mjs)); edit the source,
run the script, and CI's `--check` refuses a stale copy.

**A rename retires the old name.** Add it to `RETIRED` in check 19c
([`scripts/drift-checks/019c-a-name-the-platform-retired-does-not.mjs`](scripts/drift-checks/019c-a-name-the-platform-retired-does-not.mjs)),
one line, and each place that has to keep naming it to `KEPT` with its reason: the code that moves
it, a test that plants it, history. After that the old name fails CI anywhere else.

**Sweeping a surface for the comment rule** means proving the sweep changed no behaviour, and the
comparison depends on what the surface is. For Python, compare the AST minus docstrings; for YAML,
compare the parsed data; for everything else, compare the comment-stripped text. For the Helm chart
it is neither the template text nor the file: render the chart before and after with several value
sets and compare the **parsed manifests** document by document, because that is the only artefact
whose sameness means anything. Two traps live there. Most of the chart renders nothing under the
dev values, so a single value set proves almost nothing — use one with the optional features on and
one with `values-prod.yaml.example`. And a `#` line inside a block scalar is *data*, not YAML
comment space: it renders into the manifest and is stored twice, so a sweep may take it, but it has
to be classified deliberately rather than waved through with the template comments.

**That comparison proves no behaviour changed and says nothing about whether the surviving comment
is true.** A comment asserting a runtime fact is read against whatever produces that fact — the
chart, the migration, the deployment target — rather than left shorter and still wrong. Argument and
history move to the component README or `docs/incidents.md`; they are not deleted.

**A sweep takes one surface, not one pass over everything**, and a surface is done when its
non-comment comparison is clean *and* its prose names nothing that is not in the tree. Every claim
it turns up that `check-docs-drift.mjs` could verify earns a check there, so a sweep leaves a guard
rather than a snapshot. Two surfaces are never swept: `supabase/migrations/archive/` is a historical
record that is never executed, and `supabase/config.toml` is the Supabase CLI's stock file.

### What the 1.0 audit (#339) learned, so the next sweep starts from it

**Read the component README before trimming anything.** By far the commonest finding was a module
header restating its own README section by section, in several cases under the same headings — the
README said it better and at more length, so the duplicate came out and a pointer went in. Where
the substance existed *only* in the source, it moved to the README or to
[`docs/incidents.md`](docs/incidents.md) and the comment kept the constraint and named the entry.
The order matters: check where the substance lives, then decide between trimming and moving.

**Find the violations, do not re-read everything.** Grepping comments for history markers — *used
to*, *previously*, *the first version*, *the symptom was*, *turned out*, *it cost* — locates the
rule-breaking comments directly. Beware the false friends: "used to" also means "used in order
to", and a long header is not a violation. A header stating spec requirements, a CLI's usage and
environment, or a constraint a reader changing that line needs, is doing its job at any length.

**Compare against the working tree, not the index.** `git show :path` reads the index, so a
comparison built on it reports every unstaged file as clean. Diff the file on disk against
`git show HEAD:path`.

**A comment inside a mirrored file is data.** The chart's `files/` copies are projected into
ConfigMaps, so editing a comment in one of those sources changes the rendered manifest and moves
the workload's `checksum/…` annotation. Rendered documents differing for that reason is the
correct outcome, not a failed comparison — confirm that every changed line inside the ConfigMap is
a comment, and that nothing else moved.

**A new check has to be precise before it is useful.** Two of this audit's checks were wrong on
their first run and both were fixed rather than shipped noisy: a phrase list that flagged "two
targets" where a playback job's targets were meant, and a list-counting check whose parser could
not see a bullet carrying a table. Test a check by breaking the thing it guards, and test that it
*allows* the nearest legitimate case.

## Three rules worth stating up front

- **`metric_catalog.name` is immutable.** Changing a metric is deprecate-and-supersede, never a
  rename — a device is configured against that exact string.
- **Add schema changes as a new numbered migration.** Every migration is replayed on every boot —
  there is no applied-migrations ledger — so a new one must be idempotent. The baseline pair is
  additionally guarded so that re-running it changes no DATA: its `CREATE TABLE`s are
  `IF NOT EXISTS` and `0002`'s seed rows are `ON CONFLICT`.

  **That is not the same as "edits reach a fresh database only", which this line used to say and
  which is false.** `0001` recreates every function and view with `CREATE OR REPLACE` and drops and
  rebuilds the FDW server outright, so editing a function body there redefines it on every existing
  deployment's next boot. `0002`'s own header is explicit that vocabulary rows use `DO UPDATE`
  precisely because "an edit has to reach a database that already exists". Change the baseline pair
  with the same care as any other migration; the rule that new work arrives as a new numbered file
  is about keeping the chain readable, not about the pair being inert.

- **Look for what exists before you build in the dashboard.** Search `frontend/src/components/common`, `hooks`,
  `utils`, `App.css` and the sibling pages for something similar. Use it, or extend it for every caller, and do
  not build a second one. Say in the pull request what you found, and whether you used it, extended it or could
  not. [*Words and rules*](frontend/README.md#words-and-rules) is what every page follows.

## Where a new entry goes

Each entry is a file of its own, so two pull requests never edit the same lines. Add the file. Do
not add a line to a shared list.

| You add | It goes in | How |
| :--- | :--- | :--- |
| A drift check | `scripts/drift-checks/<NNN>-<name>.mjs` | `NNN` is the check's number, padded to three digits, with its letter if it has one (`004b`). Export a default function. Import what you share from `./lib.mjs`. |
| A mirror check | `scripts/mirror-checks/<NNN>-<name>.mjs` | The same, with that directory's `lib.mjs`. |
| A Python suite | The top of the suite file | A `# suite:` header with `lanes:` and `why:`, before the docstring. [`scripts/python-suites.mjs`](scripts/python-suites.mjs) describes it. `node scripts/run-python-suites.mjs --list` prints every suite. |
| A lib test | A new `*.test.mjs` in `node-red/`, `scripts/`, `scripts/lib/` or `scripts/lint/` | Nothing else to edit: `npm run test:lib` finds it. `node scripts/run-lib-tests.mjs --list` prints every file it runs. |
| A function a migration redefines | The header comment of that migration | `-- Redefines public.<fn>: <why>`, one line for each function. Never inside the function's body. |
| A migration's section of the README | `unreleased/migrations/<NNNN>.md` | The whole section, `### <title> (NNNN)`. [`unreleased/migrations/README.md`](unreleased/migrations/README.md) says how. |
| An upgrade note | `unreleased/upgrading/<name>.md` | The whole section, `### From X.Y.Z, <what changes>`. [`unreleased/upgrading/README.md`](unreleased/upgrading/README.md) says how. |
| A document in `docs/` or `help/` | Its entry in [`docs/index.yaml`](docs/index.yaml), in path order | `path`, `covers` in one line, and `status`: `current`, or `historical` for a record of what was, which also opens with `status: historical` front matter. Path order puts two new entries on different lines. Check 800 refuses a document with no entry. |

The runners run the checks in number order, and refuse two files with one number. Use the numbers
your issue allots. A drift check that reads `supabase/README.md` or `help/site/upgrading.md` reads it
with `supabaseReadme()` or `upgradingGuide()` from `./lib.mjs`, which hold the notes in `unreleased/`
folded in, so your check sees your note.

The release folds the notes into the two documents and empties `unreleased/`
([`docs/releases.md`](docs/releases.md)). A note written before that stays a file until then.

## Writing documentation

Write for the person reading. There are two kinds of page:

- **Pages for newcomers:** the [README](README.md) and every page in [`help/`](help/README.md):
  the [install guide](help/site/install.md), the [tutorial](help/guides/tutorial.md), the
  [glossary](help/guides/glossary.md) and the help inside the dashboard (`help/pages/`). A page in
  `help/` is a page for newcomers. Assume the reader has never seen Aber or Kubernetes.
- **Reference pages:** the runbook, the component READMEs and the design documents. These can
  assume more, but each opens with a few plain sentences on what it covers and who it is for.

On every page:

- **Say what something does for the reader first,** and how it works after.
- **Keep sentences short, with one idea each.** Split a sentence of more than about 25 words.
- **Put steps before reasons.** The reason goes under the step, or in a section the step links to.
- **Explain a term the first time a page uses it,** or link it to the glossary. Add new terms there.
- **Write a warning as what happens and what to do.** The design argument behind it belongs in a
  reference page.
- **Keep history out of a page someone is following.** It belongs in
  [`docs/incidents.md`](docs/incidents.md), or below the steps in a reference page.
- **Keep the README short.** It says what Aber is and links to the rest. New detail goes in the page
  it belongs to.

For example:

> *Not this:* "The chart validates its own values and fails the render, not the pod, and the
> message names the fix."
>
> *This:* "If a setting is missing or wrong, the install stops before anything starts, and the
> error says what to fix."

## Branch names

**A pull request's branch is named as a sentence** saying what is true once it merges, in lower
case with hyphens, such as `the-pinned-eslint-takes-cross-spawn-7-1-2`. It is deleted when the
pull request merges.

**Only a maintenance branch starts with `release-`.** There are two kinds of release branch, and
they need opposite rules:

- **A maintenance branch** lives as long as a minor version gets patch releases. It is cut from the
  minor's tag and named `release-X.Y`: `release-1.9` was cut at `v1.9.0`, and `v1.9.1` is on it.
  It cannot be deleted or force-pushed, and changes only by pull request.
- **A release pull request's branch** brings a release into `main`: the new version number and the
  folded notes. It is named as a sentence like any other, such as `aber-1-12-0-is-released`, and is
  deleted when it merges. The pull request's title is `Release X.Y.Z`.

The *Maintenance branches* ruleset finds maintenance branches by the name `release-*`. A pull
request's branch named that way would be protected too, and could not be deleted when it merges.

## Before you open a pull request

Run the suites that cover what you touched — the full inventory, what each one needs, and which
pairs must move together is in [`docs/testing.md`](docs/testing.md). The drift guards are the
cheapest ones to run and the easiest to trip:

```bash
node scripts/check-schema-surface.mjs
node scripts/check-migration-idempotency.mjs
node scripts/check-image-sources.mjs    # a new .py in ingestion/ is a TWO-file change
```

**A runtime image does not ship the tools that built it.** The Python images `pip install` their
requirements and then remove pip (`python -m pip uninstall -y pip`), and the base is
`python:3.13-slim` because 3.12 onwards stopped bundling `setuptools` and `wheel` into
site-packages. Every `apt-get install` passes `--no-install-recommends` for the same reason —
without it apt adds `linux-libc-dev`, kernel headers nothing here compiles against and 66 reported
CVEs. Those three habits are what takes `ingestion`, `i3x-service` and `test-runner` to zero
HIGH/CRITICAL findings; no guard enforces them, because `check-image-sources.mjs` asserts what a
Dockerfile must contain and nothing asserts what it must not.

**Adding a Python module to `ingestion/` or `i3x/` means editing the Dockerfile as well.** Those
images `COPY` their sources one file at a time, and the suites import from the working tree where
the file plainly exists — so a forgotten `COPY` passes every test and every other guard, and then
crash-loops the container on the first boot that runs it. `check-image-sources.mjs` is the one that
sees it.

**The static checks fail on anything new.** `npm run lint` runs all ten; each is listed in
[`docs/static-analysis.md`](docs/static-analysis.md) with its allow-list. A finding that is right
about the code is fixed; one that is not goes in the allow-list with a reason a reviewer can check.

**A pull request opened on GitHub's website starts from
[the template](.github/pull_request_template.md).** Its first line is `Fixes #`: add the issue's
number, or write `Part of #N` for one step of a larger issue. A prompt under each heading says what
goes there, and does not show once the pull request is opened.

- **Summary:** what was wrong and what is true now, in a paragraph.
- **What changed:** one bullet per change, with the file or function in bold.
- **Looked for first:** the existing code you found, and whether you used it, extended it or could
  not.
- **Verified:** the tests you added, the suites you ran with their counts, and the drift checks. A
  dashboard change adds its walk on the dev stack.

Getting started with the stack itself — prerequisites, `npm run setup`, and bringing it up on
k3d or a cluster — is in [`help/site/install.md`](help/site/install.md).

## Related

> **Handing this to someone else?** `git status` clean is not the same as safe to hand over. The
> credentials this repository generates are untracked, and the internal CA's **private key** lives
> in the cluster, so a clean tree says nothing about either. [`docs/handover.md`](docs/handover.md)
> lists what to purge first.

| Document | Covers |
| :--- | :--- |
| [`docs/testing.md`](docs/testing.md) | Every suite and what it needs, each CI job and the CI Passed gate, the release workflow |
| [`docs/static-analysis.md`](docs/static-analysis.md) | The lints and scans, what each judges, how a finding is accepted, and the repository's rules |
| [`docs/handover.md`](docs/handover.md) | Packaging a hand-off — what to purge before transferring a tree |
| [`docs/releases.md`](docs/releases.md) | What a release promises — the supported window, the version policy and the deprecation path |
| [`SECURITY.md`](SECURITY.md) | Reporting a vulnerability privately, and the supported version window |
| [`ACCESSIBILITY.md`](ACCESSIBILITY.md) | How accessible the dashboard is: what is checked and by what, the known gaps, and reporting a barrier |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | Contributor Covenant 2.1 |
| [`NOTICE.md`](NOTICE.md) | Third-party licences, and what the MIT grant here does and does not cover |
