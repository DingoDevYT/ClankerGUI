import guide from "./guide.md?raw";
import { fillIn } from "./lists";

/** What Claude gets to read in the studio. */
export const brief = fillIn(guide);
