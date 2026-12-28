# Versioning and upgrades

Unstyled has two things that are versioned:

- the **provider JARs**, one per supported Keycloak minor
  (`unstyled-keycloak-<minor>-<version>.jar`), which you install into the Keycloak
  you run; they all carry one release version;
- the **contract**, `json-login-v1`, defined in
  [docs/contracts/json-login-v1.md](contracts/json-login-v1.md), which the
  payload names in `contractVersion`.

## Where the version comes from

The git tag is the only source. The maintainer pushes the tag (`v1.2.3`,
optionally with a `-rc.1` style suffix) and runs
[`release.yml`](../.github/workflows/release.yml) on it. The workflow takes the
version from the tag, builds every provider JAR with it (`-PreleaseVersion`),
tests them, and creates the GitHub release with the JARs attached once its gate
passes. Every provider JAR of a release therefore carries the same version, and
a release is the unit that is tested together. The steps are in
[Publishing a release](development/publishing.md). A locally built JAR without
`-PreleaseVersion` is `0.1.0-SNAPSHOT`.

## Supported Keycloak versions

The three most recent Keycloak minor releases are supported (the README says
which they are today), each at its latest patch, whatever their major version.

- **Compiled and unit-tested on every pull request against each supported
  minor:** one provider module and artifact per minor (`unstyled-keycloak-26.6`,
  `unstyled-keycloak-26.7`, `unstyled-keycloak-26.8`). Each module's patch version is in
  its `keycloak/providers/unstyled-keycloak-*/build.gradle.kts`.
- **End-to-end on every merge to `main` against the oldest and newest
  supported minor** for changes the suite can see, and against every supported
  minor weekly and before every release. The Compose stack runs the newest by
  default (`KEYCLOAK_VERSION` in [`.env`](../.env)); setting `KEYCLOAK_VERSION`
  in the environment runs it on another release.
- **Checked weekly, not guaranteed:** a scheduled, non-blocking workflow
  ([`keycloak-latest.yml`](../.github/workflows/keycloak-latest.yml)) builds the
  provider against the newest stable Keycloak release of any major and runs the
  full suite on it. It flags early when a new release breaks the provider; it
  does not make that release supported. Its run summary names the version it
  used.
- **Patch releases, checked weekly:** a second scheduled workflow
  ([`keycloak-patches.yml`](../.github/workflows/keycloak-patches.yml))
  compares each module's pin with its minor's latest patch and opens an issue
  when one is behind.

Adding a minor (and dropping the oldest), or finding out why the scheduled run
is red, follows the
[Keycloak upgrade checklist](keycloak-upgrade-checklist.md).

## What a version number means

The release version is one number for all the JARs. The contract has
its own identifier.

### Before 1.0

`0.y.z`: a `y` bump may change anything, including environment variables,
realm settings and defaults, and the release notes say what. A `z`
bump is fixes only. The contract follows its own additive rule (below) from
the start, so consumers can rely on it once it is released, and a 0.x release
does not break `json-login-v1` without a new identifier.

### From 1.0

- **Patch** (`1.2.3` to `1.2.4`): fixes, Keycloak patch bumps in the provider
  modules, dependency updates.
- **Minor** (`1.2` to `1.3`): anything additive. New optional environment
  variables, new behavior that is off by default, additive contract changes,
  a new supported Keycloak minor. Dropping the oldest supported Keycloak minor
  is also a minor change: the window is three minors and moves with Keycloak,
  and tying it to major releases would force a major every few months. The
  trade-off accepted is that a deployment on the dropped minor has to move to
  a supported Keycloak minor to take that release. The release notes announce
  it, and the README's "Keycloak version" section says which minors are
  supported.
- **Major** (`1.x` to `2.0`): anything a working deployment has to change for.
  Removing or renaming an `UNSTYLED_*` variable, theme name, theme flag
  or realm attribute; changing a default that affects security or routing;
  dropping support for a contract identifier; raising the minimum Java.

A deprecation is announced in a minor release and the old form keeps working
until the next major.

### The contract

`json-login-v1` names the contract's major version only. The rules for what
stays `json-login-v1` are in the contract document; this policy builds on them:

- **Additive, stays `json-login-v1`:** new optional top-level or nested fields
  and new page aliases. Consumers ignore unknown fields.
- **Not additive, needs `json-login-v2`:** everything the contract document
  lists.

A new contract identifier ships in a major release. A provider emits one
contract at a time, and the payload names it in `contractVersion`; a consumer
applies the
[unknown contract version rule](contracts/json-login-v1.md#unknown-contract-versions)
to a value it doesn't know. Upgrade your login UI before or with the provider
that moves to a new identifier.

## What an upgrade promises

Within a major version:

- Environment variables, realm settings and the theme keep their
  names and meaning. Defaults that don't affect security or routing may
  change in a minor release, and the release notes say so.
- Existing contract fields keep their meaning and type. New fields appear;
  ignore ones you don't know.
- The provider stores nothing outside Keycloak, so
  rolling back to the previous release is a redeploy. A realm's theme and
  `unstyled.pageFallback` setting live in Keycloak, as does the provider's
  realm tab component in Keycloak's database; a rollback leaves them in place
  and harmless.
- Keycloak itself is the exception: its minors can change the pages the
  provider renders, and the provider module for each supported minor is where
  that is absorbed. Upgrading Keycloak is done with the matching JAR, and the
  [Keycloak upgrade checklist](keycloak-upgrade-checklist.md) is the
  maintainers' side of it.

Not promised, in any version:

- Anything on an unsupported Keycloak minor.
- The fixture login SPA under `e2e/fixtures`: a test fixture for the
  contract, not an API.
- Keycloak's HTML pages, which the fallback shows as Keycloak renders them.

What changed in each release is in the [changelog](../CHANGELOG.md), and
[Installing, swapping and rolling back a release](releasing.md) covers moving
between them.
