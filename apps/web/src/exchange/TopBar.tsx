import { Stepper, VisuallyHidden } from "@mantine/core";

import { NewTabNote } from "@components/NewTabLink";
import { SpokenSpace } from "@components/SpokenSpace";
import styles from "@styles/app.module.css";
import { useNarrowViewport } from "./narrowViewport";
import { userGuideUrl } from "./userGuide";

import type { RailStep } from "@psi/rail";

/**
 * The Stepper's active index for {@link RailStep} steps that hold no
 * `current` entry -- the Customize tabs, where the step the operator came
 * from stays visually done rather than jumping back to current. Mirrors the
 * done-count rule except when every step is done, where the whole spine
 * should render completed rather than parking on the last step.
 */
function activeIndex(steps: ReadonlyArray<RailStep>): number {
  const current = steps.findIndex((step) => step.state === "current");
  if (current !== -1) return current;
  const doneCount = steps.filter((step) => step.state === "done").length;
  return doneCount;
}

/** Renders a Stepper.Step, which is a button by default, as plain text. */
const PLAIN_STEP = { component: "div" };

/**
 * The console's top-bar Stepper, rendered from a {@link RailStep} spine or
 * timeline without changing the pure model: a step is a button exactly when
 * it is done and has `onSelect` (the post-create timelines have no
 * `onSelect` at all, so they render zero interactive steps regardless of
 * state), and plain text otherwise. Only the model-`current` step has
 * `aria-current="step"`. The three states read at a glance through Mantine's
 * step indicators -- a filled checkmark for done, which the step says in
 * words, an accent-ringed number for current (its label emboldened as well), a
 * muted number for pending.
 */
function StepRail({ steps }: { steps: ReadonlyArray<RailStep> }) {
  return (
    <Stepper
      size="xs"
      active={activeIndex(steps)}
      onStepClick={(index) => steps[index]?.onSelect?.()}
      classNames={{
        root: styles.topBarStepper,
        step: styles.topBarStep,
        stepLabel: styles.topBarStepLabel,
      }}
    >
      {steps.map((step, index) => {
        const selectable = step.state === "done" && step.onSelect !== undefined;
        return (
          <Stepper.Step
            key={step.label}
            {...(selectable ? {} : PLAIN_STEP)}
            label={
              step.state === "done" ? (
                <>
                  {step.label}
                  <VisuallyHidden>, completed</VisuallyHidden>
                </>
              ) : (
                step.label
              )
            }
            icon={
              <>
                {index + 1}
                <SpokenSpace />
              </>
            }
            allowStepSelect={selectable}
            aria-current={step.state === "current" ? "step" : undefined}
          />
        );
      })}
    </Stepper>
  );
}

/**
 * The narrow-viewport spine: the full Stepper compresses to a one-line strip
 * naming the current position ("Step 2 of 3 - Matching & sharing"), the USWDS
 * step-indicator small variant. The strip is plain text -- no step is a link
 * here -- so it never precedes the collapsible share bar as an interactive
 * element. The "N/M" badge is a decorative echo, hidden from assistive tech
 * since the sentence already states the position.
 */
function StepStrip({ steps }: { steps: ReadonlyArray<RailStep> }) {
  // activeIndex returns steps.length when every step is done, so clamp to the
  // last real step before naming it.
  const position = Math.min(activeIndex(steps), steps.length - 1);
  const humanPosition = position + 1;
  return (
    <p className={styles.stepStrip}>
      <span>
        Step {humanPosition} of {steps.length} - {steps[position].label}
      </span>
      <span className={styles.mono} aria-hidden="true">
        {humanPosition}/{steps.length}
      </span>
    </p>
  );
}

/** The link to the step-by-step instructions: in the {@link TopBar} on a wide
 * layout, below the ledger on a narrow one ({@link WorkShell}). Opens in a new
 * tab. */
export function HelpLink() {
  return (
    <a
      className={styles.topBarHelp}
      href={userGuideUrl()}
      target="_blank"
      rel="noreferrer"
    >
      Help
      <NewTabNote />
    </a>
  );
}

/**
 * The console's top bar: the wordmark linking home, a `<nav>` landmark named
 * by `navLabel` wrapping the required-spine or protocol-timeline Stepper, and
 * the right-aligned transport note and Help link -- pure wayfinding; the
 * optional Customize surfaces live on the disclosure ledger. See {@link
 * WorkShell}.
 *
 * The wordmark is a plain anchor because the leave-page prompt is the
 * browser's `beforeunload` ({@link useUnloadGuard}), which only a full
 * navigation arms.
 *
 * At or below the narrow cut-over the Stepper compresses to a {@link
 * StepStrip}; the switch is by conditional render, not `display`, so only one
 * spine is ever in the accessibility tree. The wordmark is plain text there and
 * Help moves below the ledger ({@link WorkShell}) so the ledger's share bar
 * stays the page's first interactive element.
 */
export function TopBar({
  navLabel,
  steps,
  transportNote,
}: {
  navLabel: string;
  steps: ReadonlyArray<RailStep>;
  /** The right-aligned transport note ("Browser" / "SFTP" / "Shared
   * directory"), shown once the exchange's channel is fixed. */
  transportNote?: string;
}) {
  const narrow = useNarrowViewport();
  return (
    <div className={styles.topBar}>
      {narrow ? (
        <div className={styles.wordmark}>Alcove</div>
      ) : (
        <a href="/" className={styles.wordmark} aria-label="Alcove home">
          Alcove
        </a>
      )}
      <nav aria-label={navLabel} className={styles.topBarNav}>
        {narrow ? <StepStrip steps={steps} /> : <StepRail steps={steps} />}
      </nav>
      <div className={styles.topBarEnd}>
        {transportNote !== undefined && (
          <p className={styles.topBarNote}>{transportNote}</p>
        )}
        {!narrow && <HelpLink />}
      </div>
    </div>
  );
}
