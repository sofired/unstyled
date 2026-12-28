# Keycloak upgrade checklist

The login provider extends Keycloak's `FreeMarkerLoginFormsProvider` and reads
Keycloak's internals: protected methods, the page beans its templates use, and
the field names its base templates submit. Keycloak does not promise those are
stable, and a minor or patch release can change them. Unstyled
supports the three most recent Keycloak minors (see the README's "Keycloak
version"), with one provider module per minor
(`keycloak/providers/unstyled-keycloak-<minor>`). Work through this list when
Keycloak ships a new minor (add its module, drop the oldest), when bumping a
supported minor's patch release (the scheduled
["Keycloak patches"](../.github/workflows/keycloak-patches.yml) run opens an
issue when one is out), and when the scheduled
["Keycloak latest"](../.github/workflows/keycloak-latest.yml) run turns red.

The commands run from the repository root, in one shell, with `OLD` (the
release the newest provider module targets now) and `NEW` (the one you are
adding or moving to) set first:

```bash
OLD=$(sed -n 's/.*keycloakVersion = "\(.*\)".*/\1/p' "$(ls -d keycloak/providers/unstyled-keycloak-*/ | sort -V | tail -n 1)build.gradle.kts")
NEW=26.x.y   # the release you are adding or moving to
```

## What guards this automatically

- **Every pull request** compiles and unit-tests every provider module, each
  against its own Keycloak release (`./gradlew build` in `ci.yml`). **Every
  merge to `main`** runs the full e2e suite on the oldest and the newest
  supported minor (`e2e.yml`) when the change touches code the suite can see.
  The weekly job and the release gate run it on every supported minor, and the
  [on-demand job](development/ci.md#running-e2e-before-you-merge) runs it on any
  one of them from a branch.
- **`LoginFormsPagesCoverageTest`** fails when a `LoginFormsPages` constant has
  no alias in `JsonPageAliases`, is on neither side of the routing decision in
  `JsonPageRouter` (SPA-renderable or browser-handled), or has an alias missing
  from the `page` enum in `json-login-v1.schema.json`. It can only see the
  constants of the Keycloak it is compiled against, so it guards each
  module's own release, not a Keycloak that is newer than the build.
- **The scheduled "Keycloak latest" workflow** (weekly, and on demand from
  the Actions tab) resolves the newest stable release of any major, compiles the
  provider module nearest to it (its own minor's, or the newest below) and the
  fixtures against it, runs the unit tests, builds the image on it and runs the
  full e2e suite. Its run summary names the version, says whether it is the
  pinned one or newer, and says when it is a new minor with no module or a new
  major. It is not a merge gate. When it fails on `main`, it opens an issue
  labelled `keycloak-latest` (or comments on the open one), and the first
  failed row in the summary is where to start below.
- **The scheduled "Keycloak patches" workflow**
  ([`keycloak-patches.yml`](../.github/workflows/keycloak-patches.yml), weekly,
  and on demand from the Actions tab) compares each provider module's
  `keycloakVersion` with its minor's latest patch on Maven Central. When a pin
  is behind, it opens an issue labelled `keycloak-patch` (or comments on the
  open one) naming the minor, the pinned patch and the new patch. Work
  through the checklist below with `OLD` set to the pinned patch and `NEW` to
  the new one, and close the issue once every pin is current. When the check
  itself fails on `main`, it opens a separate issue, "The weekly Keycloak
  patch check is failing". It builds nothing and is not a merge gate.

## Checklist

1. **Run the registration canary and the guarantees spec first.** The two
   filters register as bare `@Provider` classes and find their session through
   `KeycloakSessionUtil`. Neither is documented extension behaviour, so a new
   minor can change either without a compile error. The canary builds each JAR
   into a vanilla Keycloak with `kc.sh build`, starts it with `--optimized` and
   checks that both filters act
   ([`.github/scripts/smoke-provider-jars.sh`](../.github/scripts/smoke-provider-jars.sh));
   the guarantees spec checks what clients see (`e2e/guarantees.spec.ts`). If
   either fails, the filters have stopped running, whatever else passes.

2. **Compile and unit-test against `NEW`.** This builds the module nearest to
   `NEW` against `NEW` itself. A compile error is a removed or renamed SPI
   member the provider uses; fix it before anything else (step 8 says where).

   ```sh
   (cd keycloak && ./gradlew providerTest -PkeycloakVersion=${NEW})
   ```

   Read the failures rather than adjusting them away: a test that builds real
   Keycloak objects (beans, selections, brokered identities) can start failing
   because a constructor or default changed, which is a behaviour change worth
   understanding.

3. **Diff `LoginFormsPages`.** The test above catches a new constant; the diff
   also shows renamed or removed ones and the template each maps to.

   ```sh
   for v in ${OLD} ${NEW}; do
     curl -fsSLo /tmp/kc-spi-private-$v-sources.jar \
       https://repo1.maven.org/maven2/org/keycloak/keycloak-server-spi-private/$v/keycloak-server-spi-private-$v-sources.jar
     unzip -p /tmp/kc-spi-private-$v-sources.jar org/keycloak/forms/login/LoginFormsPages.java > /tmp/LoginFormsPages-$v.java
   done
   diff -u /tmp/LoginFormsPages-${OLD}.java /tmp/LoginFormsPages-${NEW}.java
   ```

   For each new constant decide, in this order: its alias in
   `JsonPageAliases.pageAlias` (reuse one only if the payload shape is the
   same); SPA-renderable or browser-handled in `JsonPageRouter` (an SPA page
   needs a builder that emits every field the template submits, plus e2e
   coverage); and the alias in the schema `page` enum, in
   `docs/contracts/json-login-v1.md`, and, for an SPA page, in
   `packages/contract/schema/spa-page-aliases.json`.

4. **Diff the base login templates for field names.** The provider emits the
   fields Keycloak's templates submit, so a renamed input, a new hidden field
   or a changed `name=` would break a sign-in that the unit tests cannot see.

   ```sh
   for v in ${OLD} ${NEW}; do
     mkdir -p /tmp/kc-themes-$v
     curl -fsSLo /tmp/kc-themes-$v/themes.jar \
       https://repo1.maven.org/maven2/org/keycloak/keycloak-themes/$v/keycloak-themes-$v.jar
     unzip -q -o /tmp/kc-themes-$v/themes.jar 'theme/base/login/*' -d /tmp/kc-themes-$v
   done
   diff -ru /tmp/kc-themes-${OLD}/theme/base/login /tmp/kc-themes-${NEW}/theme/base/login
   ```

   Look for changes to `name="..."` and `id="..."` of inputs, hidden inputs,
   submit button names and values, and the `${...}` expressions that decide
   whether a block shows. Compare against the builders in
   `keycloak/providers/login-json/src/main/java/io/sofired/unstyled/loginjson/`
   and the field tables in [`docs/contracts/json-login-v1.md`](contracts/json-login-v1.md).
   A new template with no `LoginFormsPages` constant is reached through
   `createForm("x.ftl")`; the provider reports it as `custom-form` unless
   `JsonPageAliases.templateAlias` knows it.
   `LoginTemplatesRoutedTest` lists every template in the module's
   `keycloak-themes` JAR and fails on one that is neither routed nor named,
   with its reason, as left to `custom-form`; a new template shows up there.

5. **Diff the internals the provider copies or overrides.**
   `JsonLoginFormsProvider` calls `populateCommonAttributes`,
   `createCommonAttributes` and `handleThemeResources`, and its `createResponse`
   repeats Keycloak's page-bean construction. Diff those against `NEW`:

   ```sh
   for v in ${OLD} ${NEW}; do
     curl -fsSLo /tmp/kc-services-$v-sources.jar \
       https://repo1.maven.org/maven2/org/keycloak/keycloak-services/$v/keycloak-services-$v-sources.jar
     unzip -p /tmp/kc-services-$v-sources.jar \
       org/keycloak/forms/login/freemarker/FreeMarkerLoginFormsProvider.java > /tmp/FreeMarkerLoginFormsProvider-$v.java
   done
   diff -u /tmp/FreeMarkerLoginFormsProvider-${OLD}.java /tmp/FreeMarkerLoginFormsProvider-${NEW}.java
   ```

   Pay most attention to `createResponse` (the `switch` that builds each page's
   bean) and the attribute map it fills: the provider's page builders read those
   attributes. Also skim the beans under
   `org/keycloak/forms/login/freemarker/model/` (the same source jar) for
   renamed getters and constructors.

6. **Re-run the full e2e suite on a stack built with `NEW`.** The e2e stack
   builds its Keycloak image, and the provider for it, from `KEYCLOAK_VERSION`
   in `.env`; the environment overrides it for one run. The CI steps are in
   `ci.yml`:

   ```sh
   (cd keycloak && ./gradlew :providers:e2e-fixtures:jar -PkeycloakVersion=${NEW})
   npm run build:login-ui --workspace @sofired/unstyled-e2e
   export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.e2e.yml
   KEYCLOAK_VERSION=${NEW} docker compose up -d --build
   npx playwright test --config e2e/playwright.config.ts
   ```

   Then validate the recorded payloads with `npm run check:payloads`, as `ci.yml`
   does. Beyond the pass or fail, look at which pages the suite exercises: a page
   the new release now sends differently but no test reaches is not covered.

7. **Check what else a release changes around the provider.** Skim the
   release notes and the upgrading guide for `NEW` for: login theme and
   FreeMarker changes, changes to features the image enables
   (`recovery-codes`, `update-email`, see `keycloak/Dockerfile`), user-profile
   and required-action changes, and anything about `X-Forwarded-*` or hostname
   handling, which a deployment's edge relies on
   ([production](production.md)).

8. **Add the module, and drop the oldest.** For a new minor, copy the newest
   module to `keycloak/providers/unstyled-keycloak-<minor>/`, set its
   `keycloakVersion` to `NEW`, and include it in `keycloak/settings.gradle.kts`.
   If `NEW` changed a call the provider makes, add
   `keycloak/providers/login-json/src/compat-<minor>/` with that line's
   `KeycloakCompat` (and its test support), point the new module's `compat` at
   it, and keep the older lines on their own compat folder: shared code calls
   only `KeycloakCompat`, never the changed API directly. Then remove the
   oldest module, and any compat folder no module uses any more. For a patch
   release of a supported minor, only change that module's `keycloakVersion`.
   When the set of minors changes, update the `keycloak` choice options in
   [`e2e-on-demand.yml`](../.github/workflows/e2e-on-demand.yml):
   `e2e-on-demand-options.test.ts` fails until they match the modules. `./gradlew build` must pass for every module. Update the supported
   versions in the README's "Keycloak version" section, and the stack's
   `KEYCLOAK_VERSION` in [`.env`](../.env) if it moves.

## When the scheduled job fails

The job only reports; nothing is released or rolled back by it. Triage in the
summary's order:

- **Compile fails:** an SPI member changed. Steps 3 to 5 show what.
- **Unit tests fail, compile passes:** read the failing test; step 2.
- **Image build or stack start fails:** the Dockerfile compiles the provider
  again inside the image; the compose logs are printed at the end of the job.
- **e2e or payload check fails:** step 4 and step 6, starting with the page
  named in the failing test.

Until the provider has a module for `NEW`'s minor, that minor is unsupported:
each release's provider JARs are built for the supported minors only, and a
Keycloak newer than every module's is not one of them.
