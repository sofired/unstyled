import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The React example's Dockerfile builds the edge from the same nginx image the
// base Compose file runs, so the two tags must be the same.
const root = new URL("../../", import.meta.url);

function composeEdgeImage(): string {
  const compose = readFileSync(new URL("compose/docker-compose.yml", root), "utf8");
  const match = compose.match(/^ {4}image: (nginx:\S+)$/m);
  if (!match) throw new Error("compose/docker-compose.yml names no nginx image");
  return match[1];
}

function exampleEdgeImage(): string {
  const dockerfile = readFileSync(new URL("examples/react-login/Dockerfile", root), "utf8");
  const match = dockerfile.match(/^FROM (nginx:\S+) AS edge$/m);
  if (!match) throw new Error("examples/react-login/Dockerfile has no nginx edge stage");
  return match[1];
}

describe("the edge image", () => {
  it("is the same nginx tag in compose/docker-compose.yml and the React example's Dockerfile", () => {
    expect(exampleEdgeImage()).toBe(composeEdgeImage());
  });
});
