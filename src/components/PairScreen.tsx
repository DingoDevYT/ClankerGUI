import { type FormEvent, useState } from "react";
import { useApp } from "../lib/store";
import { Mascot } from "./Mascot";
import { Button } from "./ui";

// Codes open in the browser, and iPhones keep a home screen app's storage apart from it.
const installed = matchMedia("(display-mode: standalone)").matches;

const STEPS = [
  "Open ClankerGUI on your PC.",
  "Go to Settings, then Phone.",
  installed
    ? "Choose Pair a phone, scan the code with your camera, copy the link and paste it here."
    : "Choose Pair a phone and scan the code with your camera.",
];

export function PairScreen() {
  const problem = useApp((s) => s.problem);
  const [wrong, setWrong] = useState(false);
  const pair = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = /#pair=\S+/.exec(String(new FormData(event.currentTarget).get("link")))?.[0];
    // Only the code is used, so a bad link cannot lead anywhere else.
    if (code) location.hash = code;
    else setWrong(true);
  };
  const error = wrong ? "That is not a pairing link. Copy it again from the code on your PC." : problem;
  return (
    <main className="safe-area h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-7 px-6 py-10">
        <Mascot form="camera" size={128} follow className="self-center" />
        <h1 className="text-center text-[1.75rem] leading-tight font-bold tracking-[-0.02em] text-balance">Pair this phone to use Claude on your PC</h1>
        <ol className="flex flex-col gap-4 text-base">
          {STEPS.map((step, i) => (
            <li key={step} className="flex gap-3.5">
              <span className="w-4 shrink-0 text-right font-semibold text-muted">{i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
        {installed && (
          <form onSubmit={pair} className="flex gap-2">
            <input
              name="link"
              type="url"
              required
              aria-label="Pairing link"
              placeholder="http://…"
              autoComplete="off"
              onChange={() => setWrong(false)}
              className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 outline-none focus:border-accent"
            />
            <Button kind="solid" type="submit" className="h-11">Pair</Button>
          </form>
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </main>
  );
}
