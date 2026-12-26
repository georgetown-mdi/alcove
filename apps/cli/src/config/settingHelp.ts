/**
 * What each setting `alcove config set` changes does, by its name in the
 * configuration file. A program shows this text beside a field too, so none of
 * it names a command or a flag.
 */
export const SETTING_HELP: Readonly<Record<string, string>> = {
  format_version:
    "The version of the configuration format this file is written in. Alcove " +
    "states it in the files it writes, and refuses a file whose version is " +
    "newer than the ones it reads.",
  about:
    "Notes about the file, such as a label or a comment. Alcove keeps them " +
    "and never acts on them.",
  connection:
    "How this party reaches its partner: the channel, and the settings that " +
    "channel takes.",
  "connection.channel":
    "How the two parties reach each other: through an SFTP server (sftp), " +
    "through a folder both can open (filedrop), or over a direct connection " +
    "set up by a coordination server (webrtc). Each channel takes its own " +
    "connection settings.",
  "connection.server":
    "The SFTP server on sftp, or the coordination server on webrtc.",
  "connection.server.host":
    "The host name or IP address of the SFTP server, or of the coordination " +
    "server on webrtc.",
  "connection.server.port":
    "The server's port. When unset, it is 22 on sftp; on webrtc it is 443, " +
    "or 80 where connection.server.secure is false.",
  "connection.server.path":
    "On sftp, the folder on the server that both parties use; when unset, the " +
    "one the sign-in opens. On webrtc, the path the coordination server " +
    "answers at; / when unset.",
  "connection.server.username":
    "The user name to sign in to the SFTP server with. It has no effect on " +
    "webrtc.",
  "connection.server.secure":
    "Whether the connection to the coordination server is encrypted; true " +
    "when unset. Set it to false only for a server reached with no network " +
    "in between, such as a test server on this computer.",
  "connection.server.provision":
    "A service Alcove calls over HTTPS to start or create the server before " +
    "it is used.",
  "connection.server.provision.mode":
    "With start, every run calls the service to wake a server whose address " +
    "is fixed. With create, making an invitation calls it for a new server, " +
    "whose address is written into this file; start applies when unset.",
  "connection.server.provision.host":
    "The host name of the service that starts or creates the server.",
  "connection.server.provision.port":
    "The port of the service that starts or creates the server; 443 when " +
    "unset.",
  "connection.server.provision.path":
    "The path to call on the service that starts or creates the server; / " +
    "when unset.",
  "connection.server.provision.auth":
    "How Alcove signs in to the service that starts or creates the server: " +
    "with a token, or with a user name and password.",
  "connection.server.provision.auth.bearer":
    "The access token for the service that starts or creates the server. " +
    "Keep it in a file of its own and give that file as @ and its path; use " +
    "either a token or a user name and password.",
  "connection.server.provision.auth.username":
    "The user name for the service that starts or creates the server. It " +
    "needs connection.server.provision.auth.password beside it.",
  "connection.server.provision.auth.password":
    "The password for the service that starts or creates the server. Keep it " +
    "in a file of its own and give that file as @ and its path; it needs " +
    "connection.server.provision.auth.username beside it.",
  "connection.server.inbound_path":
    "The folder on the SFTP server that your partner's files arrive in, " +
    "where it is not the one you write to. It takes the place of " +
    "connection.server.path, and needs connection.server.outbound_path and " +
    "connection.options.retain_files beside it.",
  "connection.server.outbound_path":
    "The folder on the SFTP server that you write your files to, where it is " +
    "not the one your partner's files arrive in. It takes the place of " +
    "connection.server.path, and needs connection.server.inbound_path and " +
    "connection.options.retain_files beside it.",
  "connection.server.password":
    "The password for the SFTP server. Keep it in a file of its own and give " +
    "that file as @ and its path; use either a password or a private key.",
  "connection.server.private_key":
    "The SSH private key that signs in to the SFTP server, given as @ and " +
    "the key file's path. Use either a private key or a password.",
  "connection.server.private_key_passphrase":
    "The passphrase of the SSH private key, where the key has one. Keep it " +
    "in a file of its own and give that file as @ and its path.",
  "connection.server.keyboard_interactive":
    "Whether to answer the SFTP server's sign-in prompts with the password; " +
    "false when unset. Turn it on for a server that takes the password only " +
    "at such a prompt; it cannot answer a one-time code.",
  "connection.server.certificate":
    "An SSH certificate to sign in to the SFTP server with. It is not " +
    "supported yet, and a configuration that states it is refused.",
  "connection.server.host_key_fingerprint":
    "The fingerprint of the SFTP server's host key: SHA256: and 43 " +
    "characters, or @ and the path of a file that holds it. A server with " +
    "another key is refused, so list both keys while the server changes its " +
    "key.",
  "connection.server.known_hosts":
    "A file of known host keys to check the SFTP server against. It is not " +
    "supported yet, and a configuration that states it is refused: use " +
    "connection.server.host_key_fingerprint.",
  "connection.role":
    "This party's side of a webrtc exchange: inviter where it sent the " +
    "invitation, acceptor where it accepted one. The two parties' roles must " +
    "differ, so do not change it to fix a connection.",
  "connection.stun":
    "STUN servers, which help the two computers find a direct path to each " +
    "other, each a stun: or stuns: address. A list here replaces the " +
    "built-in server.",
  "connection.turn":
    "TURN relays, which pass the traffic along where no direct path opens, " +
    "each with its address and, where it needs one, a sign-in.",
  "connection.invitation_relay":
    "The relay your partner's invitation named, recorded when you accepted " +
    "it. Remove it to stop using that relay.",
  "connection.invitation_relay.turn":
    "The TURN relay addresses your partner's invitation named.",
  "connection.invitation_relay.stun":
    "The STUN server addresses your partner's invitation named.",
  "connection.invitation_relay.websocket":
    "The wss:// address of the WebSocket relay your partner's invitation " +
    "named.",
  "connection.invitation_relay.websocket_exchange_id":
    "The id that the WebSocket relay in your partner's invitation knows this " +
    "exchange by. It needs connection.invitation_relay.websocket beside it.",
  "connection.invitation_relay.registrar":
    "The https:// address, from your partner's invitation, where a run " +
    "registers this exchange's key so that the invitation's relay accepts " +
    "it.",
  "connection.allowed_relays":
    "The relays this party may use, each a host name with an optional port. " +
    "When unset, a run may use every relay the file lists; an empty list " +
    "allows none.",
  "connection.relay_registrar":
    "The service that tells your own TURN relay this exchange's key. Each " +
    "run that replaces the shared secret registers the new key there.",
  "connection.relay_registrar.url":
    "The https:// address of the service that tells your own TURN relay this " +
    "exchange's key: a host and an optional port.",
  "connection.relay_registrar.exchange_id":
    "The id your own TURN relay knows this exchange by. Anyone can test " +
    "whether an id is in use, so choose one that says nothing about either " +
    "party.",
  "connection.websocket_relay":
    "The wss:// address of a WebSocket relay your side runs, for a network " +
    "that blocks webrtc. A run moves to it when no other path opens.",
  "connection.options":
    "The connection's waits, and how files are written and kept in the " +
    "shared folder.",
  "connection.options.peer_timeout_ms":
    "How long to wait for the partner to arrive, in milliseconds. When " +
    "unset, it is an hour on sftp and filedrop, and ten minutes on webrtc.",
  "connection.options.inactivity_timeout_ms":
    "How long a partner who has arrived may send nothing before the run " +
    "fails, in milliseconds; an hour when unset. For a large exchange on " +
    "sftp or filedrop leave it unset, so the run waits longer while records " +
    "are matched.",
  "connection.options.server_connect_timeout_ms":
    "How long each attempt to connect to the server or folder may take, in " +
    "milliseconds; 30 seconds when unset. It has no effect on webrtc.",
  "connection.options.max_reconnect_attempts":
    "How many times to try a failed connection again, and on sftp how many " +
    "dropped sessions one run may recover from; 3 when unset, and 0 for " +
    "none. Raise it for an unreliable link; it has no effect on webrtc.",
  "connection.options.poll_interval_ms":
    "How long to wait between checks for the partner's next file, in " +
    "milliseconds; 5 seconds on sftp and a quarter of a second on filedrop " +
    "when unset. A shorter wait speeds up a small exchange, but an SFTP " +
    "server may drop a connection that checks too often.",
  "connection.options.timestamp_in_filename":
    "Whether the name of each message file this party writes includes the " +
    "time and a sequence number; false when unset. " +
    "connection.options.peer_id and connection.options.retain_files need it " +
    "to be true.",
  "connection.options.lockless_rendezvous":
    "Whether the two parties meet in the shared folder without a lock file; " +
    "false when unset. Turn it on for a folder that a sync service copies " +
    "between the parties; both parties must set it the same.",
  "connection.options.peer_id":
    "A readable name for this party, used in the name of every file it " +
    "writes to the shared folder; a random one for each run when unset. It " +
    "must differ from the partner's, and needs " +
    "connection.options.timestamp_in_filename to be true.",
  "connection.options.retain_files":
    "Whether to keep every exchange file in the shared folder as a record, " +
    "rather than delete each once it is read; false when unset. Both parties " +
    "must set it the same, and it needs " +
    "connection.options.lockless_rendezvous and " +
    "connection.options.timestamp_in_filename to be true.",
  "connection.options.ignore_files_older_than_ms":
    "Where connection.options.retain_files is true, the age in milliseconds " +
    "past which a run ignores an unanswered first file that an earlier run " +
    "left, or infinite to never ignore one. When unset, it is this party's " +
    "wait for the partner to arrive.",
  "connection.options.connection_per_poll":
    "Whether to open a new SFTP session for each check of the folder rather " +
    "than keep one open; false when unset. Turn it on for a server that " +
    "limits how long a session lasts, with a " +
    "connection.options.poll_interval_ms of a minute or more.",
  "connection.options.write_without_renaming":
    "Whether to write each file directly under its final name, for a server " +
    "that does not allow renames; false when unset. Turn it on only where " +
    "the folder never passes a file to the partner while it is still being " +
    "written.",
  "connection.provider_options":
    "Extra tuning for the SFTP connection, such as how often it checks that " +
    "the server still answers. It has no effect on webrtc.",
  "connection.sftp_relay":
    "The wss:// address of a relay in front of the SFTP server, named in " +
    "your invitations so that a partner who uses the web app can reach the " +
    "server.",
  "connection.path":
    "The full path, on this computer, of the shared folder that both parties " +
    "read and write.",
  "connection.inbound_path":
    "The full path, on this computer, of the folder your partner's files " +
    "arrive in, where it is not the one you write to. It takes the place of " +
    "connection.path, and needs connection.outbound_path and " +
    "connection.options.retain_files beside it.",
  "connection.outbound_path":
    "The full path, on this computer, of the folder you write your files to, " +
    "where it is not the one your partner's files arrive in. It takes the " +
    "place of connection.path, and needs connection.inbound_path and " +
    "connection.options.retain_files beside it.",
  "authentication.token_max_age_days":
    "The shared secret expires after this many days without a successful " +
    "run, and the parties then need a new invitation. When unset, it does " +
    "not expire; a change applies from the next successful run.",
  signing:
    "Signed receipts: whether this party signs them, with which key, and " +
    "which key it accepts from the partner.",
  "signing.mode":
    "Whether this party signs a receipt of each exchange: certificate signs " +
    "with your signing key, and none does not. A partner who signs refuses a " +
    "run that does not.",
  "signing.identity_file":
    "The path of your signing key file, where it is not in the default " +
    "place. A partner who trusts your current key refuses a run signed with " +
    "an unrelated one.",
  "signing.partner_fingerprint":
    "The fingerprint of the signing key you accept from your partner, " +
    "recorded by the first signed run when unset. Check a new value with " +
    "your partner before you set it.",
  "signing.partner_predecessor":
    "The partner's earlier signing key, recorded when they upgraded it, so " +
    "that older receipts can still be checked. Remove it if that key is " +
    "known to be compromised.",
  "signing.partner_predecessor.fingerprint":
    "The fingerprint of the partner's earlier signing key. Alcove records it " +
    "when the partner upgrades their key.",
  "signing.partner_predecessor.replaced_on":
    "The date the partner's earlier signing key was replaced here, as " +
    "YYYY-MM-DD. Alcove records it when the partner upgrades their key.",
  key_store:
    "Where the shared secret is kept in place of the key file: one secret in " +
    "a Vault or OpenBao server. It is for a scheduled job that has no folder " +
    "it can write to.",
  "key_store.backend":
    "The kind of server that keeps the shared secret; vault is for both " +
    "Vault and OpenBao.",
  "key_store.address":
    "The address of the Vault server (such as " +
    "https://vault.example.org:8200). Over http the shared secret crosses the " +
    "network unencrypted, so use https.",
  "key_store.mount":
    "The mount path of the server's key-value engine, version 2; secret when " +
    "unset.",
  "key_store.path":
    "The path, under that engine's mount, of the secret that keeps the " +
    "shared secret, such as alcove/agency-b.",
  "key_store.auth": "How a run signs in to the Vault server.",
  "key_store.auth.method":
    "The way a run signs in to the Vault server. With kubernetes, it uses " +
    "the service account token of the pod it runs in.",
  "key_store.auth.role":
    "The Vault role that the pod's service account signs in under.",
  "key_store.auth.mount":
    "The mount path of the server's Kubernetes sign-in; kubernetes when " +
    "unset.",
  "key_store.auth.service_account_token":
    "The file that holds the service account token, as @ and its path. When " +
    "unset, it is the token file Kubernetes gives every pod.",
  retention_disposition:
    "A note for your own exchange record: where your copy of the result is " +
    "filed and how long it is kept. It is not sent to your partner; put no " +
    "personal data in it.",
  include_own_columns:
    "Adds columns of your input to your result file: disclosed adds the ones " +
    "you send to your partner, and all adds every column your metadata " +
    "lists, or every input column where there is no metadata. A count-only " +
    "exchange does not take it.",
  include_matching_key:
    "Whether your result file ends with a column naming the linkage key each " +
    "pair matched on; false when unset. It needs terms with the cascade " +
    "strategy that give you a result.",
  csv_delimiter:
    "The character between the fields of your input file and your result " +
    "file; a comma when unset. Give the character itself, tab for a tab, or " +
    "detect to find it from the input file and write the result with commas.",
};
