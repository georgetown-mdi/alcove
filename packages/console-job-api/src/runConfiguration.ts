/**
 * Which `alcove.yaml` a job's run used, whether it accepted an invitation, and
 * whether it was a quick exchange, stated by the `201` body of
 * `POST /api/jobs` and by a job's status. The advice for a failure reads it. A
 * run over a file the console composed, and a quick exchange, state no
 * `alcove.yaml`.
 */
export interface RunConfiguration {
  /** Present on a run of the `alcove.yaml` the operator opened. */
  openedConfiguration?: OpenedConfigurationRun;
  /** Present on a run of an invitation created or accepted over an
   * `alcove.yaml` already in the working folder, whose own settings the run
   * uses. */
  keptConfiguration?: true;
  /** Present on a run of an invitation accepted on this console. */
  acceptedInvitation?: true;
  /** Present on a quick exchange. */
  quickExchange?: true;
}

/** The opened `alcove.yaml` a run used. */
export interface OpenedConfigurationRun {
  /** The file named a `key_store` when the run started, so the run had no key
   * file. */
  keyStoreNamed: boolean;
}
