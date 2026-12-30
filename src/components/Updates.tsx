import { getVersion } from "@tauri-apps/api/app";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { installUpdate, lookForUpdate, useApp } from "../lib/store";
import { Button, Icon } from "./ui";

const LOOK_EVERY = 30 * 60_000;

/** What an update cuts short, or nothing. */
function useCutShort() {
  const working = useApp((s) => Object.keys(s.runs).length);
  if (!working) return "";
  return working === 1 ? "The chat still working stops." : `The ${working} chats still working stop.`;
}

/** Looks for new versions by itself, and offers one as soon as it is there. */
export function UpdateButton() {
  const { version, installing } = useApp((s) => s.update);
  const cutShort = useCutShort();
  const [sure, setSure] = useState(false);
  useEffect(() => {
    // Without internet there is nothing to say; Settings has a button that does.
    const look = () => void lookForUpdate().catch(() => {});
    look();
    const timer = setInterval(look, LOOK_EVERY);
    return () => clearInterval(timer);
  }, []);
  if (!version) return null;
  const asking = !!cutShort && sure;
  return (
    <div className="px-2 pt-2">
      {asking && <p role="alert" className="px-1 pb-1.5 text-xs text-muted">{cutShort} Press again to update anyway.</p>}
      <button
        type="button"
        disabled={installing}
        title={`Version ${version} is ready. ClankerGUI closes and opens again.`}
        onClick={() => (cutShort && !sure ? setSure(true) : installUpdate())}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105 disabled:opacity-60"
      >
        <Icon of={Download} />
        {installing ? "Updating…" : "Update now"}
      </button>
    </div>
  );
}

/** The same in Settings, where it can also be asked for. */
export function Updates() {
  const { version: next, installing } = useApp((s) => s.update);
  const cutShort = useCutShort();
  const [version, setVersion] = useState("");
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => void getVersion().then(setVersion), []);

  const check = async () => {
    setChecking(true);
    setProblem("");
    await lookForUpdate().then(
      () => setChecked(true),
      (error) => setProblem(String(error)),
    );
    setChecking(false);
  };
  const state = next
    ? `Version ${next} is ready. ClankerGUI closes and opens again. ${cutShort}`
    : checked ? "This is the newest version." : "Checks for new versions by itself.";
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="min-w-0">
        <div className="font-semibold">ClankerGUI {version}</div>
        <p role="status" className="mt-0.5 text-muted">{state}</p>
        {problem && <p role="alert" className="selectable wrap-anywhere mt-1.5 text-danger">{problem}</p>}
      </div>
      {next ? (
        <Button kind="solid" disabled={installing} onClick={installUpdate}>{installing ? "Updating…" : "Update now"}</Button>
      ) : (
        <Button disabled={checking} onClick={check}>{checking ? "Checking…" : "Check for updates"}</Button>
      )}
    </div>
  );
}
