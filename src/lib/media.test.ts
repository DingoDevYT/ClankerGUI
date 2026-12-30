import assert from "node:assert/strict";
import { test } from "node:test";
import { listMedia, searchMedia } from "./media.ts";
import type { Media, Message } from "./types.ts";

const file = (path: string, part = 0, kind: Media["kind"] = "image"): Media => ({ path, part, kind, id: path });
const messages: Message[] = [
  { id: "u1", role: "user", parts: [{ type: "text", text: "Draw a harbour" }], attachments: ["C:\\p\\1234567890123456-sketch.png"] },
  {
    id: "r1",
    role: "assistant",
    startedAt: 5,
    parts: [
      { type: "text", text: "First the boats." },
      { type: "tool", id: "t", name: "Bash", parentId: null, input: { command: "render boats.png" } },
      { type: "text", text: "Now the lighthouse." },
      { type: "text", text: "All done." },
    ],
  },
  { id: "u2", role: "user", parts: [{ type: "text", text: "Animate it" }] },
  { id: "r2", role: "assistant", startedAt: 9, parts: [{ type: "text", text: "Here is Harbour.mp4 and boats.png" }] },
];
const media = {
  u1: [file("C:\\p\\1234567890123456-sketch.png")],
  r1: [file("C:\\w\\boats.png", 1), file("C:\\w\\tower.png", 2)],
  r2: [file("C:\\w\\Harbour.mp4", 0, "video"), file("C:\\w\\boats.png")],
};
const names = (query = "", kind?: Media["kind"]) => searchMedia(listMedia(messages, media), query, kind).map((f) => f.name);

test("media is listed newest first, each file where it was last", () => {
  assert.deepEqual(names(), ["boats.png", "Harbour.mp4", "tower.png", "sketch.png"]);
  const [boats, , , sketch] = listMedia(messages, media);
  assert.deepEqual([boats.message, boats.at, sketch.message, sketch.at], ["r2", 9, "u1", 5]);
});

test("a search looks at names, what was asked, and what was said around a file", () => {
  assert.deepEqual(names("harbour"), ["Harbour.mp4", "boats.png", "tower.png", "sketch.png"]);
  assert.deepEqual(names("LIGHTHOUSE"), ["tower.png"]);
  assert.deepEqual(names("animate boats"), ["boats.png", "Harbour.mp4"]);
  assert.deepEqual(names("harbour", "video"), ["Harbour.mp4"]);
  assert.deepEqual(names("submarine"), []);
});
