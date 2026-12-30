import { useState } from "react";
import { api } from "../lib/api";
import { changeSettings, useApp } from "../lib/store";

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
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="remote-control"
        disabled={busy}
        onClick={toggle}
        className={`touch-small relative mt-0.5 flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? "bg-accent" : "bg-hover"}`}
      >
        <span className={`size-5 rounded-full bg-white shadow-sm transition-transform ${on ? "translate-x-4" : ""}`} />
      </button>
    </div>
  );
}
