import { InternalConsistencyError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

/**
 * Why a session ended. Only `partner` is a loss in the operator's sense; the
 * others are this side's own doing.
 */
export type LossCause = "partner" | "deliberate" | "teardown" | "fatal";

/**
 * Which failure an unbroken run of failed dials reports, after `latest`. One
 * with a marked cause tells the operator what is wrong with the server, so a
 * later one without a cause does not replace it.
 *
 * @param held - The failure reported so far, undefined at the first.
 */
export function dialFailureToReport(held: unknown, latest: unknown): unknown {
  return failureCauseOf(latest) === undefined &&
    failureCauseOf(held) !== undefined
    ? held
    : latest;
}

/**
 * The sessions one SFTP transport establishes over a run, numbered so that the
 * several operations one drop cuts off count as one lost session. Each session
 * ends with exactly one recorded cause:
 * docs/spec/SFTP_SESSION_RECOVERY.md, "What the accounting counts".
 */
export class SftpSessionGenerations {
  private generations = 0;
  // Cleared by the loss that ends it, so a generation cannot be charged twice.
  private live: number | undefined;
  private readonly lossCounts: Record<LossCause, number> = {
    partner: 0,
    deliberate: 0,
    teardown: 0,
    fatal: 0,
  };

  /**
   * Record a dial that established a session, and report the generation it
   * begins. Raises over a generation still live, whose end nothing recorded.
   */
  dialSucceeded(): number {
    if (this.live !== undefined)
      throw new InternalConsistencyError(
        `an SFTP dial established session generation ${this.generations + 1} ` +
          `while generation ${this.live} was still live, so that generation ` +
          `ended with no recorded cause; every transition that ends a session ` +
          `records the loss that ended it before the next dial runs`,
      );
    this.generations += 1;
    this.live = this.generations;
    return this.generations;
  }

  /**
   * Record that `generation` ended, for `cause`, and report whether this call is
   * what recorded it. `false` means it had already ended, or is undefined, so the
   * caller must not charge a budget or warn for it a second time.
   */
  recordLoss(generation: number | undefined, cause: LossCause): boolean {
    if (generation === undefined || generation !== this.live) return false;
    this.live = undefined;
    this.lossCounts[cause] += 1;
    return true;
  }

  /** Sessions established so far, which is also the latest generation's number. */
  get established(): number {
    return this.generations;
  }

  /** The generation currently live, or undefined when no session is. */
  get liveGeneration(): number | undefined {
    return this.live;
  }

  /** Sessions ended so far, by cause. */
  get losses(): Readonly<Record<LossCause, number>> {
    return this.lossCounts;
  }
}
