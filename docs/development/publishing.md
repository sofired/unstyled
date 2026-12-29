# Publishing a release

How the maintainer publishes a release. To install a release, see
[Installing, swapping and rolling back a release](../releasing.md).

## The release workflow

[`release.yml`](../../.github/workflows/release.yml) creates the GitHub release. It
creates nothing until a gate passes: the unit tests, the e2e suite and
payload check on every supported Keycloak minor, and a load test of every built
provider JAR (`.github/scripts/smoke-provider-jars.sh`). For each minor, the
script builds a vanilla Keycloak of that minor with the JAR (`kc.sh build`) and
starts it with `start --optimized`; it checks that a JSON client gets the
`json-login-v1` page, that a browser GET of the login page is a 303 hand-off to
the SPA, that a browser GET of the action-token path and a JSON `prompt=none`
request are answered by the two JAX-RS filters (a 303 whose `flow` is the
endpoint's path only, even under a spoofed `Host`, and a 200 `{"redirect"}`
with `error=login_required` and no `Location`), each with exactly one
`Cache-Control` line holding the filters' value (`no-store, no-cache,
must-revalidate`) and, for `prompt=none`, `Pragma: no-cache`; that a JAR added
after the build makes `start --optimized` refuse to start; and that the JARs
carry LICENSE and NOTICE. It runs locally with Docker;
build the JARs first with `./gradlew jar sourcesJar -PreleaseVersion=<version>`
in `keycloak/`. `SMOKE_HOST_PORT` and `SMOKE_NAME_PREFIX` pin its host port and
container names on a shared host.

To try a release without publishing, run a dry run on any branch:

    gh workflow run release.yml --ref <branch> -f tag=v0.2.0 -f publish=false

It builds and tests everything and creates nothing; the JARs and sources JARs
(`provider-jars`) and the client package's tarball (`npm-package`) are kept as
workflow artifacts, and the `npm-dry-run` job runs `npm publish --dry-run` on
the tarball, without an OIDC token. Dry runs have their own concurrency group,
so they never hold up a publish.

To publish a release:

1. Merge a pull request to main that moves the entries under `## [Unreleased]`
   in [CHANGELOG.md](../../CHANGELOG.md) to a dated heading, `## [0.2.0] -
   YYYY-MM-DD` (the version without the `v`), with its link at the bottom.
   The release notes are that section.
2. Tag that merge commit with the version and a leading `v`, such as `v0.2.0`,
   and push the tag; the run rejects a tag without the `v`. For an alpha, beta
   or release candidate, add a suffix: `v0.2.0-alpha.1`, `v0.2.0-beta.1` or
   `v0.2.0-rc.1`. Keep the dot before the number: without it, `beta10` counts as
   older than `beta2`. The commit must contain `release.yml`, because the run
   uses the workflow file as it is at the tag.
3. Run the workflow on the tag itself, with `publish=true`:

       gh workflow run release.yml --ref v0.2.0 -f tag=v0.2.0 -f publish=true

4. Approve the `npm` environment's deployment when the run asks for it.

The run builds and tests the commit, and only when the gate is green creates a
draft release for the tag with every asset attached: the provider JARs, the
sources JARs and a `SHA256SUMS` file over them. They are the files the gate
tested, downloaded from the artifact, not a rebuild. The last step publishes the
draft, as a prerelease. The notes are the tag's `CHANGELOG.md` section for the
version; when the file has none, the run warns and uses GitHub's generated
notes.

Then the `npm-publish` job publishes the client helper,
`@sofired/unstyled-keycloak-client`, at the same version. It runs in the `npm`
environment, so it waits for your approval. It publishes the tarball the gate
checked, not a rebuild: `npm-package` packs it with the version set from the
tag, checks it holds only `dist/`, the README, LICENSE, NOTICE and
`package.json`, and records its sha256, which the publish checks again. A
version with a prerelease suffix, such as `0.2.0-beta.1`, goes out under the
`next` dist-tag; any other under `latest`. Alphas, betas and release candidates
share `next`, so it points at whichever was published last. The job
authenticates through [npm trusted
publishing](https://docs.npmjs.com/trusted-publishers): npm trades the job's
GitHub OIDC token for a short-lived publish token, so no npm token is stored
anywhere. Both npm jobs publish through `.github/scripts/npm-publish.sh`, so the
dry run runs the release's checks. If the publish fails, the GitHub release
stays published; re-run the failed jobs within 30 days, while the tarball
artifact is kept, to publish the same tarball.

Provenance is off while the repository is private, since npm signs no
provenance for a private repository. When the repository goes public, set
`PROVENANCE` to `"true"` in the `npm-publish` job of `release.yml`; until then,
a run on a public repository warns. Provenance records the repository, so the
`repository` URL in `packages/client/package.json` must match it: if the
repository is renamed, update that URL before turning provenance on.

Nothing public exists until the GitHub release's last step. A red gate creates
nothing. A failed upload or publish deletes its draft (the tag stays), so a
re-run starts clean. A run fails before creating anything when the tag has a
release already, draft or not, or when the tag no longer points at the commit
the run tested. Delete a leftover draft to publish again.

A published release can't be replaced. The repository has immutable releases
on, so the release's files and tag can't change, and deleting the release
doesn't free its tag name. To fix a bad release, publish a new version. The
title, the notes and the prerelease mark can still be edited.

Every release is a prerelease. Promoting one to a full release is a manual
step on the release page.

## One-time npm setup

Before the first release that publishes to npm:

1. **Protect the tags and releases.** Add a tag ruleset that restricts who can
   create, update or delete `v*` tags. The environment's tag rule below is only
   as strong as this ruleset. Then turn on immutable releases in the
   repository's **Settings**.
2. **Create the `npm` environment** (repository **Settings**,
   **Environments**). Limit its deployments to tags matching `v*`, and add
   yourself as a required reviewer. On a project with one maintainer, leave
   **Prevent self-review** off.
3. **Create the package on npm.** npm's documentation has the package exist
   before a trusted publisher can be added, so check the **Settings** page on
   npmjs.com first: if it lets you add a trusted publisher for a package that
   doesn't exist yet, skip this step. Otherwise publish a placeholder by hand.
   It holds real built code, so publish from a clean checkout:
   1. Sign in to npmjs.com as an owner of the `@sofired` scope, with
      two-factor authentication on, and run `npm login`.
   2. Run `npm ci` at the root. Then, in `packages/client`, set the version to
      `0.0.1-setup.0` in your working copy (don't commit it) and run
      `npm publish --tag setup`. That runs `prepack`, and the `setup` tag
      leaves `latest` and `next` unset.
   3. Restore `package.json`, run `npm logout`, and check the tags with
      `npm view @sofired/unstyled-keycloak-client dist-tags`.
   4. Deprecate the placeholder; don't unpublish it:
      `npm deprecate @sofired/unstyled-keycloak-client@0.0.1-setup.0 "Setup placeholder; install a release version."`.
4. **Add the trusted publisher** right before the first release run, because
   a new trusted publisher must complete a publish within 2 days. On the
   package's **Settings** page, choose GitHub Actions and set organization or
   user `sofired`, repository `unstyled`, workflow filename `release.yml` and
   environment `npm`. Under **Allowed actions**, tick `npm publish`: a
   configuration created after 2026-09-03 doesn't allow direct publishing
   by default. From the command line, the same is
   `npm trust github @sofired/unstyled-keycloak-client --file release.yml --env npm --allow-publish`
   (`npm trust github --help` lists the flags; the repository comes from
   `package.json`).
5. **Disallow tokens** as soon as step 4 is done: under **Publishing access**,
   choose **Require two-factor authentication and disallow tokens**. Trusted
   publishing keeps working.

A dry run publishes nothing and uses no OIDC token or environment, so it can't
prove the trusted publisher or the environment binding works; the first
release is the first run that does.
