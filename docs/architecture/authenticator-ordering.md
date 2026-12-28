# Authenticator ordering semantics

The JSON login contract does **not** normalize authenticator order.

Instead, the provider preserves the authenticator ordering that Keycloak
exposes for the current authentication state. In practice, that means
clients may encounter OTP before recovery codes in one session and recovery
codes before OTP in another, depending on enrollment state and how Keycloak
constructs the available selections.

## Contract rule

- The payload's top-level `options` array, and the `options` of the form's
  `authenticationExecution` field, preserve Keycloak's runtime order.
- The provider does not sort or normalize authenticator options.
- Clients must not assume a fixed ordinal such as "OTP is always first".

## Client guidance

When handling `select-authenticator` pages:

1. Treat `options` as the authoritative set of currently available authenticators.
2. Choose an option by its metadata (`executionId`, `displayName`, `helpText`) rather than by position.
3. Be prepared for either OTP-first or recovery-first ordering.

## Why this remains dynamic

Normalizing authenticator order in the provider would hide Keycloak's
actual runtime state and create a second, competing ordering policy. The current
contract intentionally preserves Keycloak's ordering so headless clients can
follow the same flow that Keycloak is presenting.
