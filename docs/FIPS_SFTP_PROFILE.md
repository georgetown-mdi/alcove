---
title: "FIPS Deployment Profile for SFTP Exchanges"
---

# FIPS deployment profile for SFTP exchanges

This profile is the settings that hold an SFTP exchange's SSH negotiation to FIPS-approved algorithms, what each setting excludes, what happens when the partner's server offers nothing approved, and the one part of the handshake an operator cannot constrain. It is not a validated-module claim; what Alcove claims about module validation is in [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#fips-140).

## Scope: the command-line application

This profile applies to an SFTP exchange the CLI runs from an `alcove.yaml`. The web application also runs SFTP exchanges, and has no equivalent setting. The console's SFTP connection takes a fixed set of server fields and no transport-tuning block ([SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md#authoring-the-sftp-connection)), so apply the profile to the configuration you graduate to from the console ([CONSOLE.md](CONSOLE.md#graduating-to-a-scheduled-run)).

## What you can constrain, and what you cannot

The SSH handshake negotiates four things. Three are yours to set:

| Negotiated | Constrained by | Operator-settable |
|---|---|---|
| Key exchange | `algorithms.kex` | Yes |
| Encryption | `algorithms.cipher` | Yes |
| Message authentication | `algorithms.hmac` | Yes |
| Host-key type | `algorithms.serverHostKey` | **No** -- see [Host-key types cannot be constrained](#host-key-types-cannot-be-constrained) |

The three settable lists are sub-keys of the `algorithms` object inside [`connection.provider_options`](EXCHANGE_REFERENCE.md#connectionprovider_options), which documents the passthrough: which sub-categories survive its filter, what a partially-surviving or empty list does, and the lines each logs. This page gives the values.

## The settings

Copy this into the connection block of your `alcove.yaml`:

```yaml
connection:
  channel: sftp
  # ... your server, path, and options ...
  provider_options:
    algorithms:
      kex:
        - ecdh-sha2-nistp256
        - ecdh-sha2-nistp384
        - ecdh-sha2-nistp521
        - diffie-hellman-group14-sha256
        - diffie-hellman-group16-sha512
      cipher:
        - aes256-gcm@openssh.com
        - aes128-gcm@openssh.com
        - aes256-ctr
        - aes192-ctr
        - aes128-ctr
      hmac:
        - hmac-sha2-256-etm@openssh.com
        - hmac-sha2-512-etm@openssh.com
        - hmac-sha2-256
        - hmac-sha2-512
```

Order is preference order: the negotiation uses the first entry the partner's server also accepts. Drop entries from the end to narrow further; a shorter list reaches fewer partners.

### The reference the selection follows

The selection is the approved security functions of **FIPS 140-3 Annex A**, which incorporates **NIST SP 800-140C**, the CMVP-approved security functions list. The underlying publication for each category:

- **Key exchange** -- ECC and finite-field Diffie-Hellman key agreement per **SP 800-56A Rev. 3**; the NIST curves per FIPS 186-5 / SP 800-186, and the `group14`/`group16` MODP groups per that publication's approved safe-prime groups.
- **Encryption** -- AES (FIPS 197) in GCM (**SP 800-38D**) and CTR (**SP 800-38A**) modes.
- **Message authentication** -- HMAC (**FIPS 198-1**) over SHA-2 (**FIPS 180-4**).

Approval at the algorithm-standard level is not module-certificate approval; [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#fips-140) keeps the two apart.

### What each list excludes

- **`kex`** excludes `curve25519-sha256` and its `@libssh.org` spelling: X25519 is not an approved key-agreement algorithm on any OpenSSL Project certificate ([fips-provider-surface.md](notes/fips-provider-surface.md)), and certificate 5438, for the Amazon Linux 2023 module the variant image contains, names it in no table, approved or non-approved ([CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#what-certificate-5438-attests)). It also excludes every SHA-1 key exchange (`diffie-hellman-group1-sha1`, `diffie-hellman-group14-sha1`, `diffie-hellman-group-exchange-sha1`) and the group-exchange family generally, whose modulus the server chooses at handshake time rather than being one of the approved safe primes.
- **`cipher`** excludes `chacha20-poly1305@openssh.com` (not an approved algorithm), `3des-cbc`, and the AES-CBC suites. CBC is an approved mode; it is excluded for the SSH-specific plaintext-recovery weakness, not on FIPS grounds, so adding it back for a CBC-only server is a security tradeoff, not a compliance one.
- **`hmac`** excludes every `hmac-sha1` spelling and the `umac-*` family, which is not FIPS-approved. The `-etm@openssh.com` entries are the same HMAC construction in encrypt-then-MAC order and are listed first.

### The hmac list applies only to the non-AEAD fallback

When the negotiation selects an AES-GCM cipher, the MAC list is not used: those suites provide their own integrity, and the handshake records an empty MAC in both directions. The `hmac` list governs a run that falls back to a CTR cipher. Leaving it unset lets a CTR fallback negotiate `hmac-sha1`.

### What a mistake in a list does

- **A misspelled name in a list fails the run.** A name the SSH library does not know is refused when the connection is dialed, rather than dropped from the list: the error names `connection.provider_options.algorithms` and gives `Unsupported algorithm: <name>` as its cause. `alcove check` does not report it.
- **A value that is neither a list nor a map is refused when the file is read.** One name written without its leading `- `, one `@path`, or a blank value is a problem in `alcove check`, and the run ends before it connects. The message names the setting and shows the list form.
- **An empty list, or a map with none of `append`, `prepend`, and `remove`, narrows nothing.** The run goes on and offers the SSH library's default algorithms of that kind, which on an ordinary runtime include ones that are not approved. `alcove check` and the run each give a warning naming the setting.

Use lists for this profile. A kind of algorithm also takes a map of `append`, `prepend`, and `remove`, which changes the SSH library's defaults rather than replacing them. A misspelled name under `remove` removes nothing, and neither `alcove check` nor the run reports it.

## Host-key types cannot be constrained

`serverHostKey` is dropped from the `algorithms` passthrough: which host-key types a client accepts is a host-key-trust decision, and Alcove does not let a configuration file weaken it ([EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionprovider_options)). Setting it changes nothing, and `alcove check` and the run each give a warning naming it.

**`ssh-rsa`, which signs with SHA-1, stays in the host-key offer and cannot be excluded from negotiation.** On an ordinary runtime a dial made with the profile above offers, in order, `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ecdsa-sha2-nistp384`, `ecdsa-sha2-nistp521`, `rsa-sha2-512`, `rsa-sha2-256`, `ssh-rsa`, and the server picks from that list; from inside a FIPS-configured image the same dial offers that list without `ssh-ed25519` ([The default offer measured inside the image](#the-default-offer-measured-inside-the-image)). A server that offers only `ssh-rsa` is negotiated with, and no client-side setting refuses it.

**The control available instead is host-key fingerprint pinning.** Pin the server's key by its OpenSSH SHA-256 fingerprint, as [`connection.server.host_key_fingerprint`](EXCHANGE_REFERENCE.md#connectionserver) or `--server-host-key-fingerprint` ([CLI.md](CLI.md#sftp-host-key-trust)). With no pin, a non-interactive run does not connect.

- Pinning **does** bind the exchange to one server key. A different key, including a substituted one, fails the connection before authentication.
- Pinning does **not** change the signature algorithm. If the negotiation lands on `ssh-rsa`, the host-key signature over that handshake is an RSA SHA-1 signature, pinned key or not.

Closing that gap is a server-side change: see [What to ask of the partner's server](#what-to-ask-of-the-partners-server).

## When nothing approved overlaps

**In the key exchange, cipher, and MAC categories, the run fails at negotiation and never proceeds on an unapproved algorithm.** A partner's server with nothing approved to offer in one of the three produces a failed exchange, not a downgraded one. The host-key type is not among them: see [Host-key types cannot be constrained](#host-key-types-cannot-be-constrained).

Against a server restricted to a non-approved set in any one of the three categories, the failure arrives before authentication and before any SFTP session exists, so no exchange file is read or written. The message names the category:

| The partner's server accepts only | The run fails with |
|---|---|
| `curve25519-sha256` | `Handshake failed: no matching key exchange algorithm` |
| `chacha20-poly1305@openssh.com` | `Handshake failed: no matching C->S cipher` |
| `hmac-sha1` | `Handshake failed: no matching C->S MAC` |

The remedy is on the partner's server: enable an approved algorithm in that category ([What to ask of the partner's server](#what-to-ask-of-the-partners-server)). Widening your own list to reach them removes the control this profile provides.

### Distinguishing this from a runtime that cannot perform the algorithm

Two failures both end a run at the handshake, and their remedies are opposites:

- **The partner offers nothing approved** -- the messages above, naming a category (`key exchange algorithm`, `C->S cipher`, `C->S MAC`). The fix is on the partner's server.
- **Your own runtime cannot perform what was asked** -- the error names the missing primitive (today, X25519) rather than a category, and points at the server's administrator or at running from a different host. Alcove withholds from its offer any algorithm the running process cannot perform, so this failure means the server accepts nothing outside that withheld set. The mechanics, including what happens when part or all of a `kex` list is unavailable, are in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#key-exchange-algorithms-and-the-hosts-crypto-provider).

None of the profile's entries rests on X25519, so the profile itself does not cause the second case.

## Running in a FIPS-configured image

In a container configured with an OpenSSL FIPS provider, the provider build decides which SSH algorithms are available at all: the SSH stack reaches `node:crypto`, which dispatches through the configured provider. Which images include a provider is in [RELEASES.md](RELEASES.md#which-image-has-which-posture). From the provider measurements in [fips-provider-surface.md](notes/fips-provider-surface.md):

- **The profile's algorithms survive every measured provider build.** ECDH and finite-field DH are in the key-exchange listing of every build measured (3.0.8, 3.0.9, 3.0.21, and 3.5.7), as are the AES modes and HMAC-SHA-2 the cipher and hmac lists name.
- **`curve25519-sha256` is unavailable under a 3.5.x provider, and in the one FIPS image measured end to end.** X25519 keypair generation fails under a from-source 3.5.7 provider, while the from-source 3.0.8, 3.0.9, and 3.0.21 builds serve X25519. In the shipped FIPS image, which pairs the 3.5.7 OpenSSL Node links with the certified Amazon Linux provider module, X25519 keypair generation and derivation fail ([fips-variant-image.md](notes/fips-variant-image.md), [reading](spec/CONTAINER_IMAGES.md#the-fips-images-measured-reading)), and `openssl list` in the same image reads the module to contain no X25519 at all. The 3.0.x/3.5.x split is unverified for a mixed base-and-module pairing; confirm X25519 in your own image before depending on it.
- **MD5 is unavailable under a fips-only configuration.** Alcove pins and displays a host key by its SHA-256 fingerprint, so the pin is unaffected, but tooling that produces an MD5 fingerprint (`ssh-keygen -E md5`, and some server documentation) cannot be used inside such an image to derive the value you pin.

### The default offer measured inside the image

On an Amazon Linux 2023 host with kernel FIPS mode enabled (`/proc/sys/crypto/fips_enabled` reads `1`), the FIPS variant image -- containing the AL2023 FIPS provider module it pinned when the capture was taken, `3.0.8-d694bfa693b76001`, under a fips-only OpenSSL configuration -- was dialed at a listener that answers the SSH version banner, decodes the client's first packet (`SSH_MSG_KEXINIT`), and drops the connection. No key exchange completed. The dial had no `algorithms` block, so what it offered is the default:

| Negotiated | Offered by default from inside the FIPS image |
|---|---|
| Key exchange | `ecdh-sha2-nistp256`, `ecdh-sha2-nistp384`, `ecdh-sha2-nistp521`, `diffie-hellman-group-exchange-sha256`, `diffie-hellman-group14-sha256`, `diffie-hellman-group15-sha512`, `diffie-hellman-group16-sha512`, `diffie-hellman-group17-sha512`, `diffie-hellman-group18-sha512` |
| Encryption | `aes128-gcm@openssh.com`, `aes256-gcm@openssh.com`, `aes128-ctr`, `aes192-ctr`, `aes256-ctr` |
| Message authentication | `hmac-sha2-256-etm@openssh.com`, `hmac-sha2-512-etm@openssh.com`, `hmac-sha1-etm@openssh.com`, `hmac-sha2-256`, `hmac-sha2-512`, `hmac-sha1` |
| Host-key type | `ecdsa-sha2-nistp256`, `ecdsa-sha2-nistp384`, `ecdsa-sha2-nistp521`, `rsa-sha2-512`, `rsa-sha2-256`, `ssh-rsa` |

The key-exchange field also included `ext-info-c` and `kex-strict-c-v00@openssh.com`, which signal protocol extensions rather than naming algorithms.

Four names an ordinary runtime offers are absent:

- **`curve25519-sha256` and its `@libssh.org` spelling**, from the key exchange. X25519 cannot be performed in that image, and Alcove withholds the algorithms built on it ([Distinguishing this from a runtime that cannot perform the algorithm](#distinguishing-this-from-a-runtime-that-cannot-perform-the-algorithm)).
- **`chacha20-poly1305@openssh.com`**, from the ciphers.
- **`ssh-ed25519`**, from the host-key offer, which otherwise matches the list under [Host-key types cannot be constrained](#host-key-types-cannot-be-constrained), `ssh-rsa` included.

What follows for an SFTP deployment:

- **A FIPS-configured runtime narrows the offer by itself.** The ciphers it offers are approved algorithms with nothing set to make them so, and so is every key exchange it offers except `diffie-hellman-group-exchange-sha256`, whose modulus the server chooses. The profile's `kex` list removes that one and is narrower again.
- **It does not narrow message authentication or group exchange.** `hmac-sha1-etm@openssh.com` and `hmac-sha1` are offered by default, as is `diffie-hellman-group-exchange-sha256`. Without the settings above, a partner's server that accepts only `hmac-sha1` still negotiates it on a CTR fallback, and one that accepts only group exchange still negotiates a modulus it chose. A FIPS-configured image is not a substitute for the settings, and on a host not in FIPS mode the settings are the whole of the control.
- **The host-key type is beyond the reach of either.** `ssh-rsa` stays in the offer; excluding it is the partner server's to do.

The measurement is one image on one host, and it is what the client offers, not a completed negotiation. The negotiation behavior described elsewhere on this page is verified against a real SSH server on an ordinary runtime. Confirm the offer in your own image when its base image or provider build differs from the one above.

## What to ask of the partner's server

Alcove enforces none of the following; it constrains only what this side offers and accepts. Agree on these server-side settings with your partner out of band, alongside the exchange directory and account access ([DEPLOYMENT.md](DEPLOYMENT.md#sftp-server)):

- Restrict `KexAlgorithms`, `Ciphers`, and `MACs` to the same approved sets. A server restricted this way and a client running this profile fail closed toward each other.
- Restrict `HostKeyAlgorithms` to exclude `ssh-rsa`, and offer an `ecdsa-sha2-nistp256` or `rsa-sha2-256`/`rsa-sha2-512` host key. This is the only place the SHA-1 host-key signature can be closed.
- Publish the host key's SHA-256 fingerprint out of band so the pin can be set before the first run.

A partner who applies none of this is still reachable: the exchange either meets an approved algorithm in each of the key exchange, cipher, and MAC categories or does not run. The host-key type has no such limit on your side.

## See also

- [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#fips-140) - what Alcove does and does not claim about FIPS 140 validation
- [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionprovider_options) - the `algorithms` passthrough, its filter, and the lines it logs
- [CLI.md](CLI.md#sftp-host-key-trust) - host-key pinning, first-use trust, and rotation
- [DEPLOYMENT.md](DEPLOYMENT.md#sftp-server) - operating the SFTP server the exchange runs over
- [fips-provider-surface.md](notes/fips-provider-surface.md) - the provider measurements this profile's runtime guidance rests on
