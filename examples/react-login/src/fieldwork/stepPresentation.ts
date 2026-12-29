import type { LoginState, Message, SpaPage } from "@sofired/unstyled-keycloak-client";
import { recoveryEmail } from "../authHistory";
import { demoRealm } from "./demoAuth";

export type StepState = Extract<LoginState, { page: SpaPage }>;

/** Whether Keycloak reported an error for the page or one of its fields. */
export function hasErrors(page: SpaPage) {
  return page.messages.some(({ type }) => type === "error") || Object.keys(page.fieldErrors).length > 0;
}

export function presentStep({ page, links, actions, status }: StepState) {
  const fields = page.form?.fields ?? [];
  const registration = page.page === "register";
  const emailAccount = page.capabilities?.registrationEmailAsUsername;
  const emailSignIn = page.page === "login" && emailAccount;
  const emailRecovery = page.page === "reset-password" && page.realm === demoRealm;
  const authenticator = page.page === "otp"
    ? fields.find((field) => field.name === "selectedCredentialId" && field.type === "select")
    : undefined;
  const orderedFields = authenticator ? [authenticator, ...fields.filter((field) => field !== authenticator)] : fields;
  const signInProgress = page.page === "login" && status === "submitting" ? "Signing in…" : "";

  function displayText({ key, text }: Message) {
    if (emailSignIn && key === "invalidUserMessage") {
      return links.some(({ type }) => type === "reset-credentials")
        ? "The email or password is incorrect. Try again or reset your password."
        : "The email or password is incorrect. Try again.";
    }
    if (page.page === "otp" && key === "invalidTotpMessage") {
      return "That code didn’t work. Enter a fresh code from your authenticator app.";
    }
    return text;
  }

  const controls = orderedFields.map((field) => {
    const isOtpCode = page.page === "otp" && field.name === "otp" && field.autocomplete === "one-time-code";
    let input = field;
    // The username field takes an email address in a realm that signs in with one.
    if ((emailSignIn || emailRecovery) && field.name === "username") {
      input = { ...field, type: "email" };
    } else if (registration && field.name === "email") {
      input = { ...field, type: "email" };
    } else if (registration && !field.autocomplete && (field.name === "firstName" || field.name === "lastName")) {
      input = { ...field, autocomplete: field.name === "firstName" ? "given-name" : "family-name" };
    } else if (isOtpCode) {
      input = {
        ...field,
        helpTextBefore: field.helpTextBefore || (authenticator
          ? "Open your authenticator app on the selected device and enter the code it shows."
          : "Open your authenticator app and enter the code it shows."),
      };
    }
    if (page.page === "reset-password" && field.name === "username" && !field.value && recoveryEmail) {
      input = { ...input, value: recoveryEmail };
    }
    // Multiple-device OTP lists its choices on the page.
    const options = field.options ?? (page.page === "otp" && field.name === "selectedCredentialId"
      ? page.credentialOptions?.map(({ id, label }, index) => ({
          value: id,
          label: label?.trim() || `Authenticator ${index + 1}`,
        }))
      : undefined);
    return { field: { ...input, options }, isOtpCode, errors: (page.fieldErrors[field.name] ?? []).map(displayText) };
  });

  // An information page without a header has its messages as its title, which the heading already shows.
  const inTitle = page.page === "info" && page.messages.map(({ text }) => text).join(" ") === page.title;
  const messages = inTitle ? [] : page.messages;

  return {
    summary: messages.filter(({ type }) => type === "error").map(displayText),
    notes: messages.filter(({ type }) => type !== "error").map(displayText),
    hasErrors: hasErrors(page),
    controls,
    actions: actions.map((action) => ({ ...action, label: (action.primary && signInProgress) || action.label })),
    signInProgress,
    intro: emailRecovery ? "If the account exists, we’ll email a reset link." : undefined,
  };
}
