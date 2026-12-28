import { useState, type FormEvent, type FormEventHandler } from "react";
import type { SpaPage } from "@sofired/unstyled-keycloak-client";

/** Immediate feedback for Fieldwork's profile and password forms. */
export function useFormValidation(page: SpaPage, onSubmit: FormEventHandler<HTMLFormElement>) {
  const registration = page.page === "register";
  const passwordName = registration ? "password" : page.page === "update-password" ? "password-new" : undefined;
  const [passwordMismatch, setPasswordMismatch] = useState(false);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [editedFields, setEditedFields] = useState<string[]>([]);

  function submit(event: FormEvent<HTMLFormElement>) {
    const password = passwordName && event.currentTarget.elements.namedItem(passwordName);
    const confirmation = event.currentTarget.elements.namedItem("password-confirm");
    if (password instanceof HTMLInputElement && confirmation instanceof HTMLInputElement &&
      password.value !== confirmation.value) {
      event.preventDefault();
      setPasswordMismatch(true);
      confirmation.focus();
      return;
    }
    onSubmit(event);
  }

  function edit(event: FormEvent<HTMLFormElement>) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    const { name, validationMessage } = target;
    if (passwordMismatch && (name === passwordName || name === "password-confirm")) setPasswordMismatch(false);
    if (profileErrors[name]) setProfileErrors({ ...profileErrors, [name]: validationMessage });
    if (registration && page.fieldErrors[name]?.length && !editedFields.includes(name)) {
      setEditedFields([...editedFields, name]);
    }
  }

  function fieldErrors(name: string, errors: readonly string[]) {
    const serverErrors = editedFields.includes(name) ? [] : errors;
    const mismatch = passwordMismatch && name === "password-confirm";
    const localError = mismatch ? "Passwords do not match. Re-enter your confirmation." : profileErrors[name];
    return {
      errors: localError ? [localError] : serverErrors,
      hasServerError: serverErrors.length > 0,
      announceError: mismatch || serverErrors.length > 0,
    };
  }

  return { submit, edit, fieldErrors, setProfileErrors };
}
