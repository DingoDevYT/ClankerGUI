import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Button } from "./ui";

/** New versions come from the releases of the GitHub repo. */
export function Updates() {
  const working = useApp((s) => Object.keys(s.runs).length);
  const [version, setVersion] = useState("");
  /** Undefined until checked, null when there is nothing newer. */
  const [next, setNext] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => void getVersion().then(setVersion), []);

  const act = async () => {
    setBusy(true);
    setProblem("");
    // Installing closes the app, so only checking comes back with an answer.
    await (next ? api.updateInstall() : api.updateCheck().then(setNext)).catch((error) => setProblem(String(error)));
    setBusy(false);
  };

  let state = "New versions come from GitHub.";
  if (next === null) state = "This is the newest version.";
  if (next) {
    state = `Version ${next} is ready. ClankerGUI closes and opens again.`;
    if (working) state += working === 1 ? " The chat still working stops." : ` The ${working} chats still working stop.`;
  }
  const action = next ? ["Update now", "Updating…"] : ["Check for updates", "Checking…"];
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="min-w-0">
        <div className="font-semibold">ClankerGUI {version}</div>
        <p role="status" className="mt-0.5 text-muted">{state}</p>
        {problem && <p role="alert" className="selectable wrap-anywhere mt-1.5 text-danger">{problem}</p>}
      </div>
      <Button kind={next ? "solid" : "outline"} disabled={busy} onClick={act}>{action[Number(busy)]}</Button>
    </div>
  );
}
