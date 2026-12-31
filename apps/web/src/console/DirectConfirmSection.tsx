import { useId, useMemo } from "react";

import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  Radio,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertCircle, IconInfoCircle } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";

import { LinkageStrategySchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { holdsPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";

import { ColumnChips } from "@components/ColumnChips";
import { InvitationTerms } from "@components/InvitationTerms";
import { SpokenAlert } from "@components/SpokenAlert";
import { unlinkableFileAlert } from "@components/UnlinkableFileAlert";
import { useOnlineStatus } from "@components/useOnlineStatus";

import {
  IDENTITY_CONTROL_CHAR_PATTERN,
  IDENTITY_DIRECTION_CHAR_PATTERN,
  MAX_IDENTITY_LENGTH,
} from "@alcove/console-job-api/intentSchemas";
import {
  LINKAGE_STRATEGY_LABEL,
  LINKAGE_STRATEGY_OPTION_COPY,
  SINGLE_PASS_DISCLOSURE_TITLE,
  SINGLE_PASS_TERMS_STATEMENT,
} from "@psi/linkageStrategyChoice";
import { overlongColumnsAlert, sanitizedColumnsAlert } from "@psi/columnNames";
import { DISCLOSURE_LABELS } from "@psi/metadataEditing";

import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";

import styles from "@styles/app.module.css";

import {
  DEDUPLICATE_CONTROL_DESCRIPTION,
  DEDUPLICATE_CONTROL_LABEL,
} from "@psi/deduplicateChoice";
import { FileProfileSummary } from "./ServerFilePicker";

import {
  DEFAULT_PREVIEW_IDENTITY,
  DIRECT_DEDUPLICATE_SIDE_NOTICE,
  DIRECT_LESS_CERTAIN_REMEDY,
  DIRECT_LINKAGE_STRATEGY_AGREEMENT_NOTICE,
  DIRECT_RECOGNIZED_COLUMNS_NOTICE,
  DIRECT_RULE_SELECTION_NOTICE,
  directBothSidedDeduplicateNotice,
  directHeldBackColumns,
  directRecordIdentifierNotice,
  previewInferredTerms,
} from "./directExchangeModel";

import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { ReactNode } from "react";

/**
 * The direct-exchange confirm screen: the committed file's identity and shape, the
 * optional identity field, the linkage-strategy and deduplicate choices, the
 * browser-side preview of the terms the file is EXPECTED to produce, the two fixed
 * symmetry notices, and the trust-model affirmation that gates the start.
 *
 * The strategy and this party's `deduplicate` are authored here rather than on the
 * server step because they are terms rather than connection settings: each
 * reshapes the very terms previewed below them, and selecting single-pass includes
 * the disclosure note the invitation flow's own authoring control presents. The two
 * differ in what agreement they need -- the strategy is a mandatory-consistency
 * term both parties must select alike, while each party's `deduplicate` is its own
 * -- so each control states which it is.
 *
 * The terms preview is read-only. It is computed from the file's columns exactly as
 * the CLI's zero-setup command infers them ({@link previewInferredTerms}) and shown
 * through {@link InvitationTerms} under the self-terms "proposing" framing -- not a
 * consent capture. The CLI re-infers over the real file at run time, so a file
 * edited between preview and run desyncs from what runs, caught by the runtime
 * two-party terms check; the copy states this rather than asserting the preview as
 * authoritative.
 *
 * The affirmation mirrors the CLI's transport-only-trust warning in a non-alarm
 * tone and gates the start behind a single unchecked-by-default checkbox. The host-key
 * fingerprint confirmation stays in the server-authoring step, where the real
 * defense lives; this affirmation is the trust acknowledgement, not a second pin.
 */
export function DirectConfirmSection({
  profile,
  csvDelimiter,
  identity,
  onIdentity,
  linkageStrategy,
  onLinkageStrategy,
  deduplicate,
  onDeduplicate,
  affirmed,
  onAffirm,
  onRun,
  onBack,
  running,
  startWarning,
}: {
  profile: ProfiledJobInput;
  /** The field delimiter the file was profiled, and is run, by. */
  csvDelimiter: string | undefined;
  /** The optional operator identity, threaded to the run's `--identity`. */
  identity: string;
  onIdentity: (value: string) => void;
  /** The strategy the keys run under, threaded to the run's
   * `--linkage-strategy` and applied over the previewed terms. */
  linkageStrategy: LinkageStrategy;
  onLinkageStrategy: (strategy: LinkageStrategy) => void;
  /** This party's own side of the matching cardinality, threaded to the run's
   * `--deduplicate` and applied over the previewed terms. */
  deduplicate: boolean;
  onDeduplicate: (value: boolean) => void;
  /** Whether the trust affirmation is checked -- the start gate. */
  affirmed: boolean;
  onAffirm: (checked: boolean) => void;
  onRun: () => void;
  onBack: () => void;
  /** Whether a run has already started (disables Start exchange so a second press cannot
   * race the first). */
  running: boolean;
  /** A warning shown above the start control, which holds nothing back. */
  startWarning?: ReactNode;
}) {
  // The preview depends on the columns and the chosen strategy, not the identity:
  // the inferred keys, fields, and disclosed set are column-derived, and the
  // identity is not shown in the "proposing" framing (it only attributes the
  // disclosure record and rides the run). Memoized on the profile (stable per
  // committed file) so a keystroke in the identity field does not rebuild the terms
  // panel and reset its collapsed sections.
  const preview = useMemo(
    () =>
      previewInferredTerms(
        profile.columns,
        DEFAULT_PREVIEW_IDENTITY,
        linkageStrategy,
        deduplicate,
      ),
    [profile, linkageStrategy, deduplicate],
  );

  // What the run refuses if the partner declares the term too: the
  // both-sided deduplicate refusal, read from the same boundary the run
  // resolves the joint cardinality at. It states a consequence rather than
  // holding the start: this spine reads no partner declaration, so a one-sided
  // pair -- which runs under either strategy -- is the operator's to choose.
  const bothSidedNotice = directBothSidedDeduplicateNotice(
    preview.linkageTerms,
  );

  // A direct run is a live two-party session against the agreed server, dialled
  // by the console sharing this machine, so a device reporting no network
  // cannot conduct it. Naming that here beats pressing Start exchange into an opaque
  // connection failure. Only the offline direction is gated -- being online is no
  // promise the partner is there (see @utils/networkStatus).
  const online = useOnlineStatus();

  const unlinkable =
    preview.refusal === undefined
      ? undefined
      : unlinkableFileAlert(preview.refusal);

  // A column this file sends whose name is too long to transmit. The console would
  // refuse the run at data preparation, so it is refused here where the operator can
  // still act on it, in the same words the invitation seats use. This spine has no
  // disclosure control -- every non-linkage column is sent -- so the remedy it
  // offers is a shorter header; the copy below already points at the invitation
  // flow for choosing which columns are shared.
  const overlongAlert =
    preview.overlongDisclosedColumns.length > 0
      ? overlongColumnsAlert(preview.overlongDisclosedColumns, {
          canWithhold: false,
        })
      : undefined;

  // What the parse removed from this file's header, stated on the screen the
  // operator confirms the run from: the names below are the stripped ones, and
  // this spine has no earlier surface that outlives the file step. Its terms
  // come from the header alone, so no declared name is left to mention.
  const sanitizedNotice =
    profile.sanitizedColumnPositions.length > 0
      ? sanitizedColumnsAlert(profile.sanitizedColumnPositions, {
          declaredNames: false,
        })
      : undefined;

  // Client-side guard mirroring the intent schema's identity contract, validated
  // on the value the run actually sends (the trimmed label; a blank field omits
  // identity and the run names no party, so it is not an error). Naming the fault
  // at the field keeps a label the schema refuses -- a leading dash, an over-long
  // value, a control character, a text-direction character, or a pasted private
  // key -- from reaching the server as an opaque 400 that failureFor would
  // misattribute to the file or SFTP destination -- the shared contract's own
  // rules, which this guard cannot loosen. Each rule gets its own words: they
  // refuse different values, and an operator fixing one is not told about the
  // others.
  const trimmedIdentity = identity.trim();
  const identityError =
    trimmedIdentity.length === 0
      ? undefined
      : trimmedIdentity.startsWith("-")
        ? "Identity cannot begin with a dash"
        : trimmedIdentity.length > MAX_IDENTITY_LENGTH
          ? `Identity cannot exceed ${MAX_IDENTITY_LENGTH} characters`
          : IDENTITY_CONTROL_CHAR_PATTERN.test(trimmedIdentity)
            ? "Identity cannot contain control characters (a line break or a tab, for instance)"
            : IDENTITY_DIRECTION_CHAR_PATTERN.test(trimmedIdentity)
              ? "Identity cannot contain text-direction characters (a right-to-left override, for instance)"
              : holdsPrivateKeyMaterial(trimmedIdentity)
                ? "Identity cannot contain a private key (a PEM key block, for instance)"
                : undefined;

  // Why the start is held, stated under the button that is.
  const blockedReason = !online
    ? OFFLINE_EXCHANGE_REASON
    : unlinkable !== undefined || overlongAlert !== undefined
      ? "This file cannot be run as it is. The error above says what to change."
      : identityError !== undefined
        ? "Correct your identity above to start."
        : !affirmed
          ? "To start, check the box above that says you trust the server and your partner."
          : undefined;
  const blockedReasonId = useId();

  const heldBack = directHeldBackColumns(preview);
  const heldBackCaptionId = useId();

  return (
    <Stack gap="lg">
      <div>
        <h1 tabIndex={-1}>Confirm and start</h1>
        <Text size="sm" c="dimmed">
          Alcove read your file and inferred the terms below - what your file is
          expected to contribute. The exchange re-reads the file when it runs,
          so if you edit it after this preview the run uses the edited file (a
          mismatch stops the exchange before any records are compared).
        </Text>
      </div>

      <section aria-label="Your file">
        <h2>Your file</h2>
        <FileProfileSummary profile={profile} csvDelimiter={csvDelimiter} />
      </section>

      <TextInput
        label="Your identity (optional)"
        description="The name your partner sees, and what names you in the disclosure record. Omitted if blank - your partner and the record then show that no name was given."
        value={identity}
        onChange={(event) => onIdentity(event.currentTarget.value)}
        error={identityError}
      />

      <Stack gap="sm">
        <Radio.Group
          label={LINKAGE_STRATEGY_LABEL}
          description={DIRECT_LINKAGE_STRATEGY_AGREEMENT_NOTICE}
          value={linkageStrategy}
          // Parsed rather than trusted so a Radio value literal drifting from the
          // enum throws loudly instead of typechecking clean.
          onChange={(value) =>
            onLinkageStrategy(LinkageStrategySchema.parse(value))
          }
        >
          <Radio
            value="cascade"
            label={LINKAGE_STRATEGY_OPTION_COPY.cascade.label}
            description={LINKAGE_STRATEGY_OPTION_COPY.cascade.description}
            mt="xs"
          />
          <Radio
            value="single-pass"
            label={LINKAGE_STRATEGY_OPTION_COPY["single-pass"].label}
            description={
              LINKAGE_STRATEGY_OPTION_COPY["single-pass"].description
            }
            mt="xs"
          />
        </Radio.Group>
        {runsSinglePassLink(preview.linkageTerms) && (
          <Alert color="info" title={SINGLE_PASS_DISCLOSURE_TITLE}>
            {/* The terms preview below states it whenever it shows. */}
            {unlinkable !== undefined && SINGLE_PASS_TERMS_STATEMENT}
          </Alert>
        )}
      </Stack>

      <Stack gap="sm">
        <Checkbox
          checked={deduplicate}
          onChange={(event) => onDeduplicate(event.currentTarget.checked)}
          label={DEDUPLICATE_CONTROL_LABEL}
          description={DEDUPLICATE_CONTROL_DESCRIPTION}
        />
        <Text size="sm" c="dimmed">
          {DIRECT_DEDUPLICATE_SIDE_NOTICE}
        </Text>
        {bothSidedNotice !== undefined && (
          <Alert
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title="If your partner sets this too, the exchange stops"
          >
            {bothSidedNotice}
          </Alert>
        )}
      </Stack>

      {overlongAlert !== undefined && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title={overlongAlert.title}
        >
          {overlongAlert.message}
        </SpokenAlert>
      )}

      {sanitizedNotice !== undefined && (
        <Alert
          role="note"
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          title={sanitizedNotice.title}
        >
          {sanitizedNotice.message}
        </Alert>
      )}

      <section aria-label="Inferred terms">
        {unlinkable === undefined ? (
          <InvitationTerms
            linkageTerms={preview.linkageTerms}
            allowedRelays={undefined}
            partnerDeclaresOwnDeduplicate
            perspective="proposing"
            headingOrder={2}
            framing={{
              heading: "Terms your file produces",
              intro:
                "These are the terms Alcove inferred from your own file. " +
                "There is no invitation for your partner to review or consent to.",
            }}
            lessCertainRemedy={DIRECT_LESS_CERTAIN_REMEDY}
          />
        ) : (
          <SpokenAlert
            color="error"
            icon={<IconAlertCircle aria-hidden />}
            title={unlinkable.title}
          >
            {unlinkable.message}
          </SpokenAlert>
        )}
      </section>

      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {directRecordIdentifierNotice(preview.metadata)}
        </Text>
        <Text size="sm" c="dimmed">
          {DIRECT_RULE_SELECTION_NOTICE}
        </Text>
        <Text size="sm" c="dimmed">
          {DIRECT_RECOGNIZED_COLUMNS_NOTICE}
        </Text>
        {heldBack.names.length > 0 && (
          <Stack gap="xs">
            <Text size="sm" fw={600} id={heldBackCaptionId}>
              Columns held back from your file
            </Text>
            <ColumnChips
              columns={heldBack.names}
              labelledBy={heldBackCaptionId}
            />
            <Text size="sm">
              To send one, change its name in your file to one Alcove does not
              recognize, such as address_text, then go back to Your file and
              press &apos;Read again&apos;. Or use the{" "}
              <Anchor component={Link} to="/exchange" inherit>
                invitation flow
              </Anchor>{" "}
              and, under Matching &amp; sharing, set the column to &apos;
              {DISCLOSURE_LABELS.payload}&apos;.
            </Text>
            {heldBack.labelWarning !== undefined && (
              <Text size="sm">{heldBack.labelWarning}</Text>
            )}
          </Stack>
        )}
        <Text size="sm" c="dimmed">
          Terms are read from your file automatically. To choose which columns
          match or are shared, use the{" "}
          <Anchor component={Link} to="/exchange" inherit>
            invitation flow
          </Anchor>{" "}
          instead.
        </Text>
        <Text size="sm" c="dimmed">
          Your partner runs the same step against their own file. Neither file
          is sent to the other. If the two files produce different terms, the
          exchange stops before any records are compared.
        </Text>
      </Stack>

      <div className={styles.callout}>
        <Text size="sm">
          This run writes a disclosure record of exactly what your file
          contributed, which you download and keep.
        </Text>
        <Checkbox
          mt="sm"
          checked={affirmed}
          onChange={(event) => onAffirm(event.currentTarget.checked)}
          label={
            "I trust the server my partner and I agreed on, and I trust my " +
            "partner. This exchange is protected only by the connection to that " +
            "server - it uses no shared secret and no separate encryption, so " +
            "the server's administrator is trusted with the traffic."
          }
        />
        <Text size="sm" c="dimmed" mt="sm">
          Want protection that does not depend on the server?{" "}
          <Anchor component={Link} to="/exchange" inherit>
            Set up an exchange with an invitation
          </Anchor>{" "}
          instead.
        </Text>
      </div>

      <Stack gap="sm">
        {startWarning}
        <Group>
          <Button
            onClick={onRun}
            disabled={running || blockedReason !== undefined}
            aria-describedby={
              blockedReason === undefined ? undefined : blockedReasonId
            }
          >
            Start exchange
          </Button>
          <Button variant="default" onClick={onBack}>
            Back
          </Button>
        </Group>
        {/* Mounted with or without a reason, so one that appears is spoken. */}
        <Text id={blockedReasonId} size="sm" c="dimmed" role="status">
          {blockedReason}
        </Text>
      </Stack>
    </Stack>
  );
}
