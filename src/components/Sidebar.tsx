import { FolderPlus, PanelLeft, Plus, Settings } from "lucide-react";
import { addFolder, goHome, newChat, useApp } from "../lib/store";
import { useLayout } from "../styles/runtime";
import { AccountMenu } from "./Accounts";
import { ChatList } from "./ChatList";
import { OvernightButton } from "./OvernightBar";
import { Resizer } from "./Resizer";
import { StyleSlot } from "./StyleSlot";
import { Icon, IconButton } from "./ui";
import { UpdateButton } from "./Updates";
import { Usage } from "./Usage";

export function Sidebar() {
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
      <div className="flex gap-1.5 px-2 pt-1 pb-2">
        <button
          type="button"
          data-part="new-chat"
          title="New chat (Ctrl+N)"
          onClick={() => newChat()}
          className="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105"
        >
          <Icon of={Plus} size={17} />
          New chat
        </button>
        <button
          type="button"
          data-part="new-folder"
          aria-label="New folder"
          title="New folder"
          onClick={() => addFolder()}
          className="grid size-11 shrink-0 place-items-center rounded-2xl bg-hover text-muted transition-[filter] hover:text-fg hover:brightness-105"
        >
          <Icon of={FolderPlus} size={17} />
        </button>
      </div>
      <StyleSlot name="sidebar-top" />
      <nav aria-label="Chats" data-part="chats" data-scrolls className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <ChatList />
        {empty && <p className="px-2.5 pt-2 text-xs text-faint">Your chats will show up here. Drag them to put them in order, or into folders of your own.</p>}
      </nav>
      <StyleSlot name="sidebar-bottom" />
      <UpdateButton className="px-2 pt-2" />
      <div data-part="sidebar-bottom" className="flex items-center gap-1 p-2">
        <AccountMenu />
        <Usage />
        <OvernightButton />
        <IconButton icon={Settings} label="Settings (Ctrl+,)" onClick={() => useApp.setState({ settingsOpen: true })} />
      </div>
    </aside>
  );
}
