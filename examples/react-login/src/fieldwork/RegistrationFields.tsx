import { useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import type { FieldOf } from "../Field";
import { english } from "./english";

const registrationProfileFields = new Set(["firstName", "lastName", "email"]);
type RegistrationPanel = "Profile" | "Account";
type Control = HTMLInputElement | HTMLSelectElement;
const accountEntry = "fieldworkRegistrationAccount";

export function RegistrationFields({ fields, actions, submitting, reenterPassword, onProfileValidation }: {
  fields: readonly { field: FieldOf; render: (passwordVisible?: boolean) => ReactNode; hasError: boolean }[];
  actions: ReactNode;
  submitting: boolean;
  reenterPassword: boolean;
  onProfileValidation: (errors: Record<string, string>) => void;
}) {
  const hidden = fields.filter(({ field }) => field.type === "hidden");
  const visible = fields.filter(({ field }) => field.type !== "hidden");
  const profile = visible.filter(({ field }) => registrationProfileFields.has(field.name));
  const account = visible.filter(({ field }) => !registrationProfileFields.has(field.name));
  const passwordStep = account.every(({ field }) => field.name === "password" || field.name === "password-confirm");
  const profileRejected = profile.some(({ hasError }) => hasError);
  const showLabel = fields.find(({ field }) => field.type === "password")?.field.showLabel;
  const [showPasswords, setShowPasswords] = useState(false);
  const [panel, setPanel] = useState<RegistrationPanel>(() => account.some(({ hasError }) => hasError) &&
    !profileRejected ? "Account" : "Profile");
  const [returnedToProfile, setReturnedToProfile] = useState(() =>
    history.state?.[accountEntry] === true && !reenterPassword);
  const profilePanel = useRef<HTMLFieldSetElement>(null);
  const accountPanel = useRef<HTMLFieldSetElement>(null);
  const focusAfterMove = useRef<"heading" | Control | undefined>(undefined);

  useLayoutEffect(() => {
    if (!profile.length || !account.length) return;

    // A reload or fresh server response can start on Profile in the same
    // history entry. Reuse that entry if the user continues again.
    if (panel === "Profile" && history.state?.[accountEntry] === true) {
      history.replaceState({ ...history.state, [accountEntry]: "Profile" }, "");
    }

    const restorePanel = (event: PopStateEvent) => {
      const invalid = profilePanel.current?.querySelector<Control>("input:invalid, select:invalid");
      const showAccount = event.state?.[accountEntry] === true && !invalid && !profileRejected;
      if (!showAccount && event.state?.[accountEntry] === true) {
        history.replaceState({ ...event.state, [accountEntry]: "Profile" }, "");
      }
      const next = showAccount ? "Account" : "Profile";
      if (next === panel) return;
      focusAfterMove.current = "heading";
      setPanel(next);
    };
    window.addEventListener("popstate", restorePanel);
    return () => window.removeEventListener("popstate", restorePanel);
  }, [profile.length, account.length, panel, profileRejected]);

  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    focusAfterMove.current = undefined;
    if (target === "heading") {
      (panel === "Profile" ? profilePanel : accountPanel).current?.querySelector("legend")?.focus();
    } else {
      target?.focus();
    }
  });

  function moveTo(next: RegistrationPanel) {
    focusAfterMove.current = "heading";
    setPanel(next);
  }

  function continueToAccount(event: MouseEvent<HTMLButtonElement>) {
    // Continue is also the browser's default button for Enter on this panel.
    event.preventDefault();
    if (validateProfile()) return;
    if (profileRejected) profilePanel.current?.querySelector<Control>('[aria-invalid="true"]')?.focus();
    else {
      setReturnedToProfile(false);
      // Only the stage goes into history. The mounted form holds the draft.
      const entry = { ...history.state, [accountEntry]: true };
      if (history.state?.[accountEntry]) history.replaceState(entry, "");
      else history.pushState(entry, "");
      moveTo("Account");
    }
  }

  function validateProfile() {
    const invalid = Array.from(profilePanel.current?.querySelectorAll<Control>("input:invalid, select:invalid") ?? []);
    if (invalid[0]) focusAfterMove.current = invalid[0];
    onProfileValidation(Object.fromEntries(invalid.map((field) => [field.name, field.validationMessage])));
    return invalid.length > 0;
  }

  function backToProfile() {
    if (history.state?.[accountEntry]) history.back();
    else moveTo("Profile");
  }

  function revealInvalid(event: FormEvent<HTMLFieldSetElement>) {
    if (panel === "Profile") return;
    // The final submit validates all controls, including the earlier panel.
    event.preventDefault();
    if (!focusAfterMove.current) validateProfile();
    setPanel("Profile");
  }

  const passwordVisibility = showLabel && (
    <label className="registration-password-visibility">
      <input type="checkbox" checked={showPasswords} onChange={(event) => setShowPasswords(event.currentTarget.checked)} />
      {showLabel}
    </label>
  );

  // A realm can supply only one group. In that case there is nothing to stage.
  if (!profile.length || !account.length) {
    return <>{fields.map(({ render }) => render(showPasswords))}{passwordVisibility}{actions}</>;
  }

  return (
    <>
      {hidden.map(({ render }) => render(showPasswords))}
      <fieldset className="registration-panel" hidden={panel !== "Profile"} ref={profilePanel} onInvalid={revealInvalid}>
        <legend tabIndex={-1} {...english}><span>Step 1 of 2</span> Profile</legend>
        {returnedToProfile && <p className="note registration-restart" {...english}>Refreshing clears unsent details. Enter them again to continue.</p>}
        <div className="profile-grid">{profile.map(({ render }) => render(showPasswords))}</div>
        {panel === "Profile" && (
          <div className="auth-actions">
            <button type="submit" formNoValidate className="primary" {...english} onClick={continueToAccount} disabled={submitting}>
              {passwordStep ? "Continue to password" : "Continue to account"}
            </button>
          </div>
        )}
      </fieldset>
      <fieldset className="registration-panel" hidden={panel !== "Account"} ref={accountPanel}>
        <legend tabIndex={-1} {...english}><span>Step 2 of 2</span> {passwordStep ? "Password" : "Account details"}</legend>
        {reenterPassword && <p className="note" {...english}>Re-enter your password and confirmation to finish registering.</p>}
        {account.map(({ render }) => render(showPasswords))}
        {passwordVisibility}
        {panel === "Account" && (
          <div className="auth-actions registration-actions">
            <button type="button" className="secondary" {...english} onClick={backToProfile} disabled={submitting}>
              Back to profile
            </button>
            {actions}
          </div>
        )}
      </fieldset>
    </>
  );
}
