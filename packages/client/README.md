# @sofired/unstyled-keycloak-client

Build your own Keycloak login page. With the
[Unstyled](../../README.md) provider, Keycloak serves each login step as JSON;
this client loads the steps, submits your forms and finishes the login, and
checks each URL before it posts to it or sends the browser there. You write
the markup and styles. The client holds the protocol and the security rules.

- One small dependency-free package, with the contract's types built in.
- Works with any framework: a React external store, a Svelte store, a Vue ref,
  or plain DOM.
- Every error has a code and a message, and there is a hook for your error
  reporting that never sees a URL, a field or a password.

It speaks the [JSON login contract](../../docs/contracts/json-login-v1.md),
which every Keycloak minor Unstyled supports serves.

## Quick start

```ts
import { createLoginClient, type LoginState } from "@sofired/unstyled-keycloak-client";

const login = createLoginClient(); // one client per page load
const app = document.querySelector<HTMLElement>("#app")!;

/** An element holding text. Keycloak's text is always text, never HTML. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

const notice = el("div");
const view = el("div");
app.append(notice, view);
let shown: LoginState["page"]; // the page the form was built from

function render(state: LoginState): void {
  notice.replaceChildren();
  if (state.status === "navigating") notice.append(el("p", "Signing you in…"));
  if (state.status === "error") {
    notice.append(el("p", state.error.message));
    const retry = state.error.retry;
    if (retry) {
      const again = el("button", "Retry");
      again.addEventListener("click", () => void retry());
      notice.append(again);
    }
  }
  // Rebuild only for a new page: submitting and a retryable error keep what the user typed.
  if (state.page !== shown) {
    shown = state.page;
    view.replaceChildren();
    if (state.page) {
      const { page, links, actions } = state;
      const notes = page.messages.map(({ text }) => text);
      if (notes.length > 0) view.append(Object.assign(el("p", notes.join(" ")), { role: "alert" }));
      const form = el("form");
      for (const field of page.form?.fields ?? []) {
        const input = el("input");
        input.name = field.name;
        input.type = field.type === "password" || field.type === "hidden" ? field.type : "text";
        input.value = field.value ?? "";
        if (field.type === "hidden") {
          form.append(input);
          continue;
        }
        const label = el("label", `${field.label ?? field.name} `);
        label.append(input, ...(page.fieldErrors[field.name] ?? []).map(({ text }) => el("small", ` ${text}`)));
        form.append(label);
      }
      for (const action of actions) {
        const button = el("button", action.label);
        if (action.name) button.name = action.name;
        form.append(button);
      }
      // Pass the event: the client cancels it and reads the button that was pressed.
      form.addEventListener("submit", (event) => void login.submit(page, event));
      view.append(form, ...links.map((link) => Object.assign(el("a", link.label), { href: link.href })));
    }
  }
  for (const button of view.querySelectorAll("button")) button.disabled = state.status === "submitting";
}

login.subscribe(render);
void login.start();
```

`start()` reads the `flow` query parameter Keycloak hands the browser over
with, and loads that step. When the login is over, or Keycloak has to render a
step itself, the client sends the browser on: there is no redirect for you to
handle. Real pages branch on `page.page` (`"login"`, `"otp"`, ...) and render
more field types; the [contract](../../docs/contracts/json-login-v1.md)
describes every page. For a whole small app on this client, read the
[React example](../../examples/react-login/README.md), a short app. The
[fixture SPA](../../e2e/fixtures/login-ui/) renders every page, rare ones
included, and is long.

## Install

The package is not on npm yet. Each Unstyled release publishes it to npm at the
release's version, and from the first one on a SPA installs it with:

```bash
npm install @sofired/unstyled-keycloak-client
```

Until then, in this repository it is a workspace, so another workspace depends
on it with `"@sofired/unstyled-keycloak-client": "*"` and `npm install` links
it. Build it before use:

```bash
npm run build --workspace @sofired/unstyled-keycloak-client
```

For a SPA outside the repository, run `npm pack` in `packages/client` (it
builds the package first) and install the tarball that makes. TypeScript needs
`moduleResolution` `bundler`, `node16` or `nodenext`, and TypeScript 5.0 or
later. The package
runs in the browser and has no Node version requirement; Node 22 is needed only
for the tooling in [Run it locally](#run-it-locally).

## Run it locally

For developers building their own login SPA against a local Keycloak; it needs
Docker and Node 22 on the host, for this tooling only. It is written for Linux with Docker Engine,
where the Docker host is the bridge address `172.17.0.1`
(`ip -4 addr show docker0`). On Docker Desktop (macOS, Windows) that address
doesn't exist on the host, and this setup is untested there.

Development only; never copy these files to a shared host or production. The
repository's Compose stack runs Keycloak with the provider and a small nginx
edge. `compose/docker-compose.dev-spa.yml` points the edge's `/login/` at a dev server
published on the Docker host, so your SPA and Keycloak share one origin, with
hot reload.

1. With this repository cloned beside your project as `unstyled`, make a SPA,
   build and pack the client, install the tarball and put the quick start in
   `src/main.ts`:

   ```bash
   npm create vite@latest my-login -- --template vanilla-ts
   cd my-login
   (cd ../unstyled && npm ci && npm pack --workspace @sofired/unstyled-keycloak-client --pack-destination packages/client)
   npm install
   npm install ../unstyled/packages/client/sofired-unstyled-keycloak-client-*.tgz
   ```

2. Give the dev server the base path `/login/`:

   ```ts
   // vite.config.ts
   import { defineConfig } from "vite";

   export default defineConfig({
     base: "/login/",
     // Inside the container: every interface; the published port decides who can reach it.
     server: { host: true, port: 5173, strictPort: true },
   });
   ```

   Run it in a container whose port is published only on the bridge address,
   so the edge can reach it and other machines can't:

   ```bash
   docker run --rm -it -u "$(id -u):$(id -g)" -e HOME=/tmp -p 172.17.0.1:5173:5173 -v "$PWD":/app -w /app node:22 npx vite
   ```

   Leave it running and use a second terminal for the next step.

3. Stop the default stack if it is running (it holds port 3000). From the
   repository root, start the stack with the override. The first build takes
   a few minutes:

   ```bash
   export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.dev-spa.yml
   docker compose up -d --build --wait
   ```

4. Open the stack's demo app at <http://localhost:4000>, select **Sign in**,
   and sign in as `testuser` with the password `testpassword`. Keycloak hands
   the browser to `http://localhost:3000/login/?flow=...`, which the edge
   serves from your dev server. The login ends back in the demo app, which
   shows who signed in.

The edge reaches the Docker host as `host.docker.internal`. If the dev server
is published on another port, change `5173` in `e2e/edge/nginx-dev-spa.conf`
and run `docker compose restart edge` (with the same `COMPOSE_FILE`). Stop the
stack with `docker compose down`. The
[contributor guide](../../docs/development/testing.md#run-the-contributor-stack) covers the base stack.

## Recipes

Create the client once, in a module of its own, and call `start()` only in the
browser: in `useEffect`, `onMount` or `onMounted`, never at module scope in a
framework that renders on the server. During server rendering the client
stays `idle`.

### React

The [React example](../../examples/react-login/README.md) is this recipe as a
runnable app.

```tsx
import { useEffect, useSyncExternalStore } from "react";
import { login } from "./login"; // export const login = createLoginClient();

export function LoginPage() {
  const state = useSyncExternalStore(login.subscribe, login.getState, login.getState);
  useEffect(() => void login.start(), []);
  if (!state.page) return <p>{state.status === "error" ? state.error.message : "Loading…"}</p>;
  const { page, actions } = state;
  return (
    <form onSubmit={(e) => login.submit(page, e)}>
      {/* render page.form.fields here */}
      {actions.map((action, index) => (
        <button key={`${index}:${action.name}`} name={action.name || undefined} disabled={state.status === "submitting"}>
          {action.label}
        </button>
      ))}
    </form>
  );
}
```

The client's methods don't use `this`, so they work unbound.

### Svelte

The client is a store: `$login` is the current `LoginState`.

```svelte
<script>
  import { onMount } from "svelte";
  import { login } from "./login";
  onMount(() => login.start());
</script>

{#if $login.page}<!-- page, submitting, or an error that keeps the page -->{/if}
```

### Vue

```ts
import { onMounted, onScopeDispose, shallowRef } from "vue";
import { login } from "./login";

export function useLogin() {
  const state = shallowRef(login.getState());
  onScopeDispose(login.subscribe((next) => (state.value = next)));
  onMounted(() => void login.start());
  return state;
}
```

### Buttons

`state.actions` lists the page's buttons, the primary first. Give each button
its action's `name` (none for an empty name) and pass the submit event: the
client reads the button that was pressed and sends the value the page gives
it, never one from the DOM. A page with secondary actions needs to know the
button, so on such a page `submit(page, form)` or `submit(page, fields)`
without an action name throws a `TypeError`. Name the action instead:
`submit(page, fields, "tryAnotherWay")`, or `""` for an unnamed primary.

### Before the browser leaves

```ts
login.onBeforeNavigate(async ({ reason, method, origin }) => {
  await analytics.flush();
});
```

Hooks run before every navigation the client makes, and it waits for them for
at most `beforeNavigateTimeout` milliseconds (default 1000, at most 5000). A
hook that throws or times out does not stop the navigation. Hooks learn the
`reason` (`complete`, `keycloak-page` or `unsupported-contract`), the `method`
and the target's `origin`, or its scheme (`myapp:`) for a native
application's redirect. Never its path, query or fields, which carry the
authorization code or the SAML response.

### Reporting and analytics

```ts
login.onError(({ code, value, status, reason, security }) => {
  errorTracker.capture("login-error", { code, value, status, reason, security });
});
```

Each error is reported once, after the state changes. A report carries the
code, the value a check refused, the HTTP status and a fixed reason string, and
never a URL, Keycloak's text, a field or an exception. A blocked URL is a
security event (`security: true`), reported once per value and page load.
`signed-in` is not reported: a user pressing Back after signing in is not an
error to track.

## Hosting checklist

- Serve the SPA on Keycloak's public origin, the one `KC_HOSTNAME` names, so
  Keycloak's cookies are first-party
  ([Same-origin hosting](../../docs/integrator-guide.md#same-origin-hosting)).
- Login theme `unstyled` (or a theme that extends it) for the realm, and the
  realm's login UI URL set to the SPA's path, such as `/login` (the integrator
  guide's [quick start](../../docs/integrator-guide.md#status-and-quick-start)).
- Send the anti-framing and referrer headers, and `Cache-Control: no-store` on
  the HTML document, as the
  [security contract](../../docs/integrator-guide.md#the-login-spa-security-contract)
  lists.
- If your Content Security Policy sets `form-action`, include the origins your
  logins finish on (`redirect_uri`s, SAML assertion consumer URLs). The
  client's final form post goes there, and a blocked post leaves the page on
  `navigating` with no error.
- Create one client per page load.

## Troubleshooting

[docs/troubleshooting.md](../../docs/troubleshooting.md) covers Keycloak's and
the provider's side. In development builds (`process.env.NODE_ENV` other than
`production`, or no bundler) the client prints a `console.warn` hint the first
time `not-json`, `network` on the first step, `blocked-url` on `actionUrl` or
`no-window` appears, and when it leaves out a link or a malformed button.
Hints never contain a query, a `flow`, an `actionUrl` or a token.

| Code | Usual cause |
| --- | --- |
| No client code runs | Keycloak never handed the browser over: see [The hand-off does nothing](../../docs/troubleshooting.md#the-hand-off-does-nothing). |
| `no-login` | The page was opened without `?flow=`: start the login from your application. |
| `blocked-url` on `flow` | The `flow` in the address isn't a path under the realms path: a tampered link, or a login UI URL pointing elsewhere. |
| `blocked-url` on `actionUrl` | `submit()` got a stale page object, or a page from a second client: pass the page from the current state, and create one client per page load. |
| `not-json` | The realm's login theme isn't `unstyled` or a theme that extends it, or the edge or dev proxy doesn't route `/realms` to Keycloak. |
| `network` on the first step | Keycloak isn't reachable on the SPA's origin: check `KC_HOSTNAME` and the edge. |
| `server` | An error status without a usable answer, often from the edge (`502`, `504`): retry. |
| `invalid-response` | An answer that isn't a login step: check that `/realms` reaches Keycloak and nothing rewrites its JSON. |
| `expired-or-invalid` | Keycloak rejected the request, for example an expired email link or a missing session cookie. |
| `step-unavailable` | The provider can't give a complete page for this step. See [Page fallback](../../docs/contracts/json-login-v1.md#page-fallback). |
| `no-window` | `start()` or `submit()` ran without a browser window, such as during server rendering: call them in `useEffect`, `onMount` or `onMounted`. |
| `signed-in` | The user came back with the browser's Back button after the login finished. |

## Reference

### `createLoginClient(options?)`

| Option | Default | |
| --- | --- | --- |
| `window` | the global `window` | The window to read `flow` from and navigate. Used as given; the global one is looked up at each call. |
| `fetch` | the global `fetch` | Looked up at each request. |
| `beforeNavigateTimeout` | `1000` | How long `onBeforeNavigate` hooks may hold a navigation, `0` to `5000`. |

Creating the client and every method but `start()` and `submit()` work without
a window; those two then resolve to an error with code `no-window` and leave
the state `idle`.

| Method | |
| --- | --- |
| `start()` | Loads the step named by `?flow=`. On a shown page (`page`, `submitting`) it returns the state as it is, so a remount keeps the page's one-time messages. |
| `submit(page, input, action?)` | Submits `page`'s form. `input` is the submit event (the DOM's or a framework's), the form element, `FormData`, `URLSearchParams`, an object (an array value sends one pair each) or name-value pairs. A page whose form uses GET sends the fields in the query. A file field, a missing or unknown button, or an event without a form throws a `TypeError` at once. |
| `getState()` | The current `LoginState`, the same object until it changes. |
| `subscribe(fn)` | Calls `fn` now and at each change. Returns its unsubscribe. |
| `onError(fn)` | Calls `fn` with an `ErrorReport` for each error. Returns its unregister. |
| `onBeforeNavigate(fn)` | Runs `fn` before each navigation. Returns its unregister. |

A call while another is pending returns the pending promise, so a `submit()`
during `start()` sends nothing. Every registration has its own unsubscribe,
so registering a function twice is safe, and a callback that throws does not
stop the others.

### `LoginState`

| `status` | Carries | |
| --- | --- | --- |
| `idle` | | Before `start()`, and during server rendering. |
| `loading` | | The first step is loading. |
| `page` | `page`, `links`, `actions` | A page to render. |
| `submitting` | `page`, `links`, `actions` | A form is on its way. |
| `navigating` | `reason` | The browser is leaving. Final, except after a restore from the browser's back-forward cache: after a completed login the state becomes the `signed-in` error, otherwise the client starts again. A native application's custom-scheme redirect leaves the page in `navigating`. |
| `error` | `error`, and `page`, `links`, `actions` after a retryable submit | See the codes below. |

`links` are the page's links and its identity providers (type `idp-<alias>`),
each `{ type, label, href }` with `href` checked; a link that fails its check
is left out. `actions` are the page's buttons, `{ name, label, primary }`.
`LoginError` has `code`, `message`, `retryable`, and `retry()`, `status` and
`value` where they apply. `message` is a fixed English sentence, except for
`expired-or-invalid`, which carries Keycloak's text: render it as text, never
as HTML, and branch on `code` to show your own wording. `retry()` replays the
failed call and does nothing once the state has changed.

A `step-unavailable` error also has `details`: `page` (the step's alias, such
as `custom-form`), `reason` (an `unavailable` page's `error`), and the page's
`messages`. The contract asks a SPA to show those. Their `text` is Keycloak's,
so render it as text, never as HTML. `details` stays in the state: `onError`
never reports it.

| `code` | Retryable |
| --- | --- |
| `no-login`, `blocked-url`, `expired-or-invalid`, `step-unavailable`, `unsupported-version`, `not-json`, `invalid-response`, `no-window`, `signed-in` | no |
| `network`, `server` | yes |

A release may add codes: for one you don't know, show the `message`.

Every export of the main entry is in [`src/index.ts`](src/index.ts).
`SpaPage` is a page the SPA renders, and `PageOf<"otp">` narrows it to one.

### `@sofired/unstyled-keycloak-client/checks`

The URL checks and the step reader, for a SPA that drives the contract itself:
`resolveFlow`, `checkRealmUrl`, `checkTerminalUrl`, `checkHttpUrl`,
`isActionToken`, `readStep`, `RefusedValueError`, `REFUSED_SCHEMES` and
`SUPPORTED_CONTRACT_VERSIONS`, listed in [`src/checks.ts`](src/checks.ts).
Each check returns the parsed `URL` or throws a `RefusedValueError`. `readStep`
turns a response into a typed step and checks every URL in it but the page's
links.

## Security model

The client applies the contract's
[URLs a SPA acts on](../../docs/contracts/json-login-v1.md#urls-a-spa-acts-on)
rules, and adds these:

- `flow` must be a path under the realms path, checked before and after it is
  resolved against the SPA's origin. An email action-token `flow` leaves the
  address bar before it is fetched.
- Only the latest page's `actionUrl` gets a form, and only on the SPA's origin
  under the realms path.
- The client navigates only to checked URLs: a redirect or form post whose
  scheme isn't `javascript:`, `data:`, `vbscript:`, `blob:` or `file:`, or a
  `browserUrl` on the SPA's origin under the realms path. A GET replaces the
  page; a form post sends no referrer, and its form is removed once sent.
- A refused URL is never posted to or navigated to, and links are never
  followed; where a fetch's redirects ended is checked after `fetch` followed
  them.
- `navigating`, hook arguments and error reports hold no path, query, token or
  field. A hook gets only the target's origin, or its scheme. The `page` state
  holds `page.actionUrl` and the link hrefs, so don't log it. `retry()` holds
  the submitted fields until the next state change.

## Development

```bash
npm run typecheck --workspace @sofired/unstyled-keycloak-client
npm test --workspace @sofired/unstyled-keycloak-client
npm run build --workspace @sofired/unstyled-keycloak-client
```

The tests sit beside the source. `scripts/build.mjs` compiles `src/` into
`dist/` and emits declarations for the contract's types from the private
`@sofired/unstyled-keycloak-contract` package beside them, so no built file
imports it. `npm pack` runs it, then copies the repository's LICENSE and NOTICE
into the package (`scripts/copy-legal-files.mjs`; git ignores the copies). Its
test packs the package, checks the tarball holds only `dist/`, this README,
LICENSE, NOTICE and `package.json`, loads it, and type-checks a consumer
against the packed files alone.

The repository's `package.json` keeps version `0.0.0`. The release workflow
sets the release's version when it packs the package, and publishes it to npm;
see [Publishing a release](../../docs/development/publishing.md).
