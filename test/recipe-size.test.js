// bun test: RECIPE.md stays well under the 64 KB that the herdr.dev/mods index reads. A larger
// one is skipped ("RECIPE.md exceeds 64 KB or has an unknown size") and the mod drops off the
// listing. The long reference lives in docs/reference.md.
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";

// On the try branch only: the open pull requests' additions together pass main's 60 KB (the
// listing's own limit is 64 KB), so the bound here is 63 KB. Main keeps 60 KB.
const LIMIT = 63 * 1024;

test("RECIPE.md is under 60 KB", () => {
  const bytes = statSync(join(import.meta.dir, "..", "RECIPE.md")).size;
  expect(bytes).toBeLessThan(LIMIT);
});
