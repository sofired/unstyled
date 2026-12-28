import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classify } from "./classify-keycloak-release.mjs";

// scripts/classify-keycloak-release.mjs tells the weekly run whether the newest
// Keycloak release is one the provider modules cover.
const script = join(fileURLToPath(new URL("../../", import.meta.url)), "e2e/scripts/classify-keycloak-release.mjs");
const modules = ["26.6.4", "26.7.5", "26.8.2"];

describe("classify", () => {
  it.each(["26.6.4", "26.6.9", "26.7.5", "26.8.2", "26.8.3"])("calls %s a supported minor", (release) => {
    expect(classify(release, modules).kind).toBe("supported-minor");
  });

  it("calls a minor above the newest module a new minor, built on the newest module", () => {
    const result = classify("26.9.0", modules);
    expect(result.kind).toBe("new-minor");
    expect(result.note).toContain("module for 26.8");
  });

  it("calls a minor between two modules a new minor, built on the one below", () => {
    const result = classify("26.7.0", ["26.6.4", "26.8.2"]);
    expect(result.kind).toBe("new-minor");
    expect(result.note).toContain("module for 26.6");
  });

  it("calls a higher major a new major, built on the newest module", () => {
    const result = classify("27.0.0", modules);
    expect(result.kind).toBe("new-major");
    expect(result.note).toContain("27.x");
    expect(result.note).toContain("26.8");
  });

  it("orders versions numerically, not as text", () => {
    expect(classify("26.10.0", ["26.9.1", "26.8.2"]).kind).toBe("new-minor");
    expect(classify("100.0.0", ["26.9.1"]).kind).toBe("new-major");
  });

  it("calls a minor below the oldest module unsupported", () => {
    expect(classify("26.5.3", modules).kind).toBe("unsupported");
    expect(classify("25.0.6", modules).kind).toBe("unsupported");
  });

  it("rejects anything that is not MAJOR.MINOR.PATCH", () => {
    expect(() => classify("26.9", modules)).toThrow(/not a MAJOR.MINOR.PATCH/);
    expect(() => classify("26.9.0-rc1", modules)).toThrow(/not a MAJOR.MINOR.PATCH/);
    expect(() => classify("26.9.0", ["26.8"])).toThrow(/not a MAJOR.MINOR.PATCH/);
  });
});

describe("the command line", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("prints kind and note lines for $GITHUB_OUTPUT", () => {
    const result = run("27.0.0", ...modules);
    expect(result.status).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("kind=new-major");
    expect(lines[1]).toMatch(/^note=27\.0\.0 starts a new major/);
  });

  it("exits 2 with a usage line when given no modules", () => {
    const result = run("26.8.2");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });

  it("exits 2 on a release it cannot read", () => {
    const result = run("nightly", ...modules);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("not a MAJOR.MINOR.PATCH");
  });
});
