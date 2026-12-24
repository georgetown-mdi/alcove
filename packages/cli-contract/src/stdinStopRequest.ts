/**
 * The environment variable that, set to `1`, has the CLI treat the end of its
 * standard input as an interrupt. The console sets it on the CLI processes it
 * starts on Windows, where Node ends a process abruptly for any signal, and
 * nothing else does. Contract: docs/spec/SERVER_JOB_SUBPROCESS.md,
 * Cancellation escalation.
 */
export const STOP_ON_STDIN_END_VARIABLE = "ALCOVE_STOP_ON_STDIN_END";
