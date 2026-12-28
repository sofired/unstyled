import { describe, expect, it } from "vitest";
import { patchRealm, withRealmPatch, type RealmAdminApi, type RealmPatch } from "./realm-patch.js";

// A fake Admin API holding one realm in memory, with Keycloak's rules the
// helper depends on: a top-level field in an update replaces that field, the
// `attributes` map in an update is merged into the stored one, and deleting a
// client or provider that is already gone succeeds.
function fakeKeycloak(initial: Record<string, unknown> = {}) {
  const realm: Record<string, unknown> & { attributes: Record<string, string> } = {
    verifyEmail: false,
    attributes: {},
    ...initial,
  };
  const clients: Array<{ id: string; clientId: string }> = [];
  const idps = new Map<string, Record<string, unknown>>();
  const failOn = new Set<string>();
  const calls: string[] = [];
  // The body of every realm update, as sent.
  const updates: unknown[] = [];
  let nextId = 1;
  const record = (call: string) => {
    calls.push(call);
    if (failOn.has(call)) throw new Error(`HTTP 500: injected failure on ${call}`);
  };
  const api: RealmAdminApi = {
    async readRealm() {
      record("readRealm");
      return structuredClone(realm);
    },
    async updateRealm(body) {
      record("updateRealm");
      updates.push(structuredClone(body));
      const { attributes, ...rest } = body;
      Object.assign(realm, structuredClone(rest));
      if (attributes) Object.assign(realm.attributes, attributes);
    },
    async findClients(clientId) {
      record("findClients");
      return clients.filter((c) => c.clientId === clientId);
    },
    async createClient(client) {
      record("createClient");
      clients.push({ id: `id-${nextId++}`, clientId: client.clientId! });
    },
    async deleteClient(id) {
      record(`deleteClient ${id}`);
      const at = clients.findIndex((c) => c.id === id);
      if (at >= 0) clients.splice(at, 1);
    },
    async findIdentityProvider(alias) {
      record("findIdentityProvider");
      return idps.get(alias);
    },
    async createIdentityProvider(idp) {
      record("createIdentityProvider");
      idps.set(idp.alias!, idp as Record<string, unknown>);
    },
    async deleteIdentityProvider(alias) {
      record(`deleteIdentityProvider ${alias}`);
      idps.delete(alias);
    },
  };
  return { api, realm, clients, idps, failOn, calls, updates };
}

class OnPurpose extends Error {}

describe("patchRealm", () => {
  it("applies settings, attributes, a client and an identity provider, and restore puts the realm back", async () => {
    const kc = fakeKeycloak({ smtpServer: { host: "smtp.example.com" }, attributes: { keep: "me", "unstyled.loginUiUrl": "https://spa.example.com" } });
    const before = structuredClone(kc.realm);

    const restore = await patchRealm(kc.api, {
      settings: { verifyEmail: true, smtpServer: { host: "mailpit", port: "1025" } },
      attributes: { "unstyled.loginUiUrl": "https://other.example.com", "unstyled.pageFallback": "none" },
      clients: [{ clientId: "extra-client" }],
      identityProviders: [{ alias: "second-idp", providerId: "oidc" }],
    });

    expect(kc.realm.verifyEmail).toBe(true);
    expect(kc.realm.smtpServer).toEqual({ host: "mailpit", port: "1025" });
    expect(kc.realm.attributes["unstyled.loginUiUrl"]).toBe("https://other.example.com");
    expect(kc.clients.map((c) => c.clientId)).toEqual(["extra-client"]);
    expect([...kc.idps.keys()]).toEqual(["second-idp"]);

    await restore();

    expect(kc.realm.verifyEmail).toBe(before.verifyEmail);
    expect(kc.realm.smtpServer).toEqual(before.smtpServer);
    expect(kc.realm.attributes.keep).toBe("me");
    expect(kc.realm.attributes["unstyled.loginUiUrl"]).toBe("https://spa.example.com");
    // An attribute that was unset is put back blank, which the provider reads as unset.
    expect(kc.realm.attributes["unstyled.pageFallback"]).toBe("");
    expect(kc.clients).toEqual([]);
    expect(kc.idps.size).toBe(0);
  });

  it("writes only what the patch changes, and puts back only that", async () => {
    const kc = fakeKeycloak({ smtpServer: { host: "smtp.example.com" }, attributes: { keep: "me", x: "1" } });
    const restore = await patchRealm(kc.api, { settings: { verifyEmail: true }, attributes: { x: "2" } });
    expect(kc.updates).toEqual([{ verifyEmail: true }, { attributes: { x: "2" } }]);
    kc.updates.length = 0;
    await restore();
    expect(kc.updates).toEqual([{ attributes: { x: "1" } }, { verifyEmail: false }]);
  });

  it("puts back a setting the realm left out while unset as an empty object", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { settings: { smtpServer: { host: "mailpit" } } });
    await restore();
    expect(kc.realm.smtpServer).toEqual({});
  });

  it("refuses an unset scalar setting, which could not be put back", async () => {
    const kc = fakeKeycloak();
    await expect(patchRealm(kc.api, { settings: { defaultLocale: "de" } })).rejects.toThrow(/cannot be put back/);
    expect(kc.realm.defaultLocale).toBeUndefined();
  });

  it("does not compile a misspelt realm setting", async () => {
    const kc = fakeKeycloak();
    // @ts-expect-error: verifyEmial is not a field of Keycloak's realm representation.
    await patchRealm(kc.api, { settings: { verifyEmial: true } }).catch(() => undefined);
  });

  it("refuses a setting that holds a masked password and changes nothing", async () => {
    const kc = fakeKeycloak({ smtpServer: { host: "smtp.example.com", password: "**********" } });
    await expect(patchRealm(kc.api, { settings: { smtpServer: { host: "mailpit" } } })).rejects.toThrow(/password/);
    expect(kc.realm.smtpServer).toEqual({ host: "smtp.example.com", password: "**********" });
  });

  it("refuses a client or identity provider that already exists, and leaves it alone", async () => {
    const kc = fakeKeycloak();
    kc.clients.push({ id: "pre", clientId: "taken" });
    kc.idps.set("taken-idp", {});
    await expect(patchRealm(kc.api, { clients: [{ clientId: "taken" }] })).rejects.toThrow(/already exists/);
    await expect(patchRealm(kc.api, { identityProviders: [{ alias: "taken-idp" }] })).rejects.toThrow(/already exists/);
    expect(kc.clients).toEqual([{ id: "pre", clientId: "taken" }]);
    expect(kc.idps.has("taken-idp")).toBe(true);
  });

  it("undoes the parts already applied when a later part fails to apply", async () => {
    const kc = fakeKeycloak({ attributes: { a: "1" } });
    kc.failOn.add("createIdentityProvider");
    await expect(
      patchRealm(kc.api, {
        settings: { verifyEmail: true },
        attributes: { a: "2" },
        clients: [{ clientId: "c" }],
        identityProviders: [{ alias: "i" }],
      }),
    ).rejects.toThrow(/Creating identity provider i failed: HTTP 500/);
    expect(kc.realm.verifyEmail).toBe(false);
    expect(kc.realm.attributes.a).toBe("1");
    expect(kc.clients).toEqual([]);
  });

  it("fails the restore when the realm did not take the old value back", async () => {
    const kc = fakeKeycloak({ attributes: { a: "1" } });
    const restore = await patchRealm(kc.api, { attributes: { a: "2" } });
    // A realm that ignores the write: the read-back must notice.
    kc.api.updateRealm = async () => {};
    await expect(restore()).rejects.toThrow(/Restoring realm attribute a failed/);
  });

  it("keeps restoring the other parts when one of them cannot be restored", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { clients: [{ clientId: "c" }], identityProviders: [{ alias: "i" }] });
    kc.failOn.add("deleteIdentityProvider i");
    await expect(restore()).rejects.toThrow(/Deleting identity provider i failed: HTTP 500/);
    expect(kc.clients).toEqual([]);
  });
});

describe("patchRealm restore details", () => {
  it("fails the restore when the realm did not take a setting back", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { settings: { verifyEmail: true } });
    kc.api.updateRealm = async () => {};
    await expect(restore()).rejects.toThrow(/Restoring realm setting verifyEmail failed/);
  });

  it("fails the restore when a setting it put back reads back absent", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { settings: { verifyEmail: true } });
    const readRealm = kc.api.readRealm;
    kc.api.readRealm = async () => {
      const { verifyEmail: _dropped, ...rest } = await readRealm();
      return rest;
    };
    await expect(restore()).rejects.toThrow(/Restoring realm setting verifyEmail failed/);
  });

  it("accepts a nested setting whose keys come back in another order", async () => {
    const kc = fakeKeycloak({ smtpServer: { host: "smtp.example.com", port: "25", auth: { user: "a", mode: "plain" } } });
    const restore = await patchRealm(kc.api, { settings: { smtpServer: { host: "mailpit" } } });
    const readRealm = kc.api.readRealm;
    kc.api.readRealm = async () => {
      const realm = await readRealm();
      const server = realm.smtpServer!;
      return { ...realm, smtpServer: { auth: { mode: "plain", user: "a" }, port: server.port, host: server.host } };
    };
    await expect(restore()).resolves.toBeUndefined();
  });

  it("puts a setting the realm leaves out while unset back to its named unset value", async () => {
    const kc = fakeKeycloak();
    expect("supportedLocales" in kc.realm).toBe(false);
    const restore = await patchRealm(kc.api, {
      settings: { supportedLocales: ["en", "de"], defaultLocale: "de" },
      unsetSettings: { supportedLocales: [], defaultLocale: "" },
    });
    expect(kc.realm.supportedLocales).toEqual(["en", "de"]);
    await restore();
    expect(kc.realm.supportedLocales).toEqual([]);
    expect(kc.realm.defaultLocale).toBe("");
  });

  it("accepts the unset field reading back as absent after the restore", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { settings: { defaultLocale: "de" }, unsetSettings: { defaultLocale: "" } });
    const readRealm = kc.api.readRealm;
    kc.api.readRealm = async () => {
      const { defaultLocale: _dropped, ...rest } = await readRealm();
      return rest;
    };
    await expect(restore()).resolves.toBeUndefined();
  });

  it("undoes the identity provider before the client it was added after", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { clients: [{ clientId: "c" }], identityProviders: [{ alias: "i" }] });
    kc.calls.length = 0;
    await restore();
    const deletes = kc.calls.filter((call) => call.startsWith("delete"));
    expect(deletes).toEqual(["deleteIdentityProvider i", expect.stringMatching(/^deleteClient id-/)]);
  });

  it("restores when the test body already deleted the client", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { clients: [{ clientId: "c" }] });
    kc.clients.length = 0;
    await expect(restore()).resolves.toBeUndefined();
  });

  it("restores when the test body already deleted the identity provider", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { identityProviders: [{ alias: "i" }] });
    kc.idps.clear();
    await expect(restore()).resolves.toBeUndefined();
  });

  it("rejects attributes passed under settings", async () => {
    const kc = fakeKeycloak();
    await expect(patchRealm(kc.api, { settings: { attributes: {} } as RealmPatch["settings"] })).rejects.toThrow(/under `attributes`/);
  });

  it("runs a restore function once", async () => {
    const kc = fakeKeycloak();
    const restore = await patchRealm(kc.api, { settings: { verifyEmail: true } });
    await restore();
    kc.realm.verifyEmail = true;
    await restore();
    expect(kc.realm.verifyEmail).toBe(true);
  });
});

describe("withRealmPatch", () => {
  it("restores the realm after a body that passes, and returns its result", async () => {
    const kc = fakeKeycloak();
    const result = await withRealmPatch(kc.api, { settings: { verifyEmail: true } }, async () => {
      expect(kc.realm.verifyEmail).toBe(true);
      return "done";
    });
    expect(result).toBe("done");
    expect(kc.realm.verifyEmail).toBe(false);
  });

  it("restores the realm after a body that fails on purpose, and rethrows that failure", async () => {
    const kc = fakeKeycloak({ smtpServer: {}, attributes: { "unstyled.pageFallback": "none" } });
    const before = structuredClone(kc.realm);

    await expect(
      withRealmPatch(
        kc.api,
        {
          settings: { verifyEmail: true, smtpServer: { host: "mailpit" } },
          attributes: { "unstyled.pageFallback": "keycloak-html" },
          clients: [{ clientId: "temp" }],
          identityProviders: [{ alias: "temp-idp" }],
        },
        async () => {
          expect(kc.realm.verifyEmail).toBe(true);
          throw new OnPurpose("assertion failed inside the patch");
        },
      ),
    ).rejects.toBeInstanceOf(OnPurpose);

    expect(kc.realm).toEqual(before);
    expect(kc.clients).toEqual([]);
    expect(kc.idps.size).toBe(0);
  });

  it("reports both the test failure and a restore failure", async () => {
    const kc = fakeKeycloak();
    await expect(
      withRealmPatch(kc.api, { identityProviders: [{ alias: "i" }] }, async () => {
        kc.failOn.add("deleteIdentityProvider i");
        throw new OnPurpose("test failed");
      }),
    ).rejects.toSatisfy((error: unknown) => error instanceof AggregateError && error.errors[0] instanceof OnPurpose);
  });
});
