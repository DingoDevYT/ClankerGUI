import { ChevronDown, Folder, FolderOpen, Gauge, Hand, ListChecks, type LucideIcon, MessageSquare, Moon, Pencil, ShieldCheck, ShieldOff, Zap } from "lucide-react";
import { accountName, accountOf } from "../lib/accounts";
import { fileName, folderName, projectFolder, recentFolders } from "../lib/conversation";
import { pickFolder, showFolder } from "../lib/platform";
import { activeCatalog, activeChat, chatOptions, inCloud, setOptions, useApp } from "../lib/store";
import type { Choice, PaceId } from "../lib/types";
import { AccountItems } from "./Accounts";
import { Avatar } from "./Avatar";
import { ModelMenu, modelText } from "./ModelMenu";
import { Icon, Menu, MenuItem, MenuLabel } from "./ui";

const CHIP = "flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-muted hover:bg-hover hover:text-fg";

const MODE_ICONS: Record<string, LucideIcon> = {
  manual: Hand,
  acceptEdits: Pencil,
  plan: ListChecks,
  auto: ShieldCheck,
  bypassPermissions: ShieldOff,
};

/** What goes in a menu for choosing how much one chat asks. */
export function ModeItems({ modes, mode, onPick }: { modes: Choice[]; mode: string; onPick: (mode: string) => void }) {
  return modes.map((m) => (
    <MenuItem
      key={m.id}
      icon={MODE_ICONS[m.id]}
      name={m.name}
      description={m.description}
      checked={m.id === mode}
      danger={m.id === "bypassPermissions"}
      onSelect={() => onPick(m.id)}
    />
  ));
}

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
      <ModeItems modes={modes} mode={mode} onPick={(mode) => setOptions({ mode })} />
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

export function ModelPicker({ header = false }: { header?: boolean }) {
  const options = useApp(chatOptions);
  const { provider, model, effort } = options;
  const settings = useApp((s) => s.settings);
  const providers = useApp((s) => s.providers);
  const background = useApp((s) => (s.activeId ? s.background[s.activeId] : undefined));
  // With one account there is nothing to tell apart, so it says what answers instead of who pays.
  const several = settings.accounts.length > 0;
  const account = accountOf(settings, options, background);
  const through = several ? accountName(settings, account) : (providers.find((p) => p.id === provider)?.name ?? provider);
  const models = useApp(activeCatalog)?.models;
  const planned = providers.filter((p) => !p.available);
  if (inCloud({ providers }, options)) return null;
  return (
    <Menu
      label={several ? `Model and account for this chat, now on ${through}` : "Model and effort for this chat"}
      place={header ? "bottom span-right" : "top span-left"}
      triggerClass={header ? "flex h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-base font-semibold hover:bg-hover" : CHIP}
      trigger={
        <>
          {several && <Avatar account={account} size={16} />}
          <span className="truncate">
            {!header && <span className="hidden @2xl:inline">{through} · </span>}
            {modelText(models, { model, effort })}
            {header && <ChevronDown size={15} className="ml-1 inline text-faint" aria-hidden />}
          </span>
        </>
      }
    >
      {several && <MenuLabel>Account for this chat</MenuLabel>}
      {several && <AccountItems account={options.account} onPick={(account) => setOptions({ account })} />}
      <ModelMenu models={models} model={model} effort={effort} onChange={setOptions} />
      {planned.length > 0 && <MenuLabel>Other providers</MenuLabel>}
      {planned.map((p) => (
        <MenuItem key={p.id} name={p.name} description="Needs an adapter" disabled onSelect={() => {}} />
      ))}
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
      <Icon of={projectFolder(cwd) ? Folder : MessageSquare} size={14} />
      <span className="max-w-44 truncate">{folderName(cwd)}</span>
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
