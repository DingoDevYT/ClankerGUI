import { ChevronDown, ChevronsUpDown, Folder, FolderOpen, Gauge, Hand, ListChecks, type LucideIcon, MessageSquare, Moon, Pencil, ShieldCheck, ShieldOff, Zap } from "lucide-react";
import { fileName, recentFolders } from "../lib/conversation";
import { pickFolder, showFolder } from "../lib/platform";
import { activeCatalog, activeChat, chatOptions, setOptions, useApp } from "../lib/store";
import type { PaceId } from "../lib/types";
import { Icon, Menu, MenuItem, MenuLabel } from "./ui";

const CHIP = "flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-muted hover:bg-hover hover:text-fg";

const MODE_ICONS: Record<string, LucideIcon> = {
  manual: Hand,
  acceptEdits: Pencil,
  plan: ListChecks,
  auto: ShieldCheck,
  bypassPermissions: ShieldOff,
};

export function ModePicker() {
  const { provider, mode } = useApp(chatOptions);
  const modes = useApp((s) => s.providers.find((p) => p.id === provider)?.modes);
  const current = modes?.find((m) => m.id === mode);
  if (!modes?.length) return null;
  const risky = mode === "bypassPermissions";
  return (
    <Menu
      label="Permissions for this chat"
      triggerClass={`${CHIP} ${risky ? "text-danger" : ""}`}
      trigger={
        <>
          <Icon of={MODE_ICONS[mode] ?? Hand} size={14} />
          <span className="hidden truncate @md:inline">{current?.name ?? mode}</span>
        </>
      }
    >
      <MenuLabel>Permissions for this chat</MenuLabel>
      {modes.map((m) => (
        <MenuItem
          key={m.id}
          icon={MODE_ICONS[m.id]}
          name={m.name}
          description={m.description}
          checked={m.id === mode}
          danger={m.id === "bypassPermissions"}
          onSelect={() => setOptions({ mode: m.id })}
        />
      ))}
    </Menu>
  );
}

const PACES: { id: PaceId; icon: LucideIcon; name: string; description: string }[] = [
  { id: "blitz", icon: Zap, name: "Blitz", description: "Splits work across helpers, uses more of the PC" },
  { id: "balanced", icon: Gauge, name: "Balanced", description: "Steady, and leaves the PC room to breathe" },
  { id: "quiet", icon: Moon, name: "Quiet", description: "One thing at a time, for when you need the PC" },
];

export function PacePicker() {
  const { pace } = useApp(chatOptions);
  const current = PACES.find((p) => p.id === pace) ?? PACES[1];
  return (
    <Menu
      label="Pace for this chat"
      triggerClass={CHIP}
      trigger={
        <>
          <Icon of={current.icon} size={14} />
          <span className="hidden truncate @xl:inline">{current.name}</span>
        </>
      }
    >
      <MenuLabel>Pace for this chat</MenuLabel>
      {PACES.map((p) => (
        <MenuItem key={p.id} icon={p.icon} name={p.name} description={p.description} checked={p.id === pace} onSelect={() => setOptions({ pace: p.id })} />
      ))}
    </Menu>
  );
}

function useModelName() {
  const { model } = useApp(chatOptions);
  const models = useApp(activeCatalog)?.models;
  const name = models?.find((m) => m.id === model)?.name ?? (model === "default" ? "Default" : model);
  return name.replace(/ \(recommended\)$/, "");
}

export function ModelPicker({ sidebar = false, header = false }: { sidebar?: boolean; header?: boolean }) {
  const { provider, model } = useApp(chatOptions);
  const providers = useApp((s) => s.providers);
  const ready = useApp((s) => s.status?.ready);
  const models = useApp(activeCatalog)?.models;
  const providerName = providers.find((p) => p.id === provider)?.name ?? provider;
  const modelName = useModelName();
  return (
    <Menu
      label="Model and provider"
      place={header ? "bottom span-right" : sidebar ? "top span-right" : "top span-left"}
      triggerClass={sidebar ? "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left hover:bg-hover" : header ? "flex h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-base font-semibold hover:bg-hover" : CHIP}
      trigger={
        sidebar ? (
          <>
            <span className={`size-1.5 shrink-0 rounded-full ${ready ? "bg-ok" : ready === false ? "bg-danger" : "bg-faint"}`} />
            <span className="truncate">
              {providerName} <span className="text-faint">{modelName}</span>
            </span>
            <Icon of={ChevronsUpDown} size={14} className="ml-auto text-faint" />
          </>
        ) : (
          <span className="truncate">
            {!header && <span className="hidden @lg:inline">{providerName} · </span>}
            {modelName}
            {header && <ChevronDown size={15} className="ml-1 inline text-faint" aria-hidden />}
          </span>
        )
      }
    >
      {providers.map((p) =>
        p.available ? (
          <div key={p.id}>
            <MenuLabel>{p.name}</MenuLabel>
            {(p.id === provider && models ? models : [{ id: "default", name: "Default", description: "" }]).map((m) => (
              <MenuItem
                key={m.id}
                name={m.name}
                description={m.description}
                checked={p.id === provider && m.id === model}
                onSelect={() => setOptions({ provider: p.id, model: m.id })}
              />
            ))}
            <MenuLabel>Other providers</MenuLabel>
          </div>
        ) : (
          <MenuItem key={p.id} name={p.name} description="Needs an adapter" disabled onSelect={() => {}} />
        ),
      )}
    </Menu>
  );
}

export function FolderPicker() {
  const { cwd } = useApp(chatOptions);
  const started = useApp((s) => !!activeChat(s));
  const chats = useApp((s) => s.chats);
  const remote = useApp((s) => s.remote);
  const label = (
    <>
      <Icon of={cwd ? Folder : MessageSquare} size={14} />
      <span className="max-w-44 truncate">{cwd ? fileName(cwd) : "No folder"}</span>
    </>
  );
  // Its button could only open the folder on the PC.
  if (started && remote) return null;
  if (started) {
    return (
      <button
        type="button"
        disabled={!cwd}
        title={cwd ? `${cwd}\nClick to open. Start a new chat to use another folder.` : "This chat has no folder"}
        onClick={() => cwd && showFolder(cwd)}
        className={CHIP}
      >
        {label}
      </button>
    );
  }
  const recent = recentFolders(chats);
  return (
    <Menu label="Folder to work in" triggerClass={`${CHIP} min-w-8 shrink-[9999]`} trigger={label}>
      <MenuLabel>Folder to work in</MenuLabel>
      {recent.map((path) => (
        <MenuItem key={path} icon={Folder} name={fileName(path)} description={path} checked={path === cwd} onSelect={() => setOptions({ cwd: path })} />
      ))}
      {!remote && <MenuItem
        icon={FolderOpen}
        name="Choose a folder…"
        onSelect={async () => {
          const path = await pickFolder(cwd);
          if (path) setOptions({ cwd: path });
        }}
      />}
      <MenuItem icon={MessageSquare} name="No folder" description="Just chat, or work with attached files" checked={!cwd} onSelect={() => setOptions({ cwd: null })} />
    </Menu>
  );
}
