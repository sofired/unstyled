# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers learning to build their own Keycloak login UI with the Unstyled provider and its client helper. The working sign-in flow lets them try the integration before adapting the example to their own project.

## Product Purpose

Show how a React app can present Keycloak steps in its own design using the Unstyled login client. A developer should be able to trace a step from client state to rendered fields, actions, links, and messages, then see how the form is submitted and what happens next.

## Operating Context

The React and Vite example lives in `examples/react-login/`. Docker Compose serves the authentication screens at `/login` on the same origin as Keycloak. A direct visit starts the demo authorization request. Keycloak hands the browser back with a flow in progress, and Fieldwork renders the current step as a page.

## Capabilities and Constraints

- Render form-driven steps from Keycloak’s contract. Password sign-in, one-time codes, and password updates use the same rendering path.
- Keep submission, flow state, and navigation in the client helper. Show Keycloak messages and errors where they apply, and offer Retry when the client provides it.
- Keep Fieldwork focused on authentication, with no router or state library. Registration arranges the Keycloak fields into stages within one form.
- Keep the example focused on form-driven steps and its small set of field types. The fixture SPA demonstrates passkeys, X.509, SAML POST, and front-channel logout.

## Evidence on Hand

- `README.md` documents the integration, local setup, and example boundaries.
- `../../e2e/react-login.browser.spec.ts` exercises password sign-in, a wrong password, registration across both panels and recovery from a validation error, resuming an emailed password reset, a one-time code chosen from another authenticator, and signing in from the demo app.

## Product Principles

- Make the client integration easy to follow and adapt.
- Let the Keycloak step contract drive the interface.
- Keep presentation easy to change independently of login behavior.

## Accessibility & Inclusion

Preserve programmatic field labels, field error associations, and announcements for status changes and errors.
