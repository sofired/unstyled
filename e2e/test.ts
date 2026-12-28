import { test as base, type APIResponse, type BrowserContext } from "@playwright/test";
import { recordDroppedPayload, recordPayload } from "./contract.js";
import { BASE_URL } from "./helpers.js";

// Browser tests import `test` from here instead of @playwright/test. With
// UNSTYLED_PAYLOAD_DIR set, every contract payload a test's pages receive from the
// edge (what the login SPA fetched) is recorded for the full-schema check
// that runs after the suite, as contract.ts records the payloads JSON
// clients assert on. Otherwise this is Playwright's own `test`.
export * from "@playwright/test";

const BASE_ORIGIN = new URL(BASE_URL).origin;

/**
 * Test details for a test that may lose a redirected step's body: the
 * browser follows that redirect unrouted, and the SPA leaves the step at
 * once because it hands off to the browser. Capturing it would mean fetching
 * the step twice. Use it only where a JSON-client spec validates the same
 * payload (page-fallback.spec.ts does for the keycloak-html fallback); a
 * body lost in any other test still fails the check.
 */
export const REDIRECTED_HANDOFF = { tag: "@redirected-handoff" };

/**
 * Record each contract payload the SPA fetches from the edge. The request is
 * routed: the response is fetched, recorded, then handed to the page as it
 * came, so the body is read before the SPA can navigate away (reading it
 * from the page afterwards lost the body whenever a step ended in a
 * navigation). Only fetch and XHR requests are routed; navigations, SAML
 * form posts and assets reach the edge untouched. A test's own page.route
 * runs first, so a response a test fakes never reaches this. A JSON body
 * that can't be parsed is counted, and marked so the payload check fails.
 */
async function recordContractResponses(
  context: BrowserContext,
  pending: Promise<void>[],
  dropped: string[],
  missedAfterRedirect: string[],
): Promise<void> {
  // Keycloak answers some submits with a 302 to the next step. The route
  // hands that redirect to the browser unchanged (a spec asserts on it), and
  // the browser follows it without routing the next hop, so that hop is read
  // from its response. Usually the SPA renders that step and the body is
  // there. When the step hands off to the browser, the SPA navigates at
  // once and the body can be gone (see REDIRECTED_HANDOFF).
  context.on("response", (response) => {
    const request = response.request();
    if (!request.redirectedFrom()) return;
    if (request.resourceType() !== "fetch" && request.resourceType() !== "xhr") return;
    if (new URL(response.url()).origin !== BASE_ORIGIN) return;
    if (!(response.headers()["content-type"] ?? "").includes("application/json")) return;
    pending.push(
      (async () => {
        let text: string;
        try {
          text = await response.text();
        } catch {
          // Gone with the page that navigated away.
          missedAfterRedirect.push(response.url());
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          // There, but not JSON: a contract defect, never excused.
          dropped.push(response.url());
          return;
        }
        if (payload && typeof payload === "object" && "contractVersion" in payload) recordPayload(payload);
      })(),
    );
  });
  await context.route(`${BASE_ORIGIN}/**`, (route) => {
    const request = route.request();
    if (request.resourceType() !== "fetch" && request.resourceType() !== "xhr") return route.fallback();
    const handled = (async () => {
      let response: APIResponse;
      try {
        // Redirects are left to the browser, as an unrouted fetch would.
        response = await route.fetch({ maxRedirects: 0 });
      } catch {
        // The page or context is gone, or the edge didn't answer: fail the
        // request rather than send it a second time.
        await route.abort("failed").catch(() => {});
        return;
      }
      try {
        const body = await response.body();
        if (body.length > 0 && (response.headers()["content-type"] ?? "").includes("application/json")) {
          let payload: unknown;
          try {
            payload = JSON.parse(body.toString("utf8"));
          } catch {
            dropped.push(request.url());
          }
          if (payload && typeof payload === "object" && "contractVersion" in payload) recordPayload(payload);
        }
        // route.fetch has already decoded the body, so its encoding header no
        // longer applies. The page may already have navigated away; the
        // payload is recorded either way.
        const headers = Object.fromEntries(
          Object.entries(response.headers()).filter(([name]) => name.toLowerCase() !== "content-encoding"),
        );
        await route.fulfill({ response, body, headers }).catch(() => {});
      } catch (error) {
        // Don't leave the page waiting on a request nothing will answer.
        console.warn(`[payloads] could not record ${request.url()}: ${String(error)}`);
        dropped.push(request.url());
        await route.abort("failed").catch(() => {});
      }
    })();
    pending.push(handled);
    return handled;
  });
}

export const test = base.extend<{ recordPayloads: void }>({
  recordPayloads: [
    async ({ context, browser }, use, testInfo) => {
      if (!process.env.UNSTYLED_PAYLOAD_DIR) {
        await use();
        return;
      }
      const pending: Promise<void>[] = [];
      const dropped: string[] = [];
      const missedAfterRedirect: string[] = [];
      await recordContractResponses(context, pending, dropped, missedAfterRedirect);
      // Tests that open their own contexts are recorded too.
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...args) => {
        const created = await newContext(...args);
        await recordContractResponses(created, pending, dropped, missedAfterRedirect);
        return created;
      };
      try {
        await use();
      } finally {
        browser.newContext = newContext;
        await Promise.allSettled(pending);
        if (dropped.length > 0) {
          // The marker makes `check:payloads` fail; the annotation and the
          // warning show which test got an unreadable body.
          for (const url of dropped) recordDroppedPayload(testInfo.title, url);
          testInfo.annotations.push({
            type: "unrecorded-payloads",
            description: `${dropped.length} JSON response(s) whose body could not be parsed`,
          });
          console.warn(`[payloads] ${testInfo.title}: ${dropped.length} JSON response body(s) could not be parsed`);
        }
        if (missedAfterRedirect.length > 0 && !testInfo.tags.includes(REDIRECTED_HANDOFF.tag)) {
          // Not a known hand-off: as much a lost body as any other.
          for (const url of missedAfterRedirect) recordDroppedPayload(testInfo.title, url);
        }
        if (missedAfterRedirect.length > 0) {
          testInfo.annotations.push({
            type: "unrecorded-after-redirect",
            description: `${missedAfterRedirect.length} redirected response(s) gone before recording: ${missedAfterRedirect.join(", ")}`,
          });
          console.warn(`[payloads] ${testInfo.title}: ${missedAfterRedirect.length} redirected response body(s) gone before recording`);
        }
      }
    },
    { auto: true },
  ],
});
