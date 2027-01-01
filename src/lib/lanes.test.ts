import assert from "node:assert/strict";
import { test } from "node:test";
import { sortLanes } from "./lanes.ts";
import type { ConversationMeta } from "./types.ts";

const chat = (id: string, updatedAt: number, parent: string | null = null, pinned = false) => ({ id, updatedAt, parent, pinned }) as ConversationMeta;
const sorted = (...chats: ConversationMeta[]) => {
  const { mains, lanes } = sortLanes(chats);
  return [mains.map((c) => c.id), Object.fromEntries([...lanes].map(([id, list]) => [id, list.map((c) => c.id)]))];
};

test("lanes go with their main chat, which moves up when they are used", () => {
  assert.deepEqual(sorted(chat("lane 2", 9, "main"), chat("other", 5), chat("lane 1", 4, "main"), chat("main", 1)), [["main", "other"], { main: ["lane 2", "lane 1"] }]);
  assert.deepEqual(sorted(chat("lane of a lane", 3, "lane"), chat("lane", 2, "main"), chat("main", 1)), [["main"], { main: ["lane of a lane", "lane"] }]);
});

test("a lane stands on its own once its main chat is gone, or when it is pinned by itself", () => {
  assert.deepEqual(sorted(chat("lane", 2, "gone")), [["lane"], {}]);
  assert.deepEqual(sorted(chat("lane", 2, "main", true), chat("main", 1)), [["lane", "main"], {}]);
  assert.deepEqual(sorted(chat("lane", 2, "main", true), chat("main", 1, null, true)), [["main"], { main: ["lane"] }]);
  assert.deepEqual(sorted(chat("a", 2, "b"), chat("b", 1, "a")), [["a", "b"], {}], "each other's lane, which should never be");
});
