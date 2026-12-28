// Builds dist/: the JavaScript and declarations from src/, with the contract's
// types carried in dist/json-login-v1.d.ts. The contract package is private
// and never published, so no file in dist/ may import it.
//
//   node scripts/build.mjs [out-dir]   (default: dist)

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CONTRACT = "@sofired/unstyled-keycloak-contract";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.argv[2] ?? join(root, "dist"));
const require = createRequire(import.meta.url);
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
const contractTypes = join(dirname(require.resolve(`${CONTRACT}/package.json`)), "src", "json-login-v1.ts");

rmSync(dist, { recursive: true, force: true });
execFileSync(process.execPath, [tsc, "-p", join(root, "tsconfig.build.json"), "--outDir", dist], { stdio: "inherit" });
// The contract's types file holds only types, so its declarations are its whole content.
execFileSync(
  process.execPath,
  [tsc, "--ignoreConfig", contractTypes, "--declaration", "--emitDeclarationOnly", "--skipLibCheck", "--target", "ES2022", "--outDir", dist],
  { stdio: "inherit" },
);

// Point every import of the contract package at the bundled copy, and give the
// copy a banner of its own: the generator's tells a maintainer how to rebuild it.
const specifier = new RegExp(`(["'])${CONTRACT.replace(/[/@-]/g, "\\$&")}\\1`, "g");
const banner = "/**\n * The json-login-v1 types, generated from the contract's JSON Schema.\n */";
for (const name of readdirSync(dist)) {
  if (!/\.(?:d\.ts|js)$/.test(name)) continue;
  const file = join(dist, name);
  const text = readFileSync(file, "utf8");
  let rewritten = text.replace(specifier, '"./json-login-v1.js"');
  if (name === "json-login-v1.d.ts") rewritten = rewritten.replace(/^\/\*\*[\s\S]*?\*\//, banner);
  if (rewritten.includes(CONTRACT)) throw new Error(`${name} still names ${CONTRACT}`);
  if (rewritten !== text) writeFileSync(file, rewritten);
}
// On stderr, so `npm pack --json` (which runs this as prepack) keeps a clean stdout.
console.error(`Built ${dist}`);
