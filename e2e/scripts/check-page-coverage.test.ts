import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// scripts/check-page-coverage.mjs keeps the contract's Page coverage table and
// spa-page-aliases.json in step. Each case runs it on temporary copies, so the
// repository's own files are never touched.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/check-page-coverage.mjs");
const contract = readFileSync(join(root, "docs/contracts/json-login-v1.md"), "utf8");
const aliases = readFileSync(
  createRequire(import.meta.url).resolve("@sofired/unstyled-keycloak-contract/schema/spa-page-aliases.json"),
  "utf8",
);

const dir = mkdtempSync(join(tmpdir(), "page-coverage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(contractText: string, aliasesText: string) {
  const contractPath = join(dir, "contract.md");
  const aliasesPath = join(dir, "aliases.json");
  writeFileSync(contractPath, contractText);
  writeFileSync(aliasesPath, aliasesText);
  const result = spawnSync(process.execPath, [script, "--contract", contractPath, "--aliases", aliasesPath], {
    encoding: "utf8",
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

/** Rewrite the Page coverage row of one alias. */
function editRow(alias: string, edit: (cells: string[]) => string[]): string {
  return contract
    .split("\n")
    .map((line) => {
      if (!line.startsWith(`| \`${alias}\` |`)) return line;
      const cells = line.split(" | ");
      return edit(cells).join(" | ");
    })
    .join("\n");
}

describe("check-page-coverage", () => {
  it("passes on the repository's own files", () => {
    expect(run(contract, aliases)).toMatchObject({ status: 0 });
  });

  it("fails when a page's row is deleted", () => {
    const without = contract.split("\n").filter((line) => !line.startsWith("| `terms` |")).join("\n");
    const result = run(without, aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`terms` is in spa-page-aliases.json but has no row");
  });

  it("fails when an alias has no row", () => {
    const extra = JSON.stringify([...JSON.parse(aliases), "bogus-page"]);
    const result = run(contract, extra);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`bogus-page`");
  });

  it("fails when a page is handed to the SPA but its row says browser", () => {
    const result = run(editRow("terms", (cells) => [cells[0], "`browser`", ...cells.slice(2)]), aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`terms` is handed to the SPA");
  });

  it("fails when an e2e cell is empty", () => {
    const result = run(editRow("terms", (cells) => [cells[0], cells[1], "", cells[3]]), aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`terms` has an empty JSON-client e2e cell");
  });

  it("fails when a fallback row claims to be an SPA page", () => {
    const result = run(editRow("custom-form", (cells) => [cells[0], "`spa`", ...cells.slice(2)]), aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`custom-form` (a page fallback alias) has an unexpected handoff");
  });

  it("fails when the table has a row for an alias that is not in the JSON", () => {
    const withoutTerms = JSON.stringify(JSON.parse(aliases).filter((alias: string) => alias !== "terms"));
    const result = run(contract, withoutTerms);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`terms` has a row in the Page coverage table but is not in spa-page-aliases.json");
  });

  it("fails when the unavailable row says browser", () => {
    const result = run(editRow("unavailable", (cells) => [cells[0], "`browser`", ...cells.slice(2)]), aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unavailable` (a page fallback alias) has an unexpected handoff");
  });

  it("fails when the unavailable row is deleted", () => {
    const without = contract.split("\n").filter((line) => !line.startsWith("| `unavailable` |")).join("\n");
    const result = run(without, aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unavailable` (a page fallback alias) has no row");
  });

  it("fails when the custom-form handoff is empty", () => {
    const result = run(editRow("custom-form", (cells) => [cells[0], "", ...cells.slice(2)]), aliases);
    expect(result.status).toBe(1);
    expect(result.output).toContain("`custom-form` (a page fallback alias) has an unexpected handoff");
  });
});
