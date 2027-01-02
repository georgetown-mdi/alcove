/**
 * How much longer a stopped run that wrote a `finishingRecord` event is given
 * to close its connection and write its exchange record, before it is stopped a
 * second time. An arbitrary working value above the longest close the CLI waits
 * for, which leaves time for the record after it. The console counts it from
 * the event. On Windows, where that second stop is the CLI's own, the CLI
 * counts it from the moment it writes the event. Contract:
 * docs/spec/SERVER_JOB_SUBPROCESS.md, Cancellation escalation.
 */
export const STOPPED_RUN_RECORD_LIMIT_MS = 10 * 60_000;
