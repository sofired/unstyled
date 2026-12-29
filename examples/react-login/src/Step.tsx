import { useEffect, useRef, type FormEventHandler } from "react";
import type { LoginState } from "@sofired/unstyled-keycloak-client";
import { Field } from "./Field";
import { english } from "./fieldwork/english";
import { RegistrationFields } from "./fieldwork/RegistrationFields";
import { SignInActions } from "./fieldwork/SignInActions";
import { presentStep, type StepState } from "./fieldwork/stepPresentation";
import { useFormValidation } from "./fieldwork/useFormValidation";

export function Step({ state, onSubmit, recoveryLink }: {
  state: StepState;
  onSubmit: FormEventHandler<HTMLFormElement>;
  recoveryLink?: NonNullable<LoginState["links"]>[number];
}) {
  const { page } = state;
  const registration = page.page === "register";
  const submitting = state.status === "submitting";
  const form = useRef<HTMLFormElement>(null);
  const errorSummary = useRef<HTMLParagraphElement>(null);
  const presentation = presentStep(state);
  const validation = useFormValidation(page, onSubmit);

  useEffect(() => {
    // Focus the error or the next task when a new step replaces this form.
    const target = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not([hidden] *)') ??
      errorSummary.current ??
      (page.page === "otp" ? form.current?.querySelector<HTMLElement>('select, input[autocomplete="one-time-code"]') : undefined);
    target?.focus();
  }, [page.page]);

  const fields = presentation.controls.map(({ field, isOtpCode, errors }, index) => {
    const id = `${field.name}-${index}`;
    const feedback = validation.fieldErrors(field.name, errors);
    return {
      field,
      hasError: feedback.hasServerError,
      render: (passwordVisible?: boolean) => (
        <Field key={id} id={id} field={field} inputMode={isOtpCode ? "numeric" : undefined}
          pattern={isOtpCode ? "[0-9]+" : undefined} showRequired={registration} passwordVisible={passwordVisible}
          errors={feedback.errors} announceError={feedback.announceError} />
      ),
    };
  });

  const actions = presentation.actions.map((action, index) => (
    <button key={index} name={action.name || undefined} className={action.primary ? "primary" : "secondary"}
      disabled={submitting} aria-busy={action.primary && presentation.signInProgress ? true : undefined}
      {...(action.primary && presentation.signInProgress ? english : undefined)}>
      {action.label}
    </button>
  ));

  return (
    <>
      {presentation.summary.map((text, index) => (
        <p key={index} role="alert" className="alert" tabIndex={-1} ref={index === 0 ? errorSummary : undefined}>{text}</p>
      ))}
      {presentation.notes.map((text, index) => <p key={index} role="status" className="note">{text}</p>)}
      {presentation.intro && <p className="recovery-intro" {...english}>{presentation.intro}</p>}
      {/* The client reads the native submit event, including the pressed button. */}
      {(page.form || actions.length > 0) && <form ref={form} onSubmit={validation.submit} onInput={validation.edit}>
        {registration
          ? <RegistrationFields fields={fields} actions={actions} submitting={submitting}
              onProfileValidation={validation.setProfileErrors}
              reenterPassword={fields.some(({ field }) => field.name === "password" && field.type === "password") &&
                presentation.hasErrors} />
          : <>
              {fields.map(({ render }) => render())}
              {page.page === "login"
                ? <SignInActions page={page} form={form} recoveryLink={recoveryLink} progress={presentation.signInProgress}>
                    {actions}
                  </SignInActions>
                : <div className="auth-actions">{actions}</div>}
            </>}
      </form>}
    </>
  );
}
