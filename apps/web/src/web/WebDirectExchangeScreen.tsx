import { Anchor } from "@mantine/core";
import { Link } from "@tanstack/react-router";

import { AppPage } from "@components/AppPage";
import { NewTabLink } from "@components/NewTabLink";
import styles from "@styles/app.module.css";

import { CONSOLE_INSTRUCTIONS_URL } from "@exchange/userGuide";

/** The web app's `/direct` page: where a quick exchange can be run, since it
 * needs the console's job API, which a hosted deployment does not run. */
export function WebDirectExchangeScreen() {
  return (
    <AppPage>
      <main className={styles.lobby}>
        <h1>Quick exchange</h1>
        <p>
          Quick exchanges run in the self-hosted Alcove console or the
          command-line tool. See the{" "}
          <NewTabLink href={CONSOLE_INSTRUCTIONS_URL} inherit>
            instructions for starting the console
          </NewTabLink>
          , or go{" "}
          <Anchor component={Link} to="/" inherit>
            back to the start
          </Anchor>
          .
        </p>
      </main>
    </AppPage>
  );
}
