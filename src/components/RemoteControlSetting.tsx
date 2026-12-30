import { useState } from "react";
import { api } from "../lib/api";
import { changeSettings, useApp } from "../lib/store";
import { Switch } from "./ui";

/** Claude's own Remote Control, for every chat at once. */
export function RemoteControlSetting() {
  const on = useApp((s) => s.settings.remoteControl);
  const shared = useApp((s) => Object.keys(s.remoteLinks).length);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const toggle = async () => {
    setBusy(true);
    setProblem("");
    await changeSettings({ remoteControl: !on });
    await api.followRemoteSetting().catch((error) => setProblem(String(error)));
    setBusy(false);
  };
  const state = busy ? "Connecting…" : `${shared} ${shared === 1 ? "chat is" : "chats are"} in the Claude app now.`;
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div id="remote-control" className="font-semibold">Control chats from the Claude app</div>
        <p className="mt-0.5 text-muted">
          Your chats show up in the Claude app on your phone and on claude.ai, from anywhere. They pass through Anthropic's
          servers, and this PC has to stay on.
        </p>
        {(on || busy) && !problem && <p className="mt-1.5 text-muted">{state}</p>}
        {problem && <p role="alert" className="mt-1.5 text-danger">{problem}</p>}
      </div>
      <Switch on={on} labelledBy="remote-control" disabled={busy} onChange={toggle} />
    </div>
  );
}
