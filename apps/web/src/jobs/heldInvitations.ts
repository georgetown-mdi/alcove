/**
 * The invitations the console's CLI reviewed, held in memory under an
 * unguessable reference until an acceptance takes one: the browser carries
 * the reference, never the invitation, and the console hands the held text
 * to `alcove accept` without reading it. Contract:
 * docs/spec/SERVER_JOB_API.md, "An invitation the console holds".
 */

import { randomUUID } from "node:crypto";

import type { ReviewedInvitation } from "@alcove/cli-contract";

/** A reviewed invitation: the `invitationText` the CLI reviewed, and what
 * its review line stated of it. */
export interface HeldInvitation {
  invitationText: string;
  review: ReviewedInvitation;
  demoSiteLink: boolean;
}

/** The held invitations, by reference. A restart forgets them all. */
export class HeldInvitations {
  private readonly held = new Map<string, HeldInvitation>();

  /** `newReference` makes each new reference; a test passes fixed ones. */
  constructor(private readonly newReference: () => string = randomUUID) {}

  /** Hold `invitation`, returning the new reference it is held under. */
  hold(invitation: HeldInvitation): string {
    const reference = this.newReference();
    this.held.set(reference, invitation);
    return reference;
  }

  /** Hold `invitation` again under the `reference` it was dropped from. */
  restore(reference: string, invitation: HeldInvitation): void {
    this.held.set(reference, invitation);
  }

  /** The invitation held under `reference`, if any. */
  get(reference: string): HeldInvitation | undefined {
    return this.held.get(reference);
  }

  /** Stop holding the invitation under `reference`. */
  drop(reference: string): void {
    this.held.delete(reference);
  }
}
