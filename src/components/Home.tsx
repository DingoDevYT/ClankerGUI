import { Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { type FormName, forms } from "../mascot/forms";
import { tintColor } from "../mascot/engine";
import { chatLook, currentParts, findHelpers, tintOf } from "../lib/crew";
import { mainWindow } from "../lib/overnight";
import { QUESTIONS } from "../lib/questions";
import { answerPermission, currentUsage, newChat, openChat, readUsage, useApp } from "../lib/store";
import { describeTool } from "../lib/tools";
import { useStyles } from "../styles/runtime";
import { Conveyor } from "./Conveyor";
import { Mascot } from "./Mascot";
import { OvernightButton } from "./OvernightBar";
import { SetupNotice } from "./SetupNotice";
import { ChatList } from "./ChatList";
import { StyleSlot } from "./StyleSlot";
import { Icon } from "./ui";
import { UpdateButton } from "./Updates";

const TRICKS = Object.keys(forms) as FormName[];
const WANTS: Record<string, string> = { Bash: "wants to run", PowerShell: "wants to run", Write: "wants to write", Edit: "wants to edit", ExitPlanMode: "has a plan for you" };

const SKIES = [
  { from: 0, greeting: "Up late", sky: "#23264a", light: "#f3e7c4" },
  { from: 5, greeting: "Morning", sky: "#f0b48c", light: "#fff1c2" },
  { from: 9, greeting: "Morning", sky: "#8cc4e4", light: "#fff1c2" },
  { from: 12, greeting: "Afternoon", sky: "#7fbbe0", light: "#fff1c2" },
  { from: 17, greeting: "Evening", sky: "#c9786a", light: "#ffdca0" },
  { from: 20, greeting: "Evening", sky: "#3b3560", light: "#f3e7c4" },
];

/** The time of day, kept current while the app is left open. */
function useSky() {
  const now = () => SKIES.findLast((s) => new Date().getHours() >= s.from)!;
  const [sky, setSky] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setSky(now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return sky;
}

export const useGreeting = () => useSky().greeting;

/** Clank with nothing to do: performs when poked, and nods off after a minute. */
function IdleClank() {
  const [form, setForm] = useState<FormName>("robot");
  useEffect(() => {
    if (form === "crate") return;
    const timer = setTimeout(() => setForm(form === "robot" ? "crate" : "robot"), form === "robot" ? 60_000 : 2200);
    return () => clearTimeout(timer);
  }, [form]);
  const poke = () => {
    const others = TRICKS.filter((t) => t !== form && t !== "crate" && t !== "robot");
    setForm(form === "crate" ? "robot" : others[Math.floor(Math.random() * others.length)]);
  };
  return (
    <button type="button" aria-label="Clank" onClick={poke} className="touch-small relative rounded-3xl">
      <Mascot form={form} size={132} follow />
    </button>
  );
}

function Worker({ id, size }: { id: string; size: number }) {
  const look = useApp(useShallow((s) => chatLook(s, id)));
  const chat = useApp((s) => s.open[id]);
  const title = useApp((s) => s.chats.find((c) => c.id === id)?.title);
  const run = useApp((s) => s.runs[id]);
  const tint = useApp((s) => tintOf(s, id));
  const helpers = useMemo(() => findHelpers(currentParts(chat?.messages, run), tint), [chat?.messages, run?.startedAt, tint]);
  return (
    <div className="flex h-28 shrink-0 items-end gap-1">
      <button type="button" title={`${title}\n${look.text}`} aria-label={`${title}: ${look.text}`} onClick={() => openChat(id)} className="touch-small relative rounded-3xl">
        <Mascot form={look.form} size={size} tint={tint} />
      </button>
      <div className="mb-1">
        <Conveyor helpers={helpers} live cwd={chat?.cwd ?? null} size={30} />
      </div>
    </div>
  );
}

const CRATES = [
  [28, 24],
  [24, 31],
  [31, 20],
  [22, 27],
];

function Workshop({ running, done }: { running: string[]; done: string[] }) {
  const { greeting, sky, light } = useSky();
  const name = useApp((s) => s.settings.name);
  const crates = useApp(useShallow((s) => done.slice(0, CRATES.length).map((id) => tintOf(s, id))));
  return (
    <section aria-label="Workshop" data-part="workshop" className="relative h-72 shrink-0 overflow-hidden rounded-[2rem] bg-surface max-md:-mx-4 max-md:rounded-t-none">
      <h1 data-part="greeting" className="relative z-10 px-5 pt-4 text-2xl font-bold tracking-[-0.02em]">{name ? `${greeting}, ${name}` : greeting}</h1>
      <div className="absolute top-3.5 right-4 z-10">
        <OvernightButton />
      </div>
      <div aria-hidden="true">
        {done.length > 0 && (
          <div title="Finished today" className="absolute top-20 left-7 flex h-10 items-end gap-1.5 rounded-b border-b-[7px] border-line px-2.5">
            {crates.map((tint, i) => (
              <span key={i} style={{ "--c": tintColor(tint), width: CRATES[i][0], height: CRATES[i][1] } as object} className="parcel" />
            ))}
          </div>
        )}
        <div style={{ background: sky }} className="absolute top-17 right-6 h-24 w-28 rounded-2xl border-[7px] border-line">
          <span style={{ background: light }} className="absolute top-3 right-3.5 size-5 rounded-full" />
          <span className="absolute inset-y-0 left-1/2 w-1.5 -translate-x-1/2 bg-line" />
        </div>
        <div className="absolute inset-x-0 bottom-0 h-9 bg-bg/60" />
      </div>
      <div className="absolute inset-x-5 bottom-5 flex h-28 flex-wrap items-end justify-around gap-2 overflow-hidden">
        {running.length ? running.slice(0, 4).map((id, i) => <Worker key={id} id={id} size={i ? 84 : 108} />) : <IdleClank />}
      </div>
    </section>
  );
}

export function NeedsYou({ id }: { id: string }) {
  // A style from elsewhere could dress this button up as another, so there the chat's own sheet asks.
  const trusted = useStyles((s) => s.look.builtIn);
  const chat = useApp((s) => s.chats.find((c) => c.id === id));
  const request = useApp((s) => s.runs[id]?.permissions[0]);
  const tint = useApp((s) => tintOf(s, id));
  if (!chat || !request) return null;
  const plan = request.tool === "ExitPlanMode";
  const asks = request.tool === QUESTIONS;
  const { target } = describeTool(request.tool, request.input, chat.cwd);
  return (
    <section aria-label={`${chat.title} needs you`} data-part="needs-you" className="rounded-3xl bg-accent p-3 text-accent-ink">
      <div className="flex items-center gap-3 px-1 pb-3">
        <Mascot form={asks ? "bell" : "padlock"} size={58} tint={tint} />
        <div className="min-w-0">
          <h2 className="truncate text-base font-bold">{chat.title}</h2>
          <p className="line-clamp-2 wrap-anywhere">
            {asks ? target : WANTS[request.tool] ?? "wants to use"} {!plan && !asks && <code className="font-mono text-[0.8125rem]">{target.split("\n")[0]}</code>}
          </p>
        </div>
      </div>
      <div className="flex gap-2 font-bold">
        {!plan && !asks && trusted && (
          <button type="button" onClick={() => answerPermission(id, request, "allow")} className="h-12 flex-1 rounded-2xl bg-accent-ink text-accent hover:brightness-125">
            Allow once
          </button>
        )}
        <button type="button" onClick={() => openChat(id)} className="h-12 flex-1 rounded-2xl bg-accent-ink/14 hover:bg-accent-ink/20">
          {asks ? "Answer" : "Look first"}
        </button>
      </div>
    </section>
  );
}

const isToday = (time: number) => new Date(time).toDateString() === new Date().toDateString();

export function Home() {
  const running = useApp(useShallow((s) => Object.keys(s.runs)));
  const asking = useApp(useShallow((s) => Object.keys(s.runs).filter((id) => s.runs[id].permissions.length)));
  const done = useApp(useShallow((s) => s.chats.filter((c) => !s.runs[c.id] && !c.archivedAt && isToday(c.updatedAt)).map((c) => c.id)));
  const usage = mainWindow(useApp(currentUsage));
  const ready = useApp((s) => s.status?.ready);
  useEffect(() => {
    if (ready) readUsage();
  }, [ready, running.length]);
  const working = running.length - asking.length;
  return (
    <div data-part="home" className="relative flex min-h-0 flex-1 flex-col">
      <div data-scrolls className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-3 pb-28">
          <Workshop running={running} done={done} />
          <div data-part="counts" className="flex items-baseline gap-4 px-2 pt-1 text-base font-bold">
            {working > 0 && <span>{working} working</span>}
            {!running.length && <span className="text-muted">Nothing running</span>}
            {asking.length > 0 && <span className="text-accent-text">{asking.length} {asking.length === 1 ? "needs" : "need"} you</span>}
            {usage && (
              <span className="ml-auto text-[0.8125rem] font-normal text-faint">
                {Math.round(usage.percent)}% of your {usage.id === "seven_day" ? "week" : "five hours"} used
              </span>
            )}
          </div>
          <SetupNotice />
          <UpdateButton className="md:hidden" />
          <StyleSlot name="home" />
          {asking.map((id) => (
            <NeedsYou key={id} id={id} />
          ))}
          <nav aria-label="Chats" className="md:hidden">
            <ChatList />
          </nav>
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-bg from-60% to-transparent px-4 pt-6 pb-4 md:px-6">
        <button
          type="button"
          data-part="start"
          onClick={() => newChat()}
          className="mx-auto flex h-[4.25rem] w-full max-w-3xl items-center justify-between rounded-3xl bg-surface pr-2 pl-5 text-base text-muted shadow-float hover:text-fg"
        >
          Start something new
          <span className="grid size-13 place-items-center rounded-[1.125rem] bg-accent text-accent-ink">
            <Icon of={Plus} size={24} />
          </span>
        </button>
      </div>
    </div>
  );
}
