import {
  Bot,
  Brain,
  FileDown,
  FilePlus,
  FileText,
  Gamepad2,
  Globe,
  ListChecks,
  type LucideIcon,
  MessageCircleQuestion,
  Pencil,
  Plug,
  Search,
  Split,
  Terminal,
  Zap,
} from "lucide-react";
import type { FormName } from "../mascot/forms";
import { fileName } from "./conversation";
import { QUESTIONS, questionsIn } from "./questions";
import type { ToolInput } from "./types";

export interface ToolLook {
  icon: LucideIcon;
  /** The form the mascot takes while this runs. */
  form: FormName;
  doing: string;
  did: string;
  target: string;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const GAME_TOOLS = /roblox|blender|unity|unreal|godot/i;

/** The app's own tools; see src-tauri/src/hub/lanes.rs. */
const OWN_TOOLS = "mcp__clankergui__";
const LANE_TOOLS: Record<string, [doing: string, did: string]> = {
  start_lane: ["Starting lane", "Started lane"],
  list_lanes: ["Looking at the lanes", "Looked at the lanes"],
  read_lane: ["Reading lane", "Read lane"],
  message_lane: ["Telling lane", "Told lane"],
  stop_lane: ["Stopping lane", "Stopped lane"],
};

export function relativePath(path: string, cwd: string | null) {
  const root = cwd && `${cwd.replace(/[\\/]+$/, "")}\\`.toLowerCase();
  return root && path.toLowerCase().startsWith(root) ? path.slice(root.length) : path;
}

export function describeTool(name: string, input: ToolInput | null, cwd: string | null): ToolLook {
  const get = (key: string) => text(input?.[key]);
  const path = relativePath(get("file_path") || get("notebook_path") || get("path"), cwd);
  switch (name) {
    case "Read":
      return { icon: FileText, form: "book", doing: "Reading", did: "Read", target: path };
    case "Write":
      return { icon: FilePlus, form: "pencil", doing: "Writing", did: "Wrote", target: path };
    case "Edit":
    case "NotebookEdit":
      return { icon: Pencil, form: "pencil", doing: "Editing", did: "Edited", target: path };
    case "Bash":
    case "PowerShell":
      return { icon: Terminal, form: "terminal", doing: "Running", did: "Ran", target: get("command") };
    case "Glob":
    case "Grep":
      return { icon: Search, form: "magnifier", doing: "Searching for", did: "Searched for", target: get("pattern") };
    case "WebSearch":
      return { icon: Globe, form: "submarine", doing: "Searching the web for", did: "Searched the web for", target: get("query") };
    case "WebFetch":
      return { icon: Globe, form: "submarine", doing: "Opening", did: "Opened", target: get("url") };
    case "Task":
    case "Agent":
      return { icon: Bot, form: "rocket", doing: "Working on", did: "Sent a helper to", target: get("description") };
    case "Skill":
      return { icon: Zap, form: "book", doing: "Using skill", did: "Used skill", target: get("skill") || get("command") };
    case "SendUserFile": {
      const files = Array.isArray(input?.files) ? input.files.map((file) => fileName(text(file))) : [];
      return { icon: FileDown, form: "crate", doing: "Sending you", did: "Sent you", target: files.join(", ") };
    }
    case QUESTIONS:
      return { icon: MessageCircleQuestion, form: "bell", doing: "Asking you", did: "Asked you", target: questionsIn(input)[0]?.question ?? "" };
    case "WrapUp":
      return { icon: ListChecks, form: "mug", doing: "Wrapping up", did: "Wrapped up", target: "" };
    case "ToolSearch":
      return { icon: Plug, form: "magnifier", doing: "Finding tools", did: "Found tools", target: get("query") };
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return { icon: ListChecks, form: "gear", doing: "Updating the plan", did: "Updated the plan", target: "" };
    case "ExitPlanMode":
      return { icon: ListChecks, form: "star", doing: "Sharing a plan", did: "Shared a plan", target: "" };
  }
  if (name.startsWith(OWN_TOOLS)) {
    const [doing, did] = LANE_TOOLS[name.slice(OWN_TOOLS.length)] ?? ["Using", "Used"];
    return { icon: Split, form: "rocket", doing, did, target: get("title") || get("lane") };
  }
  const [, server, tool] = name.match(/^mcp__(.+?)__(.+)$/) ?? [];
  const label = (s: string) => (s === "claude-in-chrome" ? "Chrome" : s.replace(/_/g, " "));
  if (!tool) return { icon: Plug, form: "gear", doing: "Using", did: "Used", target: label(name) };
  const game = GAME_TOOLS.test(server);
  const target = `${label(server)}: ${label(tool)}`;
  return { icon: game ? Gamepad2 : Plug, form: game ? "gamepad" : "gear", doing: "Using", did: "Used", target };
}

export const thinkingLook: ToolLook = { icon: Brain, form: "gear", doing: "Thinking", did: "Thought", target: "" };

/** One line for the status row, short enough to never wrap. */
export function statusLine({ doing, target }: ToolLook) {
  const first = target.split("\n")[0];
  const short = /[\\/]/.test(first) && !first.includes(" ") ? fileName(first) : first;
  return `${doing} ${short.length > 60 ? `${short.slice(0, 60)}…` : short}`.trim();
}
