import assert from "node:assert/strict";
import { test } from "node:test";
import { inOrder, partOf, placeChat, placeFolder, UNARRANGED, withFolder, withoutFolder } from "./arrange.ts";
import type { Arrangement } from "./types.ts";

const folder = (id: string) => ({ id, name: id, tint: null });
const ids = (...list: string[]) => list.map((id) => ({ id }));

test("chats stay where they were put, and new ones come on top", () => {
  assert.deepEqual(inOrder(ids("new", "a", "newer", "b"), ["b", "gone", "a"]), ids("new", "newer", "b", "a"));
  assert.deepEqual(inOrder(ids("b", "a"), []), ids("b", "a"));
});

test("moving a chat keeps every other one where it stands", () => {
  const shown = ["a", "b", "c", "d"];
  const order = (...to: [string?, boolean?]) => placeChat(UNARRANGED, shown, "b", "chats", ...to).order;
  assert.deepEqual(order("d"), ["a", "c", "b", "d"]);
  assert.deepEqual(order("d", true), ["a", "c", "d", "b"]);
  assert.deepEqual(order(), ["b", "a", "c", "d"]);
  assert.deepEqual(placeChat({ ...UNARRANGED, order: ["archived", "b"] }, ["a", "b"], "b", "chats", "a").order, ["b", "a", "archived"]);
});

test("a chat is in one folder at most, and remembers it while it is pinned", () => {
  const start: Arrangement = { folders: [folder("f"), folder("g")], order: [], places: { a: "f" } };
  assert.deepEqual(placeChat(start, ["a"], "a", "g").places, { a: "g" });
  assert.deepEqual(placeChat(start, ["a"], "a", "pinned").places, { a: "f" });
  assert.deepEqual(placeChat(start, ["a"], "a", "chats").places, {});
  const at = (id: string, pinned = false, cloud = false) => partOf({ id, pinned }, { ...start, places: { a: "f", b: "gone" } }, cloud);
  assert.deepEqual([at("a"), at("a", true), at("b"), at("c", false, true), at("a", false, true)], ["f", "pinned", "chats", "cloud", "f"]);
});

test("folders can be moved, and give their chats back when they go", () => {
  const three: Arrangement = { folders: [folder("a"), folder("b"), folder("c")], order: ["x"], places: { x: "b", y: "c" } };
  const names = (arrangement: Arrangement) => arrangement.folders.map((f) => f.id).join("");
  assert.deepEqual([names(placeFolder(three, "a", "c", true)), names(placeFolder(three, "c", "a", false)), names(placeFolder(three, "a", "a", true)), names(placeFolder(three, "a", "x", true))], ["bca", "cab", "abc", "abc"]);
  assert.equal(names(withFolder(three, folder("new"))), "newabc");
  assert.deepEqual(withoutFolder(three, "b"), { folders: [folder("a"), folder("c")], order: ["x"], places: { y: "c" } });
});
