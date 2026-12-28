# Fixture login SPA

This directory is a **conformance fixture**, not a theme and not a supported
UI. Unstyled ships no login UI: you bring your own. The fixture is the
consumer of the [JSON login contract](../../../docs/contracts/json-login-v1.md)
that the e2e suite drives in Chromium. It is also the harness for the
threat-model checks that concern a login SPA (see the
[threat model](../../../docs/architecture/threat-model.md)). To build your own
login page, start from the client helper's
[Quick start](../../../packages/client/README.md#quick-start) and
[Recipes](../../../packages/client/README.md#recipes), and read the
[React example](../../../examples/react-login/README.md), a short app on the
helper, easier to read than this fixture.

- The fixture SPA is `index.html` and `app.js`, built on the
  [client helper](../../../packages/client/README.md): the helper loads each
  step, submits forms, finishes the login and checks the URLs, and `app.js`
  draws the helper's state. `app.js` itself does what the helper leaves to a
  SPA: the SAML POST hand-off, front-channel logout, the WebAuthn ceremony and
  the passkey request, using the helper's exported checks.
- The raw contract page is `raw.html` and `raw.js`: the same contract driven
  by hand, without the helper, with its URL checks in `urls.js` (which a unit
  test runs on their own). It draws a plain form and nothing else. The e2e
  suite runs its security checks against both pages, so it proves the contract
  and not only the helper.
- No framework, no bundler and no stylesheet. The page loads the helper's
  built files from `client/`, through an import map, so it reads as an
  application that installed the package. Nothing here is meant to be copied
  into a product as it is, restyled or shipped.
- It renders the contract generically (`form.fields`, the helper's `actions`
  and `links`) and completes every page the contract's
  [Page coverage](../../../docs/contracts/json-login-v1.md#page-coverage)
  table marks `spa`. That table, not this file, says which pages these are.
- It follows the payload's `locale` block: `lang` and `dir` on the
  document and a language switcher, which shows the languages of the last page
  drawn. It does not aim at accessibility or looks, and the text it writes
  itself is English. Its markup is the least that makes the e2e tests
  (`data-testid` attributes) work.

[The integrator guide](../../../docs/integrator-guide.md) walks through
the flow it implements and what a SPA of your own must do.

## Run it against Compose

From the repository root, build the client helper into `client/` (in a Node
container, so you need no Node of your own), then start the stack:

```bash
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/w -w /w node:22 \
  sh -c 'npm ci && npm run build:login-ui --workspace @sofired/unstyled-e2e'
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml
docker compose up --build
```

Run the build again after a change to `packages/client`; the edge serves the
new files at once. The `npm ci` in the container creates a Linux `node_modules`
in the checkout; with Node on your machine, use the commands in
[Building and testing](../../../docs/development/testing.md#run-the-contributor-stack) instead.

The `edge` service, a small nginx (`e2e/edge/nginx.conf`), mounts this
directory read-only, serves it at <http://localhost:3000/login> and passes
everything else to Keycloak. The Keycloak service sets `UNSTYLED_LOGIN_UI_URL=/login`,
so the provider hands browser logins to the fixture. The stack imports
`test-realm`, which uses the `unstyled` login theme. The first start builds
Keycloak and takes a few minutes.

1. Open the stack's demo app, an ordinary OIDC client, at
   <http://localhost:4000> and select **Sign in**. Keycloak answers `303` to
   `/login?flow=/realms/test-realm/login-actions/...` and the fixture shows a
   sign-in form.
2. Sign in as `testuser` with the password `testpassword`. Keycloak sends the
   browser back to the demo app with a code, and the app exchanges it at the
   token endpoint and shows who signed in.
3. To see a second step, use a fresh user who must set up a one-time password,
   as the e2e specs do. Step 2 left an SSO session in Keycloak, so a new login
   in this browser would not ask for a password: use a private window, or
   select **Sign out** in the demo app first. In the admin console at
   <http://localhost:8080> (`admin` / `admin`),
   open realm `test-realm`, Users, Add user: set a username, an Email, a First
   name and a Last name, turn on **Email verified** (the default user profile
   requires them, and without them an update-profile step comes before OTP), turn on
   **Configure OTP** under Required user actions, create the user, and give it a
   permanent (not temporary) password under Credentials. Then, in the private
   window, repeat step 1 and sign in as that user. The fixture renders the
   `otp` setup page (its status line reads `Rendering: otp`) with fields for the
   code and a device name. It draws no QR code. Read the base32 secret from
   `setup.secretEncoded` in the JSON response (the browser's network tab shows
   it), add it to an authenticator app as a manual key, and type the six-digit
   code into the form. The login then finishes as in step 2, and the next
   sign-in as that user asks for the code on the `otp` challenge page.

The demo app signs in with the client `demo-app` in `test-realm`. It is
confidential (it has a secret) and requires PKCE (`S256`). The quick start's
curl flow uses the client `reference-spa`, which doesn't require PKCE. A real
public client must use PKCE (set its PKCE method to `S256` in the client's
advanced settings; see Keycloak's
[Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/index.html),
"Proof Key for Code Exchange").

The fixture's own e2e specs are the `*.browser.spec.ts` files in
`e2e`; [Building and testing](../../../docs/development/testing.md#end-to-end-tests) shows how to
run them. They need the e2e overlay on top of the stack above.

To try the raw contract page, start a login as in step 1 and, once the
address bar shows `/login?flow=...`, open `/login/raw.html` with the same
`?flow=...` query (for example
`http://localhost:3000/login/raw.html?flow=...`). The raw page fetches the
same step and draws a plain form.

The page also has a signed-out view, `/login?loggedout=1`, with no `flow`: the
place an application's post-logout redirect URI can point, so a logout ends in
the SPA. It fetches nothing and shows any `state` Keycloak appended.

## What to take from it, and what not to

Take only the parts the helper leaves to you, if your realm needs them: the
SAML POST hand-off, front-channel logout and the WebAuthn ceremony. If you
write a SPA without the helper, `raw.js` shows the checks the
[security contract](../../../docs/integrator-guide.md#the-login-spa-security-contract)
asks of you: how it validates `flow`, `actionUrl` and `browserUrl`, how it
reads `contractVersion` first, and how it ends a login with `{"redirect"}` or
`{"formPost"}`.

Do not take its look, its structure (one script, DOM built by hand) or its
error text. Using it as your login page is not supported: it is
unstyled, untranslated and unreviewed with a screen reader, and it changes
whenever the contract or the e2e suite needs it to.
The signed-out view echoes `state` only so a test can compare it; a real SPA
checks `state` against what it sent and never renders it.

A product bundles the package rather than loading it through an import map.
A page that does use an import map under a strict `script-src` policy must
allow it with a hash or a nonce. The inline `onerror` on the fixture's script
tag, which reports a missing build, is a fixture-only device: a strict policy
blocks it.
