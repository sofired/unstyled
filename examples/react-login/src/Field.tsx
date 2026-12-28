import { useState } from "react";
import type { SpaPage } from "@sofired/unstyled-keycloak-client";

export type FieldOf = NonNullable<SpaPage["form"]>["fields"][number];

/** One field of `form.fields`: Keycloak decides which fields a step has, and this draws them. */
// `id` is unique per field: a checkbox group repeats its name.
export function Field({ id, field, inputMode, pattern, showRequired, passwordVisible, errors, announceError }: {
  id: string;
  field: FieldOf;
  inputMode?: "numeric";
  pattern?: string;
  showRequired?: boolean;
  passwordVisible?: boolean;
  errors: readonly string[];
  announceError: boolean;
}) {
  const [showPassword, setShowPassword] = useState(false);
  if (field.type === "hidden") return <input type="hidden" name={field.name} defaultValue={field.value} />;
  const errorId = `${id}-error`;
  const helpBeforeId = field.helpTextBefore ? `${id}-help-before` : undefined;
  const helpAfterId = field.helpTextAfter ? `${id}-help-after` : undefined;
  const common = {
    id,
    name: field.name,
    required: field.required,
    "aria-invalid": errors.length > 0 || undefined,
    "aria-describedby": [errors.length ? errorId : undefined, helpBeforeId, helpAfterId].filter(Boolean).join(" ") || undefined,
  };
  const password = field.type === "password";
  const label = field.label ?? field.name;
  const input =
    field.type === "select" ? (
      <select {...common} defaultValue={field.value}>
        {field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    ) : field.type === "checkbox" ? (
      <input {...common} type="checkbox" value={field.value} defaultChecked={field.checked} />
    ) : (
      <input {...common} type={password && (passwordVisible ?? showPassword) ? "text" : field.type} defaultValue={field.value}
        readOnly={field.readOnly} autoComplete={field.autocomplete ?? undefined} inputMode={inputMode}
        pattern={pattern} title={pattern ? "Use digits only." : undefined}
        placeholder={field.placeholder} />
    );
  return (
    <div className={field.type === "checkbox" ? "field field-checkbox" : "field"}>
      <label htmlFor={id}>
        {label}
        {showRequired && field.required && <span className="field-required" aria-hidden="true"> Required</span>}
      </label>
      {helpBeforeId && <small id={helpBeforeId}>{field.helpTextBefore}</small>}
      {password && passwordVisible === undefined ? (
        <div className="password-entry">
          {input}
          <button type="button" className="password-visibility" aria-controls={id}
            aria-label={`${showPassword ? "Hide" : "Show"} ${label}`}
            onClick={() => setShowPassword(!showPassword)}>
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
      ) : input}
      {helpAfterId && <small id={helpAfterId}>{field.helpTextAfter}</small>}
      {errors.length > 0 && <small id={errorId} className="field-error" role={announceError ? "alert" : undefined}>{errors.join(" ")}</small>}
    </div>
  );
}
