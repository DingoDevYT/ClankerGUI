import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { deviceName, type Handlers, phone } from "./transport.ts";

class FakeSocket {
  static all: FakeSocket[] = [];
  url: string;
  sent: any[] = [];
  closed = false;
  onopen?: () => void;
  onmessage?: ((event: { data: string }) => void) | null;
  onclose?: ((event: { code: number }) => void) | null;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.onclose?.({ code: 1006 });
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  signIn(snapshot: unknown = {}) {
    this.onopen!();
    this.receive({ snapshot });
  }
}

let page: EventTarget;
let saved: Map<string, string>;
let log: unknown[];
let handlers: Handlers;
const latest = () => FakeSocket.all.at(-1)!;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  FakeSocket.all = [];
  page = new EventTarget();
  saved = new Map([["token", "secret"]]);
  log = [];
  handlers = {
    link: (link) => log.push(link),
    snapshot: (snapshot) => log.push({ snapshot }),
    event: (event) => log.push(event),
    problem: (problem) => log.push({ problem }),
  };
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    location: { origin: "http://192.168.1.20:7717", pathname: "/", search: "", hash: "", reload: () => log.push("reload") },
    history: { replaceState: (_: unknown, __: string, url: string) => log.push({ url }) },
    addEventListener: page.addEventListener.bind(page),
    document: Object.assign(new EventTarget(), { hidden: false }),
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    },
  });
});

test("signs in first, then matches replies to calls and passes events on", async () => {
  const link = phone();
  await link.connect(handlers);
  const early = link.call("provider_status", { provider: "p" });
  latest().signIn({ client: "c" });
  assert.equal(latest().url, "ws://192.168.1.20:7717/ws");
  assert.deepEqual(latest().sent, [{ token: "secret" }, { id: 1, method: "provider_status", params: { provider: "p" } }]);
  const refused = link.call("rename_conversation");
  latest().receive({ event: { type: "chatDeleted", id: "a" } });
  latest().receive({ id: 2, error: "No such chat." });
  latest().receive({ id: 1, result: { ready: true } });
  assert.deepEqual(await early, { ready: true });
  await assert.rejects(refused, (error) => error === "No such chat.");
  assert.deepEqual(log, ["connecting", "online", { snapshot: { client: "c" } }, { type: "chatDeleted", id: "a" }]);
});

test("reconnects with growing pauses, and starts over once it works", async () => {
  await phone().connect(handlers);
  latest().signIn();
  const pauses = [500, 1000, 2000, 4000, 8000, 10_000, 10_000];
  for (const [i, pause] of pauses.entries()) {
    latest().onclose!({ code: 1006 });
    mock.timers.tick(pause - 1);
    assert.equal(FakeSocket.all.length, i + 1);
    mock.timers.tick(1);
    assert.equal(FakeSocket.all.length, i + 2);
  }
  latest().signIn({ client: "again" });
  assert.deepEqual(log.slice(-3), ["connecting", "online", { snapshot: { client: "again" } }]);
  latest().onclose!({ code: 1006 });
  mock.timers.tick(500);
  assert.equal(FakeSocket.all.length, pauses.length + 2);
});

test("an attempt that hangs is given up", async () => {
  await phone().connect(handlers);
  mock.timers.tick(10_000);
  assert.deepEqual(log, ["connecting", "offline"]);
  mock.timers.tick(500);
  assert.equal(FakeSocket.all.length, 2);
});

test("reconnects at once when the network or the page comes back", async () => {
  await phone().connect(handlers);
  latest().signIn();
  latest().onclose!({ code: 1006 });
  page.dispatchEvent(new Event("online"));
  assert.equal(FakeSocket.all.length, 2);
  latest().signIn();
  mock.timers.tick(40_000);
  assert.equal(FakeSocket.all.length, 2, "the pending retry was cancelled");
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(FakeSocket.all.length, 2);
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(FakeSocket.all.length, 3);
  assert.ok(FakeSocket.all[1].closed);
  assert.ok(!log.includes("offline") || log.lastIndexOf("offline") < log.lastIndexOf("online"));
});

test("in the phone app a hidden page lets go once its calls are answered, and comes back when shown", async () => {
  Object.defineProperty(navigator, "userAgent", { value: "Android ClankerGUI", configurable: true });
  const show = (hidden: boolean) => {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const link = phone();
  await link.connect(handlers);
  latest().signIn();
  const sending = link.call("send_message");
  show(true);
  assert.equal(latest().closed, false);
  latest().receive({ id: 1, result: null });
  await sending;
  assert.equal(latest().closed, true);
  mock.timers.tick(120_000);
  assert.equal(FakeSocket.all.length, 1);
  show(false);
  latest().signIn();
  assert.deepEqual([FakeSocket.all.length, log.at(-2)], [2, "online"]);
  Reflect.deleteProperty(navigator, "userAgent");
});

test("a silent link is replaced, and a ping keeps it", async () => {
  await phone().connect(handlers);
  latest().signIn();
  mock.timers.tick(40_000);
  latest().receive({ ping: true });
  mock.timers.tick(40_000);
  assert.equal(FakeSocket.all.length, 1);
  mock.timers.tick(5_000);
  assert.equal(FakeSocket.all.length, 2);
  assert.ok(!log.some((entry) => entry === undefined));
});

test("a drop rejects calls in flight, and calls made while reconnecting are sent afterwards", async () => {
  const link = phone();
  await link.connect(handlers);
  latest().signIn();
  const lost = link.call("get_conversation", { id: "a" });
  latest().onclose!({ code: 1006 });
  await assert.rejects(lost, (error) => error === "Lost the connection to your computer.");
  const waiting = link.call("save_image", { data: "" });
  mock.timers.tick(500);
  latest().signIn();
  assert.deepEqual(latest().sent.at(-1), { id: 2, method: "save_image", params: { data: "" } });
  latest().receive({ id: 2, result: "C:\\a.png" });
  assert.equal(await waiting, "C:\\a.png");
});

test("4401 forgets the token and stops trying", async () => {
  const link = phone();
  await link.connect(handlers);
  latest().onclose!({ code: 4401 });
  assert.deepEqual(log, ["connecting", "unpaired"]);
  assert.equal(saved.has("token"), false);
  mock.timers.tick(60_000);
  page.dispatchEvent(new Event("online"));
  assert.equal(FakeSocket.all.length, 1);
  await assert.rejects(link.call("usage"), (error) => typeof error === "string");
});

test("a pairing link is hidden at once, then swapped for a token", async () => {
  saved.clear();
  location.hash = "#pair=abc";
  const request = mock.fn(async (_url: string, _options: RequestInit) => {
    assert.deepEqual(log[0], { url: "/" });
    return Response.json({ token: "fresh" });
  });
  Object.assign(globalThis, { fetch: request });
  await phone().connect(handlers);
  assert.equal(request.mock.calls[0].arguments[0], "/pair");
  assert.equal(JSON.parse(request.mock.calls[0].arguments[1].body as string).code, "abc");
  latest().signIn();
  assert.deepEqual(latest().sent, [{ token: "fresh" }]);
});

test("a used pairing code says so and leaves the device unpaired", async () => {
  saved.clear();
  location.hash = "#pair=old";
  Object.assign(globalThis, { fetch: async () => new Response("", { status: 403 }) });
  await phone().connect(handlers);
  assert.equal(FakeSocket.all.length, 0);
  assert.equal(log.at(-2), "unpaired");
  assert.match((log.at(-1) as { problem: string }).problem, /^Could not pair/);
});

test("devices get readable names", () => {
  const names = {
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)": "iPhone",
    "Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140 Mobile Safari/537.36": "Android phone",
    "Mozilla/5.0 (Linux; Android 16; SM-X710) Chrome/140 Safari/537.36": "Android tablet",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64)": "Windows PC",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)": "Mac",
    "Mozilla/5.0 (X11; Linux x86_64)": "Browser",
  };
  for (const [agent, name] of Object.entries(names)) assert.equal(deviceName(agent), name);
});
