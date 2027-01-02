import { Download } from "lucide-react";
import { useState } from "react";
import { installUpdate, lookForUpdate, useApp } from "../lib/store";
import { Button, Icon } from "./ui";

const readyText = (version: string, remote: boolean) =>
  `Version ${version} is ready. ClankerGUI ${remote ? "on your PC " : ""}closes and opens again, and your chats keep working meanwhile.${remote ? " It takes about a minute." : ""}`;

/** Offers a new version as soon as it is there, on a phone as well. */
export function UpdateButton({ className = "" }: { className?: string }) {
  const { version, installing } = useApp((s) => s.update);
  const remote = useApp((s) => s.remote);
  if (!version) return null;
  return (
    <div className={className}>
      <button
        type="button"
        disabled={installing}
        title={readyText(version, remote)}
        onClick={installUpdate}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105 disabled:opacity-60"
      >
        <Icon of={Download} />
        {installing ? (remote ? "Updating your PC…" : "Updating…") : "Update now"}
      </button>
      {remote && <p className="mt-1.5 px-1 text-xs text-muted">{readyText(version, remote)}</p>}
    </div>
  );
}

/** The same in Settings, where it can also be asked for. */
export function Updates() {
  const { version: next, installing } = useApp((s) => s.update);
  const version = useApp((s) => s.version);
  const remote = useApp((s) => s.remote);
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");

  const check = async () => {
    setChecking(true);
    setProblem("");
    await lookForUpdate().then(
      () => setChecked(true),
      (error) => setProblem(String(error)),
    );
    setChecking(false);
  };
  const state = next ? readyText(next, remote) : checked ? "This is the newest version." : "Checks for new versions by itself.";
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="min-w-0">
        <div className="font-semibold">ClankerGUI {version}{remote && " on your PC"}</div>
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
