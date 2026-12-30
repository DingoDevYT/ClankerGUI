import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import { api } from "../lib/api";
import { openLink } from "../lib/platform";
import type { Pairing, RemoteDevice, RemoteStatus } from "../lib/types";
import { Button, CopyButton } from "./ui";

const KINDS = {
  tailscale: "Tailscale: encrypted, works away from home",
  lan: "Home network only, not encrypted",
};
const FIREWALL = "Windows Firewall asks once: allow ClankerGUI on private networks.";

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function lastSeen({ connected, lastSeenAt }: RemoteDevice) {
  if (connected) return "Connected";
  if (!lastSeenAt) return "Not used yet";
  const minutes = Math.round((lastSeenAt - Date.now()) / 60_000);
  if (minutes > -1) return "Last seen just now";
  if (minutes > -60) return `Last seen ${relative.format(minutes, "minute")}`;
  if (minutes > -1440) return `Last seen ${relative.format(Math.round(minutes / 60), "hour")}`;
  return `Last seen ${relative.format(Math.round(minutes / 1440), "day")}`;
}

function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { size, data } = encode(text, { ecc: "M", border: 4 });
    const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
    return { size, path };
  }, [text]);
  // Always dark on white, whatever the theme: cameras expect it.
  return (
    <svg role="img" aria-label="Pairing code" viewBox={`0 0 ${size} ${size}`} className="size-52 shrink-0 rounded-xl bg-white">
      <path d={path} fill="#000" />
    </svg>
  );
}

function PairCode({ pairing, renew }: { pairing: Pairing; renew: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    box.current!.scrollIntoView({ block: "nearest" });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.ceil((pairing.expiresAt - now) / 1000);
  if (left <= 0) {
    return (
      <div className="mt-4 flex items-center gap-3">
        <span className="flex-1 text-muted">That code has expired.</span>
        {renew}
      </div>
    );
  }
  return (
    <div ref={box} className="mt-4 flex animate-[appear_180ms_ease-out] items-center gap-5">
      <QrCode text={pairing.url} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="font-semibold">Scan this in the ClankerGUI app on your phone</span>
        <span className="text-muted">Without the app, your phone's camera opens it in the browser instead.</span>
        <span className="text-muted tabular-nums">
          Works once, for another {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
        </span>
        <span className="text-xs text-muted">{FIREWALL}</span>
        <div className="flex items-center gap-1 rounded-lg bg-surface py-1 pr-1 pl-3">
          <code className="selectable min-w-0 flex-1 truncate font-mono text-xs">{pairing.url}</code>
          <CopyButton text={() => pairing.url} />
        </div>
      </div>
    </div>
  );
}

export function PhoneAccess() {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [pairing, setPairing] = useState<(Pairing & { madeAt: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Phones pair and come and go on their own, so keep looking while this is open.
  useEffect(() => {
    if (busy) return;
    let current = true;
    const look = () =>
      api.remoteStatus().then(
        (next) => current && setStatus(next),
        (e) => current && setError(String(e)),
      );
    look();
    const timer = setInterval(look, 2000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [busy]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    await action().catch((e) => setError(String(e)));
    setBusy(false);
  };
  const enable = (enabled: boolean, address: string | null) =>
    run(async () => {
      setPairing(null);
      setStatus(await api.remoteEnable(enabled, address));
    });
  const pair = () => run(async () => setPairing({ ...(await api.remotePair()), madeAt: Date.now() }));
  const pairButton = (name: string) => <Button kind="solid" disabled={busy} onClick={pair}>{name}</Button>;

  const { enabled = false, addresses = [], url = null, devices = [] } = status ?? {};
  const problem = error ?? status?.problem;
  const served = url && new URL(url).hostname;
  const waiting = pairing && !devices.some((d) => d.pairedAt >= pairing.madeAt) ? pairing : null;
  return (
    <section aria-labelledby="phone-access">
      <div className="flex items-start gap-6">
        <div className="flex-1">
          <h3 id="phone-access" className="font-semibold">ClankerGUI app on your phone</h3>
          <p id="phone-access-risk" className="mt-0.5 text-muted">Anyone holding a paired phone can chat with Claude and approve commands on this PC.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby="phone-access"
          aria-describedby="phone-access-risk"
          disabled={!status || busy}
          onClick={() => enable(!enabled, null)}
          className={`mt-0.5 flex h-5.5 w-10 shrink-0 items-center rounded-full border p-0.5 transition-colors ${enabled ? "border-accent bg-accent" : "border-faint"}`}
        >
          <span className={`size-4 rounded-full transition-[translate,background-color] ${enabled ? "translate-x-4.5 bg-accent-ink" : "bg-faint"}`} />
        </button>
      </div>
      {problem && (
        <div role="alert" className="mt-3">
          <p className="selectable wrap-anywhere text-danger">{problem}</p>
          {enabled && !url && (
            <div className="mt-1 flex items-center gap-3">
              <p className="flex-1 text-muted">{FIREWALL}</p>
              <Button disabled={busy} onClick={() => enable(true, null)}>Try again</Button>
            </div>
          )}
        </div>
      )}
      {enabled && (
        <>
          <div role="radiogroup" aria-label="Address" className="mt-3 divide-y divide-line rounded-2xl bg-surface">
            {addresses.map(({ address, kind }) => (
              <label key={address} className="flex min-h-10 items-center gap-3 px-3.5 py-2">
                {addresses.length > 1 && (
                  <input type="radio" name="address" checked={address === served} disabled={busy} onChange={() => enable(true, address)} className="accent-accent" />
                )}
                <span className="font-mono text-[0.8125rem]">{address}</span>
                <span className="flex-1 text-right text-xs text-muted">{KINDS[kind]}</span>
              </label>
            ))}
          </div>
          {addresses.length > 1 && devices.length > 0 && <p className="mt-1.5 text-xs text-muted">Phones have to be paired again after you change this.</p>}
          {addresses.length > 0 && addresses.every((a) => a.kind === "lan") && (
            <p className="mt-1.5 text-xs text-muted">
              To use it away from home, install{" "}
              <button type="button" onClick={() => openLink("https://tailscale.com/download")} className="text-fg underline decoration-accent underline-offset-2">
                Tailscale
              </button>{" "}
              on this PC and your phone.
            </p>
          )}
          {devices.length > 0 && (
            <ul aria-label="Paired phones" className="mt-4 flex flex-col">
              {devices.map((device) => (
                <li key={device.id} className="flex h-10 items-center gap-2.5">
                  <span className={`size-1.5 shrink-0 rounded-full ${device.connected ? "bg-ok" : "bg-faint"}`} />
                  <span className="truncate">{device.name}</span>
                  <span className="flex-1 shrink-0 text-xs text-muted">{lastSeen(device)}</span>
                  <Button
                    kind="quiet"
                    aria-label={`Remove ${device.name}`}
                    className="-mr-3.5"
                    disabled={busy}
                    onClick={() => run(async () => setStatus(await api.remoteRevoke(device.id)))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {url && (waiting ? <PairCode key={waiting.url} pairing={waiting} renew={pairButton("New code")} /> : <div className="mt-4">{pairButton("Pair a phone")}</div>)}
        </>
      )}
    </section>
  );
}
