import { useEffect, useRef } from "react";
import { MascotEngine, mount, tintColor } from "../mascot/engine";
import { type FormName, forms } from "../mascot/forms";
import { isLight } from "../lib/theme";

interface Props {
  form: FormName;
  size: number;
  /** Body colour; see `tintFor`. */
  tint?: number;
  /** Watch the pointer. */
  follow?: boolean;
  /** Hold still once a change of form has settled, so long lists cost nothing. */
  still?: boolean;
  className?: string;
}

const SETTLE = 1.3;
const stillness = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = (n: number) => Math.max(-1, Math.min(1, n));

/** Just his face, for counts and other tiny places. */
export const ClankFace = ({ tint = 0, size = 15 }: { tint?: number; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" className="shrink-0" aria-hidden="true">
    <rect x="0.5" y="2" width="15" height="12" rx="4" fill={tintColor(tint)} />
    <rect x="2.75" y="4.5" width="10.5" height="7" rx="2.75" fill="#23201d" />
    <rect x="5" y="6.25" width="1.75" height="3.5" rx="0.87" fill="#96f0d6" />
    <rect x="9.25" y="6.25" width="1.75" height="3.5" rx="0.87" fill="#96f0d6" />
  </svg>
);

export function Mascot({ form, size, tint = 0, follow = false, still = false, className = "" }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const engine = useRef<MascotEngine>(null);
  const draw = useRef<ReturnType<typeof mount>>(null);

  useEffect(() => {
    engine.current ??= new MascotEngine(forms[form], isLight(), tint);
    draw.current ??= mount(svg.current!);
    const scrap = engine.current;
    scrap.become(forms[form]);
    scrap.recolor(isLight(), tint);
    draw.current(scrap.step(0));
    let request = 0;
    let last = performance.now();
    let left = SETTLE;
    const loop = (now: number) => {
      const seconds = (now - last) / 1000;
      last = now;
      left -= seconds;
      let frame = scrap.step(seconds);
      if (stillness.matches) for (; left > 0; left -= 0.1) frame = scrap.step(0.1);
      draw.current!(frame);
      if (left > 0 || !(still || stillness.matches)) request = requestAnimationFrame(loop);
    };
    request = requestAnimationFrame(loop);
    const repaint = () => {
      scrap.recolor(isLight(), tint);
      cancelAnimationFrame(request);
      left = SETTLE;
      last = performance.now();
      request = requestAnimationFrame(loop);
    };
    addEventListener("themechange", repaint);
    return () => {
      cancelAnimationFrame(request);
      removeEventListener("themechange", repaint);
    };
  }, [form, tint, still]);

  useEffect(() => {
    if (!follow) return;
    const watch = (e: PointerEvent) => {
      const box = svg.current!.getBoundingClientRect();
      engine.current?.lookAt(
        clamp((e.clientX - box.x - box.width / 2) / 260),
        clamp((e.clientY - box.y - box.height / 2) / 260),
      );
    };
    addEventListener("pointermove", watch);
    return () => removeEventListener("pointermove", watch);
  }, [follow]);

  return <svg ref={svg} data-part="clank" width={size} height={size} className={`shrink-0 ${className}`} aria-hidden="true" />;
}
