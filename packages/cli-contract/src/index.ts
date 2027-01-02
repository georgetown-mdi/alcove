// The CLI's machine interface, for the CLI that emits it and the consumers
// that read it: the fd-3 event schema, the warning sources, the exit codes,
// the failure-cause field, the notice a reader gives for an event outside the
// schema, and the lines `alcove terms apply --dry-run`, `alcove terms update
// --json`, `alcove signing fingerprint --json`, `alcove config show --json`,
// `alcove check --json` and `alcove accept --review-only` print.
// docs/spec/CLI_EVENTS.md specifies the stream and
// docs/spec/CLI_STDOUT_LINES.md the printed lines.

export * from "./applyDryRun.ts";
export * from "./checkOutput.ts";
export * from "./configShowOutput.ts";
export * from "./events.ts";
export * from "./exitCodes.ts";
export * from "./failureCauses.ts";
export * from "./fingerprintOutput.ts";
export * from "./invitationReview.ts";
export * from "./stdinStopRequest.ts";
export * from "./stoppedRunLimit.ts";
export * from "./termsSummary.ts";
export * from "./termsUpdateOutput.ts";
export * from "./unknownEventNotice.ts";
export * from "./warningSources.ts";
