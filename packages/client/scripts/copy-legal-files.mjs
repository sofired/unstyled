// Copies the repository's LICENSE and NOTICE into the package, so the tarball
// carries the same files as the provider JARs. npm runs it on `npm pack` and
// `npm publish` (prepack); the copies are ignored by git, and the root files
// stay the only ones anyone edits.
//
//   node scripts/copy-legal-files.mjs

import { copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const name of ["LICENSE", "NOTICE"]) copyFileSync(join(root, "..", "..", name), join(root, name));
