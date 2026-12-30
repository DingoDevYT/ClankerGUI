import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyEvent, applyEvents, countLines, findArtifacts, findChanges, folderName, recentFolders, stylesFolder } from "./conversation.ts";
import type { Message, ProviderEvent } from "./types.ts";

const run = (...events: ProviderEvent[]) =>
  events.reduce(applyEvent, { id: "m", role: "assistant", parts: [] } as Message);

// The Rust side applies the same events to the same messages, so both read these cases.
const cases = JSON.parse(readFileSync(new URL("../../fixtures/events.json", import.meta.url), "utf8"));
for (const { name, events, ...expected } of cases) {
  test(name, () => assert.deepEqual(run(...events), { id: "m", role: "assistant", ...expected }));
}

test("a step ends in the reply that began it", () => {
  const step = { type: "tool", id: "t", name: "Bash", parentId: null, input: {} } as const;
  const messages: Message[] = [{ id: "a", role: "assistant", parts: [step] }, { id: "u", role: "user", parts: [] }, { id: "b", role: "assistant", parts: [] }];
  const text = (parentId: string | null): ProviderEvent => ({ type: "textDelta", text: "hi", parentId });
  const [first, , last] = applyEvents(messages, [{ type: "toolResult", id: "t", output: "ok", isError: false, change: null }, text("t"), text(null)]);
  assert.deepEqual([first.parts[0].type === "tool" && first.parts[0].output, first.parts[1]], ["ok", { type: "text", text: "hi", parentId: "t" }]);
  assert.deepEqual(last.parts, [{ type: "text", text: "hi" }]);
  assert.equal(applyEvents(messages, [{ type: "status", text: null }]), messages);
  assert.deepEqual(applyEvents([], [text(null)]), []);
});

test("finished code fences and edited pages become artifacts", () => {
  const change = { path: "C:\\site\\index.html", created: true, hunks: [{ oldStart: 0, newStart: 1, lines: ["+a", "-b", " c"] }] };
  const message = run(
    { type: "textDelta", text: "```html\n<b>hi</b>\n```\nthen\n```ts\nunfinished", parentId: null },
    { type: "toolCall", id: "w", name: "Write", parentId: null, input: {} },
    { type: "toolResult", id: "w", output: "", isError: false, change },
    { type: "toolCall", id: "e", name: "Edit", parentId: null, input: {} },
    { type: "toolResult", id: "e", output: "", isError: false, change },
  );
  assert.deepEqual(
    findArtifacts([message]).map((a) => [a.title, a.code]),
    [["html 1", "<b>hi</b>"], ["index.html", null]],
  );
  assert.equal(findChanges([message]).length, 2);
  assert.deepEqual(countLines(change), { added: 1, removed: 1 });
});

test("chats that were given no folder say so", () => {
  const scratch = "C:\\Users\\me\\AppData\\Roaming\\Claude\\scratch-workspaces\\a\\b\\scratch-2026-12-27-e31055";
  assert.deepEqual([scratch, null, "C:\\work\\game"].map(folderName), ["No folder", "No folder", "game"]);
  assert.deepEqual(recentFolders([{ cwd: scratch }, { cwd: "C:\\a" }]), ["C:\\a"]);
});

test("folders of styles are kept apart from projects", () => {
  const data = "C:\\Users\\me\\AppData\\Roaming\\com.clankergui.desktop\\styles";
  assert.equal(stylesFolder(`${data}\\my-style-a1`), data);
  assert.equal(stylesFolder("C:\\work\\styles\\app"), undefined);
  assert.deepEqual(recentFolders(["C:\\a", `${data}\\x`, null, "C:\\b", "C:\\a"].map((cwd) => ({ cwd }))), ["C:\\a", "C:\\b"]);
});
