import { ChevronRight, CircleAlert, Eye, ListChecks } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import { canPreview } from "../lib/conversation";
import { openArtifact } from "../lib/store";
import { describeTool, thinkingLook } from "../lib/tools";
import type { Part, ToolPart } from "../lib/types";
import { Counts, DiffLines } from "./Diff";
import { Markdown } from "./Markdown";
import { Icon } from "./ui";

interface RowProps {
  icon: typeof ListChecks;
  verb: string;
  target?: string;
  extra?: ReactNode;
  busy?: boolean;
  failed?: boolean;
  children?: ReactNode;
}

function Row({ icon, verb, target, extra, busy, failed, children }: RowProps) {
  const [open, setOpen] = useState(false);
  return (
    <div data-part="step" className={open ? "my-1 overflow-hidden rounded-xl border border-line" : ""}>
      <div className="flex items-center rounded-lg text-[0.8125rem] text-muted transition-colors hover:bg-hover">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left"
        >
          <Icon of={failed ? CircleAlert : icon} size={14} className={failed ? "text-danger" : busy ? "working-dot text-accent-text" : ""} />
          <span className="shrink-0">{verb}</span>
          {target && <span className="truncate font-mono text-xs text-fg">{target}</span>}
          <span className="flex-1" />
          <Icon of={ChevronRight} size={14} className={`text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {extra && <span className="flex items-center gap-1.5 pr-2">{extra}</span>}
      </div>
      {open && <div className="border-t border-line">{children}</div>}
    </div>
  );
}

const Block = ({ children }: { children: ReactNode }) => (
  <pre className="selectable max-h-72 overflow-auto px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap">{children}</pre>
);

function ToolRow({ part, nested, live, cwd }: { part: ToolPart; nested: ToolPart[]; live: boolean; cwd: string | null }) {
  const look = describeTool(part.name, part.input, cwd);
  const busy = live && part.output === undefined;
  const { change } = part;
  const extension = change?.path.split(".").pop()?.toLowerCase() ?? "";
  const extra = change && (
    <>
      <Counts change={change} />
      {canPreview(extension) && (
        <button
          type="button"
          onClick={() => openArtifact(change.path)}
          className="flex h-6 items-center gap-1.5 rounded-md px-2 text-xs hover:text-fg"
        >
          <Icon of={Eye} size={13} />
          Preview
        </button>
      )}
    </>
  );
  const details = Object.entries(part.input ?? {}).filter(([, v]) => v !== look.target || look.target.includes("\n"));
  return (
    <Row icon={look.icon} verb={busy ? look.doing : look.did} target={look.target} extra={extra} busy={busy} failed={part.isError}>
      {nested.length > 0 && (
        <div className="p-1.5">
          {nested.map((p) => (
            <ToolRow key={p.id} part={p} nested={[]} live={live} cwd={cwd} />
          ))}
        </div>
      )}
      {change ? (
        <div className="pt-1.5">
          <DiffLines change={change} />
        </div>
      ) : (
        <div className="divide-y divide-line">
          {details.length > 0 && (
            <Block>
              {details.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`).join("\n")}
            </Block>
          )}
          {part.output !== undefined && <Block>{part.output || "No output"}</Block>}
        </div>
      )}
      {change && part.isError && <Block>{part.output}</Block>}
    </Row>
  );
}

interface ActivityProps {
  parts: Part[];
  /** Tools a helper ran, shown inside the row that started it. */
  nested: ToolPart[];
  live: boolean;
  cwd: string | null;
  /** Never fold a long run of steps away. */
  expanded?: boolean;
}

export const Activity = memo(({ parts, nested, live, cwd, expanded }: ActivityProps) => {
  const [open, setOpen] = useState<boolean | null>(null);
  const rows = parts.map((part, i) =>
    part.type === "tool" ? (
      <ToolRow key={part.id} part={part} nested={nested.filter((n) => n.parentId === part.id)} live={live} cwd={cwd} />
    ) : (
      <Row key={i} icon={thinkingLook.icon} verb={live && i === parts.length - 1 ? thinkingLook.doing : thinkingLook.did}>
        <Markdown text={part.text} className="compact max-h-72 overflow-y-auto px-3 py-2 text-muted" />
      </Row>
    ),
  );
  if (expanded || parts.length <= 3) return <div data-part="steps">{rows}</div>;
  const shown = open ?? live;
  return (
    <div data-part="steps">
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[0.8125rem] text-muted transition-colors hover:bg-hover"
      >
        <Icon of={ListChecks} size={14} />
        {parts.length} steps
        <span className="flex-1" />
        <Icon of={ChevronRight} size={14} className={`text-faint transition-transform ${shown ? "rotate-90" : ""}`} />
      </button>
      {shown && <div className="pl-3">{rows}</div>}
    </div>
  );
});
