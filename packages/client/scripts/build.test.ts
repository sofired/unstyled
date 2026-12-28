import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
const CONTRACT = "unstyled-keycloak-contract";

describe("the built package", () => {
  let work: string;
  // The package as a consumer installs it: package.json, README.md, LICENSE, NOTICE and dist/ only.
  let installed: string;
  let packed: string[];

  beforeAll(() => {
    // npm pack runs prepack, which builds dist/ and copies LICENSE and NOTICE in.
    const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" }));
    packed = pack.files.map((file: { path: string }) => file.path);
    work = mkdtempSync(join(tmpdir(), "unstyled-client-build-"));
    installed = join(work, "node_modules", "@sofired", "unstyled-keycloak-client");
    mkdirSync(installed, { recursive: true });
    for (const path of packed) cpSync(join(root, path), join(installed, path), { recursive: true });
  }, 120_000);

  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it("packs dist/, the README, LICENSE, NOTICE and package.json, and nothing else", () => {
    expect(packed).toEqual(
      expect.arrayContaining(["package.json", "README.md", "LICENSE", "NOTICE", "dist/index.js", "dist/index.d.ts", "dist/json-login-v1.d.ts"]),
    );
    const others = ["package.json", "README.md", "LICENSE", "NOTICE"];
    expect(packed.filter((path) => !others.includes(path) && !path.startsWith("dist/"))).toEqual([]);
    expect(packed.filter((path) => /\.test\./.test(path))).toEqual([]);
  });

  it("packs the repository's own LICENSE and NOTICE", () => {
    for (const name of ["LICENSE", "NOTICE"]) {
      expect(readFileSync(join(installed, name), "utf8"), name).toBe(readFileSync(join(root, "..", "..", name), "utf8"));
    }
  });

  it("is publishable: public, with no private flag", () => {
    const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    expect(manifest.private).toBeUndefined();
    expect(manifest.publishConfig).toEqual({ access: "public" });
  });

  it("packs every exports target", () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const targets: string[] = Object.values(manifest.exports).flatMap((entry) => (typeof entry === "string" ? [entry] : Object.values(entry as object)));
    expect(Object.keys(manifest.exports)).toEqual([".", "./checks", "./package.json"]);
    for (const target of targets) expect(packed, target).toContain(target.replace(/^\.\//, ""));
  });

  it("does not depend on the private contract package", () => {
    const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      expect(Object.keys(manifest[field] ?? {}), field).not.toContain(`@sofired/${CONTRACT}`);
    }
  });

  it("never names the contract package in dist/", () => {
    for (const name of readdirSync(join(installed, "dist"))) {
      expect(readFileSync(join(installed, "dist", name), "utf8"), name).not.toContain(CONTRACT);
    }
  });

  it("loads at runtime", async () => {
    const built = await import(pathToFileURL(join(installed, "dist", "checks.js")).href);
    for (const name of ["readStep", "resolveFlow", "checkHttpUrl", "checkRealmUrl", "checkTerminalUrl", "RefusedValueError"]) {
      expect(typeof built[name], name).toBe("function");
    }
    expect(built.REFUSED_SCHEMES).toHaveLength(5);
    const main = await import(pathToFileURL(join(installed, "dist", "index.js")).href);
    expect(typeof main.createLoginClient).toBe("function");
  });

  it("type-checks a consumer of the packed files, under nodenext", () => {
    writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(work, "consumer.ts"),
      [
        'import { readStep, resolveFlow, type JsonLoginPayload, type Step, type TerminalStep } from "@sofired/unstyled-keycloak-client/checks";',
        'import type { PageOf, SpaPage } from "@sofired/unstyled-keycloak-client";',
        'export const otp = (page: SpaPage): PageOf<"otp"> | undefined => (page.page === "otp" ? page : undefined);',
        'import { createLoginClient } from "@sofired/unstyled-keycloak-client";',
        "createLoginClient({ window });",
        'const frame = document.createElement("iframe").contentWindow;',
        "if (frame) createLoginClient({ window: frame });",
        "export async function run(): Promise<string> {",
        '  const step: Step = await readStep(await fetch(resolveFlow("/realms/app/", location.origin)), location.origin);',
        '  if (step.kind === "page") { const page: JsonLoginPayload = step.page; return page.page; }',
        '  const terminal: TerminalStep = { redirect: "https://app.example/" };',
        "  return step.kind + Object.keys(terminal).join();",
        "}",
        "",
      ].join("\n"),
    );
    // --ignoreConfig, and no "types": only the installed copy is read.
    execFileSync(
      process.execPath,
      [tsc, "--ignoreConfig", "--noEmit", "--strict", "--target", "ES2022", "--module", "nodenext",
        "--moduleResolution", "nodenext", "--lib", "ES2022,DOM,DOM.Iterable", "--types", "", "consumer.ts"],
      { stdio: "pipe", cwd: work },
    );
    expect(existsSync(join(work, "node_modules", "@sofired", CONTRACT))).toBe(false);
  }, 120_000);
});
