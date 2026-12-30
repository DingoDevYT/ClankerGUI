import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Mascot } from "./Mascot";
import "./night.css";

type Rgb = [number, number, number];

const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
/** How far along the part of the change that runs from `a` to `b` is. */
const span = (t: number, a: number, b: number) => ease((t - a) / (b - a));

function between(t: number, stops: Rgb[]) {
  const at = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(at));
  const [from, to] = [stops[i], stops[i + 1]];
  return `rgb(${from.map((v, c) => Math.round(v + (to[c] - v) * (at - i))).join(" ")})`;
}

// Night, dusk, sunrise, day.
const SKY: Rgb[] = [[25, 28, 54], [84, 58, 104], [226, 128, 108], [128, 184, 214]];
const HORIZON: Rgb[] = [[25, 28, 54], [112, 70, 108], [250, 168, 116], [255, 226, 184]];
const HILL: Rgb[] = [[17, 20, 40], [44, 32, 62], [132, 84, 82], [142, 178, 116]];
const PAGE: Rgb[] = [[16, 18, 35], [30, 24, 42], [34, 27, 34], [21, 24, 25]];
const CARD: Rgb[] = [[27, 30, 56], [44, 36, 60], [50, 41, 46], [34, 39, 41]];
/** Percent from the left, and pixels from the top. */
const STARS = [[9, 96], [21, 60], [35, 118], [57, 52], [70, 150], [91, 190], [13, 190], [30, 40]];

const day = (progress: number) => span(progress, 0.12, 0.72);

/** For the element with class "night" around the panel and its cards; night.css moves the cards with `--t`. */
export const nightStyle = (progress: number) =>
  ({ "--t": progress, "--page": between(day(progress), PAGE), "--card": between(day(progress), CARD) }) as CSSProperties;

const DAWN = 3400;
const stillness = matchMedia("(prefers-reduced-motion: reduce)");

/** Runs from 0, night, to 1, morning, once `morning` is true. A page that opens in the morning starts at 1. */
export function useDawn(morning: boolean) {
  const [progress, setProgress] = useState(Number(morning));
  useEffect(() => {
    if (!morning || stillness.matches) return setProgress(Number(morning));
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const next = Math.min(1, Math.max(0, (now - start) / DAWN));
      setProgress((old) => Math.max(old, next));
      if (next < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [morning]);
  return progress;
}

export interface Words {
  title: string;
  text: ReactNode;
}

interface Props {
  /** 0 is night and 1 is morning. */
  progress: number;
  night: Words;
  morning: Words;
  /** Buttons along the top edge. */
  children: ReactNode;
}

/** The top of the night and morning screens: the same place at two times of day. */
export function SkyPanel({ progress: t, night, morning, children }: Props) {
  const light = day(t) > 0.62;
  const { title, text } = light ? morning : night;
  const leaving = 1 - span(t, 0.1, 0.32);
  const sinking = span(t, 0.05, 0.6);
  return (
    <div className="sky" data-light={light || undefined} style={{ background: between(day(t), SKY) }}>
      <div className="glow" style={{ background: between(day(t), HORIZON), opacity: day(t) }} />
      {STARS.map(([left, top], i) => (
        <span key={i} className="star" style={{ left: `${left}%`, top, opacity: (1 - span(t, 0.08, 0.4)) * (i % 2 ? 0.9 : 0.55) }} />
      ))}
      <div className="moon" style={{ translate: `${sinking * 46}px ${sinking * 330}px` }} />
      <div className="sun" style={{ translate: `0 ${(1 - span(t, 0.38, 0.92)) * 300}px` }} />
      <div className="hill" style={{ background: between(day(t), HILL) }} />
      <Mascot form={t < 0.45 ? "crate" : "robot"} size={158} className="sleeper" />
      <div className="words" style={{ opacity: light ? span(t, 0.56, 0.74) : leaving }}>
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      <div className="sky-top" data-tauri-drag-region style={{ opacity: light ? span(t, 0.6, 0.9) : leaving }}>
        {children}
      </div>
    </div>
  );
}
