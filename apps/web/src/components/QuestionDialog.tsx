import { Box, Modal } from "@mantine/core";

import { OVER_PAGES_ATTRIBUTE } from "@utils/questionOverPages";

import type { ReactNode } from "react";

/**
 * A dialog that asks a question: `says` is what the person needs to hear before
 * they answer, and `children` are the buttons that answer it, under anything
 * that went wrong. The focus opens on `says`, which a screen reader reads with
 * the title: from the Close button, VoiceOver read the title alone. The dialog
 * takes no description, which Mantine's `Modal` makes of its whole body, so
 * that the text is not read a second time.
 */
export function QuestionDialog({
  opened,
  onClose,
  title,
  size,
  says,
  overPages = false,
  children,
}: {
  opened: boolean;
  /** Runs where the person leaves without an answer: Escape, the Close button
   * or a click outside. */
  onClose: () => void;
  title: string;
  size?: "lg";
  says: ReactNode;
  /** Whether the question is a run's, over a page the person may be using for
   * something else: a click outside the dialog then does nothing. */
  overPages?: boolean;
  children: ReactNode;
}) {
  return (
    <Modal.Root
      opened={opened}
      onClose={onClose}
      size={size}
      centered
      closeOnClickOutside={!overPages}
      transitionProps={{ duration: 0 }}
    >
      <Modal.Overlay />
      <Modal.Content {...(overPages && { [OVER_PAGES_ATTRIBUTE]: true })}>
        <Modal.Header>
          <Modal.Title>{title}</Modal.Title>
          <Modal.CloseButton aria-label="Close" />
        </Modal.Header>
        <Box px="md" pb="md">
          <div tabIndex={-1} data-autofocus>
            {says}
          </div>
          {children}
        </Box>
      </Modal.Content>
    </Modal.Root>
  );
}
