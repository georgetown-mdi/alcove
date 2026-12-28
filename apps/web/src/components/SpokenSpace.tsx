import styles from "@styles/app.module.css";

/**
 * A space for a screen reader between two parts of a line that the page sets
 * apart by layout alone, which it would otherwise read as one word. Nothing on
 * screen: an ordinary space there is dropped, or drawn.
 */
export function SpokenSpace() {
  return (
    <span className={styles.visuallyHidden} style={{ whiteSpace: "pre" }}>
      {" "}
    </span>
  );
}
