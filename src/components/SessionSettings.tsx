import { ChevronDown, Play, Search, Volume2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { accountName, accountsOf } from "../lib/accounts";
import { api, mediaUrl } from "../lib/api";
import { chatTint } from "../lib/crew";
import { type Found, listMedia, searchMedia } from "../lib/media";
import { NO_SETUP, restingForm } from "../lib/setup";
import { catalogFor, changeOptions, inCloud, loadCatalog, renameChat, setChatIcon, showInChat, useApp } from "../lib/store";
import type { ChatSetup, ConversationMeta, Media } from "../lib/types";
import { TINT_NAMES, tintColor } from "../mascot/engine";
import type { FormName } from "../mascot/forms";
import { useLayout } from "../styles/runtime";
import { Mascot } from "./Mascot";
import { Viewer } from "./Media";
import { ModelMenu, modelText } from "./ModelMenu";
import { ModeItems } from "./Pickers";
import { CARD, JobPicker, Know, Permissions, Push, Question, SkillsAndTools } from "./SetupParts";
import { inSafety } from "./StyleSlot";
import { Button, Icon, IconButton, Menu, MenuItem, Segments } from "./ui";

const TABS = [["setup", "Setup"], ["icon", "Icon"], ["media", "Media"]] as const;
type Tab = (typeof TABS)[number][0];

const SAVE_AFTER = 500;
const PICKER = `${CARD} flex h-[3.375rem] w-full items-center justify-between px-4 text-[0.96875rem] font-semibold hover:bg-hover`;

const close = () => useApp.setState({ sessionSettings: null });

/** Shows a change at once and saves it a moment later, so typing a note is one change and not forty. */
function useSetup({ id, setup: saved }: ConversationMeta) {
  const [setup, show] = useState(saved ?? NO_SETUP);
  const unsaved = useRef<ChatSetup>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = () => {
    clearTimeout(timer.current);
    if (unsaved.current) changeOptions(id, { setup: unsaved.current });
    unsaved.current = null;
  };
  useEffect(() => save, []);
  const change = (patch: Partial<ChatSetup>) => {
    unsaved.current = { ...(unsaved.current ?? setup), ...patch };
    show(unsaved.current);
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_AFTER);
  };
  return [setup, change] as const;
}

function SetupTab({ chat }: { chat: ConversationMeta }) {
  const { id, cwd, provider, mode, model, effort, pace } = chat;
  const [setup, change] = useSetup(chat);
  const ready = useApp((s) => s.status?.ready);
  const catalog = useApp((s) => catalogFor(s, chat));
  const settings = useApp((s) => s.settings);
  const accounts = accountsOf(settings);
  const modes = useApp((s) => s.providers.find((p) => p.id === provider)?.modes) ?? [];
  useEffect(() => {
    loadCatalog(chat);
  }, [ready, chat.account, settings.account]);
  return (
    <div className="[&>section:first-of-type]:mt-4">
      <p className="mx-1 text-muted">Claude hears about changes with your next message. New permissions or tools also end what it left running in the background.</p>
      <Question title="What kind of job is it?">
        <JobPicker job={setup.job} onPick={(job) => change({ job })} />
      </Question>
      <Question title="What should it get done?">
        <textarea
          rows={2}
          value={setup.goal}
          onChange={(e) => change({ goal: e.target.value })}
          spellCheck
          aria-label="What should it get done?"
          placeholder="The goal it keeps in mind"
          className={`${CARD} block field-sizing-content max-h-48 w-full resize-none px-4 py-3 text-[0.9375rem] outline-none focus-visible:ring-2 focus-visible:ring-accent`}
        />
      </Question>
      <Question title="What should it know?">
        <Know choices={{ cwd, setup }} onSetup={change} />
      </Question>
      <Question title="Skills and tools">
        <SkillsAndTools setup={setup} catalog={catalog} onSetup={change} />
      </Question>
      <Question title="What is it allowed to do?">
        <div className="mb-2">
          <Menu label="Permissions for this chat" place="bottom span-right" triggerClass={PICKER} trigger={<>{modes.find((m) => m.id === mode)?.name ?? mode}<Icon of={ChevronDown} className="text-faint" /></>}>
            <ModeItems modes={modes} mode={mode} onPick={(mode) => changeOptions(id, { mode })} />
          </Menu>
        </div>
        {mode !== "manual" && <p className="mx-1 mb-2 text-[0.8125rem] text-faint">This goes before “Ask” below, so fewer things ask. “No” always holds.</p>}
        <Permissions can={setup.can} onChange={(can) => change({ can })} />
      </Question>
      {accounts.length > 1 && (
        <Question title="Which account does it work on?">
          <Menu label="Account for this chat" place="bottom span-right" triggerClass={PICKER} trigger={<>{chat.account === null ? `The one in use, now ${accountName(settings, settings.account)}` : `Always ${accountName(settings, chat.account)}`}<Icon of={ChevronDown} className="text-faint" /></>}>
            <MenuItem name="The one in use" description="Changes along with the sidebar" checked={chat.account === null} onSelect={() => changeOptions(id, { account: null })} />
            {accounts.map((account) => (
              <MenuItem key={account.id} name={`Always ${account.name}`} checked={chat.account === account.id} onSelect={() => changeOptions(id, { account: account.id })} />
            ))}
          </Menu>
        </Question>
      )}
      <Question title="Which model, and how hard should it think?">
        <Menu label="Model and effort" place="bottom span-right" triggerClass={PICKER} trigger={<>{modelText(catalog?.models, { model, effort })}<Icon of={ChevronDown} className="text-faint" /></>}>
          <ModelMenu models={catalog?.models} model={model} effort={effort} onChange={(patch) => changeOptions(id, patch)} />
        </Menu>
      </Question>
      <Question title="How hard can it push your PC?">
        <Push
          choices={{ pace, setup }}
          onChange={({ pace, setup }) => {
            changeOptions(id, { pace });
            change({ cpu: setup.cpu });
          }}
          onSetup={change}
        />
      </Question>
    </div>
  );
}

/** Forms that stand for a chat. The others say that it needs you, went wrong or is done. */
const ICONS: FormName[] = ["robot", "gamepad", "terminal", "rocket", "magnifier", "pencil", "book", "camera", "submarine", "gear", "cat", "mug", "bell", "hourglass", "crate"];

function IconTab({ chat }: { chat: ConversationMeta }) {
  const { id, icon, tint } = chat;
  const form = restingForm(chat);
  const color = chatTint(chat);
  const listed = useLayout("chatIcons") === "clank";
  return (
    <div className="[&>section:first-of-type]:mt-0">
      <Question title="Colour">
        <div role="radiogroup" aria-label="Colour" className={`${CARD} grid grid-cols-8 justify-items-center gap-y-3 px-3 py-4`}>
          {TINT_NAMES.map((name, i) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={i === color}
              aria-label={name}
              title={name}
              onClick={() => setChatIcon(id, { icon, tint: i })}
              style={{ background: tintColor(i) }}
              className={`touch-small relative size-9 rounded-full transition-transform hover:scale-110 ${i === color ? "outline-3 outline-offset-3 outline-fg" : ""}`}
            />
          ))}
        </div>
      </Question>
      <Question title="Icon">
        <div role="radiogroup" aria-label="Icon" className="grid grid-cols-5 gap-2 max-sm:grid-cols-4">
          {ICONS.map((name) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={name === form}
              onClick={() => setChatIcon(id, { icon: name, tint })}
              className={`flex flex-col items-center gap-0.5 rounded-[1.25rem] pt-2 pb-2.5 text-[0.8125rem] font-semibold capitalize transition-colors ${name === form ? "bg-hover text-fg outline-3 -outline-offset-3 outline-accent" : "bg-sidebar text-muted hover:bg-hover hover:text-fg"}`}
            >
              <Mascot form={name} tint={color} size={56} still />
              {name}
            </button>
          ))}
        </div>
      </Question>
      <p className="mx-1 mt-3 text-[0.8125rem] text-faint">
        {listed ? "Shows while there is nothing to do. At work, Clank still turns into whatever he is doing." : "The style you use shows no icons in the list of chats, so you will see this one by the message box."}
      </p>
      {(icon !== null || tint !== null) && (
        <Button className="mt-3" onClick={() => setChatIcon(id, { icon: null, tint: null })}>Choose for me</Button>
      )}
    </div>
  );
}

const KINDS = [["all", "All"], ["image", "Pictures"], ["video", "Video"], ["audio", "Sound"]] as const;
/** How many show at first, because every one of them is loaded from disk. */
const PAGE = 60;

const when = (time: number) => {
  const date = new Date(time);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], today ? { timeStyle: "short" } : { day: "numeric", month: "short" });
};

function Tile({ file, onOpen }: { file: Found; onOpen: () => void }) {
  const { name, kind, id, at } = file;
  return (
    <button type="button" title={file.path} onClick={onOpen} className="min-w-0 rounded-2xl text-left">
      <span className="relative grid aspect-square place-items-center overflow-hidden rounded-2xl bg-surface text-muted transition-[filter] hover:brightness-110">
        {kind === "image" && <img src={mediaUrl(id)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />}
        {kind === "video" && <video src={mediaUrl(id)} preload="metadata" muted className="size-full object-cover" />}
        {kind === "video" && <span className="absolute grid size-10 place-items-center rounded-full bg-black/55 text-white"><Icon of={Play} size={20} /></span>}
        {kind === "audio" && <Icon of={Volume2} size={32} />}
      </span>
      <span className="mt-1.5 block truncate text-[0.8125rem] font-medium">{name}</span>
      <span className="block truncate text-xs text-faint">{at && when(at)}</span>
    </button>
  );
}

function MediaTab({ chat }: { chat: ConversationMeta }) {
  const { id } = chat;
  const messages = useApp((s) => s.open[id]?.messages);
  const working = useApp((s) => !!s.runs[id]);
  const [media, setMedia] = useState<Record<string, Media[]>>();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Media["kind"] | "all">("all");
  const [most, setMost] = useState(PAGE);
  const [open, setOpen] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const count = messages?.length;
  useEffect(() => {
    let current = true;
    if (count) api.media(id, "all").then((found) => current && setMedia(found), (error) => current && setProblem(String(error)));
    return () => {
      current = false;
    };
  }, [id, count, working]);
  const files = useMemo(() => messages && media && listMedia(messages, media), [messages, media]);
  const found = useMemo(() => files && searchMedia(files, query, kind), [files, query, kind]);
  if (problem) return <p role="alert" className="text-danger">{problem}</p>;
  if (!files || !found) return <p className="text-muted">{count === 0 ? "There is nothing in here yet." : "Looking through the chat…"}</p>;
  if (!files.length) return <p className="m-auto max-w-72 text-center text-muted">Pictures, video and sound that you send or Claude makes in this chat show up here.</p>;
  const kinds = KINDS.filter(([id]) => id === "all" || files.some((file) => file.kind === id));
  return (
    <div>
      <label className="flex h-12 items-center gap-2.5 rounded-2xl bg-surface px-4 text-faint focus-within:ring-2 focus-within:ring-accent">
        <Icon of={Search} size={18} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search names, or what was said about it"
          aria-label="Search the media in this chat"
          className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none"
        />
      </label>
      {kinds.length > 2 && <Segments label="Kind" options={kinds} value={kind} onChange={setKind} />}
      <p role="status" className="mx-1 mt-3 text-[0.8125rem] text-faint">
        {found.length ? `${found.length} ${found.length === 1 ? "file" : "files"}` : `Nothing here matches “${query}”.`}
      </p>
      <div className="mt-2 grid grid-cols-4 gap-x-3 gap-y-4 max-sm:grid-cols-3">
        {found.slice(0, most).map((file, i) => (
          <Tile key={file.path} file={file} onOpen={() => setOpen(i)} />
        ))}
      </div>
      {found.length > most && <Button className="mt-4" onClick={() => setMost(most + PAGE)}>Show {Math.min(PAGE, found.length - most)} more</Button>}
      {open !== null && <Viewer files={found} start={open} onClose={() => setOpen(null)} onShow={({ message, path }) => showInChat(id, message, path)} />}
    </div>
  );
}

/** Everything about one chat: what it was set up with, how it looks in the list, and the media in it. */
export function SessionSettings({ id }: { id: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const chat = useApp((s) => s.chats.find((c) => c.id === id));
  // How a session in the cloud works is decided over there.
  const cloud = useApp((s) => inCloud(s, chat));
  const [tab, setTab] = useState<Tab>(cloud ? "icon" : "setup");
  useEffect(() => {
    dialog.current?.showModal();
    // Or the name would be ready for typing, which on a phone brings up the keyboard.
    dialog.current?.focus();
  }, []);
  if (!chat) return null;
  const { title } = chat;
  const rename = (to: string) => to && to !== title && renameChat(id, to);
  return inSafety(
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-labelledby="session-title"
      // React passes this on from dialogs opened inside, such as a picture.
      onClose={(e) => e.target === e.currentTarget && close()}
      onClick={(e) => e.target === e.currentTarget && close()}
      className="m-auto h-[46rem] max-h-[calc(100dvh-3rem)] w-[38rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-[1.75rem] bg-bg text-fg shadow-float outline-none open:flex open:animate-[appear_180ms_ease-out]"
    >
      <div style={{ "--c": tintColor(chatTint(chat)) } as object} className="flex shrink-0 items-center gap-3 bg-[color-mix(in_oklab,var(--c)_15%,var(--sidebar))] py-3 pr-4 pl-4 transition-colors duration-500">
        <Mascot form={restingForm(chat)} tint={chatTint(chat)} size={76} follow />
        <div className="min-w-0 flex-1">
          <h2 id="session-title" className="pl-2.5 text-[0.8125rem] font-semibold text-muted">Session settings</h2>
          <input
            key={title}
            defaultValue={title}
            aria-label="Name"
            spellCheck={false}
            onBlur={(e) => rename(e.target.value.trim())}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className="h-10 w-full rounded-xl bg-transparent px-2.5 text-xl font-bold tracking-[-0.015em] text-ellipsis outline-none hover:bg-fg/6 focus:bg-bg focus:ring-2 focus:ring-accent"
          />
        </div>
        <IconButton icon={X} label="Close" className="self-start" onClick={close} />
      </div>
      <div className="shrink-0 px-6 pt-2">
        <Segments label="Session settings" options={cloud ? TABS.slice(1) : TABS} value={tab} onChange={setTab} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-7">
        {tab === "setup" && <SetupTab chat={chat} />}
        {tab === "icon" && <IconTab chat={chat} />}
        {tab === "media" && <MediaTab chat={chat} />}
      </div>
    </dialog>,
  );
}
