# Building and testing

How to run the contributor stack and each test suite. What you need installed is
in [CONTRIBUTING.md](../../CONTRIBUTING.md#set-up).

## Run the contributor stack

This stack runs the e2e suite's own login page. Run these commands from the repo
root. If the
[Fieldwork demo](../../README.md#quick-start) is running, stop it first to free the
local ports and Compose network.

```bash
npm install
npm run build:login-ui --workspace @sofired/unstyled-e2e   # the client helper, into the fixture SPA
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml
docker compose up --build --wait
```

The dev stack builds the provider into its Keycloak image, so it needs no
Gradle run first. The e2e stack below does: it mounts the e2e fixtures JAR.

## Inspect the JSON contract

With the contributor stack above running, ask Keycloak for the sign-in step
in `test-realm` and save the session cookies:

```bash
curl -s -c jar.txt -H 'Accept: application/json' \
  'http://localhost:3000/realms/test-realm/protocol/openid-connect/auth?client_id=reference-spa&redirect_uri=http://localhost:3000/auth/callback&response_type=code&scope=openid'
```

The JSON response contains `"page":"login"`, the form fields, and an
`actionUrl`. Replace `<actionUrl>` with that URL to submit the form:

```bash
curl -s -b jar.txt -H 'Accept: application/json' \
  -d username=testuser -d password=testpassword '<actionUrl>'
```

Keycloak returns a JSON `redirect` with the client's callback URL and an
authorization code. A wrong password returns the sign-in page with errors.

## Unit tests

To type-check and test every npm workspace at once, run this at the root:

```bash
npm run typecheck
npm test
```

The unit tests of the e2e workspace (its payload-check, page-coverage,
Markdown-link and coverage-summary scripts, the raw contract page's URL checks, and the
relying-party fixture's IdP URL checks), and the type check that includes the test files:

```bash
npm run typecheck --workspace @sofired/unstyled-e2e
npm test --workspace @sofired/unstyled-e2e
```

## Markdown links

The link checker checks that every relative link and heading anchor in the
tracked Markdown resolves. It runs on Node alone, and its test builds small
Markdown trees to see each kind of broken link fail (it is part of `npm test`
above):

```bash
npm run check:markdown-links --workspace @sofired/unstyled-e2e
```

It does not check external URLs.

## Generated types

The TypeScript types in `packages/contract/src/json-login-v1.ts` are generated
from the contract's JSON Schema. The contract package exports them, so a client in this repository depends on
`@sofired/unstyled-keycloak-contract`. After any change to
`packages/contract/schema/json-login-v1.schema.json`, regenerate them and
commit the result:

```bash
npm run generate:types --workspace @sofired/unstyled-keycloak-contract
```

CI regenerates them and fails on any difference:

```bash
npm run check:types --workspace @sofired/unstyled-keycloak-contract
```

## Provider tests

The provider SPI directly:

```bash
cd keycloak
./gradlew build                                  # every provider module: compile, unit-test, JAR
./gradlew :providers:unstyled-keycloak-26.6:test # one Keycloak line
```

Each test run writes a JaCoCo report under the module's
`build/reports/jacoco/test/`: `html/index.html` to browse, and
`jacocoTestReport.xml`. After a run of every module, this prints the Markdown
summary that CI shows, with line and branch coverage per module and the ten
classes with the lowest line coverage:

```bash
npm run coverage:summary --workspace @sofired/unstyled-e2e
```

### Mutation testing

Coverage says which lines the tests run; PIT says whether their assertions can
fail. It changes the code behind the guarantees one small step at a time (a
flipped condition, a dropped call, a different return value) and reruns the
tests, and a change no test notices is a surviving mutant. It runs on request,
on the Keycloak 26.8 module only (the three modules build one source tree), and
no CI job or Gradle `build` runs it:

```bash
cd keycloak
./gradlew :providers:unstyled-keycloak-26.8:pitest   # about 3 minutes
```

The report is `providers/unstyled-keycloak-26.8/build/reports/pitest/index.html`,
with `mutations.xml` beside it. The targets, set in that module's
`build.gradle.kts`, are the classes behind the guarantees: `LoginUiUrl`,
`ActionTokenPath`, `Translations` (`isOutOfScope`, `resumePath` and the
`form_post` parser), `FailOpen`, `ThemeGate` and `CarriedMessages`.

Gradle resolves the PIT plugin from plugins.gradle.org on every build of that
module, CI and the Docker image included, although it never runs there; a
restricted network has to allow that host. Dependabot doesn't track
`pitestVersion` and `junit5PluginVersion`, because they are plain strings, so
bump them by hand.

Result: 388 of 395 mutants killed (98%), with 7 survivors left, none of which a
test could tell apart from the original:

- `ActionTokenPath.canonicalPath` returning `""` instead of `null` (three
  places), and `path.length() > 1` as `>= 1`: `matches` answers false either
  way, because `""` and `/` are not the endpoint.
- `Translations.realmSegment`, `slash < 0` as `<= 0`: the two differ only
  when the path after `realms/` starts with a slash, and `URI.normalize`, which
  `safePath` applies first, collapses `//`, so no input reaches it.
- `Translations.isOutOfScope`, the empty-authority return: `java.net.URI`
  never produces that case, and the `//` check above it catches the forms that
  look like it. It stays as defence in depth.
- `CarriedMessages.encode`, returning `""` when serialising fails: the catch
  cannot be reached, because `supported()` allows only strings, integers and
  booleans.

A new survivor in these classes is either a test to add or an equivalent
mutant to explain here.

### Maven artifacts

Each provider module is also a Maven publication,
`io.sofired.unstyled:unstyled-keycloak-<minor>:<version>`, with sources and
javadoc JARs. To install them in your local Maven repository and check their
POMs the way CI does:

```bash
(cd keycloak && ./gradlew publishToMavenLocal -PreleaseVersion=0.0.0-local)
npm run check:maven-poms --workspace @sofired/unstyled-e2e -- --version 0.0.0-local
```

They are signed when you supply a signing key: the Gradle property
`signingInMemoryKey` (or the environment variable
`ORG_GRADLE_PROJECT_signingInMemoryKey`), or a keyring through `signing.keyId`.
With a key, every artifact must be signed, and a key that doesn't work fails
the build. Without one they are unsigned.

## End-to-end tests

End-to-end tests require the e2e stack running, which adds the e2e-only
Keycloak extensions in `compose/docker-compose.e2e.yml` to the dev stack:

```bash
(cd keycloak && ./gradlew :providers:e2e-fixtures:jar)   # the e2e-only fixtures JAR the overlay mounts
npm run build:login-ui --workspace @sofired/unstyled-e2e   # the client helper, into the fixture SPA
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.e2e.yml
docker compose up -d --build --wait
cd e2e
npx playwright install chromium         # first run only
npx playwright test                     # api + chromium projects
```

The Playwright commands here and below run from `e2e/`. From the repository
root, `npm run test:e2e` does the same. To run the suite on every supported
Keycloak without starting a stack yourself, see
[On every supported Keycloak at once](#on-every-supported-keycloak-at-once).

One spec needs Keycloak's experimental `declarative-ui` feature, which the rest
of the suite runs without: `admin-console-tab.browser.spec.ts` tests the admin
console tab. On a stack without the feature it only checks that no tab
is registered. To run its tests, add `compose/docker-compose.declarative-ui.yml` to
`COMPOSE_FILE`, recreate Keycloak and run
`UNSTYLED_E2E_DECLARATIVE_UI=1 npx playwright test --grep @declarative-ui admin-console-tab`;
with that variable set, a missing tab fails the run. CI does this as a second
step after the main run.

`react-login.browser.spec.ts` signs in through the React example, which the
edge serves in place of the fixture SPA only with
`compose/docker-compose.react-login.yml`. That file builds the edge as an image holding
the example (`examples/react-login/Dockerfile`), replaces the fixture mount,
and mounts the Fieldwork demo realm for Keycloak to import. List it before
`compose/docker-compose.e2e.yml`. It needs Docker Compose 2.24.4 or
later. After the steps above (the fixtures JAR the e2e overlay mounts is built),
build the stack with the overlay (this builds the edge, so it is never a stale
image) and run the spec:

```bash
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.react-login.yml:compose/docker-compose.e2e.yml
docker compose up -d --build --wait
cd e2e && UNSTYLED_E2E_REACT_LOGIN=1 npx playwright test --grep @react-login react-login
```

Without that variable the spec skips. With it, the run fails at once if the
stack is not serving the example. CI does this after the declarative-ui step,
and fails the step if any of these tests skip. To try Fieldwork by hand, use
the [example's Compose entry point](../../examples/react-login/README.md#try-it).

`guarantees.spec.ts` tests what Unstyled's own response handling owns (a
path-only hand-off, no `X-Unstyled-*` header, `no-store`, every action-token
spelling, a realm's own SPA URL). It reads Keycloak's log with
`docker compose logs`, so run it where `docker` and your Compose project are
reachable (set `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` to what the stack runs
under). Keycloak logs each refusal once per start, so the log check proves a
refusal only on the first run; on a rerun against the same stack it is
annotated as skipped. Recreate Keycloak before a rerun
(`docker compose up -d --force-recreate --wait keycloak`); a restart keeps the
old log. CI runs it a second time on `start --optimized` (`compose/docker-compose.optimized.yml`,
without the e2e overlay, whose fixtures JAR `--optimized` refuses).

`passthrough.spec.ts` compares Keycloak's own endpoints (`/token`, `/userinfo`,
`/certs`, discovery, large responses) with a stock Keycloak that has no Unstyled.
That needs `compose/docker-compose.stock-keycloak.yml` added to `COMPOSE_FILE` and
`KEYCLOAK_STOCK_URL=http://localhost:8081` (`KEYCLOAK_STOCK_HOST_PORT` moves the
port); without the URL those tests skip. With `UNSTYLED_E2E_STOCK=1` a missing
stock Keycloak fails the run instead, and CI sets it, running the spec as its
own step with the overlay. The same stack serves
`e2e/scripts/benchmark-filters.mjs`, a manual benchmark of the filters' cost;
`docs/architecture/threat-model.md` ("What the filters cost") shows how to run it.

**Port 4001 already in use?** The suite starts its own relying-party fixture on
port 4001 and fails at once if something already answers there (a leftover run,
or another run on the same machine). Playwright's own message suggests editing
`playwright.config.ts`; set `UNSTYLED_E2E_REUSE_RP=1` instead to reuse a fixture
you started yourself (`node e2e/fixtures/relying-party/server.mjs`).
Each run also resets `test-realm` to the settings the suite starts from, and
warns when it had drifted, so a killed run cannot leave it changed (the list is
in `e2e/global-setup.ts`).

**Changing a realm for one test.** The e2e realms are imports, so a test that
needs a different realm patches it through the Admin API and puts it back.
`useRealmPatch` (`e2e/helpers.ts`) takes what the test needs, applies it and
returns the function that undoes exactly that:

```ts
const cleanups: Array<() => Promise<unknown>> = [];
try {
  cleanups.push(
    await useRealmPatch({
      settings: { verifyEmail: true },                       // top-level realm fields
      attributes: { "unstyled.pageFallback": "none" },       // realm attributes
      clients: [{ clientId: "second-spa", publicClient: true }],
      identityProviders: [{ alias: "other-idp", providerId: "oidc", config: { clientId: "x", authorizationUrl: "http://idp.invalid/auth", tokenUrl: "http://idp.invalid/token" } }],
    }),
  );
  // ... the test ...
} finally {
  await runCleanups(cleanups, "my test");   // runs even when the test fails
}
```

Pass a realm name as the second argument for a realm other than `test-realm`.
Clients and identity providers are created and deleted again; one that already
exists is an error. A restore function runs once. An attribute that was unset is
put back as blank, which the provider treats as unset, so an attribute a test
adds that the suite did not have before also belongs in the reset list in
`e2e/global-setup.ts`. A setting the realm leaves out while unset (`supportedLocales`
and `defaultLocale` while internationalization is off) needs its unset value
in `unsetSettings`. `e2e/realm-patch.ts` says how each part is restored. The
suite runs with `workers: 1`, so a patch is safe only while no other test runs
against the same realm: do not run patched tests in parallel, and do not let two
patches of the same setting overlap. `e2e/realm-patch.test.ts` (`npm test`)
shows the restore after a failing test against a fake Admin API.

`settings`, `clients` and `identityProviders` take the representation types
of [`@keycloak/keycloak-admin-client`](https://www.npmjs.com/package/@keycloak/keycloak-admin-client),
so a misspelt field such as `verifyEmial` fails `npm run typecheck`. Every
Admin API call in the suite goes through `admin` or `adminDelete`
(`e2e/helpers.ts`), which hand the client to a callback:
`admin("Reading the realm", (c) => c.realms.findOne({ realm }))`. The client
exists only inside those callbacks (`e2e/admin-api.ts`), so every call gets
an error that names the step and Keycloak's answer, and a 401 drops the
cached token. `e2e/admin-api.test.ts` checks this, and the adapter
`useRealmPatch` uses, against a local HTTP server. The one test
that sends raw Admin API requests is in `e2e/guarantees.spec.ts`, which sends
them through the edge on purpose, with a token from `adminToken()`.

The e2e suite covers: the auth-session cookies, the
`openid-client` interop proof, the full JSON Authorization Code flow,
real-browser login through the fixture SPA, multi-step logins, OTP,
registration and logout as a JSON client and in the browser, the SAML
POST-binding round trip to a fixture ACS, email action-token links read from
Mailpit and X.509 sign-in through the confirmation page.

The suite tests what Unstyled's own response handling could let someone get
around: the provider's pages and the filters' responses. It doesn't test what
Keycloak or the deployer is responsible for, such as brute-force detection, a
certificate's trust or the edge's headers. Those get a pointer to Keycloak's
documentation, in [the threat model](../architecture/threat-model.md) or
[the contract](../contracts/json-login-v1.md#x509-client-certificate-confirmation).

To validate every contract payload the suite sees against the schema and the
contract's message rules, as CI does, set `UNSTYLED_PAYLOAD_DIR` to an absolute
path for the run, for example
`export UNSTYLED_PAYLOAD_DIR="$PWD/e2e/test-results/payloads"` from the
repo root before you `cd e2e`, then run
`npm run check:payloads --workspace @sofired/unstyled-e2e -- <that directory>`.
Browser tests record what the SPA fetches by routing those requests, so a body
can't be lost to a navigation. A JSON body that can't be parsed leaves a
`dropped-*.dropped` marker in that directory, and the check fails on it. The
one exception is a step Keycloak reaches by redirect and that hands off to the
browser: the browser follows that redirect itself, and the SPA navigates
before the body can be read. Only tests tagged with
`REDIRECTED_HANDOFF` (from `e2e/test.ts`) may lose one, and only where a
JSON-client spec validates the same payload; a lost body anywhere else is
marked.

### On every supported Keycloak at once

To run the suite on every supported Keycloak release, each on its own stack and
all at the same time, run this from the repository root:

```bash
npm run test:e2e:side-by-side
```

It builds what the stacks need, starts them, runs the suite in a container on
each and removes the stacks again. The default suite's recorded payloads are
checked too, unless you pass Playwright arguments: any argument skips that
check. The command exits with 0 only when every release passed and its stack
was removed. The stacks publish no ports, so your dev stack can keep running,
but a machine can have only one side-by-side run at a time.

Options go after `--`, and Playwright's own after a second `--`:

```bash
npm run test:e2e:side-by-side -- --keycloak 26.6,26.8            # only these minors
npm run test:e2e:side-by-side -- --suite react                   # the React example's sign-in
npm run test:e2e:side-by-side -- --keycloak 26.8 -- guarantees   # only guarantees.spec.ts
```

Don't pass `--reporter`: the command reads the results its own reporter writes.

It needs `npm install` done, the JDK the provider build uses, Docker Compose
2.24.4 or later and Docker's socket at `/var/run/docker.sock`. You don't need to
install a browser: the first run pulls Playwright's image. Each Keycloak may use
up to 2 GB of memory, on top of its database and a browser; if memory is short,
name fewer minors. It doesn't run the steps above that need another overlay: the
admin console tab, `start --optimized` and the comparison with a stock Keycloak.

When a release fails, the command prints the end of the failing step's log. All
logs, Keycloak's included, are in `e2e/test-results/side-by-side/<release>/`, for
example `26.8.4`. The stack is removed after a failure and after Ctrl-C too. If
the command is killed, its lock file and stacks stay. The next run refuses to
start, first over the lock file and then over the stacks, and says how to remove
each.
