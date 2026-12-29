# JSON login contract v1

Status: active  
Contract identifier: `json-login-v1`

This document defines the current stable JSON payload contract emitted by
`keycloak/providers/login-json` when a caller explicitly requests
`Accept: application/json`.

It is the contract for the **provider payloads emitted by Keycloak**. The only
other shapes a JSON client sees are the two terminal-step translations the
filters in the provider JAR make, described under
[Terminal-step translations](#terminal-step-translations).

**Building a SPA?** Start at [SPA hand-off](#spa-hand-off), then
[URLs a SPA acts on](#urls-a-spa-acts-on), the one statement of the checks a
SPA makes before it follows or posts to a URL. The
[integrator guide](../integrator-guide.md) says how the pieces fit.

- [Versioning and compatibility](#versioning-and-compatibility)
- [Common response envelope](#common-response-envelope),
  [messages and errors](#messages-and-errors),
  [message keys for labels and titles](#message-keys-for-labels-and-titles) and
  [shared nested shapes](#shared-nested-shapes)
- [Locale](#locale): the language Keycloak picks, and the `locale` block
- [Supported page aliases](#supported-page-aliases-with-bespoke-schemas) and
  [page coverage](#page-coverage)
- [SPA hand-off](#spa-hand-off), [URLs a SPA acts on](#urls-a-spa-acts-on),
  [email action-token links](#email-action-token-links) and
  [Keycloak's error responses](#keycloaks-error-responses)
- [Page fallback](#page-fallback) and
  [terminal-step translations](#terminal-step-translations)
- [Page-specific field details](#page-specific-field-details)
- [Machine-readable schema](#machine-readable-schema)

## Versioning and compatibility

`json-login-v1` is the compatibility surface for the current provider payloads.
It is defined by:

- this document
- `packages/contract/schema/json-login-v1.schema.json`
- the tagged repo or release that contains both

Every provider payload carries `"contractVersion": "json-login-v1"`, so a client
can detect at runtime that an upgrade changed the contract instead of pinning
to a repo tag. It is the only version signal: no response carries a version or
marker header. The schema leaves the field optional, and a payload without it
is `json-login-v1`.

The version names the contract's major version only. Additive changes keep
`json-login-v1`; a breaking change ships as a new identifier, such as
`json-login-v2`.

### Unknown contract versions

A consumer keeps a list of the contract versions it supports. When a payload's
`contractVersion` is not on that list, the consumer:

1. does not interpret the payload: it renders no form or messages from
   it, submits nothing and follows no `redirect` or `formPost` in it;
2. if the payload has a `browserUrl`, sends the top-level browser there, after
   the same check as any other `browserUrl` (see [URLs a SPA acts on](#urls-a-spa-acts-on)), so Keycloak
   renders the step as HTML;
3. otherwise shows an error that names the unsupported version.

A missing `contractVersion` is treated as `json-login-v1`. The terminal-step
shapes the filters produce (`redirect`, `formPost`) do not carry the field; see
[Terminal-step translations](#terminal-step-translations). The client helper
(`packages/client`) implements this rule, and so does the e2e fixture's raw
contract page (`e2e/fixtures/login-ui/raw.js`), by hand.

Compatibility rules for `json-login-v1`:

- **Allowed without a version bump**
  - adding new optional top-level fields
  - adding new optional nested fields
  - adding new page aliases that do not change existing aliases
- **Requires a new contract version**
  - removing a documented field
  - renaming a documented field
  - changing the meaning or type of a documented field
  - making an optional documented field required
  - changing a page alias's required form fields incompatibly

Consumers should ignore unknown fields so additive `v1` changes remain
backward-compatible.

## Common response envelope

Every successfully rendered `json-login-v1` provider payload includes the following common envelope:

The provider also has an internal 5xx fallback for render failures. That emergency error body is **not** part of the `json-login-v1` contract and may omit the normal envelope fields.

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `page` | yes | `string` | Stable page alias, not the raw Keycloak enum. |
| `contractVersion` | no | `"json-login-v1"` | Always emitted; optional in the schema. See [Unknown contract versions](#unknown-contract-versions). |
| `handoff` | yes | `"spa" \| "browser"` | Whether a login SPA can complete this step. See [SPA hand-off](#spa-hand-off). |
| `browserUrl` | no | `string` | For `handoff: "browser"`: absolute URL that re-renders this step as Keycloak HTML on GET. Omitted when no safe re-render URL exists. |
| `actionUrl` | no | `string` | Absolute form/action target when Keycloak exposes one. Omitted when null. |
| `title` | no | `string` | The page's heading, as Keycloak's own page words it. It can contain HTML: [show it as text or sanitize it](#titles-can-contain-html). Every `handoff: "spa"` page has one, except `unavailable` and an `info` page with neither a header nor a message. An `info` page's title is the header Keycloak set, or without one [the text of its messages](#when-the-title-is-the-message). |
| `titleKey`, `titleArgs` | no | `string`, array | The title's message key and arguments. See [Message keys for labels and titles](#message-keys-for-labels-and-titles). |
| `titleFromMessages` | no | `boolean` | `true` on an `info` page whose title is the text of its `messages`; otherwise omitted. Use it to avoid showing the same text twice: see [When the title is the message](#when-the-title-is-the-message). |
| `messages` | yes | `PageMessage[]` | The page's general messages, each with its type; `[]` when there are none. See [Messages and errors](#messages-and-errors). |
| `fieldErrors` | yes | `Record<string, Message[]>` | Errors by the name of a visible field in `form.fields`; `{}` when there are none. See [Messages and errors](#messages-and-errors). |
| `execution` | no | `string` | Current authentication execution. Omitted when not available. On a required action's page it is the action's id, for example `webauthn-register-passwordless`. |
| `detachedAuthSession` | yes | `boolean` | `true` when the request is using a detached auth-session; otherwise `false`. |
| `accessCode` | no | `string` | Access code when Keycloak includes one. |
| `realm` | no | `string` | Realm name. |
| `clientId` | no | `string` | Client identifier. |
| `locale` | no | object | The page's language and the realm's supported locales, when the realm has internationalization enabled. See [Locale](#locale). |

## Messages and errors

A page's messages are in `messages` and `fieldErrors`. Each one appears once, so
a SPA can show `messages` above the form and `fieldErrors[name]` beside each
field without comparing them. On a page with `titleFromMessages: true`, the
title repeats the text of `messages`, and a SPA can
[show that text once or twice](#when-the-title-is-the-message).

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `text` | yes | `string` | The message in the page's language. Show it as plain text. |
| `key` | no | `string` | Keycloak's message key, such as `invalidUserMessage`. |
| `args` | no | `(string \| number \| boolean \| null)[]` | The values Keycloak put in the text, by position: `args[0]` is Keycloak's `{0}`. |
| `type` | in `messages` | `"error" \| "warning" \| "info" \| "success"` | An entry in `fieldErrors` has none: it is always an error. |

A registration with two invalid fields:

```json
{
  "messages": [],
  "fieldErrors": {
    "email": [{ "text": "Invalid email address.", "key": "invalidEmailMessage" }],
    "password": [{ "text": "Invalid password: minimum length 8.", "key": "invalidPasswordMinLengthMessage", "args": [8] }]
  }
}
```

**Where a message goes.** An error on a visible field in `form.fields` is in
`fieldErrors`, under that field's name. Every other message is in `messages`,
including an error on a field that is hidden or not in the form. In four places
the payload uses a different name than the one Keycloak reports the error under:

- The login page with a password field: `username` errors are under `password`.
  Keycloak reports an unknown username or a locked account under `username` and
  a wrong password under `password`, which would tell a caller which accounts
  exist. A login page that asks only for the username keeps `username`.
- The one-time code page: `totp` errors are under `otp`.
- The update-password page: `password` errors are under `password-new`.
- Registration with the email as the username: `username` errors are under
  `email`. When `email` has an error of its own, they are left out, because
  Keycloak checks the same value twice.

**Writing your own text.** Match on `key`, never on `text`, which changes with
the language and the realm's message overrides. Keys belong to Keycloak and can
change between its versions, so show `text` for a key you don't know or a
message without one. A message has no `key` when its text did not come from
Keycloak's messages, or when the text uses a value that is not a string, a
number or a boolean.

`key` and `args` say no more than `text` does:

- An argument the text does not use is `null`, and `args` is left out when the
  text uses none.
- Keycloak words a locked account like a wrong password or code, so that a
  caller can't tell which accounts exist. The payload then has the ordinary
  error's key (`invalidUserMessage` or `invalidTotpMessage`). A realm that gives
  the locked message its own text gets that message's own key.

## Message keys for labels and titles

A label, title or instruction that is one Keycloak message has that message's
key beside it, in a field with the same name and `Key` at the end. When the
text uses arguments, they are in a third field that ends in `Args`:

```json
{
  "page": "oauth-grant",
  "title": "Zugang zu Fieldwork gewähren",
  "titleKey": "oauthGrantTitle",
  "titleArgs": ["Fieldwork"],
  "form": { "submitLabel": "Ja", "submitLabelKey": "doYes" }
}
```

A SPA that shows Keycloak's texts can ignore the keys. One that writes its own
matches on them, under the same rules as a message's `key` and `args`
([Messages and errors](#messages-and-errors)): keys can change between Keycloak
versions, so show the text for a key you don't know, and `args` say no more
than the text does.

**A key names the text, not the page or what the button does.** Several pages
use `doSubmit`, and `doLogIn` is both a button and a title. To word one page
differently, match on `page` (and `pageId` where the alias covers several) as
well as the key.

| Where | Texts with a key |
| --- | --- |
| The page | `title`, `instruction`, `finalConfirmation` |
| `form` | `submitLabel` |
| `form.fields[]` | `label`, `showLabel`, `hideLabel`, `placeholder`, `helpTextBefore`, `helpTextAfter`, and each option's `label` |
| `secondaryActions[]`, `links[]` | `label` |
| `terms` | `title`, `text` |
| `groups[]` | `displayHeader`, `displayDescription` |
| `scopes[]` | `consentScreenText` |
| `authenticators[]` | `label` |
| `options[]` on `select-authenticator` | `label`, `description` |
| `requiredActions`, `consequences` | Each entry: `requiredActionsKeys` and `consequencesKeys` hold the keys in the same order, with `null` for an entry without one. They have no arguments. |

**A text has no key when it is not one message:**

- text an administrator typed in place of a message, such as a user-profile
  attribute's display name `Team` (`${team}` is a message, and has a key);
- a name, such as an OTP device's label;
- a link that joins several messages, such as `resend`.

### When the title is the message

Keycloak gives some `info` pages a header, such as "Account updated" for the
message "Your account has been updated." Its own page shows the header as the
heading, with the message below it.

Other `info` pages have a message but no header. Keycloak's own page then shows
the message twice: as the heading, and again as the text below it. After a user
deletes their account, for example, both say "User deleted successfully".

For a page without a header, the provider sends the text of `messages` as the
`title` too, and sets `titleFromMessages: true`:

```json
{
  "page": "info",
  "title": "User deleted successfully",
  "titleKey": "userDeletedSuccessfully",
  "titleFromMessages": true,
  "messages": [
    { "type": "info", "text": "User deleted successfully", "key": "userDeletedSuccessfully" }
  ]
}
```

Whether to show the text twice is up to your SPA:

- **Once:** when `titleFromMessages` is `true`, show the `title` and skip
  `messages`. You don't need to compare the texts yourself.
- **Twice, as Keycloak does:** ignore the flag. Show `title` as the heading and
  `messages` below it, as on any other page.

Either way, show the rest of the page, such as `requiredActions` and `links`, as
usual. On Keycloak's own page, the required actions come after the message.

When there are several messages, the title is their texts joined by a space, and
has no `titleKey`.

### Titles can contain HTML

Any title may contain HTML from a realm's message overrides, or values a user
typed, such as the label of a credential they are deleting. The provider doesn't
escape or remove it. Show a title as text, or sanitize it before rendering it as
HTML: unsanitized markup could run script on the page where people type their
passwords. The same goes for the payload's other texts, such as `instruction`
and `credentialLabel`, and for the values in `titleArgs`.

## Shared nested shapes

### `form`

Common form-bearing pages expose:

| Field | Required | Type |
| --- | --- | --- |
| `method` | yes | `"POST"`, or `"GET"` for device-code entry: send the fields in the query of a GET to `actionUrl` |
| `submitLabel` | yes | `string`, with [`submitLabelKey`](#message-keys-for-labels-and-titles) |
| `fields` | yes | `Field[]` |
| `submitName` | no | `string` — when present, submit `submitName=submitValue` with the primary button (consent uses `accept=Yes`) |
| `submitValue` | no | `string` |

Extra submit options (consent "No", app-initiated-action "Cancel", "Try Another
Way") are listed in a page-level `secondaryActions` array; submitting one sends
`name=value` along with the form fields. Every entry has these four fields, and
the schema requires them. An entry can also have a
[`labelKey`](#message-keys-for-labels-and-titles).

| Field | Type | Notes |
| --- | --- | --- |
| `name` | `string` | Non-empty. The button's identifier; match on it. |
| `type` | `"submit"` | Always `submit`. |
| `label` | `string` | Keycloak's message for the button. |
| `value` | `string` | Sent as the value of `name`. |

Every `label`, `submitLabel` and secondary-action `label` is Keycloak's message
in the page's [locale](#locale). It matches Keycloak's own page wording and a realm can
change it with message overrides. To tell what a field or button does, match on
`page`, field `name`, `submitName` and secondary-action `name`, never on label
text or its key.

### `Field`

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `name` | yes | `string` | Stable field identifier submitted back to Keycloak. |
| `type` | yes | `string` | UI/input hint such as `text`, `password`, `hidden`, `checkbox` or `select`. `hidden` fields must be submitted with their `value` unchanged. |
| `label` | yes, except `hidden` | `string` | Human-readable label, with a [`labelKey`](#message-keys-for-labels-and-titles) when it is a Keycloak message. The sign-in pages' and password reset's `username` is "Username", "Email" or "Username or email", whichever the realm's email settings accept. A `hidden` field carries none: it is never shown, only submitted with its `value`. |
| `required` | yes | `boolean` | Whether the caller must supply a value. |
| `autocomplete` | no | `string \| null` | Browser/autofill hint when applicable. |
| `value` | no | `string` | Only present for non-blank preserved values. Sensitive fields are redacted. For a `checkbox`, the value submitted when checked. |
| `checked` | no | `boolean` | Initial state of a `checkbox`. |
| `readOnly` | no | `boolean` | Display only. Show the value but leave the field out of the submission, as Keycloak's own page does (it renders the input disabled). |
| `multivalued` | no | `boolean` | The field takes several values: submit each one under `name`. |
| `values` | no | `string[]` | Current values of a `multivalued` field. |
| `options` | no | `{ value, label }[]` | Choices for `select`, `multiselect`, `radio` and `checkboxes` fields; `label` is resolved display text. |
| `group` | no | `string` | Name of the page-level group the field belongs to (see [User profile](#user-profile)). |
| `placeholder`, `helpTextBefore`, `helpTextAfter` | no | `string` | Resolved display text around the input. |
| `showLabel`, `hideLabel` | no | `string` | On password fields: the labels of a button that shows what the user typed, and hides it again. |
| `constraints` | no | object | HTML-style input constraints: `pattern`, `minLength`, `maxLength`, `min`, `max`, `step`, `size`, `cols`, `rows`. Hints only: Keycloak validates on submit. |
| `validators` | no | object | The realm's configured validators for the attribute (name → configuration), as Keycloak exposes them. Informational; Keycloak's bookkeeping validators are left out. |

### `formData`

Some pages include sanitized `formData` after a validation failure. Sensitive
values such as passwords and credential identifiers are intentionally omitted.

### `attributes`

Generic compatibility pages may expose a sanitized subset of simple Keycloak
attributes. The currently documented keys are:

- `usernameHidden`
- `registrationDisabled`
- `loginHint`
- `selectedCredential`
- `attemptedUsername`

### `socialProviders`

Login pages may include:

| Field | Required | Type |
| --- | --- | --- |
| `alias` | yes | `string` |
| `providerId` | yes | `string` |
| `displayName` | yes | `string` |
| `loginUrl` | yes | `string` |
| `iconClasses` | yes | `string \| null` |

`iconClasses` is always included for each social provider and will be `null`
when no icon class is configured.

## Locale

Keycloak picks the language of each page, and every text in the payload
(titles, labels, messages, field errors, link labels) is in it. Unstyled reads Keycloak's
choice and does not change it.

### How Keycloak picks the language

A realm without internationalization renders every page in English. With it
enabled, Keycloak 26.6, 26.7 and 26.8 take the first of these that names one
of the realm's supported locales:

1. `kc_locale`, the user's pick from a language menu. Keycloak reads it from
   its login-actions URLs, such as each `supported[].url` below, keeps it for
   the rest of the sign-in and sets the `KEYCLOAK_LOCALE` cookie. On the
   authorization endpoint it reads it only for registration.
2. The user's `locale` attribute, once the flow knows the user.
3. `ui_locales` on the authorization request.
4. The `KEYCLOAK_LOCALE` cookie.
5. `Accept-Language`.
6. The realm's default locale, else English.

Keycloak's [User locale
selection](https://www.keycloak.org/docs/latest/server_admin/index.html#_user_locale_selection)
describes the same order and how a sign-in updates the user's locale. The edge
in front of Keycloak must pass `Accept-Language` and the `KEYCLOAK_LOCALE`
cookie through ([What Keycloak and your edge
own](../production.md#what-keycloak-and-your-edge-own)).

### The `locale` block

When the realm has internationalization enabled, every page carries `locale`;
without it there is no block. It holds what Keycloak's own language menu shows,
and nothing about a locale the realm has not enabled.

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `current` | yes | `string` | BCP 47 tag of the page's language, for example `de` or `pt-BR`. Set it as the document's `lang`. |
| `rtl` | yes | `boolean` | Whether `current` is written right to left. Set `dir` from it. |
| `supported` | yes | `{ languageTag, label, url? }[]` | The realm's supported locales, ordered by label. `label` is the locale's name in the page's language (the theme's `locale_<tag>` message, else the tag), as plain text. |

`current` is in Keycloak's canonical form (`pt-BR`), while each `languageTag`
is spelled as the realm lists it, so a realm that lists `pt-br` gives
`current: "pt-BR"`. Compare the two ignoring case. `current` can also be
outside `supported`: with no realm default and no other match, Keycloak falls
back to `en` even when the realm does not list it, and a default locale the
realm does not list is used as it is.

`url` is Keycloak's language-menu link: the current step with `kc_locale` set
to that entry's tag. To switch language, check it like an `actionUrl`
(same origin, under [the realms path](#urls-a-spa-acts-on)), fetch it with
`Accept: application/json` and render the response as the step. Keycloak
answers with the same step in the new language and sets `KEYCLOAK_LOCALE`, so
the following steps keep it. The entry for `current` has a `url` too: fetching
it renders the same step again, and records that language as the user's pick
for the rest of the sign-in.

`url` is left out where the language can't be switched from the page, which is
not an error:

- where no GET re-renders the page: the result pages (`info`, `error`,
  `expired`, `code`, `frontchannel-logout`) and `saml-post-form`;
- on the pages of an email action link (password reset, email verification,
  update email, execute actions): from the action-token request on, Keycloak
  copies the link's token into its menu links, as `key` or `token`, and a
  payload never repeats an action token. A link with either parameter is left
  out on any page.

The `unavailable` page keeps the block of the page it replaces.

### Asking for a language

Keycloak ignores `kc_locale` on a sign-in's authorization request, so adding it
to the start URL does nothing. To start in a language, send `ui_locales`; to
change it during the sign-in, fetch a `supported[].url`.

Send `ui_locales` only to force a language, never as a default. It beats the
`KEYCLOAK_LOCALE` cookie, so it overrides the language the browser last
picked, and it gives way to the user's `locale` attribute once the flow knows
the user. Without it, the cookie and `Accept-Language` already carry the
browser's preference.

## Supported page aliases with bespoke schemas

These aliases have page-specific guarantees in `json-login-v1`.

| Page alias | Backing Keycloak pages/templates | Required page-specific fields | Optional page-specific fields | Notes |
| --- | --- | --- | --- | --- |
| `login` | `LOGIN`, `LOGIN_USERNAME`, `LOGIN_PASSWORD` | `capabilities`, `form` | `socialProviders`, `links`, `passkey` | `form.fields` contains username, password, or both depending on the backing page. `passkey` appears when the realm offers passkeys; see [Passkeys on the sign-in page](#passkeys-on-the-sign-in-page). `links` carries `register` and `reset-credentials`; see [Links](#links). |
| `register` | `REGISTER` | `form`, `capabilities` | `formData`, `groups`, `terms` | The realm's user-profile attributes as fields (see [User profile](#user-profile)), with `password` and `password-confirm` just after `username` (after `email` when the email is the username) when the realm asks for a password, and a required `termsAccepted` checkbox with `terms` when the realm requires accepting terms. A realm that requires reCAPTCHA reports `handoff: "browser"`: the SPA cannot run Keycloak's widget. |
| `reset-password` | `LOGIN_RESET_PASSWORD` | `form` | `formData` | Username may be prefilled from attempted username or submitted form data. |
| `otp` | `LOGIN_TOTP`, `LOGIN_CONFIG_TOTP`, `LOGIN_RESET_OTP` | `pageId`, `form` | `setup`, `credentialOptions`, `showTryAnotherWayLink`, `showUsername`, `showResetCredentials`, `attemptedUsername`, `secondaryActions` | Shared alias for the OTP challenge (`LOGIN_TOTP`), TOTP setup (`LOGIN_CONFIG_TOTP`) and OTP reset (`LOGIN_RESET_OTP`). `pageId` tells the three apart; `setup` is present only on setup. All three are `handoff: "spa"`; see [`otp` form fields](#otp-form-fields). |
| `webauthn` | `LOGIN_WEBAUTHN` | `form`, `webauthn` | `authenticators`, `shouldDisplayAuthenticators`, `links` | WebAuthn sign-in, for both the 2FA and the passwordless authenticator. `webauthn.ceremony` is `get`; see [WebAuthn](#webauthn). |
| `webauthn-register` | `webauthn-register.ftl` | `template`, `mode`, `form`, `webauthn` | `formData`, `attributes`, `secondaryActions` | WebAuthn registration, for both the `webauthn-register` and `webauthn-register-passwordless` required actions (Keycloak renders the same template; only the policy behind the options differs). `execution` tells them apart; see [WebAuthn](#webauthn). `mode` is always `register`; `webauthn.ceremony` is `create`. `secondaryActions` carries `cancel-aia` during an application-initiated action that is not a retry. See [WebAuthn](#webauthn). |
| `webauthn-error` | `ERROR_WEBAUTHN` | `form` | `secondaryActions` | A failed WebAuthn sign-in or registration. The form's submit retries the step; `secondaryActions` carries `cancel-aia` during an application-initiated action. See [WebAuthn](#webauthn). |
| `select-authenticator` | `LOGIN_SELECT_AUTHENTICATOR`, `select-authenticator.ftl`, `login-select-authenticator.ftl` | `form` | `showTryAnotherWayLink`, `showUsername`, `showResetCredentials`, `attemptedUsername`, `options` | The form's `authenticationExecution` select lists the choices (`value` is the execution id, `label` the resolved display name); `options` entries describe them in more detail. Reached from another page's `tryAnotherWay` secondary action. |
| `recovery-codes` | `LOGIN_RECOVERY_AUTHN_CODES_INPUT`, `login-recovery-authn-code-input.ftl` | `form` | `remainingCodeCount`, `showTryAnotherWayLink`, `secondaryActions` | `secondaryActions` carries `tryAnotherWay` when the user has another second factor. See [Recovery codes](#recovery-codes). |
| `recovery-codes-config` | `LOGIN_RECOVERY_AUTHN_CODES_CONFIG`, `login-recovery-authn-code-config.ftl` | `form`, `recoveryCodes` | `generatedAt`, `secondaryActions` | Recovery-code setup; see [Recovery codes](#recovery-codes). `handoff: "browser"` only when the render lacks the generated codes. |
| `update-password` | `LOGIN_UPDATE_PASSWORD` | `form` | `secondaryActions`, `resumeUrl` | Fields `password-new`, `password-confirm`, and a `logout-sessions` checkbox (checked). App-initiated actions add a `cancel-aia` secondary action. An email-linked password update can expose a same-origin GET `resumeUrl` for the active browser session. It carries neither the email token nor form submission values. |
| `oauth-grant` | `OAUTH_GRANT` | `form`, `scopes` | `client`, `secondaryActions` | Consent screen. `form` has a hidden `session_code` and `submitName`/`submitValue` `accept`/`Yes`; the `cancel` secondary action declines. `scopes[]` entries carry `consentScreenText` (resolved) and optional `dynamicScopeParameter`. `actionUrl` is the realm's consent endpoint (POST only). |
| `saml-post-form` | `SAML_POST_FORM`, `saml-post-form.ftl` | `samlPost` | `template` | `samlPost` = `{ url, binding: "POST", SAMLResponse?, SAMLRequest?, relayState? }`; submit a top-level POST to `url` with `SAMLResponse`/`SAMLRequest` and `RelayState`. `samlPost` is always present; it is `{}` when the page is `handoff: "browser"` (no ACS `url` or no SAML message). |
| `logout-confirm` | `LOGOUT_CONFIRM` | `form` | none | `form` has a hidden `session_code` and `submitName`/`submitValue` `confirmLogout`/`Log out`. `actionUrl` is the realm's logout-confirm endpoint (POST only). A browser GET of the realm's logout endpoint, `<realms path><realm>/protocol/openid-connect/logout` and no other path, is handed off with that request's path and query as the `flow`: Keycloak's confirmation page never shows. Replaying the GET only renders the confirmation again; the logout is the form's POST. Show the confirmation and let the user press the button: Keycloak asks so that a link on another site can't log a user out, so don't submit on load. A request with a valid `id_token_hint` has no confirmation. |
| `update-profile` | `LOGIN_UPDATE_PROFILE`, `UPDATE_EMAIL`, `IDP_REVIEW_USER_PROFILE` | `pageId`, `form` | `groups`, `secondaryActions` | The realm's user-profile attributes as fields; see [User profile](#user-profile). `pageId` tells the three apart. All three are `handoff: "spa"`. `IDP_REVIEW_USER_PROFILE` is the first broker login's review of the profile from an identity provider (also reached from `idp-link-confirm`'s "Review profile"); like Keycloak's template it offers no cancel. |
| `verify-email` | `LOGIN_VERIFY_EMAIL` | `pageId`, `links` | `email`, `instruction` | The address the verification mail went to, and a `resend` link. See [Links](#links). |
| `idp-link-confirm` | `LOGIN_IDP_LINK_CONFIRM` | `pageId`, `identityProvider`, `form` | `secondaryActions` | "Account already exists" during a brokered login. The form's button posts `submitAction=linkAccount`; the `submitAction=updateProfile` secondary action goes back to the brokered profile. See [Identity-provider linking](#identity-provider-linking). |
| `idp-link-override` | `LOGIN_IDP_LINK_CONFIRM_OVERRIDE` | `pageId`, `identityProvider`, `form`, `links` | none | "Broker link already exists": the form's button posts `submitAction=confirmOverride`, and a `restart` link starts the login again. Only in a first broker login flow that includes "Confirm override existing link". See [Identity-provider linking](#identity-provider-linking). |
| `idp-link-email` | `LOGIN_IDP_LINK_EMAIL` | `pageId`, `identityProvider`, `links` | `instruction` | Keycloak mailed the existing account a link to confirm the linking. `resend` and `continue` links. See [Identity-provider linking](#identity-provider-linking). |
| `device-verify-user-code` | `LOGIN_OAUTH2_DEVICE_VERIFY_USER_CODE` | `pageId`, `form` | | Device-code entry for the OAuth 2.0 device authorization grant; see [Device authorization grant](#device-authorization-grant). |
| `code` | `CODE` | `pageId`, `links` | `code`, `instruction` | The out-of-band code page: with the redirect URI `urn:ietf:wg:oauth:2.0:oob`, Keycloak shows the authorization code for the user to copy into their application. `code` is `{ success, code }` or `{ success: false, error }`. `links` is always empty: a terminal state. A result page, so never resumed (its URL carries the code). |
| `frontchannel-logout` | `FRONTCHANNEL_LOGOUT` | `pageId`, `frontChannelLogout`, `links` | `instruction` | The end of a logout: `frontChannelLogout` lists `{ name, url }` per client to log out. Load each `url` in a hidden iframe (the clients' own URLs, on their origins; check they are http(s)), then follow the `back-to-application` link, the post-logout redirect, as Keycloak's page does. With no link the page ends there. A result page, never resumed: its client list exists only in the request that ended the session. A browser navigation to the logout endpoint is handed to the SPA at `logout-confirm`, so the SPA sees this page when the user confirms. |
| `terms` | `terms.ftl` | `form`, `title`, `terms` | `template` | The Terms and Conditions required action. `terms` is `{ title, text }` (Keycloak's messages; `text` may contain HTML). The form has no fields: its button posts `accept` (`submitName`/`submitValue`); the `cancel` secondary action declines, which fails the required action, and the application receives `error=access_denied`. The realm must enable the required action. |
| `delete-credential` | `delete-credential.ftl` | `form`, `title` | `credentialLabel`, `instruction`, `secondaryActions`, `template` | The application-initiated `delete_credential` action (`kc_action=delete_credential:<credential id>`). The button posts `accept` and deletes the credential; `cancel-aia` cancels. The application receives `kc_action_status=success` or `cancelled`. |
| `delete-account-confirm` | `delete-account-confirm.ftl` | `form`, `title` | `instruction`, `consequences`, `finalConfirmation`, `secondaryActions`, `template` | The `delete_account` action (`kc_action=delete_account`; the realm must enable the action and the user needs the account client's `delete-account` role). The button posts no field and deletes the account, ending on an `info` page ("User deleted successfully"); `cancel-aia`, offered when the action is application-initiated, cancels. |
| `select-organization` | `select-organization.ftl` | `form`, `organizations` | `template` | A user who belongs to several organizations picks one (the `organization` scope, with organizations enabled in the realm). `organizations` lists `{ alias, name, domains }`; the form's one field is a required `kc.org` radio whose `value` is the organization's alias. Keycloak's own page sets that hidden field when an organization is clicked. |
| `link-idp-action` | `link-idp-action.ftl` | `form`, `identityProvider` | `secondaryActions`, `template` | The application-initiated `idp_link` action (`kc_action=idp_link:<provider alias>`): link the signed-in account to an identity provider. The form has no fields: its button posts `continue`, and `cancel-aia` cancels. See [Linking from the application](#linking-from-the-application). |
| `info` | `INFO`, `info.ftl` | `pageId`, `links` | `requiredActions`, `attributes`, `template` | One link or none; see [Links](#links). `template` is `info.ftl` when Keycloak rendered the page by template (update-email's confirmation). |
| `error` | `ERROR`, `error.ftl` | `pageId`, `links` | `formData`, `attributes` | A `back-to-application` link or none. |
| `expired` | `LOGIN_PAGE_EXPIRED` | `pageId`, `restartPath`, `links` | | `restart` and `continue` links. `restartPath` is the `restart` link's URL. |
| `x509-confirm` | `X509_CONFIRM` | `pageId`, `title`, `x509`, `form` | `secondaryActions` | X.509 client-certificate sign-in: the certificate Keycloak's X.509 authenticator read and the user it mapped it to. `x509` is `{ subjectDN, username, userEnabled }`; each key is omitted when it has no value. `form` has no fields: its button posts `login` (Continue), which signs the user in. The `cancel` secondary action (Keycloak's "Ignore") drops the certificate identity and moves on to the flow's next step, normally the password form. See [X.509 client-certificate confirmation](#x509-client-certificate-confirmation). |

## Generic compatibility aliases

The following alias is emitted, but only guarantees the
**common response envelope** plus the generic compatibility shape:

- `custom-form`

Generic compatibility pages guarantee:

| Field | Required | Notes |
| --- | --- | --- |
| `pageId` | required for Keycloak page-backed generic aliases | Raw `LoginFormsPages` enum name. |
| `template` | required for template-backed generic aliases | Raw template filename. |
| `formData` | optional | Sanitized user-supplied values. |
| `attributes` | optional | Sanitized simple attributes only. |

These aliases are stable by `page` name, but they do **not** yet promise the
same level of explicit field metadata as the bespoke page schemas above.

A generic compatibility page has no contract form, so what a client gets
depends on the realm's page fallback: by default the `unavailable` error, or
`handoff: "browser"` when the realm falls back to Keycloak's HTML. See
[Page fallback](#page-fallback).

### Unsupported: the separate conditional-UI passkey authenticator

Passkeys offered on the ordinary sign-in page are supported: see
[Passkeys on the sign-in page](#passkeys-on-the-sign-in-page). Keycloak's older,
separate authenticator for them (`login-passkeys-conditional-authenticate.ftl`,
the `passkeys-conditional-ui-authenticator` feature, deprecated and off by
default in every supported release) is not: its page is `custom-form` with no
contract form, so it follows the realm's [page fallback](#page-fallback).
Enable passkeys in the realm's WebAuthn passwordless policy instead.

### X.509 client-certificate confirmation

`x509-confirm` (`X509_CONFIRM`, `login-x509-info.ftl`) is the step after
Keycloak's X.509 authenticator has read a client certificate and mapped it to a
user. The page shows the certificate's subject and that user, and posts back to
the authentication step:

- **Continue** posts `login` (no value is read). The user is signed in.
- **Cancel** (Keycloak's "Ignore" button) posts `cancel`. Keycloak forgets the
  certificate identity and moves on to the flow's next alternative, normally
  the username and password form, so the next page is `login`.

The payload carries `pageId` (`X509_CONFIRM`), `title`, `form` (no fields;
`submitName` `login`) and `secondaryActions` (`cancel`). Its `x509` object is
`{ subjectDN, username, userEnabled }`, each key omitted when it has no value:

| `x509` key | Meaning |
| --- | --- |
| `subjectDN` | The certificate's subject DN. Absent when there is none: Keycloak's page shows "No certificate", and the payload sends no text for that, so the client supplies its own wording. Text from the certificate: render it as text, never as markup. |
| `username` | The user the certificate maps to. |
| `userEnabled` | Keycloak's `isUserEnabled`: `true` when the certificate validated and mapped to an enabled user. |

Keycloak's template tests only that `isUserEnabled` exists, and its
authenticator always sets it, so its failure pages (certificate rejected, no
matching user, user disabled) would render like the success page: the subject,
the name (`unknown user` when none matched) and Cancel, with the failure as an
error in `messages`. The payload mirrors that, and `userEnabled: false` tells such a page
apart. In practice a client does not see them: on Keycloak 26.6 to 26.8 the
authenticator moves on right after producing a failure page, and the provider
carries the failure message to the next step (the password form, `login`) as an
error, so no `x509-confirm` page is shown. The moving on is Keycloak's
behaviour on those versions; the carried message is Unstyled's.

**Where the certificate comes from.** Unstyled does not read or forward the
certificate. Keycloak's own `x509cert-lookup` provider reads it from a header
your TLS terminator sets. Setting that up, including keeping a client from
supplying the header itself, is Keycloak's and the deployer's job: see
Keycloak's [reverse proxy guide](https://www.keycloak.org/server/reverseproxy), "Enabling
client certificate lookup". Behind a TLS terminator, without that setup a realm
using the X.509 authenticator never sees a certificate: its flow moves on to the
next alternative, and no `x509-confirm` page appears.

A browser reaches the page through the browser hand-off like the other login
steps; it is resumable, so a re-fetch of the hand-off URL renders it again, and
the certificate must accompany every request that renders it (the terminator
adds it to each one). Continue and Cancel do not need it: Keycloak keeps the
identified user in the authentication session.

## Page coverage

The tests that exercise each page alias end to end. JSON-client tests drive
the contract with `Accept: application/json`; browser tests drive the
fixture SPA (`e2e/fixtures/login-ui/app.js`, on the client helper) in Chromium. A
name such as `mfa` stands for `e2e/mfa.spec.ts` in the JSON-client
column and `e2e/mfa.browser.spec.ts` in the browser column. Every payload they
record is validated against the schema (see [How the schema is enforced](#how-the-schema-is-enforced)). A
change that adds a page alias or changes which tests reach one updates its row.

| Page alias | `handoff` | JSON-client e2e | Browser e2e |
| --- | --- | --- | --- |
| `login` | `spa` | `login-flow`, `login-steps` and most other specs; `passkey-autofill` for the `passkey` block | `login-ui` and most other specs; `passkey-autofill` for a passkey sign-in |
| `register` | `spa` | `registration`, `account-links` | `registration`, `account-links` |
| `reset-password` | `spa` | `account-links`, `handoff` | `account-links` |
| `update-password` | `spa` | `login-steps`, `otp-reset`, `result-pages` | `login-steps`, `result-pages`, `action-token` |
| `otp` | `spa` | `failed-login`, `mfa`, `otp-reset`, `recovery-codes` | `mfa`, `otp-reset`, `recovery-codes`, `template-pages` |
| `select-authenticator` | `spa` | `recovery-codes` | `recovery-codes` |
| `recovery-codes` | `spa` | `recovery-codes` | `recovery-codes` |
| `recovery-codes-config` | `spa` | `recovery-codes` | `recovery-codes` |
| `webauthn` | `spa` | none: signing in needs a browser authenticator | `webauthn` (virtual authenticator) |
| `webauthn-register` | `spa` | `mfa` | `webauthn`, `mfa` |
| `webauthn-error` | `spa` | `mfa` | `webauthn` |
| `update-profile` | `spa` | `profile`, `idp-linking` | `profile`, `idp-linking` |
| `verify-email` | `spa` | `result-pages` | `result-pages` |
| `oauth-grant` | `spa` | `login-steps`, `device-flow` | `login-steps`, `device-flow` |
| `device-verify-user-code` | `spa` | `device-flow` | `device-flow` |
| `idp-link-confirm` | `spa` | `idp-linking` | `idp-linking` |
| `idp-link-override` | `spa` | `idp-linking` | `idp-linking` |
| `idp-link-email` | `spa` | `idp-linking` | `idp-linking` |
| `terms` | `spa` | `template-pages` | `template-pages` |
| `delete-credential` | `spa` | `template-pages` | `template-pages` |
| `delete-account-confirm` | `spa` | `template-pages` | `template-pages` |
| `select-organization` | `spa` | `select-organization` | `select-organization` |
| `link-idp-action` | `spa` | `link-idp-action` | `link-idp-action` |
| `x509-confirm` | `spa` | `x509` | `x509` (Continue and Cancel in the SPA) |
| `logout-confirm` | `spa` | `logout`, `frontchannel-logout`, `saml-logout` | `logout-handoff`, `frontchannel-logout`, `saml-logout` |
| `saml-post-form` | `spa` | `saml`, `saml-logout` | `saml` (the SP's ACS receives the response), `saml-logout` (a logout started in the SPA hands it the first SAML client's `SAMLRequest`; later hops are Keycloak's own HTML) |
| `info` | `spa` (result page) | `result-pages`, `profile`, `idp-linking`, `template-pages`, `device-flow` | `action-token` |
| `expired` | `spa` (result page) | `result-pages` | `result-pages` |
| `code` | `spa` (result page) | `oob-code` | `oob-code` |
| `frontchannel-logout` | `spa` (result page) | `frontchannel-logout` | `frontchannel-logout` (each client's logout URL is loaded); SAML front-channel logout never uses this page: for a JSON client it is a chain of `saml-post-form` pages, and in a browser only the hops the SPA fetches itself are (see the SAML support matrix) |
| `error` | `spa` (result page) | none: Keycloak answers a JSON client's errors itself ([Keycloak's error responses](#keycloaks-error-responses)); unit tests cover the builder | none |
| `custom-form` | `unavailable` by default; `browser` with the fallback | `page-fallback` (both modes) | `page-fallback` (both modes) |
| `unavailable` | `spa` | `page-fallback` | `page-fallback` |

## SPA hand-off

`handoff` tells a login SPA whether it can complete the current step:

- `"spa"`: the payload carries every field Keycloak's own template submits.
  Pages: `login`, `register`, `reset-password`, `otp` (challenge, setup and reset),
  `select-authenticator`, `recovery-codes`, `recovery-codes-config`,
  `device-verify-user-code`, `terms`, `delete-credential`,
  `delete-account-confirm`, `select-organization`, `link-idp-action`,
  `update-password`, `update-profile` (`LOGIN_UPDATE_PROFILE`, `UPDATE_EMAIL`,
  `IDP_REVIEW_USER_PROFILE`), `oauth-grant`,
  `logout-confirm`, `saml-post-form`, `webauthn`, `webauthn-register`,
  `webauthn-error`, `verify-email`, `idp-link-confirm`, `idp-link-override`,
  `idp-link-email`, `x509-confirm`, and the result pages `info`, `error`,
  `expired`, `code` and `frontchannel-logout`, which continue through
  [links](#links) rather than a form. A
  page in this set is still reported as `"browser"` when
  this render lacks what its submit needs: `oauth-grant` or
  `logout-confirm` without its `session_code`, `saml-post-form`
  without an ACS `url` and a SAML message, `webauthn` and `webauthn-register`
  without a challenge, `webauthn-error` without the execution to retry,
  `verify-email` without the step's action (no resend link), and the
  `idp-link-*` pages without the step's action or the brokered identity.
- `"browser"`: the SPA cannot render this step, and the realm falls back to
  Keycloak's HTML (`UNSTYLED_PAGE_FALLBACK=keycloak-html`; see
  [Page fallback](#page-fallback)). Navigate the top-level browser to
  `browserUrl` (after checking it is same-origin and under
  [the realms path](#urls-a-spa-acts-on)) and
  Keycloak renders the page itself. When `browserUrl` is absent, show the
  page's `messages`; there is no safe URL to re-render it. Without the
  fallback (the default), such a step is the `unavailable` page instead.

The provider hands browser navigations off only for `"spa"` pages other than
the result pages (`info`, `error`, `expired`, `code`, `frontchannel-logout`)
and `saml-post-form`, a one-shot POST that no GET re-renders. With the page
fallback `none`, it also hands off a page the SPA cannot complete (the SPA's
fetch of that step then gets the `unavailable` page). The SPA renders a result
page only from JSON it fetched itself. No URL re-renders a result page
(re-fetching the step's action shows the step, not the result), and the
navigation that reached one may have been a one-time action-token link, which
must never become a resume URL.

The hand-off is a `303` from the provider to `<login UI path>?flow=<path>`,
where `<path>` is the path and query of the step's URL, which starts with the
realms path (see [URLs a SPA acts on](#urls-a-spa-acts-on)) and is never a full
URL. It carries Keycloak's auth-session cookies, one
`Cache-Control` line that includes `no-store`, and `Referrer-Policy:
no-referrer`. Only a `200` answer to a `GET` that accepts `text/html` and does
not list a JSON type is handed off, and only when the login theme in force sets
`unstyledJson=true`: the bundled `unstyled` theme, or a theme that extends it.
Keycloak picks the theme for the request: the client's `login_theme`, else the
realm's login theme, else the server default. A request that asks for JSON,
even as `text/html, application/json`, gets the contract directly.

The login UI path is the realm's setting, the first of these found: the
environment variable `UNSTYLED_LOGIN_UI_URL_<REALM>` (the realm name
upper-cased, every character other than A-Z and 0-9 replaced by `_`), the realm
attribute `unstyled.loginUiUrl`, or the environment variable
`UNSTYLED_LOGIN_UI_URL`. The value is a path such as `/login`, or an absolute
`http(s)` URL on Keycloak's own origin, which is reduced to its path. It takes
no query, fragment, `//` or dot segment, and cannot be under `/realms/`,
`/admin/`, `/resources/` or `/.well-known/`. A refused value is logged once and
switches the hand-off off for that setting; a themed realm with no value is
logged too. Either way Keycloak's own page goes out, so check the log when
browsers land on Keycloak's HTML. The `Location` is always a path, never an
origin, so a forged `Host` or `X-Forwarded-Host` cannot change where it goes.

The SPA resolves `flow` against its own origin and fetches it with
`Accept: application/json` to get this payload; `"browser"` pages are served
as Keycloak HTML. A page is added to the `"spa"` set only together with a
builder that emits every submitted field and end-to-end coverage.

The first JSON fetch of a handed-off step can also carry a one-off message
that Keycloak set only on the navigation that was handed off (for example a
verification mail's resend refused inside its cooldown), in `messages` or
`fieldErrors` as usual. It comes once, within 60 seconds of the
hand-off, and is best effort: it is dropped when it is over a bound (five
messages, five parameters each, 2048 bytes), has a parameter that is not text, a
number or a boolean, or when a read or a write fails, and a different step never
shows it. Render from that first response, and do not fetch the step again to
get it.

### URLs a SPA acts on

A payload's URLs are Keycloak's, but the SPA is what navigates to them or posts
credentials to them, so it checks each one first.

| URL | Check |
| --- | --- |
| `flow` (before fetching it) | Starts with a single `/` and then the realms path, with no `//` prefix and no backslash. Resolve it against the SPA's own origin and confirm the result is same-origin under the realms path. |
| `actionUrl`, `browserUrl`, every `links` entry except `back-to-application`, and each `locale.supported[].url` | Same origin as the SPA, under the realms path. Post credentials only to an `actionUrl` that came back in a response. |
| `{"redirect"}`, `{"formPost"}`'s `url` | Parse it as an absolute URL, refuse one that does not parse or is relative, refuse the schemes `javascript:`, `data:`, `vbscript:`, `blob:` and `file:`, and allow every other scheme. Navigate to the parsed URL's `href`, not the raw string. |
| `back-to-application`, a SAML `samlPost.url`, a front-channel logout `url` | An `http(s)` URL. |

**The realms path** is Keycloak's base path followed by `realms/`: `/realms/`,
or `/auth/realms/` when Keycloak runs with `--http-relative-path=/auth`. `flow`,
`actionUrl` and `browserUrl` start with it.

The scheme rule is a denylist for the SPA to apply. Unstyled does not: the
filter hands you the `Location` Keycloak sent, and only a `formPost` target is
limited by the filter, to `http(s)`. A native application's `redirect_uri` uses
a custom scheme (`com.example.app:/callback`), which is why every other scheme
is allowed. Keycloak has checked the application's `redirect_uri` and
`post_logout_redirect_uri` against the client's registered URIs, but not a
redirect to an external identity provider or to a SAML service provider's URL.
Parse the value with a URL parser and compare its scheme: browsers ignore tabs
and newlines inside a scheme, so matching the raw string misses `java\tscript:`.
The e2e fixture's raw contract page is stricter and accepts only `http(s)` for
these two; do not copy that check if you serve native applications.

`back-to-application` is `http(s)` only on purpose: a native application's
custom-scheme logout redirect normally arrives as `{"redirect"}`. When the
session has front-channel clients, the logout ends on the `frontchannel-logout`
page instead, and its custom-scheme link is refused.

### Email action-token links

Links Keycloak mails (password reset, email verification, update email,
execute actions) point at `/realms/{realm}/login-actions/action-token`.
Keycloak decides when a link is spent, not Unstyled. A reset-password link
(and update-email, and execute-actions with non-repeatable actions) is spent
when its required action finishes, not when the page is rendered, so a second
fetch before then renders the same step; after, Keycloak answers with a bare
`{ "error": ... }`. A verify-email link is never spent: until it expires, a
fetch confirms the address (or, in a browser with no matching login session,
renders a confirm step whose `proceed` link does), and a fetch after that gets
an `info` page saying the address is already verified.

For a realm whose login theme sets `unstyledJson=true` and that has a login UI
URL (see [SPA hand-off](#spa-hand-off)), a request filter answers a `GET` or
`HEAD` of that path before Keycloak sees the token, unless the request
explicitly accepts JSON (the SPA's fetch). The filter judges the theme by the
realm alone, because the token's client is not known yet, so a client's
`login_theme` does not apply to it. A browser navigation, or a mail scanner or
link previewer that sends no `Accept` header, `*/*` or `text/html`, gets
`303 -> <login UI path>?flow=<the token path and query>`, with one `no-store`
`Cache-Control` line and `Referrer-Policy: no-referrer`. The SPA's JSON fetch of
the `flow` is then what reaches Keycloak, and whatever Keycloak answers (the
next step, or a result page such as "Confirm validity of e-mail address" with
its `proceed` link) arrives as a payload the SPA renders. A `proceed` link is
itself a token URL; following it is a navigation, so it is handed to the SPA the
same way.

The hand-off keeps a link scanner that does not run the SPA's JavaScript from
reaching Keycloak; it does not spend the link. A scanner that follows the
redirect and runs the SPA (a headless browser), or that asks for JSON itself,
reaches Keycloak as it would by fetching the link directly. Clients other than
the SPA that want Keycloak's answer for a token link must ask for JSON. Without
a valid login UI URL the filter does nothing (it logs why), and Keycloak
answers the navigation itself, so a scanner reaches Keycloak and can use the
link.

An SPA must remove an action-token `flow` from its address bar
(`history.replaceState`) before fetching it, so a reload, the history or a
shared URL cannot send it again.

### Keycloak's error responses

Not every answer is a contract payload. When Keycloak rejects a JSON request
outright, its error handler answers with a 4xx and a bare
`{ "error": "<message>" }`, with no `contractVersion`: for example an expired
or invalid email link, an unknown client or redirect URI, or a login action
whose auth-session cookie is missing. Keycloak answers these before the
login forms provider is involved, so the `error` alias itself rarely reaches a
JSON client. Show the message; there is nothing to continue from, and the user
starts again from their application. A browser navigation to the same URL
gets Keycloak's HTML error page.

When fetching steps, let `fetch` follow redirects. Keycloak redirects within
the realm between steps (for example to `/login-actions/required-action` when
a required action is pending); the browser follows those same-origin hops with
the `Accept` header intact.

## Page fallback

Sometimes the provider cannot give a JSON client a complete page:

- **`unsupported_page`:** the contract has no form for the page. Examples are a
  realm's own authenticator or required action rendering its own template
  (`custom-form`) and Keycloak's deprecated conditional-UI passkey
  authenticator.
- **`incomplete_page`:** a contract page cannot be completed in this render,
  because something its submit needs is missing (the cases listed under
  [SPA hand-off](#spa-hand-off)).

What happens then is the realm's page fallback, `none` or `keycloak-html`. The
first of these that is set wins:

1. the environment variable `UNSTYLED_PAGE_FALLBACK_<REALM>` on Keycloak, where
   `<REALM>` is the realm name upper-cased with every character other than
   A–Z and 0–9 replaced by `_` (`test-realm` gives
   `UNSTYLED_PAGE_FALLBACK_TEST_REALM`; realm names that differ only in those
   characters share a variable);
2. the realm attribute `unstyled.pageFallback`, set through the admin REST API,
   `kcadm.sh`, realm import or, with the `declarative-ui` feature, the admin
   console's [Unstyled tab](#admin-console-tab);
3. the environment variable `UNSTYLED_PAGE_FALLBACK` on Keycloak;
4. `none`.

A blank value counts as unset. An unrecognised value is logged and skipped, so
a typo never turns the fallback on.

| | `none` (default) | `keycloak-html` |
| --- | --- | --- |
| JSON client | The `unavailable` page | `handoff: "browser"` with `browserUrl` |
| Browser navigation | Handed to the login SPA, whose fetch gets the `unavailable` page | Keycloak's own HTML |

**The `unavailable` page** has the common envelope and `handoff: "spa"`, with
`page: "unavailable"`, `error` (`unsupported_page` or `incomplete_page`), and
`pageAlias`, the alias of the page that could not be completed (plus its
`pageId` or `template`). Keycloak's messages are all in `messages`. It has no
form and no links: show why the step cannot be completed here. The user starts
again from their application.

**The provider's own 5xx** (rendering the JSON failed) is an `unavailable` page
with `error: "render_failed"`.

**HTML where JSON was asked for.** When the login theme in force does not set
`unstyledJson=true`, Keycloak answers a JSON client with its own HTML, and
nothing converts it: the terminal-step translations do not apply either. A
client that asked for JSON and got `text/html` from a login path should treat
that as a deployment error, not a page. Other paths (the account console,
discovery documents) are Keycloak's own answers.

### Admin console tab

With Keycloak's `declarative-ui` feature on, the admin console's **Realm
settings** has an **Unstyled** tab that edits the realm attribute
`unstyled.pageFallback`: `unset` (no realm setting; the server-wide variable or the
default applies), `none` or `keycloak-html`. The console, the REST API and
realm import all end up on the same attribute, so the provider applies a change
on the next render. The tab's **Effective setting** line says which setting is
in force, including when an environment variable overrides the realm's:
`UNSTYLED_PAGE_FALLBACK_<REALM>` always does, and `UNSTYLED_PAGE_FALLBACK` applies only
while the realm has no setting. An unrecognised attribute value shows as
`unset`, and the line reports it. Saving `unset` in the tab removes it.

- **The feature is experimental and off by default.** Keycloak 26.6, 26.7 and
  26.8 mark `declarative-ui` EXPERIMENTAL. Turn it on at build time
  (`kc.sh build --features=declarative-ui`, or `KC_FEATURES` under `start-dev`).
  Without it, Keycloak does not load the tab, and the provider behaves exactly
  as without one.
- **The SPI is internal and can change between Keycloak versions.** The tab uses
  `UiTabProvider` (`org.keycloak.services.ui.extend`). Its shape is the same on
  every supported minor, and the e2e suite runs it on the oldest and the
  newest after every merge to `main`, and on every minor before a release.
- **How it is stored.** The console stores a tab's form as a realm component
  (provider `Unstyled`, type `UiTabProvider`), not as realm attributes.
  The provider keeps that component and the attribute in step: saving the tab
  writes the attribute, and a change made any other way (REST, `kcadm.sh`,
  import), a new realm or a server start updates the component. A realm gets a
  component only once it has the attribute, uses the tab or has an environment
  variable that applies to it. With the feature on and `UNSTYLED_PAGE_FALLBACK` set
  to a recognised value (`none` or `keycloak-html`), that is every realm: each
  one gets a tab component at startup, and so every realm export carries one.
  A realm export taken with the feature on includes that component, which a
  server without the feature cannot import: delete it from the export first.
- **The Effective setting field is read-only in effect.** It looks editable,
  but the console does not enforce read-only; the provider overwrites whatever
  you type when you save. The console does not re-read the tab after a save,
  so the field shows the new setting once you reload the page.

## Terminal-step translations

For requests with `Accept: application/json`, a response filter in the provider
JAR turns the final step of a login into data, because a fetch-based SPA cannot
act on a raw redirect or an auto-submitting HTML form. Both responses are
`200 application/json` with one `Cache-Control: no-store, no-cache,
must-revalidate` line, `Pragma: no-cache` and `Vary: Accept` (they carry
authorization codes).

| Body | When | What the SPA does |
| --- | --- | --- |
| `{ "redirect": "<url>" }` | Keycloak answers with a `301`, `302`, `303`, `307` or `308` that leaves the request's realm (the client's `redirect_uri`, an external IdP, a logout redirect, another realm on the same Keycloak). | Navigate the top-level browser to `redirect`, after the [scheme check](#urls-a-spa-acts-on). |
| `{ "formPost": { "url", "fields" } }` | The client used `response_mode=form_post` (or `form_post.jwt`). | Submit a top-level POST to `url` with `fields` as hidden inputs, after the same scheme check. |

`redirect` is Keycloak's `Location` exactly, fragment included: with
`response_mode=fragment` the code or error stays after the `#`, and a
`prompt=none` request without a session ends here with
`error=login_required`, as in a browser.

These bodies come from the filter, not the provider, and carry no
`contractVersion`. Only responses to requests under the realms path are looked at,
and only when the login theme in force sets `unstyledJson=true` (see
[SPA hand-off](#spa-hand-off)): the admin
console, static resources and every other path keep their redirects. Only a redirect
into the request's own realm (a reset link's redirect to
`required-action`) stays a redirect, which `fetch` follows; a redirect to another
realm on the same Keycloak ends in `{ "redirect" }`. A `form_post` page
that is over 64 KiB, or not in the form Keycloak writes, is left as Keycloak
sent it and logged.

A SAML single logout with a registered `post_logout_redirect_uri` (an
application page, outside the realms path) also ends in `{ "redirect" }`.
After the last SAML client's `LogoutResponse`, the body is only
`{ "redirect" }`: the URI with the request's `state` added. Without a redirect
URI, the last page is the provider's `info` page. See the
[SAML support matrix](../architecture/saml-support-matrix.md#ending-a-saml-logout-in-the-spa).

## Page-specific field details

### `login.capabilities`

| Field | Required | Type |
| --- | --- | --- |
| `registrationAllowed` | yes | `boolean` |
| `rememberMe` | yes | `boolean` |
| `resetPasswordAllowed` | yes | `boolean` |
| `loginWithEmailAllowed` | yes | `boolean` |
| `registrationEmailAsUsername` | yes | `boolean` |

### `register.capabilities`

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `registrationEmailAsUsername` | yes | `boolean` | The email is the username; there is no `username` field. |
| `verifyEmail` | yes | `boolean` | The realm sends a verification email after registration. |
| `passwordRequired` | yes | `boolean` | The registration flow asks for a password (`password` and `password-confirm` are in the form). |

### `register.terms`

`terms` is a top-level page field, not part of `capabilities`. It is present
only when the realm's registration flow requires accepting the terms, and is
`{ title, text }`: the realm's terms messages, resolved. `text` is the realm's
message as-is and may contain HTML. The form then carries a required
`termsAccepted` checkbox.

### `otp` form fields

The two `otp` pages submit different field names, matching Keycloak's
templates. Render `form.fields` as given rather than hard-coding names.

- **Challenge (`LOGIN_TOTP`):** `otp` (the one-time code, never echoed back),
  plus `selectedCredentialId` when the user has more than one OTP device
  (`credentialOptions` lists them). A wrong code is reported under
  `fieldErrors.otp`. The challenge field is `otp`: a code submitted as `totp` re-renders the challenge without an error.
- **Setup (`LOGIN_CONFIG_TOTP`):** `totp` (the first code from the new
  device), hidden `totpSecret` (the raw secret Keycloak checks the code
  against), hidden `mode` when Keycloak set one, `userLabel`, and the
  `logout-sessions` checkbox (checked by default). App-initiated setups add a
  `cancel-aia` secondary action. `totpSecret` is a secret Keycloak generated
  for this setup, not echoed user input: it is the same value Keycloak's own
  HTML page embeds as a hidden input, and `setup.secretEncoded` is its base32
  form for authenticator apps. The rule that a payload never echoes sensitive
  submitted values applies to `formData`, not to server-issued form fields
  like this one.

### OTP reset

`LOGIN_RESET_OTP` (`page: "otp"`, `pageId: "LOGIN_RESET_OTP"`) appears during
a password reset when the reset-credentials flow's Reset OTP step is set to
"Remove one" and the user has more than one OTP device. (With "Remove none",
Keycloak's default, or "Remove all", there is no choice to make and no page.) The
form has one required `radio` field, `selectedCredentialId`: one option per
device (`value` is the credential id, `label` the device's label), with
Keycloak's selection as `value`. `instruction` is Keycloak's text for the
page. After it Keycloak asks for a new OTP device and the new password.

### `otp.setup`

Present for TOTP configuration/setup pages.

| Field | Required | Type |
| --- | --- | --- |
| `enabled` | yes | `boolean` |
| `secretEncoded` | yes | `string` |
| `qrCode` | yes | `string` |
| `manualUrl` | yes | `string` |
| `qrUrl` | yes | `string` |
| `supportedApplications` | yes | array |
| `policy` | yes | object |

### `select-authenticator.options[]`

| Field | Required | Type |
| --- | --- | --- |
| `executionId` | yes | `string` |
| `displayName` | yes | `string` |
| `helpText` | yes | `string` |
| `iconCssClass` | yes | `string` |
| `label`, `labelKey` | no | `string` |
| `description`, `descriptionKey` | no | `string` |

`displayName` and `helpText` are what Keycloak names the choice by, usually
message keys; `label` and `description` are the same texts resolved, each with
its [key](#message-keys-for-labels-and-titles). The `authenticationExecution`
field's `options` carry the same choices for a plain select.

### Recovery codes

Recovery codes (`recovery-codes`) are a default feature in every supported
Keycloak release. The setup page appears
when a user has the `CONFIGURE_RECOVERY_AUTHN_CODES` required action; to sign
in with the codes, the realm also needs the recovery-code authenticator in a
flow. The codes on the setup page are the ones Keycloak stored for this step:
the step accepts only those back, so submit the page's own
`generatedRecoveryAuthnCodes` and `generatedAt` unchanged.

`recovery-codes-config` is the `CONFIGURE_RECOVERY_AUTHN_CODES` required
action. `recoveryCodes` lists the generated codes: show them so the user can
save them. The form carries every field Keycloak's template posts:

- `generatedRecoveryAuthnCodes` (hidden): the same codes, comma-separated.
  Keycloak stores the codes this field posts back, so submit it unchanged.
- `generatedAt` (hidden) and `userLabel` (hidden, Keycloak's default label).
- `kcRecoveryCodesConfirmationCheck`: a required checkbox confirming the codes
  are saved. In Keycloak's page it sits outside the form and only enables the
  save button; Keycloak does not read it.
- `logout-sessions` (checked).

An application-initiated setup adds a `cancel-aia` secondary action.

`recovery-codes` asks for one code (`recoveryCodeInput`). When the user also
has another second factor, the page offers `tryAnotherWay`, as the OTP page
does: submitting it leads to `select-authenticator`.

### WebAuthn

`webauthn` and `webauthn-register` carry a `webauthn` block with what the
browser's WebAuthn API needs:

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `ceremony` | yes | `"get" \| "create"` | `get`: call `navigator.credentials.get()` (sign-in). `create`: call `navigator.credentials.create()` (registration). |
| `publicKey` | yes | object | The options in the W3C JSON format (`PublicKeyCredentialRequestOptionsJSON` for `get`, `PublicKeyCredentialCreationOptionsJSON` for `create`): binary values such as `challenge`, `user.id` and credential `id`s are base64url strings without padding, and `timeout` is in milliseconds. Pass it to `PublicKeyCredential.parseRequestOptionsFromJSON()` / `parseCreationOptionsFromJSON()`, or decode the base64url values yourself. Options the realm's WebAuthn policy leaves unspecified are omitted. |
| `isUserIdentified` | `get` only | `boolean` | `false` for passwordless sign-in before the user is known: `publicKey.allowCredentials` is then empty, so the browser offers the discoverable credentials it holds for the site. |

Fill the form's hidden fields from the WebAuthn result, then submit the form
to `actionUrl`. Binary values are base64url without padding:

| Ceremony | Field | Value |
| --- | --- | --- |
| `get` | `clientDataJSON` | `response.clientDataJSON` |
| `get` | `authenticatorData` | `response.authenticatorData` |
| `get` | `signature` | `response.signature` |
| `get` | `credentialId` | `credential.id` (already base64url) |
| `get` | `userHandle` | `response.userHandle`, when present |
| `create` | `clientDataJSON` | `response.clientDataJSON` |
| `create` | `attestationObject` | `response.attestationObject` |
| `create` | `publicKeyCredentialId` | `credential.rawId` |
| `create` | `transports` | `response.getTransports()` joined with commas, when available |
| both | `error` | A description of the failure, instead of the fields above, when the browser call throws or is cancelled. Keycloak answers with `webauthn-error`. |

On `webauthn-register`, `execution` names the required action: `webauthn-register`
for a second-factor security key, `webauthn-register-passwordless` for a
passkey that signs in on its own. Use it for wording such as "Create a
passkey" or "Register a security key". Don't infer this from
`publicKey.authenticatorSelection`: a realm can make its second-factor policy
require a resident key or user verification too.

On `webauthn-register`, `authenticatorLabel` is an ordinary text field (the
key's display name, defaulting to Keycloak's suggested label) and
`logout-sessions` is the "sign out from other devices" checkbox.

`webauthn-error` retries by submitting its form unchanged: the hidden
`authenticationExecution` and `isSetRetry` fields restart the failed step.

Passkeys offered on the sign-in page itself are in the `login` payload's
`passkey` block, next.

### Passkeys on the sign-in page

A realm that enables passkeys (the WebAuthn passwordless policy's "passkeys"
switch) has Keycloak offer them on its ordinary sign-in page: `login`, for the
username/password and username-only forms. The payload then carries a
`passkey` block, and the username field's `autocomplete` is
`"username webauthn"`, so the browser can offer passkeys in its autofill.

| Field | Type | Notes |
| --- | --- | --- |
| `mediation` | `"conditional" \| "none" \| "optional" \| "required" \| "silent"` | How to start the request. `conditional`: through the username field's autofill, started when the page renders (`navigator.credentials.get({ mediation: "conditional", ... })`). `optional` / `required` / `silent`: Keycloak's own page opens that request on load. `none`: only on the user's request, such as a "Sign in with Passkey" button. Keycloak 26.6 sets no mediation; the provider reports `conditional`, as Keycloak's templates default it. |
| `authenticatorAttachment` | `string` | Optional hint (Keycloak 26.7+): `platform` means don't start the request when the device has no platform authenticator (`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`). |
| `webauthn` | object | The same block as the `webauthn` page (see [WebAuthn](#webauthn)): `ceremony` is `get`, `publicKey` the request options, `isUserIdentified` false before the user is known. When it's true, skip autofill: Keycloak's page does. |
| `form` | object | `method` and the hidden fields to post the result in, to the page's `actionUrl`: `clientDataJSON`, `authenticatorData`, `signature`, `credentialId`, `userHandle`, or `error` instead when the ceremony fails. The same fields as the `webauthn` page. |

The page's own form keeps working alongside: a user who types a password
signs in as usual. Abandon the pending request (an `AbortSignal`) when the
page's own form is submitted, and post only one of the two. A failed or
dismissed conditional request needs no report: the user can still sign in
another way. A request the user started explicitly reports its failure in
`error`, and Keycloak answers with the sign-in page and its error.

Post `userHandle` only when the authenticator returns one; leave the field out
otherwise. `form.submitLabel` is the suggested label for a button that starts
the request.

The provider reports `mediation` only as one of the values above; any other
policy value (Keycloak's "not specified" included) is reported as
`conditional`.

Remember me: a client that offers remember me on the sign-in page
(`capabilities.rememberMe`) can send `rememberMe=on` with the passkey fields
when the user chose it. Send it only then, as a native form post leaves out an
unchecked box; don't send `off`. Keycloak 26.7 and later read it from the
passkey post as from the password post. Keycloak 26.6 ignores it there: on 26.6
a passkey sign-in does not carry remember me.

Guidance for SPAs:

- Feature-detect autofill: start a `conditional` request only when
  `PublicKeyCredential.isConditionalMediationAvailable()` resolves true. Where
  it doesn't, or the function is missing, the button is the way in.
- Always offer a button that starts the request on the user's request, whatever
  `mediation` says: the autofill or dialog may be unavailable, dismissed or
  timed out.
- A dialog mediation (`optional`, `required`, `silent`) opens without a click.
  The fixture SPA opens it at most once per page load, not again when the
  sign-in page renders again (after a wrong password, say). A client may choose
  its own limit; Keycloak's own page remembers a dismissed dialog for the
  authentication session, in the browser's session storage.
- A conditional request that times out (`publicKey.timeout`) is not restarted,
  as in Keycloak's templates; the button still works.
- Each render of the sign-in page carries a new challenge: abort the previous
  page's pending request before starting the new one.

### Links

`links` carries navigation URLs supplied by Keycloak for the current request.
Each entry is
`{ type, url, label, labelKey? }`: `url` is absolute, and `label` is Keycloak's
text for the link, resolved. Show it as text. A link whose text joins several
messages (`resend`, and `continue` on `idp-link-email`) has no `labelKey`.

| `type` | Pages | Target |
| --- | --- | --- |
| `back-to-application` | `info`, `error`, `frontchannel-logout` | The client application: `info`'s `pageRedirectUri`, else the client's base URL. May be on another origin. |
| `proceed` | `info` | Keycloak's `actionUri`, often a one-time action-token URL (for example "Confirm validity of e-mail address"). |
| `restart` | `register`, `reset-password`, `otp` (`LOGIN_TOTP`), `expired`, `idp-link-override` | Keycloak's sign-in URL for registration and password reset, or its restart URL for the other steps. Keeps the current authorization request. |
| `continue` | `expired`, `idp-link-email` | The current step of the flow. The URL leaves out `session_code` and `execution`, which on a GET would submit the step. |
| `resend` | `verify-email`, `idp-link-email` | The step's action, with its `session_code` and `execution`: a GET sends the mail again and renders the page anew. |
| `register` | `login`, `webauthn` | Keycloak's registration page for this sign-in. Present when the realm allows registration and the page has not disabled it (it does on re-authentication); on `login`, only for a realm that signs in with passwords, and not on `LOGIN_PASSWORD`. |
| `reset-credentials` | `login` | Keycloak's "forgot password" page for this sign-in, when the realm allows password reset. Not on `LOGIN_USERNAME`. |

`info` follows `info.ftl`'s precedence: `pageRedirectUri`
(`back-to-application`), else `actionUri` (`proceed`), else the client's base
URL (`back-to-application`); at most one link. When Keycloak sets `skipLink`
(for example at the end of a flow of the realm's system client, the account
console), `info` and `error` have no link. An empty `links` is a terminal
state: the flow is over and there is nowhere to continue to.

Follow a link only as a top-level navigation the user chooses (a plain anchor),
never with `fetch`: a `proceed` link can be single-use. Check every link except
`back-to-application` is same-origin and under the realms path, and that
`back-to-application` is an `http(s)` URL. When Keycloak answers with a step
the SPA renders, the provider hands the browser to the SPA as usual.

The `register` and `reset-credentials` URLs carry the `client_id`, `tab_id`
and `client_data` that bind them to the current sign-in, so an SPA never builds
them. To start a sign-in at registration, add `prompt=create` to the
authorization request (Keycloak 26.6–26.8 all accept it), use the `register`
link of its login page, or send the browser to the realm's
`/protocol/openid-connect/registrations` endpoint, which takes the same
parameters as the authorization endpoint.

`verify-email` also carries `email`, the address the mail went to, and
`instruction`, Keycloak's sentence naming it. Re-rendering the page does not
send another mail; only the `resend` link does.

### Identity-provider linking

A brokered login (the user picks one of the login page's `socialProviders`)
whose account matches an existing account by email or username runs the
provider's first broker login flow. Its linking steps are SPA pages; the
provider's own sign-in page is whatever that provider serves. A user who is
already signed in can also link a provider when the application asks; see
[Linking from the application](#linking-from-the-application).

Each brokered linking step carries `identityProvider`: `{ alias, displayName }`, the
provider being linked (`alias` as in `socialProviders`; `displayName` as
Keycloak shows it, the configured display name or else the capitalized alias).
Keycloak's sentence about the existing account arrives as an error in `messages`.

- `idp-link-confirm` ("Account already exists"): the form has no fields;
  submit it with `submitAction=linkAccount` (`submitName`/`submitValue`) to
  link the accounts, or with the `updateProfile` secondary action to review
  the brokered profile first. Linking then verifies the existing account: by
  mail (`idp-link-email`) when the realm can send mail, otherwise by signing
  in to it again (a `login` page). Reviewing the profile shows `update-profile`
  with `pageId` `IDP_REVIEW_USER_PROFILE`.
- `idp-link-email`: the mail is sent when the page first renders. `resend` is
  Keycloak's own link, the step's action: a GET sends the mail again.
  `continue` is the step without `session_code` and `execution`: once the
  mailed link has been confirmed, in this browser or another one, it finishes
  the step; before that it renders the page again without sending another
  mail. (Keycloak's page offers the action URL for both, so its "continue"
  also mails again when the link has not been confirmed yet.) Opened in
  another browser, the mailed link first shows Keycloak's `info` page with a
  `proceed` link that confirms the linking.
- `idp-link-override` ("Broker link already exists"): the existing account is
  already linked to another account at the same provider. Submit the form
  (`submitAction=confirmOverride`) to replace that link, or follow `restart`.
  Keycloak's built-in "first broker login" flow never shows this page:
  it appears only in a flow that includes the "Confirm override existing
  link" authenticator (`idp-confirm-override-link`).

#### Linking from the application

An application can also ask a signed-in user to link their account to a
provider, with the `idp_link` application-initiated action:
`kc_action=idp_link:<provider alias>` on the authorization request. Keycloak
then shows `link-idp-action`, whose `identityProvider` names the provider in
the same `{ alias, displayName }` shape (`displayName` falls back to the
alias).

- `continue` (`submitName`/`submitValue`) starts the link. A JSON client
  gets `{"redirect": <provider URL>}`, whether the provider is an external
  one or another realm on the same Keycloak, and navigates the top-level
  browser there.
- `cancel-aia` cancels. The application gets `kc_action_status=cancelled`.

When Keycloak can't run the action (for instance an unknown provider alias),
it skips the page and the application gets `kc_action_status=error`. See
Keycloak's [application-initiated actions](https://www.keycloak.org/docs/latest/server_admin/index.html#con-aia_server_administration_guide).

### Device authorization grant

The device authorization and token endpoints are Keycloak's own, and Unstyled
does not touch them.
The login UI's part is `device-verify-user-code`, the page at the grant's
`verification_uri` (the realm's `/device` endpoint) where the user types the
code the device shows.

Keycloak's own page POSTs `device_user_code` to `/device`, but a POST there
that accepts JSON is answered by the device authorization request instead
(`invalid_client`). The same endpoint verifies a code on
`GET /device?user_code=...`, which is what the grant's
`verification_uri_complete` uses, so the contract's form is a GET:
`form.method` is `"GET"`, `actionUrl` is the `/device` URL, and the field is
`user_code`. A valid code continues to the realm's sign-in, then Keycloak's
consent page for the device (always shown), and ends on an `info` page. A
wrong code renders this page again with Keycloak's error.

A browser that opens the `verification_uri` is handed to the SPA; the resume
URL is the `/device` URL itself, which renders the page again on a GET without
a code. `verification_uri_complete` skips the page and goes straight to the
sign-in.

### User profile

`update-profile` renders the realm's user-profile configuration, so its fields
vary per realm and per request (an attribute can apply only to some client
scopes). Each attribute becomes one field:

- `name` is the attribute's name, which is what Keycloak reads back.
- `type` comes from the attribute's input type: `text` by default,
  `textarea`, `select`, `multiselect`, `radio`, `checkboxes`, or an HTML5
  type such as `email`, `tel` or `date`.
- `label` is the resolved display name; `required`, `readOnly`, `value` /
  `values`, `options`, `group` and the hints follow the attribute's
  configuration (see [`Field`](#field)).

When the realm has internationalization enabled, the `locale` attribute is a
`hidden` field whose `value` is the page's language, the same as
`locale.current`. Submit it unchanged, like any `hidden` field, and Keycloak
saves that language as the user's. Keycloak adds the attribute to `register`.
The other pages have it only when the realm's user profile declares it, and
`update-email` never does. The payload has no such field when the user may not
change the attribute.

Always submit the `locale` field. Keycloak normally accepts a form without it,
but doesn't save the user's language, and a profile update removes the language
saved earlier. If the realm's user profile makes `locale` required, Keycloak
rejects the form instead: the page comes back with the error
`error-user-attribute-required` in `messages`.

`groups` lists the attribute groups the fields refer to, in order:
`{ name, displayHeader?, displayDescription? }` with resolved text.

Submit every editable field (read-only ones are left out) to `actionUrl`.
Keycloak validates the profile and, when something is wrong, answers with the
same page and the problems: those on a visible field in `fieldErrors`, by
attribute name, and any other in `messages`. The
contract promises the fields, their configured hints and Keycloak's errors;
it does not promise to reproduce Keycloak's validation, so treat
`constraints` and `validators` as hints. During an application-initiated
action `secondaryActions` carries `cancel-aia`.

`UPDATE_EMAIL` comes from Keycloak's `update-email` feature, which is on by
default in Keycloak 26.6 to 26.8 (the Compose stack names it too). Keycloak
registers its `UPDATE_EMAIL` required action when it creates a realm, so a
realm created while the feature was off has to register that required action
too. While the feature is on, Keycloak edits the email only on this page and leaves it out
of `LOGIN_UPDATE_PROFILE`. The page adds the `logout-sessions` checkbox. When
the realm verifies email, the submit mails a confirmation to the new address
and answers with Keycloak's info page (the `info` result page, carrying the
message); the address changes once the user follows the mailed link.

`IDP_REVIEW_USER_PROFILE` has no cancel.

## Machine-readable schema

The companion schema for this contract lives at:

[`packages/contract/schema/json-login-v1.schema.json`](../../packages/contract/schema/json-login-v1.schema.json)

The schema intentionally allows unknown additional properties so additive
`json-login-v1` changes remain valid.

Its `$defs` also hold the two [terminal steps](#terminal-step-translations),
`redirectStep` and `formPostStep` (and `terminalStep`, either of them). They are
bodies the filters produce, not pages: they carry no `page`, and the page rules
do not apply to them.

### TypeScript types

[`packages/contract/src/json-login-v1.ts`](../../packages/contract/src/json-login-v1.ts)
holds TypeScript types generated from the schema: `JsonLoginPayload`, the union
of every page discriminated on `page` (a page whose extra fields exist only
when `handoff` is `"spa"` has one type for each hand-off), and `TerminalStep`.
They are types only, with no runtime code. Page types allow extra properties
(`[k: string]: unknown`), because the contract's additive rule does, so a
misspelt field name compiles.

A client in this repository depends on `@sofired/unstyled-keycloak-contract`
and imports them from it:
`import type { JsonLoginPayload } from "@sofired/unstyled-keycloak-contract"`.
TypeScript resolves the package's `types` entry, so `moduleResolution` must be
`bundler`, `node16` or `nodenext`. The package is private and not published,
so a client outside this repository reads the schema
(`json-login-v1.schema.json`) or writes its own types.

The schema states each page's rules as `if`/`then` entries that
[json-schema-to-typescript](https://github.com/bcherny/json-schema-to-typescript)
does not read, so `packages/contract/scripts/json-login-types.mjs` folds them
into one definition per page before it compiles. A rule the generator cannot
read stops it. The file's banner carries a hash of the schema, so any change to
the schema's content fails the check until the types are regenerated. The check
in CI is under [How the schema is enforced](#how-the-schema-is-enforced).

The types do not hold every rule in the schema. They leave out the rule that a
visible
[form field](../../packages/contract/schema/json-login-v1.schema.json) carries
a `label`, which is a nested `if`, and constraints TypeScript can't express,
such as `minLength` and `pattern`. Validate against the schema for those.

### How the schema is enforced

- **Every e2e payload is validated against the whole schema.** The e2e suite
  records every contract payload it sees when `UNSTYLED_PAYLOAD_DIR` is set: those
  JSON clients check with `assertValidLoginPayload`, and those the fixture
  SPA fetches during browser tests. Responses a test fakes with `page.route`
  are left out. After the suite, `npm run check:payloads` validates each one
  with ajv (draft 2020-12, strict mode apart from `strictRequired` and
  `strictTypes`), per-page rules included. CI fails on any rejected payload.
- **Every message is where the contract puts it.** The same check fails when a
  name in a payload's `fieldErrors` is not a visible field in its `form.fields`,
  when an error is in both `fieldErrors` and `messages`, and on the other
  [message rules](#messages-and-errors) the schema leaves open.
- **Every page has its title, and keys line up with their texts.** The same check fails on a page the SPA renders
  without the [`title`](#common-response-envelope) it should have, on a
  page that sets `titleFromMessages` when its title is not the text of
  `messages`, and on a list of keys that is not as long as its list of texts.
- **Every SPA-rendered alias must be exercised.** The check also fails when an
  alias listed in [`spa-page-aliases.json`](../../packages/contract/schema/spa-page-aliases.json), the
  aliases the provider renders in the SPA, never appears as `handoff: "spa"`
  in the run. The script names each exemption with its reason. `error` is one:
  Keycloak answers JSON clients' errors itself (see
  [Keycloak's error responses](#keycloaks-error-responses)), so the builder is
  covered by unit tests only.
- **Provider and schema stay in step.** JUnit parity tests check that every
  alias the provider can emit is in the schema's `page` enum, and that
  `spa-page-aliases.json` is exactly the provider router's list. A JUnit test
  also checks that the filter's `{"redirect"}` and `{"formPost"}` bodies match
  the schema's terminal steps.
- **The types follow the schema.** `npm run check:types` regenerates the
  [TypeScript types](#typescript-types) and fails when they differ from the
  checked-in file, so a schema change comes with its regenerated types.

Not covered: a page no e2e test reaches is never validated. `error` is
covered by unit tests, as above. A realm's own templates reach
clients as `custom-form` or `unavailable`, and the e2e fixture's custom
required action exercises both. [Page coverage](#page-coverage) lists the
tests for each alias.
