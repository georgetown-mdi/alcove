import { editorWithIdentity } from "@psi/inviterEditor";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { normalizeLinkageTermsText } from "@psi/linkageTermsText";
import { ownColumnsField } from "@psi/ownColumnsModel";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import {
  MOUNTED_CONFIGURATION_UNREAD,
  UNCONFIRMED_WRITE_ALERTS,
  termsPlacedInPart,
  withRewrittenFile,
} from "./mountedConfiguration";
import {
  canonicalLinkageKeysAndFields,
  canonicalPartnerBoundTerms,
  stepsTermsText,
} from "./loadedConfig";

import type {
  CreateAlert,
  InviterScreenAction,
  InviterScreenState,
} from "@exchange/inviterScreenModel";
import type { AlertContent } from "@components/csvIntake";
import type { ConfigurationTerms } from "./configurationHandBack";
import type { ConfigurationWrite } from "./mountedConfiguration";
import type { InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { Transport } from "@psi/transportChooser";

/** The alert of a write that is not confirmed, where one stands. */
type UnconfirmedWriteAlert = CreateAlert &
  Required<Pick<CreateAlert, "unconfirmedWrite">>;

/** The alert of `state`'s unconfirmed write, undefined where none stands. */
export function unconfirmedWriteAlert({
  createAlert,
}: Pick<InviterScreenState, "createAlert">): UnconfirmedWriteAlert | undefined {
  return createAlert?.unconfirmedWrite === undefined
    ? undefined
    : { ...createAlert, unconfirmedWrite: createAlert.unconfirmedWrite };
}

/** The alert `state` keeps once its unconfirmed write no longer counts. */
export function withoutUnconfirmedWrite(
  state: InviterScreenState,
): CreateAlert | undefined {
  return unconfirmedWriteAlert(state) === undefined
    ? state.createAlert
    : undefined;
}

/** What a read of the mounted configuration changes as it starts. While a
 * write is not confirmed, the configuration stays open under the read. */
export function readingAgain(
  state: InviterScreenState,
): Pick<InviterScreenState, "mountedConfiguration" | "createAlert"> {
  const { mountedConfiguration } = state;
  const unconfirmed = unconfirmedWriteAlert(state);
  const createAlert = unconfirmed && {
    ...unconfirmed,
    unconfirmedWrite: {
      ...unconfirmed.unconfirmedWrite,
      read: { status: "reading" as const },
    },
  };
  if (mountedConfiguration.status === "reading")
    return { mountedConfiguration, createAlert };
  if (mountedConfiguration.status !== "opened")
    return { mountedConfiguration: { status: "reading" }, createAlert };
  return {
    mountedConfiguration:
      unconfirmed === undefined
        ? { status: "reading", reopened: mountedConfiguration }
        : mountedConfiguration,
    createAlert,
  };
}

/** The alert `state` keeps once a read opened the file. */
export function alertOnceOpened(
  state: InviterScreenState,
): CreateAlert | undefined {
  const unconfirmed = unconfirmedWriteAlert(state);
  if (unconfirmed === undefined) return state.createAlert;
  const { read, beforeWrite } = unconfirmed.unconfirmedWrite;
  return read.status === "reading" && beforeWrite !== true
    ? undefined
    : {
        ...unconfirmed,
        unconfirmedWrite: { read: MOUNTED_CONFIGURATION_UNREAD },
      };
}

/** `state` once `write` was sent for the opened configuration and its answer
 * did not say whether it was made. Unchanged where the page holds no
 * configuration: none was opened, or it was closed since. One whose reopen
 * failed is still held, and one being read for the first time is until that
 * read opens no file. */
export function withUnconfirmedWrite(
  state: InviterScreenState,
  write: ConfigurationWrite,
): InviterScreenState {
  const { mountedConfiguration } = state;
  const reading =
    mountedConfiguration.status === "reading" ||
    unconfirmedWriteAlert(state)?.unconfirmedWrite.read.status === "reading";
  const configuration =
    mountedConfiguration.status === "reading"
      ? (mountedConfiguration.reopened ?? mountedConfiguration)
      : mountedConfiguration;
  if (state.loadedConfiguration === undefined && !reading) return state;
  return {
    ...state,
    mountedConfiguration: withRewrittenFile(configuration),
    createAlert: {
      ...UNCONFIRMED_WRITE_ALERTS[write],
      reopensConfiguration: true,
      unconfirmedWrite: reading
        ? { read: { status: "reading" }, beforeWrite: true }
        : { read: MOUNTED_CONFIGURATION_UNREAD },
    },
  };
}

/** What the open configuration states about the terms, every part of it an
 * argument of the one import that rebuilds the draft against the operator's own
 * columns, so they move together. It is an input to the screen for as long as
 * the configuration is open: the draft the file step seeds is derived from it
 * and the file together, for whichever file the operator commits, and only
 * discarding the configuration drops it.
 *
 * `transport` is the transport the file's own channel runs over, present only
 * where this console offers it. `metadata` and
 * `standardization` are the document's own column roles and cleaning pipeline,
 * adopted over the inference the file's headers alone would give. */
export interface LoadedConfigurationTerms {
  linkageTerms: LinkageTerms;
  ownColumns: OwnColumnsChoice;
  /** The document's `include_matching_key`, false where it states none. */
  matchingKey: boolean;
  transport?: Transport;
  metadata?: Metadata;
  standardization?: Standardization;
}

/**
 * The action a written save of `terms`, the terms `editor` built, dispatches
 * once the console opened the file again: the terms as the file now states
 * them, with the own-column and matched-key choices narrowed to them as the
 * save wrote them. Undefined where the encoding refuses the terms, which then
 * have no baseline to compare against.
 */
export function openedTermsSaved(
  editor: InviterEditor,
  terms: ConfigurationTerms,
): Extract<InviterScreenAction, { type: "opened-terms-saved" }> | undefined {
  const baseline = canonicalPartnerBoundTerms({
    metadata: editor.draft.metadata,
    ...terms,
  });
  const keys = canonicalLinkageKeysAndFields(editor);
  if (baseline === undefined || keys === undefined) return undefined;
  const { linkageTerms, metadata, standardization } = terms;
  return {
    type: "opened-terms-saved",
    terms: {
      linkageTerms,
      ownColumns:
        ownColumnsField(editor.draft.includeOwnColumns ?? "none", linkageTerms)
          .includeOwnColumns ?? "none",
      matchingKey:
        matchingKeyField(editor.draft.includeMatchingKey, linkageTerms)
          .includeMatchingKey === true,
      ...(metadata !== undefined ? { metadata } : {}),
      ...(standardization !== undefined ? { standardization } : {}),
    },
    baseline,
    keys,
    stepsText: stepsTermsText(editor),
  };
}

/** The opened configuration's terms, column roles and cleaning, where the
 * steps hold no edit of them. */
export interface OpenedTermsStanding {
  /** The file's own blocks, under the name the draft states. */
  terms: ConfigurationTerms;
  /** Whether that name is not the file's, so a start writes `terms` into it. */
  renamed: boolean;
}

/**
 * The opened configuration's terms where the steps build what it alone does:
 * the page checks none of them and restates them as the file does, since
 * `alcove exchange` judges the file. Undefined once the operator changed a
 * term, a column role or a cleaning step, and while the configuration is not
 * open, as after an open again that failed: a start then makes an invitation
 * from the steps. Another name is no such change; an empty one leaves the
 * file's.
 */
export function openedTermsStanding({
  acquired,
  editor,
  loadedConfiguration,
  loadedStepsText,
  loadedTermsFile,
  mountedConfiguration,
}: Pick<
  InviterScreenState,
  | "acquired"
  | "editor"
  | "loadedConfiguration"
  | "loadedStepsText"
  | "loadedTermsFile"
  | "mountedConfiguration"
>): OpenedTermsStanding | undefined {
  if (
    mountedConfiguration.status !== "opened" ||
    editor === undefined ||
    loadedConfiguration === undefined ||
    loadedStepsText === undefined ||
    loadedTermsFile !== acquired ||
    stepsTermsText(editor) !== loadedStepsText
  )
    return undefined;
  const { linkageTerms, metadata, standardization } = loadedConfiguration;
  const identity = normalizeLinkageTermsText(editor.draft.identity);
  const renamed =
    identity !== "" &&
    identity !== normalizeLinkageTermsText(linkageTerms.identity ?? "");
  return {
    terms: {
      linkageTerms: renamed ? { ...linkageTerms, identity } : linkageTerms,
      ...(metadata !== undefined ? { metadata } : {}),
      ...(standardization !== undefined ? { standardization } : {}),
    },
    renamed,
  };
}

/**
 * Whether the session's keys are an opened configuration's, which the partner
 * agreed to: Matching keys then withholds the built-in rule choice and offers
 * Use built-in rules in its place. Decided from content:
 * the session's keys and fields equal those of
 * {@link InviterScreenState.openedConfigurationKeys}, whatever edits led
 * there, authored keys or the guided list a Reset to defaults seeds alike.
 *
 * While the configuration is read again, or after a read that failed, the
 * last configuration's keys still count.
 */
export function keysFromOpenedConfiguration(
  state: Pick<InviterScreenState, "editor" | "openedConfigurationKeys">,
): boolean {
  const { editor, openedConfigurationKeys } = state;
  if (editor === undefined || openedConfigurationKeys === undefined)
    return false;
  return canonicalLinkageKeysAndFields(editor) === openedConfigurationKeys;
}

/** The name field once a configuration stating `identity` is opened: filled
 * from the file where it is empty or holds what an open filled in, and left as
 * the operator typed it otherwise. The draft's identity moves with it. */
export function namedFromConfiguration(
  state: InviterScreenState,
  identity: string | undefined,
): Pick<InviterScreenState, "name" | "nameFromConfiguration" | "editor"> {
  const { name, nameFromConfiguration, editor } = state;
  if (name.trim() !== "" && name !== nameFromConfiguration)
    return { name, nameFromConfiguration: undefined, editor };
  const filled = identity ?? "";
  return {
    name: filled,
    nameFromConfiguration: identity,
    editor:
      editor === undefined ? undefined : editorWithIdentity(editor, filled),
  };
}

/** The name field and the draft once the open configuration is closed: a name
 * it filled in goes with it. `inferred` is the draft the file's own headers
 * give, where one is read. */
export function namedAfterClose(
  state: InviterScreenState,
  inferred: InviterEditor | undefined,
): Pick<InviterScreenState, "name" | "nameFromConfiguration" | "editor"> {
  const name = state.name === state.nameFromConfiguration ? "" : state.name;
  const editor = inferred ?? state.editor;
  return {
    name,
    nameFromConfiguration: undefined,
    editor: editor === undefined ? undefined : editorWithIdentity(editor, name),
  };
}

/**
 * The draft an operator's edit leaves. Where the open could not place all of
 * the file's terms on the steps, setting an edit back gives what the steps
 * held and not what the file states, so the first edit counts from then on.
 */
export function afterOperatorEdit(
  { mountedConfiguration, loadedStepsText }: InviterScreenState,
  editor: InviterEditor,
): Pick<InviterScreenState, "editor" | "loadedStepsText"> {
  const counts =
    termsPlacedInPart(mountedConfiguration) &&
    stepsTermsText(editor) !== loadedStepsText;
  return { editor, loadedStepsText: counts ? undefined : loadedStepsText };
}

/** Why a committed console file's columns no longer apply, or undefined while
 * they do: they apply only while the current delimiter choice resolves and
 * equals the delimiter the file was read by. */
export function consoleColumnsStaleAlert(
  state: InviterScreenState,
): AlertContent | undefined {
  if (state.consoleSource === undefined) return undefined;
  const resolution = resolveCsvDelimiter(state.delimiterChoice);
  if (!resolution.ok)
    return {
      title: "Set a valid field delimiter",
      message:
        "The field delimiter setting is not valid, so your file's columns cannot be read by it. Fix the delimiter, then choose the file again.",
    };
  if (resolution.delimiter === state.consoleSourceDelimiter) return undefined;
  return {
    title: "Choose your file again",
    message:
      "The field delimiter changed after your file's columns were read, so those columns no longer apply. Choose the file again to read it by the new delimiter.",
  };
}
