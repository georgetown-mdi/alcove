import { requireFreshCliBundle } from "../../../../scripts/lib/distFreshness.mjs";

/** An unbuilt CLI passes: the leg reports it as an environment failure. */
export default function setup(): void {
  requireFreshCliBundle();
}
