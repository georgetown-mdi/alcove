/**
 * What a job's status states of the opened `alcove.yaml` its run used, which
 * the advice for a failure reads. Absent on a run of any other file.
 */
export interface OpenedConfigurationRun {
  /** The file named a `key_store` when the run started, so the run had no key
   * file. */
  keyStoreNamed: boolean;
}
