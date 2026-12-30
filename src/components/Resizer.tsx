import { type KeyboardEvent, type PointerEvent, useRef } from "react";

type Panel = "sidebar" | "panel" | "studio";

const LIMITS: Record<Panel, [least: number, most: number]> = { sidebar: [200, 560], panel: [300, 1400], studio: [320, 900] };
/** What the rest of the window keeps, however far a panel is pulled. */
const REST = 360;
const SAVED = "widths";
const STEP = 24;

const widths: Partial<Record<Panel, number>> = JSON.parse(localStorage.getItem(SAVED) ?? "{}");

function show(panel: Panel, width?: number) {
  const { style } = document.documentElement;
  if (width) style.setProperty(`--own-${panel}`, `${width}px`);
  else style.removeProperty(`--own-${panel}`);
}

for (const panel of Object.keys(LIMITS) as Panel[]) show(panel, widths[panel]);

function keep(panel: Panel, width?: number) {
  widths[panel] = width;
  show(panel, width);
  localStorage.setItem(SAVED, JSON.stringify(widths));
}

/** The edge of a side panel, for pulling it wider or narrower. A double click puts it back. */
export function Resizer({ panel, edge }: { panel: Panel; edge: "left" | "right" }) {
  const from = useRef<{ x: number; width: number } | null>(null);
  const measure = (handle: Element) => handle.parentElement!.getBoundingClientRect().width;
  const fit = (width: number) => {
    const [least, most] = LIMITS[panel];
    return Math.round(Math.max(least, Math.min(width, most, innerWidth - REST)));
  };
  const outward = edge === "right" ? 1 : -1;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button) return;
    event.preventDefault();
    // Keeps the pointer's moves coming even while it is over a preview.
    event.currentTarget.setPointerCapture(event.pointerId);
    from.current = { x: event.clientX, width: measure(event.currentTarget) };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (from.current) show(panel, fit(from.current.width + (event.clientX - from.current.x) * outward));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (from.current && event.clientX !== from.current.x) keep(panel, measure(event.currentTarget));
    from.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -STEP, ArrowRight: STEP }[event.key];
    if (!step) return;
    event.preventDefault();
    keep(panel, fit(measure(event.currentTarget) + step * outward));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize"
      title="Drag to resize, double-click to put it back"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => keep(panel)}
      onKeyDown={onKeyDown}
      className={`group/edge absolute inset-y-0 z-30 w-2.5 cursor-col-resize touch-none outline-none select-none max-md:hidden ${edge === "right" ? "-right-1.5" : "-left-1.5"}`}
    >
      <div className="mx-auto h-full w-0.5 rounded-full bg-accent opacity-0 transition-opacity delay-75 group-hover/edge:opacity-100 group-focus-visible/edge:opacity-100 group-active/edge:opacity-100" />
    </div>
  );
}
