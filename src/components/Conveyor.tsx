import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Helper, helperLook } from "../lib/crew";
import { openHelper } from "../lib/store";
import { tintColor } from "../mascot/engine";
import "./belt.css";
import { Mascot } from "./Mascot";

const SHOWN = 6;
/** Pixels per second; the rollers in belt.css move at the same speed. */
const SPEED = 60;

interface Parcel {
  id: string;
  helperId: string;
  tint: number;
  report: boolean;
}

const parcelsOf = (helpers: Helper[]): Parcel[] =>
  helpers.flatMap(({ id, tint, steps, endedAt }) => [
    ...steps.filter((s) => s.output !== undefined).map((s) => ({ id: s.id, helperId: id, tint, report: false })),
    ...(endedAt ? [{ id: `${id}:report`, helperId: id, tint, report: true }] : []),
  ]);

/** One finished step, or a bigger one for a final report, riding the belt to Clank. */
function Riding({ parcel, onArrive }: { parcel: Parcel; onArrive: (parcel: Parcel) => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const arrive = useRef(onArrive);
  arrive.current = onArrive;
  useLayoutEffect(() => {
    const el = ref.current!;
    const helper = el.parentElement!.querySelector<HTMLElement>(`[data-helper="${CSS.escape(parcel.helperId)}"]`);
    if (!helper || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      arrive.current(parcel);
      return;
    }
    const from = helper.offsetLeft + helper.offsetWidth / 2 - el.offsetWidth / 2;
    const at = (x: number, y: number, scale: number) => `translate(${x}px, ${y}px) scale(${scale})`;
    const ride = 200 + (from / SPEED) * 1000;
    const total = 180 + ride + 160;
    const animation = el.animate(
      [
        { transform: at(from, -9, 0.2), easing: "ease-in" },
        { transform: at(from, 0, 1), offset: 180 / total },
        { transform: at(-2, 0, 1), offset: (180 + ride) / total, easing: "ease-out" },
        { transform: at(-14, -8, 0.2) },
      ],
      { duration: total, fill: "both" },
    );
    animation.onfinish = () => arrive.current(parcel);
    return () => animation.cancel();
  }, [parcel]);
  return (
    <span
      ref={ref}
      style={{ "--c": tintColor(parcel.tint) } as object}
      className={`parcel absolute bottom-[19px] left-0 z-10 ${parcel.report ? "size-3.5" : "size-[11px]"}`}
    />
  );
}

/** A small conveyor with the helpers working along it. It stays until the last parcel has been delivered. */
export function Conveyor({ helpers, live, cwd, size = 32 }: { helpers: Helper[]; live: boolean; cwd: string | null; size?: number }) {
  const [riding, setRiding] = useState<Parcel[]>([]);
  const seen = useRef<Set<string>>(null);
  useEffect(() => {
    const parcels = parcelsOf(helpers);
    // Work that finished before this was on screen has already been delivered.
    const fresh = seen.current ? parcels.filter((p) => !seen.current!.has(p.id)) : [];
    seen.current = new Set(parcels.map((p) => p.id));
    if (fresh.length) setRiding((old) => [...old, ...fresh]);
  }, [helpers]);
  if (!helpers.length || !(live || riding.length)) return null;
  return (
    <div data-part="conveyor" className="relative flex shrink-0 animate-[appear_200ms_ease-out] flex-col">
      <div className="flex gap-1.5 pr-1.5 pl-4">
        {helpers.slice(0, SHOWN).map((h) => {
          const { form, text } = helperLook(h, cwd);
          return (
            <button
              key={h.id}
              data-helper={h.id}
              type="button"
              title={`${h.name}\n${text}`}
              aria-label={`${h.name}: ${text}`}
              onClick={() => openHelper(h.id)}
              className={`touch-small -mb-1.5 rounded-lg transition-opacity duration-300 ${h.endedAt ? "opacity-50" : ""}`}
            >
              <Mascot form={form} size={size} tint={h.tint} still={!!h.endedAt} />
            </button>
          );
        })}
        {helpers.length > SHOWN && (
          <button type="button" onClick={() => openHelper(null)} className="touch-small px-1 text-xs text-faint hover:text-fg">
            +{helpers.length - SHOWN}
          </button>
        )}
      </div>
      <div className="belt" data-moving={riding.length > 0 || helpers.some((h) => !h.endedAt) || undefined} />
      <div className="flex justify-between px-4">
        <span className="h-[5px] w-[5px] bg-line" />
        <span className="h-[5px] w-[5px] bg-line" />
      </div>
      {riding.map((p) => (
        <Riding key={p.id} parcel={p} onArrive={(done) => setRiding((old) => old.filter((o) => o.id !== done.id))} />
      ))}
    </div>
  );
}
