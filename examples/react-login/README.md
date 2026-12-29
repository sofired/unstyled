# React login example

Run a real Keycloak sign-in with the [Unstyled](../../README.md) provider,
then see how one React form renders a password prompt, a rejected password,
and a one-time-code challenge. The example uses the
[Unstyled client helper](../../packages/client/README.md) and plain CSS.

Fieldwork presents Keycloak’s sign-in, registration, recovery, and one-time-code
steps as dedicated pages. Registration groups the fields Keycloak supplies
into two stages within one form.

The demo app starts sign-in and shows who signed in. Fieldwork provides the
login UI. The example shares local Docker services with the contributor
stack and builds its own login UI.

## Try it

You need Docker with Compose 2.24.4 or later. From the repository root, run:

```bash
docker compose -f examples/react-login/compose.yml up --build --wait
```

The first build takes a few minutes. If another Unstyled stack is running, see
[how to switch stacks](#troubleshooting).

1. Open the [demo app](http://localhost:4000) and choose **Sign in**.
2. Keycloak opens **Fieldwork**, the React login UI at `localhost:3000/login`.
   Expand **Demo sign-in credentials** and choose **Fill demo credentials**,
   then select **Sign In**. You can also copy either value separately.
3. The demo app shows your email when sign-in succeeds. Choose **Sign out** to
   run the flow again.

To inspect the auth UI on its own, [open Fieldwork directly](http://localhost:3000/login).
This route starts a demo authorization request and finishes on the
[Fieldwork callback page](public/fieldwork-complete.html), headed **End of the
Fieldwork sign-in demo**. Try an incorrect password to see the inline error and
where Fieldwork puts focus.

## What the login client handles

The core integration in [`useLoginFlow.ts`](src/useLoginFlow.ts) starts the
client, subscribes to the current Keycloak step, and passes the form’s submit
event back to the client. Here’s that wiring on its own.

```tsx
import { useEffect, useSyncExternalStore, type FormEvent } from "react";
import { createLoginClient } from "@sofired/unstyled-keycloak-client";

const login = createLoginClient();

function useLogin() {
  const state = useSyncExternalStore(login.subscribe, login.getState);
  useEffect(() => void login.start(), []);

  function submit(event: FormEvent<HTMLFormElement>) {
    if (state.page) void login.submit(state.page, event);
  }

  return { state, submit };
}
```

1. [`Step.tsx`](src/Step.tsx) reads `state.page` and maps
   `page.form.fields` to inputs, selects, and checkboxes using
   [`Field.tsx`](src/Field.tsx). It renders `state.actions` as buttons and
   shows Keycloak’s messages and errors. The same renderer handles a rejected
   password, a one-time-code challenge, and a password update. When Keycloak
   offers multiple authenticators, its choices populate the select.
   [`stepPresentation.ts`](src/fieldwork/stepPresentation.ts) contains those
   display choices, including Fieldwork’s error wording. Headings, buttons,
   fields and the password recovery link show the text Keycloak sends, in the
   page’s language. See [Fieldwork’s own wording](#fieldworks-own-wording)
   for the rest.
2. React arranges those controls in a native form. Registration puts them in
   two [panels](#customize-the-registration-layout).
   [`LoginContent.tsx`](src/LoginContent.tsx) shows the step’s links and
   offers Retry when the client provides it.
3. The form passes the submit event to `login.submit(page, event)`. The
   client reads the fields and the pressed button, submits to Keycloak, and
   handles the next step or redirect.

See the [client reference](../../packages/client/README.md#reference) for
the rest of the API.

## Fieldwork’s own wording

Keycloak’s text covers its own pages: each page’s title, its fields and
buttons, and the names of the button that shows and hides a password. Fieldwork
writes the text for what it adds, in English only. It includes:

- progress and Retry
- the headings and notices for a sent reset email, an interrupted reset, an
  ended session, a finished sign-in, and a step it can’t show
- the client library’s message when a request fails
- the two registration stages, their **Required** markers, and the buttons
  that move between them
- the **Sign up** and **Back to sign in** links in the header, and
  **Sign in with** before a provider’s name
- help for the one-time code, the reset email, and mistyped passwords
- the demo guide

It also rewords two Keycloak errors on purpose: a wrong one-time code, and a
wrong email or password in a realm that signs in with email.
[`stepPresentation.ts`](src/fieldwork/stepPresentation.ts) matches the page and
the message’s `key`. To word a title or label your own way, match `page` and its
`titleKey` or `labelKey`
([contract](../../docs/contracts/json-login-v1.md#message-keys-for-labels-and-titles)).

If your realm offers other languages, translate this wording too. Until then,
Fieldwork marks its own headings, notices and controls as English
([`english.ts`](src/fieldwork/english.ts)). The exceptions are its
wording for errors in a form, the one-time-code help and the “Authenticator”
labels.

## Customize the registration layout

In Fieldwork, choose **Sign up**, fill in **Profile**, and choose
**Continue to password**. [`RegistrationFields.tsx`](src/fieldwork/RegistrationFields.tsx)
groups the controls that Keycloak supplied and shows one group at a time
inside the same form. The controls keep their contract field names.
**Register** submits both groups together for Keycloak to validate.
This is where you can experiment with regrouping fields or changing the
layout in React.

**Back to profile** and the browser’s Back and Forward buttons preserve
entries while moving between the panels. Refresh clears unsent entries and
starts at Profile. If the passwords differ, Fieldwork focuses the
confirmation and keeps both entries. If the realm supplies only one group of
fields, Fieldwork shows them together.

## Local demo behavior

[`Fieldwork.tsx`](src/fieldwork/Fieldwork.tsx) lays out the branded pages.
[`SignInActions.tsx`](src/fieldwork/SignInActions.tsx) shows the sign-in
status, recovery link, and demo guide. [`DemoGuide.tsx`](src/fieldwork/DemoGuide.tsx) and
[`useDemoCredentials.ts`](src/fieldwork/useDemoCredentials.ts) provide
the demo account’s copy and fill controls. [`demoAuth.ts`](src/fieldwork/demoAuth.ts)
starts an authorization request when you open Fieldwork directly.

To try recovery, choose **Forgot Password?**, enter your email, and select
**Submit**. On **Check your email**, open the message in
[Mailpit](http://localhost:8025). Refresh reopens the password-change form
with blank password fields while the recovery session is active in the
browser that opened the link. Choose **Submit** and look for
**Your account has been updated**. If the session has ended, request a new
reset link or start a fresh sign-in.

**Back to sign in** returns from registration, the reset request form, or a
one-time-code challenge using the same authorization request. Returning from
an emailed reset starts a fresh request. Browser Back and Forward can revisit
steps while a request is active. After completion, earlier entries for the
same request show **Sign-in complete**. If a session expires, follow the
available restart link or start again from the app that opened sign-in.
[`authHistory.ts`](src/authHistory.ts) tracks completed attempts and hands
the email into recovery. [`useDemoRecovery.ts`](src/fieldwork/useDemoRecovery.ts)
handles the demo’s reset confirmation and password-change refresh.

## Its look

[`controls.css`](src/controls.css) styles the form controls.
[`fieldwork.css`](src/fieldwork/fieldwork.css) sets the Fieldwork palette,
page layout, and registration layout.

## What it leaves out

- **Advanced steps.** WebAuthn and passkeys, X.509, the SAML POST hand-off,
  front-channel logout, and OTP setup and reset. The example shows how to
  restart from the originating app. The fixture SPA handles more steps. See
  [What to take from it](../../e2e/fixtures/login-ui/README.md#what-to-take-from-it-and-what-not-to).
- **Every field type.** The renderer shows native inputs, selects, and
  checkboxes. It shows the unsupported-step message for radio groups and
  textareas.

## Develop locally

From the repository root, stop the example and keep its database:

```bash
docker compose -f examples/react-login/compose.yml down
```

After changing the example or client helper, rerun the command in
[Try it](#try-it) to rebuild the example.

For hot reload instead, `npm run dev --workspace @sofired/unstyled-react-login-example`
runs the Vite dev server (build the client first, with
`npm run build --workspace @sofired/unstyled-keycloak-client`). The client's
[Run it locally](../../packages/client/README.md#run-it-locally) shows how to
point the edge at it. The edge passes the browser's `Host` header on, and Vite
accepts `localhost`; to browse the stack under another hostname, add it to
`server.allowedHosts` in `vite.config.ts`.

The [browser tests](../../e2e/react-login.browser.spec.ts) cover password
sign-in, wrong-password recovery, network Retry, expired sessions,
registration across both panels, emailed reset, one-time codes, and signing
in from the demo app. Use the React example setup under
[End-to-end tests](../../docs/development/testing.md#end-to-end-tests) to run the spec
against Fieldwork.

## Troubleshooting

By default the example uses a separate Compose project from the contributor stack, with
the same ports and local network range. If the contributor stack is already
running, stop it from the repository root before starting the example. This
keeps its database:

```bash
COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml docker compose down
```

The example uses ports `3000` (Fieldwork and Keycloak's public routes), `4000`
(demo app), `8025` (Mailpit), and `8080` (direct local Keycloak access).
If you see a plain login form or “The client helper is not built,” check which
stack is serving port `3000`. The
[contributor stack](../../docs/development/testing.md#run-the-contributor-stack) serves the E2E test UI there.

Keycloak imports [the demo realm](fieldwork-demo-realm.json) only if the
database does not already contain it. If you edit that file and can discard
the example's local database, run
`docker compose -f examples/react-login/compose.yml down --volumes` and then
start the example again. This deletes all accounts and settings in the
example's database.

## In your own project

Start with [the client and form wiring above](#what-the-login-client-handles).
Your relying application starts the authorization request. Your login UI reads
the state, renders the form, and passes its submit event to the client. Get the
client from the [install guide](../../packages/client/README.md#install).

Fieldwork’s [React entry point](src/main.tsx) additionally lets you open the
demo by visiting `/login` directly. Its demo guide, direct-entry callback,
and demo reset confirmation are specific to this example.

Serve the build on Keycloak's origin: the page must be same-origin with
Keycloak for its cookies. Its path is the realm's login UI URL
([Hosting checklist](../../packages/client/README.md#hosting-checklist)).
