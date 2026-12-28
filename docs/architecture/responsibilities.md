# What Unstyled owns

Unstyled is the `login-json` provider and two JAX-RS filters. They ship together
in one JAR per supported Keycloak minor, which runs inside Keycloak. This page
says which jobs are Unstyled's, which belong to Keycloak or your deployment, and
what the design depends on in Keycloak.

## The boundary

Unstyled owns the part that makes Keycloak's responses work for the login SPA:

| Job | Where it runs |
| --- | --- |
| The contract pages ([`json-login-v1`](../contracts/json-login-v1.md)) | the provider |
| The browser hand-off: a `303` to the SPA, `?flow=<path>` | the provider |
| The hand-off for mailed action-token links | the request filter, before Keycloak reads the token |
| `{"redirect"}` and `{"formPost"}` in place of a login's last step, for JSON clients | the response filter, on `/realms/*` only |

It makes six guarantees about that work. The
[threat model](threat-model.md) states each one, with its tests and its limits.

The login SPA is yours. Checking `flow` and `actionUrl`, fetching as JSON,
following `{"redirect"}` and submitting `{"formPost"}` are specified in the
[contract](../contracts/json-login-v1.md) and the
[integrator guide](../integrator-guide.md). The optional
[client helper](../../packages/client/README.md) implements them in your SPA.
Unstyled adds no server-side check of the SPA.

Everything else belongs to Keycloak or your deployment, and Unstyled adds no
checks or tests for it. [What Keycloak and your edge
own](../production.md#what-keycloak-and-your-edge-own) lists those duties, each
with the page of Keycloak's documentation that covers it. Two are easy to assume
are covered:

- **Rejecting a wrong `Host` is your edge's job.** Keycloak builds URLs from its
  configured hostname and doesn't reject a mismatched `Host`.
- **Action-token single use is Keycloak's.** A reset link is spent when the new
  password is set, not when it is fetched. The hand-off keeps a scanner that
  only follows the link from reaching Keycloak; it does not spend the link.

## Where the SPA is hosted

Your edge routes the path of each realm's SPA URL, such as `/login`, to the SPA
on Keycloak's origin. The auth-session cookies need the same origin, so a SPA on
another origin is not supported. The development and e2e stacks do this with a
small nginx (`e2e/edge/nginx.conf`).

## Turning it off

Set the realm's login theme to something other than `unstyled`. The provider and
the filters act only where the login theme sets `unstyledJson=true`, as
`unstyled` does: the client's `login_theme`, else the realm's, else the server
default. The action-token filter judges by the realm. There is no other switch,
and once it is off your SPA cannot sign anyone in to that realm.

## What the design depends on in Keycloak

The filters use Keycloak behaviour that its documentation does not promise to
extensions, so a Keycloak release can change it. Each provider module is
compiled and tested against its own Keycloak minor, a weekly run tests the
newest release, and guarantee 5 limits the damage: a failing filter leaves
Keycloak's response as it was.

- **Registration.** A class annotated `@Provider` in a JAR in `providers/` is
  registered as a JAX-RS filter, under `start-dev` and after `kc.sh build`.
- **The session.** The filters get Keycloak's session through
  `KeycloakSessionUtil`. On some requests, such as a SAML request to
  `/protocol/saml`, it is available on the way in but not on the way out, so the
  response filter keeps the one it saw on the way in. A response with no session
  at all, such as an early error, is left as Keycloak sent it.
- **`Cache-Control`.** Keycloak sets its own on the session's response, outside
  the JAX-RS headers, so the filter replaces it there to send a single line.
- **The `form_post` page** reaches the filter as a `String`. Anything else is
  left as Keycloak sent it, with a warning in the log when the login theme opts
  in.

## Accepted risks

- **A realm admin can choose any same-origin path for the SPA URL** outside
  Keycloak's own (`/realms/`, `/admin/`, `/resources/`, `/.well-known/`). The
  hand-off passes a path, never an origin, so a browser cannot be sent to
  another origin.
- **A filter runs on every response**, `/token` included, so a defect in one
  could affect any endpoint. Guarantee 5 covers this, and the filters act only
  where the login theme opts in.
