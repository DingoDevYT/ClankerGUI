import { ChevronLeft, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { api } from "../lib/api";
import { folderName } from "../lib/conversation";
import { chatLook, chatTint, tintOf } from "../lib/crew";
import {
  chatCount,
  chatsInWords,
  clock,
  closeNight,
  endText,
  type Habits,
  limitsText,
  lowestLimit,
  mainWindow,
  nextTime,
  openReport,
  readHabits,
  reasonText,
  saveHabits,
  span,
  STATES,
  suggestLimit,
  useNight,
  windowName,
} from "../lib/overnight";
import { inCloud, useApp } from "../lib/store";
import type { ConversationMeta, OvernightState, PaceId, UsageWindow } from "../lib/types";
import { Mascot } from "./Mascot";
import { greeting, MorningReport, ReportsMenu } from "./MorningReport";
import { nightStyle, SkyPanel, useDawn, type Words } from "./SkyPanel";
import { Icon } from "./ui";
import { WindowControls } from "./WindowControls";

const SHOWN = 4;
const CARDS = "mx-auto grid w-full max-w-[52rem] grid-cols-1 gap-2.5 px-4 pt-4 pb-4 md:grid-cols-2";
const VALUE = "text-xl leading-tight font-bold";
const SMALL = "text-[0.8125rem] text-faint";
const PACES: [PaceId, string][] = [["quiet", "Quiet"], ["balanced", "Balanced"], ["blitz", "Blitz"]];

const plural = (name: string) => name[0].toUpperCase() + name.slice(1);

interface CardProps {
  title: string;
  value: ReactNode;
  children?: ReactNode;
}

const Card = ({ title, value, children }: CardProps) => (
  <section className="night-card">
    <div className="flex min-h-7 items-center gap-3">
      <h2 className="min-w-0 flex-1 text-muted">{title}</h2>
      <div className={VALUE}>{value}</div>
    </div>
    {children}
  </section>
);

interface DetailProps {
  children: ReactNode;
  /** What the button does; without it there is no button. */
  action?: string;
  onAction?: () => void;
}

/** The small print of a card, with something to press at the end. */
const Detail = ({ children, action, onAction }: DetailProps) => (
  <div className={`flex items-center justify-between gap-3 ${SMALL}`}>
    <p>{children}</p>
    {action && (
      <button type="button" onClick={onAction} className="touch-small relative shrink-0 rounded-md font-semibold text-fg/85 hover:text-accent">{action}</button>
    )}
  </div>
);

interface MeterProps {
  usage: UsageWindow;
  limit: number | null;
  onChange?: (limit: number) => void;
}

function Meter({ usage, limit, onChange }: MeterProps) {
  return (
    <div className="meter mt-3.5 mb-2.5">
      <span style={{ width: `${usage.percent}%` }} />
      {limit !== null &&
        (onChange ? (
          <input
            type="range"
            aria-label="Usage limit"
            aria-valuetext={`Stop at ${limit}%`}
            min={0}
            max={100}
            value={limit}
            onChange={(e) => onChange(Math.max(lowestLimit(usage.percent), e.target.valueAsNumber))}
          />
        ) : (
          <i style={{ left: `${limit}%` }} />
        ))}
    </div>
  );
}

function ChatChoice({ chat, checked, onChange }: { chat: ConversationMeta; checked: boolean; onChange: (checked: boolean) => void }) {
  const look = useApp(useShallow((s) => chatLook(s, chat.id)));
  return (
    <label className="flex min-h-13 items-center gap-3">
      <Mascot form={look.form} size={40} tint={chatTint(chat)} still />
      <span className="min-w-0 flex-1 leading-snug">
        <span className="block truncate">{chat.title}</span>
        <span className={`block truncate ${SMALL}`}>{look.text || folderName(chat.cwd)}</span>
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} className="night-switch" />
    </label>
  );
}

function ChatPicker({ picked, onChange }: { picked: Set<string>; onChange: (picked: Set<string>) => void }) {
  const chats = useApp((s) => s.chats);
  const [all, setAll] = useState(false);
  // Sorted once, so rows do not move about under the finger. The cloud works at night by itself.
  const sorted = useMemo(() => chats.filter((chat) => !chat.archivedAt && !inCloud(useApp.getState(), chat)).sort((a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id))), [chats]);
  const shown = all ? sorted : sorted.slice(0, Math.max(SHOWN, picked.size));
  const toggle = (id: string, on: boolean) => onChange(new Set(on ? [...picked, id] : [...picked].filter((other) => other !== id)));
  return (
    <Card title="Working tonight" value={<span className="block text-base">{chatCount(picked.size)}</span>}>
      <div className="mt-1">
        {shown.map((chat) => <ChatChoice key={chat.id} chat={chat} checked={picked.has(chat.id)} onChange={(on) => toggle(chat.id, on)} />)}
      </div>
      {shown.length < sorted.length && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 h-10 font-semibold text-muted hover:text-fg">
          Show {sorted.length - shown.length} more
        </button>
      )}
    </Card>
  );
}

/** Everything to settle before going to bed. */
function PlanCards({ onProblem }: { onProblem: (problem: string) => void }) {
  const [picked, setPicked] = useState(() => {
    const s = useApp.getState();
    return new Set(s.chats.filter((chat) => s.runs[chat.id] && !inCloud(s, chat)).map((chat) => chat.id));
  });
  const [habits, setHabits] = useState(readHabits);
  const [chosen, setChosen] = useState<number | null>(null);
  const [note, setNote] = useState("");
  /** Null while it is being read. */
  const [usage, setUsage] = useState<UsageWindow[] | null>(null);
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const change = (patch: Partial<Habits>) => setHabits((h) => ({ ...h, ...patch }));

  const readUsage = () => {
    setUsage(null);
    api.usage().then(setUsage, () => setUsage([]));
  };
  useEffect(() => {
    readUsage();
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);

  const main = mainWindow(usage ?? []);
  const room = !!main && main.percent < 100;
  const limitOn = habits.limitOn && room;
  const limit = limitOn ? (chosen ?? suggestLimit(main.percent, habits.limit)) : null;
  const stopAt = habits.timeOn && habits.time ? nextTime(habits.time, now) : null;
  const checking = habits.limitOn && !usage;
  const missing = !picked.size ? "Pick a chat to work tonight" : !stopAt && !limit && !checking ? "Set a time or a limit" : "";
  const skips = habits.whenAsked === "skip";

  const start = async () => {
    setStarting(true);
    onProblem("");
    try {
      await api.overnightStart({
        chats: [...picked],
        usageLimit: limit ? { window: main.id, percent: limit } : null,
        stopAt: stopAt && nextTime(habits.time, Date.now()),
        note: note.trim(),
        whenAsked: habits.whenAsked,
        pace: habits.pace,
      });
      saveHabits({ ...habits, limit: limit ?? habits.limit });
    } catch (error) {
      onProblem(String(error));
      setStarting(false);
    }
  };

  return (
    <>
      <div className={CARDS}>
        <Card
          title="Stop at"
          value={
            habits.timeOn ? (
              <input type="time" aria-label="Stop time" value={habits.time} onChange={(e) => change({ time: e.target.value })} className="night-time" />
            ) : (
              "Off"
            )
          }
        >
          <Detail action={habits.timeOn ? "Turn off" : "Turn on"} onAction={() => change({ timeOn: !habits.timeOn })}>
            {habits.timeOn ? stopAt && `in ${span(stopAt - now)}` : "Any time is fine"}
          </Detail>
        </Card>
        <Card
          title={main ? `${plural(windowName(main.id))} usage limit` : "Usage limit"}
          value={limit ? `${limit}%` : usage && "Off"}
        >
          {main && <Meter usage={main} limit={limit} onChange={setChosen} />}
          <Detail
            action={room ? (limitOn ? "Turn off" : "Turn on") : usage && !main ? "Try again" : undefined}
            onAction={() => (room ? change({ limitOn: !limitOn }) : readUsage())}
          >
            {main ? `You're at ${Math.round(main.percent)}% now` : usage ? "Your usage could not be read, so only a time works right now." : "Checking your usage…"}
          </Detail>
        </Card>
        <button type="button" onClick={() => change({ whenAsked: skips ? "wait" : "skip" })} className="night-card text-left hover:bg-hover">
          <span className="flex min-h-7 items-center gap-2">
            <span className="min-w-0 flex-1 text-muted">If something needs your OK</span>
            <span className={VALUE}>{skips ? "Skip it" : "Wait"}</span>
            <Icon of={ChevronsUpDown} size={16} className="text-faint" />
          </span>
          <span className={`block ${SMALL}`}>{skips ? "and leave it for the morning" : "until I'm up to answer"}</span>
        </button>
        <Card
          title="Pace"
          value={
            <div role="radiogroup" aria-label="Pace" className="flex rounded-xl bg-[var(--well)] p-1 text-[0.9rem] font-semibold">
              {PACES.map(([id, name]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={habits.pace === id}
                  onClick={() => change({ pace: id })}
                  className={`h-9 rounded-lg px-2.5 transition-colors ${habits.pace === id ? "bg-hover text-fg" : "text-muted hover:text-fg"}`}
                >
                  {name}
                </button>
              ))}
            </div>
          }
        />
        <ChatPicker picked={picked} onChange={setPicked} />
        <section className="night-card">
          <label htmlFor="overnight-note" className="text-muted">Anything they should know?</label>
          <textarea
            id="overnight-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Start with the failing tests. Leave the shop alone."
            className="mt-2 field-sizing-content max-h-48 min-h-20 w-full resize-none rounded-xl bg-[var(--well)] px-3.5 py-2.5"
          />
        </section>
      </div>
      <Footer>
        <button type="button" disabled={!!missing || checking || starting} onClick={start} className="gold w-full">
          {missing || (starting ? "Telling everyone…" : "Good night")}
        </button>
      </Footer>
    </>
  );
}

const Footer = ({ children }: { children: ReactNode }) => (
  <div className="night-foot">
    <div>{children}</div>
  </div>
);

function Sleeper({ id, night }: { id: string; night: OvernightState }) {
  const state = STATES[night.chats[id]];
  const title = useApp((s) => s.chats.find((c) => c.id === id)?.title);
  const look = useApp(useShallow((s) => chatLook(s, id)));
  const tint = useApp((s) => tintOf(s, id));
  const running = useApp((s) => !!s.runs[id]) && night.chats[id] === "working";
  return (
    <div className="flex min-h-13 items-center gap-3">
      <Mascot form={running ? look.form : state.form} size={40} tint={tint} still={!running} />
      <span className="min-w-0 flex-1 leading-snug">
        <span className="block truncate">{title}</span>
        <span className={`block truncate ${SMALL}`}>{running ? look.text : state.text}</span>
      </span>
    </div>
  );
}

/** How the night is going. */
function NightCards({ night }: { night: OvernightState }) {
  const { plan, usage, usageAtStart, phase } = night;
  const main = usage.find((w) => w.id === plan.usageLimit?.window) ?? mainWindow(usage);
  const before = usageAtStart.find((w) => w.id === main?.id);
  const left = plan.stopAt && plan.stopAt - Date.now();
  return (
    <div className={CARDS}>
      {main && (
        <Card title={`${plural(windowName(main.id))} usage`} value={`${Math.round(main.percent)}%`}>
          <Meter usage={main} limit={plan.usageLimit?.percent ?? null} />
          <Detail>
            {[before && `Started at ${Math.round(before.percent)}%`, plan.usageLimit && `stops at ${plan.usageLimit.percent}%`].filter(Boolean).join(", ")}
          </Detail>
        </Card>
      )}
      {plan.stopAt && (
        <Card title="Stop at" value={clock(plan.stopAt)}>
          <Detail>{phase === "over" || left! <= 0 ? "That was the plan" : `in ${span(left!)}`}</Detail>
        </Card>
      )}
      <section className="night-card md:col-span-2">
        <h2 className="text-muted">Working tonight</h2>
        <div className="mt-1 md:grid md:grid-cols-2 md:gap-x-6">
          {Object.keys(night.chats).map((id) => <Sleeper key={id} id={id} night={night} />)}
        </div>
      </section>
    </div>
  );
}

function wordsFor(night: OvernightState | null): Words {
  if (!night) return { title: "Going to bed?", text: <>Your chats keep working<br />and stop when you say.</> };
  const count = Object.keys(night.chats).length;
  if (night.phase === "running") return { title: "Good night", text: <>{chatsInWords(count)} {count === 1 ? "is" : "are"} at work until<br />{limitsText(night.plan)}.</> };
  if (night.phase === "wrappingUp") return { title: "Wrapping up", text: `Everyone is tidying away, because ${reasonText(night)}.` };
  return { title: "All quiet", text: `${endText(night)}.` };
}

interface WakeProps {
  night: OvernightState;
  /** Says beforehand that the night is about to end because of this screen. */
  onWake: (waking: boolean) => void;
  onProblem: (problem: string) => void;
}

function WakeFooter({ night, onWake, onProblem }: WakeProps) {
  const asking = useNight((s) => s.asking);
  const [ending, setEnding] = useState(false);
  const working = night.phase === "over" ? 0 : Object.values(night.chats).filter((state) => state === "working").length;
  const end = async (report: boolean) => {
    setEnding(true);
    onProblem("");
    onWake(report);
    try {
      await api.overnightEnd(report);
      if (!report) return closeNight();
      const show = () => openReport(night.startedAt);
      // Without motion the two screens cross-fade.
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches && "startViewTransition" in document;
      if (still) document.startViewTransition(() => flushSync(show));
      else show();
    } catch (error) {
      onWake(false);
      onProblem(String(error));
      setEnding(false);
    }
  };
  if (!asking) {
    return (
      <Footer>
        <button type="button" onClick={() => useNight.setState({ asking: true })} className="gold w-full">I'm up</button>
      </Footer>
    );
  }
  return (
    <Footer>
      <h2 className="text-center text-lg font-bold">Want a report of what got done?</h2>
      <p className="mt-0.5 mb-3 text-center text-[0.92rem] text-pretty text-muted">
        Overnight mode turns off either way.
        {working > 0 && ` ${chatsInWords(working)} will finish what ${working === 1 ? "it is" : "they are"} on.`}
      </p>
      <button type="button" disabled={ending} onClick={() => end(true)} className="gold w-full">Show me the report</button>
      <button type="button" disabled={ending} onClick={() => end(false)} className="plain mt-2.5 w-full">No thanks</button>
    </Footer>
  );
}

/** The night, before and during, and the morning after, in one window-sized screen. */
export function OvernightDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useApp((s) => s.overnight);
  const name = useApp((s) => s.settings.name);
  const startedAt = useNight((s) => s.report);
  const report = useApp((s) => s.reports.find((r) => r.startedAt === startedAt));
  const [problem, setProblem] = useState("");
  const waking = useRef(false);
  // The night is already over in the app while it is still fading away here.
  const last = useRef(current);
  if (current) last.current = current;
  const progress = useDawn(startedAt !== null);
  const leaving = startedAt !== null || waking.current;
  const night = leaving ? last.current : current;

  useEffect(() => dialog.current!.showModal(), []);
  useEffect(() => {
    dialog.current!.scrollTo({ top: 0, behavior: "smooth" });
  }, [startedAt, !night]);
  const wasOn = useRef(!!current);
  useEffect(() => {
    // Ended from another device.
    if (wasOn.current && !current && !waking.current) closeNight();
    wasOn.current = !!current;
  }, [current]);

  return (
    <dialog
      ref={dialog}
      aria-label={startedAt === null ? "Overnight mode" : "Morning report"}
      onClose={closeNight}
      data-light={progress > 0.42 || undefined}
      style={nightStyle(progress)}
      className="night inset-0 h-dvh max-h-none w-screen max-w-none flex-col overflow-y-auto open:flex open:animate-[appear_180ms_ease-out]"
    >
      <SkyPanel progress={progress} night={wordsFor(night)} morning={greeting(name, report)}>
        <button type="button" aria-label="Back" onClick={closeNight} className="grid size-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-fg">
          <Icon of={ChevronLeft} size={22} />
        </button>
        <span className="flex-1" />
        <ReportsMenu />
        <WindowControls />
      </SkyPanel>
      {progress < 0.42 ? (
        <div className="night-cards flex flex-1 flex-col">
          {problem && <p role="alert" className="mx-auto mt-4 max-w-[26rem] px-4 text-center text-danger">{problem}</p>}
          {night ? (
            <>
              <NightCards night={night} />
              <WakeFooter night={night} onWake={(on) => (waking.current = on)} onProblem={setProblem} />
            </>
          ) : (
            <PlanCards onProblem={setProblem} />
          )}
        </div>
      ) : (
        report && <MorningReport report={report} />
      )}
    </dialog>
  );
}
