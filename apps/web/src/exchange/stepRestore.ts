/**
 * The restore-clamp predicates for the two consoles: given a step a history entry
 * names and the backing state the console currently holds, the step that can
 * render. A browser Back or Forward can land on an entry whose work column
 * reads state a later action cleared -- an inviter `share` entry a start-over
 * emptied of its invitation, an inviter `review` entry a delimiter change
 * emptied of its file, an acceptor `launched` entry a back-to-columns recovery
 * emptied of its launch -- and rendering it would leave the operator on a blank
 * or bogus column. The invariant these encode: a step is restored only when the
 * state its work column requires still exists, else it clamps to the nearest
 * step whose backing state the clearing action left intact.
 *
 * Pure and dependency-free so the clamp is the tested boundary, pinned without
 * mounting either console.
 */

import type { AcceptorColumnsSection } from "./acceptorScreenModel";
import type { AcceptorStep } from "./acceptorModel";
import type { InviterSpineStep } from "./inviterScreenModel";
import type { SpineTarget } from "@psi/inviterModel";

/** The inviter console's work-column sections: the required spine, the Customize
 * tabs, and the two terminal surfaces. */
export type Section = SpineTarget | "share" | "save";

// Exhaustive over Section (the Record keying enforces it), so a history entry
// restored by Back/Forward is admitted only when it names a live section -- a
// stale entry from before a deploy renamed a section is ignored rather than
// rendered as an empty work column.
const SECTION_SET: Record<Section, true> = {
  file: true,
  columns: true,
  review: true,
  cleaning: true,
  keys: true,
  agreement: true,
  share: true,
  save: true,
};

function isSection(value: string): value is Section {
  return Object.hasOwn(SECTION_SET, value);
}

/** The Customize tabs, each opened from one of the spine steps. */
type CustomizeTab = Exclude<Section, InviterSpineStep | "share" | "save">;

const CUSTOMIZE_TABS: Record<CustomizeTab, true> = {
  cleaning: true,
  keys: true,
  agreement: true,
};

const SPINE_STEPS: Record<InviterSpineStep, true> = {
  file: true,
  columns: true,
  review: true,
};

/** The section a position token names, and for a Customize tab the spine step
 * it was opened from. */
interface InviterPlace {
  section: Section;
  openedFrom?: InviterSpineStep;
}

/** The inviter's position as one token: the section, and after a colon the step
 * a Customize tab was opened from, so that a browser Back or Forward into the
 * tab restores the step its link goes back to. */
export function formatInviterPosition(
  section: Section,
  openedFrom: InviterSpineStep,
): string {
  return Object.hasOwn(CUSTOMIZE_TABS, section)
    ? `${section}:${openedFrom}`
    : section;
}

/** What `token` names, or undefined where it names no live position. A Customize
 * tab without its step is an entry an earlier version wrote. */
export function parseInviterPosition(token: string): InviterPlace | undefined {
  const parts = token.split(":");
  const section = parts[0];
  const openedFrom = parts.at(1);
  if (!isSection(section) || parts.length > 2) return undefined;
  if (openedFrom === undefined) return { section };
  return Object.hasOwn(CUSTOMIZE_TABS, section) &&
    Object.hasOwn(SPINE_STEPS, openedFrom)
    ? { section, openedFrom: openedFrom as InviterSpineStep }
    : undefined;
}

/** The backing state the inviter's guarded sections read: every section past
 * `file` renders only with a read file and the draft seeded from it, `share`
 * also needs a live invitation, and `save` a CLI transport. */
interface SectionPreconditions {
  hasFile: boolean;
  hasInvitation: boolean;
  isCliTransport: boolean;
}

/** The section to restore for `requested`: the section itself when its backing
 * state still exists. Without a file -- dropped by a delimiter change under the
 * columns, or by a refused read -- only `file` can render. With one, a `share`
 * or `save` entry whose own state is gone settles on `review`, the nearest step
 * whose state (the loaded file and derived terms) a start-over leaves intact. */
export function restorableSection(
  requested: Section,
  preconditions: SectionPreconditions,
): Section {
  if (requested !== "file" && !preconditions.hasFile) return "file";
  if (requested === "share" && !preconditions.hasInvitation) return "review";
  if (requested === "save" && !preconditions.isCliTransport) return "review";
  return requested;
}

/** The acceptor's position as one token: a step, or on the columns step its
 * Cleaning tab, so a browser Back/Forward restores the exact surface. */
export type AcceptorPosition = AcceptorStep | "columns:cleaning";

/** The step and sub-section a position token names. */
interface AcceptorPlace {
  step: AcceptorStep;
  columnsSection: AcceptorColumnsSection;
}

// Exhaustive over AcceptorPosition (the Record keying enforces it): the
// positions a history entry restored by Back/Forward is allowed to name.
const ACCEPTOR_PLACES: Record<AcceptorPosition, AcceptorPlace> = {
  review: { step: "review", columnsSection: "columns" },
  consent: { step: "consent", columnsSection: "columns" },
  columns: { step: "columns", columnsSection: "columns" },
  "columns:cleaning": { step: "columns", columnsSection: "cleaning" },
  launched: { step: "launched", columnsSection: "columns" },
};

/** The position token of a step and its sub-section. */
export function formatAcceptorPosition(
  step: AcceptorStep,
  columnsSection: AcceptorColumnsSection,
): AcceptorPosition {
  return step === "columns" && columnsSection === "cleaning"
    ? "columns:cleaning"
    : step;
}

/** The step and sub-section `token` names, or undefined where it names no
 * live position: a stale entry from before a deploy renamed one. */
export function parseAcceptorPosition(
  token: string,
): AcceptorPlace | undefined {
  return Object.hasOwn(ACCEPTOR_PLACES, token)
    ? ACCEPTOR_PLACES[token as AcceptorPosition]
    : undefined;
}

/** The acceptor's position tokens past its review step. */
const PAST_ACCEPTOR_REVIEW: ReadonlySet<string> = new Set([
  "consent",
  "columns",
  "columns:cleaning",
  "launched",
]) satisfies ReadonlySet<AcceptorPosition>;

/** The acceptor's position tokens that render the admitted rows. */
const ACCEPTOR_ROWS_STEPS: ReadonlySet<string> = new Set([
  "columns",
  "columns:cleaning",
  "launched",
]) satisfies ReadonlySet<AcceptorPosition>;

/** The position token to restore for `token`: the token itself when its backing
 * state still exists. `launched` reads the run the launch drives, which a
 * back-to-columns recovery clears, so without a launch it settles on `columns`
 * -- the nearest step whose state (the acquired file and confirmed columns)
 * that recovery leaves intact. Every step the launch has not yet reached reads
 * what the review step committed when the operator continued from it, which an
 * edit there voids, so without that commit it settles on `review`. The columns
 * step reads the rows the consent gate admitted, which choosing another file
 * clears, so without them it settles on `consent`. */
export function restorablePosition(
  token: string,
  preconditions: {
    hasLaunch: boolean;
    reviewCommitted: boolean;
    hasAcquired: boolean;
  },
): string {
  if (token === "launched" && preconditions.hasLaunch) return token;
  if (PAST_ACCEPTOR_REVIEW.has(token) && !preconditions.reviewCommitted)
    return "review";
  if (ACCEPTOR_ROWS_STEPS.has(token) && !preconditions.hasAcquired)
    return "consent";
  if (token === "launched") return "columns";
  return token;
}
