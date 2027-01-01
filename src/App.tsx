import { ChevronLeft, PanelLeft, PanelRight, SlidersHorizontal, X } from "lucide-react";
import { type MouseEvent as Tap, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Chat } from "./components/Chat";
import { MainChat } from "./components/Lanes";
import { LinkBanner } from "./components/LinkBanner";
import { Mascot } from "./components/Mascot";
import { OvernightBar } from "./components/OvernightBar";
import { PairScreen } from "./components/PairScreen";
import { ModelPicker } from "./components/Pickers";
import { SessionSettings } from "./components/SessionSettings";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { SidePanel } from "./components/SidePanel";
import { StyledApp, StyleScope, StyleSlot } from "./components/StyleSlot";
import { IconButton } from "./components/ui";
import { WindowControls } from "./components/WindowControls";
import { ZoomNote } from "./components/Zoom";
import { closeNight, useNight } from "./lib/overnight";
import { onPaste } from "./lib/paste";
import { activeChat, attach, goHome, newChat, openSessionSettings, start, useApp } from "./lib/store";
import { zoomKey } from "./lib/zoom";
import { useLayout } from "./styles/runtime";

// Settled by where the page was loaded, so it never changes.
const { remote } = useApp.getState();

const toggleSidebar = () => useApp.setState((s) => ({ sidebar: !s.sidebar }));
const togglePanel = () => useApp.setState((s) => ({ panel: s.panel ? null : "preview" }));

const SHORTCUTS: Record<string, () => void> = {
  n: () => newChat(),
  b: toggleSidebar,
  j: togglePanel,
  ",": () => useApp.setState({ settingsOpen: true }),
};

function onKeyDown(event: KeyboardEvent) {
  if (zoomKey(event)) return event.preventDefault();
  const run = event.ctrlKey && !event.altKey && !event.shiftKey ? SHORTCUTS[event.key.toLowerCase()] : undefined;
  // Reloading the page would drop messages that are still being written.
  const reload = import.meta.env.PROD && (event.key === "F5" || (event.ctrlKey && event.key.toLowerCase() === "r"));
  if (run || reload) event.preventDefault();
  run?.();
}

function onContextMenu(event: MouseEvent) {
  const editable = (event.target as Element).closest("input, textarea");
  if (import.meta.env.PROD && !editable && !getSelection()?.toString()) event.preventDefault();
}

/** Shortcuts and dropped files, which only the desktop window has. */
function useDesktop() {
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    if (remote) return;
    addEventListener("keydown", onKeyDown);
    addEventListener("contextmenu", onContextMenu);
    const stop = import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        setDropping(payload.type === "enter" || payload.type === "over");
        if (payload.type === "drop") attach(payload.paths);
      }),
    );
    return () => {
      removeEventListener("keydown", onKeyDown);
      removeEventListener("contextmenu", onContextMenu);
      stop.then((off) => off());
    };
  }, []);
  return dropping;
}

/** Fits the app to a phone's keyboard and status bar. */
function useBrowserPage() {
  useEffect(() => {
    if (!remote) return;
    const view = visualViewport!;
    const root = document.getElementById("root")!;
    // iOS lays the keyboard over the page instead of shrinking it.
    const fit = () => {
      if (view.scale > 1.01) return;
      root.style.height = `${view.height}px`;
      root.style.translate = view.offsetTop ? `0 ${view.offsetTop}px` : "";
    };
    const tint = () => {
      const bar = document.querySelector<HTMLMetaElement>("meta[name=theme-color]")!;
      bar.content = getComputedStyle(document.body).backgroundColor;
    };
    fit();
    tint();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    addEventListener("themechange", tint);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      removeEventListener("themechange", tint);
    };
  }, []);
}

const narrow = matchMedia("(width < 48rem)");
const onWidthChange = (notify: () => void) => {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
};
const isPhone = () => remote || narrow.matches;

/** Wide windows start with the sidebar open, phones with the chat in view. */
const arrange = () => useApp.setState({ sidebar: !isPhone() });
arrange();
onWidthChange(arrange);
useApp.subscribe((s, old) => {
  if (s.link === "unpaired" && s.link !== old.link) return arrange();
  const moved = s.activeId !== old.activeId || s.fresh !== old.fresh;
  const opened = (s.panel && !old.panel) || (s.settingsOpen && !old.settingsOpen) || (s.sessionSettings && !old.sessionSettings);
  if (s.sidebar && (moved || opened) && isPhone()) useApp.setState({ sidebar: false });
});

// The Android app opens the page again at another address when the network changes, and reads here where it was.
if (remote) {
  useApp.subscribe((s, old) => {
    if (s.activeId !== old.activeId) history.replaceState(history.state, "", s.activeId ? `#at=${encodeURIComponent(s.activeId)}` : location.pathname);
  });
}

const hideSidebar = () => useApp.setState({ sidebar: false });
const hidePanel = () => useApp.setState({ panel: null });

const depth = () => Number(history.state) || 0;

/** Gives the phone's back button something to undo: whatever covers the chat, then the chat itself. */
function useBackButton(steps: number) {
  useEffect(() => {
    while (depth() < steps) history.pushState(depth() + 1, "");
    // Going from the drawer to the side panel closes one just before the other opens.
    const timer = setTimeout(() => depth() > steps && history.go(steps - depth()), 100);
    const onPop = () => {
      if (depth() >= steps) return;
      const { sidebar, panel, settingsOpen, sessionSettings } = useApp.getState();
      if (!sidebar && !panel && !settingsOpen && !sessionSettings && !useNight.getState().open) return goHome();
      useApp.setState({ sidebar: false, panel: null, settingsOpen: false, sessionSettings: null });
      closeNight();
    };
    addEventListener("popstate", onPop);
    return () => {
      clearTimeout(timer);
      removeEventListener("popstate", onPop);
    };
  }, [steps]);
}

/** On phones the sidebar and side panel lie over the chat. */
function Cover({ open, hide, className, children }: { open: boolean; hide: () => void; className: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current!.showModal();
    else dialog.current!.close();
  }, [open]);
  const onClick = (event: Tap<HTMLDialogElement>) => {
    const target = event.target as Element;
    // Picking the chat that is already open changes nothing else, so it has to be caught here.
    if (target === event.currentTarget || target.closest("[aria-current=true]")) hide();
  };
  return (
    <dialog ref={dialog} onClose={hide} onClick={onClick} className={`safe-area ${className}`}>
      <StyleScope>{children}</StyleScope>
    </dialog>
  );
}

export default function App() {
  const ready = useApp((s) => s.ready);
  const unpaired = useApp((s) => s.link === "unpaired");
  const sidebar = useApp((s) => s.sidebar);
  const panel = useApp((s) => s.panel);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const sessionSettings = useApp((s) => s.sessionSettings);
  const activeId = useApp((s) => s.activeId);
  const problem = useApp((s) => s.problem);
  const title = useApp((s) => activeChat(s)?.title);
  // Home has its own heading, and lists the chats itself on a phone.
  const home = useApp((s) => !s.activeId && s.screen === "home");
  // The setup screen has its own heading too, with a way back.
  const settingUp = useApp((s) => !s.activeId && s.screen === "setup");
  const phone = useSyncExternalStore(onWidthChange, isPhone);
  const dropping = useDesktop();
  const modelInHeader = useLayout("modelPicker") === "header";
  useBrowserPage();
  const night = useNight((s) => s.open);
  useBackButton(phone ? Number(!home) + Number(sidebar || !!panel || !!settingsOpen || !!sessionSettings || night) : 0);

  useEffect(() => {
    if (!useApp.getState().ready) start();
    addEventListener("paste", onPaste);
    return () => removeEventListener("paste", onPaste);
  }, []);

  if (unpaired) return <PairScreen />;
  return (
    <StyledApp>
      {phone ? (
        <Cover open={sidebar} hide={hideSidebar} className="drawer">
          <Sidebar />
        </Cover>
      ) : (
        sidebar && <Sidebar />
      )}
      <main className="flex min-w-0 flex-1 flex-col md:min-w-80">
        <header data-tauri-drag-region data-part="header" className={`shrink-0 items-center gap-1 pl-2 ${settingUp && remote ? "hidden" : "flex"} ${phone ? "h-12" : "h-11"} ${remote ? "pr-2" : ""}`}>
          {phone && !home && <IconButton icon={ChevronLeft} label="Home" onClick={goHome} />}
          {(phone || !sidebar) && <IconButton icon={PanelLeft} label="Show sidebar (Ctrl+B)" onClick={toggleSidebar} />}
          {modelInHeader && <ModelPicker header />}
          <MainChat />
          <span data-part="title" className="pointer-events-none min-w-0 flex-1 truncate pl-2 font-semibold">{title}</span>
          <StyleSlot name="header" />
          {activeId && <IconButton icon={SlidersHorizontal} label="Session settings" onClick={() => openSessionSettings(activeId)} />}
          {(phone || !panel) && (
            <>
              {(activeId || !remote) && <IconButton icon={PanelRight} label="Show side panel (Ctrl+J)" onClick={togglePanel} />}
              <WindowControls />
            </>
          )}
        </header>
        <LinkBanner />
        <OvernightBar />
        {problem && (
          <div role="alert" className="mx-6 mb-2 flex items-center gap-2 rounded-2xl bg-surface py-1 pr-1 pl-3.5">
            <span className="selectable min-w-0 flex-1 text-danger">{problem}</span>
            <IconButton icon={X} label="Dismiss" onClick={() => useApp.setState({ problem: null })} />
          </div>
        )}
        {ready && <Chat />}
        <StyleSlot name="corner" />
      </main>
      {phone ? (
        <Cover open={!!panel} hide={hidePanel} className="sheet">
          {panel && <SidePanel tab={panel} />}
        </Cover>
      ) : (
        panel && <SidePanel tab={panel} />
      )}
      <ZoomNote />
      {settingsOpen && <SettingsDialog />}
      {sessionSettings && <SessionSettings key={sessionSettings} id={sessionSettings} />}
      {dropping && (
        <div className="absolute inset-0 z-30 grid place-items-center bg-bg/85">
          <div className="flex flex-col items-center gap-3 text-base">
            <Mascot form="camera" size={120} />
            Drop to attach
          </div>
        </div>
      )}
    </StyledApp>
  );
}
