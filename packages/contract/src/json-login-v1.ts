/* eslint-disable */
/**
 * Generated from packages/contract/schema/json-login-v1.schema.json by
 * scripts/json-login-types.mjs in the same package. Do not edit it by hand:
 * change the schema and run `npm run generate:types --workspace
 * @sofired/unstyled-keycloak-contract`.
 *
 * Schema sha256: 755b378ca5cdd2643ad0d66f82e8fdc411238c5fd20e2f0206fd71fce7b3dc78
 *
 * `JsonLoginPayload` is the union of every page, discriminated on `page`.
 * `TerminalStep` is the other body a JSON login request can end in.
 */

/**
 * Machine-readable schema for provider-emitted JSON login payloads. Unknown additional properties are allowed for additive v1 compatibility.
 */
export type JsonLoginPayload =
  | LoginPage
  | RegisterPage
  | ResetPasswordPage
  | OtpPage
  | WebauthnSpaPage
  | WebauthnBrowserPage
  | VerifyEmailPage
  | IdpLinkConfirmSpaPage
  | IdpLinkConfirmBrowserPage
  | IdpLinkOverrideSpaPage
  | IdpLinkOverrideBrowserPage
  | IdpLinkEmailSpaPage
  | IdpLinkEmailBrowserPage
  | OauthGrantPage
  | InfoPage
  | ErrorPage
  | UpdatePasswordPage
  | UpdateProfileSpaPage
  | UpdateProfileBrowserPage
  | ExpiredPage
  | CodePage
  | X509ConfirmSpaPage
  | X509ConfirmBrowserPage
  | SamlPostFormSpaPage
  | SamlPostFormBrowserPage
  | DeviceVerifyUserCodeSpaPage
  | DeviceVerifyUserCodeBrowserPage
  | RecoveryCodesPage
  | RecoveryCodesConfigSpaPage
  | RecoveryCodesConfigBrowserPage
  | FrontchannelLogoutPage
  | LogoutConfirmPage
  | SelectAuthenticatorPage
  | WebauthnRegisterSpaPage
  | WebauthnRegisterBrowserPage
  | WebauthnErrorPage
  | TermsPage
  | DeleteCredentialPage
  | DeleteAccountConfirmPage
  | SelectOrganizationSpaPage
  | SelectOrganizationBrowserPage
  | LinkIdpActionSpaPage
  | LinkIdpActionBrowserPage
  | CustomFormPage
  | UnavailablePage;
export type LoginPage = PageBase & {
  page: "login";
  capabilities: {
    registrationAllowed: boolean;
    rememberMe: boolean;
    resetPasswordAllowed: boolean;
    loginWithEmailAllowed: boolean;
    registrationEmailAsUsername: boolean;
    [k: string]: unknown;
  };
  form: Form;
  [k: string]: unknown;
};
/**
 * A general message, with its type.
 */
export type PageMessage = Message & {
  type: "error" | "warning" | "info" | "success";
  [k: string]: unknown;
};
/**
 * The text's key in Keycloak's message bundle, for a client that writes its own text. Absent when the text is not exactly one message from the bundle. See 'Message keys for labels and titles' in json-login-v1.md.
 */
export type MessageKey = string;
/**
 * The values Keycloak put in the text, by position: args[0] is {0}. One the text does not use is null. Absent when the text uses none.
 */
export type MessageArgs = (string | number | boolean | null)[];
export type RegisterPage = PageBase & {
  page: "register";
  capabilities: {
    registrationEmailAsUsername: boolean;
    verifyEmail: boolean;
    passwordRequired: boolean;
    [k: string]: unknown;
  };
  form: Form;
  [k: string]: unknown;
};
export type ResetPasswordPage = PageBase & {
  page: "reset-password";
  form: Form;
  [k: string]: unknown;
};
export type OtpPage = PageBase & {
  page: "otp";
  pageId: "LOGIN_TOTP" | "LOGIN_CONFIG_TOTP" | "LOGIN_RESET_OTP";
  form: Form;
  [k: string]: unknown;
};
export type WebauthnSpaPage = PageBase & {
  page: "webauthn";
  handoff: "spa";
  form: Form;
  webauthn: WebauthnGet;
  [k: string]: unknown;
};
export type WebauthnGet = Webauthn & {
  ceremony?: "get";
  [k: string]: unknown;
};
export type WebauthnBrowserPage = PageBase & {
  page: "webauthn";
  handoff: "browser";
  form: Form;
  [k: string]: unknown;
};
export type VerifyEmailPage = PageBase & {
  page: "verify-email";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type IdpLinkConfirmSpaPage = PageBase & {
  page: "idp-link-confirm";
  handoff: "spa";
  pageId: string;
  identityProvider: {
    alias: string;
    displayName: string;
    [k: string]: unknown;
  };
  form: Form;
  [k: string]: unknown;
};
export type IdpLinkConfirmBrowserPage = PageBase & {
  page: "idp-link-confirm";
  handoff: "browser";
  pageId: string;
  [k: string]: unknown;
};
export type IdpLinkOverrideSpaPage = PageBase & {
  page: "idp-link-override";
  handoff: "spa";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  identityProvider: {
    alias: string;
    displayName: string;
    [k: string]: unknown;
  };
  form: Form;
  [k: string]: unknown;
};
export type IdpLinkOverrideBrowserPage = PageBase & {
  page: "idp-link-override";
  handoff: "browser";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type IdpLinkEmailSpaPage = PageBase & {
  page: "idp-link-email";
  handoff: "spa";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  identityProvider: {
    alias: string;
    displayName: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
export type IdpLinkEmailBrowserPage = PageBase & {
  page: "idp-link-email";
  handoff: "browser";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type OauthGrantPage = PageBase & {
  page: "oauth-grant";
  form: Form;
  scopes: {
    consentScreenText: string;
    consentScreenTextKey?: MessageKey;
    consentScreenTextArgs?: MessageArgs;
    dynamicScopeParameter?: string;
    [k: string]: unknown;
  }[];
  [k: string]: unknown;
};
export type InfoPage = PageBase & {
  page: "info";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type ErrorPage = PageBase & {
  page: "error";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type UpdatePasswordPage = PageBase & {
  page: "update-password";
  form: Form;
  /**
   * Absolute GET URL for resuming this email-linked password update in its current browser session. Carries no email token or form submission parameters.
   */
  resumeUrl?: string;
  [k: string]: unknown;
};
export type UpdateProfileSpaPage = PageBase & {
  page: "update-profile";
  handoff: "spa";
  pageId: string;
  form: Form;
  [k: string]: unknown;
};
export type UpdateProfileBrowserPage = PageBase & {
  page: "update-profile";
  handoff: "browser";
  pageId: string;
  [k: string]: unknown;
};
export type ExpiredPage = PageBase & {
  page: "expired";
  pageId: string;
  restartPath: string | null;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type CodePage = PageBase & {
  page: "code";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type X509ConfirmSpaPage = PageBase & {
  page: "x509-confirm";
  handoff: "spa";
  pageId: string;
  form: Form;
  /**
   * The certificate Keycloak's X.509 authenticator read, and the user it identified. Present on x509-confirm. Keys without a value are omitted, never null.
   */
  x509: {
    /**
     * The certificate's subject DN. Omitted when there is none (Keycloak's page then shows 'No certificate').
     */
    subjectDN?: string;
    /**
     * The user the certificate maps to, or Keycloak's 'unknown user' on its failure pages. Present when Keycloak's template shows the user and Cancel.
     */
    username?: string;
    /**
     * Keycloak's isUserEnabled value. false on the failure pages, which the template still renders like the success page.
     */
    userEnabled?: boolean;
    [k: string]: unknown;
  };
  /**
   * The page's heading, as Keycloak's own page words it. Any title may contain HTML from a realm's message overrides, or values a user typed. Show it as text, or sanitize it before rendering it as HTML.
   */
  title: string;
  [k: string]: unknown;
};
export type X509ConfirmBrowserPage = PageBase & {
  page: "x509-confirm";
  handoff: "browser";
  pageId: string;
  [k: string]: unknown;
};
export type SamlPostFormSpaPage = PageBase & {
  page: "saml-post-form";
  handoff: "spa";
  /**
   * On a saml-post-form page, what the SPA posts to the SP. Empty ({}) when handoff is 'browser'; url and binding are required when it is 'spa'.
   */
  samlPost: {
    url: string;
    binding: "POST";
    SAMLResponse?: string;
    SAMLRequest?: string;
    relayState?: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
export type SamlPostFormBrowserPage = PageBase & {
  page: "saml-post-form";
  handoff: "browser";
  /**
   * On a saml-post-form page, what the SPA posts to the SP. Empty ({}) when handoff is 'browser'; url and binding are required when it is 'spa'.
   */
  samlPost: {
    url?: string;
    binding?: "POST";
    SAMLResponse?: string;
    SAMLRequest?: string;
    relayState?: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
export type DeviceVerifyUserCodeSpaPage = PageBase & {
  page: "device-verify-user-code";
  handoff: "spa";
  pageId: string;
  form: Form;
  [k: string]: unknown;
};
export type DeviceVerifyUserCodeBrowserPage = PageBase & {
  page: "device-verify-user-code";
  handoff: "browser";
  pageId: string;
  [k: string]: unknown;
};
export type RecoveryCodesPage = PageBase & {
  page: "recovery-codes";
  form: Form;
  [k: string]: unknown;
};
export type RecoveryCodesConfigSpaPage = PageBase & {
  page: "recovery-codes-config";
  handoff: "spa";
  form: Form;
  recoveryCodes: string[];
  [k: string]: unknown;
};
export type RecoveryCodesConfigBrowserPage = PageBase & {
  page: "recovery-codes-config";
  handoff: "browser";
  [k: string]: unknown;
};
export type FrontchannelLogoutPage = PageBase & {
  page: "frontchannel-logout";
  pageId: string;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links: Link[];
  [k: string]: unknown;
};
export type LogoutConfirmPage = PageBase & {
  page: "logout-confirm";
  form: Form;
  [k: string]: unknown;
};
export type SelectAuthenticatorPage = PageBase & {
  page: "select-authenticator";
  form: Form;
  [k: string]: unknown;
};
export type WebauthnRegisterSpaPage = PageBase & {
  page: "webauthn-register";
  handoff: "spa";
  template: string;
  mode: "register";
  form: Form;
  webauthn: WebauthnCreate;
  [k: string]: unknown;
};
export type WebauthnCreate = Webauthn & {
  ceremony?: "create";
  [k: string]: unknown;
};
export type WebauthnRegisterBrowserPage = PageBase & {
  page: "webauthn-register";
  handoff: "browser";
  template: string;
  mode: "register";
  form: Form;
  [k: string]: unknown;
};
export type WebauthnErrorPage = PageBase & {
  page: "webauthn-error";
  form: Form;
  [k: string]: unknown;
};
export type TermsPage = PageBase & {
  page: "terms";
  form: Form;
  /**
   * The page's heading, as Keycloak's own page words it. Any title may contain HTML from a realm's message overrides, or values a user typed. Show it as text, or sanitize it before rendering it as HTML.
   */
  title: string;
  terms: {
    title: string;
    titleKey?: MessageKey;
    titleArgs?: MessageArgs;
    text: string;
    textKey?: MessageKey;
    textArgs?: MessageArgs;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
export type DeleteCredentialPage = PageBase & {
  page: "delete-credential";
  form: Form;
  /**
   * The page's heading, as Keycloak's own page words it. Any title may contain HTML from a realm's message overrides, or values a user typed. Show it as text, or sanitize it before rendering it as HTML.
   */
  title: string;
  [k: string]: unknown;
};
export type DeleteAccountConfirmPage = PageBase & {
  page: "delete-account-confirm";
  form: Form;
  /**
   * The page's heading, as Keycloak's own page words it. Any title may contain HTML from a realm's message overrides, or values a user typed. Show it as text, or sanitize it before rendering it as HTML.
   */
  title: string;
  [k: string]: unknown;
};
export type SelectOrganizationSpaPage = PageBase & {
  page: "select-organization";
  handoff: "spa";
  form: Form;
  organizations: {
    alias: string;
    name?: string | null;
    domains?: string[];
    [k: string]: unknown;
  }[];
  [k: string]: unknown;
};
export type SelectOrganizationBrowserPage = PageBase & {
  page: "select-organization";
  handoff: "browser";
  [k: string]: unknown;
};
export type LinkIdpActionSpaPage = PageBase & {
  page: "link-idp-action";
  handoff: "spa";
  form: Form;
  identityProvider: {
    alias: string;
    displayName: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
export type LinkIdpActionBrowserPage = PageBase & {
  page: "link-idp-action";
  handoff: "browser";
  [k: string]: unknown;
};
export type CustomFormPage = PageBase & {
  page: "custom-form";
  template: string;
  [k: string]: unknown;
};
export type UnavailablePage = PageBase & {
  page: "unavailable";
  /**
   * On the unavailable page: why the provider could not give a complete page.
   */
  error: "unsupported_page" | "incomplete_page" | "render_failed";
  [k: string]: unknown;
};

export interface PageBase {
  page:
    | "login"
    | "register"
    | "reset-password"
    | "otp"
    | "webauthn"
    | "verify-email"
    | "idp-link-confirm"
    | "idp-link-override"
    | "idp-link-email"
    | "oauth-grant"
    | "info"
    | "error"
    | "update-password"
    | "update-profile"
    | "expired"
    | "code"
    | "x509-confirm"
    | "saml-post-form"
    | "device-verify-user-code"
    | "recovery-codes"
    | "recovery-codes-config"
    | "frontchannel-logout"
    | "logout-confirm"
    | "select-authenticator"
    | "webauthn-register"
    | "webauthn-error"
    | "terms"
    | "delete-credential"
    | "delete-account-confirm"
    | "select-organization"
    | "link-idp-action"
    | "custom-form"
    | "unavailable";
  /**
   * Contract identifier, emitted in every payload. Optional for compatibility with providers that predate it. A consumer that does not recognise the value must not render the payload; see 'Versioning and compatibility' in json-login-v1.md.
   */
  contractVersion?: "json-login-v1";
  /**
   * Absolute form/action target. Omitted when Keycloak exposes none; never null.
   */
  actionUrl?: string;
  /**
   * The page's general messages, in Keycloak's order. An error on a visible form field is in fieldErrors instead.
   */
  messages: PageMessage[];
  /**
   * Errors by the name of a visible field in form.fields. Each error appears here or in messages, never in both.
   */
  fieldErrors: {
    [k: string]: Message[];
  };
  /**
   * Current authentication execution. Omitted when not available; never null.
   */
  execution?: string;
  accessCode?: string;
  realm?: string;
  clientId?: string;
  locale?: Locale;
  detachedAuthSession: boolean;
  pageId?: string;
  groups?: {
    name: string;
    displayHeader?: string;
    displayHeaderKey?: MessageKey;
    displayHeaderArgs?: MessageArgs;
    displayDescription?: string;
    displayDescriptionKey?: MessageKey;
    displayDescriptionArgs?: MessageArgs;
    [k: string]: unknown;
  }[];
  template?: string;
  restartPath?: unknown;
  /**
   * Typed links Keycloak's template offers on the page: continuations of a result page or verify-email, or a sign-in page's registration and password-reset links. Follow each as a top-level navigation the user chooses; on a result page an empty array is a terminal state.
   */
  links?: Link[];
  email?: string;
  instruction?: string;
  instructionKey?: MessageKey;
  instructionArgs?: MessageArgs;
  requiredActions?: string[];
  /**
   * The message key of each entry of requiredActions, by position; null for one without a key. Absent when none has one.
   */
  requiredActionsKeys?: (string | null)[];
  capabilities?: {
    [k: string]: unknown;
  };
  terms?: {
    title: string;
    titleKey?: MessageKey;
    titleArgs?: MessageArgs;
    text: string;
    textKey?: MessageKey;
    textArgs?: MessageArgs;
    [k: string]: unknown;
  };
  /**
   * The certificate Keycloak's X.509 authenticator read, and the user it identified. Present on x509-confirm. Keys without a value are omitted, never null.
   */
  x509?: {
    /**
     * The certificate's subject DN. Omitted when there is none (Keycloak's page then shows 'No certificate').
     */
    subjectDN?: string;
    /**
     * The user the certificate maps to, or Keycloak's 'unknown user' on its failure pages. Present when Keycloak's template shows the user and Cancel.
     */
    username?: string;
    /**
     * Keycloak's isUserEnabled value. false on the failure pages, which the template still renders like the success page.
     */
    userEnabled?: boolean;
    [k: string]: unknown;
  };
  form?: Form;
  formData?: {
    [k: string]: unknown;
  };
  attributes?: {
    [k: string]: unknown;
  };
  socialProviders?: SocialProvider[];
  passkey?: Passkey;
  setup?: OtpSetup;
  credentialOptions?: CredentialOption[];
  showTryAnotherWayLink?: boolean;
  showUsername?: boolean;
  showResetCredentials?: boolean;
  attemptedUsername?: string | null;
  secondaryActions?: SecondaryAction[];
  authenticators?: Authenticator[];
  shouldDisplayAuthenticators?: boolean;
  mode?: "register" | "register-passwordless";
  options?: AuthenticationOption[];
  remainingCodeCount?: number;
  generatedAt?: number;
  recoveryCodes?: string[];
  /**
   * Whether a login SPA can complete this step ('spa') or should send the top-level browser to browserUrl so Keycloak renders it ('browser').
   */
  handoff: "spa" | "browser";
  /**
   * For handoff 'browser': absolute URL that re-renders this step as Keycloak HTML on GET. Omitted when no safe re-render URL exists; never null.
   */
  browserUrl?: string;
  client?: string;
  scopes?: {
    consentScreenText: string;
    consentScreenTextKey?: MessageKey;
    consentScreenTextArgs?: MessageArgs;
    dynamicScopeParameter?: string;
    [k: string]: unknown;
  }[];
  /**
   * On a saml-post-form page, what the SPA posts to the SP. Empty ({}) when handoff is 'browser'; url and binding are required when it is 'spa'.
   */
  samlPost?: {
    url?: string;
    binding?: "POST";
    SAMLResponse?: string;
    SAMLRequest?: string;
    relayState?: string;
    [k: string]: unknown;
  };
  webauthn?: Webauthn;
  code?: {
    success: boolean;
    code?: string;
    error?: string;
    [k: string]: unknown;
  };
  /**
   * The page's heading, as Keycloak's own page words it. Any title may contain HTML from a realm's message overrides, or values a user typed. Show it as text, or sanitize it before rendering it as HTML.
   */
  title?: string;
  titleKey?: MessageKey;
  titleArgs?: MessageArgs;
  /**
   * True when the title is the text of messages, on an info page that has no header of its own. Keycloak's own page shows that text twice, as the heading and below it. To show it once, skip messages when this is true.
   */
  titleFromMessages?: boolean;
  frontChannelLogout?: {
    name: string;
    url: string;
    [k: string]: unknown;
  }[];
  identityProvider?: {
    alias: string;
    displayName: string;
    [k: string]: unknown;
  };
  credentialLabel?: string;
  consequences?: string[];
  /**
   * The message key of each entry of consequences, by position; null for one without a key. Absent when none has one.
   */
  consequencesKeys?: (string | null)[];
  finalConfirmation?: string;
  finalConfirmationKey?: MessageKey;
  finalConfirmationArgs?: MessageArgs;
  organizations?: {
    alias: string;
    name?: string | null;
    domains?: string[];
    [k: string]: unknown;
  }[];
  /**
   * On the unavailable page: why the provider could not give a complete page.
   */
  error?: "unsupported_page" | "incomplete_page" | "render_failed";
  /**
   * On the unavailable page: the alias of the page that could not be completed.
   */
  pageAlias?: string;
  [k: string]: unknown;
}
/**
 * A Keycloak message. See 'Messages and errors' in json-login-v1.md.
 */
export interface Message {
  /**
   * The message in the page's language, ready to show as plain text.
   */
  text: string;
  /**
   * The message's key in Keycloak's message bundle, for a client that writes its own text. Absent when the text did not come from the bundle.
   */
  key?: string;
  /**
   * The values Keycloak put in the text, by position: args[0] is {0}. One the text does not use is null. Absent when the text uses none.
   */
  args?: (string | number | boolean | null)[];
  [k: string]: unknown;
}
/**
 * The language Keycloak resolved for this render and the realm's supported locales. Present when the realm has internationalization enabled; absent otherwise, when Keycloak renders in English. See 'Locale' in json-login-v1.md.
 */
export interface Locale {
  /**
   * BCP 47 language tag of the locale the page's texts are in, for example 'de' or 'pt-BR'.
   */
  current: string;
  /**
   * Whether the current locale is written right to left.
   */
  rtl: boolean;
  /**
   * The realm's supported locales, ordered by label as Keycloak's language menu orders them.
   */
  supported: SupportedLocale[];
  [k: string]: unknown;
}
export interface SupportedLocale {
  /**
   * BCP 47 language tag, as the realm lists it.
   */
  languageTag: string;
  /**
   * The locale's name as Keycloak's language menu shows it, in the current locale: the theme's locale_<tag> message, else the tag. Plain text.
   */
  label: string;
  /**
   * Absolute URL that renders the current step in this locale (Keycloak's language-menu link, with kc_locale). Fetch it with Accept: application/json after the same check as actionUrl. Omitted on result pages and saml-post-form, and on the pages of an email action link, where Keycloak copies the action token into the link as key or token. A missing url means the language cannot be switched from this page.
   */
  url?: string;
  [k: string]: unknown;
}
export interface Link {
  type: "back-to-application" | "proceed" | "restart" | "continue" | "resend" | "register" | "reset-credentials";
  url: string;
  label: string;
  labelKey?: MessageKey;
}
export interface Form {
  method: "POST" | "GET";
  submitLabel: string;
  submitLabelKey?: MessageKey;
  submitLabelArgs?: MessageArgs;
  fields: Field[];
  submitName?: string;
  submitValue?: string;
  [k: string]: unknown;
}
export interface Field {
  name: string;
  type: string;
  label?: string;
  labelKey?: MessageKey;
  labelArgs?: MessageArgs;
  /**
   * On a password field: the label of a button that shows what the user typed.
   */
  showLabel?: string;
  showLabelKey?: MessageKey;
  showLabelArgs?: MessageArgs;
  /**
   * On a password field: the label of the same button while the text is shown.
   */
  hideLabel?: string;
  hideLabelKey?: MessageKey;
  hideLabelArgs?: MessageArgs;
  required: boolean;
  autocomplete?: string | null;
  value?: string;
  checked?: boolean;
  readOnly?: boolean;
  multivalued?: boolean;
  values?: string[];
  options?: {
    value: string;
    label: string;
    labelKey?: MessageKey;
    labelArgs?: MessageArgs;
    [k: string]: unknown;
  }[];
  group?: string;
  placeholder?: string;
  placeholderKey?: MessageKey;
  placeholderArgs?: MessageArgs;
  helpTextBefore?: string;
  helpTextBeforeKey?: MessageKey;
  helpTextBeforeArgs?: MessageArgs;
  helpTextAfter?: string;
  helpTextAfterKey?: MessageKey;
  helpTextAfterArgs?: MessageArgs;
  constraints?: {
    [k: string]: unknown;
  };
  validators?: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface SocialProvider {
  alias: string;
  providerId: string;
  displayName: string;
  loginUrl: string;
  iconClasses: string | null;
  [k: string]: unknown;
}
/**
 * On login, when the realm offers passkeys: start navigator.credentials.get() with webauthn.publicKey and this mediation (conditional: through the username field's autofill), and post the result in form's hidden fields to the page's actionUrl. The page's own form keeps working alongside it.
 */
export interface Passkey {
  mediation: "conditional" | "none" | "optional" | "required" | "silent";
  authenticatorAttachment?: string;
  webauthn: Webauthn;
  form: Form;
  [k: string]: unknown;
}
/**
 * Options for the browser's WebAuthn API on webauthn and webauthn-register, and in login's passkey block. publicKey is PublicKeyCredentialRequestOptionsJSON (ceremony get) or PublicKeyCredentialCreationOptionsJSON (ceremony create): binary values are base64url strings, timeout is in milliseconds.
 */
export interface Webauthn {
  ceremony: "get" | "create";
  isUserIdentified?: boolean;
  publicKey: {
    challenge: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface OtpSetup {
  enabled: boolean;
  secretEncoded: string;
  qrCode: string;
  manualUrl: string;
  qrUrl: string;
  supportedApplications: unknown[];
  policy: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface CredentialOption {
  id: string;
  label: string | null;
  [k: string]: unknown;
}
export interface SecondaryAction {
  name: string;
  type: "submit";
  label: string;
  labelKey?: MessageKey;
  labelArgs?: MessageArgs;
  value: string;
  [k: string]: unknown;
}
export interface Authenticator {
  credentialId: string;
  label: string;
  labelKey?: MessageKey;
  labelArgs?: MessageArgs;
  createdAt: unknown;
  transports?: unknown;
  transportIcon?: string | null;
  [k: string]: unknown;
}
export interface AuthenticationOption {
  executionId: string;
  displayName: string;
  helpText: string;
  /**
   * displayName as text in the page's language.
   */
  label?: string;
  labelKey?: MessageKey;
  labelArgs?: MessageArgs;
  /**
   * helpText as text in the page's language.
   */
  description?: string;
  descriptionKey?: MessageKey;
  descriptionArgs?: MessageArgs;
  iconCssClass: string;
  [k: string]: unknown;
}
/**
 * The body the terminal response filter answers a JSON client with, in place of Keycloak's redirect or form_post page.
 */
export type TerminalStep = RedirectStep | FormPostStep;

/**
 * Terminal step: the final redirect of a login, handed to a JSON client as data by the terminal response filter. Not a page: it carries no page or contractVersion, and is not part of the page union.
 */
export interface RedirectStep {
  /**
   * Absolute URL Keycloak sent as the Location of a redirect that leaves the realms path. Navigate the top-level browser to it after the scheme check.
   */
  redirect: string;
}
/**
 * Terminal step: the form_post page of a login, handed to a JSON client as data by the terminal response filter. Not a page: it carries no page or contractVersion, and is not part of the page union.
 */
export interface FormPostStep {
  formPost: {
    /**
     * Absolute URL to POST to, after the scheme check.
     */
    url: string;
    /**
     * The form's hidden inputs, in page order.
     */
    fields: {
      [k: string]: string;
    };
  };
}
