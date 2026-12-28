import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A workflow_dispatch choice list is static, so the minors e2e-on-demand.yml
// offers are kept by hand. This keeps them in step with the provider modules.
const root = fileURLToPath(new URL("../../", import.meta.url));
const workflow = readFileSync(join(root, ".github/workflows/e2e-on-demand.yml"), "utf8");

function offered(): string[] {
  const block = /^ {6}keycloak:\n(?:(?! {6}\S).*\n)*? {8}options:\n((?: {10}- .*\n)+)/m.exec(workflow);
  if (!block) throw new Error("no keycloak options list in e2e-on-demand.yml");
  return block[1]!
    .trim()
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/, "").replace(/^"(.*)"$/, "$1"));
}

function modules(): string[] {
  return readdirSync(join(root, "keycloak/providers"))
    .map((name) => /^unstyled-keycloak-(\d+\.\d+)$/.exec(name)?.[1])
    .filter((minor): minor is string => minor !== undefined);
}

describe("e2e-on-demand.yml", () => {
  it("offers every provider module's minor, and all", () => {
    const byVersion = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    expect(offered().sort(byVersion)).toEqual([...modules(), "all"].sort(byVersion));
  });
});
