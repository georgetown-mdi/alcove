import { NewTabLink } from "@components/NewTabLink";
import styles from "@styles/app.module.css";

import {
  COMMAND_LINE_ACCEPT_GUIDE_URL,
  COMMAND_LINE_INSTALL_GUIDE_URL,
  CONSOLE_ACCEPT_GUIDE_URL,
  CONSOLE_INSTRUCTIONS_URL,
} from "./userGuide";

/** What an inviter reads beside a shared-folder invitation: where the partner
 * accepts it, and the guides to send them. */
export function SharedFolderPartnerNote() {
  return (
    <>
      <p className={styles.small}>
        Your partner accepts in the console or on the command line, not in the
        web app. Send them the guides for the one they use:
      </p>
      <ul className={styles.small}>
        <li>
          Console:{" "}
          <NewTabLink inherit href={CONSOLE_INSTRUCTIONS_URL}>
            Start the console
          </NewTabLink>{" "}
          and{" "}
          <NewTabLink inherit href={CONSOLE_ACCEPT_GUIDE_URL}>
            Accept in the console
          </NewTabLink>
        </li>
        <li>
          Command line:{" "}
          <NewTabLink inherit href={COMMAND_LINE_INSTALL_GUIDE_URL}>
            Install Alcove
          </NewTabLink>{" "}
          and{" "}
          <NewTabLink inherit href={COMMAND_LINE_ACCEPT_GUIDE_URL}>
            Accept an invitation
          </NewTabLink>
        </li>
      </ul>
    </>
  );
}
