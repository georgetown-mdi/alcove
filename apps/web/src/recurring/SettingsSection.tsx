import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { DisclosureSection } from "@components/DisclosureSection";
import { StatusRegion } from "@components/StatusRegion";

import type { ReactNode, Ref } from "react";

/** The sections of a saved exchange's page that are closed on arrival, by the
 * title a failure's text names them with. */
export type SettingsSectionTitle =
  | "Run schedule"
  | "Configuration"
  | "Change terms"
  | "Connection settings"
  | "Local settings"
  | "Accounting of disclosures";

/** The text of every failure the page shows. A section one of them names is
 * opened ({@link SettingsSection}). */
export const ShownFailures = createContext<ReadonlyArray<string>>([]);

const OpenSection = createContext<() => void>(() => undefined);

/** What `opens` counts as among the reasons a section is asked for; no
 * failure's text is empty. */
const OPENS_REASON = "";

/**
 * A section of a saved exchange's page, closed until it is asked for: by the
 * operator, by `opens`, by a shown failure whose text names it
 * ({@link ShownFailures}), or by an alert or status line inside it
 * ({@link OpensSection}). `opens` and each such failure open it when they are
 * new since the last render, so one that only lasts does not reopen a section
 * the operator closed. `notices` shows whether it is open or closed. What is
 * inside keeps running while it is closed, so an edit typed there still holds
 * an app update back.
 */
export function SettingsSection({
  title,
  label = title,
  failureNames = [title],
  summary,
  notices,
  opens = false,
  headingOrder = 2,
  headingRef,
  children,
}: {
  title: SettingsSectionTitle;
  /** What the toggle says, where that is not the title. */
  label?: string;
  /** The words a failure's text may name the section by, matched as written. */
  failureNames?: ReadonlyArray<string>;
  /** The section's state, beside the title while it is closed. */
  summary?: ReactNode;
  notices?: ReactNode;
  opens?: boolean;
  headingOrder?: 2 | 3;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const named = useContext(ShownFailures).filter((text) =>
    failureNames.some((name) => text.includes(name)),
  );
  const reasons = new Set(opens ? [OPENS_REASON, ...named] : named);
  const [open, setOpen] = useState(reasons.size > 0);
  const [lastReasons, setLastReasons] = useState(reasons);
  const added = [...reasons].some((reason) => !lastReasons.has(reason));
  if (added || reasons.size !== lastReasons.size) {
    setLastReasons(reasons);
    if (added) setOpen(true);
  }
  const openSection = useCallback(() => setOpen(true), []);
  return (
    <DisclosureSection
      label={label}
      summary={summary}
      notices={notices}
      open={open}
      onToggle={setOpen}
      headingOrder={headingOrder}
      headingRef={headingRef}
      runsWhileClosed
    >
      <OpenSection.Provider value={openSection}>
        {children}
      </OpenSection.Provider>
    </DisclosureSection>
  );
}

/** Opens the section it is in when it appears. It goes inside an alert that
 * can show while the section is closed. */
export function OpensSection() {
  const open = useContext(OpenSection);
  useEffect(open, [open]);
  return null;
}

/** A {@link StatusRegion} that opens the section it is in for each line that
 * appears in it. */
export function SectionStatus({ children }: { children: ReactNode }) {
  return (
    <>
      {Children.map(children, (line) => line && <OpensSection />)}
      <StatusRegion>{children}</StatusRegion>
    </>
  );
}
