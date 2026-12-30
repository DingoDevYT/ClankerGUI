import { open } from "@tauri-apps/plugin-dialog";
import { Check, ChevronDown, File, Folder, FolderOpen, type LucideIcon, MessageSquare, Moon, Plus, StickyNote, X, Zap } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { accountName } from "../lib/accounts";
import { fileName, folderName, projectFolder, recentFolders } from "../lib/conversation";
import { addFiles } from "../lib/paste";
import { pickFolder } from "../lib/platform";
import { type Choices, findSkills, honestNote, type Job, JOBS, listSkills, shortName, suggest, toggleTool, toolName } from "../lib/setup";
import { useApp } from "../lib/store";
import type { Catalog, ChatSetup, Leave, PaceId } from "../lib/types";
import { AccountItems } from "./Accounts";
import { Avatar } from "./Avatar";
import { Mascot } from "./Mascot";
import { SetupPicker } from "./SetupPicker";
import { Icon, Menu, MenuItem } from "./ui";

// The questions about a chat, for the setup screen and for session settings.

export const CARD = "rounded-[1.375rem] bg-sidebar";
const CHIP = "flex h-[2.625rem] max-w-full items-center gap-2 rounded-[0.875rem] pr-3.5 pl-3 text-[0.9375rem] font-semibold transition-colors";
const ON = "bg-[color-mix(in_oklab,var(--accent)_18%,var(--sidebar))] text-accent-text";
const OFF = "bg-sidebar text-muted hover:bg-hover hover:text-fg";

const PERMISSIONS: { key: keyof ChatSetup["can"]; name: string }[] = [
  { key: "edit", name: "Edit files in the project" },
  { key: "run", name: "Run commands" },
  { key: "web", name: "Use the web" },
  { key: "publish", name: "Push or post anything online" },
];
const LEAVES: { id: Leave; name: string }[] = [
  { id: "no", name: "No" },
  { id: "ask", name: "Ask" },
  { id: "yes", name: "Yes" },
];
const PACES: { id: PaceId; name: string; icon?: LucideIcon }[] = [
  { id: "quiet", name: "Quiet", icon: Moon },
  { id: "balanced", name: "Balanced" },
  { id: "blitz", name: "Blitz", icon: Zap },
];

/** Only asked when there is more than one. */
export function AccountQuestion({ account, onPick }: { account: string | null; onPick: (account: string | null) => void }) {
  const settings = useApp((s) => s.settings);
  if (!settings.accounts.length) return null;
  return (
    <Question title="Which account does it work on?">
      <Menu
        label="Account for this chat"
        place="bottom span-right"
        triggerClass={`${CARD} flex h-[3.375rem] w-full items-center gap-2.5 px-4 text-[0.96875rem] font-semibold hover:bg-hover`}
        trigger={
          <>
            <Avatar account={account ?? settings.account} size={24} />
            <span className="flex-1 truncate text-left">{account === null ? `The one in use, now ${accountName(settings, settings.account)}` : `Always ${accountName(settings, account)}`}</span>
            <Icon of={ChevronDown} className="text-faint" />
          </>
        }
      >
        <AccountItems account={account} onPick={onPick} />
      </Menu>
    </Question>
  );
}

export function Question({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="mt-6">
      <h2 id={id} className="mx-1 mb-2.5 text-lg font-bold tracking-[-0.01em]">{title}</h2>
      {children}
    </section>
  );
}

interface PickOneProps<T extends string> {
  label: string;
  options: { id: T; name: string; icon?: LucideIcon; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
  wide?: boolean;
}

function PickOne<T extends string>({ label, options, value, onChange, wide }: PickOneProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-[0.8125rem] bg-bg p-[3px]">
      {options.map(({ id, name, icon, disabled }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={id === value}
          disabled={disabled}
          onClick={() => onChange(id)}
          className={`touch-small relative flex items-center justify-center gap-1.5 rounded-[0.625rem] text-[0.90625rem] font-semibold transition-colors disabled:opacity-40 ${wide ? "h-[2.625rem] flex-1" : "h-9 min-w-[2.875rem] px-2"} ${id === value ? "bg-hover text-fg" : "text-faint hover:text-fg"}`}
        >
          {icon && <Icon of={icon} size={17} />}
          {name}
        </button>
      ))}
    </div>
  );
}

function FolderChip({ cwd, onPick }: { cwd: string | null; onPick: (cwd: string | null) => void }) {
  const chats = useApp((s) => s.chats);
  const remote = useApp((s) => s.remote);
  const recent = recentFolders(chats);
  const choose = async () => {
    const path = await pickFolder(cwd);
    if (path) onPick(path);
  };
  return (
    <Menu
      label="Folder to work in"
      place="bottom span-right"
      triggerClass={`${CHIP} ${cwd ? ON : OFF}`}
      trigger={
        <>
          <Icon of={cwd ? Folder : Plus} />
          <span className="truncate">{cwd ? fileName(cwd) : "Add a folder"}</span>
        </>
      }
    >
      {recent.map((path) => (
        <MenuItem key={path} icon={Folder} name={fileName(path)} description={path} checked={path === cwd} onSelect={() => onPick(path)} />
      ))}
      {!remote && <MenuItem icon={FolderOpen} name="Choose a folder…" onSelect={choose} />}
      <MenuItem icon={MessageSquare} name="No folder" description="Just chat, or work with the files you add" checked={!cwd} onSelect={() => onPick(null)} />
    </Menu>
  );
}

function FileChip({ path, onRemove }: { path: string; onRemove: () => void }) {
  const name = fileName(path);
  return (
    <button type="button" title={path} aria-label={`Remove ${name}`} onClick={onRemove} className={`${CHIP} ${ON} pr-2.5`}>
      <Icon of={File} />
      <span className="truncate">{name}</span>
      <Icon of={X} size={14} />
    </button>
  );
}

interface KnowProps {
  choices: Pick<Choices, "cwd" | "setup">;
  /** Left out once a chat has begun: Claude keeps a chat in the folder it started in. */
  onFolder?: (cwd: string | null) => void;
  onSetup: (patch: Partial<ChatSetup>) => void;
}

export function Know({ choices: { cwd, setup }, onFolder, onSetup }: KnowProps) {
  const remote = useApp((s) => s.remote);
  const [noting, setNoting] = useState(false);
  const { files, note } = setup;
  const add = async (directory: boolean) => {
    const paths = await open({ directory, multiple: true, defaultPath: cwd ?? undefined });
    if (paths) onSetup({ files: [...new Set([...files, ...paths])] });
  };
  const label = (
    <>
      <Icon of={Plus} />
      {remote ? "Add photos" : "Add files"}
    </>
  );
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {onFolder ? (
          <FolderChip cwd={cwd} onPick={onFolder} />
        ) : (
          <span title={`${cwd ?? "No folder"}\nStart a new chat to use another folder.`} className={`${CHIP} bg-sidebar text-muted`}>
            <Icon of={projectFolder(cwd) ? Folder : MessageSquare} />
            <span className="truncate">{folderName(cwd)}</span>
          </span>
        )}
        {files.map((path) => (
          <FileChip key={path} path={path} onRemove={() => onSetup({ files: files.filter((f) => f !== path) })} />
        ))}
        {remote ? onFolder && (
          <label className={`${CHIP} ${OFF} focus-within:outline-2 focus-within:outline-accent`}>
            {label}
            <input
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              onChange={(e) => {
                if (e.target.files) addFiles([...e.target.files]).catch((error) => useApp.setState({ problem: String(error) }));
                e.target.value = "";
              }}
            />
          </label>
        ) : (
          <Menu label="Add files or a folder to read first" place="bottom span-right" width="w-48" triggerClass={`${CHIP} ${OFF}`} trigger={label}>
            <MenuItem icon={File} name="Files" onSelect={() => add(false)} />
            <MenuItem icon={Folder} name="Folder" onSelect={() => add(true)} />
          </Menu>
        )}
        {!noting && !note && (
          <button type="button" onClick={() => setNoting(true)} className={`${CHIP} ${OFF}`}>
            <Icon of={StickyNote} />
            Add a note
          </button>
        )}
      </div>
      {(noting || note) && (
        <textarea
          autoFocus={noting}
          rows={2}
          value={note}
          onChange={(e) => onSetup({ note: e.target.value })}
          onBlur={() => setNoting(false)}
          spellCheck
          aria-label="A note for this chat"
          placeholder="Anything it should know before it starts"
          className={`${CARD} mt-2 block field-sizing-content max-h-48 w-full resize-none px-4 py-3 text-[0.9375rem] outline-none focus-visible:ring-2 focus-visible:ring-accent`}
        />
      )}
    </>
  );
}

export function SkillsAndTools({ setup, catalog, onSetup }: { setup: ChatSetup; catalog?: Catalog; onSetup: (patch: Partial<ChatSetup>) => void }) {
  const recent = useApp((s) => s.settings.recentSkills) ?? [];
  const [picking, setPicking] = useState(false);
  const { skills, tools } = setup;
  const { chips, more } = suggest(setup, catalog, recent);
  const all = catalog?.tools ?? [];
  const toggleSkill = (id: string) => onSetup({ skills: skills.includes(id) ? skills.filter((s) => s !== id) : [...skills, id] });
  const useTool = (id: string) => onSetup({ tools: toggleTool(tools, id, catalog!) });
  const groups = (query: string) => {
    const words = query.toLowerCase().split(/\s+/);
    const servers = all.map(({ id, description }) => ({ id, name: toolName(id), detail: description, on: tools?.includes(id) ?? true }));
    const found = findSkills(listSkills(catalog), recent, query);
    return [
      { name: "Tools it may use", rows: servers.filter((s) => words.every((w) => s.id.toLowerCase().includes(w))), pick: useTool },
      { name: "Skills", rows: found.map(({ id, description }) => ({ id, name: shortName(id), detail: description, on: skills.includes(id) })), pick: toggleSkill },
    ];
  };
  if (!catalog) return <p className="mx-1 text-muted">Looking up your skills and tools…</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {!tools && all.length > 0 && (
        <button type="button" onClick={() => setPicking(true)} className={`${CHIP} ${ON}`}>
          <Icon of={Check} />
          {all.length === 1 ? toolName(all[0].id) : `All ${all.length} tools`}
        </button>
      )}
      {chips.map(({ kind, id, on }) => (
        <button
          key={kind + id}
          type="button"
          aria-pressed={on}
          title={id}
          onClick={() => (kind === "tool" ? useTool(id) : toggleSkill(id))}
          className={`${CHIP} ${on ? ON : OFF}`}
        >
          <Icon of={on ? Check : Plus} />
          <span className="truncate">{kind === "tool" ? toolName(id) : shortName(id)}</span>
        </button>
      ))}
      {(more > 0 || !chips.length) && (
        <button type="button" onClick={() => setPicking(true)} className={`${CHIP} ${OFF} pl-3.5`}>
          {more} more
        </button>
      )}
      {picking && <SetupPicker title="Skills and tools" placeholder="Search skills and tools" groups={groups} onClose={() => setPicking(false)} />}
    </div>
  );
}

export function Permissions({ can, onChange }: { can: ChatSetup["can"]; onChange: (can: ChatSetup["can"]) => void }) {
  const remote = useApp((s) => s.remote);
  return (
    <>
      <div className={`${CARD} divide-y divide-line py-1 pr-2 pl-4`}>
        {PERMISSIONS.map(({ key, name }) => (
          <div key={key} className="flex min-h-14 items-center justify-between gap-2">
            <span className="text-[0.96875rem] leading-tight font-medium">{name}</span>
            <PickOne
              label={name}
              value={can[key]}
              onChange={(leave) => onChange({ ...can, [key]: leave })}
              options={LEAVES.map((l) => ({ ...l, disabled: remote && key === "run" && l.id === "yes" }))}
            />
          </div>
        ))}
      </div>
      <p className="mx-1 mt-2 text-[0.8125rem] text-faint">
        {honestNote(can)}
        {remote && " Only the PC can let commands run without asking."}
      </p>
    </>
  );
}

const THUMB =
  "[&::-webkit-slider-thumb]:size-[1.625rem] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_0_4px_var(--sidebar)]";

/** Processor threads in the PC; unknown on a phone. */
const ownThreads = () => (useApp.getState().remote ? undefined : navigator.hardwareConcurrency);

interface PushProps {
  choices: Pick<Choices, "pace" | "setup">;
  threads?: number;
  onChange: (patch: Pick<Choices, "pace" | "setup">) => void;
  onSetup: (patch: Partial<ChatSetup>) => void;
}

export function Push({ choices: { pace, setup }, threads = ownThreads(), onChange, onSetup }: PushProps) {
  const { paces, totalCpu } = useApp((s) => s.settings);
  const cpu = Math.min(setup.cpu ?? paces[pace].cpu, totalCpu);
  const share = threads ? `, about ${Math.max(1, Math.round((cpu / 100) * threads))} of ${threads} threads` : "";
  const slide = (to: number) => {
    const next = Math.max(5, Math.min(to, totalCpu));
    onSetup({ cpu: next === paces[pace].cpu ? null : next });
  };
  return (
    <div className={`${CARD} px-2 pt-2 pb-3.5`}>
      <PickOne wide label="Pace" options={PACES} value={pace} onChange={(id) => onChange({ pace: id, setup: { ...setup, cpu: null } })} />
      <div className="relative mx-3.5 my-3 flex h-8 items-center">
        <div aria-hidden="true" className="h-3 w-full overflow-hidden rounded-full bg-hover">
          <div style={{ width: `calc(0.8125rem + (100% - 1.625rem) * ${cpu / 100})` }} className="h-full bg-accent" />
        </div>
        <input
          type="range"
          aria-label="The most of your processor this chat may use"
          aria-valuetext={`${cpu}%${share}`}
          min={0}
          max={100}
          step={5}
          value={cpu}
          onChange={(e) => slide(e.target.valueAsNumber)}
          className={`absolute inset-0 w-full cursor-pointer appearance-none rounded-full bg-transparent ${THUMB}`}
        />
      </div>
      <p className="px-2.5 text-[0.9375rem] text-muted">
        <b className="font-bold text-fg tabular-nums">{cpu}%</b> of your processor{share}
        {cpu === totalCpu && ". All chats together stop here"}
      </p>
    </div>
  );
}

export function JobPicker({ job, onPick }: { job: Job | null; onPick: (job: Job | null) => void }) {
  return (
    <div className="grid grid-cols-3 gap-[0.5625rem]">
      {JOBS.map(({ id, name, form, tint }) => {
        const on = job === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(on ? null : id)}
            className={`flex flex-col items-center gap-1 rounded-[1.25rem] pt-2.5 pb-3 text-[0.90625rem] font-semibold transition-colors ${on ? "bg-accent text-accent-ink" : "bg-sidebar text-muted hover:bg-hover hover:text-fg"}`}
          >
            <Mascot form={form} tint={tint} size={58} still />
            {name}
          </button>
        );
      })}
    </div>
  );
}
