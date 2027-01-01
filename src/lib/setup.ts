import { type FormName, forms } from "../mascot/forms.ts";
import type { Catalog, ChatOptions, ChatSetup, Choice, ConversationMeta, Loadout, PaceId, Settings } from "./types.ts";

export type Job = NonNullable<ChatSetup["job"]>;
type Can = ChatSetup["can"];

/** Everything the setup screen decides. A loadout is this with a name. */
export interface Choices {
  cwd: string | null;
  pace: PaceId;
  model: string;
  effort: string;
  setup: ChatSetup;
}

const ASK: Can = { edit: "ask", run: "ask", web: "ask", publish: "ask" };
const USUAL: Can = { edit: "yes", run: "ask", web: "yes", publish: "no" };

interface JobInfo {
  id: Job;
  name: string;
  form: FormName;
  tint: number;
  can: Can;
  /** Switched on when the PC has them, by the last part of their name. */
  skills?: string[];
  tools?: RegExp;
}

export const JOBS: JobInfo[] = [
  { id: "fix", name: "Fix a bug", form: "magnifier", tint: 6, can: USUAL },
  { id: "game", name: "Game dev", form: "gamepad", tint: 1, can: USUAL, tools: /blender|roblox|unity|unreal|godot/i },
  { id: "app", name: "Build an app", form: "terminal", tint: 5, can: USUAL, skills: ["impeccable"] },
  { id: "write", name: "Write", form: "pencil", tint: 0, can: USUAL, skills: ["humanizer"] },
  { id: "research", name: "Research", form: "submarine", tint: 3, can: { ...USUAL, edit: "ask" }, skills: ["deep-research"] },
  { id: "video", name: "Video", form: "camera", tint: 4, can: USUAL, skills: ["sot-video", "short"] },
];

/** What Clank looks like in a chat that has nothing to do: as picked for it, or else as its job. */
export function restingForm(chat?: Pick<ConversationMeta, "icon" | "setup">): FormName {
  if (chat?.icon && Object.hasOwn(forms, chat.icon)) return chat.icon as FormName;
  return JOBS.find((j) => j.id === chat?.setup?.job)?.form ?? "robot";
}

export const BLANK: ChatSetup = { job: null, goal: "", files: [], note: "", skills: [], tools: null, can: ASK, cpu: null };

/** What a chat that skipped the setup screen goes by. Saved as it is, it changes nothing for Claude. */
export const NO_SETUP: ChatSetup = { ...BLANK, can: { ...ASK, publish: "yes" } };

/** Commands that steer the terminal app rather than teach Claude something. */
const NOT_SKILLS = new Set(
  "agents auto-mode-setup autocompact clear color compact config context debug doctor effort fast focus goal heapdump insights list-agents loop mcp model output-style recap reload-plugins reload-skills rename usage workflow-launch-exec".split(" "),
);

export const listSkills = (catalog?: Catalog) => catalog?.commands.filter((c) => !NOT_SKILLS.has(c.id)) ?? [];
export const shortName = (id: string) => id.split(":").at(-1)!;
/** "claude.ai Gmail" is Gmail, "plugin:graphify:graphify" is graphify and "Roblox_Studio" gets its space. */
export const toolName = (id: string) => id === "claude-in-chrome" ? "Chrome" : [...new Set(id.replace(/^claude\.ai |^plugin:/, "").split(/[:_]/))].join(" ");

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function start(job: Job | null, catalog?: Catalog): Pick<ChatSetup, "skills" | "tools" | "can"> {
  const info = JOBS.find((j) => j.id === job);
  const wanted = info?.skills ?? [];
  const tools = info?.tools ? (catalog?.tools.map((t) => t.id).filter((id) => info.tools!.test(id)) ?? []) : [];
  return {
    skills: listSkills(catalog).map((c) => c.id).filter((id) => wanted.includes(shortName(id))),
    tools: tools.length ? tools : null,
    can: info?.can ?? ASK,
  };
}

/**
 * Brings a job's starting choices, but never over something you chose yourself.
 * `oldCatalog` is what the current ones came from; null if it had not arrived yet.
 */
export function pickJob(choices: Choices, job: Job | null, catalog?: Catalog, oldCatalog: Catalog | null | undefined = catalog): Choices {
  const { setup } = choices;
  const before = start(setup.job, oldCatalog ?? undefined);
  const after = start(job, catalog);
  const next = { ...setup, job };
  if (same(setup.skills, before.skills)) next.skills = after.skills;
  if (same(setup.tools, before.tools)) next.tools = after.tools;
  if (same(setup.can, before.can)) next.can = after.can;
  return { ...choices, setup: next };
}

/** What a chat was set up with. One that skipped the screen has only its permission mode to go by. */
export function chatChoices({ cwd, pace, model, effort, mode, setup }: ConversationMeta): Choices {
  const can: Can = { ...ASK, edit: mode === "manual" || mode === "plan" ? "ask" : "yes" };
  return { cwd, pace, model, effort, setup: setup ?? { ...BLANK, can } };
}

/** Takes over everything but the goal. Phones may not free commands, nor open folders of their own. */
export function takeOver(now: Choices, from: Choices, phoneFolders?: (string | null)[]): Choices {
  const { cwd, pace, model, effort, setup } = from;
  const taken = { cwd, pace, model, effort, setup: { ...setup, goal: now.setup.goal } };
  if (!phoneFolders) return taken;
  if (setup.can.run === "yes") taken.setup.can = { ...setup.can, run: "ask" };
  if (cwd && !phoneFolders.includes(cwd)) taken.cwd = now.cwd;
  return taken;
}

const withoutGoal = ({ cwd, pace, model, effort, setup }: Choices): Choices => ({ cwd, pace, model, effort, setup: { ...setup, goal: "" } });

export const isLoadout = (choices: Choices, loadout: Loadout) => same(withoutGoal(choices), withoutGoal(loadout));

/** Saving under a name that exists replaces that loadout. */
export function saveLoadout(loadouts: Loadout[], name: string, choices: Choices, id = String(Date.now())): Loadout[] {
  const old = loadouts.find((l) => l.name.toLowerCase() === name.toLowerCase());
  const loadout = { id: old?.id ?? id, name, ...withoutGoal(choices) };
  return old ? loadouts.map((l) => (l === old ? loadout : l)) : [...loadouts, loadout];
}

export const remember = (recent: string[], picked: string[]) => [...new Set([...picked, ...recent])].slice(0, 30);

/** Best matches first, then the ones you used last. */
export function findSkills(skills: Choice[], recent: string[], query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = ({ id, description }: Choice) => {
    const name = shortName(id).toLowerCase();
    if (words.every((w) => name.startsWith(w))) return 0;
    if (words.every((w) => id.toLowerCase().includes(w))) return 1;
    return words.every((w) => `${id} ${description}`.toLowerCase().includes(w)) ? 2 : 3;
  };
  const age = (id: string) => (recent.includes(id) ? recent.indexOf(id) : recent.length);
  return skills
    .map((skill) => ({ skill, rank: rank(skill) }))
    .filter((s) => s.rank < 3)
    .sort((a, b) => a.rank - b.rank || age(a.skill.id) - age(b.skill.id))
    .map((s) => s.skill);
}

export interface Chip {
  kind: "skill" | "tool";
  id: string;
  on: boolean;
}

/** The skills and tools worth a place on the screen: all that are on, then a few likely ones. */
export function suggest({ skills, tools }: ChatSetup, catalog: Catalog | undefined, recent: string[]) {
  const all = listSkills(catalog);
  const chip = (kind: Chip["kind"], on: boolean) => (id: string): Chip => ({ kind, id, on });
  const on = [...(tools ?? []).map(chip("tool", true)), ...skills.map(chip("skill", true))];
  const spareTools = tools ? (catalog?.tools.map((t) => t.id).filter((id) => !tools.includes(id)) ?? []) : [];
  const spareSkills = findSkills(all, recent).map((s) => s.id).filter((id) => !skills.includes(id));
  const off = [...spareTools.slice(0, 2).map(chip("tool", false)), ...spareSkills.map(chip("skill", false))];
  const chips = [...on, ...off.slice(0, Math.max(2, 5 - on.length))];
  return { chips, more: Math.max(0, on.length + spareTools.length + spareSkills.length - chips.length) };
}

/** Turning every server on is the same as not choosing, so ones added later load too. */
export function toggleTool(tools: string[] | null, id: string, catalog: Catalog): string[] | null {
  const all = catalog.tools.map((t) => t.id);
  const on = tools ?? all;
  const next = on.includes(id) ? on.filter((t) => t !== id) : [...on, id];
  return all.every((t) => next.includes(t)) ? null : next;
}

/** What the switches cannot promise, said where they are set. */
export function honestNote({ edit, run, publish }: Can) {
  if (run === "no") return "";
  if (publish === "yes") return run === "ask" ? "Pushing is a command too, so it still asks." : "Commands can change files anywhere on your PC.";
  const holds = publish === "no" ? "Blocks" : "Asks before";
  const gap = run === "yes" ? (edit === "no" ? " So could one that changes files." : " Commands can also change files anywhere on your PC.") : "";
  return `${holds} git push, gh, npm publish, uploads and the like, but a script could still slip past.${gap}`;
}

/** The setup carries the permissions, so the chat itself starts out asking. */
export function toOptions({ cwd, pace, model, effort, setup }: Choices, { provider }: Settings, catalog?: Catalog): ChatOptions {
  const known = new Set(catalog?.commands.map((c) => c.id));
  const skills = catalog ? setup.skills.filter((id) => known.has(id)) : setup.skills;
  return { provider, model, effort, mode: "manual", pace, cwd, account: null, parent: null, setup: { ...setup, goal: setup.goal.trim(), note: setup.note.trim(), skills } };
}
