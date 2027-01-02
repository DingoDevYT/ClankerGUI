import assert from "node:assert/strict";
import { test } from "node:test";
import { BLANK, type Choices, chatChoices, findSkills, honestNote, isLoadout, pickJob, remember, saveLoadout, suggest, takeOver, toggleTool, toOptions } from "./setup.ts";
import type { Catalog, ChatSetup, ConversationMeta, Settings } from "./types.ts";

const choice = (id: string, description = "") => ({ id, name: id, description });
const catalog: Catalog = {
  models: [],
  commands: ["clear", "short", "stop-motion-video", "impeccable:impeccable", "x:humanizer", "dataviz"].map((id) => choice(id, id === "dataviz" ? "Draws charts" : "")),
  tools: ["Unity", "Blender", "Vercel"].map((id) => choice(id)),
};
const blank: Choices = { cwd: "C:\\game", pace: "balanced", model: "default", effort: "default", setup: BLANK };
const set = (patch: Partial<ChatSetup>, base = blank): Choices => ({ ...base, setup: { ...base.setup, ...patch } });

test("each job brings its own starting choices", () => {
  const game = pickJob(blank, "game", catalog).setup;
  assert.deepEqual([game.tools, game.skills, game.can], [["Unity", "Blender"], [], { edit: "yes", run: "ask", web: "yes", publish: "no" }]);
  assert.deepEqual(pickJob(blank, "video", catalog).setup.skills, ["short", "stop-motion-video"]);
  assert.deepEqual(pickJob(blank, "app", catalog).setup.skills, ["impeccable:impeccable"]);
  assert.equal(pickJob(blank, "research", catalog).setup.can.edit, "ask");
  // Without the tools or skills on this PC, nothing is narrowed or named.
  const bare = pickJob(blank, "game", { ...catalog, tools: [choice("Vercel")] }).setup;
  assert.equal(bare.tools, null);
  assert.deepEqual(pickJob(blank, "video", { ...catalog, commands: [] }).setup.skills, []);
});

test("changing the job keeps what you chose yourself", () => {
  const picked = set({ can: { ...BLANK.can, publish: "yes" } }, pickJob(blank, "game", catalog));
  const video = pickJob(picked, "video", catalog).setup;
  assert.deepEqual([video.tools, video.skills, video.can.publish], [null, ["short", "stop-motion-video"], "yes"]);
  assert.deepEqual(pickJob(pickJob(blank, "game", catalog), null, catalog), blank);
  // The list of skills and tools can arrive after the job was picked.
  const early = pickJob(blank, "game");
  assert.deepEqual(pickJob(early, "game", catalog, null).setup.tools, ["Unity", "Blender"]);
});

const chat = (patch: Partial<ConversationMeta>): ConversationMeta => ({
  id: "a", title: "A", provider: "p", model: "m", effort: "high", mode: "manual", pace: "quiet", setup: null, cwd: "C:\\site", sessionId: null, updatedAt: 1, pinned: false, icon: null, tint: null, account: null, parent: null, archivedAt: null, ...patch,
});

test("copying a chat takes everything but its goal", () => {
  const now = set({ goal: "Mine" });
  const setup: ChatSetup = { ...BLANK, job: "app", goal: "Theirs", note: "n", files: ["a.md"], skills: ["short"], tools: [], cpu: 30 };
  const copied = takeOver(now, chatChoices(chat({ setup })));
  assert.deepEqual(copied, { cwd: "C:\\site", pace: "quiet", model: "m", effort: "high", setup: { ...setup, goal: "Mine" } });
  assert.equal(takeOver(now, chatChoices(chat({ mode: "acceptEdits" }))).setup.can.edit, "yes");
  assert.deepEqual(chatChoices(chat({ mode: "bypassPermissions" })).setup.can, { ...BLANK.can, edit: "yes" });
});

test("a phone takes over only what it may choose", () => {
  const free = { ...set({ can: { edit: "yes", run: "yes", web: "yes", publish: "yes" } }), cwd: "C:\\new" };
  const taken = takeOver(blank, free, ["C:\\game"]);
  assert.deepEqual([taken.cwd, taken.setup.can], ["C:\\game", { edit: "yes", run: "ask", web: "yes", publish: "yes" }]);
  assert.equal(takeOver(blank, free, ["C:\\new"]).cwd, "C:\\new");
  assert.deepEqual(takeOver(blank, free), free);
});

test("loadouts forget the goal and replace their namesake", () => {
  const game = set({ goal: "Fishing" }, pickJob(blank, "game", catalog));
  const saved = saveLoadout([], "Game", game, "1");
  assert.deepEqual([saved[0].id, saved[0].setup.goal, saved[0].setup.job], ["1", "", "game"]);
  assert.ok(isLoadout(game, saved[0]) && !isLoadout(blank, saved[0]));
  const again = saveLoadout([...saved, { ...saved[0], id: "2", name: "Other" }], "game", blank, "3");
  assert.deepEqual(again.map((l) => [l.id, l.name, l.setup.job]), [["1", "game", null], ["2", "Other", "game"]]);
});

test("skills are found by name first, then by what they do, latest used on top", () => {
  const ids = (query: string, recent: string[] = []) => findSkills(catalog.commands, recent, query).map((c) => c.id);
  assert.deepEqual(ids("s"), ["short", "stop-motion-video", "dataviz"]);
  assert.deepEqual(ids("s", ["stop-motion-video"]), ["stop-motion-video", "short", "dataviz"]);
  assert.deepEqual(ids("charts"), ["dataviz"]);
  assert.equal(ids("", ["dataviz"])[0], "dataviz");
  assert.deepEqual(ids("nothing"), []);
  assert.deepEqual(remember(["a", "b"], ["b", "c"]), ["b", "c", "a"]);
});

test("the screen shows what is on, a few ideas, and how many more there are", () => {
  const { chips, more } = suggest(pickJob(blank, "game", catalog).setup, catalog, ["short"]);
  assert.deepEqual(chips.map((c) => [c.id, c.on]), [["Unity", true], ["Blender", true], ["Vercel", false], ["short", false], ["stop-motion-video", false]]);
  assert.equal(more, 3);
  assert.deepEqual(suggest(BLANK, undefined, []), { chips: [], more: 0 });
});

test("having every tool on means no limit", () => {
  assert.deepEqual(toggleTool(null, "Vercel", catalog), ["Unity", "Blender"]);
  assert.equal(toggleTool(["Unity", "Blender"], "Vercel", catalog), null);
});

test("a chat starts out asking, with its limits in the setup", () => {
  const settings = { provider: "p", model: "m", effort: "low", mode: "bypassPermissions" } as Settings;
  const options = toOptions({ ...set({ goal: " Go ", skills: ["short", "gone"] }), effort: "max" }, settings, catalog);
  assert.deepEqual([options.provider, options.model, options.effort], ["p", "default", "max"]);
  assert.deepEqual([options.mode, options.setup!.goal, options.setup!.skills], ["manual", "Go", ["short"]]);
});

test("the note under the permissions is honest about their gaps", () => {
  const { can } = BLANK;
  assert.match(honestNote({ ...can, publish: "no" }), /^Blocks .* slip past\.$/);
  assert.match(honestNote({ ...can, run: "yes" }), /^Asks before .* anywhere on your PC\.$/);
  assert.match(honestNote({ ...can, run: "yes", edit: "no" }), /one that changes files\.$/);
  assert.match(honestNote({ ...can, publish: "yes" }), /still asks/);
  assert.equal(honestNote({ ...can, run: "no" }), "");
});
