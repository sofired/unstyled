import { useEffect, useState, useSyncExternalStore, type FormEventHandler } from "react";
import { createLoginClient, type SpaPage } from "@sofired/unstyled-keycloak-client";
import { completeAttempt, completedAttempt } from "./authHistory";
import { hasLoginFlow } from "./fieldwork/demoAuth";

// One client per page load. It reads `?flow=` from the address, fetches each
// login step as JSON, and checks every URL before it posts or navigates.
const login = createLoginClient();

// Steps that need more than a form. The fixture SPA shows how to do each one;
// see "What to take from it" in e2e/fixtures/login-ui/README.md.
const NEEDS_MORE = new Set(["webauthn", "webauthn-register", "webauthn-error", "x509-confirm", "saml-post-form", "frontchannel-logout"]);

// A number for each page object the client gives us. Used as the form's React
// key, so every new page gets a fresh form (a wrong password's retry shows an
// empty password field) while the same page keeps what the user typed.
const ids = new WeakMap<object, number>();
let last = 0;
const keyOf = (page: SpaPage) => ids.get(page) ?? (ids.set(page, ++last), last);

export function useLoginFlow() {
  const state = useSyncExternalStore(login.subscribe, login.getState, login.getState);
  const [wasCompleted, setWasCompleted] = useState(completedAttempt);
  useEffect(() => {
    const refreshHistory = () => setWasCompleted(completedAttempt());
    const unregister = login.onBeforeNavigate(({ reason }) => {
      if (reason === "complete") completeAttempt();
    });
    // An earlier page can be restored without mounting React again.
    window.addEventListener("pageshow", refreshHistory);
    if (hasLoginFlow && !completedAttempt()) void login.start();
    return () => {
      window.removeEventListener("pageshow", refreshHistory);
      unregister();
    };
  }, []);

  const complete = wasCompleted || (state.status === "error" && state.error.code === "signed-in");
  const page = complete ? undefined : state.page;
  const unsupported = Boolean(page && (NEEDS_MORE.has(page.page) ||
    (page.page === "otp" && (page.pageId === "LOGIN_CONFIG_TOTP" || page.pageId === "LOGIN_RESET_OTP")) ||
    page.form?.fields.some((field) => field.type === "radio" || field.type === "textarea")));
  // Until the next page is here, the heading stays as it was.
  const [lastPage, setLastPage] = useState(page);
  if (page && page !== lastPage) setLastPage(page);
  const titled = page ?? (complete || state.status === "error" ? undefined : lastPage);
  const title = complete ? "Sign-in complete"
    : unsupported ? "Continue sign-in in your app"
    : titled?.title ?? "Sign in";
  // Keycloak's language, unless the title is this example's own English one.
  const locale = unsupported || !titled?.title ? undefined : titled.locale;
  const submit: FormEventHandler<HTMLFormElement> = (event) => {
    if (page) void login.submit(page, event);
  };

  return { state, page, complete, unsupported, title, locale, stepId: page && keyOf(page), submit };
}

export type LoginFlow = ReturnType<typeof useLoginFlow>;
