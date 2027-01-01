import { ChevronDown, ChevronLeft } from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { tintColor } from "../mascot/engine";
import { fileName } from "../lib/conversation";
import { BLANK, type Choices, JOBS, pickJob, remember, saveLoadout, takeOver, toOptions } from "../lib/setup";
import { activeDraft, catalogFor, changeSettings, editDraft, loadCatalog, useApp } from "../lib/store";
import type { Catalog, ChatOptions, ChatSetup, Draft } from "../lib/types";
import { Attachment } from "./Attachment";
import { LoadoutBar } from "./LoadoutBar";
import { Mascot } from "./Mascot";
import { ModelMenu, modelText } from "./ModelMenu";
import { AccountQuestion, CARD, JobPicker, Know, Permissions, Push, Question, SkillsAndTools } from "./SetupParts";
import { Icon, Menu } from "./ui";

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

/** Gives a new chat its purpose, knowledge, permissions and limits, all of it optional. */
export function SetupScreen({ cwd, onStart, onSkip, onBack, threads }: Props) {
  const settings = useApp((s) => s.settings);
  const remote = useApp((s) => s.remote);
  const chats = useApp((s) => s.chats);
  const ready = useApp((s) => s.status?.ready);
  const [choices, setChoices] = useState<Choices>({ cwd, pace: settings.pace, model: settings.model, effort: settings.effort, setup: BLANK });
  const { setup } = choices;
  const [account, setAccount] = useState<string | null>(null);
  const folder = { ...settings, setup: null, cwd: choices.cwd, account, parent: null };
  const catalog = useApp((s) => catalogFor(s, folder));
  const [basis, setBasis] = useState<Catalog | null>(null);

  useEffect(() => {
    loadCatalog(folder);
  }, [choices.cwd, account, settings.account, ready]);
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
    onStart({ ...toOptions(choices, settings, catalog), account }, { text: setup.goal.trim(), attachments: activeDraft(useApp.getState()).attachments });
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
              <JobPicker job={setup.job} onPick={(job) => setChoices((c) => pickJob(c, job, catalog))} />
            </Question>
            <Question title="What should it know?">
              <Know choices={choices} onFolder={(cwd) => change({ cwd })} onSetup={changeSetup} />
            </Question>
          </div>
          <div className="@3xl:[&>:first-child]:mt-0">
            <Question title="Skills and tools">
              <SkillsAndTools setup={setup} catalog={catalog} onSetup={changeSetup} />
            </Question>
            <Question title="What is it allowed to do?">
              <Permissions can={setup.can} onChange={(can) => changeSetup({ can })} />
            </Question>
            <AccountQuestion account={account} onPick={setAccount} />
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
