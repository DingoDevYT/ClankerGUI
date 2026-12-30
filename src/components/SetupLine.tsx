import { ChevronRight } from "lucide-react";
import type { Message } from "../lib/types";
import { Icon } from "./ui";

/** What the setup screen had Claude told with a chat's first message, folded away above it. */
export function SetupLine({ message }: { message: Message }) {
  if (!message.setup) return null;
  return (
    <details className="group flex max-w-[80%] flex-col items-end text-[0.8125rem] text-faint">
      <summary className="ml-auto flex h-8 w-fit list-none items-center gap-1 rounded-lg px-2 hover:bg-hover hover:text-fg">
        Setup
        <Icon of={ChevronRight} size={14} className="transition-transform group-open:rotate-90" />
      </summary>
      <div className="selectable mt-1 rounded-2xl bg-sidebar px-4 py-3 wrap-anywhere whitespace-pre-wrap text-muted">{message.setup}</div>
    </details>
  );
}
