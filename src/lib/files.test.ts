import assert from "node:assert/strict";
import { test } from "node:test";
import { canFetch, picturesToFetch, sizeText } from "./files.ts";
import type { SentFile } from "./types.ts";

const file = (name: string, size = 5, id: string | null = name): SentFile => ({ name, path: `/tmp/${name}`, size, id, sha256: null });

test("sizes are the ones Windows shows", () => {
  assert.deepEqual([0, 3802, 47_185_920, 1_500_000, 3 * 2 ** 30].map(sizeText), ["0 bytes", "3.7 KB", "45 MB", "1.4 MB", "3 GB"]);
});

test("only files Claude Code passes on can be downloaded", () => {
  assert.deepEqual([file("a"), file("b", 36_700_160), file("c", 36_700_161), file("d", 5, null)].map(canFetch), [true, true, false, false]);
});

test("small pictures come by themselves, unless they are here", () => {
  const files = [file("old.png"), file("here.png"), file("notes.md"), file("poster.png", 11 << 20), file("new.JPG")];
  assert.deepEqual(picturesToFetch(files, { "here.png": "C:\\here.png" }).map((f) => f.name), ["old.png", "new.JPG"]);
  assert.equal(picturesToFetch(Array.from({ length: 90 }, (_, i) => file(`${i}.png`)), {}).at(-1)!.name, "89.png");
});
