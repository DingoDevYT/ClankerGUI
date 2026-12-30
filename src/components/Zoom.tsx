import { Minus, Plus } from "lucide-react";
import { useZoom, zoom } from "../lib/zoom";
import { IconButton } from "./ui";

/** Says the new size for a moment after it was changed. */
export function ZoomNote() {
  const { scale, changes } = useZoom();
  if (!changes) return null;
  return (
    <div key={changes} role="status" className="pointer-events-none fixed top-14 left-1/2 z-40 -translate-x-1/2 animate-[note_1.4s_ease-out_forwards] rounded-full bg-surface px-4 py-1.5 font-semibold tabular-nums shadow-float">
      {Math.round(scale * 100)}%
    </div>
  );
}

export function ZoomSetting() {
  const scale = useZoom((s) => s.scale);
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="font-semibold">Size of everything</div>
        <p className="mt-0.5 text-muted">Or press Ctrl and +, − or 0, or turn the wheel with Ctrl held.</p>
      </div>
      <div className="flex shrink-0 items-center rounded-2xl bg-sidebar p-1">
        <IconButton icon={Minus} label="Smaller" onClick={() => zoom(-1)} />
        <button type="button" title="Back to 100%" onClick={() => zoom(0)} className="h-8 w-14 rounded-lg text-center font-semibold tabular-nums hover:bg-hover">{Math.round(scale * 100)}%</button>
        <IconButton icon={Plus} label="Larger" onClick={() => zoom(1)} />
      </div>
    </div>
  );
}
