/**
 * The invitations the console's CLI reviewed, held in memory under an
 * unguessable reference until an acceptance takes one: the browser carries
 * the reference, never the invitation, and the console hands the held text
 * to `alcove accept` without reading it. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "An invitation the console holds".
 */

import { randomUUID } from "node:crypto";

import { readInvitationText } from "@alcove/core/config/invitation";

import { acceptedInvitationIdOf } from "./workingFolderExchangeFiles";

import type {
  ReviewedInvitation,
  ReviewedKeptConfiguration,
} from "@alcove/cli-contract";

/** A reviewed invitation: the `invitationText` the CLI reviewed, what its
 * review line stated of it, over an `alcove.yaml` kept in the working folder
 * what accepting would change (`keptConfiguration`), and `invitationId`, the
 * digest of the encoded invitation core's reader finds in the text
 * ({@link acceptedInvitationIdOf}), which the same invitation states whatever
 * text surrounds it. */
export interface HeldInvitation {
  invitationText: string;
  invitationId: string;
  review: ReviewedInvitation;
  demoSiteLink: boolean;
  keptConfiguration?: ReviewedKeptConfiguration;
}

/** What {@link HeldInvitations.hold} takes: it reads the id itself. */
export type ReviewedInvitationText = Omit<HeldInvitation, "invitationId">;

/** The held invitations, by reference. A restart forgets them all. */
export class HeldInvitations {
  private readonly held = new Map<string, HeldInvitation>();

  /** `newReference` makes each new reference; a test passes fixed ones. */
  constructor(private readonly newReference: () => string = randomUUID) {}

  /**
   * Hold `invitation`, returning the new reference it is held under.
   *
   * The text is read trimmed, as the CLI reads an `@`-file.
   *
   * @throws {Error} when core's reader finds no invitation in the text, which
   *   the CLI's review of it already read.
   */
  hold(invitation: ReviewedInvitationText): string {
    const reading = readInvitationText(invitation.invitationText.trim());
    if (reading.kind === "refused")
      throw new Error("a reviewed invitation text holds no invitation");
    const reference = this.newReference();
    this.held.set(reference, {
      ...invitation,
      invitationId: acceptedInvitationIdOf(reading.invitation),
    });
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
