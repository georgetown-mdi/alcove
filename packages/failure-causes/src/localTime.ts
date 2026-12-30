/**
 * The moment `instant` (an ISO 8601 date and time) in this computer's time
 * zone, or in `timeZone`, with the zone named: `July 8, 2026 at 3:32 PM EDT`.
 * Text that is not a date and time is returned as it is.
 */
export function localTimeText(instant: string, timeZone?: string): string {
  const moment = new Date(instant);
  if (Number.isNaN(moment.getTime())) return instant;
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone,
  }).format(moment);
}
