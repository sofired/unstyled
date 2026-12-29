import type { MouseEvent, ReactNode, RefObject } from "react";
import type { LoginState, SpaPage } from "@sofired/unstyled-keycloak-client";
import { handOffRecoveryEmail } from "../authHistory";
import { DemoGuide } from "./DemoGuide";
import { demoRealm } from "./demoAuth";
import { english } from "./english";
import { useDemoCredentials } from "./useDemoCredentials";

export function SignInActions({ page, form, recoveryLink, progress, children }: {
  page: SpaPage;
  form: RefObject<HTMLFormElement | null>;
  recoveryLink?: NonNullable<LoginState["links"]>[number];
  progress: string;
  children: ReactNode;
}) {
  const demo = useDemoCredentials(form);

  function prefillRecovery(event: MouseEvent<HTMLAnchorElement>) {
    if (!page.capabilities?.registrationEmailAsUsername || event.button !== 0 ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const email = form.current?.elements.namedItem("username");
    handOffRecoveryEmail(email instanceof HTMLInputElement && email.validity.valid ? email.value : "");
  }

  return (
    <>
      {recoveryLink && <div className="recovery-link sign-in-recovery">
        <a href={recoveryLink.href} onClick={prefillRecovery}>{recoveryLink.label}</a>
      </div>}
      <div className="auth-actions">
        <p role="status" {...english} className={progress ? "visually-hidden" : "status demo-fill-status"}>
          {progress || demo.notice}
        </p>
        {children}
      </div>
      {page.realm === demoRealm && <DemoGuide onFill={demo.fill} submitting={Boolean(progress)} />}
    </>
  );
}
