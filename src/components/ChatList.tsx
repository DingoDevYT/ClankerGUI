import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ChevronRight, Ellipsis, Folder as FolderIcon, FolderPlus, Pencil, Pin, PinOff, Plus, SlidersHorizontal, Smartphone, Split, Trash2 } from "lucide-react";
import { type PointerEvent, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { accountName } from "../lib/accounts";
import { inOrder, type Part, partOf } from "../lib/arrange";
import { chatLook, chatTint, countHelpers, currentParts, tintFor } from "../lib/crew";
import { holdStill, startDrag } from "../lib/drag";
import { sortLanes } from "../lib/lanes";
import {
  addFolder,
  archiveChat,
  changeFolder,
  changeOptions,
  deleteChat,
  inCloud,
  moveChat,
  moveFolder,
  newChatIn,
  newLane,
  nudgeChat,
  openChat,
  openHelper,
  openSessionSettings,
  pinChat,
  removeFolder,
  renameChat,
  setRemoteControl,
  useApp,
} from "../lib/store";
import type { ConversationMeta, Folder } from "../lib/types";
import { TINT_NAMES, tintColor } from "../mascot/engine";
import { useLayout } from "../styles/runtime";
import { AccountItems } from "./Accounts";
import { ArchivedChats } from "./Archive";
import { Avatar } from "./Avatar";
import { CloudGroups } from "./Cloud";
import { JobsMark } from "./Jobs";
import { LaneRows, Lanes } from "./Lanes";
import { ClankFace, Mascot } from "./Mascot";
import { Icon, IconButton, Menu, MenuItem, MenuLabel } from "./ui";

/** How many chats without a folder show at first, and how many more each time. */
const PAGE = 25;

function dragChat(event: PointerEvent<HTMLElement>, { id, title }: ConversationMeta, own: Part, away: boolean) {
  startDrag(event, {
    title,
    over: ({ drop, id: other, into }, low) => {
      // What runs on this PC cannot go among what runs in the cloud, or the other way round, other than in a folder.
      if (other === id || into === (away ? "chats" : "cloud")) return null;
      if (drop === "chat") return low ? "after" : "before";
      return into === own ? null : "into";
    },
    drop: ({ id: other, into }, where) => moveChat(id, into!, where === "into" ? undefined : other, where === "after"),
  });
}

function dragFolder(event: PointerEvent<HTMLElement>, { id, name }: Folder) {
  startDrag(event, {
    title: name,
    over: ({ drop, id: other }, low) => (drop !== "folder" ? undefined : other === id ? null : low ? "after" : "before"),
    drop: ({ id: other }, where) => moveFolder(id, other!, where === "after"),
  });
}

interface RowProps {
  chat: ConversationMeta;
  /** For a list that says itself which account its chats are on. */
  sorted?: boolean;
  /** The part of the list it can be moved in, and out of. Lanes stay with their main chat, and archived chats where they are. */
  part?: Part;
}

/** A chat, and its lanes below it. */
const ChatRow = ({ chat, sorted, part }: RowProps) => (
  <>
    <OneRow chat={chat} sorted={sorted} part={part} />
    <LaneRows chat={chat} row={(lane) => <OneRow key={lane.id} chat={lane} sorted={sorted} lane />} />
  </>
);

function OneRow({ chat, sorted = false, lane = false, part }: RowProps & { lane?: boolean }) {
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
  const folders = useApp((s) => s.arrangement.folders);
  const folder = useApp((s) => s.arrangement.places[chat.id]);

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
    <div
      data-part="chat"
      data-on={active || undefined}
      data-running={running || undefined}
      {...(part && { "data-drop": "chat", "data-id": chat.id, "data-into": part })}
      onPointerDown={part ? (event) => dragChat(event, chat, part, away) : undefined}
      className={`group relative flex items-center rounded-xl pr-2 transition-colors ${active ? "bg-fg/10" : "hover:bg-fg/6"}`}
    >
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
        {part && <MenuItem icon={ArrowUp} name="Move up" onSelect={() => nudgeChat(chat.id, -1)} />}
        {part && <MenuItem icon={ArrowDown} name="Move down" onSelect={() => nudgeChat(chat.id, 1)} />}
        <MenuItem icon={SlidersHorizontal} name="Session settings" onSelect={() => openSessionSettings(chat.id)} />
        <MenuItem icon={Pencil} name="Rename" onSelect={() => setEditing(true)} />
        {!archived && <MenuItem icon={Archive} name="Archive" onSelect={() => (busy ? setConfirming("Archive") : archiveChat(chat.id, true))} />}
        {!away && <MenuItem icon={Trash2} name="Delete" danger onSelect={() => setConfirming("Delete")} />}
        {part && (
          <>
            <MenuLabel>Folder</MenuLabel>
            {folders.map(({ id, name }) => (
              <MenuItem key={id} icon={FolderIcon} name={name} checked={id === folder} onSelect={() => moveChat(chat.id, id === folder ? (away ? "cloud" : "chats") : id)} />
            ))}
            <MenuItem icon={FolderPlus} name="New folder" onSelect={() => addFolder(chat.id)} />
          </>
        )}
        {several && <MenuLabel>Account</MenuLabel>}
        {several && !away && <AccountItems account={chat.account} onPick={(account) => changeOptions(chat.id, { account })} />}
        {several && away && <p className="px-2.5 pb-1.5 text-[0.8125rem] text-muted">Always {own}. A cloud session stays on the account it was made with.</p>}
      </Menu>
    </div>
  );
}

const FOLDED = "folded";
const foldedParts = () => new Set<string>(JSON.parse(localStorage.getItem(FOLDED) ?? "[]"));

/** Whether a part of the list is folded away, which each device keeps for itself. */
function useFolded(part: Part) {
  const [folded, setFolded] = useState(() => foldedParts().has(part));
  const toggle = () => {
    const all = foldedParts();
    if (folded) all.delete(part);
    else all.add(part);
    localStorage.setItem(FOLDED, JSON.stringify([...all]));
    setFolded(!folded);
  };
  return [folded, toggle] as const;
}

interface ListPartProps {
  part: Part;
  name: string;
  icon?: typeof Pin;
  chats: ConversationMeta[];
  /** Shows this many at first. */
  page?: number;
  /** Stands in for the name while it is being changed. */
  field?: ReactNode;
  /** Buttons after the name. */
  children?: ReactNode;
  /** For a folder, which can be moved and has a colour. */
  folder?: Folder;
}

/** A folder, or one of the parts that are always there. */
function ListPart({ part, name, icon, chats, page = Infinity, field, children, folder }: ListPartProps) {
  const [folded, toggle] = useFolded(part);
  const [most, setMost] = useState(page);
  const lanes = useContext(Lanes);
  const busy = useApp((s) => folded && chats.some((c) => s.runs[c.id] || lanes.get(c.id)?.some((lane) => s.runs[lane.id])));
  return (
    <section
      style={folder && ({ "--c": tintColor(folder.tint ?? tintFor(folder.id)) } as object)}
      data-part="project"
      data-drop={folder ? "folder" : "part"}
      data-id={folder?.id}
      data-into={part}
      className="project relative mb-2 rounded-[1.25rem] p-1.5"
    >
      <div
        onPointerDown={folder && !field ? (event) => dragFolder(event, folder) : undefined}
        onContextMenu={folder && openMenu}
        className="group relative flex min-h-8 items-center rounded-lg"
      >
        {field ?? (
          <button
            type="button"
            data-part="project-name"
            aria-expanded={!folded}
            onClick={toggle}
            className="project-name flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-left text-[0.8125rem]"
          >
            {icon && <Icon of={icon} size={13} />}
            <span className="truncate font-bold">{name}</span>
            {folded && <span className="text-faint tabular-nums">{chats.length}</span>}
            {folded && <Icon of={ChevronRight} size={13} />}
            {busy && <span className="working-dot size-1.5 rounded-full bg-accent" />}
          </button>
        )}
        {children}
      </div>
      {!folded && chats.slice(0, most).map((chat) => <ChatRow key={chat.id} chat={chat} part={part} />)}
      {!folded && folder && !chats.length && <p className="px-2 pb-1.5 text-xs text-faint">Nothing in here yet. Drag a chat onto it.</p>}
      {!folded && chats.length > page && (
        <button type="button" onClick={() => setMost(most < chats.length ? most + page : page)} className="h-7 rounded-lg px-2.5 text-xs text-faint hover:text-fg">
          {most < chats.length ? `Show ${Math.min(page, chats.length - most)} more` : "Show fewer"}
        </button>
      )}
    </section>
  );
}

/** With a right click anywhere on a folder's name. */
function openMenu(event: React.MouseEvent<HTMLElement>) {
  event.preventDefault();
  event.currentTarget.querySelector<HTMLElement>("[popover]")?.showPopover();
}

function FolderPart({ folder, chats }: { folder: Folder; chats: ConversationMeta[] }) {
  const { id, name } = folder;
  const folders = useApp((s) => s.arrangement.folders);
  const naming = useApp((s) => s.naming === id);
  const tint = folder.tint ?? tintFor(id);
  const at = folders.indexOf(folder);
  const finish = (value: string) => {
    useApp.setState({ naming: null });
    if (value.trim() && value.trim() !== name) changeFolder(id, { name: value.trim() });
  };
  const field = naming && (
    <input
      autoFocus
      aria-label="Folder name"
      defaultValue={name}
      maxLength={60}
      onFocus={(e) => {
        e.target.select();
        e.target.scrollIntoView({ block: "nearest" });
      }}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") useApp.setState({ naming: null });
      }}
      className="mb-1 h-9 min-w-0 flex-1 rounded-lg bg-bg px-2.5 font-bold outline-none ring-2 ring-accent"
    />
  );
  return (
    <ListPart part={id} name={name} chats={chats} folder={folder} field={field || undefined}>
      <Menu
        label={`Options for the folder ${name}`}
        width="w-56"
        place="bottom span-right"
        triggerClass="touch-show project-name absolute right-9 grid size-8 place-items-center rounded-lg opacity-0 hover:bg-fg/10 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
        trigger={<Icon of={Ellipsis} size={15} />}
      >
        <MenuItem icon={Pencil} name="Rename" onSelect={() => useApp.setState({ naming: id })} />
        {at > 0 && <MenuItem icon={ArrowUp} name="Move up" onSelect={() => moveFolder(id, folders[at - 1].id, false)} />}
        {at < folders.length - 1 && <MenuItem icon={ArrowDown} name="Move down" onSelect={() => moveFolder(id, folders[at + 1].id, true)} />}
        <MenuItem icon={Trash2} name="Delete folder" description={chats.length ? "Its chats go back to the list" : undefined} danger onSelect={() => removeFolder(id)} />
        <MenuLabel>Colour</MenuLabel>
        <div role="radiogroup" aria-label="Colour" className="grid grid-cols-5 justify-items-center gap-2 px-2 pt-1 pb-2">
          {TINT_NAMES.map((color, i) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={i === tint}
              aria-label={color}
              title={color}
              onClick={() => changeFolder(id, { tint: i })}
              style={{ background: tintColor(i) }}
              className={`touch-small relative size-7 rounded-full !p-0 ${i === tint ? "outline-2 outline-offset-2 outline-fg" : ""}`}
            />
          ))}
        </div>
      </Menu>
      <button
        type="button"
        aria-label={`New chat in ${name}`}
        title={`New chat in ${name}`}
        onClick={() => newChatIn(id)}
        className="project-name grid size-8 place-items-center rounded-lg hover:bg-fg/10"
      >
        <Icon of={Plus} size={16} />
      </button>
    </ListPart>
  );
}

/** Every chat: pinned ones, the owner's folders, and the rest, in the order the owner put them. */
export function ChatList() {
  const all = useApp((s) => s.chats);
  const providers = useApp((s) => s.providers);
  const arrangement = useApp((s) => s.arrangement);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => holdStill(list.current!), []);
  const [parts, lanes, archived] = useMemo(() => {
    const { mains, lanes } = sortLanes(all.filter((c) => !c.archivedAt));
    const parts = Map.groupBy(inOrder(mains, arrangement.order), (c) => partOf(c, arrangement, inCloud({ providers }, c)));
    return [parts, lanes, all.filter((c) => c.archivedAt)];
  }, [all, providers, arrangement]);
  const inPart = (part: Part) => parts.get(part) ?? [];
  const inTheCloud = (others: boolean) => <CloudGroups chats={inPart("cloud")} others={others} row={(chat) => <ChatRow key={chat.id} chat={chat} sorted part="cloud" />} />;
  const pinned = inPart("pinned");
  return (
    <div ref={list}>
      <Lanes value={lanes}>
        {pinned.length > 0 && <ListPart part="pinned" name="Pinned" icon={Pin} chats={pinned} />}
        {arrangement.folders.map((folder) => <FolderPart key={folder.id} folder={folder} chats={inPart(folder.id)} />)}
        {inTheCloud(false)}
        <ListPart part="chats" name="Chats" chats={inPart("chats")} page={PAGE}>
          <IconButton icon={FolderPlus} label="New folder" onClick={() => addFolder()} />
        </ListPart>
        {inTheCloud(true)}
        <ArchivedChats chats={archived} row={(chat) => <ChatRow key={chat.id} chat={chat} />} />
      </Lanes>
    </div>
  );
}
