// The supported entry point of @alcove/core: the names a consumer of the
// published package may import from "@alcove/core". They are listed one at a
// time rather than re-exported by module, so publishing a name is a decision
// made here rather than a side effect of exporting it somewhere under src/.
//
// A name belongs here when production code outside packages/core calls it, or
// when a comment beside it states why the package publishes it anyway.
// Anything else stays module-internal, and product code exposed only so a test
// outside packages/core can drive it goes on the ./testing subpath
// (src/testing.ts). Which channel shared test material takes: docs/TESTING.md,
// Shared test material.

export {
  AcceptedTermsShapeError,
  AuthenticationError,
  BilateralModeMismatchError,
  ConnectionError,
  DeliveryUnconfirmedError,
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  PeerAbortError,
  RoundCapacityError,
  RoundSetLimitError,
  ShardStalledError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  UsageError,
  asConnectionError,
  causeChainSome,
  chainDetailCauses,
  errorMessage,
  isPeerWaitTimeout,
  isSetTooLargeError,
  markStatesItsOwnNextStep,
  statesItsOwnNextStep,
} from "./errors.ts";
export type { ConnectionErrorKind } from "./errors.ts";
export { annotate, annotationKey, annotationOf } from "./failureAnnotation.ts";
export {
  ISSUES_URL,
  PROJECT_SITE_URL,
  SOURCE_CODE_URL,
} from "./projectLinks.ts";
export {
  CLEAN_DIRECTORY_RESTART_REMEDY,
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  FAILURE_CAUSE_PATH_MAX_LENGTH,
  FINAL_MESSAGE_UNCONFIRMED_REMEDY,
  INVALID_TERM_MAX_LENGTH,
  failureCauseFromUntrusted,
  failureCauseOf,
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
  MATCHES_OVER_LIMIT_REMEDY,
  memoryShortfallFinding,
  memoryShortfallSplitStep,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  RELAY_REGISTRAR_NAME_NOT_RESOLVED_CODES,
  relayConnectionFailedRemedy,
  relayProofExpiredRemedy,
  relayRegistrarUnreachableRemedy,
  setOverLimitError,
  setOverLimitRemedy,
  SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  singlePassOverLimitRemedy,
  sshKeyExchangePrimitiveNames,
  turnCredentialNotMintedRemedy,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
} from "./failureCause.ts";
export type {
  CoordinationServerConnectionFailure,
  MemoryShortfallFailure,
  ResultNotDeliveredFailure,
  TermsChangeNotTakenFailure,
  SftpServerNotSshFailure,
  SshKeyExchangePrimitive,
  TurnCredentialNotMintedFailure,
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
  FolderMissingCode,
  IgnoredUnansweredHello,
  MatchesOverLimitFailure,
  MessageWriteUnconfirmedFailure,
  PartnerRefusedCertificateState,
  RelayRegistrarUnreachableFailure,
  RoundSetScope,
  SetOverLimitFailure,
  SetOverLimitStage,
  SharedSecretUnusableFailure,
  SinglePassOverLimitFailure,
  UnreadMessagesOverLimitFailure,
} from "./failureCause.ts";
export {
  classifyFailure,
  firstLinkBehindTransportWraps,
  isPartnerNextSecretStoreFailure,
  isPartnerProtocolRefusal,
  isPartnerStopAtMatchingStart,
  isShardStalled,
  isTrustBoundaryFailure,
  olderVersionOf,
} from "./failureClass.ts";
export type { FailureClass } from "./failureClass.ts";
export type { OlderVersionSide } from "./errors.ts";
export { ProcessState } from "./psi/participant.ts";
export type {
  PsiOperation,
  PsiProgress,
  PsiProgressReporter,
} from "./psi/participant.ts";
export {
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  LOCAL_FAULT_ABORT_REASON,
} from "./partnerAbortFrame.ts";
export { loadPsiBackend } from "./psi/psiBackend.ts";
export type {
  PsiBackendOptions,
  PsiBackendSelection,
} from "./psi/psiBackend.ts";
export { InProcessPsiEngine } from "./psi/psiEngine.ts";
export type {
  PsiEngine,
  PsiEngineMode,
  PsiFrameHandOff,
} from "./psi/psiEngine.ts";
// Named because published signatures use them: the declaration chunk the entry
// points share can refer only to a type one of them exports.
export type {
  InProcessPsiEngineOptions,
  PermutedShardPrimary,
  PsiProcessedElementsReporter,
} from "./psi/psiEngine.ts";
export { PSI_CHUNK_MAX_ELEMENTS } from "./psi/psiChunks.ts";
export {
  ShardedPsiEngine,
  shardHelperMode,
  shardStalledError,
} from "./psi/shardedPsiEngine.ts";
export type { ShardedPsiEngineOptions } from "./psi/shardedPsiEngine.ts";
export {
  WorkerPsiEngine,
  servePsiEngine,
  servePsiWorker,
} from "./psi/psiWorkerEngine.ts";
export type {
  PsiWorkerHandle,
  PsiWorkerInit,
  PsiWorkerRequest,
  PsiWorkerResponse,
} from "./psi/psiWorkerEngine.ts";
export { SINGLE_PASS_STAGE_IDS } from "./psi/link.ts";
export type { SinglePassStageId } from "./psi/link.ts";

export { AlgorithmSchema } from "./config/algorithm.ts";
export { SEMANTIC_TYPES } from "./config/semanticType.ts";
export type { Algorithm } from "./config/algorithm.ts";
export type { HandshakeRole } from "./connection/handshakeRole.ts";
export type { SemanticType } from "./config/semanticType.ts";
export {
  FileSyncConnection,
  normalizeFiledropPath,
} from "./connection/fileSyncConnection.ts";
export {
  DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  DEFAULT_PEER_TIMEOUT_MS,
  DEFAULT_FILEDROP_POLLING_FREQUENCY_MS,
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
  defaultPollingFrequencyMs,
} from "./config/waitDefaults.ts";
export type {
  FileInfo,
  FileTransportClient,
  GetOptions,
  PutOptions,
  PutSource,
} from "./connection/fileSyncConnection.ts";
export type { PresentedHostKey } from "./utils/sshHostKey.ts";
// Named individually because a FileTransportClient implementation
// outside this package needs it -- the CLI's SFTP adapter decides from it
// whether a path handed to safeDelete is the protocol's own in-flight temp
// write.
export { isProtocolTempName } from "./connection/fileSyncNames.ts";
// The protocol filename grammar, named individually for the console's start-of-run
// notice, which asks for a sweep only when the rendezvous folder holds a file the
// entry guard would refuse over -- by the guard's own classification.
export { isProtocolGrammarName } from "./connection/fileSyncNames.ts";
// The entry guard's own definition of a partner hello, named for the same
// notice: the guard starts on one, so the notice does not count it.
export { isPeerHelloName } from "./connection/fileSyncRendezvous.ts";
// The file name byte limit, named individually for the CLI's directory-listing
// guard, which bounds each listed name by it.
export { MAX_FILE_NAME_BYTES } from "./connection/fileSyncRendezvous.ts";
// The SFTP operation bounds' figures and refusal cause link, shared by the
// CLI's SFTP adapter and the web app's browser SFTP transport.
export {
  fittedCauseLink,
  MAX_DIRECTORY_ENTRIES,
  MAX_LISTING_READDIR_BATCHES,
  SFTP_HEARTBEAT_INTERVAL_MS,
  SFTP_PUT_PROGRESS_CHUNK_BYTES,
  SFTP_STALL_DEADLINE_MS,
} from "./connection/transportOperationBounds.ts";
// The idle-session keepalive both SFTP clients run.
export { SftpHeartbeat } from "./connection/sftpHeartbeat.ts";
export type {
  SftpHeartbeatLog,
  SftpHeartbeatOptions,
} from "./connection/sftpHeartbeat.ts";
// The teardown notice's leftover-files clause. Published because both apps
// outside this package handle it: the CLI writes the notice holding it, and the
// console matches a run's stderr tail against it.
export { TEARDOWN_LEFTOVER_FILES_CLAUSE } from "./transportTeardownNotice.ts";
export {
  BROWSER_QUEUE_BYTE_CAPACITY,
  QueuedMessageConnection,
  fromEventConnection,
} from "./connection/messageConnection.ts";
export type {
  InactivityLimitSource,
  MessageConnection,
} from "./connection/messageConnection.ts";
export { EncryptedMessageConnection } from "./connection/encryptedMessageConnection.ts";
// Published for the apps' frame-size copy and for the tests that check the
// bound against the real PeerJS packer; the reassembler applies them in core.
export {
  MAX_WEBRTC_FRAME_BYTES,
  MAX_WEBRTC_STRING_BYTES,
  scanFrameStructure,
} from "./connection/binaryPackBounds.ts";
// The PSI set element ceilings the front ends size to: the CLI's heap ceiling
// is the memory a round at the protocol's maximum needs, and a browser party
// states its own lower receive ceiling on its connection.
export {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "./connection/frameSize.ts";
export {
  OLDER_PARTNER_AT_MATCHING_MESSAGE,
  PARTNER_PROGRESS_MIN_GAP_MS,
  STILL_WORKING_INTERVAL_MS,
} from "./exchange/stillWorking.ts";
export { PARTNER_SILENCE_BOUND_MS } from "./config/waitDefaults.ts";
export type { PartnerProgressReporter } from "./exchange/stillWorking.ts";
// The measured memory an inbound frame takes, which the CLI weighs against the
// memory its process has before each read and each hand-off to the PSI worker.
export {
  INBOUND_FRAME_MEMORY_MULTIPLES,
  inboundPsiFramePeakBytes,
  WEBRTC_PART_MEMORY_MULTIPLES,
  webRtcMessageReadBytes,
  webRtcMessageSendBytes,
  webRtcSinglePassHandOffBytes,
  type InboundPsiFrameUse,
} from "./connection/inboundFrameMemory.ts";
export type { InboundFrameMemoryCheck } from "./connection/fileSyncMessageLoop.ts";
// The send-side half of the same wire. Core's PeerJS framing below calls it,
// and the web transport encodes its outbound frames outside this package
// (apps/web/src/psi/transport/iterativePacking.ts), so one implementation
// produces the bytes a partner's BinaryPack reads.
export { encodeBinaryPackValue } from "./connection/binaryPackEncode.ts";
// The send-side check of the same bound. Core's PeerJS framing below chunks
// at the same threshold the check charges for.
export { PEERJS_CHUNK_MTU } from "./connection/webrtcOutboundBound.ts";
// The PeerJS DataConnection framing and the bounded inbound reassembler,
// published for both apps' WebRTC transports: the web transport reads each
// datagram PeerJS's data channel delivers through the reassembler
// (apps/web/src/psi/transport/boundedReassembly.ts).
export {
  PEERJS_SERIALIZATION,
  PeerJsFrameEncoder,
  admitsBinaryOnlyFrame,
  nonBinaryFrameError,
  packCloseSentinel,
  toFrameBytes,
} from "./connection/peerjsWire.ts";
// The brand check every receive path admits a frame as bytes by, the web
// transport's delivered-frame check among them.
export {
  binaryByteLength,
  binaryBytes,
  inheritsFromBinaryWithoutBeingBinary,
} from "./connection/binaryValue.ts";
export {
  BoundedInboundFrames,
  reassembledFrameValue,
} from "./connection/webrtcInboundBounds.ts";
export type {
  InboundFrameLimits,
  InboundOutcome,
} from "./connection/webrtcInboundBounds.ts";
// The race from WebRTC to the WebSocket relay. Published because each app
// races its own transports, outside this package, and the two parties must
// follow one set of rules on the wire.
export { raceWebRtcAgainstRelays } from "./connection/relayFallback.ts";
export type {
  ExchangePath,
  ParkedRelay,
  RelayFallbackAdapter,
  RelayFallbackOutcome,
  RelayFallbackRace,
  WebRtcPathFailure,
} from "./connection/relayFallback.ts";
export {
  formatLogPrefix,
  getLogger,
  getLoggerForVerbosity,
  setLogLevel,
  setDiagnosticSink,
  getDiagnosticSink,
} from "./utils/logger.ts";
export type { DiagnosticSink } from "./utils/logger.ts";
export {
  MAX_TIMER_MS,
  retryPromise,
  withTimeout,
  TimeoutError,
} from "./utils/promise.ts";
// The untrusted-JSON chokepoint. Published because a partner wire frame is
// parsed outside this package too -- the CLI's WebRTC broker signaling client
// reads JSON text off a socket the signaling server and the remote peer both
// feed -- and that parse must be the same structurally-bounded one, not a second
// implementation of it (CONTRIBUTING.md, Untrusted-JSON parsing).
export {
  parseBoundedJson,
  JsonStructureBoundError,
} from "./utils/boundedJson.ts";
export { readBoundedJsonBody } from "./utils/boundedJsonBody.ts";
export type { BoundedJsonBodyResult } from "./utils/boundedJsonBody.ts";
// The split-directory distinctness comparison. Published because the console
// decides, ahead of a mint, whether the two rendezvous locators it would put on an
// invitation endpoint are distinct -- and that verdict has to be the one core's own
// endpoint and connection refines will reach, so the operator meets the name to set
// rather than core's refusal at mint. Comparison only: never the path used on disk
// (see the module header).
export { pathsResolveToSameDir } from "./utils/pathCompare.ts";
// @internal: the CLI config writer (saveConfig) delegates to this snakeize
// direction so the read and write paths share one recurse-and-skip traversal;
// not a stable public API (see the declaration's JSDoc).
export { snakeizeKeys } from "./utils/camelizeKeys.ts";
// The scalar half of that direction, for a call site that names ONE key to
// an operator: a schema error locates its field on the camelized shape, and
// the operator is reading the snake_case document (see the declaration's
// JSDoc).
export { snakeizeKey } from "./utils/camelizeKeys.ts";
// The camelize/snakeize depth and node-count bounds. The invitation decode path
// normalizes transform.params through this bounded camelizeKeys chokepoint
// (the camelize pre-pass in config/invitation.ts), so a pathologically deep
// params is rejected at decode like it is on every other parse path; the CLI's
// invitation-vs-config reconcile (apps/cli/src/config/reconcileDiffs.ts,
// withoutUndefinedDeep) keeps its own depth guard as a safety check for
// that independent recursive walk. See docs/spec/PARSED_INPUT_BOUNDS.md.
export {
  KeyFoldCollisionError,
  MAX_NESTING_DEPTH,
  NestingDepthExceededError,
  NodeCountExceededError,
} from "./utils/camelizeKeys.ts";
export { canonicalString, CanonicalEncodingError } from "./utils/canonical.ts";
// The package's one reading of a well-formed UTF-16 string, shared so an editor
// naming the fault before a parse, the terms schema, and the encoder that would
// throw all refuse the same strings.
export { loneSurrogateIndex } from "./utils/wellFormedString.ts";
// The package's one counting unit for a string length bound, shared so a schema
// the web app declares bounds a name the way the wire and the record do.
export { maxCodeUnits } from "./utils/maxCodeUnits.ts";
export { MS_PER_DAY } from "./utils/msPerDay.ts";
// The one count formatter, so the CLI, the web app and this package group
// digits identically and in ASCII.
export { formatCount } from "./utils/formatCount.ts";
export {
  sanitizeForDisplay,
  displayText,
  renderedDisplayCost,
  clipToRenderedCost,
  clipToRenderedCostKeepingEnd,
  replaceControlCharactersForDisplay,
  trimPartialControlCharacterMarker,
  DISPLAY_TRUNCATION_MARKER,
  DEFAULT_MAX_DISPLAY_LENGTH,
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "./utils/sanitizeForDisplay.ts";
export type { Displayable } from "./utils/sanitizeForDisplay.ts";
export {
  sanitizeErrorForDisplay,
  sanitizeErrorForDisplayWithStep,
  sanitizeErrorChainLinks,
  sanitizeKeepingLineBreaks,
  joinErrorCauseChain,
  keepFirstPartyLineBreaks,
  keepFirstPartyLinesWithOperatorText,
  renderedDisplayCostKeepingLineBreaks,
  redactPrivateKeyMaterial,
  redactAndSanitizeForDisplay,
  redactAndFitUnescaped,
  redactAndRenderOperatorSuppliedText,
  createPrivateKeyStreamRedactor,
  holdsPrivateKeyMaterial,
  MAX_ERROR_CAUSE_DEPTH,
} from "./utils/sanitizeErrorForDisplay.ts";
// The operator-origin mark and the partition it carries to the error
// renderer: a fragment the operator supplied reaches them as they typed it,
// while every span nobody marked keeps the escape.
export {
  operatorSuppliedText,
  messageWithOperatorText,
  keepOperatorSuppliedText,
} from "./utils/operatorSuppliedText.ts";
export type { MessageWithOperatorText } from "./utils/operatorSuppliedText.ts";
// The partner-origin brand and its ONE elimination. A consumer outside core
// brands at its own decode chokepoint -- the read that takes bytes off a stream
// somebody else fills -- and has no other way to put those bytes in a message.
export {
  partnerOriginText,
  errorWithPartnerCauseLinks,
  PARTNER_LABELLED_VALUE_BUDGET,
} from "./utils/partnerOriginText.ts";
export type { PartnerOriginText } from "./utils/partnerOriginText.ts";
// The delimiting grammar for a linkage-terms value named in an operator-facing
// diagnostic. Exported because the CLI's reconcile refusal names the same
// class of partner-chosen value in the same clause structure, and a second
// delimiting grammar there would be the independent re-implementation the
// shared-primitive rule exists to prevent.
export {
  quoteTermsValue,
  quoteTermsValueList,
  bareTermsValue,
  compatibilityMessage,
} from "./config/compatibilityMessage.ts";
export type { CompatibilityMessageFragment } from "./config/compatibilityMessage.ts";
export {
  describeDecodeError,
  rawDecodeErrorDescription,
} from "./utils/describeDecodeError.ts";

export {
  safeParseStandardization,
  safeParseStandardizationTheReaderWrote,
  StandardizationSchema,
} from "./config/standardizationSchema.ts";
export type {
  Standardization,
  StandardizationStep,
} from "./config/standardizationSchema.ts";
export {
  ALLOWED_RELAY_FORM,
  AllowedRelaySchema,
  CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS,
  ConnectionConfigSchema,
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
  HOST_KEY_FINGERPRINT_REGEX,
  INACTIVITY_TIMEOUT_KEY,
  LOW_POLLING_FREQUENCY_WARN_MS,
  MAX_RECONNECT_ATTEMPTS,
  MAX_RELAY_LOCATOR_URL_LENGTH,
  MAX_RELAY_LOCATOR_URLS,
  MAX_TIMEOUT_SECONDS,
  MAX_TOKEN_MAX_AGE_DAYS,
  tokenMaxAgeDaysSchema,
  WRITE_WITHOUT_RENAMING_KEY,
  RelayRegistrarSchema,
  SHARED_SECRET_REGEX,
  isRelayUrlRefusalIssue,
  readRelayUrlValue,
  relayUrlListSchema,
  turnEntryWrittenIndexes,
  splitRelayUrlValue,
  StunUrlSchema,
  TurnUrlSchema,
  UNALLOCATED_SERVER_HOST_MESSAGE,
  IGNORE_FILES_OLDER_THAN_INFINITE,
  IGNORE_FILES_OLDER_THAN_KEY,
  generateSharedSecret,
  hasMintedTurnEntry,
  isTurnProviderEntry,
  normalizeAllowedRelay,
  relayLocatorSchema,
  safeParseConnectionConfig,
  safeParseConnectionConfigAwaitingAddress,
  safeParseConnectionRelayUrls,
  safeParseFileSyncOptions,
  statesServerHost,
  TurnProviderKeyIdSchema,
  turnServerEntries,
  turnUrlIsAllowed,
  turnUrlRelay,
  turnUrlStunUrl,
  webSocketRelayUrlIsAllowed,
  webSocketRelayUrlSchema,
  withRetainModeImplications,
} from "./config/connection.ts";
export { TURN_PROVIDERS } from "./config/turnProviders.ts";
export {
  PEER_ID_RANDOM_HEX_LENGTH,
  expandPeerIdTemplate,
  ownPeerIdPredicate,
  parsePeerIdTemplate,
} from "./config/peerIdTemplate.ts";
export type {
  PeerIdField,
  PeerIdFieldSource,
  PeerIdParse,
  PeerIdPart,
} from "./config/peerIdTemplate.ts";
export { newerFormatMemberMessage } from "./config/formatVersion.ts";
export type {
  FormatFeature,
  FormatInfoBlock,
  FormatVersionPolicy,
} from "./config/formatVersion.ts";
export {
  FormatMigrationError,
  declaresLaterFormatVersion,
  formatVersionFollows,
  migrateOnRead,
} from "./config/formatMigration.ts";
export type {
  FormatMigrationStep,
  FormatMigrations,
} from "./config/formatMigration.ts";
export {
  KEY_FILE_FIELD_SCHEMAS,
  KEY_FILE_MIGRATIONS,
  KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
  KeyFileSchema,
  keyFileFieldNameForDisplay,
  keyFileRefusedAsNewer,
  keyFileUnreadFieldNames,
  rotatedKeyExpires,
  serializeKeyFile,
} from "./config/keyFile.ts";
export type { KeyFile } from "./config/keyFile.ts";
export type {
  Authentication,
  ConnectionConfig,
  ConnectionConfigAwaitingAddress,
  FileDropConnectionConfig,
  FileSyncOptions,
  HttpAuth,
  RelayHostAndPort,
  RelayLocator,
  RelayUrlValue,
  RelayRegistrar,
  ServerProvision,
  SFTPConnectionConfig,
  TurnEntry,
  TurnProviderEntry,
  WebRTCConnectionConfig,
} from "./config/connection.ts";
// Named for the same reason: ServerProvision's mode field is typed by it.
export type { ServerProvisionMode } from "./config/connection.ts";
export {
  CONTACT_AND_LOCATION_FIELD_TYPES,
  DEFAULT_LINKAGE_RULE_SET,
  DEFAULT_PRECISION_FLOOR_SELECTION,
  PRECISION_FLOORS,
  authoredLinkageFields,
  encodeForComparison,
  getDefaultLinkageTerms,
  linkageKeysAtPrecisionFloor,
  linkageTermsFromRuleSet,
  precisionFloorLabel,
  precisionFloorSelectionStatement,
} from "./defaults/builtInLinkageTerms.ts";
export type {
  BuiltInLinkageRuleSet,
  LinkageRuleBand,
  PrecisionBand,
  PrecisionFloor,
  PrecisionFloorSelection,
} from "./defaults/builtInLinkageTerms.ts";
export { linkageKeyIsLessCertain } from "./consent/lessCertainKey.ts";
export {
  linkageKeyOneFieldMark,
  oneFieldTermsMark,
} from "./consent/oneFieldKey.ts";
export type { OneFieldKeyMark } from "./consent/oneFieldKey.ts";
export {
  admitsMissingFieldConditionType,
  keyConditionRefusal,
} from "./linkageKeyCondition.ts";
export type { KeyConditionRule } from "./linkageKeyCondition.ts";
export { getDefaultStandardization } from "./defaults/builtInStandardization.ts";
export { lastNameColumn } from "./personColumns.ts";
export {
  ExchangeSpecSchema,
  StoredRecordExchangeSpecSchema,
  atLowestExchangeFileVersion,
  parseExchangeSpec,
  safeParseExchangeSpec,
} from "./config/exchangeSpec.ts";
export type { ExchangeSpec } from "./config/exchangeSpec.ts";
export {
  MATCHING_KEY_CONFIG_REFUSALS,
  matchingKeyUnavailableReason,
} from "./config/matchingKeyAvailability.ts";
export type { MatchingKeyUnavailableReason } from "./config/matchingKeyAvailability.ts";
export {
  assertBothSidedDeduplicateImplemented,
  assertDeduplicateImplemented,
  countOnlyShapeViolation,
  runsSinglePassLink,
  swapPairTransformsDiffer,
} from "./linkageTermsPolicy.ts";
export {
  LinkageStrategySchema,
  LinkageTermsSchema,
  MAX_NAME_LENGTH,
  MAX_PAYLOAD_ENTRIES,
  MAX_TEXT_LENGTH,
  MAX_TRANSFORM_PATTERN_LENGTH,
  NAME_SHAPE_PATTERN,
  PRIVATE_KEY_IDENTITY_MESSAGE,
  TEXT_CONTROL_CHAR_MESSAGE,
  TEXT_CONTROL_CHAR_PATTERN,
  TEXT_DIRECTION_MESSAGE,
  reasonTermsCannotStateIdentity,
  linkageKeyFieldNames,
  payloadColumnWrittenIndexes,
  referencedLinkageFieldNames,
  safeParseLinkageTerms,
  safeParseLinkageTermsTheReaderWrote,
} from "./config/linkageTermsSchema.ts";
export {
  payloadReceiveFilledNotice,
  payloadReceiveFillsOnFirstRun,
} from "./config/recurringTerms.ts";
export {
  AT_LEAST_TWO_CHARACTERS_LABEL,
  MAX_DISPLAYED_PARAMS,
  NULL_IF_BOTH_VALUE_PARAMS_MESSAGE,
  PRIVATE_KEY_FUNCTION_MESSAGE,
  PRIVATE_KEY_PARAM_MESSAGE,
  PRIVATE_KEY_PARAM_NAME_MESSAGE,
  TRANSFORM_PARAM_COUNT_MESSAGE,
  isAtLeastTwoCharactersFilter,
} from "./config/transformParamDisplay.ts";
export {
  changedPartnerBoundTerms,
  compareTerms,
  partnerBoundTerms,
  payloadWithoutColumnDescriptions,
  termsDeltaIsEmpty,
} from "./linkageTermsNegotiation.ts";
export { deriveAcceptedLinkageTerms } from "./config/acceptedLinkageTerms.ts";
export type {
  PartnerBoundTerms,
  PayloadColumnsChange,
  TermsDelta,
  PartnerDeduplicateChange,
} from "./linkageTermsNegotiation.ts";
export {
  TermsChangeRefusedError,
  breaksRoleTieOnIdentity,
  releasableTermsRotation,
  termsDifferenceLocalKeys,
  termsDifferenceRefusedBy,
} from "./protocolSetup.ts";
export type {
  ReleasableTermsRotation,
  TermsChange,
  TermsDifferenceRefusedBy,
  TermsRotation,
} from "./protocolSetup.ts";
export type { NextSecretInputs } from "./nextSecret.ts";
export { termsDeltaSections } from "./termsDeltaDisplay.ts";
export type {
  CountOnlyShapeViolation,
  ResolvedMatching,
} from "./linkageTermsPolicy.ts";
export type {
  LinkageField,
  LinkageKey,
  LinkageKeyCondition,
  LinkageKeyElement,
  LinkageStrategy,
  LinkageTerms,
  Output,
  Payload,
  TransformStep,
} from "./config/linkageTermsSchema.ts";
export {
  INVITATION_ACCEPT_ROUTE_PATH,
  INVITATION_LIFETIME_SECONDS,
  INVITATION_NEWER_REMEDY,
  InvitationDecodeError,
  assertInvitationLifetimeSeconds,
  invitationExpires,
  MAX_ENCODED_INVITATION_LENGTH,
  MAX_RAW_INVITATION_LENGTH,
  MAX_ENDPOINT_HOST_LENGTH,
  MAX_INVITATION_LIFETIME_SECONDS,
  decodeInvitation,
  encodeInvitation,
  endpointRequiresRetainedFiles,
  hasExpiryInstantPassed,
  isInvitationExpired,
  isInvitationTranscriptionFault,
  isNewerInvitationVersionError,
  relayLocatorFromOwnRelay,
  readInvitationText,
  stripInvitationWhitespace,
  WebRTCEndpointSchema,
} from "./config/invitation.ts";
export {
  DEMO_SITE_ORIGIN,
  REDIRECTED_DEMO_SITE_ORIGIN,
  isDemoSiteLinkOrigin,
} from "./config/demoSiteLink.ts";
export {
  MAX_SFTP_RELAY_URL_LENGTH,
  SftpRelayUrlError,
  sftpRelayUrlRefusal,
} from "./config/sftpRelayUrl.ts";
export type { SftpRelayUrlProblem } from "./config/sftpRelayUrl.ts";
export {
  MAX_ENCODED_TERMS_UPDATE_LENGTH,
  TERMS_UPDATE_NEWER_REMEDY,
  TermsUpdateRefusedError,
  decodeTermsUpdate,
  encodeTermsUpdate,
  termsUpdateFor,
} from "./config/termsUpdate.ts";
export type { TermsUpdate, TermsUpdateCheck } from "./config/termsUpdate.ts";
export {
  PLACEHOLDER_IDENTITY,
  unnamedPartyIdentity,
} from "./config/partyIdentityLabel.ts";
export type {
  ConnectionEndpoint,
  FileDropEndpoint,
  InvitationTextReading,
  InvitationTextRefusal,
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "./config/invitation.ts";
export {
  PLACEHOLDER_SFTP_HOST,
  PLACEHOLDER_SSH_USERNAME,
  endpointFromConnection,
} from "./config/endpointProducer.ts";
export {
  MAX_FOLDER_NAME_LENGTH,
  isBareFolderName,
  lastPathSegment,
} from "./config/folderName.ts";
export {
  SftpPortSchema,
  formatSftpUrl,
  isBareSftpHost,
  isSftpPort,
  parseSftpServerAddress,
  parseSftpUrl,
  sftpUrlDirectoryFault,
} from "./config/sftpUrl.ts";
export type { SftpUrlFields } from "./config/sftpUrl.ts";
export {
  decodeUrlComponent,
  redactUrlCredentials,
} from "./utils/urlComponents.ts";
export {
  callProvisionEndpoint,
  hostForAuthority,
  provisionEndpointLabel,
  provisionModeOf,
  provisionRequest,
  requestProvisionedServerAddress,
  serverProvisionOf,
  withProvisionedServerAddress,
} from "./config/serverProvision.ts";
export type { ProvisionedServerAddress } from "./config/serverProvision.ts";
export {
  CONNECTION_BLOCK_DOC_URL,
  CONNECTION_BLOCK_NOTICE,
  FILE_SYNC_INACTIVITY_LINES,
  POLL_INTERVAL_LINES,
} from "./config/connectionGuidance.ts";
export { commentBlock, commentKey } from "./config/yamlComments.ts";
export {
  annotateUnsetPayloadReceive,
  removeUnsetPayloadReceiveNote,
  serializeExchangeDocument,
} from "./config/exchangeDocument.ts";
// How a reader of an operator's exchange file names the settings the schema
// refused, in the file's own spelling.
export {
  documentValueAt,
  keyAsWritten,
  namedFieldList,
  refusedDocumentFields,
  refusesUnallocatedServerHost,
  relayUrlRefusalSentences,
} from "./config/exchangeDocumentRefusal.ts";
export {
  assembleExchangeSpec,
  connectionFromLocator,
  mintExchangeFile,
  mintExchangeSpec,
} from "./config/exchangeFile.ts";
export type {
  ExchangeFileConnection,
  ExchangeFileInput,
  ExchangeLocator,
  WebRTCExchangeLocator,
} from "./config/exchangeFile.ts";
export {
  MetadataSchema,
  OwnColumnSelectionSchema,
  assertCountOnlyTransmitsNoColumn,
  countOnlyTransmitsColumn,
  describeUndeclaredColumns,
  disclosedColumnNames,
  identifierTypedColumnNames,
  inferredRecordIdentifierStatement,
  inferMetadata,
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
  linkageDateOfBirthColumn,
  overlongDisclosedColumnPositions,
  ownResultColumnNames,
  safeParseMetadata,
  safeParseMetadataTheReaderWrote,
  SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS,
  undeclaredColumnNames,
} from "./config/metadata.ts";
export type {
  ColumnMetadata,
  InferMetadataOptions,
  Metadata,
  MetadataInferenceMode,
  OwnColumnSelection,
} from "./config/metadata.ts";
export {
  FINGERPRINT_REGEX,
  partnerPinIsPresent,
  safeParsePartnerFingerprint,
  safeParsePartnerPredecessor,
  safeParseSigningConfig,
} from "./config/signing.ts";
export type { PartnerPredecessor, SigningConfig } from "./config/signing.ts";
export {
  DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
  DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
  DEFAULT_VAULT_KV_MOUNT,
  safeParseKeyStoreConfig,
} from "./config/keyStore.ts";
export type {
  KeyStoreConfig,
  VaultKeyStoreConfig,
  VaultKubernetesAuth,
} from "./config/keyStore.ts";
export { bytesEqual } from "./utils/crypto.ts";
export {
  MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
  MlDsa87SigningUnavailableError,
  READABLE_SIGNING_IDENTITY_VERSIONS,
  SIGNING_CERTIFICATE_V2_VERSION,
  SIGNING_CERTIFICATE_VERSION,
  SIGNING_IDENTITY_MIGRATIONS,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
  assertSigningKeyHandle,
  certificateAuthorizesIdentity,
  certificateFromIdentityDocument,
  computeCertificateFingerprint,
  createSigningCertificate,
  createSigningCertificateV2,
  createSuccessionStatement,
  generateSigningIdentity,
  isDualCertificate,
  ownCertificateFingerprints,
  parseCertificate,
  parseSigningIdentity,
  partnerCertificateCondition,
  serializeCertificate,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
  verifyPartnerSuccession,
} from "./records/signingIdentity.ts";
export type {
  CertificateBody,
  DualSigningCertificate,
  MlDsa87PrivateJwk,
  MlDsa87PublicJwk,
  OwnCertificateFingerprints,
  SigningCertificate,
  SigningCertificateV1,
  SigningCertificateV2,
  SigningIdentity,
  SigningIdentityV1,
  SigningIdentityV2,
  SigningKeyHandle,
  SuccessionStatement,
} from "./records/signingIdentity.ts";
export { RUNTIME_ML_DSA_87_SUPPORT } from "./records/mlDsa87.ts";
export type { MlDsa87Support } from "./records/mlDsa87.ts";
export {
  derivedFieldSteps,
  FAN_OUT_FUNCTION_NAMES,
  fieldSourceColumnTypes,
  heldBackColumnNames,
  matchedFieldColumns,
  STANDARDIZATION_FUNCTION_DESCRIPTORS,
  StandardizedField,
  runPipeline,
  termsDeclareCandidateSet,
} from "./standardization.ts";
export {
  NULL_IF_BOTH_VALUES_REFUSAL,
  declaresBothNullIfValues,
  describeParamFields,
  descriptorFor,
  isStepValid,
  validateParamValue,
} from "./standardizationStepParams.ts";
export type { ParamField } from "./standardizationStepParams.ts";
export {
  computeFieldCoverage,
  createFieldCoverageAccumulator,
  isSilentEmpty,
} from "./fieldCoverage.ts";
export type { FieldValueCoverage } from "./fieldCoverage.ts";
export {
  assertFanOutImplemented,
  assertStandardizationMatchesTerms,
  assertTransformsCompile,
  assessLinkageSatisfiability,
  coalesceSubstitutesConstant,
  decideLinkageTermsVerdict,
  stepCanEmptyRealizedValue,
  summarizeLinkageShortfall,
  transformRefusalIn,
} from "./linkageSatisfiability.ts";
export {
  checkValueConstraints,
  summarizeDatasetConstraintViolations,
} from "./valueConstraints.ts";
export type {
  FieldValue,
  PersonColumn,
  StandardizationFunctionDescriptor,
} from "./standardization.ts";
export type {
  GradedLinkageKey,
  LinkageKeyFitness,
  LinkageTermsStanding,
  LinkageTermsVerdict,
  TransformRefusal,
} from "./linkageSatisfiability.ts";

// The one display model both acceptance surfaces render the inviter's proposed
// terms from -- the web consent screen and the CLI accept prompt -- so the
// judgment of what an acceptor is consenting to, and the escaping of every
// partner-controlled string in it, is made once rather than per surface.
export {
  LEGAL_AGREEMENT_FIELD_NOT_STATED,
  matchedFieldEntry,
  matchedFieldsWithColumns,
  summarizeInvitation,
  withholdsPartnerAssociationTable,
} from "./consent/invitationSummary.ts";
export type {
  InvitationConditionLine,
  InvitationKeySummary,
  MatchedFieldColumns,
  InvitationSummary,
} from "./consent/invitationSummary.ts";
// The classification and caveat copy that go with that display model: whether a
// fact the acceptance surfaces state is enforced by the exchange or rests on the
// partner's word, and the fixed sentences both surfaces render for it.
export {
  CONSENT_BASIS_MARKERS,
  CONSENT_FACTS,
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE,
  DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE,
  DEDUPLICATE_SHARED_RESULT_DISCLOSURE_STATEMENT,
  DEDUPLICATE_SOLE_RECEIVER_DISCLOSURE_STATEMENT,
  LESS_CERTAIN_KEY_COPY,
  ONE_FIELD_KEY_COPY,
  builtInRuleChoiceStatement,
  missingFieldConditionStatement,
  OUTBOUND_SEND_NO_PAYLOAD_SENTENCE,
  PROPOSED_NOT_APPLIED_NOTES,
  UNRECOGNIZED_TRANSFORM_NOTE,
  describeDeduplicatePair,
} from "./consent/consentFacts.ts";
export type { ConsentFactId } from "./consent/consentFacts.ts";
// The count every acceptance surface paints a partner-declared name list under,
// and the sentence a bounded list closes on: one cut and one wording across the
// CLI accept prompt and the two web surfaces.
export {
  MAX_DECLARED_NAMES_SHOWN,
  unshownDeclaredNamesLine,
} from "./consent/declaredNameBound.ts";
export {
  CSV_LINE_BYTE_CEILING,
  MAX_CSV_FILE_BYTES,
  loadCSVFile,
  streamCSVRows,
  readRowColumn,
  CsvLineByteCeilingError,
} from "./file.ts";
// The one accepted-value rule behind every CSV field delimiter Alcove reads or
// writes with: the default, the reserved detect choice, the spelling resolver,
// the choice predicate, the write-side resolution, the refusal the CLI flag and
// the configuration schema both state, and the clause a column refusal adds for
// a header that read as one column.
export {
  CSV_DELIMITER_DETECT,
  DEFAULT_CSV_DELIMITER,
  csvDelimiterRefusal,
  isCsvDelimiterChoice,
  normalizeCsvDelimiter,
  resultCsvDelimiter,
  singleColumnDelimiterClause,
} from "./csvDelimiter.ts";
export type { CSVRow } from "./file.ts";
// The text-direction controls no name may hold. Shared so the ingestion
// boundary, the terms schema's name shape, and the surfaces mirroring the
// identity rule agree on what a name and a recorded free-text value may contain.
export { BIDI_CONTROL_PATTERN } from "./utils/nameControls.ts";
export { inferDateInputFormatFromSource } from "./inferDateInputFormat.ts";

export {
  inferDateFormat,
  createDateFormatInferrer,
  columnValues,
} from "./utils/date.ts";
export type { DateFormatInferrer } from "./utils/date.ts";
export {
  CONFIRMING_PROTOCOL_STAGE_ID,
  assertTermsRunnable,
  countIsPartnerReported,
  describeExchangeStages,
  prepareForExchange,
  resolveExchangeInputs,
  resolveLinkageCardinality,
  runExchange,
  undeclaredColumnsForOwnResult,
} from "./exchange.ts";
export type {
  ExchangeBootstrapResult,
  ExchangeDataSpec,
  ExchangeResult,
  ExchangeStageDefinition,
  PayloadReceiveFillAnswer,
  PreparedExchange,
} from "./exchange.ts";
export {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS,
  REPLACED_PARTNER_CERTIFICATE_SENTENCE,
  WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT,
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
  partnerCertificateMoveUnrecordedMessage,
  replacedPartnerCertificateMessage,
} from "./exchange/signingChecks.ts";
export type {
  DivergentPartnerCertificate,
  PartnerCertificateMove,
  PartnerCertificateMoveRecorder,
  PartnerCertificateMoveUnrecordedNotice,
  PartnerCertificatePinRecorder,
  PartnerCertificateRefusalKind,
  PinnedCertificateSelfSignature,
} from "./exchange/signingChecks.ts";
export { assertFirstRoundWithinSetMaximum } from "./exchange/firstRoundCapacity.ts";
export { sendLocalFaultAbort } from "./partnerAbortFrame.ts";
export type { SinglePassPartnerSize } from "./exchange.ts";
export {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "./exchange/failureRecords.ts";
export {
  describeResolvedMatching,
  describeResolvedRunShape,
  projectPairTable,
} from "./pairTableProjection.ts";
export { describeEntityClusters } from "./entityClusterReport.ts";
export type {
  EntityClusterShape,
  EntityClusterSummary,
} from "./psi/entityClosure.ts";
export {
  AGREED_TERMS_VERSION,
  MAX_AGREED_TERMS_FILE_BYTES,
  parseAgreedTerms,
  serializeAgreedTerms,
} from "./records/agreedTerms.ts";
export type { AgreedTerms } from "./records/agreedTerms.ts";
export { verificationTerms } from "./records/verificationTerms.ts";
export type {
  AgreedTermsFileDifference,
  VerificationTerms,
  VerificationTermsSources,
} from "./records/verificationTerms.ts";
export {
  EXCHANGE_KEYS_MIGRATIONS,
  EXCHANGE_KEYS_VERSION,
  EXCHANGE_RECORD_OUTCOMES,
  EXCHANGE_RECORD_MIGRATIONS,
  EXCHANGE_RECORD_VERSION,
  parseExchangeRecord,
  parseVerificationKeys,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "./records/exchangeRecord.ts";
export { recordFileStamp } from "./records/recordFileStamp.ts";
export type {
  BuiltExchangeRecord,
  CommitmentName,
  ExchangeRecord,
  ExchangeRecordOutcome,
  VerificationKeys,
} from "./records/exchangeRecord.ts";
export {
  UNNAMED_PARTY_LABEL,
  displayPartyIdentity,
  redactAndDisplayPartyIdentity,
} from "./records/partyIdentityDisplay.ts";
export {
  ReceiptVerificationError,
  SIGNED_RECEIPT_MIGRATIONS,
  SIGNED_RECEIPT_V2_VERSION,
  SIGNED_RECEIPT_VERSION,
  parseDualSignedRecord,
  readDualSignedRecord,
  serializeDualSignedRecord,
} from "./records/signedReceipt.ts";
export type {
  DualSignedRecord,
  ReadDualSignedRecord,
  SignedReceiptParty,
  SignedReceiptVersion,
} from "./records/signedReceipt.ts";
export {
  deriveOurIdColumn,
  reconstructCommittedData,
  recordAlterationIsTheOnlyExplanation,
  recordedVersionMatches,
  recordedVersionReadable,
  reproductionMismatchCauses,
  resuppliedFilesAreFromAnotherRun,
  toRetainedResult,
  verifyExchangeRecord,
} from "./records/recordVerification.ts";
export type {
  CommitmentStatus,
  RecordVerificationReport,
  ResultSizeStatus,
  TermsHashStatus,
} from "./records/recordVerification.ts";
export {
  anchorsPhrase,
  decideSignedReceiptVerdict,
  partnerTermsForVerification,
  signedRecordExpectations,
  verifyDualSignedRecord,
} from "./records/signedReceiptVerification.ts";
export { OWN_IDENTITY_UNMATCHED_SENTENCE } from "./receiptVerdictText.ts";
export type {
  AnchoredCertificateStatus,
  AssertedIdentityStatus,
  CertificateBindingStatus,
  DualSignedRecordVerificationReport,
  LocalIdentityAnchor,
  LocalIdentitySource,
  PartnerPredecessorReport,
  ReceiptSignatureStatus,
  RunBindingStatus,
  SignedReceiptVerdictAnchor,
  SignedReceiptVerdictCheck,
  SignedReceiptVerdictGuidance,
  SignedReceiptVerdictHeadline,
  SignedReceiptVerdictParty,
  SignatureAlgorithms,
  SignedReceiptVerdictRunBinding,
  SignedRecordExpectationSources,
  UnanchoredCertificateClause,
} from "./records/signedReceiptVerification.ts";
export {
  assertDisclosedNamesCarriable,
  assertPayloadSendDisclosed,
  buildOutputTable,
  buildOutputTableRows,
  MATCHED_KEY_COLUMN,
  termsAsTheRunStatedThem,
} from "./payloadExchange.ts";
export { termsStatingDeclaredPayloadSend } from "./config/metadata.ts";
export type { OutputTableRows } from "./payloadExchange.ts";
export {
  authenticateConnection,
  assertSharedSecretReadyForHandshake,
  NEW_INVITATION_REMEDY,
  deriveAbortToken,
  offerablePrevious,
} from "./auth.ts";
export type { AuthResult, HandshakeSecretKind, RotationState } from "./auth.ts";
// The versions a build offers in its key-exchange hello (with suite 4 where
// the runtime has ML-KEM-1024, by detection), the most bytes a
// key-exchange message holds, the message of a silent peer's handshake
// timeout, the refusal both parties report when the two offers share none in
// some layer, and the line naming the suite a run negotiated.
export {
  KEX_HANDSHAKE_TIMEOUT_MESSAGE,
  describeKexSuite,
  detectSupportedVersions,
  isImplementedKexSuite,
  supportedVersions,
} from "./kex.ts";
export { KEX_MESSAGE_MAX_BYTES } from "./connection/frameSize.ts";
export type { ImplementedKexSuite } from "./kex.ts";
export { noCommonVersionMessage } from "./versionHello.ts";
export type {
  NegotiatedVersions,
  SupportedVersions,
  VersionLayer,
} from "./versionHello.ts";
// The rotation history and the failures its proofs report, for an application
// that keeps a previous secret and a history.
export {
  deriveHistoryVerifier,
  isHistoryVerifierOf,
  pruneRotationHistory,
  ROTATION_HISTORY_MAX_ENTRIES,
} from "./rotationHistory.ts";
export type { RotationHistoryEntry } from "./rotationHistory.ts";
export { LocalCopyBehindError, PartnerCopyBehindError } from "./errors.ts";
export {
  authorityMovingSignalingField,
  bareSignalingAuthority,
  deriveRendezvousPeerId,
  handshakeRoleForRendezvousRole,
  isBareSignalingHost,
} from "./rendezvous.ts";
export type { RendezvousRole, SignalingLocationField } from "./rendezvous.ts";
export {
  MAX_SIGNALING_SERVER_URL_LENGTH,
  SIGNALING_DISCOVERY_PATH,
  publishedSignalingServerURL,
  signalingDiscoveryDocumentSource,
  signalingServerFromDiscoveryDocument,
} from "./signalingDiscovery.ts";
export {
  WEB_APP_ADDRESS_REFUSED,
  isWebAppAddress,
  resolveWebAppSignalingServer,
  webAppOrigin,
} from "./webAppSignaling.ts";
export type { ResolveWebAppSignalingServerOptions } from "./webAppSignaling.ts";
export {
  allowedRelaysLeaveOutInvitationRelay,
  deriveRelayExchangeId,
  deriveRelayKey,
  mintRelayCredential,
  mintRunRelayCredential,
  RELAY_CREDENTIAL_MAX_TTL_SECONDS,
  runEnrollsAtInvitationRegistrar,
  selectRunRelay,
} from "./relayCredential.ts";
export type {
  RelayCredential,
  RunRelayConnection,
  RunRelaySelection,
  RunTurnServer,
  RunWebSocketRelay,
} from "./relayCredential.ts";
export {
  CLOUDFLARE_TURN_HOST,
  isKeptProviderTurnUrl,
  mintProviderTurnCredential,
  PROVIDER_TURN_CREDENTIAL_TTL_SECONDS,
  providerTurnEntryToMint,
  providerTurnServersFromAnswer,
  TURN_PROVIDER_MINT_HOSTS,
  TURN_PROVIDER_REQUEST_TIMEOUT_MS,
  turnProviderMintFailureCause,
  turnProviderMintRequest,
} from "./turnProvider.ts";
export { TURN_PROVIDER_NAMES } from "./config/turnProviders.ts";
export type {
  MintedTurnServer,
  TurnProviderMintOutcome,
  TurnProviderMintRequest,
  TurnProviderTransport,
} from "./turnProvider.ts";
export {
  INVITATION_RELAY_ENROLLMENT_WAIT_MS,
  invitationRelayEnrolledNotice,
  invitationRelayNotEnrolledStatement,
  isWebSocketRelayRefusal,
  LATER_TURN_URL_NOT_CONTACTED,
  LEFT_OUT_BY_CONNECTION_ALLOWED_RELAYS,
  NO_RELAY_CANDIDATE_GATHERED,
  registrarNotContactedReason,
  REGISTRAR_DISCLOSURE,
  RELAY_CHECK_BOUND_MS,
  RELAY_CHECK_ENROLLMENT_ID,
  RELAY_DISCLOSURE,
  relayCheckHeadline,
  relayCheckPlan,
  relayHostStatement,
  relayHostStatementLines,
  TURN_SERVER_NOT_REACHED_CODE,
  turnUrlTransport,
  WEBSOCKET_RELAY_CHECK_OUTCOMES,
  WEBSOCKET_RELAY_LINE_BELOW,
  webSocketRelayCheckId,
} from "./relayCheck.ts";
export type {
  RelayCheckContact,
  RelayCheckFields,
  RelayCheckHeadlineOptions,
  RelayCheckPlan,
  RelayCheckRegistrar,
  RelayCheckWebSocketRelay,
  RelayHostStatement,
  RelayHostStatementEntry,
  RelayTransport,
  WebSocketRelayCheckOutcome,
} from "./relayCheck.ts";
export {
  INVITATION_RELAY_REFUSES_UNTIL_ENROLLED,
  OWN_RELAY_REFUSES_UNTIL_ENROLLED,
  ownRelayEnrollAction,
  partnerEnrollRelayKeyWords,
  partnerStepSentence,
  RELAY_REFUSES_UNTIL_ENROLLED_AT_REGISTRAR,
  TURN_RELAY_CAUSE_NOT_REPORTED_MEANING,
  turnRelayCauseNotReportedAction,
  WEBSOCKET_RELAY_NOT_REACHED_ACTION,
  WEBSOCKET_RELAY_NOT_REACHED_MEANING,
  webSocketRelayRefusalWords,
  webSocketRelayUnexpectedMessageWords,
} from "./relayCheckWords.ts";
export type {
  RelayCheckWords,
  WebSocketRelayRefusalContext,
} from "./relayCheckWords.ts";
export {
  partnerCommandLead,
  partnerCommandsInline,
  partnerCommandsSentence,
  partnerFingerprintCommands,
  partnerTermsApplyCommands,
  partnerTermsUpdateCommands,
} from "./partnerCommands.ts";
export type { PartnerCommand, PartnerCommandStep } from "./partnerCommands.ts";
export {
  enrollRelayKey,
  enrollRelayKeyWithinWait,
  MAX_REGISTRAR_RETRY_AFTER_SECONDS,
  registerRelayKey,
  RELAY_REGISTRATION_RETRY_DELAYS_MS,
  relayRegistrarLabel,
  relayRegistrationNotice,
  relayRegistrationOutcomeDetail,
  REMOVED_CREDENTIAL_TEXT,
  REMOVED_EXCHANGE_ID_TEXT,
  REMOVED_RELAY_KEY_TEXT,
  sendRelayRegistration,
} from "./relayRegistrarClient.ts";
export type {
  OtherRegistrarRequest,
  RelayEnrollmentAnswer,
  RelayEnrollmentWithinWait,
  RelayRegistrarAnswer,
  RelayRegistrarTransport,
  RelayRegistrationEnvironment,
  RelayRegistrationOutcome,
} from "./relayRegistrarClient.ts";
export {
  buildWebSocketRelayProof,
  checkWebSocketRelayProof,
  deriveWebSocketRelayProofKey,
  parseWebSocketRelayProof,
  WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
  WebSocketRelayProofRefusedError,
} from "./websocketRelayProof.ts";
export type {
  BuildWebSocketRelayProofOptions,
  CheckWebSocketRelayProofOptions,
  WebSocketRelayProof,
  WebSocketRelayProofRefusal,
} from "./websocketRelayProof.ts";
// The shared chokepoint for parsing config/credential documents that may hold
// secrets, so a parse error never leaks source bytes. Consumed by the CLI (file
// reads, via its thin re-export) and the web app (an imported linkage-terms
// document); the raw `yaml` parsers are ESLint-banned outside this module in
// both apps.
export {
  parseSensitiveYaml,
  editSensitiveYamlDocument,
  parseSensitiveJson,
  SensitiveYamlParseError,
  describeYamlSyntaxPosition,
} from "./sensitiveFile.ts";
export type {
  SensitiveFileLabel,
  YamlSyntaxPosition,
} from "./sensitiveFile.ts";
