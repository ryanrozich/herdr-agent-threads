// bun test: the guide's and RECIPE.md's lists of what is written to disk name the search index
// folder, where server/searchindex.js puts it and the session size it starts at.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_AGE_MS, MIN_BYTES, cacheDir } from "../mods/agent-threads/server/searchindex.js";

const read = (p) => readFileSync(join(import.meta.dir, "..", p), "utf8");
// The one list item about the index, in each document.
const items = {
  "docs/usage.md": /^- \*\*A search index.*$/m,
  "RECIPE.md": /^ +- Writes: .*$/m,
};

test("docs/usage.md's account of every file written includes the search index", () => {
  const line = /^You can edit the file by hand.*$/m.exec(read("docs/usage.md"))?.[0] ?? "";
  expect(line).toContain(cacheDir({ XDG_CACHE_HOME: "/x" }).slice("/x/".length));
  expect(line).toContain("~/Library/Caches");
  expect(line).toContain("pins.json");
});

for (const [doc, item] of Object.entries(items)) {
  test(`${doc} lists the search index folder among what is written`, () => {
    const line = item.exec(read(doc))?.[0] ?? "";
    expect(line).toContain(cacheDir({ XDG_CACHE_HOME: "/x" }).slice("/x/".length));
    expect(line).toContain("$XDG_CACHE_HOME");
    expect(line).toContain(`${MIN_BYTES / 1048576} MB or more`);
    expect(line).toContain(`${MAX_AGE_MS / 86400000} `);
    expect(line).toContain("THREADS_SEARCH_INDEX=0");
  });
}
