import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { PageMessage } from "@sofired/unstyled-keycloak-contract";

// A full JSON-Schema engine (ajv) cannot be loaded inside Playwright's worker
// without colliding with its expect globals, so this is a focused validator
// driven by the published schema: it enforces the contract's required keys,
// the page and handoff enums and the shape of `form` (kept in sync by reading
// them straight from the schema file), and audits for sensitive keys that must
// never appear in a payload (guarantee 6, no payload over-disclosure).
//
// Full validation runs after the suite: with UNSTYLED_PAYLOAD_DIR set, every payload
// checked here is also recorded there, and `npm run check:payloads` validates
// each one against the whole schema, per-page rules included.
const PAYLOAD_DIR = process.env.UNSTYLED_PAYLOAD_DIR;

export function recordPayload(payload: unknown): void {
  if (!PAYLOAD_DIR) return;
  mkdirSync(PAYLOAD_DIR, { recursive: true });
  // One file per worker process, one payload per line.
  appendFileSync(join(PAYLOAD_DIR, `payloads-${process.pid}.ndjson`), `${JSON.stringify(payload)}\n`);
}

/**
 * Note that a response's body could not be recorded. `check:payloads` fails on
 * the marker: without it a body lost to a navigation would leave a payload
 * unvalidated and nothing would say so. One file per worker process, one
 * response per line.
 */
export function recordDroppedPayload(test: string, url: string): void {
  if (!PAYLOAD_DIR) return;
  mkdirSync(PAYLOAD_DIR, { recursive: true });
  appendFileSync(join(PAYLOAD_DIR, `dropped-${process.pid}.dropped`), `${JSON.stringify({ test, url })}\n`);
}
const schemaPath = createRequire(import.meta.url).resolve("@sofired/unstyled-keycloak-contract/schema/json-login-v1.schema.json");
const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
  required: string[];
  properties: Record<string, { type?: string | string[]; enum?: string[]; const?: unknown }>;
  $defs: { form: { required: string[] } };
};

const PAGE_ENUM = new Set(schema.properties.page.enum);
const HANDOFF_ENUM = new Set(schema.properties.handoff.enum);
const FORM_REQUIRED = schema.$defs.form.required;
// The schema keeps contractVersion optional so older providers still validate,
// but this provider emits it in every payload, so the suite requires it.
const CONTRACT_VERSION = schema.properties.contractVersion.const;

const REQUIRED_KEYS = schema.required;

// Optional string fields the contract omits when absent. Keycloak's JSON
// serializer drops null values, so a present value must be a string.
const OPTIONAL_STRING_KEYS = ["actionUrl", "execution", "browserUrl"];

// Payloads reach the suite through the edge, so URLs a SPA may navigate to
// are on its origin.
// Read when a payload is checked, not on import: Vitest sets BASE_URL to "/"
// for its own use, and the unit tests import this file.
const publicOrigin = () => new URL(process.env.BASE_URL || "http://localhost:3000").origin;

// Keys that must never appear in formData, the echo of what the user just
// submitted. This audit does not apply to server-issued form fields: the
// TOTP setup form legitimately carries a hidden `totpSecret` field, a secret
// Keycloak generated, which its own HTML page embeds the same way.
const FORBIDDEN_KEYS = ["password", "password-confirm", "secret", "credentialId", "totpSecret"];

export function assertValidLoginPayload(payload: unknown): asserts payload is Record<string, unknown> {
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`json-login-v1: payload is not an object: ${JSON.stringify(payload)}`);
  }
  const obj = payload as Record<string, unknown>;
  recordPayload(obj);

  const missing = REQUIRED_KEYS.filter((key) => !(key in obj));
  if (missing.length > 0) {
    throw new Error(
      `json-login-v1: missing required keys [${missing.join(", ")}] in ${JSON.stringify(obj).slice(0, 500)}`,
    );
  }

  if (obj.contractVersion !== CONTRACT_VERSION) {
    throw new Error(
      `json-login-v1: contractVersion must be ${JSON.stringify(CONTRACT_VERSION)}, got ${JSON.stringify(obj.contractVersion)}`,
    );
  }

  if (typeof obj.page !== "string" || !PAGE_ENUM.has(obj.page)) {
    throw new Error(`json-login-v1: page "${String(obj.page)}" is not in the contract enum`);
  }

  if ("handoff" in obj && (typeof obj.handoff !== "string" || !HANDOFF_ENUM.has(obj.handoff))) {
    throw new Error(`json-login-v1: handoff "${String(obj.handoff)}" is not in the contract enum`);
  }

  for (const key of OPTIONAL_STRING_KEYS) {
    if (key in obj && typeof obj[key] !== "string") {
      throw new Error(`json-login-v1: ${key} must be a string when present, got ${JSON.stringify(obj[key])}`);
    }
  }

  assertValidHandoff(obj);

  if ("form" in obj) {
    assertValidForm(obj.form, obj.page);
  }

  // The concrete leak risk is the echoed-back submission: formData reflecting
  // the password the user just typed. fieldErrors legitimately keys messages
  // by field name, so it is not scanned.
  const formData = obj.formData;
  if (formData && typeof formData === "object") {
    const leaked = FORBIDDEN_KEYS.filter((key) => key in (formData as Record<string, unknown>));
    if (leaked.length > 0) {
      throw new Error(`json-login-v1: formData echoes sensitive keys [${leaked.join(", ")}]`);
    }
  }
}

/** The texts of the errors in a page's general messages. The errors on its fields are in `fieldErrors`. */
export function errorTexts(page: Record<string, any>): string[] {
  return (page.messages as PageMessage[]).filter(({ type }) => type === "error").map(({ text }) => text);
}

/** The texts of a page's general messages that are not errors. */
export function noticeTexts(page: Record<string, any>): string[] {
  return (page.messages as PageMessage[]).filter(({ type }) => type !== "error").map(({ text }) => text);
}

/**
 * The hand-off rules a login SPA relies on: browserUrl only on "browser"
 * pages, and only ever a same-origin /realms/ URL (the check the contract asks
 * SPAs to make before navigating); a "spa" saml-post-form carries what to post,
 * and a "spa" WebAuthn page the options for its ceremony.
 */
function assertValidHandoff(obj: Record<string, unknown>): void {
  if (typeof obj.browserUrl === "string") {
    if (obj.handoff !== "browser") {
      throw new Error(`json-login-v1: ${String(obj.page)} has browserUrl but handoff "${String(obj.handoff)}"`);
    }
    let url: URL;
    try {
      url = new URL(obj.browserUrl);
    } catch {
      throw new Error(`json-login-v1: ${String(obj.page)}.browserUrl is not an absolute URL: ${obj.browserUrl}`);
    }
    if (url.origin !== publicOrigin() || !url.pathname.startsWith("/realms/")) {
      throw new Error(`json-login-v1: ${String(obj.page)}.browserUrl is not a same-origin /realms/ URL: ${obj.browserUrl}`);
    }
  }
  const ceremony = obj.page === "webauthn" ? "get" : obj.page === "webauthn-register" ? "create" : null;
  if (ceremony && obj.handoff === "spa") {
    const webauthn = obj.webauthn as Record<string, unknown> | undefined;
    const publicKey = webauthn?.publicKey as Record<string, unknown> | undefined;
    if (!webauthn || webauthn.ceremony !== ceremony || typeof publicKey?.challenge !== "string") {
      throw new Error(`json-login-v1: ${obj.page} with handoff "spa" needs webauthn.ceremony "${ceremony}" and a publicKey.challenge`);
    }
  }
  if (obj.page === "saml-post-form" && obj.handoff === "spa") {
    const samlPost = obj.samlPost as Record<string, unknown> | undefined;
    if (!samlPost || typeof samlPost.url !== "string" || samlPost.binding !== "POST") {
      throw new Error(`json-login-v1: saml-post-form with handoff "spa" needs samlPost.url and binding "POST"`);
    }
  }
}

function assertValidForm(form: unknown, page: string): void {
  if (typeof form !== "object" || form === null) {
    throw new Error(`json-login-v1: ${page}.form is not an object`);
  }
  const f = form as Record<string, unknown>;
  const missing = FORM_REQUIRED.filter((key) => !(key in f));
  if (missing.length > 0) {
    throw new Error(`json-login-v1: ${page}.form is missing [${missing.join(", ")}]`);
  }
  if (typeof f.method !== "string" || typeof f.submitLabel !== "string" || !Array.isArray(f.fields)) {
    throw new Error(`json-login-v1: ${page}.form has the wrong shape: ${JSON.stringify(f).slice(0, 300)}`);
  }
  for (const field of f.fields as unknown[]) {
    const fld = field as Record<string, unknown> | null;
    if (
      typeof fld !== "object" ||
      fld === null ||
      typeof fld.name !== "string" ||
      typeof fld.type !== "string" ||
      typeof fld.required !== "boolean" ||
      // Every visible field has a label; a hidden one (totpSecret, mode,
      // session_code) may omit it, as the schema's Field definition allows.
      (fld.type === "hidden" ? "label" in fld && typeof fld.label !== "string" : typeof fld.label !== "string")
    ) {
      throw new Error(`json-login-v1: ${page}.form has an invalid field: ${JSON.stringify(field)}`);
    }
  }
}
