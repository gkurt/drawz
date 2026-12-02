/**
 * Half of the cross-language guard: this package's {@link Scene} against
 * {@link ./scene.fixtures.json}. `crates/draw/src/model/scene.rs` holds the other half
 * against the same file.
 *
 * This half failing means the fixture is stale: the change was deliberate, so run
 * `bun run src/model/scene.fixtures.gen.ts` and port the change to
 * `crates/draw`, which its half will now be failing for.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { out } from "./scene.fixtures.gen.ts";

test("the fixture holds what the scene resolves today", () => {
  const file = fileURLToPath(new URL("./scene.fixtures.json", import.meta.url));
  assert.deepEqual(JSON.parse(JSON.stringify(out)), JSON.parse(readFileSync(file, "utf8")));
});
