import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import { api } from "../lib/api";
import { openLink } from "../lib/platform";
import type { Pairing, RemoteDevice, RemoteStatus } from "../lib/types";
import { Button, CopyButton } from "./ui";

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
        <span className="text-muted">The app then finds this PC by itself, at home and away, also when addresses change.</span>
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

const LINK = "text-fg underline decoration-accent underline-offset-2";

function Way({ title, on, children }: { title: string; on: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3 px-3.5 py-3">
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${on ? "bg-ok" : "bg-faint"}`} />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-[0.8125rem] text-muted">{children}</div>
      </div>
    </li>
  );
}

/** The two ways a phone gets here, and what each still needs. */
function Ways({ status, busy, onHome }: { status: RemoteStatus; busy: boolean; onHome: (atHome: boolean) => void }) {
  const { tailscale, atHome, addresses } = status;
  const away = addresses.find((a) => a.kind === "tailscale");
  const home = addresses.find((a) => a.kind === "lan" && a.url);
  const site = <button type="button" onClick={() => openLink("https://tailscale.com/download")} className={LINK}>Tailscale</button>;
  return (
    <ul className="mt-3 divide-y divide-line rounded-2xl bg-surface">
      <Way title="From anywhere" on={!!away?.url}>
        {away?.url ? (
          <>Through Tailscale, encrypted, at {away.address}. That address stays the same wherever you are. Your phone needs Tailscale switched on too.</>
        ) : tailscale === "missing" ? (
          <>Needs {site} on this PC and on your phone, signed in to the same account. Paired phones pick it up the next time they are at home.</>
        ) : (
          <>{tailscale === "on" ? "Tailscale is connected. One moment…" : "Tailscale is installed but not connected. Open it and sign in."}</>
        )}
      </Way>
      <Way title="At home, without Tailscale" on={!!home}>
        {home ? <>On this network only, not encrypted, at {home.address}. </> : atHome ? <>This is another network than the one you allowed. </> : <>Off. </>}
        {(home || atHome) && <button type="button" disabled={busy} onClick={() => onHome(false)} className={LINK}>Switch off</button>}
        {!home && atHome && " or "}
        {!home && <button type="button" disabled={busy} onClick={() => onHome(true)} className={LINK}>{atHome ? "allow this one instead" : "Allow this network"}</button>}
      </Way>
    </ul>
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
  const enable = (enabled: boolean, atHome: boolean | null) =>
    run(async () => {
      setPairing(null);
      setStatus(await api.remoteEnable(enabled, atHome));
    });
  const pair = () => run(async () => setPairing({ ...(await api.remotePair()), madeAt: Date.now() }));
  const pairButton = (name: string) => <Button kind="solid" disabled={busy} onClick={pair}>{name}</Button>;

  const { enabled = false, addresses = [], devices = [] } = status ?? {};
  const problem = error ?? status?.problem;
  const url = addresses.some((a) => a.url);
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
          <Ways status={status!} busy={busy} onHome={(atHome) => enable(true, atHome)} />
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
