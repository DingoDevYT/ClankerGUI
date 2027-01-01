import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { chatLook, chatTint, currentParts, findHelpers } from "../lib/crew";
import { useApp } from "../lib/store";
import type { Conversation } from "../lib/types";
import { useLayout } from "../styles/runtime";
import { Conveyor } from "./Conveyor";
import { Elapsed } from "./Elapsed";
import { JobsButton } from "./Jobs";
import { LanesButton } from "./Lanes";
import { Mascot } from "./Mascot";

const CHEER = 2600;

/** Clank, standing on the message box and showing what this chat is doing. */
export function Perch({ chat }: { chat: Conversation }) {
  const look = useApp(useShallow((s) => chatLook(s, chat.id)));
  const run = useApp((s) => s.runs[chat.id]);
  const startedAt = run?.startedAt;
  const last = chat.messages.at(-1)!;
  const tint = chatTint(chat);
  const helpers = useMemo(() => findHelpers(currentParts(chat.messages, run), tint), [chat.messages, startedAt, tint]);
  const clank = useLayout("clank");
  const conveyor = useLayout("conveyor");
  const [cheering, setCheering] = useState(false);
  const wasRunning = useRef(false);

  useEffect(() => {
    const finished = wasRunning.current && !startedAt && !last.error && !last.summary?.stopped;
    wasRunning.current = !!startedAt;
    if (!finished) return;
    setCheering(true);
    const timer = setTimeout(() => setCheering(false), CHEER);
    return () => clearTimeout(timer);
  }, [startedAt]);

  return (
    <div data-part="perch" data-idle={!startedAt || undefined} className="flex h-14 items-end gap-1 px-3">
      {clank !== "off" && <Mascot form={cheering ? "star" : look.form} size={56} tint={tint} follow className="-mb-1.5" />}
      {conveyor && <Conveyor helpers={helpers} live={!!startedAt} cwd={chat.cwd} />}
      <div role="status" data-part="status" className="mb-2 ml-2 flex min-w-0 flex-1 gap-2 text-[0.8125rem] text-muted">
        <span className={`truncate ${helpers.length && conveyor ? "max-md:hidden" : ""}`}>{startedAt ? look.text : ""}</span>
        {startedAt && (
          <span className="text-faint">
            <Elapsed from={startedAt} />
          </span>
        )}
      </div>
      <LanesButton chat={chat} />
      <JobsButton id={chat.id} />
    </div>
  );
}
