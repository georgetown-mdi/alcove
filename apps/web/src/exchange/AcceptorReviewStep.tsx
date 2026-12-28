import { Alert, Button, Text } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { AllowedRelaysField } from "@components/AllowedRelaysField";
import { InvitationTerms } from "@components/InvitationTerms";
import { alertRoleFor } from "@theme";
import styles from "@styles/app.module.css";

import type { ReactNode, RefObject } from "react";
import type { AcceptableInvitation } from "@psi/acceptInvitation";

/** The review step's Allowed relays, as the screen holds them. */
export interface AcceptorAllowedRelays {
  value: string;
  error: string | undefined;
  /** Whether the field is fixed on the list a launch took. */
  fixed: boolean;
  onChange: (text: string) => void;
  /** Why Start returned to this step; undefined where it did not. */
  startReturned: string | undefined;
  startReturnedRef: RefObject<HTMLDivElement | null>;
}

/** What stops this accept at the review step, in place of Continue. */
export interface AcceptorReviewBlock {
  title: string;
  message: string;
  color: "warn" | "error";
}

/** What each app's review step takes from the screen and passes on. */
export interface AcceptorReviewStepProps {
  invitation: AcceptableInvitation;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** This party's own duplicate-matching control. Absent where it is not
   * offered. */
  acceptorDeduplicate?: {
    value: boolean;
    onChange: (deduplicate: boolean) => void;
  };
  /** Why the run refuses the pair of duplicate-matching settings, which holds
   * Continue; undefined where it takes them. */
  pairRefusal: string | undefined;
  /** The list the terms mark the invitation's TURN urls by; undefined marks
   * none. */
  markedAllowedRelays: ReadonlyArray<string> | undefined;
  /** Absent where the field is not offered. */
  allowedRelays?: AcceptorAllowedRelays;
  block: AcceptorReviewBlock | undefined;
  blockRef: RefObject<HTMLDivElement | null>;
  onContinue: () => void;
}

/**
 * Step 1 of the accept: the partner's terms, the settings that decide how the
 * run connects, the offer of signed receipts, and Continue. Each app passes in
 * its own settings and offer, and states what holds Continue.
 */
export function AcceptorReviewStep({
  invitation,
  headingRef,
  acceptorDeduplicate,
  pairRefusal,
  markedAllowedRelays,
  allowedRelays,
  block,
  blockRef,
  onContinue,
  settings,
  allowedRelaysGuideUrl,
  signingOffer,
  heldText,
  taken = false,
}: AcceptorReviewStepProps & {
  /** What the app shows between the terms and the Allowed relays. */
  settings: ReactNode;
  allowedRelaysGuideUrl: string;
  /** The offer of signed receipts, or the signing key this side has. */
  signingOffer: ReactNode;
  /** Why Continue waits, beside `pairRefusal`; undefined where it does not. */
  heldText: string | undefined;
  /** Whether a saved exchange took the invitation on this step, which then
   * offers nothing more for it. */
  taken?: boolean;
}) {
  return (
    <>
      <p className={styles.eyebrow}>Step 1 of 3</p>
      <InvitationTerms
        linkageTerms={invitation.terms.linkageTerms}
        expires={invitation.terms.expires}
        inviterRetainsFiles={invitation.terms.inviterRetainsFiles}
        connectionEndpoint={invitation.terms.connectionEndpoint}
        {...(acceptorDeduplicate !== undefined
          ? {
              acceptorDeduplicate: {
                ...acceptorDeduplicate,
                ...(pairRefusal !== undefined ? { refusal: pairRefusal } : {}),
              },
            }
          : {})}
        perspective="review"
        headingOrder={1}
        headingRef={headingRef}
        allowedRelays={markedAllowedRelays}
      />
      {settings}
      {allowedRelays !== undefined && (
        <>
          <AllowedRelaysField
            value={allowedRelays.value}
            error={allowedRelays.error}
            fixed={allowedRelays.fixed}
            liveError
            onChange={allowedRelays.onChange}
            guideUrl={allowedRelaysGuideUrl}
            mt="md"
          />
          {allowedRelays.startReturned !== undefined && (
            <Alert
              role="note"
              color="warn"
              icon={<IconAlertCircle aria-hidden />}
              ref={allowedRelays.startReturnedRef}
              tabIndex={-1}
              mt="md"
            >
              {allowedRelays.startReturned}
            </Alert>
          )}
        </>
      )}
      {signingOffer}
      {/* This console cannot run this endpoint's shape, or no acceptance
          can run these terms: stop here, before consent or intake, with a
          state naming what the operator can do rather than a doomed
          run. */}
      {taken ? null : block !== undefined ? (
        <Alert
          color={block.color}
          role={alertRoleFor(block.color)}
          icon={<IconAlertCircle aria-hidden />}
          title={block.title}
          ref={blockRef}
          tabIndex={-1}
          mt="md"
        >
          {block.message}
        </Alert>
      ) : (
        <div className={styles.workFoot}>
          <Button
            onClick={onContinue}
            disabled={pairRefusal !== undefined || heldText !== undefined}
          >
            Continue: consent &amp; your file
          </Button>
          {/* The reason beside the disabled button, since the pair that
              produced it sits inside a collapsible disclosure the
              operator may have closed again. */}
          {pairRefusal !== undefined && (
            <Text size="sm" c="dimmed" mt="xs">
              Resolve the duplicate-matching settings in the terms above to
              continue.
            </Text>
          )}
          {heldText !== undefined && (
            <Text size="sm" c="dimmed" mt="xs">
              {heldText}
            </Text>
          )}
        </div>
      )}
    </>
  );
}
