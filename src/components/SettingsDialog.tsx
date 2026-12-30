import { open } from "@tauri-apps/plugin-dialog";
import { Check, ChevronRight, CircleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { pickFolder } from "../lib/platform";
import { changeSettings, checkProvider, useApp } from "../lib/store";
import { inPhoneApp } from "../lib/transport";
import type { Theme } from "../lib/types";
import { Accounts } from "./Accounts";
import { PaceSettings } from "./PaceSettings";
import { PhoneAccess } from "./PhoneAccess";
import { RemoteControlSetting } from "./RemoteControlSetting";
import { StylePicker } from "./StylePicker";
import { inSafety } from "./StyleSlot";
import { Button, Icon, IconButton, Segments } from "./ui";
import { Updates } from "./Updates";
import { UsageSetting } from "./Usage";
import { ZoomSetting } from "./Zoom";

const THEMES: [Theme, string][] = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "System"],
];

const close = () => useApp.setState({ settingsOpen: false });

interface PathFieldProps {
  id: string;
  label: string;
  value: string | null;
  placeholder: string;
  onChange: (value: string | null) => void;
  browse: () => Promise<string | null>;
  children?: ReactNode;
}

function PathField({ id, label, value, placeholder, onChange, browse, children }: PathFieldProps) {
  const commit = (next: string) => next.trim() !== (value ?? "") && onChange(next.trim() || null);
  return (
    <div>
      <label htmlFor={id} className="font-semibold">{label}</label>
      <div className="mt-2 flex gap-2">
        <input
          key={value}
          id={id}
          defaultValue={value ?? ""}
          placeholder={placeholder}
          spellCheck={false}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget.value)}
          className="h-11 min-w-0 flex-1 rounded-xl bg-surface px-3.5 outline-none focus:ring-2 focus:ring-accent"
        />
        <Button className="h-11 rounded-xl" onClick={async () => { const path = await browse(); if (path) onChange(path); }}>Browse</Button>
      </div>
      {children}
    </div>
  );
}

const TABS = ["General", "Styles", "Accounts", "Phone", "Power", "Claude"] as const;
/** What only makes sense at the PC stays at the PC. */
const PHONE_TABS = ["General", "Styles"] as const;

function General() {
  const settings = useApp((s) => s.settings);
  const remote = useApp((s) => s.remote);
  return (
    <>
      <div>
        <label htmlFor="name" className="font-semibold">What Clank calls you</label>
        <input
          id="name"
          key={settings.name}
          defaultValue={settings.name}
          maxLength={40}
          placeholder="Your name"
          onBlur={(e) => e.target.value.trim() !== settings.name && changeSettings({ name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="mt-2 h-11 w-full rounded-xl bg-surface px-3.5 outline-none focus:ring-2 focus:ring-accent"
        />
      </div>
      <div>
        <div id="theme-label" className="font-semibold">Theme</div>
        <Segments labelledBy="theme-label" options={THEMES} value={settings.theme} onChange={(theme) => changeSettings({ theme })} />
      </div>
      {!remote && <ZoomSetting />}
      <UsageSetting />
      {!remote && <Updates />}
      {inPhoneApp() && (
        <a href="clankergui://phone" className="flex h-12 items-center justify-between rounded-xl bg-surface px-3.5 font-semibold hover:bg-hover">
          Alerts and pairing on this phone
          <Icon of={ChevronRight} />
        </a>
      )}
    </>
  );
}

function ClaudeSettings() {
  const settings = useApp((s) => s.settings);
  const status = useApp((s) => s.status);
  const planned = useApp((s) => s.providers).filter((p) => !p.available);
  return (
    <>
      <PathField
        id="claude-path"
        label="Claude location"
        value={settings.claudePath}
        placeholder="Found automatically"
        onChange={async (claudePath) => {
          await changeSettings({ claudePath });
          await checkProvider();
        }}
        browse={() => open({ filters: [{ name: "Claude Code", extensions: ["exe", "cmd"] }] })}
      >
        {status && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
            <Icon of={status.ready ? Check : CircleAlert} size={13} className={`mt-0.5 ${status.ready ? "text-ok" : "text-danger"}`} />
            <span className="selectable wrap-anywhere">{status.ready ? `${status.version} at ${status.path}` : status.message}</span>
          </p>
        )}
      </PathField>
      <PathField
        id="default-folder"
        label="Folder for new chats"
        value={settings.defaultCwd}
        placeholder="Same as the last chat"
        onChange={(defaultCwd) => changeSettings({ defaultCwd })}
        browse={() => pickFolder(settings.defaultCwd)}
      />
      <div>
        <div className="font-semibold">Other providers</div>
        <p className="mt-0.5 text-muted">Each gets its key or address here once it has an adapter in src-tauri/src/providers.</p>
        <div className="mt-2.5 flex flex-col gap-2">
          {planned.map((p) => (
            <div key={p.id} className="flex items-center gap-3">
              <span className="w-40 shrink-0">{p.name}</span>
              <input disabled aria-label={`${p.name} key or address`} placeholder="Key or address" className="h-10 min-w-0 flex-1 rounded-xl bg-surface px-3.5 opacity-50" />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function SettingsDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const remote = useApp((s) => s.remote);
  const memory = useApp((s) => s.totalMemory);
  const asked = useApp((s) => s.settingsOpen);
  const [tab, setTab] = useState<(typeof TABS)[number]>(typeof asked === "string" ? asked : "General");
  useEffect(() => dialog.current?.showModal(), []);
  return inSafety(
    <dialog
      ref={dialog}
      aria-labelledby="settings-title"
      onClose={close}
      onClick={(e) => e.target === e.currentTarget && close()}
      className="m-auto h-[42rem] max-h-[calc(100dvh-3rem)] w-[38rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-[1.75rem] bg-bg text-fg shadow-float open:flex open:animate-[appear_180ms_ease-out]"
    >
      <div className="flex h-16 shrink-0 items-center justify-between pr-4 pl-6">
        <h2 id="settings-title" className="text-xl font-bold tracking-[-0.015em]">Settings</h2>
        <IconButton icon={X} label="Close" onClick={close} />
      </div>
      <div className="shrink-0 px-6">
        <Segments label="Settings section" options={(remote ? PHONE_TABS : TABS).map((name) => [name, name] as const)} value={tab} onChange={setTab} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto px-6 pt-5 pb-7">
        {tab === "General" && <General />}
        {tab === "Styles" && <StylePicker />}
        {!remote && tab === "Accounts" && <Accounts />}
        {!remote && tab === "Phone" && (
          <>
            <RemoteControlSetting />
            <PhoneAccess />
          </>
        )}
        {!remote && tab === "Power" && <PaceSettings memory={memory || undefined} />}
        {!remote && tab === "Claude" && <ClaudeSettings />}
      </div>
    </dialog>,
  );
}
