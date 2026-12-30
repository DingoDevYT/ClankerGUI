import { useEffect, useState } from "react";
import { useApp } from "../lib/store";
import { Mascot } from "./Mascot";

// Tailscale hands out addresses in 100.64.0.0/10, and names under ts.net.
const CHECK = /^100\.|\.ts\.net$/.test(location.hostname)
  ? "Still trying. Check that your PC is awake and Tailscale is on, here and on the PC."
  : "Still trying. Check that your PC is awake and this phone is on the same network.";

export function LinkBanner() {
  const down = useApp((s) => s.remote && (s.link === "connecting" || s.link === "offline"));
  const ready = useApp((s) => s.ready);
  const [stage, setStage] = useState<"quiet" | "retrying" | "check">("quiet");
  useEffect(() => {
    if (!down) return;
    // Most drops, like unlocking the phone, mend themselves before anyone needs to know.
    const timers = [setTimeout(() => setStage("retrying"), 600), setTimeout(() => setStage("check"), 15_000)];
    return () => {
      timers.forEach(clearTimeout);
      setStage("quiet");
    };
  }, [down]);
  if (stage === "quiet") return null;
  return (
    <div role="status" className="flex shrink-0 animate-[appear_180ms_ease-out] items-center gap-2.5 border-y border-line bg-sidebar px-4 py-1.5 text-muted">
      <Mascot form={stage === "check" ? "heap" : "crate"} size={28} />
      {stage === "check" ? CHECK : ready ? "Reconnecting to your PC…" : "Connecting to your PC…"}
    </div>
  );
}
