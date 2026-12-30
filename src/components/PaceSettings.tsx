import { useState } from "react";
import balanced from "../../src-tauri/prompts/balanced.md?raw";
import blitz from "../../src-tauri/prompts/blitz.md?raw";
import quiet from "../../src-tauri/prompts/quiet.md?raw";
import { changeSettings, useApp } from "../lib/store";
import type { Pace, PaceId } from "../lib/types";
import { Button } from "./ui";

const PACES: { id: PaceId; name: string; original: string }[] = [
  { id: "blitz", name: "Blitz", original: blitz.trim() },
  { id: "balanced", name: "Balanced", original: balanced.trim() },
  { id: "quiet", name: "Quiet", original: quiet.trim() },
];

const THREADS = navigator.hardwareConcurrency;
const threads = (percent: number) => `${percent}% · about ${Math.max(1, Math.round((percent / 100) * THREADS))} of ${THREADS} threads`;

interface SliderProps {
  name: string;
  /** Said by screen readers, where `name` alone would be ambiguous. */
  label: string;
  value: number;
  min: number;
  max: number;
  show: (percent: number) => string;
  onChange: (percent: number) => void;
}

function Slider({ name, label, value, min, max, show, onChange }: SliderProps) {
  // Saved when let go, so a drag is one change rather than dozens.
  const [dragged, setDragged] = useState<number | null>(null);
  const percent = dragged ?? value;
  const commit = () => {
    if (dragged !== null && dragged !== value) onChange(dragged);
    setDragged(null);
  };
  return (
    <div className="grid grid-cols-[5.5rem_1fr_12rem] items-center gap-3">
      <span>{name}</span>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={show(percent)}
        min={min}
        max={max}
        step={5}
        value={percent}
        onChange={(e) => setDragged(e.target.valueAsNumber)}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="w-full accent-accent"
      />
      <span className="text-right text-muted tabular-nums">{show(percent)}</span>
    </div>
  );
}

interface RulesProps {
  labelledBy: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

function Rules({ labelledBy, value, placeholder, onChange }: RulesProps) {
  return (
    <textarea
      key={value}
      aria-labelledby={labelledBy}
      defaultValue={value}
      placeholder={placeholder}
      onBlur={(e) => e.target.value.trim() !== value.trim() && onChange(e.target.value.trim())}
      className="mt-2 field-sizing-content max-h-72 min-h-21 w-full resize-none rounded-xl bg-surface px-3.5 py-2.5 outline-none focus:ring-2 focus:ring-accent"
    />
  );
}

/** `memory` is this PC's physical memory in bytes; without it, only percentages are shown. */
export function PaceSettings({ memory }: { memory?: number }) {
  const { housePrompt, paces, totalCpu } = useApp((s) => s.settings);
  const change = (id: PaceId, patch: Partial<Pace>) => changeSettings({ paces: { ...paces, [id]: { ...paces[id], ...patch } } });
  const gigabytes = (percent: number) => (memory ? `${percent}% · ${Math.round((percent / 100) * (memory / 2 ** 30))} GB` : `${percent}%`);
  return (
    <>
      <section>
        <h3 id="house-rules" className="font-semibold">House rules</h3>
        <p className="mt-0.5 text-muted">Your own standing instructions, given to Claude in every chat, whichever model it uses. Open chats get changes with your next message.</p>
        <Rules
          labelledBy="house-rules"
          value={housePrompt}
          placeholder={"Tell me what you changed in plain words, then stop.\nAsk before adding a dependency.\nUse pnpm, never npm."}
          onChange={(housePrompt) => changeSettings({ housePrompt })}
        />
      </section>
      <section aria-labelledby="pace">
        <h3 id="pace" className="font-semibold">Pace</h3>
        <p className="mt-0.5 text-muted">
          A chat's pace sets what Claude is told and how much of the PC it may use. New limits apply at once, even in the middle of a reply.
        </p>
        <div className="mt-3">
          <Slider name="All chats" label="Processor limit for all chats together" value={totalCpu} min={10} max={100} show={threads} onChange={(totalCpu) => changeSettings({ totalCpu })} />
        </div>
        <div className="mt-3 divide-y divide-line">
          {PACES.map(({ id, name, original }) => (
            <div key={id} className="flex flex-col gap-1.5 py-3">
              <h4 className="font-semibold">{name}</h4>
              <Slider name="Processor" label={`${name} processor limit`} value={paces[id].cpu} min={5} max={100} show={threads} onChange={(cpu) => change(id, { cpu })} />
              <Slider name="Memory" label={`${name} memory limit`} value={paces[id].memory} min={20} max={90} show={gigabytes} onChange={(memory) => change(id, { memory })} />
              <details>
                <summary id={`${id}-prompt`} className="w-fit text-muted hover:text-fg">What Claude is told</summary>
                <Rules labelledBy={`${id}-prompt`} value={paces[id].prompt} placeholder="Nothing extra" onChange={(prompt) => change(id, { prompt })} />
                {paces[id].prompt !== original && (
                  <Button className="mt-2" onClick={() => change(id, { prompt: original })}>Restore the original</Button>
                )}
              </details>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">
          Keep memory generous: a build that runs out of it fails instead of slowing down. Limits cover only what Claude starts, not apps that were already open or work handed to Docker or WSL.
        </p>
      </section>
    </>
  );
}
