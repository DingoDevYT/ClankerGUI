import { ArrowUp, ChevronDown, Square, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { styles } from "../styles/api";
import { brief } from "../styles/brief";
import { lookOver } from "../styles/look";
import { apply, type Look, listOwn, makeLook, useStyle, useStyles } from "../styles/runtime";
import { MessageView } from "./MessageView";
import { Perch } from "./Perch";
import { PermissionCard } from "./PermissionCard";
import { Resizer } from "./Resizer";
import { Button, Icon, IconButton } from "./ui";
import { WindowControls } from "./WindowControls";

const LOOK_EVERY = 700;
/** How often Claude is sent back to its own mistakes before the owner has to say so. */
const MENDS = 2;
const IDEAS = ["Make the text bigger", "Warmer colours", "Put the sidebar on the right", "Add a pomodoro timer to the sidebar"];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const report = (problems: string[]) =>
  problems.length ? `${problems.length} to fix, checked at ${new Date().toLocaleTimeString()}:\n\n${problems.map((p) => `- ${p}`).join("\n")}\n` : `No problems. Checked at ${new Date().toLocaleTimeString()}.\n`;

/** Follows the style's files: shows every good save, and says what is wrong with the others. */
function useFiles(id: string) {
  const [problems, setProblems] = useState<string[]>([]);
  const [steps, setSteps] = useState(0);
  const known = useRef<string[]>([]);
  const latest = useRef<Look>(null);
  const before = useRef<Look>(null);
  const holding = useRef(false);
  const stamp = useRef("");
  const checking = useRef<Promise<string[]>>(null);

  /** Looks at the files if they changed; resolves to what is wrong with them now. */
  const check = useCallback((): Promise<string[]> => {
    checking.current ??= (async () => {
      const now = await styles.stamp(id);
      if (now === stamp.current) return known.current;
      stamp.current = now;
      const { files } = await styles.read(id);
      let found: string[];
      let look: Look | null = null;
      try {
        look = makeLook(id, files);
        found = look.problems;
      } catch (error) {
        found = [error instanceof Error ? error.message : String(error)];
      }
      if (look && useStyles.getState().studio === id) {
        latest.current = look;
        before.current ??= look;
        if (!holding.current) apply(look);
        await sleep(350);
        const app = document.querySelector('[data-part="app"]');
        if (app && !holding.current) found = [...found, ...lookOver(app)];
      }
      known.current = found;
      setProblems(found);
      await styles.checked(id, report(found), !!look);
      return found;
    })().finally(() => (checking.current = null));
    return checking.current;
  }, [id]);

  useEffect(() => {
    styles.open(id, brief).then(setSteps, (error) => useApp.setState({ problem: String(error) }));
    const timer = setInterval(() => check().catch(() => {}), LOOK_EVERY);
    check().catch(() => {});
    return () => clearInterval(timer);
  }, [id, check]);

  const hold = (on: boolean) => {
    if (holding.current === on) return;
    holding.current = on;
    const look = on ? before.current : latest.current;
    if (look) apply(look);
  };
  return { problems, steps, setSteps, check, hold };
}

/** A chat about one style, next to the app wearing it. Drawn outside the app, so no style can break it. */
export function StyleStudio({ id }: { id: string }) {
  const folder = useStyles((s) => s.own.find((o) => o.id === id)?.folder);
  const name = useStyles((s) => (s.look.id === id ? s.look.manifest.name : s.own.find((o) => o.id === id)?.manifest?.name)) ?? "Your style";
  const old = useApp((s) => s.chats.find((c) => folder && c.cwd === folder)?.id);
  const [made, setMade] = useState<string | null>(null);
  const chatId = made ?? old ?? null;
  const chat = useApp((s) => (chatId ? s.open[chatId] : undefined));
  const run = useApp((s) => (chatId ? s.runs[chatId] : undefined));
  const link = useApp((s) => s.link);
  const [text, setText] = useState("");
  const [small, setSmall] = useState(false);
  const [error, setError] = useState("");
  const { problems, steps, setSteps, check, hold } = useFiles(id);
  const log = useRef<HTMLDivElement>(null);
  const mends = useRef(0);
  const wasRunning = useRef(false);
  const running = !!run;
  const asking = run?.permissions[0];

  useEffect(() => {
    if (!folder) listOwn().catch(() => {});
  }, [folder]);
  useEffect(() => {
    if (!chatId || chat || running) return;
    api.getConversation(chatId).then((copy) => useApp.setState((s) => (s.open[chatId] ? s : { open: { ...s.open, [chatId]: copy } })), () => {});
  }, [chatId, chat, running]);
  useEffect(() => {
    log.current?.scrollTo(0, log.current.scrollHeight);
  }, [chat?.messages, asking]);
  useEffect(() => {
    const stage = document.querySelector<HTMLElement>(".stage");
    if (stage) stage.dataset.studio = small ? "small" : "";
  }, [small]);

  const say = async (words: string, mend = false) => {
    const chat = chatId ?? newId();
    if (!mend) mends.current = 0;
    setError("");
    setMade(chat);
    try {
      await styles.say(id, chat, words);
    } catch (problem) {
      setError(String(problem));
      if (!mend) setText(words);
    }
  };
  const send = () => {
    if (!text.trim()) return;
    say(text.trim());
    setText("");
  };

  // Each finished reply is one step of undo. Mistakes left in the files go straight back to Claude.
  useEffect(() => {
    const finished = wasRunning.current && !running;
    wasRunning.current = running;
    if (!finished) return;
    (async () => {
      await sleep(LOOK_EVERY);
      const wrong = await check();
      setSteps(await styles.keep(id));
      const stopped = useApp.getState().open[chatId!]?.messages.at(-1)?.summary?.stopped;
      if (wrong.length && !stopped && mends.current++ < MENDS) say(`ClankerGUI checked the files and found this. Please fix it.\n\n${wrong.map((p) => `- ${p}`).join("\n")}`, true);
    })().catch(() => {});
  }, [running]);

  const done = () => {
    const { style, projectStyles } = useApp.getState().settings;
    const used = style === id || Object.values(projectStyles).includes(id);
    // Until the choice is saved the studio keeps showing the style, so there is no flicker in between.
    (used ? Promise.resolve() : useStyle(id)).catch(() => {}).then(() => useStyles.setState({ studio: null }));
    listOwn().catch(() => {});
  };
  const undo = () => styles.undo(id).then(setSteps, (problem) => setError(String(problem)));
  const holdKeys = (on: boolean) => (e: { key: string }) => (e.key === " " || e.key === "Enter") && hold(on);

  return (
    <section aria-label={`Studio for ${name}`} data-small={small || undefined} className="studio flex flex-col">
      <Resizer panel="studio" edge="left" />
      <header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-1 pl-4 max-[60rem]:h-14 max-[60rem]:pr-2">
        <h2 data-tauri-drag-region className="min-w-0 flex-1 truncate text-base font-bold">{name}</h2>
        <IconButton icon={ChevronDown} label={small ? "Show the chat" : "Show more of the app"} onClick={() => setSmall(!small)} className={`min-[60rem]:hidden ${small ? "rotate-180" : ""}`} />
        <Button kind="solid" onClick={done} className="mr-1">Done</Button>
        <span className="max-[60rem]:hidden"><WindowControls /></span>
      </header>
      {!small && (
        <>
          <div className="flex shrink-0 gap-2 px-4 pb-2">
            <Button
              className="flex-1 touch-none select-none"
              title="Hold to see how it was when you opened the studio"
              onPointerDown={() => hold(true)}
              onPointerUp={() => hold(false)}
              onPointerLeave={() => hold(false)}
              onPointerCancel={() => hold(false)}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={holdKeys(true)}
              onKeyUp={holdKeys(false)}
              onBlur={() => hold(false)}
            >
              Before and after
            </Button>
            <Button className="flex items-center gap-1.5" disabled={running || !steps} onClick={undo}>
              <Icon of={Undo2} size={15} />
              Undo
            </Button>
          </div>
          <div ref={log} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-2 pb-4">
            {chat?.messages.map((message, i) => (
              <MessageView key={message.id} message={message} live={running && i === chat.messages.length - 1} cwd={chat.cwd} chatId={chat.id} />
            ))}
            {!chat && !running && (
              <div className="my-auto flex flex-col gap-2">
                <p className="pb-1 text-center text-lg font-bold text-balance">What should it look like?</p>
                {IDEAS.map((idea) => (
                  <button key={idea} type="button" onClick={() => say(idea)} className="rounded-2xl bg-surface px-4 py-2.5 text-left hover:bg-hover">{idea}</button>
                ))}
              </div>
            )}
          </div>
          {problems.length > 0 && !running && (
            <div role="status" className="mx-4 mb-2 max-h-28 shrink-0 overflow-y-auto rounded-2xl bg-surface px-4 py-2.5 text-[0.8125rem] text-muted">
              {problems.slice(0, 5).map((p) => <p key={p} className="wrap-anywhere">{p}</p>)}
              <button type="button" onClick={() => say(`Please fix this:\n\n${problems.map((p) => `- ${p}`).join("\n")}`)} className="font-semibold text-accent-text">Ask Claude to fix it</button>
            </div>
          )}
          <div className="shrink-0 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            {error && <p role="alert" className="px-2 pb-2 text-danger">{error}</p>}
            {chat && (asking ? <PermissionCard key={asking.id} chat={chat} request={asking} /> : <Perch chat={chat} />)}
            <div className="flex items-end rounded-3xl bg-surface p-2 shadow-float">
              <textarea
                rows={1}
                value={text}
                aria-label="What to change"
                placeholder={running ? "Say something else to change" : "What should change?"}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || useApp.getState().remote) return;
                  e.preventDefault();
                  send();
                }}
                className="block field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-base leading-6 outline-none"
              />
              {running && (
                <button type="button" aria-label="Stop" title="Stop" onClick={() => api.stopMessage(chatId!)} className="ml-1 grid size-10 shrink-0 place-items-center rounded-[0.875rem] bg-fg text-bg">
                  <Square size={11} fill="currentColor" aria-hidden />
                </button>
              )}
              {(!running || text.trim()) && (
                <button type="button" aria-label="Send" title="Send" disabled={!text.trim() || link !== "online"} onClick={send} className="ml-1 grid size-10 shrink-0 place-items-center rounded-[0.875rem] bg-accent text-accent-ink disabled:bg-hover disabled:text-faint">
                  <Icon of={ArrowUp} size={17} />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
