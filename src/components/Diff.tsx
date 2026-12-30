import type { FileChange, Hunk } from "../lib/types";
import { countLines } from "../lib/conversation";

export function Counts({ change }: { change: FileChange }) {
  const { added, removed } = countLines(change);
  return (
    <span className="shrink-0 text-xs tabular-nums">
      <span className="text-ok">+{added}</span> <span className="text-danger">−{removed}</span>
    </span>
  );
}

function numbered({ oldStart, newStart, lines }: Hunk) {
  let [before, after] = [oldStart, newStart];
  return lines.map((line) => {
    const sign = line[0];
    const number = sign === "-" ? before : after;
    if (sign !== "+") before++;
    if (sign !== "-") after++;
    return { sign, number, text: line.slice(1) };
  });
}

const TINT: Record<string, string> = { "+": "bg-add", "-": "bg-remove" };

export function DiffLines({ change }: { change: FileChange }) {
  return (
    <div className="selectable overflow-x-auto pb-1.5 font-mono text-xs leading-5">
      <div className="w-max min-w-full">
        {change.hunks.map((hunk, h) => (
          <div key={h} className={h ? "mt-1.5 border-t border-line pt-1.5" : ""}>
            {numbered(hunk).map(({ sign, number, text }, i) => (
              <div key={i} className={`flex ${TINT[sign] ?? ""}`}>
                <span className="w-11 shrink-0 pr-2 text-right text-faint tabular-nums select-none">{number}</span>
                <span className="w-4 shrink-0 text-center text-muted select-none">{sign === "-" ? "−" : sign}</span>
                <span className="pr-4 whitespace-pre">{text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
