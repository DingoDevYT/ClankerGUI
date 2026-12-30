import { ChevronDown, ChevronRight, Code, Eye, PanelRight, RotateCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { type Artifact, canPreview, findArtifacts, findChanges } from "../lib/conversation";
import { activeChat, openArtifact, type PanelTab, type RawLine, useApp } from "../lib/store";
import { relativePath } from "../lib/tools";
import type { FileChange, Message } from "../lib/types";
import { useStyles } from "../styles/runtime";
import { Counts, DiffLines } from "./Diff";
import { HelpersPanel } from "./HelpersPanel";
import { JobsPanel } from "./Jobs";
import { Markdown } from "./Markdown";
import { Resizer } from "./Resizer";
import { AddonFrame } from "./StyleSlot";
import { CopyButton, Icon, IconButton, Menu, MenuItem } from "./ui";
import { WindowControls } from "./WindowControls";

const TABS: [PanelTab, string][] = [
  ["preview", "Preview"],
  ["changes", "Changes"],
  ["helpers", "Helpers"],
  ["jobs", "Jobs"],
  ["raw", "Raw"],
];
const NO_MESSAGES: Message[] = [];
const NO_LINES: RawLine[] = [];

const Empty = ({ children }: { children: string }) => (
  <p className="m-auto max-w-64 px-4 pb-16 text-center text-muted">{children}</p>
);

const svgPage = (svg: string) =>
  `<!doctype html><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fff}svg{max-width:95vw;max-height:95vh}</style>${svg}`;

function ArtifactView({ artifact }: { artifact: Artifact }) {
  const [code, setCode] = useState(artifact.code);
  const [error, setError] = useState("");
  const [showCode, setShowCode] = useState(!canPreview(artifact.language));
  const [version, setVersion] = useState(0);
  const [address, setAddress] = useState("");

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const text = artifact.path ? await api.readTextFile(artifact.path) : artifact.code!;
        const page = canPreview(artifact.language) && (await api.setPreview(artifact.language === "svg" ? svgPage(text) : text));
        if (!current) return;
        if (page) setAddress(page);
        setCode(text);
        setError("");
      } catch (e) {
        if (current) setError(String(e));
      }
    })();
    return () => {
      current = false;
    };
  }, [artifact, version]);

  if (error) return <Empty>{`Could not open ${artifact.title}. ${error}`}</Empty>;
  return (
    <>
      <div className="absolute top-0 right-2 flex h-9 items-center gap-0.5">
        {code !== null && <CopyButton text={() => code} />}
        {canPreview(artifact.language) && (
          <>
            <IconButton icon={RotateCw} label="Reload" onClick={() => setVersion(version + 1)} />
            <IconButton icon={showCode ? Eye : Code} label={showCode ? "Show the page" : "Show the code"} onClick={() => setShowCode(!showCode)} />
          </>
        )}
      </div>
      {showCode
        ? code !== null && (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              <Markdown text={`\`\`\`\`\`\`${artifact.language}\n${code}\n\`\`\`\`\`\``} />
            </div>
          )
        : address && (
            <iframe
              key={address}
              title={artifact.title}
              sandbox="allow-scripts"
              src={address}
              className="mx-3 mb-3 min-h-0 flex-1 rounded-xl border border-line bg-white"
            />
          )}
    </>
  );
}

function Preview({ messages }: { messages: Message[] }) {
  const artifacts = useMemo(() => findArtifacts(messages), [messages]);
  const wanted = useApp((s) => s.artifactId);
  const artifact = artifacts.find((a) => a.id === wanted) ?? artifacts.findLast((a) => canPreview(a.language)) ?? artifacts.at(-1);
  // A finished block keeps its text, so later streaming must not reload the page being previewed.
  const steady = useMemo(() => artifact, [artifact?.id, artifact?.code, artifact?.path && messages.length]);
  if (!steady) return <Empty>Pages, drawings and code Claude writes in this chat open here.</Empty>;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center px-3">
        <Menu
          label="Choose what to show"
          place="bottom span-right"
          triggerClass="flex h-7 max-w-56 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] hover:bg-hover"
          trigger={
            <>
              <span className="truncate">{steady.title}</span>
              <Icon of={ChevronDown} size={13} className="text-faint" />
            </>
          }
        >
          {artifacts.toReversed().map((a) => (
            <MenuItem key={a.id} name={a.title} description={a.path} checked={a.id === steady.id} onSelect={() => openArtifact(a.id)} />
          ))}
        </Menu>
      </div>
      <ArtifactView key={steady.id} artifact={steady} />
    </div>
  );
}

function ChangeCard({ change, cwd }: { change: FileChange; cwd: string | null }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="shrink-0 overflow-hidden rounded-xl border border-line bg-bg">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={change.path} className="flex h-9 w-full items-center gap-2 px-3 text-left hover:bg-hover">
        <Icon of={ChevronRight} size={14} className={`text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{relativePath(change.path, cwd)}</span>
        {change.created && <span className="text-xs text-faint">New</span>}
        <Counts change={change} />
      </button>
      {open && <DiffLines change={change} />}
    </div>
  );
}

function Changes({ messages, cwd }: { messages: Message[]; cwd: string | null }) {
  const changes = useMemo(() => findChanges(messages), [messages]);
  if (!changes.length) return <Empty>Files Claude writes or edits in this chat show up here, line by line.</Empty>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pt-1 pb-3">
      {changes.map((change, i) => (
        <ChangeCard key={i} change={change} cwd={cwd} />
      ))}
    </div>
  );
}

function Raw({ chatId }: { chatId: string | null }) {
  const lines = useApp((s) => (chatId && s.raw[chatId]) || NO_LINES);
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  if (!lines.length) return <Empty>Everything the command-line tool prints appears here while it works. It is not kept after you close the app.</Empty>;
  return (
    <>
      <div className="flex h-9 shrink-0 items-center justify-between pr-2 pl-5 text-xs text-faint">
        {lines.length.toLocaleString()} lines
        <CopyButton text={() => lines.map((l) => l.line).join("\n")} />
      </div>
      <div
        ref={box}
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
        className="selectable mx-3 mb-3 min-h-0 flex-1 overflow-y-auto rounded-xl border border-line bg-bg px-3 py-2 font-mono text-[0.6875rem] leading-4"
      >
        {lines.map(({ id, stream, line }) => (
          <div key={id} className={`py-0.5 wrap-anywhere [content-visibility:auto] ${stream === "stderr" ? "text-danger" : "text-muted"}`}>
            {line.length > 1200 ? `${line.slice(0, 1200)}…` : line}
          </div>
        ))}
      </div>
    </>
  );
}

export function SidePanel({ tab }: { tab: PanelTab }) {
  const remote = useApp((s) => s.remote);
  const chat = useApp(activeChat);
  const messages = chat?.messages ?? NO_MESSAGES;
  const look = useStyles((s) => s.look);
  // An add-on that lives here has a tab of its own, named after its file.
  const addons = look.manifest.addons.filter((a) => a.slot === "panel");
  const addon = addons.find((a) => a.file === tab);
  return (
    <section
      data-part="panel"
      aria-label="Side panel"
      className="relative flex w-[var(--own-panel,clamp(29.5rem,42vw,46rem))] max-w-full min-w-72 animate-[slide-in_200ms_cubic-bezier(0.16,1,0.3,1)] flex-col border-l border-line bg-sidebar max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:shadow-float"
    >
      <Resizer panel="panel" edge="left" />
      <div data-tauri-drag-region data-part="panel-tabs" className="flex h-11 shrink-0 items-center pl-2">
        {[...TABS.filter(([id]) => id !== "raw" || !remote), ...addons.map((a) => [a.file as PanelTab, a.name] as const)].map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === tab}
            onClick={() => useApp.setState({ panel: id })}
            className={`h-7 shrink-0 rounded-lg px-2.5 text-[0.8125rem] transition-colors ${id === tab ? "bg-hover font-medium" : "text-muted hover:text-fg"}`}
          >
            {name}
          </button>
        ))}
        <span className="pointer-events-none flex-1" />
        <IconButton icon={PanelRight} label="Hide side panel (Ctrl+J)" onClick={() => useApp.setState({ panel: null })} />
        <WindowControls />
      </div>
      {tab === "preview" && <Preview messages={messages} />}
      {tab === "changes" && <Changes messages={messages} cwd={chat?.cwd ?? null} />}
      {tab === "helpers" && (chat ? <HelpersPanel key={chat.id} chat={chat} /> : <Empty>Open a chat to see its helpers.</Empty>)}
      {tab === "jobs" && (chat ? <JobsPanel chatId={chat.id} /> : <Empty>Open a chat to see what it has running.</Empty>)}
      {tab === "raw" && <Raw chatId={chat?.id ?? null} />}
      {addon && <AddonFrame key={addon.file} look={look} addon={addon} />}
    </section>
  );
}
