// What every app says of two parties whose linkage terms differ. A run
// compares the two parties' terms and holds no record of what they last agreed
// on, so no sentence here says which party changed them.

/** That the terms differ, without closing punctuation: a title, or the opening
 * of a sentence naming the terms. */
export const TERMS_DIFFER = "Your partner's linkage terms and yours differ";

/** What happened to a run the difference stopped, whichever party refused. */
export const TERMS_DIFFER_STOPPED =
  `${TERMS_DIFFER}, so the exchange stopped before any linkage key or ` +
  "payload was sent.";

/** What the two parties do about it, the same for both. Each app follows it
 * with its own way to do each part. */
export const TERMS_DIFFER_PLAN =
  "One of you applies the other's terms, or you both agree on new ones, " +
  "then you both run the exchange again.";
