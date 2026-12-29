import { useEffect, useRef } from "react";
import { LoginContent } from "../LoginContent";
import { useLoginFlow } from "../useLoginFlow";
import { demoAuthorizationUrl, directDemoEntry } from "./demoAuth";
import { english } from "./english";
import { useDemoRecovery } from "./useDemoRecovery";

export function Fieldwork() {
  const flow = useLoginFlow();
  const { state, page, complete } = flow;
  const recovery = useDemoRecovery(flow);
  const heading = useRef<HTMLHeadingElement>(null);
  const links = state.links ?? [];
  const signIn = page?.page === "login";
  const registration = page?.page === "register";
  const expired = state.status === "error" && state.error.code === "expired-or-invalid";

  const signup = signIn ? links.find((link) => link.type === "register") : undefined;
  const restart = registration || page?.page === "reset-password" || page?.page === "otp"
    ? links.find((link) => link.type === "restart")
    : undefined;
  const backToSignIn = recovery.freshSignIn ? demoAuthorizationUrl() : restart?.href;
  const formLinks = signIn
    ? links.filter((link) => link !== signup && !link.type.startsWith("idp-"))
    : links.filter((link) => link !== restart);

  let notice: { title: string; text: string; links?: readonly { href: string; label: string }[] } | undefined;
  if (complete) {
    notice = { title: flow.title, text: "Use your browser’s Back button to return to the page that opened sign-in." };
  } else if (recovery.interrupted) {
    notice = {
      title: "Password reset interrupted",
      text: "We couldn’t resume your password reset. Request a new email to continue.",
      links: [{ href: demoAuthorizationUrl("forgot-credentials"), label: "Request another reset link" }],
    };
  } else if (expired) {
    notice = {
      title: "Sign-in session ended",
      text: directDemoEntry ? "Start a new Fieldwork sign-in to continue."
        : "This sign-in session has expired or can’t be resumed. Start a new sign-in from your app.",
      links: directDemoEntry ? [{ href: demoAuthorizationUrl(), label: "Start a new Fieldwork sign-in" }] : undefined,
    };
  } else if (recovery.sent) {
    notice = {
      title: "Check your email",
      text: "If the email matches an account, you’ll receive a password reset link. Check your spam folder if it doesn’t arrive.",
      links: [
        { href: links.find(({ type }) => type === "reset-credentials")?.href ?? demoAuthorizationUrl("forgot-credentials"),
          label: "Request another reset link" },
        { href: recovery.sent, label: "Back to sign in" },
      ],
    };
  }

  const title = notice?.title ?? flow.title;
  const focusHeading = !complete && (Boolean(notice) || page?.page === "expired" || page?.page === "info");
  useEffect(() => {
    document.title = `${title} | Fieldwork`;
    if (focusHeading) heading.current?.focus();
  }, [title, focusHeading]);

  const locale = notice ? undefined : flow.locale;
  const language = locale?.current ?? "en";
  const direction = locale?.rtl ? "rtl" : "ltr";
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = direction;
  }, [language, direction]);

  return (
    <div className={registration ? "fieldwork fieldwork-registration" : "fieldwork"}>
      <header className="fieldwork-header" {...english}>
        <div className="fieldwork-bar">
          <span className="fieldwork-wordmark">
            <span className="fieldwork-mark" aria-hidden="true" />
            Fieldwork
          </span>
          {signup && !notice && <a href={signup.href}>Sign up</a>}
          {backToSignIn && <a href={backToSignIn}>Back to sign in</a>}
        </div>
      </header>
      <main className="fieldwork-main" aria-labelledby="auth-title">
        <h1 id="auth-title" ref={heading} tabIndex={-1}>{title}</h1>
        {notice
          ? <div className="recovery-link recovery-actions">
              <p>{notice.text}</p>
              {notice.links?.map(({ href, label }) => <a key={href} href={href}>{label}</a>)}
            </div>
          : <LoginContent flow={flow} onSubmit={recovery.submitForm} links={formLinks} />}
      </main>
    </div>
  );
}
