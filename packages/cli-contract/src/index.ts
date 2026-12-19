// The CLI's machine interface, for the CLI that emits it and the consumers
// that read it: the fd-3 event schema, the warning sources, the exit codes,
// the failure-cause field, the notice a reader gives for an event outside the
// schema, and the lines `alcove terms apply --dry-run`, `alcove terms update
// --json`, `alcove identity fingerprint --json`, `alcove config show --json`,
// `alcove check --json` and `alcove accept --review-only` print.
// docs/spec/CLI_EVENTS.md is its specification.

export * from "./applyDryRun.js";
export * from "./checkOutput.js";
export * from "./configShowOutput.js";
export * from "./events.js";
export * from "./exitCodes.js";
export * from "./failureCauses.js";
export * from "./fingerprintOutput.js";
export * from "./invitationReview.js";
export * from "./termsUpdateOutput.js";
export * from "./unknownEventNotice.js";
export * from "./warningSources.js";
