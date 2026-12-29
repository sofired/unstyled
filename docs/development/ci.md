# Continuous integration

What runs on a pull request, on `main` and every week.

Every action a workflow takes from another repository is pinned to a full commit
SHA, with its version in a comment after it, so nobody can move a tag to change
what runs. Pin a new action the same way; Dependabot updates the SHA and the
comment together.

## Pull request checks

[`ci.yml`](../../.github/workflows/ci.yml) runs on every pull request, against
the result of merging it into `main`, and on every push to `main`. A pull
request can't merge until `unit`, `versions` and `CI result` pass:

- **`unit`** runs:
  - the type checks and tests of every npm workspace, and the builds of the
    client package and the React example;
  - the check that the provider's names, the "What 1.0 freezes" table and the
    configuration reference agree, as part of the e2e workspace's tests (`npm run
    check:frozen-names --workspace @sofired/unstyled-e2e` runs it alone);
  - the check that the contract's Page coverage table lists the pages in
    `spa-page-aliases.json` (`npm run check:page-coverage --workspace
    @sofired/unstyled-e2e`);
  - the check that the generated TypeScript types match the schema
    (`npm run check:types --workspace @sofired/unstyled-keycloak-contract`);
  - the tests of the scripts in `.github/scripts/`;
  - the check that every relative link and heading anchor in the tracked
    Markdown resolves (`npm run check:markdown-links --workspace
    @sofired/unstyled-e2e`);
  - `./gradlew build` in `keycloak/`, which compiles and unit-tests every
    provider module against its own Keycloak minor;
  - the check that every provider JAR carries `LICENSE` and `NOTICE`;
  - a publication of every module to the local Maven repository, with a check of
    each POM and its sources and javadoc JARs (`check:maven-poms`).

  Its job summary shows the provider's test coverage (`npm run coverage:summary
  --workspace @sofired/unstyled-e2e`). The numbers are informational: no
  coverage threshold fails the job, and a module whose report is missing is
  flagged in the summary.
- **`versions`**: picks the Keycloak releases the e2e suite runs on, the
  oldest and the newest supported minor.
- **`changes`**: decides whether e2e (on `main`) and `smoke` (on pull
  requests) run.
- **`e2e`**: for each of those releases, runs
  [`e2e.yml`](../../.github/workflows/e2e.yml): it builds the e2e stack on that
  Keycloak, runs the full Playwright suite, validates every recorded payload
  against the `json-login-v1` contract (`check:payloads`), and runs the admin
  console tab spec with `declarative-ui` on and the guarantees spec on
  `start --optimized`.
  - **On `main`** it runs after each merge, unless every changed file is one
    the suite can't see: Markdown, anything under `docs/`, `.serena/`,
    `dependabot.yml`, the scripts in `.github/scripts/` other than the `ci-*`
    ones, `release.yml`, `keycloak-latest.yml`, `keycloak-patches.yml`,
    `e2e-on-demand.yml`, `notify-issue.yml`, the production Compose file and
    env example, and `.gitignore`. Any other file runs it, so a new path is
    tested until it is added to that list in `.github/scripts/ci-changes.sh`.
    When e2e is skipped, a `warm-cache` job rebuilds the Keycloak image
    instead, because only `main` writes the image cache that other runs read.
  - **On a pull request** it doesn't run. To run it before merging, start the
    [on-demand job](#running-e2e-before-you-merge) on your branch, or run the
    suite locally (see [End-to-end tests](testing.md#end-to-end-tests)); the
    release gate and the weekly run cover every supported minor.
- **`smoke`**: when a pull request changes `keycloak/`,
  `.github/scripts/smoke-provider-jars.sh`, `ci.yml` or the `ci-*` scripts in
  `.github/scripts/`, builds the newest
  minor's provider JAR and runs that script on it: the JAR built into a vanilla
  Keycloak with `kc.sh build` and started with `start --optimized`, with the
  provider and both response filters checked.
- **`production-compose`**: on every run, lints `docker-compose.production.yml`
  with `production.env.example` (`.github/scripts/check-production-compose.sh`):
  `docker compose config` must accept them, and the file and the example must
  read and document the same `UNSTYLED_*` variables.
- **`CI result`**: passes when `unit`, `versions`, `changes` and
  `production-compose` passed and e2e and `smoke` each passed or were skipped
  by `changes` (on a pull request e2e is always skipped, and on `main` smoke
  is). This is the check to watch.

LICENSE and NOTICE ship under `META-INF/` in every provider JAR. The `unit`
job fails if a provider JAR or sources JAR lacks either file, and the
[release gate](publishing.md#the-release-workflow) checks them again. They also
ship in the client helper's npm package, whose tests check that both are there.

## Weekly workflows

A weekly workflow, [`keycloak-latest.yml`](../../.github/workflows/keycloak-latest.yml),
runs the suite on every supported minor and on the newest stable Keycloak
release of any major, and says in its summary when that release is a new minor
with no provider module or a new major. When a run on `main` fails, it opens an
issue labelled `keycloak-latest`, or comments on the open one
([`notify-issue.yml`](../../.github/workflows/notify-issue.yml)); close the issue once
the cause is fixed. It also boots `docker-compose.production.yml` with
throwaway secrets (`.github/scripts/smoke-production-compose.sh`), waits for it
to be healthy and checks a JSON login page and the browser 303 hand-off. It
does not gate pull requests.

A second weekly workflow, [`keycloak-patches.yml`](../../.github/workflows/keycloak-patches.yml),
checks that each provider module's `keycloakVersion` is its minor's latest
patch on Maven Central (`e2e/scripts/check-keycloak-patches.mjs`). When a pin
is behind, it opens an issue labelled `keycloak-patch` naming the minor, the
pinned patch and the new one, or comments on the open issue; move the pin
following the [Keycloak upgrade checklist](../keycloak-upgrade-checklist.md)
and close the issue. A failure of the check itself on `main` opens a separate
issue with its own title. Started by hand on another branch, it only logs what
it found, unless you set its `notify-from-branch` input. It builds nothing and
does not gate pull requests.

## Running e2e before you merge

Start [`e2e-on-demand.yml`](../../.github/workflows/e2e-on-demand.yml) on your branch
when a change touches the provider, its two filters, the login templates or the
e2e stack: anything `keycloak/` builds or the guarantees spec checks. Pick the
minor your change is most likely to break, or `all`. Merges to `main` run e2e on
the oldest and newest minor only, so the minors in between are
otherwise checked weekly and at release. Skip it for Markdown and docs
changes.

```bash
gh workflow run e2e-on-demand.yml --ref <your branch> -f keycloak=26.7
```

(or Actions, then "e2e on demand", then "Run workflow".) It runs the same
[`e2e.yml`](../../.github/workflows/e2e.yml) as the other pipelines, including the
guarantees spec on `start --optimized`, the way the release gate does. The
result appears as an `e2e on demand (<minor>)` status on the pull request. It
is not a required check, so a red one does not block the merge on its own; read
it before you merge. The branch must be in this repository, since a workflow
can't be started on a fork's branch; from a fork, run the suite locally and say
so in the pull request. The choices are the provider modules'
minors; when a module is added or dropped, the choice list in the workflow
changes with it (the script tests fail until it does).
