import { CircleAlert } from "lucide-react";
import { describeTool } from "../lib/tools";
import type { ToolPart } from "../lib/types";
import { Counts } from "./Diff";
import { Icon } from "./ui";

/** One step of a helper or a lane, on one line. */
export function StepLine({ step, cwd }: { step: ToolPart; cwd: string | null }) {
  const look = describeTool(step.name, step.input, cwd);
  const busy = step.output === undefined;
  return (
    <li className={`flex items-center gap-2 ${busy ? "text-fg" : "text-muted"}`}>
      <Icon of={step.isError ? CircleAlert : look.icon} size={14} className={step.isError ? "text-danger" : busy ? "project-name" : ""} />
      <span className="shrink-0">{busy ? look.doing : look.did}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{look.target.split("\n")[0]}</span>
      {step.change && <Counts change={step.change} />}
    </li>
  );
}
