import KeycloakAdminClient, { NetworkError } from "@keycloak/keycloak-admin-client";
import type { RealmAdminApi } from "./realm-patch.js";

/** One Admin API call, made with the session's client. */
export type AdminUse<T> = (client: KeycloakAdminClient) => Promise<T>;

/**
 * The suite's Admin API session: Keycloak's own admin client, the master
 * admin's token, and error handling that says what failed. helpers.ts makes
 * the one session the specs share; the unit tests make one against a local
 * HTTP server.
 *
 * The client is reachable only inside `call` and `callAllowingGone`, so every
 * Admin API call goes through their error handling, which also drops a token
 * Keycloak answered 401 to.
 */
export interface AdminSession {
  /** The master admin's access token, reused until 15 s before it expires. */
  token(): Promise<string>;
  /** Forget the cached token, so the next call signs in again. */
  invalidateToken(): void;
  /** Make one client call. A failure reads `<what> failed: HTTP <status>: <body>`, or without `what` just `HTTP <status>: <body>`. */
  call<T>(what: string | undefined, use: AdminUse<T>): Promise<T>;
  /** As `call`, for a delete: a 404 means already gone, which is what cleanup wants. */
  callAllowingGone(what: string | undefined, use: AdminUse<unknown>): Promise<void>;
}

export interface AdminSessionOptions {
  keycloakUrl: string;
  /** The realm client calls use when they name none. */
  realm: string;
  username: string;
  password: string;
  /** Each request, the token request included, gives up after this long, so a Keycloak that stops answering cannot hang the run. */
  timeoutMs?: number;
}

/** What Keycloak answered, for an error message. */
export function describeAdminError(error: unknown): string {
  if (error instanceof NetworkError) {
    const body = typeof error.responseData === "string" ? error.responseData : JSON.stringify(error.responseData);
    return `HTTP ${error.response.status}: ${body}`;
  }
  if (error instanceof Error && error.cause !== undefined) return `${String(error)} (cause: ${String(error.cause)})`;
  return String(error);
}

/** `{ major, minor }` from a Keycloak version such as "26.8.2"; throws on anything else. */
export function parseKeycloakVersion(version: string | undefined): { major: number; minor: number } {
  const match = /^(\d+)\.(\d+)(\.|$)/.exec(version ?? "");
  if (!match) throw new Error(`Keycloak reported no MAJOR.MINOR version in its server info: ${JSON.stringify(version)}`);
  return { major: Number(match[1]), minor: Number(match[2]) };
}

const status = (error: unknown) => (error instanceof NetworkError ? error.response.status : undefined);

export function createAdminSession(options: AdminSessionOptions): AdminSession {
  const timeoutMs = options.timeoutMs ?? 30_000;
  let cached: { value: string; renewAt: number } | undefined;

  const token = async (): Promise<string> => {
    if (cached && Date.now() < cached.renewAt) return cached.value;
    const res = await fetch(`${options.keycloakUrl}/realms/master/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: options.username, password: options.password }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Admin login failed (${res.status}): ${await res.text()}`);
    }
    const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
    cached = { value: access_token, renewAt: Date.now() + Math.max(expires_in - 15, 0) * 1000 };
    return access_token;
  };
  const invalidateToken = () => {
    cached = undefined;
  };

  const client = new KeycloakAdminClient({ baseUrl: options.keycloakUrl, realmName: options.realm, timeout: timeoutMs });
  client.registerTokenProvider({ getAccessToken: token });

  const fail = (error: unknown, what?: string): Error => {
    // A token Keycloak no longer accepts (a restarted Keycloak, a revoked session): sign in again next time.
    if (status(error) === 401) invalidateToken();
    const message = describeAdminError(error);
    return new Error(what ? `${what} failed: ${message}` : message, { cause: error });
  };

  return {
    token,
    invalidateToken,
    async call(what, use) {
      try {
        return await use(client);
      } catch (error) {
        throw fail(error, what);
      }
    },
    async callAllowingGone(what, use) {
      try {
        await use(client);
      } catch (error) {
        if (status(error) !== 404) throw fail(error, what);
      }
    },
  };
}

/** realm-patch.ts's slice of the Admin API, for one realm. */
export function createRealmAdminApi(session: AdminSession, realm: string): RealmAdminApi {
  const call = <T>(use: AdminUse<T>) => session.call(undefined, use);
  const callAllowingGone = (use: AdminUse<unknown>) => session.callAllowingGone(undefined, use);
  return {
    async readRealm() {
      const found = await call((c) => c.realms.findOne({ realm }));
      if (found == null) throw new Error(`Realm ${realm} does not exist`);
      return found;
    },
    updateRealm: (representation) => call((c) => c.realms.update({ realm }, representation)),
    findClients: (clientId) => call((c) => c.clients.find({ realm, clientId })),
    createClient: async (representation) => void (await call((c) => c.clients.create({ ...representation, realm }))),
    deleteClient: (id) => callAllowingGone((c) => c.clients.del({ realm, id })),
    findIdentityProvider: async (alias) => (await call((c) => c.identityProviders.findOne({ realm, alias }))) ?? undefined,
    createIdentityProvider: async (idp) => void (await call((c) => c.identityProviders.create({ ...idp, realm }))),
    deleteIdentityProvider: (alias) => callAllowingGone((c) => c.identityProviders.del({ realm, alias })),
  };
}
