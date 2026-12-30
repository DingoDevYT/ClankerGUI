import { useEffect, useState } from "react";
import { duration } from "../lib/crew";

/** A running clock, or the final time once there is an end. */
export function Elapsed({ from, to = null }: { from: number; to?: number | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (to) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [to]);
  return <span className="whitespace-nowrap tabular-nums">{duration((to ?? now) - from)}</span>;
}
