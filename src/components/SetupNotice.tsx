import { useState } from "react";
import { openLink } from "../lib/platform";
import { checkProvider, useApp } from "../lib/store";
import { Mascot } from "./Mascot";
import { Button, CopyButton } from "./ui";

const INSTALL = "irm https://claude.ai/install.ps1 | iex";

export function SetupNotice() {
  const status = useApp((s) => s.status);
  const [checking, setChecking] = useState(false);
  const remote = useApp((s) => s.remote);
  if (!status || status.ready) return null;
  const check = async () => {
    setChecking(true);
    await checkProvider().finally(() => setChecking(false));
  };
  return (
    <div role="alert" className="mb-3 flex gap-4 rounded-3xl bg-surface p-4">
      <Mascot form="heap" size={64} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">Claude Code needs setting up</div>
        <p className="mt-0.5 text-muted">{status.message}</p>
        {!status.path && (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-bg py-1.5 pr-1.5 pl-3">
            <code className="selectable min-w-0 flex-1 truncate font-mono text-[0.8125rem]">{INSTALL}</code>
            <CopyButton text={() => INSTALL} />
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button kind="solid" onClick={check} disabled={checking}>{checking ? "Checking…" : "Check again"}</Button>
          {!remote && <Button onClick={() => useApp.setState({ settingsOpen: true })}>Set its location</Button>}
          <Button kind="quiet" onClick={() => openLink("https://code.claude.com/docs/en/setup")}>Install guide</Button>
        </div>
      </div>
    </div>
  );
}
