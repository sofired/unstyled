import type ClientRepresentation from "@keycloak/keycloak-admin-client/lib/defs/clientRepresentation.js";
import type IdentityProviderRepresentation from "@keycloak/keycloak-admin-client/lib/defs/identityProviderRepresentation.js";
import type RealmRepresentation from "@keycloak/keycloak-admin-client/lib/defs/realmRepresentation.js";
import { runCleanups } from "./cleanups.js";

/**
 * One way for a spec to change a realm for the length of a test: say what it
 * needs, get back a function that puts back exactly that.
 *
 *   const restore = await useRealmPatch({ attributes: { "unstyled.pageFallback": "none" } });
 *   try { ... } finally { await restore(); }
 *
 * or, when the test body is one function, `withRealmPatch(api, patch, body)`
 * with an API from `realmAdminApi(realm)` (helpers.ts).
 * Specs that gather several restores push them on a `cleanups` array and end
 * with `runCleanups` (cleanups.ts), as the rest of the suite does.
 *
 * Concurrency: the suite runs with `workers: 1` (playwright.config.ts), so
 * one test at a time owns the realm. A patch is a change to a realm every
 * test shares, and a restore writes back what was read before the patch. A
 * test that uses a patch must therefore not run in parallel with any other
 * test on the same realm (`test.describe.configure({ mode: "parallel" })`,
 * `fullyParallel`, more workers), and two patches of the same key must not
 * overlap: the second one would read the first one's value as the original.
 * Nest them and restore in reverse order, which `runCleanups` does.
 *
 * What a patch can change, and how each part is put back:
 *  - settings: top-level realm fields such as `smtpServer` or `verifyEmail`,
 *    typed as Keycloak's realm representation, so a misspelt field does not
 *    compile. Put back as read; a field the realm leaves out while unset is
 *    put back as `{}`, which only suits an object field. For any other field
 *    the realm can leave out, name its unset value in `unsetSettings`;
 *    without one the patch refuses, because it could not put the field back.
 *  - attributes: realm attributes. An attribute that was unset is put back as
 *    "", which the provider treats as unset.
 *  - clients: created, and deleted again. A client that already exists is an
 *    error, so a patch never takes over a client it did not create.
 *  - identityProviders: created, and deleted again, on the same terms.
 *
 * A restore function runs once: a second call does nothing.
 *
 * Every part is read back after it is restored. A part that fails to apply
 * undoes the parts already applied before the error reaches the caller.
 */
export interface RealmPatch {
  settings?: RealmSettings;
  /**
   * For a setting the realm leaves out of its representation while unset
   * (`supportedLocales` and `defaultLocale` while internationalization is
   * off): the value to write back when it was unset. Read back, the field may
   * be absent or hold this value.
   */
  unsetSettings?: RealmSettings;
  attributes?: Record<string, string>;
  clients?: Array<ClientRepresentation & { clientId: string }>;
  identityProviders?: Array<IdentityProviderRepresentation & { alias: string }>;
}

/** Top-level realm fields; attributes have their own part of a patch. */
export type RealmSettings = Omit<RealmRepresentation, "attributes">;

/**
 * The slice of Keycloak's Admin API a patch uses, for one realm. helpers.ts
 * implements it with the admin client; the unit tests with a fake. A failed
 * call rejects with an error that says what Keycloak answered.
 */
export interface RealmAdminApi {
  readRealm(): Promise<RealmRepresentation>;
  /** A partial update: fields in `realm` replace the stored ones, and `attributes` is merged into the stored map. */
  updateRealm(realm: RealmRepresentation): Promise<void>;
  findClients(clientId: string): Promise<Array<{ id?: string }>>;
  createClient(client: ClientRepresentation): Promise<void>;
  /** Resolves when the client is gone, including when it already was. */
  deleteClient(id: string): Promise<void>;
  /** The provider, or undefined when the realm has none with this alias. */
  findIdentityProvider(alias: string): Promise<IdentityProviderRepresentation | undefined>;
  createIdentityProvider(idp: IdentityProviderRepresentation): Promise<void>;
  /** Resolves when the provider is gone, including when it already was. */
  deleteIdentityProvider(alias: string): Promise<void>;
}

/** Run one Admin API step, naming it in the error when it fails. */
async function step<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new Error(`${what} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const readRealm = (api: RealmAdminApi) => step("Reading the realm", () => api.readRealm()) as Promise<Record<string, unknown> & RealmRepresentation>;

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

/**
 * Apply a patch to the realm `api` points at. Returns a function that undoes
 * it, last change first, and throws if any part could not be put back.
 */
export async function patchRealm(api: RealmAdminApi, patch: RealmPatch): Promise<() => Promise<void>> {
  const undo: Array<() => Promise<unknown>> = [];
  const restore = () => runCleanups(undo.splice(0), "the realm patch");
  try {
    if (patch.settings && Object.keys(patch.settings).length > 0) {
      if ("attributes" in patch.settings) throw new Error("Put realm attributes under `attributes`, not `settings`.");
      const before = await readRealm(api);
      const unset: Record<string, unknown> = patch.unsetSettings ?? {};
      const previous: Record<string, unknown> = {};
      const mayBeAbsent = new Set<string>();
      for (const [key, value] of Object.entries(patch.settings)) {
        const was = before[key];
        if (was === undefined && key in unset) {
          previous[key] = unset[key];
          mayBeAbsent.add(key);
        } else if (was === undefined) {
          if (typeof value !== "object" || value === null || Array.isArray(value)) {
            throw new Error(`Realm setting ${key} is not set, and a value that is not an object cannot be put back.`);
          }
          previous[key] = {};
        } else {
          // The Admin API masks a secret, so writing back what it returned would store the mask.
          if (typeof was === "object" && was !== null && "password" in was && was.password) {
            throw new Error(
              `Realm setting ${key} holds a password, which the Admin API masks and a patch could not restore.`,
            );
          }
          previous[key] = was;
        }
      }
      await step("Patching the realm settings", () => api.updateRealm(patch.settings!));
      undo.push(async () => {
        await step("Restoring the realm settings", () => api.updateRealm(previous));
        const after = await readRealm(api);
        for (const [key, expected] of Object.entries(previous)) {
          // A field the realm leaves out while unset reads back as absent, which is its unset state.
          if (mayBeAbsent.has(key) && after[key] === undefined) continue;
          if (canonical(after[key] ?? {}) !== canonical(expected)) {
            throw new Error(`Restoring realm setting ${key} failed: expected ${canonical(expected)}, got ${canonical(after[key])}`);
          }
        }
      });
    }

    if (patch.attributes && Object.keys(patch.attributes).length > 0) {
      const before: Record<string, string> = (await readRealm(api)).attributes ?? {};
      const previous = Object.fromEntries(Object.keys(patch.attributes).map((name) => [name, before[name] ?? ""]));
      await step("Patching the realm attributes", () => api.updateRealm({ attributes: patch.attributes }));
      undo.push(async () => {
        await step("Restoring the realm attributes", () => api.updateRealm({ attributes: previous }));
        const after: Record<string, string> = (await readRealm(api)).attributes ?? {};
        for (const [name, expected] of Object.entries(previous)) {
          if ((after[name] ?? "") !== expected) {
            throw new Error(`Restoring realm attribute ${name} failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(after[name])}`);
          }
        }
      });
    }

    for (const client of patch.clients ?? []) {
      const lookUp = () => step(`Looking up client ${client.clientId}`, () => api.findClients(client.clientId));
      if ((await lookUp()).length > 0) throw new Error(`Client ${client.clientId} already exists; a patch only adds clients it can remove.`);
      await step(`Creating client ${client.clientId}`, () => api.createClient(client));
      undo.push(async () => {
        for (const { id } of await lookUp()) await step(`Deleting client ${client.clientId}`, () => api.deleteClient(id!));
      });
    }

    for (const idp of patch.identityProviders ?? []) {
      const existing = await step(`Looking up identity provider ${idp.alias}`, () => api.findIdentityProvider(idp.alias));
      if (existing) throw new Error(`Identity provider ${idp.alias} already exists; a patch only adds providers it can remove.`);
      await step(`Creating identity provider ${idp.alias}`, () => api.createIdentityProvider(idp));
      undo.push(() => step(`Deleting identity provider ${idp.alias}`, () => api.deleteIdentityProvider(idp.alias)));
    }
  } catch (error) {
    try {
      await restore();
    } catch (restoreError) {
      throw new Error(`${String(error)}; undoing the realm patch also failed: ${String(restoreError)}`, { cause: error });
    }
    throw error;
  }
  return restore;
}

/** Run `body` with the patch applied and put the realm back afterwards, whether `body` passes or throws. */
export async function withRealmPatch<T>(api: RealmAdminApi, patch: RealmPatch, body: () => Promise<T>): Promise<T> {
  const restore = await patchRealm(api, patch);
  let result: T;
  try {
    result = await body();
  } catch (error) {
    try {
      await restore();
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], "The test failed and the realm patch could not be undone");
    }
    throw error;
  }
  await restore();
  return result;
}
