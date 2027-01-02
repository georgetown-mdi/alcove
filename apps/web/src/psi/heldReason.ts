/** Why a step holds its button, for the line beside it. `waiting` is something
 * not done or filled in yet; `refused` is a value or a file that was given and
 * cannot be used. */
export interface HeldReason {
  line: string;
  kind: "waiting" | "refused";
}
