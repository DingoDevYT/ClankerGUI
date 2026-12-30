import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { useApp } from "../lib/store";

const Glyph = ({ d }: { d: string }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden="true">
    <path d={d} />
  </svg>
);

const BUTTON = "grid h-11 w-11 place-items-center text-muted transition-colors";

function Controls() {
  const appWindow = getCurrentWindow();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const update = () => appWindow.isMaximized().then(setMaximized);
    update();
    const stop = appWindow.onResized(update);
    return () => {
      stop.then((off) => off());
    };
  }, []);
  return (
    <div data-window="" className="flex shrink-0">
      <button type="button" aria-label="Minimize" onClick={() => appWindow.minimize()} className={`${BUTTON} hover:bg-hover hover:text-fg`}>
        <Glyph d="M0 5h10" />
      </button>
      <button
        type="button"
        aria-label={maximized ? "Restore" : "Maximize"}
        onClick={() => appWindow.toggleMaximize()}
        className={`${BUTTON} hover:bg-hover hover:text-fg`}
      >
        <Glyph d={maximized ? "M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z" : "M.5.5h9v9h-9z"} />
      </button>
      <button type="button" aria-label="Close" onClick={() => appWindow.close()} className={`${BUTTON} hover:bg-[#c42b1c] hover:text-white`}>
        <Glyph d="M0 0l10 10M10 0L0 10" />
      </button>
    </div>
  );
}

export const WindowControls = () => !useApp((s) => s.remote) && <Controls />;
