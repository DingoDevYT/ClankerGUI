import { Bot, CalendarClock, type LucideIcon, Plug, Terminal, Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { accountName, accountOf } from "../lib/accounts";
import { nextRun } from "../lib/cron";
import { stopJob, useApp } from "../lib/store";
import type { Background, BackgroundJob, Schedule } from "../lib/types";
import { Elapsed } from "./Elapsed";
import { Button, Icon } from "./ui";

const KINDS: Record<string, LucideIcon> = { local_bash: Terminal, local_agent: Bot };

/** "2 running, 1 scheduled" */
function inWords({ jobs, schedules }: Background) {
  return [jobs.length && `${jobs.length} running`, schedules.length && `${schedules.length} scheduled`].filter(Boolean).join(", ");
}

/** Marks a chat in the list that has something going on beside its replies. */
export function JobsMark({ id }: { id: string }) {
  const background = useApp((s) => s.background[id]);
  if (!background || background.asleep) return null;
  const text = `In the background: ${inWords(background)}`;
  return (
    <span role="img" aria-label={text} title={text} className="shrink-0 pr-1 text-faint">
      <Icon of={background.jobs.length ? Timer : CalendarClock} size={14} />
    </span>
  );
}

/** Opens the list from the row above the message box. */
export function JobsButton({ id }: { id: string }) {
  const background = useApp((s) => s.background[id]);
  if (!background) return null;
  return (
    <button
      type="button"
      data-part="jobs"
      title="What runs in the background of this chat"
      onClick={() => useApp.setState({ panel: "jobs" })}
      className="touch-small relative mb-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-muted hover:bg-hover hover:text-fg"
    >
      <Icon of={background.jobs.length ? Timer : CalendarClock} size={14} />
      {inWords(background)}
    </button>
  );
}

function Job({ job, chatId }: { job: BackgroundJob; chatId: string }) {
  const [stopping, setStopping] = useState(false);
  const { id, kind, description, startedAt } = job;
  const stop = () => {
    setStopping(true);
    stopJob(chatId, id).finally(() => setStopping(false));
  };
  return (
    <li className="flex items-center gap-3 rounded-2xl bg-bg py-2.5 pr-2.5 pl-4">
      <Icon of={KINDS[kind] ?? Plug} size={17} className="text-muted" />
      <div className="min-w-0 flex-1">
        <div title={description} className="line-clamp-2 font-semibold wrap-anywhere">{description}</div>
        <div className="text-[0.8125rem] text-faint">Running for <Elapsed from={startedAt} /></div>
      </div>
      {id && <Button disabled={stopping} onClick={stop}>{stopping ? "Stopping…" : "Stop"}</Button>}
    </li>
  );
}

const clock = (time: number) => {
  const days = Math.round((new Date(time).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : new Date(time).toLocaleDateString([], days < 7 ? { weekday: "long" } : { day: "numeric", month: "long" });
  return `${day} at ${new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};

function Planned({ schedule, asleep }: { schedule: Schedule; asleep: boolean }) {
  const { prompt, recurring, text, cron } = schedule;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const next = nextRun(schedule, now);
  return (
    <li className="flex items-start gap-3 rounded-2xl bg-bg px-4 py-2.5">
      <Icon of={CalendarClock} size={17} className="mt-0.5 text-muted" />
      <div className="min-w-0 flex-1">
        <div title={prompt} className="line-clamp-3 font-semibold wrap-anywhere">{prompt}</div>
        <div title={cron} className="text-[0.8125rem] text-muted">
          {recurring ? text || cron : "Once"}
          {asleep ? ", paused" : next && next > now ? `, next ${clock(next)}` : ", any moment now"}
        </div>
      </div>
    </li>
  );
}

/** Everything a chat has going on beside its replies: what runs now, and what it will do later. */
export function JobsPanel({ chatId }: { chatId: string }) {
  const background = useApp((s) => s.background[chatId]);
  const settings = useApp((s) => s.settings);
  const chat = useApp((s) => s.chats.find((c) => c.id === chatId));
  if (!background) {
    return <p className="m-auto max-w-64 px-4 pb-16 text-center text-muted">Commands and helpers Claude leaves running show up here, and so do the times it plans for itself.</p>;
  }
  const { jobs, schedules, asleep, account } = background;
  const moving = jobs.length > 0 && chat && accountOf(settings, chat) !== account;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pt-1 pb-3">
      {jobs.length > 0 && (
        <section aria-labelledby="jobs-running">
          <h2 id="jobs-running" className="px-1 pb-2 font-semibold text-muted">Running now</h2>
          <ul className="flex flex-col gap-2">
            {jobs.map((job, i) => (
              <Job key={job.id || i} job={job} chatId={chatId} />
            ))}
          </ul>
          {moving && <p className="px-1 pt-2.5 text-[0.8125rem] text-faint">This chat stays on {accountName(settings, account)} until these are done, then it moves to {accountName(settings, accountOf(settings, chat))}.</p>}
        </section>
      )}
      {schedules.length > 0 && (
        <section aria-labelledby="jobs-planned">
          <h2 id="jobs-planned" className="px-1 pb-2 font-semibold text-muted">Scheduled</h2>
          <ul className="flex flex-col gap-2">
            {schedules.map((schedule) => (
              <Planned key={schedule.id} schedule={schedule} asleep={asleep} />
            ))}
          </ul>
          <p className="px-1 pt-2.5 text-[0.8125rem] text-faint">
            {asleep ? "The PC was restarted, or this chat was put away. They start again with your next message here." : "They run while this PC is on. To change or remove one, ask Claude."}
          </p>
        </section>
      )}
    </div>
  );
}
