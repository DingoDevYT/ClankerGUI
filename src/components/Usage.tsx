import { useEffect } from "react";
import { fuller, windowName } from "../lib/overnight";
import { changeSettings, currentUsage, readUsage, useApp } from "../lib/store";
import type { UsageLook, UsageWindow } from "../lib/types";
import { useLayout } from "../styles/runtime";
import { Menu, MenuItem, MenuLabel, Segments } from "./ui";

const READ_AGAIN = 5 * 60_000;
/** From here on it is worth a warning. */
const HIGH = 90;
const LOOKS: [UsageLook, string][] = [["ring", "Ring"], ["bar", "Bar"], ["number", "Number"], ["off", "Hidden"]];

const percentOf = ({ percent }: UsageWindow) => Math.min(100, Math.round(percent));
const colorOf = (percent: number) => (percent >= HIGH ? "var(--danger)" : "var(--accent)");

function resets({ resetsAt }: UsageWindow) {
  if (!resetsAt || resetsAt < Date.now()) return "";
  const soon = resetsAt - Date.now() < 20 * 60 * 60_000;
  return `resets ${new Date(resetsAt).toLocaleString([], { ...(!soon && { weekday: "short" }), hour: "numeric", minute: "2-digit" })}`;
}

const Track = ({ percent, className }: { percent: number; className: string }) => (
  <span className={`block h-1.5 overflow-hidden rounded-full bg-line ${className}`}>
    <span style={{ width: `${percent}%`, background: colorOf(percent) }} className="block h-full rounded-full" />
  </span>
);

/** Every limit of a plan: how much of it is used, and when it starts again. `brief` leaves that to the tooltip. */
export function UsageBars({ usage, brief }: { usage: UsageWindow[]; brief?: boolean }) {
  return [...usage].sort((a, b) => a.id.localeCompare(b.id)).map((window) => (
    <span key={window.id} title={resets(window) || undefined} className="flex items-center gap-2 pt-1 text-xs text-faint tabular-nums">
      <span className="w-12 shrink-0 capitalize">{windowName(window.id)}</span>
      <Track percent={percentOf(window)} className="min-w-10 flex-1" />
      <span className={brief ? "w-8 shrink-0 text-right" : "w-40 shrink-0"}>{[`${percentOf(window)}%`, !brief && resets(window)].filter(Boolean).join(", ")}</span>
    </span>
  ));
}

function Ring({ percent }: { percent: number }) {
  return (
    <span className="relative grid size-9 place-items-center">
      <svg viewBox="0 0 36 36" fill="none" strokeWidth="3" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx="18" cy="18" r="15.5" stroke="var(--line)" />
        {percent > 0 && <circle cx="18" cy="18" r="15.5" stroke={colorOf(percent)} strokeLinecap="round" pathLength="100" strokeDasharray={`${percent} 100`} className="transition-[stroke-dasharray] duration-500" />}
      </svg>
      <span className="text-[0.625rem] leading-none font-bold tracking-tight text-fg tabular-nums">{percent}%</span>
    </span>
  );
}

/** How much of the plan is used, in the sidebar. Opens to show every limit, and to choose what it shows. */
export function Usage() {
  const usage = useApp(currentUsage);
  const ready = useApp((s) => s.status?.ready);
  const { usageLook, usageWindow, account } = useApp((s) => s.settings);
  const styled = useLayout("usage");
  const look = usageLook ?? styled;
  useEffect(() => {
    if (!ready || look === "off") return;
    readUsage();
    const timer = setInterval(() => document.hidden || readUsage(), READ_AGAIN);
    return () => clearInterval(timer);
  }, [ready, look, account]);
  const shown = usage.find((w) => w.id === usageWindow) ?? fuller(usage);
  if (look === "off" || !shown) return null;
  const percent = percentOf(shown);
  return (
    <span data-part="usage" className="contents">
      <Menu
        label={[`${percent}% of your ${windowName(shown.id)} usage`, resets(shown)].filter(Boolean).join(", ")}
        width="w-64"
        triggerClass="touch-small relative flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-px text-[0.8125rem] font-semibold tabular-nums hover:bg-hover"
        trigger={
          <>
            {look === "ring" && <Ring percent={percent} />}
            {look === "bar" && <Track percent={percent} className="ml-1.5 w-10" />}
            {look !== "ring" && <span className="px-1">{percent}%</span>}
          </>
        }
      >
        {usage.map((window) => (
          <div key={window.id} className="px-2.5 pt-1.5 pb-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-semibold capitalize">{windowName(window.id)}</span>
              <span className="text-xs text-faint tabular-nums">{[`${percentOf(window)}%`, resets(window)].filter(Boolean).join(", ")}</span>
            </div>
            <Track percent={percentOf(window)} className="mt-1.5" />
          </div>
        ))}
        {usage.length > 1 && (
          <>
            <MenuLabel>Show in the sidebar</MenuLabel>
            <MenuItem name="Whichever is fuller" checked={!usageWindow} onSelect={() => changeSettings({ usageWindow: null })} />
            {usage.map(({ id }) => (
              <MenuItem key={id} name={`Always ${windowName(id)}`} checked={usageWindow === id} onSelect={() => changeSettings({ usageWindow: id })} />
            ))}
          </>
        )}
        <MenuLabel>Show it as</MenuLabel>
        {LOOKS.map(([id, name]) => (
          <MenuItem key={id} name={name} description={id === "off" ? "Settings, General brings it back" : undefined} checked={look === id} onSelect={() => changeSettings({ usageLook: id })} />
        ))}
      </Menu>
    </span>
  );
}

export function UsageSetting() {
  const styled = useLayout("usage");
  const look = useApp((s) => s.settings.usageLook) ?? styled;
  return (
    <div>
      <div id="usage-label" className="font-semibold">Plan usage in the sidebar</div>
      <Segments labelledBy="usage-label" options={LOOKS} value={look} onChange={(usageLook) => changeSettings({ usageLook })} />
    </div>
  );
}
