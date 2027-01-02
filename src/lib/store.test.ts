import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { type Handlers, transport } from "./transport.ts";
import type { ConversationMeta, FetchedConversation, Message, ProviderEvent, RunState, Snapshot } from "./types.ts";

let hashChanged!: () => void;
let kept = "";
let reloads = 0;
Object.assign(globalThis, {
  addEventListener: (name: string, listener: () => void) => name === "hashchange" && (hashChanged = listener),
  location: { hash: "", pathname: "/", reload: () => reloads++ },
  history: { replaceState: () => (location.hash = "") },
  matchMedia: () => new EventTarget(),
  // Looking for updates now and then would keep the tests from ending.
  setInterval: () => 0,
  dispatchEvent: () => true,
  localStorage: { getItem: () => null, setItem() {} },
  sessionStorage: { getItem: () => null, removeItem() {}, setItem: (_: string, value: string) => (kept = value) },
  document: { documentElement: { dataset: {} }, hasFocus: () => true },
});

interface Call {
  method: string;
  params: any;
  resolve: (result?: unknown) => void;
  reject: (error: string) => void;
}
let calls: Call[] = [];
let server!: Handlers;
Object.assign(transport, {
  call: (method: string, params: unknown) =>
    new Promise((resolve, reject) => calls.push({ method, params, resolve, reject })),
  connect: async (handlers: Handlers) => {
    server = handlers;
  },
});

const store = await import("./store.ts");
const { useApp } = store;
const get = useApp.getState;
await store.start();

const settle = () => new Promise((resolve) => setImmediate(resolve));
const sent = (method: string) => calls.filter((c) => c.method === method);
const answer = async (method: string, result?: unknown) => {
  sent(method).at(-1)!.resolve(result);
  await settle();
};

const meta = (id: string, patch: Partial<ConversationMeta> = {}): ConversationMeta => ({
  id,
  title: id,
  provider: "p",
  model: "m",
  effort: "default",
  mode: "manual",
  pace: "balanced",
  setup: null,
  cwd: null,
  sessionId: null,
  updatedAt: 1,
  pinned: false, icon: null, tint: null, account: null, parent: null, archivedAt: null,
  ...patch,
});
const text = (value: string): ProviderEvent => ({ type: "textDelta", text: value, parentId: null });
const user = (id: string): Message => ({ id, role: "user", parts: [{ type: "text", text: "hi" }] });
const reply = (id: string, value = ""): Message => ({
  id,
  role: "assistant",
  parts: value ? [{ type: "text", text: value }] : [],
});
const chat = (id: string, seq: number, ...messages: Message[]): FetchedConversation => ({ ...meta(id), seq, messages });
const run: RunState = { startedAt: 1, status: null, permissions: [] };
const snapshot = (patch: Partial<Snapshot> = {}): Snapshot => ({
  version: "1",
  client: "me",
  remote: true,
  settings: useApp.getInitialState().settings,
  providers: [],
  chats: [],
  arrangement: { folders: [], order: [], places: {} },
  runs: {},
  queues: {},
  overnight: null,
  usage: {},
  remoteLinks: {},
  background: {},
  cloud: {},
  totalMemory: 0,
  ...patch,
});
const said = (id: string) => get().open[id].messages.map((m) => m.parts.map((p) => (p.type === "tool" ? p.id : p.text)).join("|"));

const openIdle = async (id: string) => {
  server.snapshot(snapshot({ chats: [meta(id)] }));
  const opened = store.openChat(id);
  await answer("get_conversation", chat(id, 0));
  await opened;
};

beforeEach(async () => {
  // As a dropped link does, so no fetch is left hanging for the next test.
  for (const { reject } of calls) reject("Over.");
  await settle();
  useApp.setState(useApp.getInitialState(), true);
  calls = [];
});

test("an update is offered, and offered again if installing it fails", async () => {
  server.link("online");
  const looking = store.lookForUpdate();
  await answer("update_check", "0.3.0");
  await looking;
  assert.deepEqual(get().update, { version: "0.3.0", installing: false });
  store.installUpdate();
  assert.equal(get().update.installing, true);
  sent("update_install")[0].reject("no internet");
  await settle();
  assert.deepEqual([get().update.installing, get().problem], [false, "no internet"]);
});

test("a page on a phone that is older than the app loads the new one, with what was typed", async () => {
  useApp.setState({ remote: true });
  await openIdle("a");
  store.editDraft({ text: "half a thought" });
  store.installUpdate();
  server.link("offline");
  sent("update_install")[0].reject("Lost the connection to your computer.");
  await settle();
  assert.deepEqual([get().problem, get().update.installing, reloads], [null, true, 0]);
  server.snapshot(snapshot({ version: "2", chats: [meta("a")] }));
  assert.equal(reloads, 1);
  assert.deepEqual(JSON.parse(kept), { drafts: { a: { text: "half a thought", attachments: [] } }, activeId: "a" });
});

test("a chat that goes on in another app shows what is new", async () => {
  server.snapshot(snapshot({ chats: [meta("on"), meta("off")] }));
  for (const id of ["off", "on"]) {
    const opened = store.openChat(id);
    assert.equal(get().opening, id);
    await answer("get_conversation", chat(id, 0, user("u1")));
    await opened;
  }
  assert.deepEqual([get().opening, get().activeId], [null, "on"]);
  calls = [];
  // A new name is no reason to read it again; a later time is.
  server.event({ type: "chat", meta: meta("on", { title: "New" }) });
  assert.equal(sent("get_conversation").length, 0);
  for (const id of ["on", "off"]) server.event({ type: "chat", meta: meta(id, { updatedAt: 2 }) });
  assert.deepEqual(sent("get_conversation").map((c) => c.params.id), ["on"]);
  assert.equal(get().open.off, undefined);
  await answer("get_conversation", chat("on", 0, user("u1"), reply("r1", "More")));
  assert.deepEqual([get().open.on.messages.length, get().open.on.updatedAt], [2, 2]);
});

test("a new chat shows at once, then takes the real messages and streams", async () => {
  server.snapshot(snapshot());
  store.editDraft({ text: " Build it \nplease" });
  store.submitDraft();
  const id = get().activeId!;
  assert.match(id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(said(id), ["Build it \nplease"]);
  assert.equal(store.activeDraft(get()).text, "");
  const { request } = sent("send_message")[0].params;
  assert.deepEqual([request.conversationId, request.draft.text, request.options.pace], [id, "Build it \nplease", "balanced"]);

  server.event({ type: "turnStarted", meta: meta(id, { title: "Build it" }), user: user("u"), reply: reply("r"), run });
  assert.deepEqual(said(id), ["hi", ""]);
  assert.equal(store.activeRun(get()), run);
  assert.equal(get().chats[0].title, "Build it");

  const request1: ProviderEvent = { type: "permissionRequest", id: "p", toolId: null, tool: "Bash", input: {}, reason: null, alwaysLabel: null };
  server.event({ type: "turnEvents", id, seq: 1, events: [text("One"), { type: "status", text: "Busy" }, request1] });
  server.event({ type: "turnEvents", id, seq: 2, events: [text(" two"), { type: "raw", stream: "stdout", line: "x" }, { type: "modeChanged", mode: "plan" }] });
  assert.deepEqual(said(id), ["hi", "One two"]);
  assert.deepEqual([get().runs[id].status, get().runs[id].permissions.length], ["Busy", 1]);
  assert.equal(get().raw[id][0].line, "x");
  assert.equal(store.chatOptions(get()).mode, "plan");
  server.event({ type: "turnEvents", id, seq: 3, events: [{ type: "permissionClosed", id: "p" }] });
  assert.equal(get().runs[id].permissions.length, 0);

  server.event({ type: "turnEnded", meta: meta(id, { title: "Done", updatedAt: 9 }), reply: reply("r", "Final") });
  assert.deepEqual(said(id), ["hi", "Final"]);
  assert.equal(get().runs[id], undefined);
  assert.equal(get().unread[id], false);
  assert.equal(get().open[id].title, "Done");
});

test("raw output keeps its last 1500 lines", () => {
  server.snapshot(snapshot({ chats: [meta("a")], runs: { a: run } }));
  const events = Array.from({ length: 1600 }, (_, i): ProviderEvent => ({ type: "raw", stream: "stdout", line: `${i}` }));
  server.event({ type: "turnEvents", id: "a", seq: 1, events });
  assert.deepEqual([get().raw.a.length, get().raw.a[0].line], [1500, "100"]);
});

test("a send that fails gives the text back", async () => {
  server.snapshot(snapshot());
  store.editDraft({ text: "first", attachments: ["a.png"] });
  store.submitDraft();
  store.editDraft({ text: "" });
  sent("send_message")[0].reject("No.");
  await settle();
  assert.deepEqual([get().activeId, get().open, get().problem], [null, {}, "No."]);
  assert.deepEqual(store.activeDraft(get()), { text: "first", attachments: ["a.png"] });

  await openIdle("a");
  store.editDraft({ text: "second" });
  store.submitDraft();
  assert.deepEqual(said("a"), ["second"]);
  store.editDraft({ text: "typed since" });
  sent("send_message")[1].reject("No.");
  await settle();
  assert.deepEqual(said("a"), []);
  assert.equal(store.activeDraft(get()).text, "second\n\ntyped since");
});

test("a running chat nobody opened is fetched, and what the copy holds is not applied twice", async () => {
  server.snapshot(snapshot({ chats: [meta("a")], runs: { a: run } }));
  server.event({ type: "turnEvents", id: "a", seq: 4, events: [text("two ")] });
  server.event({ type: "turnEvents", id: "a", seq: 5, events: [text("three ")] });
  server.event({ type: "chat", meta: meta("a", { title: "Renamed" }) });
  await answer("get_conversation", chat("a", 4, user("u"), reply("r", "one two ")));
  assert.deepEqual(said("a"), ["hi", "one two three "]);
  assert.equal(get().open.a.title, "Renamed");
  // On the desktop, events can also turn up after a copy that already holds them.
  server.event({ type: "turnEvents", id: "a", seq: 4, events: [text("two ")] });
  server.event({ type: "turnEvents", id: "a", seq: 6, events: [text("four")] });
  assert.deepEqual(said("a"), ["hi", "one two three four"]);
});

test("a turn that starts and ends during the fetch comes out whole, whichever moment the copy is from", async () => {
  const done = reply("r", "All of it");
  for (const copy of [chat("a", 0), chat("a", 1, user("u"), reply("r", "All")), chat("a", 2, user("u"), done)]) {
    server.snapshot(snapshot({ chats: [meta("a")] }));
    server.event({ type: "turnStarted", meta: meta("a"), user: user("u"), reply: reply("r"), run });
    server.event({ type: "turnEvents", id: "a", seq: 1, events: [text("All")] });
    server.event({ type: "turnEvents", id: "a", seq: 2, events: [text(" of")] });
    server.event({ type: "turnEnded", meta: meta("a"), reply: done });
    await answer("get_conversation", copy);
    assert.deepEqual(said("a"), ["hi", "All of it"]);
    assert.equal(get().unread.a, true);
  }
});

test("queued messages come back only to the device they were typed on", async () => {
  await openIdle("a");
  store.editDraft({ text: "typing" });
  const draft = { text: "queued", attachments: ["a.png"] };
  server.event({ type: "queue", id: "a", items: [{ id: "q", sending: false, ...draft }] });
  assert.equal(store.activeQueue(get())[0].id, "q");
  store.removeQueued("q");
  assert.deepEqual(sent("remove_queued")[0].params, { conversationId: "a", itemId: "q" });
  server.event({ type: "queueReturned", id: "a", client: "other", draft });
  assert.equal(store.activeDraft(get()).text, "typing");
  server.event({ type: "queueReturned", id: "a", client: "me", draft });
  assert.deepEqual(store.activeDraft(get()), { text: "queued\n\ntyping", attachments: ["a.png"] });
});

test("a message taken out of the queue goes back in the box", async () => {
  await openIdle("a");
  store.editDraft({ text: "typing" });
  const removing = store.removeQueued("q");
  assert.equal(store.activeDraft(get()).text, "typing");
  await answer("remove_queued", { text: "queued", attachments: ["a.png"] });
  await removing;
  assert.deepEqual(store.activeDraft(get()), { text: "queued\n\ntyping", attachments: ["a.png"] });
  // One that Claude is reading already stays where it is.
  const late = store.removeQueued("q");
  await answer("remove_queued", null);
  await late;
  assert.equal(store.activeDraft(get()).text, "queued\n\ntyping");
});

test("a chat in the cloud says when it is done, and takes no files", async () => {
  const cloud = { id: "cloud", name: "Cloud", available: true, cloud: true, modes: [] };
  const standing = (status: "working" | "idle") => ({ status, repository: "boats", branch: null, link: "" });
  server.snapshot(snapshot({ providers: [cloud], chats: [meta("a", { provider: "cloud" }), meta("b", { provider: "cloud" })], cloud: { b: standing("working") } }));
  const opened = store.openChat("a");
  await answer("get_conversation", { ...chat("a", 0), provider: "cloud" });
  await opened;
  server.event({ type: "cloud", id: "b", chat: standing("idle") });
  server.event({ type: "cloud", id: "a", chat: standing("idle") });
  assert.deepEqual([get().unread.b, get().unread.a, get().cloud.b.status], [true, undefined, "idle"]);
  store.attach(["a.png"]);
  assert.deepEqual([store.activeDraft(get()).attachments, get().problem], [[], "Files cannot be sent to a cloud session from here."]);
  assert.equal(store.inCloud(get(), meta("c")), false);
});

test("a reconnect fetches the open chat again and catches up on what was missed", async () => {
  await openIdle("a");
  useApp.setState({ runs: { b: run } });
  server.snapshot(snapshot({ client: "me again", chats: [meta("a"), meta("b")] }));
  assert.equal(get().activeId, "a");
  assert.equal(get().unread.b, true);
  await answer("get_conversation", chat("a", 7, user("u"), reply("r", "Missed")));
  assert.deepEqual(said("a"), ["hi", "Missed"]);
  server.snapshot(snapshot({ chats: [meta("b")] }));
  assert.deepEqual([get().activeId, get().open], [null, {}]);
});

test("options are kept per chat and remembered, except bypass", async () => {
  await openIdle("a");
  store.setOptions({ mode: "bypassPermissions", pace: "blitz" });
  assert.deepEqual(sent("set_chat_options")[0].params.options, { provider: "p", model: "m", effort: "default", mode: "bypassPermissions", pace: "blitz", setup: null, cwd: null, account: null, parent: null });
  assert.deepEqual([get().settings.mode, get().settings.pace], ["manual", "blitz"]);
  sent("set_chat_options")[0].reject("Not from a phone.");
  await settle();
  assert.equal(store.chatOptions(get()).mode, "manual");
  store.newChat();
  assert.equal(get().fresh.pace, "blitz");
});

test("a message that is changed takes the chat back once it is sent, and not before", async () => {
  server.snapshot(snapshot({ chats: [meta("a")] }));
  const opened = store.openChat("a");
  await answer("get_conversation", chat("a", 0, user("u1"), reply("r1", "One"), user("u2"), reply("r2", "Two")));
  await opened;
  const box = () => get().drafts.a?.text;
  store.editDraft({ text: "half a thought" });
  const [first, , second] = get().open.a.messages;
  store.startEditing(first);
  assert.deepEqual([box(), get().editing.a.message], ["hi", "u1"]);
  store.startEditing(second);
  store.stopEditing("a");
  assert.deepEqual([box(), get().editing.a], ["half a thought", undefined]);

  store.startEditing(second);
  store.editDraft({ text: "hello" });
  store.putFilesBack("a", true);
  store.submitDraft();
  store.submitDraft();
  assert.deepEqual(sent("edit_message").map((c) => c.params), [{ conversationId: "a", messageId: "u2", draft: { text: "hello", attachments: [] }, files: true }]);
  assert.deepEqual([box(), sent("send_message").length], ["half a thought", 0]);
  // What was queued comes back to the box while Claude stops.
  server.event({ type: "queueReturned", id: "a", client: "me", draft: { text: "queued", attachments: [] } });
  sent("edit_message")[0].reject("No copies.");
  await settle();
  assert.deepEqual([box(), get().problem, get().editing.a.files, get().editing.a.sent], ["hello", "No copies.", true, undefined]);

  store.putFilesBack("a", false);
  store.submitDraft();
  server.event({ type: "chat", meta: meta("a", { updatedAt: 2 }) });
  await answer("get_conversation", chat("a", 1, user("u1"), reply("r1", "One"), user("u3"), reply("r3")));
  await answer("edit_message");
  assert.deepEqual([said("a"), get().editing.a, box()], [["hi", "One", "hi", ""], undefined, "queued\n\nhalf a thought"]);
});

test("chats go where they are put, in folders of your own, and come back if the PC says no", async () => {
  const chats = [meta("a", { updatedAt: 4 }), meta("b", { updatedAt: 3 }), meta("c", { updatedAt: 2, pinned: true }), meta("old", { updatedAt: 1, archivedAt: 9 })];
  server.snapshot(snapshot({ chats }));
  const now = () => get().arrangement;
  store.nudgeChat("a", 1);
  assert.deepEqual(now().order, ["b", "a", "c"]);
  // There is nothing below it in its own part of the list.
  store.nudgeChat("a", 1);
  assert.equal(sent("arrange").length, 1);

  store.addFolder("c");
  const folder = now().folders[0].id;
  assert.deepEqual([now().places, get().naming, get().chats.find((c) => c.id === "c")!.pinned], [{ c: folder }, folder, false]);
  store.changeFolder(folder, { name: "Games" });
  store.moveChat("b", folder, "c", true);
  assert.deepEqual([now().order, now().places, now().folders[0].name], [["a", "c", "b"], { b: folder, c: folder }, "Games"]);
  store.moveChat("b", "pinned");
  assert.deepEqual(sent("pin_conversation").map((c) => c.params), [{ id: "c", pinned: false }, { id: "b", pinned: true }]);

  store.removeFolder(folder);
  assert.deepEqual([now().folders, now().places], [[], {}]);
  sent("arrange").at(-1)!.reject("No.");
  await settle();
  assert.equal(now().folders[0].name, "Games");
  server.event({ type: "arrangement", arrangement: { folders: [], order: ["a"], places: {} } });
  assert.deepEqual(now().order, ["a"]);
});

test("a chat started in a folder ends up there", async () => {
  server.snapshot(snapshot({ chats: [meta("a", { cwd: "C:\game" })], arrangement: { folders: [{ id: "f", name: "F", tint: null }], order: ["a"], places: { a: "f" } } }));
  store.newChatIn("f");
  assert.equal(get().fresh.cwd, "C:\game");
  store.startFresh();
  store.editDraft({ text: "Hello" });
  store.submitDraft();
  const id = get().activeId!;
  assert.deepEqual(get().arrangement.places, { a: "f" });
  await answer("send_message");
  assert.deepEqual([get().arrangement.places, get().arrangement.order], [{ a: "f", [id]: "f" }, [id, "a"]]);
  store.newChatIn("f");
  store.newChat();
  assert.equal(get().startIn, null);
});

test("a new chat can be kept on one account from its first message", async () => {
  server.snapshot(snapshot());
  store.startFresh();
  store.setOptions({ account: "work" });
  store.editDraft({ text: "Hello" });
  store.submitDraft();
  const { conversationId, options } = sent("send_message")[0].params.request;
  assert.deepEqual([options.account, get().open[conversationId].account], ["work", "work"]);
  store.newChat();
  assert.equal(get().fresh.account, null);
});

test("losing access forgets the chats", async () => {
  await openIdle("a");
  server.link("unpaired");
  assert.deepEqual([get().link, get().ready, get().chats, get().open], ["unpaired", false, [], {}]);
});

test("an alert on the phone opens its chat, before or after the app has loaded", async () => {
  location.hash = "#chat=b";
  hashChanged();
  assert.equal(calls.length, 0);
  server.snapshot(snapshot({ chats: [meta("a"), meta("b")] }));
  await answer("get_conversation", chat("b", 0));
  assert.deepEqual([get().activeId, location.hash], ["b", ""]);

  location.hash = "#chat=a";
  hashChanged();
  await answer("get_conversation", chat("a", 0));
  assert.equal(get().activeId, "a");

  location.hash = "#chat=deleted";
  hashChanged();
  await settle();
  assert.deepEqual([get().activeId, location.hash], ["a", ""]);
});
