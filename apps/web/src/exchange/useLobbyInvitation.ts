import { useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import { defaultRelayBuild } from "@utils/clientConfig";

import { invitationFileReview, invitationReview } from "./invitationFile";

import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";
import type { InvitationReview } from "./invitationFile";

/** The start page's invitation, pasted or opened from a file, and its review. */
export interface LobbyInvitation {
  pasted: string;
  setPasted: (text: string) => void;
  pasteError: string | undefined;
  reviewingPaste: boolean;
  reviewPasted: () => Promise<void>;
  fileError: string | undefined;
  clearFileError: () => void;
  readingFile: boolean;
  reviewFile: (read: Promise<InvitationFileRead>) => Promise<void>;
}

/**
 * The start page's review of an invitation. A pasted invitation or a file's
 * text routes to the accept screen with the token, or on the console the held
 * invitation's reference, in the URL fragment, never a search param. A
 * demo-site link is refused where this build offers its default relay switched
 * off; the demo site is the build whose relay is on (infra/hosted/README.md).
 *
 * `reviewPasteElsewhere` reviews a paste that is not blank in place of this
 * page.
 */
export function useLobbyInvitation(
  reviewPasteElsewhere?: (
    pasted: string,
    refuseDemoSiteLinks: boolean,
  ) => Promise<InvitationReview>,
): LobbyInvitation {
  const navigate = useNavigate();
  const refuseDemoSiteLinks = defaultRelayBuild().kind === "opt-in";
  const [pasted, setPasted] = useState("");
  const [pasteError, setPasteError] = useState<string>();
  const [reviewingPaste, setReviewingPaste] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const [readingFile, setReadingFile] = useState(false);

  async function reviewPasted() {
    if (reviewingPaste) return;
    setFileError(undefined);
    let review: InvitationReview;
    if (reviewPasteElsewhere === undefined || pasted.trim() === "")
      review = invitationReview(pasted, refuseDemoSiteLinks);
    else {
      setReviewingPaste(true);
      try {
        review = await reviewPasteElsewhere(pasted, refuseDemoSiteLinks);
      } finally {
        setReviewingPaste(false);
      }
    }
    if (review.kind === "refused") {
      setPasteError(review.message);
      return;
    }
    void navigate({ to: "/accept", hash: review.fragment });
  }

  async function reviewFile(read: Promise<InvitationFileRead>) {
    setFileError(undefined);
    setReadingFile(true);
    let review: InvitationReview;
    try {
      review = invitationFileReview(await read, refuseDemoSiteLinks);
    } finally {
      setReadingFile(false);
    }
    if (review.kind === "refused") {
      setFileError(review.message);
      return;
    }
    void navigate({ to: "/accept", hash: review.fragment });
  }

  return {
    pasted,
    setPasted: (text) => {
      setPasted(text);
      if (pasteError !== undefined) setPasteError(undefined);
    },
    pasteError,
    reviewingPaste,
    reviewPasted,
    fileError,
    clearFileError: () => setFileError(undefined),
    readingFile,
    reviewFile,
  };
}
