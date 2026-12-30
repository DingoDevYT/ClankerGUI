import { Check, CircleAlert, Ellipsis } from "lucide-react";
import { type CSSProperties, memo } from "react";
import { tintOf } from "../lib/crew";
import { chatCount, chatsInWords, clock, closeNight, mainWindow, nightOf, openReport, span, STATES, useNight } from "../lib/overnight";
import { openChat, useApp } from "../lib/store";
import type { MorningReport as Report, MorningReportChat } from "../lib/types";
import { Mascot } from "./Mascot";
import type { Words } from "./SkyPanel";
import { Icon, Menu, MenuItem } from "./ui";

const LINES: Record<Report["reason"], (time: string) => string> = {
  time: (time) => `Stopped at ${time}, as planned.`,
  usage: (time) => `Stopped at ${time} to stay within your usage limit.`,
  finished: (time) => `All done by ${time}.`,
  owner: (time) => `You got up at ${time}.`,
};

export function greeting(name: string, report?: Report): Words {
  const title = new Date().getHours() < 12 ? `Morning${name && `, ${name}`}` : "While you slept";
  if (!report) return { title, text: "Collecting what everyone did…" };
  const { startedAt, endedAt, reason, chats } = report;
  return {
    title,
    text: (
      <>
        {chatsInWords(chats.length)} worked for {span(endedAt - startedAt)}.<br />
        {LINES[reason](clock(endedAt))}
      </>
    ),
  };
}

/** Earlier nights. Shows nothing until there is one besides the one on screen. */
export function ReportsMenu() {
  const reports = useApp((s) => s.reports);
  const current = useNight((s) => s.report);
  if (!reports.some((r) => r.startedAt !== current)) return null;
  return (
    <Menu
      label="Earlier reports"
      place="bottom span-left"
      width="w-72"
      trigger="Earlier reports"
      triggerClass="h-10 rounded-xl px-3 text-[0.9375rem] font-semibold text-muted hover:bg-hover hover:text-fg"
    >
      {reports.map((r) => (
        <MenuItem
          key={r.id}
          name={nightOf(r)}
          description={`${clock(r.startedAt)} to ${clock(r.endedAt)}, ${chatCount(r.chats.length)}`}
          checked={r.startedAt === current}
          onSelect={() => openReport(r.startedAt)}
        />
      ))}
    </Menu>
  );
}

const show = (id: string) => {
  closeNight();
  openChat(id);
};

/** What only the owner can do, most of it from the summaries. */
const needsOf = (chat: MorningReportChat) => [
  ...(chat.state === "waiting" ? ["Claude is waiting for your OK."] : []),
  ...(chat.summary?.needsYou ?? []),
];

const at = (i: number) => ({ "--i": i }) as CSSProperties;

const Stat = ({ value, name }: { value: string | number; name: string }) => (
  <div className="text-[0.9rem] text-muted">
    <b className="block text-[1.8rem] leading-tight font-bold tracking-tight text-fg">{value}</b>
    {name}
  </div>
);

function Stats({ report }: { report: Report }) {
  const { chats, usageAtStart, usageAtEnd } = report;
  const end = mainWindow(usageAtEnd);
  const start = usageAtStart.find((w) => w.id === end?.id);
  const reset = end && start && end.percent < start.percent;
  const needing = chats.filter((c) => needsOf(c).length).length;
  return (
    <div className="night-card flex flex-wrap gap-x-7 gap-y-2" style={at(0)}>
      <Stat value={chats.filter((c) => c.state === "finished").length} name="finished" />
      <Stat value={needing} name={needing === 1 ? "needs you" : "need you"} />
      {end && <Stat value={`${Math.round(end.percent)}%`} name={reset ? "used since your week reset" : start ? `used, from ${Math.round(start.percent)}%` : "used"} />}
    </div>
  );
}

/** `main` gives it the one bright button on the screen. */
function NeedCard({ chat, order, main }: { chat: MorningReportChat; order: number; main: boolean }) {
  const { chatId, title, state } = chat;
  const tint = useApp((s) => tintOf(s, chatId));
  return (
    <section className="night-card !px-4" style={at(order)}>
      <div className="flex items-center gap-3.5">
        <Mascot form={state === "waiting" ? "padlock" : "bell"} size={60} tint={tint} />
        <div className="selectable min-w-0 flex-1 leading-snug">
          {needsOf(chat).map((text, i) => <p key={i} className="text-[1.0625rem] font-bold not-first:mt-1.5">{text}</p>)}
          <p className="mt-0.5 text-[0.92rem] text-muted">{title}</p>
        </div>
      </div>
      <button type="button" onClick={() => show(chatId)} className={`${main ? "gold" : "plain"} mt-3 w-full`}>Have a look</button>
    </section>
  );
}

function ChatCard({ chat, order }: { chat: MorningReportChat; order: number }) {
  const { chatId, title, state, summary, filesChanged } = chat;
  const tint = useApp((s) => tintOf(s, chatId));
  const gone = useApp((s) => !s.chats.some((c) => c.id === chatId));
  const details = [STATES[state].text, filesChanged && `${filesChanged} file${filesChanged === 1 ? "" : "s"} changed`];
  return (
    <section className="night-card !px-4" style={at(order)}>
      <div className="flex items-center gap-3.5">
        <Mascot form={summary ? STATES[state].form : "pencil"} size={60} tint={tint} still={!!summary} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[1.0625rem] leading-snug font-bold">{title}</h2>
          <p role={summary ? undefined : "status"} className="selectable text-[0.92rem] leading-snug text-muted">
            {summary?.headline ?? "Writing this one up…"}
          </p>
        </div>
      </div>
      {summary && summary.done.length + summary.problems.length > 0 && (
        <ul className="selectable mt-3 flex flex-col gap-2 px-1.5 text-[0.95rem] leading-snug">
          {summary.done.map((text, i) => (
            <li key={i} className="flex gap-3">
              <Icon of={Check} size={17} className="mt-px text-ok" />
              <span className="min-w-0"><span className="sr-only">Done: </span>{text}</span>
            </li>
          ))}
          {summary.problems.map((text, i) => (
            <li key={i} className="flex gap-3">
              <Icon of={state === "failed" ? CircleAlert : Ellipsis} size={17} className="mt-px text-accent" />
              <span className="min-w-0"><span className="sr-only">Problem: </span>{text}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pl-1.5">
        <p className="text-[0.87rem] text-muted">{gone ? "This chat has been deleted." : details.filter(Boolean).join(", ")}</p>
        {!gone && <button type="button" onClick={() => show(chatId)} className="plain !h-11">Open chat</button>}
      </div>
    </section>
  );
}

export const MorningReport = memo(function MorningReport({ report }: { report: Report }) {
  const known = useApp((s) => s.chats);
  const needing = report.chats.filter((c) => needsOf(c).length && known.some((k) => k.id === c.chatId));
  return (
    <div className="morning-cards mx-auto flex w-full max-w-[40rem] flex-col gap-2.5 px-4 pt-4 pb-8">
      <Stats report={report} />
      {needing.map((chat, i) => <NeedCard key={chat.chatId} chat={chat} order={i + 1} main={!i} />)}
      {report.chats.map((chat, i) => <ChatCard key={chat.chatId} chat={chat} order={needing.length + i + 1} />)}
    </div>
  );
});
