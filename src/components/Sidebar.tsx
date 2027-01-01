import { Archive, ArchiveRestore, ChevronRight, Ellipsis, PanelLeft, Pencil, Pin, PinOff, Plus, Settings, SlidersHorizontal, Smartphone, Split, Trash2 } from "lucide-react";
import { useContext, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { accountName } from "../lib/accounts";
import { fileName, projectFolder, stylesFolder } from "../lib/conversation";
import { chatLook, chatTint, countHelpers, currentParts, projectColor } from "../lib/crew";
import { sortLanes } from "../lib/lanes";
import { archiveChat, changeOptions, deleteChat, goHome, inCloud, newChat, newLane, openChat, openHelper, openSessionSettings, pinChat, renameChat, setRemoteControl, useApp } from "../lib/store";
import type { ConversationMeta } from "../lib/types";
import { useLayout } from "../styles/runtime";
import { AccountItems, AccountMenu } from "./Accounts";
import { ArchivedChats } from "./Archive";
import { Avatar } from "./Avatar";
import { CloudGroups } from "./Cloud";
import { ClankFace, Mascot } from "./Mascot";
import { JobsMark } from "./Jobs";
import { LaneRows, Lanes } from "./Lanes";
import { OvernightButton } from "./OvernightBar";
import { Resizer } from "./Resizer";
import { openProjectMenu, ProjectStyleMenu } from "./StylePicker";
import { StyleSlot } from "./StyleSlot";
import { Icon, IconButton, Menu, MenuItem, MenuLabel } from "./ui";
import { UpdateButton } from "./Updates";
import { Usage } from "./Usage";

const SHOWN = 6;

interface RowProps {
  chat: ConversationMeta;
  /** For a list that says itself which account its chats are on. */
  sorted?: boolean;
}

/** A chat, and its lanes below it. */
const ChatRow = ({ chat, sorted }: RowProps) => (
  <>
    <OneRow chat={chat} sorted={sorted} />
    <LaneRows chat={chat} row={(lane) => <OneRow key={lane.id} chat={lane} sorted={sorted} lane />} />
  </>
);

function OneRow({ chat, sorted = false, lane = false }: RowProps & { lane?: boolean }) {
  const active = useApp((s) => s.activeId === chat.id);
  const look = useApp(useShallow((s) => chatLook(s, chat.id)));
  const running = useApp((s) => !!s.runs[chat.id]);
  const opening = useApp((s) => s.opening === chat.id);
  const link = useApp((s) => s.remoteLinks[chat.id]);
  const remote = useApp((s) => s.remote);
  const helpers = useApp((s) => (s.runs[chat.id] ? countHelpers(currentParts(s.open[chat.id]?.messages, s.runs[chat.id])) : 0));
  const icons = useLayout("chatIcons");
  const away = useApp((s) => inCloud(s, chat));
  const cloud = useApp((s) => s.cloud[chat.id]);
  const several = useApp((s) => s.settings.accounts.length > 0);
  /** The account it always works on, if it has one. */
  const own = useApp((s) => (several && chat.account !== null ? accountName(s.settings, chat.account) : null));
  const face = own && !sorted && <Avatar account={chat.account!} size={16} />;
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState<"Archive" | "Delete" | null>(null);
  const lanes = useContext(Lanes).get(chat.id);
  /** Archiving would end something. Lanes in the cloud stay as they are. */
  const busy = useApp((s) => [chat, ...((!away && lanes) || [])].some(({ id }) => {
    const { jobs = [], schedules = [], asleep } = s.background[id] ?? {};
    return !!s.runs[id] || s.cloud[id]?.status === "working" || (!asleep && jobs.length + schedules.length > 0);
  }));
  const archived = chat.archivedAt !== null;

  if (editing) {
    const finish = (value: string) => {
      setEditing(false);
      if (value.trim() && value.trim() !== chat.title) renameChat(chat.id, value.trim());
    };
    return (
      <input
        autoFocus
        aria-label="Chat name"
        defaultValue={chat.title}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => finish(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setEditing(false);
        }}
        className="h-11 w-full rounded-xl bg-bg px-3 outline-none ring-2 ring-accent"
      />
    );
  }
  if (confirming) {
    return (
      <div className="flex min-h-11 items-center gap-1 rounded-xl bg-fg/10 pr-1.5 pl-3">
        <span className="flex-1 truncate">{confirming === "Archive" ? "Stop its work?" : "Delete this chat?"}</span>
        <button
          type="button"
          autoFocus
          onClick={() => {
            setConfirming(null);
            if (confirming === "Archive") archiveChat(chat.id, true);
            else deleteChat(chat.id);
          }}
          className={`h-6 rounded-md px-2 hover:bg-line ${confirming === "Delete" ? "text-danger" : ""}`}
        >
          {confirming}
        </button>
        <button type="button" onClick={() => setConfirming(null)} className="h-6 rounded-md px-2 text-muted hover:bg-line">Keep</button>
      </div>
    );
  }
  return (
    <div data-part="chat" data-on={active || undefined} data-running={running || undefined} className={`group relative flex items-center rounded-xl pr-2 transition-colors ${active ? "bg-fg/10" : "hover:bg-fg/6"}`}>
      <button
        type="button"
        title={[chat.title, [cloud?.repository, cloud?.branch].filter(Boolean).join(" · "), archived && chat.cwd, own && `Always on ${own}`, look.text].filter(Boolean).join("\n")}
        aria-current={active}
        onClick={() => openChat(chat.id)}
        onDoubleClick={() => setEditing(true)}
        className={`flex min-w-0 flex-1 items-center rounded-xl pl-1.5 text-left ${lane ? "h-9 gap-2" : "h-11 gap-2.5"}`}
      >
        {icons === "clank" && (
          <span className="relative shrink-0">
            <Mascot form={look.form} size={lane ? 26 : 34} tint={chatTint(chat)} still={!running} />
            {face && <span className="absolute -right-1 -bottom-0.5 rounded-full border-2 border-sidebar">{face}</span>}
          </span>
        )}
        {icons !== "clank" && face}
        {icons === "dot" && look.text && <span className={`ml-1 size-1.5 shrink-0 rounded-full bg-accent ${running ? "working-dot" : ""}`} />}
        <span data-part="chat-title" className={`truncate ${icons === "clank" ? "" : "first:pl-1"} ${active || look.text ? "font-semibold text-fg" : "text-muted"}`}>{chat.title}</span>
        <span className="sr-only">{[own && `Always on ${own}`, look.text].filter(Boolean).join(", ")}</span>
        {cloud?.repository && look.form !== "padlock" && <span className="ml-auto max-w-20 shrink-0 truncate text-xs text-faint group-hover:opacity-0">{cloud.repository}</span>}
        {opening && <span aria-label="Opening" className="working-dot ml-auto size-1.5 shrink-0 rounded-full bg-accent" />}
      </button>
      <JobsMark id={chat.id} />
      {look.form === "padlock" && <span className="ml-1.5 shrink-0 rounded-lg bg-accent px-2 py-0.5 text-xs font-bold text-accent-ink">Needs you</span>}
      {helpers > 0 && (
        <button
          type="button"
          title={`${helpers} helper${helpers === 1 ? "" : "s"} working`}
          onClick={() => openChat(chat.id).then(() => openHelper(null))}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1 text-[0.8125rem] font-semibold text-fg tabular-nums"
        >
          <ClankFace tint={chatTint(chat)} size={17} />
          {helpers}
        </button>
      )}
      <Menu
        label={`Options for ${chat.title}`}
        width={several ? "w-60" : "w-52"}
        place="bottom span-right"
        triggerClass="touch-show absolute inset-y-0 right-1.5 my-auto grid size-7 place-items-center rounded-lg bg-hover text-muted opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
        trigger={<Icon of={Ellipsis} size={15} />}
      >
        {archived && <MenuItem icon={ArchiveRestore} name="Unarchive" onSelect={() => archiveChat(chat.id, false)} />}
        {!remote && !away && !archived && (
          <MenuItem
            icon={Smartphone}
            name={link ? "Remove from Claude app" : "Control from phone"}
            onSelect={() => setRemoteControl(chat.id, !link)}
          />
        )}
        {!away && !lane && !archived && <MenuItem icon={Split} name="New lane" onSelect={() => newLane(chat)} />}
        {!archived && <MenuItem icon={chat.pinned ? PinOff : Pin} name={chat.pinned ? "Unpin" : "Pin"} onSelect={() => pinChat(chat.id, !chat.pinned)} />}
        <MenuItem icon={SlidersHorizontal} name="Session settings" onSelect={() => openSessionSettings(chat.id)} />
        <MenuItem icon={Pencil} name="Rename" onSelect={() => setEditing(true)} />
        {!archived && <MenuItem icon={Archive} name="Archive" onSelect={() => (busy ? setConfirming("Archive") : archiveChat(chat.id, true))} />}
        {!away && <MenuItem icon={Trash2} name="Delete" danger onSelect={() => setConfirming("Delete")} />}
        {several && <MenuLabel>Account</MenuLabel>}
        {several && !away && <AccountItems account={chat.account} onPick={(account) => changeOptions(chat.id, { account })} />}
        {several && away && <p className="px-2.5 pb-1.5 text-[0.8125rem] text-muted">Always {own}. A cloud session stays on the account it was made with.</p>}
      </Menu>
    </div>
  );
}

export function Project({ cwd, chats }: { cwd: string; chats: ConversationMeta[] }) {
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const lanes = useContext(Lanes);
  const busy = useApp((s) => chats.some((c) => s.runs[c.id] || lanes.get(c.id)?.some((lane) => s.runs[lane.id])));
  // Chats that make styles go together, and have no use for a style or a new chat of their own.
  const making = !!stylesFolder(`${cwd}\\`);
  const name = making ? "My styles" : cwd ? fileName(cwd) : "No folder";
  return (
    <section style={{ "--c": projectColor(cwd || null) ?? undefined } as object} data-part="project" className="project mb-2 rounded-[1.25rem] p-1.5">
      <div className="group relative flex min-h-8 items-center" onContextMenu={openProjectMenu}>
        <button
          type="button"
          data-part="project-name"
          title={cwd || "Chats without a folder"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="project-name flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-left text-[0.8125rem]"
        >
          <span className="truncate font-bold">{name}</span>
          {!open && <Icon of={ChevronRight} size={13} />}
          {!open && busy && <span className="working-dot ml-1 size-1.5 rounded-full bg-accent" />}
        </button>
        {!making && (
          <button
            type="button"
            aria-label={`New chat in ${name}`}
            title={`New chat in ${name}`}
            onClick={() => newChat(cwd || null)}
            className="project-name grid size-8 place-items-center rounded-lg hover:bg-fg/10"
          >
            <Icon of={Plus} size={16} />
          </button>
        )}
        {cwd && !making && <ProjectStyleMenu cwd={cwd} name={name} />}
      </div>
      {open && (all ? chats : chats.slice(0, SHOWN)).map((chat) => <ChatRow key={chat.id} chat={chat} />)}
      {open && chats.length > SHOWN && (
        <button type="button" onClick={() => setAll(!all)} className="h-7 rounded-lg px-2.5 text-xs text-faint hover:text-fg">
          {all ? "Show fewer" : `Show ${chats.length - SHOWN} more`}
        </button>
      )}
    </section>
  );
}

/** Pinned chats stay at the top, whatever folder they work in. */
function Pinned({ chats }: { chats: ConversationMeta[] }) {
  const [open, setOpen] = useState(true);
  if (!chats.length) return null;
  return (
    <section data-part="project" className="project mb-2 rounded-[1.25rem] p-1.5">
      <button
        type="button"
        data-part="project-name"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="project-name flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-[0.8125rem]"
      >
        <Icon of={Pin} size={13} />
        <span className="truncate font-bold">Pinned</span>
        {!open && <Icon of={ChevronRight} size={13} />}
      </button>
      {open && chats.map((chat) => <ChatRow key={chat.id} chat={chat} />)}
    </section>
  );
}

export function Projects() {
  const all = useApp((s) => s.chats);
  const providers = useApp((s) => s.providers);
  const [pinned, chats, cloud, lanes, archived] = useMemo(() => {
    const { mains, lanes } = sortLanes(all.filter((c) => !c.archivedAt));
    const { pinned = [], here = [], cloud = [] } = Object.groupBy(mains, (c) => (c.pinned ? "pinned" : inCloud({ providers }, c) ? "cloud" : "here"));
    return [pinned, here, cloud, lanes, all.filter((c) => c.archivedAt)];
  }, [all, providers]);
  const inTheCloud = (others: boolean) => <CloudGroups chats={cloud} others={others} row={(chat) => <ChatRow key={chat.id} chat={chat} sorted />} />;
  const putAway = <ArchivedChats chats={archived} row={(chat) => <ChatRow key={chat.id} chat={chat} />} />;
  // Chats arrive newest first, so projects come out in order of recent use too.
  const projects = useMemo(() => Map.groupBy(chats, (c) => stylesFolder(c.cwd) ?? projectFolder(c.cwd) ?? ""), [chats]);
  if (useLayout("chats") === "recent") {
    return (
      <Lanes value={lanes}>
      <Pinned chats={pinned} />
      {inTheCloud(false)}
      <section data-part="project">
        {chats.length > 0 && <h2 data-part="project-name" className="px-2.5 pt-2 pb-1 text-xs font-medium text-faint">Recent</h2>}
        {chats.map((chat) => (
          <ChatRow key={chat.id} chat={chat} />
        ))}
      </section>
      {inTheCloud(true)}
      {putAway}
      </Lanes>
    );
  }
  return (
    <Lanes value={lanes}>
      <Pinned chats={pinned} />
      {inTheCloud(false)}
      {[...projects].map(([cwd, group]) => <Project key={cwd} cwd={cwd} chats={group} />)}
      {inTheCloud(true)}
      {putAway}
    </Lanes>
  );
}

export function Sidebar() {
  const remote = useApp((s) => s.remote);
  const empty = useApp((s) => !s.chats.length);
  const side = useLayout("sidebarSide");
  const rail = useLayout("sidebar") === "rail";
  return (
    <aside data-part="sidebar" className="relative flex w-[var(--own-sidebar,var(--sidebar-width,18rem))] shrink-0 flex-col bg-sidebar">
      {!rail && <Resizer panel="sidebar" edge={side === "right" ? "left" : "right"} />}
      <div data-tauri-drag-region data-part="sidebar-top" className="flex h-11 shrink-0 items-center gap-1 px-2">
        <IconButton icon={PanelLeft} label="Hide sidebar (Ctrl+B)" onClick={() => useApp.setState({ sidebar: false })} />
        <button type="button" data-part="home-button" onClick={goHome} title="Home" className="rounded-lg px-1.5 text-base font-bold tracking-[-0.01em]">ClankerGUI</button>
      </div>
      <div className="px-2 pt-1 pb-2">
        <button
          type="button"
          data-part="new-chat"
          title="New chat (Ctrl+N)"
          onClick={() => newChat()}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105"
        >
          <Icon of={Plus} size={17} />
          New chat
        </button>
      </div>
      <StyleSlot name="sidebar-top" />
      <nav aria-label="Chats" data-part="chats" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <Projects />
        {empty && <p className="px-2.5 pt-2 text-xs text-faint">Your chats will show up here, grouped by project folder.</p>}
      </nav>
      <StyleSlot name="sidebar-bottom" />
      {!remote && <UpdateButton />}
      <div data-part="sidebar-bottom" className="flex items-center gap-1 p-2">
        <AccountMenu />
        <Usage />
        <OvernightButton />
        <IconButton icon={Settings} label="Settings (Ctrl+,)" onClick={() => useApp.setState({ settingsOpen: true })} />
      </div>
    </aside>
  );
}
