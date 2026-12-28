// What Unstyled's response filters cost, measured against a stock Keycloak.
// A manual procedure, never run in CI (docs/architecture/threat-model.md,
// "What the filters cost" says how to run it and what it found).
//
//   node e2e/scripts/benchmark-filters.mjs [--samples 300] [--warmup 50]
//
// Besides each side's median, p95 and mean it prints the median of the
// per-sample differences (the two requests of a sample ran back to back) with
// a 95% bootstrap interval; an interval that holds 0 is no measurable difference.
//
// It needs the e2e stack with the stock overlay (compose/docker-compose.stock-keycloak.yml):
// KEYCLOAK_URL is the Keycloak with Unstyled and KEYCLOAK_STOCK_URL the one
// without, on one database. Each sample is one request to each side, the
// order alternating, so a slow moment on the machine lands on both. The
// stack should be idle.
//
// Measured, as a client sees them:
//   token         POST /token, client_credentials: a response the filters look at and leave alone.
//   auth page     GET /auth: the login page. Unstyled builds the JSON page, the stock one renders HTML.
//   credentials   POST of a username and password: Unstyled answers 200 {"redirect"} to a JSON
//                 client, the stock one a 302; the password check is most of both.
import { pathToFileURL } from "node:url";

/** The value at a quantile (0..1) of an ascending list, by nearest rank. */
export function quantile(sorted, q) {
  if (sorted.length === 0) throw new Error("no samples");
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** Median of the per-sample differences between two lists taken in pairs, and a 95% bootstrap interval of it. */
export function pairedMedianDifference(a, b, { resamples = 2000, random = Math.random } = {}) {
  if (a.length === 0 || a.length !== b.length) throw new Error("paired samples must be equal in number and not empty");
  const diffs = a.map((value, i) => value - b[i]);
  const medianOf = (list) => quantile([...list].sort((x, y) => x - y), 0.5);
  const medians = [];
  for (let r = 0; r < resamples; r++) {
    medians.push(medianOf(diffs.map(() => diffs[Math.floor(random() * diffs.length)])));
  }
  medians.sort((x, y) => x - y);
  return { median: medianOf(diffs), low: quantile(medians, 0.025), high: quantile(medians, 0.975) };
}

/** Median, p95, mean and extremes of a list of milliseconds. */
export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return { n: sorted.length, median: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), mean, min: sorted[0], max: sorted[sorted.length - 1] };
}

const REALM = "test-realm";
const OIDC = `/realms/${REALM}/protocol/openid-connect`;
const USER = { username: "testuser", password: "testpassword" };

/** `Set-Cookie` lines of a response as one `Cookie` request header. */
function cookieHeader(response) {
  return response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
}

/** The form's action in Keycloak's own login page. */
function htmlAction(html) {
  const match = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html) ?? /<form[^>]*action="([^"]+)"[^>]*id="kc-form-login"/.exec(html);
  if (!match) throw new Error("no login form in the stock page");
  return match[1].replaceAll("&amp;", "&");
}

/** One side of the comparison: how to reach it and how it answers. */
function side(name, origin, wantsJson, options) {
  const accept = wantsJson ? "application/json" : "text/html";
  const authUrl = `${origin}${OIDC}/auth?${new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: "openid",
  })}`;
  return {
    name,
    async token() {
      const started = performance.now();
      const response = await fetch(`${origin}${OIDC}/token`, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({ client_id: options.clientId, client_secret: options.clientSecret, grant_type: "client_credentials" }),
      });
      await response.arrayBuffer();
      const elapsed = performance.now() - started;
      if (response.status !== 200) throw new Error(`${name}: /token answered ${response.status}`);
      return elapsed;
    },
    /** Times the login page; returns what submitting it needs. */
    async authPage() {
      const started = performance.now();
      const response = await fetch(authUrl, { headers: { Accept: accept }, redirect: "manual" });
      const text = await response.text();
      const elapsed = performance.now() - started;
      if (response.status !== 200) throw new Error(`${name}: the login page answered ${response.status}`);
      // Keycloak builds the action from its public hostname; it is sent to the origin being measured.
      const published = new URL(wantsJson ? JSON.parse(text).actionUrl : htmlAction(text), origin);
      const action = `${origin}${published.pathname}${published.search}`;
      return { elapsed, action, cookie: cookieHeader(response) };
    },
    async credentials({ action, cookie }) {
      const started = performance.now();
      const response = await fetch(action, {
        method: "POST",
        headers: { Accept: accept, Cookie: cookie },
        body: new URLSearchParams(USER),
        redirect: "manual",
      });
      await response.arrayBuffer();
      const elapsed = performance.now() - started;
      if (response.status !== (wantsJson ? 200 : 302)) throw new Error(`${name}: the credentials answered ${response.status}`);
      return elapsed;
    },
  };
}

/** Run `step` for each side, alternating which goes first, and return both sides' times. */
async function paired(sides, iterations, step) {
  const times = new Map(sides.map((s) => [s.name, []]));
  for (let i = 0; i < iterations; i++) {
    for (const s of i % 2 === 0 ? sides : [...sides].reverse()) {
      times.get(s.name).push(await step(s));
    }
  }
  return times;
}

function argument(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : process.argv[at + 1];
}

export async function main() {
  const samples = Number(argument("samples", "300"));
  const warmup = Number(argument("warmup", "50"));
  const origins = { provider: process.env.KEYCLOAK_URL, stock: process.env.KEYCLOAK_STOCK_URL };
  if (!origins.provider || !origins.stock || !(samples > 0)) {
    console.error("usage: KEYCLOAK_URL=<with Unstyled> KEYCLOAK_STOCK_URL=<stock> node benchmark-filters.mjs [--samples N] [--warmup N]");
    process.exit(2);
  }
  const options = {
    clientId: "reference-spa",
    clientSecret: "test-client-secret",
    redirectUri: process.env.BENCHMARK_REDIRECT_URI ?? "http://localhost:3000/auth/callback",
  };
  const sides = [side("with Unstyled", origins.provider, true, options), side("stock", origins.stock, false, options)];

  /** A login step needs a fresh authentication session each time, so the page is fetched, timed, then submitted. */
  const pageAndCredentials = async (count) => {
    const page = new Map(sides.map((s) => [s.name, []]));
    const credentials = new Map(sides.map((s) => [s.name, []]));
    await paired(sides, count, async (s) => {
      const got = await s.authPage();
      page.get(s.name).push(got.elapsed);
      credentials.get(s.name).push(await s.credentials(got));
      return 0;
    });
    return { page, credentials };
  };

  await paired(sides, warmup, (s) => s.token());
  await pageAndCredentials(warmup);

  const results = { token: await paired(sides, samples * 2, (s) => s.token()) };
  const login = await pageAndCredentials(samples);
  results["auth page"] = login.page;
  results.credentials = login.credentials;

  console.log(`${samples} samples per side (${samples * 2} for token), after ${warmup} warm-up; milliseconds`);
  console.log(["step".padEnd(12), "side".padEnd(14), "median".padStart(8), "p95".padStart(8), "mean".padStart(8)].join(" "));
  for (const [step, bySide] of Object.entries(results)) {
    const rows = sides.map((s) => [s.name, summarize(bySide.get(s.name))]);
    for (const [name, stats] of rows) {
      console.log([step.padEnd(12), name.padEnd(14), stats.median.toFixed(2).padStart(8), stats.p95.toFixed(2).padStart(8), stats.mean.toFixed(2).padStart(8)].join(" "));
    }
    const [withUnstyled, stock] = rows.map(([, stats]) => stats);
    console.log(`${"".padEnd(12)} ${"difference".padEnd(14)} ${(withUnstyled.median - stock.median).toFixed(2).padStart(8)} ${(withUnstyled.p95 - stock.p95).toFixed(2).padStart(8)} ${(withUnstyled.mean - stock.mean).toFixed(2).padStart(8)}`);
    const paired = pairedMedianDifference(bySide.get(sides[0].name), bySide.get(sides[1].name));
    console.log(`${"".padEnd(12)} ${"paired median".padEnd(14)} ${paired.median.toFixed(2).padStart(8)}   95% bootstrap interval ${paired.low.toFixed(2)} to ${paired.high.toFixed(2)}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
