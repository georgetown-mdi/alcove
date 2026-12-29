import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { Alert, Button } from "@mantine/core";

import styles from "@styles/app.module.css";

import { BusyButton } from "./BusyButton";
import { QuestionDialog } from "./QuestionDialog";
import { focusHeadingAbove } from "./focusWhenGone";

import type { ReactNode } from "react";

/**
 * A subtle red button opening a confirm for a destructive step that can fail:
 * the confirm closes only once `onConfirm` resolves. A rejection keeps it open
 * with the failure stated, so the operator retries rather than believing a
 * step took that did not.
 */
export function AsyncConfirmButton({
  triggerLabel,
  triggerAriaLabel,
  title,
  confirmLabel,
  failureTitle,
  failureText,
  onConfirm,
  placeTrigger = (trigger) => trigger,
  children,
}: {
  /** The label of the button that opens the confirm. */
  triggerLabel: string;
  /** The trigger's accessible name where the label alone does not tell
   * apart several triggers on a page; the label by default. */
  triggerAriaLabel?: string;
  /** The confirm's title. */
  title: string;
  /** The label of the confirm's own destructive button. */
  confirmLabel: string;
  /** The title of the alert a rejected step shows. */
  failureTitle: string;
  /** The text of that alert. */
  failureText: string;
  /** The destructive step; rejects where it did not take. */
  onConfirm: () => Promise<void>;
  /** Where the trigger renders, given whether the confirm is open; the trigger
   * alone by default. */
  placeTrigger?: (trigger: ReactNode, confirming: boolean) => ReactNode;
  /** What the confirm states before its buttons. */
  children: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirmingRef = useRef(false);
  useLayoutEffect(() => {
    confirmingRef.current = confirming;
  }, [confirming]);

  function confirm() {
    setPending(true);
    setFailed(false);
    void (async () => {
      try {
        await onConfirm();
        setConfirming(false);
      } catch {
        setFailed(true);
      } finally {
        setPending(false);
      }
    })();
  }

  // Where the step takes the trigger off the page, the focus on it is lost, and
  // a dialog still open has nothing to give the focus back to.
  const holdTrigger = useCallback((node: HTMLButtonElement | null) => {
    if (node === null) return undefined;
    return () => {
      if (confirmingRef.current || document.activeElement === node)
        focusHeadingAbove(node);
    };
  }, []);

  // After a Cancel the dialog gives the focus back to the trigger while the step
  // still works, which a disabled button does not take.
  const trigger = (
    <Button
      ref={holdTrigger}
      variant="subtle"
      color="error"
      aria-disabled={pending}
      data-disabled={pending}
      {...(triggerAriaLabel !== undefined && {
        "aria-label": triggerAriaLabel,
      })}
      onClick={() => {
        if (pending) return;
        setFailed(false);
        setConfirming(true);
      }}
    >
      {triggerLabel}
    </Button>
  );

  return (
    <>
      {placeTrigger(trigger, confirming)}
      <QuestionDialog
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={title}
        says={children}
      >
        {failed && (
          <Alert
            role="alert"
            color="error"
            title={failureTitle}
            mt="sm"
            mb="sm"
          >
            {failureText}
          </Alert>
        )}
        <div
          className={`${styles.savedRowActions} ${styles.savedRowActionsBelow}`}
        >
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <BusyButton
            color="error"
            variant="light"
            busy={pending}
            onClick={confirm}
          >
            {confirmLabel}
          </BusyButton>
        </div>
      </QuestionDialog>
    </>
  );
}
