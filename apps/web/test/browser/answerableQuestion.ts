import { ANSWER_DELAY_MS } from "@utils/questionOverPages";

/** Wait until the question over the pages now on screen takes the person's
 * answer. Call it once the question shows. */
export async function untilAnswerable(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ANSWER_DELAY_MS + 50));
}
