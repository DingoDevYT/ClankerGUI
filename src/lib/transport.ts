import { Channel, invoke } from "@tauri-apps/api/core";
import type { ServerEvent, Snapshot } from "./types.ts";

export type Link = "connecting" | "online" | "offline" | "unpaired";

export interface Handlers {
  link: (link: Link) => void;
  /** Comes before any event, and again after every reconnect. */
  snapshot: (snapshot: Snapshot) => void;
  event: (event: ServerEvent) => void;
  problem: (message: string) => void;
}

export interface Transport {
  remote: boolean;
  /** Rejects with a plain message. */
  call<T>(method: string, params?: Record<string, unknown> | ArrayBuffer, options?: { headers: Record<string, string> }): Promise<T>;
  connect(handlers: Handlers): Promise<void>;
}

const desktop: Transport = {
  remote: false,
  call: invoke,
  async connect({ snapshot, event }) {
    const early: ServerEvent[] = [];
    const events = new Channel<ServerEvent>((e) => early.push(e));
    snapshot(await invoke<Snapshot>("connect", { events }));
    early.forEach(event);
    events.onmessage = event;
  },
};

const TOKEN = "token";
const LOST = "Lost the connection to your computer.";
const FIRST_DELAY = 500;
const MAX_DELAY = 10_000;
/** The server speaks at least every 20 seconds, so this long a silence means the link is dead. */
const SILENCE = 45_000;

export function deviceName(agent: string) {
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? "Android phone" : "Android tablet";
  return /iPhone|iPad/.exec(agent)?.[0] ?? (/Windows/.test(agent) ? "Windows PC" : /Mac/.test(agent) ? "Mac" : "Browser");
}

interface Request {
  frame: string;
  resolve: (result: any) => void;
  reject: (message: string) => void;
}

/** Whether the page is inside the ClankerGUI app for Android, which shows alerts itself. */
export const inPhoneApp = () => navigator.userAgent.includes("ClankerGUI");

export function phone(): Transport {
  let handlers: Handlers;
  let socket: WebSocket | undefined;
  let online = false;
  let delay = FIRST_DELAY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;
  const requests = new Map<number, Request>();

  function dropRequests() {
    online = false;
    for (const { reject } of requests.values()) reject(LOST);
    requests.clear();
  }

  function open() {
    clearTimeout(timer);
    if (socket) {
      socket.onmessage = socket.onclose = null;
      socket.close();
      socket = undefined;
    }
    // Requests made while offline have not been sent yet, so they wait for this attempt.
    if (online) dropRequests();
    const token = localStorage.getItem(TOKEN);
    if (!token) return handlers.link("unpaired");
    handlers.link("connecting");
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    socket = ws;
    timer = setTimeout(() => ws.close(), MAX_DELAY);
    ws.onopen = () => ws.send(JSON.stringify({ token }));
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (online || message.snapshot) {
        clearTimeout(timer);
        timer = setTimeout(open, SILENCE);
      }
      // The Android app keeps the addresses this comes with; the page stays at its own.
      if (message.ping || (message.addresses && !message.snapshot)) return;
      if (message.event) return handlers.event(message.event);
      if (message.snapshot) {
        delay = FIRST_DELAY;
        online = true;
        for (const { frame } of requests.values()) ws.send(frame);
        handlers.link("online");
        return handlers.snapshot(message.snapshot);
      }
      const request = requests.get(message.id);
      requests.delete(message.id);
      if (message.error === undefined) request?.resolve(message.result);
      else request?.reject(message.error);
      rest();
    };
    ws.onclose = ({ code }) => {
      clearTimeout(timer);
      dropRequests();
      if (code === 4401) {
        socket = undefined;
        localStorage.removeItem(TOKEN);
        return handlers.link("unpaired");
      }
      handlers.link("offline");
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    };
  }

  /** The phone app has its own connection for alerts, so a page nobody sees can let go of this one. */
  function rest() {
    if (!inPhoneApp() || !document.hidden || !online || requests.size) return;
    clearTimeout(timer);
    socket!.onmessage = socket!.onclose = null;
    socket!.close();
    online = false;
  }

  async function pair(code: string) {
    history.replaceState(null, "", location.pathname + location.search);
    handlers.link("connecting");
    const body = JSON.stringify({ code, name: deviceName(navigator.userAgent) });
    const paired = await fetch("/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body })
      .then(async (response) => {
        if (response.ok) localStorage.setItem(TOKEN, (await response.json()).token);
        return response.ok;
      })
      .catch(() => false);
    open();
    if (!paired) handlers.problem("Could not pair this device. Make a new code on your computer and scan it again.");
  }

  return {
    remote: true,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        if (!socket) return reject("This device is not connected to your computer.");
        const id = ++lastId;
        const frame = JSON.stringify({ id, method, params });
        requests.set(id, { frame, resolve, reject });
        if (online) socket.send(frame);
      }),
    async connect(to) {
      handlers = to;
      // After sleep or a network change a dead socket can still look open, so always replace it.
      const wake = () => localStorage.getItem(TOKEN) && open();
      addEventListener("online", wake);
      document.addEventListener("visibilitychange", () => (document.hidden ? rest() : wake()));
      const code = () => /^#pair=([^&]+)/.exec(location.hash)?.[1];
      // Opening a pairing link in a tab that already shows the app does not load the page again by itself.
      addEventListener("hashchange", () => code() && location.reload());
      const first = code();
      if (first) await pair(first);
      else open();
    },
  };
}

export const transport: Transport = "__TAURI_INTERNALS__" in globalThis ? desktop : phone();
