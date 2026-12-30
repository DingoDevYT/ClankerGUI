import { open } from "@tauri-apps/plugin-dialog";
import { Check, ChevronDown, ChevronLeft, File, Folder, FolderOpen, type LucideIcon, MessageSquare, Moon, Plus, StickyNote, X, Zap } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { tintColor } from "../mascot/engine";
import { fileName, recentFolders } from "../lib/conversation";
import { addFiles } from "../lib/paste";
import { pickFolder } from "../lib/platform";
import { BLANK, type Choices, findSkills, honestNote, JOBS, listSkills, pickJob, remember, saveLoadout, shortName, suggest, takeOver, toggleTool, toolName, toOptions } from "../lib/setup";
import { activeDraft, catalogKey, changeSettings, editDraft, loadCatalog, useApp } from "../lib/store";
import type { Catalog, ChatOptions, ChatSetup, Draft, Leave, PaceId } from "../lib/types";
import { Attachment } from "./Attachment";
import { LoadoutBar } from "./LoadoutBar";
import { Mascot } from "./Mascot";
import { ModelMenu, modelText } from "./ModelMenu";
import { SetupPicker } from "./SetupPicker";
import { Icon, Menu, MenuItem } from "./ui";

const CARD = "rounded-[1.375rem] bg-sidebar";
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

function Question({ title, children }: { title: string; children: ReactNode }) {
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

function Stage({ choices, goal, onGoal, onEnter }: { choices: Choices; goal: string; onGoal: (goal: string) => void; onEnter: () => void }) {
  const remote = useApp((s) => s.remote);
  // Pasted and dropped files wait with the message, so they are here whichever way they came.
  const { attachments } = useApp(activeDraft);
  const job = JOBS.find((j) => j.id === choices.setup.job);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (remote) event.currentTarget.blur();
    else onEnter();
  };
  return (
    <div
      style={{ "--c": tintColor(job?.tint ?? 0) } as object}
      className="flex flex-col items-center gap-3 rounded-[1.75rem] bg-[color-mix(in_oklab,var(--c)_15%,var(--sidebar))] px-3.5 pt-4 pb-3.5 transition-colors duration-500"
    >
      <Mascot form={job?.form ?? "robot"} tint={job?.tint} size={132} follow />
      {attachments.length > 0 && (
        <div className="flex w-full flex-wrap items-end gap-2 px-1">
          {attachments.map((path) => (
            <Attachment key={path} path={path} onRemove={() => editDraft({ attachments: attachments.filter((p) => p !== path) })} />
          ))}
        </div>
      )}
      <textarea
        autoFocus={!remote}
        rows={1}
        value={goal}
        onChange={(e) => onGoal(e.target.value)}
        onKeyDown={onKeyDown}
        enterKeyHint="done"
        spellCheck
        aria-label="What should this chat get done?"
        data-takes-files
        placeholder="What should it get done?"
        className="block field-sizing-content max-h-40 w-full resize-none rounded-[1.3125rem] bg-bg px-[1.1875rem] py-4 text-[1.0625rem] leading-[1.625rem] font-semibold outline-none placeholder:font-medium focus-visible:ring-2 focus-visible:ring-accent"
      />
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
  choices: Choices;
  onChange: (patch: Partial<Choices>) => void;
  onSetup: (patch: Partial<ChatSetup>) => void;
}

function Know({ choices: { cwd, setup }, onChange, onSetup }: KnowProps) {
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
        <FolderChip cwd={cwd} onPick={(path) => onChange({ cwd: path })} />
        {files.map((path) => (
          <FileChip key={path} path={path} onRemove={() => onSetup({ files: files.filter((f) => f !== path) })} />
        ))}
        {remote ? (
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

function SkillsAndTools({ setup, catalog, onSetup }: { setup: ChatSetup; catalog?: Catalog; onSetup: (patch: Partial<ChatSetup>) => void }) {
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

function Permissions({ can, onChange }: { can: ChatSetup["can"]; onChange: (can: ChatSetup["can"]) => void }) {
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

interface PushProps {
  choices: Choices;
  /** Processor threads in the PC; unknown on a phone. */
  threads?: number;
  onChange: (patch: Partial<Choices>) => void;
  onSetup: (patch: Partial<ChatSetup>) => void;
}

function Push({ choices: { pace, setup }, threads, onChange, onSetup }: PushProps) {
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

function SaveLoadout({ choices }: { choices: Choices }) {
  const loadouts = useApp((s) => s.settings.loadouts);
  const [name, setName] = useState<string | null>(null);
  const save = () => {
    if (name?.trim()) changeSettings({ loadouts: saveLoadout(loadouts, name.trim(), choices) });
    setName(null);
  };
  if (name === null) {
    const job = JOBS.find((j) => j.id === choices.setup.job)?.name;
    const idea = [choices.cwd && fileName(choices.cwd), job].filter(Boolean).join(", ");
    return (
      <button type="button" onClick={() => setName(idea)} className="mt-1 block h-12 w-full rounded-2xl font-semibold text-muted hover:text-fg @3xl:ml-auto @3xl:w-56">
        Save as a loadout
      </button>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="mt-2 flex gap-2 @3xl:ml-auto @3xl:max-w-[28.625rem]"
    >
      <input
        autoFocus
        value={name}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setName(null)}
        aria-label="Name of the loadout"
        placeholder="Name it"
        className="h-12 min-w-0 flex-1 rounded-2xl bg-sidebar px-4 text-base outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />
      <button type="submit" className="h-12 rounded-2xl bg-hover px-5 font-semibold">Save</button>
    </form>
  );
}

interface Props {
  cwd: string | null;
  /** An empty draft means no goal was typed, so the chat waits for a first message. */
  onStart: (options: ChatOptions, draft: Draft) => void;
  onSkip: () => void;
  onBack?: () => void;
  threads?: number;
}

const ownThreads = () => (useApp.getState().remote ? undefined : navigator.hardwareConcurrency);

/** Gives a new chat its purpose, knowledge, permissions and limits, all of it optional. */
export function SetupScreen({ cwd, onStart, onSkip, onBack, threads = ownThreads() }: Props) {
  const settings = useApp((s) => s.settings);
  const remote = useApp((s) => s.remote);
  const chats = useApp((s) => s.chats);
  const ready = useApp((s) => s.status?.ready);
  const [choices, setChoices] = useState<Choices>({ cwd, pace: settings.pace, model: settings.model, effort: settings.effort, setup: BLANK });
  const { setup } = choices;
  const folder = { ...settings, setup: null, cwd: choices.cwd };
  const key = catalogKey(folder);
  const catalog = useApp((s) => s.catalogs[key]);
  const [basis, setBasis] = useState<Catalog | null>(null);

  useEffect(() => {
    loadCatalog(folder);
  }, [key, ready]);
  // Skills and tools can arrive after a job was picked, and differ between folders.
  if (catalog && catalog !== basis) {
    setBasis(catalog);
    setChoices((c) => pickJob(c, c.setup.job, catalog, basis));
  }

  const change = (patch: Partial<Choices>) => setChoices((c) => ({ ...c, ...patch }));
  const changeSetup = (patch: Partial<ChatSetup>) => setChoices((c) => ({ ...c, setup: { ...c.setup, ...patch } }));
  const take = (from: Choices) => {
    const known = [null, settings.defaultCwd, ...chats.map((c) => c.cwd)];
    setChoices((c) => takeOver(c, from, remote ? known : undefined));
  };
  const start = () => {
    const recentSkills = remember(settings.recentSkills ?? [], setup.skills);
    const { model, effort } = choices;
    // The next chat starts out with the same model, as it does when it is changed inside a chat.
    changeSettings({ model, effort, ...(setup.skills.length && { recentSkills }) });
    onStart(toOptions(choices, settings, catalog), { text: setup.goal.trim(), attachments: activeDraft(useApp.getState()).attachments });
  };
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[27rem] px-4 pb-3 @3xl:max-w-[68rem] @3xl:px-6">
        <header className="mb-1.5 flex h-12 items-center">
          {onBack && (
            <button type="button" aria-label="Back" title="Back" onClick={onBack} className="-ml-1 grid size-11 place-items-center rounded-2xl text-muted hover:bg-hover hover:text-fg">
              <Icon of={ChevronLeft} size={22} />
            </button>
          )}
          <h1 className="flex-1 pl-1 text-lg font-bold">New chat</h1>
          <button type="button" onClick={onSkip} className="h-11 rounded-2xl px-3 text-base font-bold text-accent-text hover:bg-hover">
            Skip
          </button>
        </header>
        <LoadoutBar choices={choices} onTake={take} />
        <div className="@3xl:grid @3xl:grid-cols-2 @3xl:items-start @3xl:gap-x-8">
          <div>
            <Stage choices={choices} goal={setup.goal} onGoal={(goal) => changeSetup({ goal })} onEnter={start} />
            <Question title="What kind of job is it?">
              <div className="grid grid-cols-3 gap-[0.5625rem]">
                {JOBS.map(({ id, name, form, tint }) => {
                  const on = setup.job === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setChoices((c) => pickJob(c, on ? null : id, catalog))}
                      className={`flex flex-col items-center gap-1 rounded-[1.25rem] pt-2.5 pb-3 text-[0.90625rem] font-semibold transition-colors ${on ? "bg-accent text-accent-ink" : "bg-sidebar text-muted hover:bg-hover hover:text-fg"}`}
                    >
                      <Mascot form={form} tint={tint} size={58} still />
                      {name}
                    </button>
                  );
                })}
              </div>
            </Question>
            <Question title="What should it know?">
              <Know choices={choices} onChange={change} onSetup={changeSetup} />
            </Question>
          </div>
          <div className="@3xl:[&>:first-child]:mt-0">
            <Question title="Skills and tools">
              <SkillsAndTools setup={setup} catalog={catalog} onSetup={changeSetup} />
            </Question>
            <Question title="What is it allowed to do?">
              <Permissions can={setup.can} onChange={(can) => changeSetup({ can })} />
            </Question>
            <Question title="Which model, and how hard should it think?">
              <Menu
                label="Model and effort"
                place="bottom span-right"
                triggerClass={`${CARD} flex h-[3.375rem] w-full items-center justify-between px-4 text-[0.96875rem] font-semibold hover:bg-hover`}
                trigger={
                  <>
                    {modelText(catalog?.models, choices)}
                    <Icon of={ChevronDown} className="text-faint" />
                  </>
                }
              >
                <ModelMenu models={catalog?.models} model={choices.model} effort={choices.effort} onChange={change} />
              </Menu>
            </Question>
            <Question title="How hard can it push your PC?">
              <Push choices={choices} threads={threads} onChange={change} onSetup={changeSetup} />
            </Question>
          </div>
        </div>
        <div className="sticky bottom-0 z-10 mt-4 flex gap-2.5 bg-bg pt-2.5 pb-2 @3xl:justify-end">
          <button type="button" onClick={onSkip} className="h-[3.375rem] flex-1 rounded-[1.0625rem] bg-hover text-[1.0625rem] font-bold @3xl:max-w-56">
            Skip setup
          </button>
          <button type="button" onClick={start} className="h-[3.375rem] flex-1 rounded-[1.0625rem] bg-accent text-[1.0625rem] font-bold text-accent-ink hover:brightness-105 @3xl:max-w-56">
            Start
          </button>
        </div>
        <SaveLoadout choices={choices} />
      </div>
    </div>
  );
}
