import { LEGAL_AGREEMENT_LABELS } from "@alcove/consent/termsSettingLabels";

import {
  LOCKLESS_RENDEZVOUS_LABEL,
  PEER_ID_LABEL,
  RETAIN_FILES_LABEL,
  TIMESTAMPS_LABEL,
  WRITE_WITHOUT_RENAMING_LABEL,
} from "@exchange/exchangeFilesModel";
import { OWN_FOLDER_LABEL, PARTNER_FOLDER_LABEL } from "@psi/sftpServerFields";
import { DUPLICATE_MATCHES_LABEL } from "@psi/deduplicateChoice";
import { LINKAGE_STRATEGY_LABEL } from "@psi/linkageStrategyChoice";
import { MATCHING_KEY_LABEL } from "@psi/matchingKeyModel";
import { RETENTION_NOTE_LABEL } from "@psi/receiptsModel";
import { SENT_COLUMNS_LABEL } from "@psi/termsUpdateLabels";

import {
  IGNORE_FILES_OLDER_THAN_LABEL,
  INACTIVITY_TIMEOUT_LABEL,
  PEER_TIMEOUT_LABEL,
} from "./connectionTuningModel";

/** The plain name of each setting whose own name does not say what it is: the
 * label of the control that sets it, where the console has one. */
const PLAIN_NAMES: Readonly<Record<string, string>> = {
  about: "Notes",
  allowed_blank_columns: "Columns that may be blank",
  csv_delimiter: "Field separator",
  include_matching_key: MATCHING_KEY_LABEL,
  include_own_columns: "Your columns in the result file",
  retention_disposition: RETENTION_NOTE_LABEL,
  metadata: "Your file's columns",
  standardization: "Fields cleaned before matching",
  "authentication.token_max_age_days": "Days before the shared secret expires",
  "connection.channel": "How the two parties connect",
  "connection.path": "Shared folder",
  "connection.inbound_path": PARTNER_FOLDER_LABEL,
  "connection.outbound_path": OWN_FOLDER_LABEL,
  "connection.role": "Your side of the exchange",
  "connection.stun": "STUN servers",
  "connection.turn": "TURN relays",
  "connection.turn.url": "TURN relay address",
  "connection.provider_options": "Extra SFTP tuning",
  "connection.sftp_relay": "SFTP relay",
  "connection.websocket_relay": "WebSocket relay",
  "connection.invitation_relay": "Your partner's relay",
  "connection.invitation_relay.turn": "Your partner's TURN relays",
  "connection.invitation_relay.stun": "Your partner's STUN servers",
  "connection.invitation_relay.websocket": "Your partner's WebSocket relay",
  "connection.invitation_relay.websocket_exchange_id":
    "Exchange id at your partner's WebSocket relay",
  "connection.invitation_relay.registrar":
    "Where this exchange's key is registered",
  "connection.relay_registrar": "Service that registers this exchange's key",
  "connection.relay_registrar.url": "Address of the registering service",
  "connection.relay_registrar.exchange_id": "Exchange id at your relay",
  "connection.server.host": "Server address",
  "connection.server.path": "Path on the server",
  "connection.server.username": "User name",
  "connection.server.secure": "Encrypted connection",
  "connection.server.private_key": "SSH private key",
  "connection.server.private_key_passphrase": "Private key passphrase",
  "connection.server.keyboard_interactive":
    "Answer sign-in prompts with the password",
  "connection.server.inbound_path": PARTNER_FOLDER_LABEL,
  "connection.server.outbound_path": OWN_FOLDER_LABEL,
  "connection.server.provision": "Service that starts the server",
  "connection.server.provision.auth": "Sign-in to that service",
  "connection.server.provision.auth.bearer": "Access token",
  "connection.server.provision.auth.username": "User name",
  "connection.options.connection_per_poll": "New SFTP session for each check",
  "connection.options.ignore_files_older_than_ms": `${IGNORE_FILES_OLDER_THAN_LABEL} (milliseconds)`,
  "connection.options.inactivity_timeout_ms": `${INACTIVITY_TIMEOUT_LABEL} (milliseconds)`,
  "connection.options.lockless_rendezvous": LOCKLESS_RENDEZVOUS_LABEL,
  "connection.options.max_reconnect_attempts":
    "Times to try a failed connection again",
  "connection.options.peer_id": PEER_ID_LABEL,
  "connection.options.peer_timeout_ms": `${PEER_TIMEOUT_LABEL} (milliseconds)`,
  "connection.options.poll_interval_ms":
    "Time between checks for your partner's files (milliseconds)",
  "connection.options.retain_files": RETAIN_FILES_LABEL,
  "connection.options.server_connect_timeout_ms":
    "Time allowed for each connection attempt (milliseconds)",
  "connection.options.timestamp_in_filename": TIMESTAMPS_LABEL,
  "connection.options.write_without_renaming": WRITE_WITHOUT_RENAMING_LABEL,
  "key_store.backend": "Kind of server that keeps the shared secret",
  "key_store.address": "Vault address",
  "key_store.mount": "Vault mount path",
  "key_store.path": "Path of the shared secret in Vault",
  "key_store.auth": "Vault sign-in",
  "key_store.auth.method": "Vault sign-in method",
  "key_store.auth.role": "Vault role",
  "key_store.auth.mount": "Vault sign-in mount path",
  "linkage_terms.algorithm": "What the result shows",
  "linkage_terms.date": "Date of the terms",
  "linkage_terms.deduplicate": DUPLICATE_MATCHES_LABEL,
  "linkage_terms.identity": "Your name",
  "linkage_terms.linkage_fields": "Fields to match on",
  "linkage_terms.linkage_keys": "Matching keys, in order",
  "linkage_terms.linkage_strategy": LINKAGE_STRATEGY_LABEL,
  "linkage_terms.legal_agreement.expiration_date":
    LEGAL_AGREEMENT_LABELS.expirationDate,
  "linkage_terms.legal_agreement.purpose": LEGAL_AGREEMENT_LABELS.purpose,
  "linkage_terms.legal_agreement.reference": LEGAL_AGREEMENT_LABELS.reference,
  "linkage_terms.output.expects_output": "You receive the matched results",
  "linkage_terms.output.share_with_partner":
    "Your partner receives the matched results",
  "linkage_terms.payload.receive": "Columns you expect from your partner",
  "linkage_terms.payload.send": SENT_COLUMNS_LABEL,
  "linkage_terms.version": "Version of the terms",
  "signing.identity_file": "Signing key file",
  "signing.mode": "Signed receipts",
  "signing.partner_fingerprint": "Your partner's signing key fingerprint",
};

/**
 * The plain name shown beside the key of a setting of `alcove.yaml`, `name`
 * being the key without the numbers of the list entries it is in. A setting
 * with no name of its own here takes the last part of its key, in words.
 */
export function plainSettingName(name: string): string {
  if (Object.hasOwn(PLAIN_NAMES, name)) return PLAIN_NAMES[name];
  const words = name
    .slice(name.lastIndexOf(".") + 1)
    .replaceAll("_", " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
