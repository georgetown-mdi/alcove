// The rule every app's step for the `no-direct-connection` cause follows, so
// that two parties reading two apps' messages do not wait for each other or
// dial two invitations: the accepting side turns on a relay first, and the
// inviting side tries again on the invitation its partner holds. The inviting
// side's own relay is for a partner who cannot. Each app's tests run it over
// that app's text, since no app imports another's.

/** The most words a page's alert for this cause has beneath its title. */
export const RELAY_ALERT_MAX_WORDS = 68;

/** The side of the invitation a message is read by, and for an inviting side
 * whether its invitation outlasts the run. */
export type RelayStepReader =
  "accepting" | "inviting" | "inviting-with-an-ended-invitation";

const PARTNER_TURNS_ONE_ON =
  /ask (?:your partner|them) to (?:turn on a relay|turn one on|turn a relay on|use a relay)/i;
const OWN_RELAY_NEEDS_THIS = /if they cannot/i;
const NEW_INVITATION = /(?:new|fresh) invitation/i;
const TAKES_A_NEW_INVITATION =
  /if they send a new invitation, accept|try again or accept their new invitation/i;

/** What `step` says against the rule; empty where it follows it. */
export function relayStepFaults(
  reader: RelayStepReader,
  step: string,
): ReadonlyArray<string> {
  const faults: Array<string> = [];
  const partner = step.search(PARTNER_TURNS_ONE_ON);
  if (reader === "accepting") {
    if (!TAKES_A_NEW_INVITATION.test(step))
      faults.push("does not say what to do with a new invitation");
    if (/no new invitation/i.test(step))
      faults.push("promises that the invitation still works");
    if (partner === 0) faults.push("sends the partner to a relay first");
    return faults;
  }
  if (partner < 0) faults.push("does not ask the partner to turn on a relay");
  const ended = /invitation ended with this run/i.test(step);
  if (ended !== (reader === "inviting-with-an-ended-invitation"))
    faults.push("misstates whether the invitation still works");
  if (ended) return faults;
  const again = step.search(/try again|run 'alcove exchange'/i);
  if (again < 0) faults.push("does not say to try again");
  const own = step.search(OWN_RELAY_NEEDS_THIS);
  const invitation = step.search(NEW_INVITATION);
  if (own >= 0 && own < partner)
    faults.push("puts this side's relay before the partner's");
  if (invitation >= 0 && invitation < Math.max(partner, again))
    faults.push("puts a new invitation before trying again");
  return faults;
}
