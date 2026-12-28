import { useEffect, useState, type FormEventHandler } from "react";
import type { LoginFlow } from "../useLoginFlow";
import { demoAuthorizationUrl, demoRealm, hasLoginFlow, recoveryEntry, rememberPasswordStep } from "./demoAuth";
import { hasErrors } from "./stepPresentation";

// Keycloak returns a login page with this message after a reset request.
const resetAcknowledgement = "emailSentMessage";

export function useDemoRecovery({ state, page, complete, submit }: LoginFlow) {
  const [resetRestart, setResetRestart] = useState<string>();
  const isResetForm = page?.realm === demoRealm && page.page === "reset-password";
  const emailUpdate = recoveryEntry && page?.page === "update-password";
  const resume = emailUpdate ? page.resumeUrl : undefined;
  const interrupted = recoveryEntry && !complete && (!hasLoginFlow ||
    (state.status === "error" && !state.error.retry) ||
    page?.page === "login" || page?.page === "reset-password" || page?.page === "expired" || page?.page === "error");
  const sent = state.status === "page" && page?.page === "login" && !hasErrors(page) &&
    page.messages.some(({ key }) => key === resetAcknowledgement) ? resetRestart : undefined;

  useEffect(() => {
    if (resume) rememberPasswordStep(resume);
  }, [resume]);

  const submitForm: FormEventHandler<HTMLFormElement> = (event) => {
    if (isResetForm) {
      setResetRestart(state.links?.find((link) => link.type === "restart")?.href ?? demoAuthorizationUrl());
    }
    submit(event);
  };

  return { interrupted, sent, freshSignIn: interrupted || emailUpdate, submitForm };
}
