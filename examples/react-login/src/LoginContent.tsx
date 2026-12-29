import { useEffect, useRef, type FormEventHandler } from "react";
import type { LoginState } from "@sofired/unstyled-keycloak-client";
import { english } from "./fieldwork/english";
import { Step } from "./Step";
import type { LoginFlow } from "./useLoginFlow";

export function LoginContent({ flow, onSubmit, links }: {
  flow: LoginFlow;
  onSubmit: FormEventHandler<HTMLFormElement>;
  links: NonNullable<LoginState["links"]>;
}) {
  const { state, unsupported, stepId } = flow;
  const recoveryLink = state.page?.page === "login" && state.page.form
    ? links.find((link) => link.type === "reset-credentials")
    : undefined;
  const signInForm = state.page?.page === "login" && Boolean(state.page.form || state.actions?.length);
  return (
    <>
      {unsupported && <p className="note">This example can’t complete this step. Return to the app where you started and try another sign-in method if one is available.</p>}
      {state.page && !unsupported && (
        <Step key={stepId} state={state} onSubmit={onSubmit} recoveryLink={recoveryLink} />
      )}
      <Notice state={state} showStatus={unsupported || !signInForm} />
      {state.page && !unsupported && <SignInLinks links={links.filter((link) => link !== recoveryLink)} />}
    </>
  );
}

function Notice({ state, showStatus }: { state: LoginState; showStatus: boolean }) {
  const status =
    state.status === "idle" || state.status === "loading" ? "Loading…"
    : state.status === "submitting" ? "Submitting…"
    : state.status === "navigating" ? (state.reason === "complete" ? "Signing you in…" : "Continuing in Keycloak…")
    : "";
  const error = state.status === "error" ? state.error : undefined;
  const retry = error?.retry;
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = retryButton.current;
    if (!retry || !button) return;
    button.focus({ preventScroll: true });
    const { top, bottom } = button.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) button.scrollIntoView({ block: "center" });
  }, [retry]);
  return (
    <>
      {/* Always mounted, so a screen reader announces each change of its text. */}
      {showStatus && <p role="status" className="status" {...english}>{status}</p>}
      {error && (
        // An expired session's message is Keycloak's own text.
        <div className="alert retry-notice" {...(error.code === "expired-or-invalid" ? undefined : english)}>
          <span role="alert">{error.message}</span>
          {retry && <button ref={retryButton} onClick={() => void retry()}>Retry</button>}
        </div>
      )}
    </>
  );
}

function SignInLinks({ links }: { links: NonNullable<LoginState["links"]> }) {
  if (!links.length) return null;
  return (
    <ul className="links">
      {links.map((link, i) => {
        const provider = link.type.startsWith("idp-");
        const recovery = link.type === "reset-credentials";
        return (
          <li key={i} className={provider ? "provider-link" : recovery ? "recovery-link" : undefined}>
            <a href={link.href}>{provider ? <span {...english}>Sign in with <bdi>{link.label}</bdi></span> : link.label}</a>
          </li>
        );
      })}
    </ul>
  );
}
