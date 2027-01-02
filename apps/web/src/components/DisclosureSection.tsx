import { createElement, useId, useRef } from "react";

import { Box, Collapse, Group, Text, UnstyledButton } from "@mantine/core";
import { IconChevronRight } from "@tabler/icons-react";
import { useReducedMotion } from "@mantine/hooks";

import { SpokenSpace } from "./SpokenSpace";

import type { ReactNode, Ref } from "react";

/**
 * One collapsible section: a toggle whose accessible name IS the section label, an
 * always-mounted panel wrapper, a reduced-motion-safe chevron, and a focus guard on
 * collapse. The single disclosure idiom the data-prep editors use (the inviter's rail
 * sections and the per-field cleaning cards' sample preview) so the two cannot drift.
 *
 * Three a11y properties are critical:
 *  - The `aria-controls` target is the ALWAYS-MOUNTED `<div id>` wrapper, not the
 *    `Collapse` panel, so the reference never dangles however Mantine mounts or hides
 *    the closed panel (it may keep the panel mounted in a hidden React Activity
 *    boundary or unmount it, depending on motion preference and environment).
 *  - The chevron's rotate transition is suppressed under reduced motion.
 *  - On COLLAPSE, if focus is inside the panel it is moved to the toggle BEFORE the
 *    panel hides -- otherwise the browser drops focus to `<body>` (the common trap when
 *    a user collapses a section while focused on a control inside it).
 *
 * The host owns the open state (controlled), so it can default sections open/closed
 * and key other behavior off them.
 */
export function DisclosureSection({
  label,
  open,
  onToggle,
  children,
  summary,
  summaryWraps = false,
  notices,
  headingOrder,
  headingRef,
  runsWhileClosed = false,
  toggleTestId,
}: {
  /** The section label; becomes the toggle button's accessible name. Keep it
   * operator- or app-authored: it is rendered as-is, so it must never contain a
   * partner-controlled value. */
  label: ReactNode;
  /** Whether the panel is expanded (controlled by the host). */
  open: boolean;
  /** Toggle handler; receives the next open state. */
  onToggle: (open: boolean) => void;
  children: ReactNode;
  /** Optional one-line state shown beside the label only when COLLAPSED, so a closed
   * section is not a blind box (e.g. "Attached: MOU-2025-0042" / "None"). Omit for
   * always-open or self-evident sections. */
  summary?: ReactNode;
  /** Run the summary on after the label and over as many lines as it takes,
   * for one that can be longer than a line and must show whole. */
  summaryWraps?: boolean;
  /** What shows between the toggle and the panel, open or closed: an alert a
   * closed section must not hide. */
  notices?: ReactNode;
  /** Render the toggle inside a heading element of this level for landmark
   * navigation. Omit for a sub-control disclosure (e.g. a per-card preview). */
  headingOrder?: 2 | 3 | 4 | 5 | 6;
  /** A ref for that heading, which then takes focus from code. */
  headingRef?: Ref<HTMLHeadingElement> | undefined;
  /** Keep the closed panel's effects running, as an edit that holds an app
   * update back needs. By default React stops them while the panel is closed. */
  runsWhileClosed?: boolean;
  /** Optional stable test id on the toggle button, so a test can drive a class of
   * disclosures (e.g. the per-field cleaning cards) without naming each label. */
  toggleTestId?: string;
}) {
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();

  const handleClick = () => {
    // Move focus to the toggle before the panel hides, synchronously in this
    // handler and ahead of the re-render that hides it -- opening never
    // strands focus.
    if (open) {
      const panel = panelRef.current;
      if (panel !== null && panel.contains(document.activeElement))
        toggleRef.current?.focus();
    }
    onToggle(!open);
  };

  const labelAndSummary = (
    <>
      <Text span size="sm" fw={600}>
        {label}
      </Text>
      {!open && summary !== undefined && (
        <>
          <SpokenSpace />
          <Text span size="xs" c="dimmed" ml={summaryWraps ? "xs" : undefined}>
            {summary}
          </Text>
        </>
      )}
    </>
  );

  const toggle = (
    <UnstyledButton
      ref={toggleRef}
      onClick={handleClick}
      aria-expanded={open}
      aria-controls={panelId}
      data-testid={toggleTestId}
      style={{ width: "100%" }}
    >
      <Group
        component="span"
        gap="xs"
        wrap="nowrap"
        align={summaryWraps ? "flex-start" : "center"}
      >
        <IconChevronRight
          size={16}
          aria-hidden
          style={{
            flexShrink: 0,
            marginTop: summaryWraps ? 2 : undefined,
            transform: open ? "rotate(90deg)" : "none",
            transition: reduceMotion ? undefined : "transform 150ms ease",
          }}
        />
        {summaryWraps ? (
          <Text
            span
            size="sm"
            style={{ minWidth: 0, overflowWrap: "anywhere" }}
          >
            {labelAndSummary}
          </Text>
        ) : (
          labelAndSummary
        )}
      </Group>
    </UnstyledButton>
  );

  return (
    <Box>
      {headingOrder !== undefined
        ? createElement(
            `h${headingOrder}`,
            headingRef === undefined
              ? { style: { margin: 0 } }
              : {
                  ref: headingRef,
                  tabIndex: -1,
                  style: { margin: 0, outline: "none" },
                },
            toggle,
          )
        : toggle}
      {notices}
      {/* The always-mounted wrapper has the aria-controls id; this node persists
          however Mantine mounts or hides the closed Collapse panel. */}
      <div id={panelId} ref={panelRef}>
        <Collapse
          expanded={open}
          keepMountedMode={runsWhileClosed ? "display-none" : "activity"}
        >
          {children}
        </Collapse>
      </div>
    </Box>
  );
}
