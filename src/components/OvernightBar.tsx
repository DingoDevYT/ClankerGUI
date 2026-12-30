import { MoonStar } from "lucide-react";
import { countStates, endText, limitsText, mainWindow, openNight, reasonText, useNight, windowName } from "../lib/overnight";
import { useApp } from "../lib/store";
import type { OvernightState } from "../lib/types";
import { Mascot } from "./Mascot";
import { OvernightDialog } from "./OvernightDialog";
import { nightStyle } from "./SkyPanel";
import { IconButton } from "./ui";

/** Opens the night screen, to go to bed or to see how it is going. */
export const OvernightButton = () => <IconButton icon={MoonStar} label="Overnight mode" onClick={() => openNight()} />;

function headline(night: OvernightState) {
  if (night.phase === "running") return `Overnight until ${limitsText(night.plan)}`;
  if (night.phase === "wrappingUp") return `Wrapping up, because ${reasonText(night)}`;
  return endText(night);
}

const CLANK = { running: "crate", wrappingUp: "hourglass", over: "mug" } as const;

/** Goes at the top of the main area while overnight mode is on, and brings the night screen with it. */
export function OvernightBar() {
  const night = useApp((s) => s.overnight);
  const open = useNight((s) => s.open);
  const usage = night && mainWindow(night.usage);
  const details = night && [usage && `${Math.round(usage.percent)}% ${windowName(usage.id)} usage`, countStates(night.chats)];
  return (
    <>
      {night && (
        <div style={nightStyle(0)} className="night mx-3 mb-2 flex shrink-0 animate-[appear_180ms_ease-out] items-center gap-1 rounded-[1.375rem] !bg-[var(--card)] pr-2.5">
          <button type="button" onClick={() => openNight()} className="flex min-w-0 flex-1 items-center gap-3 rounded-[1.375rem] py-2.5 pl-3.5 text-left">
            <Mascot form={CLANK[night.phase]} size={40} still={night.phase === "over"} />
            <span role="status" className="min-w-0 flex-1 text-[0.9375rem] leading-snug">
              <span className="block text-pretty">{headline(night)}</span>
              <span className="block text-[0.8125rem] text-muted">{details!.filter(Boolean).join(", ")}</span>
            </span>
          </button>
          <button type="button" onClick={() => openNight(true)} className="gold !h-10 !px-4 !text-[0.9375rem]">I'm up</button>
        </div>
      )}
      {open && <OvernightDialog />}
    </>
  );
}
