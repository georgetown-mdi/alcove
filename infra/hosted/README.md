# The project's hosted environment

This root describes the project's own hosted deployment of the web application -- the Cloudflare Pages project that serves it, the project's two custom domains, the DNS records for them and the Cloudflare zone settings in front of both -- so the edge settings are code a reviewer reads, and a drift is a plan that is not empty. Beside it, the project site's Pages project, served at the zone apex ([The project site](#the-project-site)), and the demo site's, a second deployment of the web application with a name of its own ([The demo site](#the-demo-site)). The zone's own records sit beside them: the `www` redirect, the records stating that no name in the zone sends or receives mail, the CAA records, and DNSSEC. A second zone, `alcoveproject.org`, is declared with the same zone settings and records outside any one site, and with names of its own for the same three Pages projects, `www` answering only with a redirect to the apex ([The second zone](#the-second-zone)). It is about the project's own deployments alone; an agency hosting the web application itself starts from [Hosting a copy of the web app](../../docs/DEPLOYMENT.md#hosting-a-copy-of-the-web-app) instead.

A merge into `staging` applies it: [`.github/workflows/infra_hosted.yaml`](../../.github/workflows/infra_hosted.yaml) plans it on a pull request, and plans and applies it on the merge, through GitHub OIDC. A weekly workflow plans it against the live resources and fails on any difference ([infra/account/README.md](../account/README.md#the-infrastructure-workflows)). What still takes the maintainer's own machine is under [By hand](#by-hand).

This document also holds the maintainer's runbook for the deployments themselves: the workflows that upload each site, the GitHub environments, secrets and variables they read ([Deploying to Cloudflare Pages](#deploying-to-cloudflare-pages)), the zone settings ([Custom domains and zone settings](#custom-domains-and-zone-settings)), the demo site's upload ([The demo site's upload](#the-demo-sites-upload)), and the project site ([The project site](#the-project-site)). What the hosted deployment is, which services run where, and the headers it serves are in [The project's hosted web deployment](#the-projects-hosted-web-deployment).

## The project's hosted web deployment

The project runs a public deployment of the web application at `psi.alcoveproject.org`, suitable for real exchanges and operated on a best-effort basis with no uptime commitment; [SHARED_RESPONSIBILITY.md](../../docs/SHARED_RESPONSIBILITY.md#responsibility-split-hosted-web-application) states what operating it takes on. Its `staging` builds are served at `staging.alcoveproject.org`, and [the demo site](#the-demo-site) at `demo.alcoveproject.org`.

- **The coordination server, the TURN relay, the WebSocket relay and the registrar are outside Cloudflare.** `signal.alcoveproject.org`, `turn.alcoveproject.org`, `relay.alcoveproject.org` and `registrar.alcoveproject.org` are DNS-only records in the `alcoveproject.org` zone, pointing at one host the project runs, which runs the broker, its nginx TLS front, the relay (coturn), the WebSocket relay and the relay's registrar. The relay's OpenTofu root, [`infra/relay-cloud`](../relay-cloud/README.md), declares the four records, and the four of the [earlier names](../../docs/NETWORK_REQUIREMENTS.md#the-projects-coordination-server-and-relays).
- **One listener on port 443, the relay's 443 front, routes each connection by the server name it asks for:** to the broker's front unopened; to coturn, terminating the TURN client's TLS itself and passing coturn the client's address; or to the WebSocket relay at `relay.alcoveproject.org`, terminating the TLS itself and passing the relay no client address ([infra/relay/README.md](../relay/README.md#the-websocket-relay)). The broker's front also answers on 8443.
- **The relays pause once the host has sent 10 GB in 24 hours.** Exchanges that need a relay fail until the last 24 hours' traffic falls to 5 GB, about a day after a burst; exchanges that connect directly keep working ([infra/relay/README.md](../relay/README.md#the-traffic-budget)).
- **The host stops itself once it has sent about $1 of traffic in a day,** and no new exchange that uses its coordination server or relays can start until the maintainer turns it back on ([infra/relay/README.md](../relay/README.md#starting-the-server-after-a-shutoff)).
- **The sites are served on `alcoveproject.org`, and their `data-bridge.org` names redirect.** Both zones are in the project's Cloudflare account, and their settings and records are declared in this [root](#the-second-zone). The `alcoveproject.org` zone is on the Free plan with DNSSEC on, and Google Trust Services issued the certificates its apex and site names serve, Let's Encrypt the one `www` serves (measured 2026-12-14).
- **The units and configuration** for the broker and its front are in [`infra/broker/`](../broker/README.md), and the relay's in [`infra/relay/`](../relay/README.md).

### Headers and caching on Cloudflare Pages

The headers the site sends, and what any host must do about caching and the fallback document, are in [Hosting a copy of the web app](../../docs/DEPLOYMENT.md#hosting-a-copy-of-the-web-app). On the names Cloudflare proxies (the production, staging, demo and project sites), `Strict-Transport-Security` comes from the zone's HSTS setting ([Custom domains and zone settings](#custom-domains-and-zone-settings)). The coordination server, relay, WebSocket relay and registrar names are DNS-only, and their TLS fronts send no HSTS header. About Pages itself:

- **Every response includes `access-control-allow-origin: *`.** Pages adds it, and `_headers` does not remove it. The site serves public static files and no response depends on a credential. On the project's `pages.dev` names, Pages also adds `x-robots-tag: noindex`; it does not add it on the custom domains (measured on the deployment).
- **A missing `/assets/` file** is answered by Pages as that section asks (measured on the Pages emulator, 2026-12-28).
- **A build file has an `ETag`** and is answered 304 when a request names it; the root document has none (measured 2026-12-25 on `psi.alcoveproject.org`).

### What the deployment logs

Each log the project's hosted deployment keeps, its fields, and how long it is kept are in [Services we host](../../docs/SERVICE_FACT_SHEET.md#what-each-service-sees-and-keeps); the settings behind them are in [the broker's notes](../broker/README.md#logging) and [the relay's](../relay/README.md#what-a-relay-from-this-template-logs-keeps-and-does); which service runs where is in [The project's hosted web deployment](#the-projects-hosted-web-deployment).

### The demo site

- **What its build sets:** `VITE_SIGNALING_SERVER_URL`, `VITE_DEFAULT_RELAY_TURN_URL`, `VITE_DEFAULT_RELAY_REGISTRAR_URL`, `VITE_DEFAULT_RELAY_WEBSOCKET_URL`, and `VITE_DEFAULT_RELAY_STUN_URL` from the same repository variables as the site's build, so its invitations and its `/alcove.json` name the same coordination server as production and it names the project's relay as [the default relay](../../docs/DEPLOYMENT.md#the-default-relay). It sets `VITE_DEFAULT_RELAY_MODE=on`, so every browser exchange on it uses that relay.
- **Where data can flow by default:** a browser exchange on the demo site uses the project's coordination server, lists the project's TURN relay, enrolls at its registrar, and connects to the project's WebSocket relay; it asks the relay's STUN server for its public address where the build names that server, and Google's STUN server where it does not; the pages come from Cloudflare. [PRIVACY.md](../../PRIVACY.md#hosted-web-application) states what each of those services can observe.

## What this root declares

| File            | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloudflare.tf` | The Pages project (`cloudflare_pages_project.hosted`, direct upload, production branch `main`) and both public names as its custom domains (`cloudflare_pages_domain.production` and `.staging`). A proxied DNS record for each public name: the production record points at the project's `pages.dev` name, and the staging record at the `staging` branch alias, `staging.<project>.pages.dev`. Four zone settings: SSL/TLS mode `Full (strict)` (`ssl = strict`), Always Use HTTPS, a minimum TLS version of 1.2 (`min_tls_version`), and HSTS at `max-age=15552000` without `includeSubDomains` or preload -- the values [Custom domains and zone settings](#custom-domains-and-zone-settings) records. The project site's Pages project (`cloudflare_pages_project.site`, direct upload, production branch `main`), its name as the project's custom domain (`cloudflare_pages_domain.site`), and a proxied record for that name (`cloudflare_dns_record.site_name`) pointing at the site project's `pages.dev` name. The demo site's Pages project (`cloudflare_pages_project.demo`, direct upload, production branch `main`), its name as the project's custom domain (`cloudflare_pages_domain.demo`), and a proxied record for that name (`cloudflare_dns_record.demo_name`) pointing at the demo project's `pages.dev` name |
| `zone.tf`       | The zone's records outside any one site. A proxied record for `www` (`cloudflare_dns_record.www`, `AAAA` to the discard address `100::`) and the zone's entry point for the redirect phase (`cloudflare_ruleset.redirects`). With `second_zone_id` set, its five rules answer every request on the apex, `www`, the two public names and the demo site's name with a `301` to the same path and query on its counterpart in the second zone, `www` going to the second zone's apex ([Redirecting to the second zone](#redirecting-to-the-second-zone)); with it empty, its one rule answers every request on `www` with a `301` to the same path and query on the site's name. On every name that answers with an address -- the apex, `www`, the two public names, the demo site's name and the DNS-only names -- a null MX (`cloudflare_dns_record.null_mx`, RFC 7505) and SPF `v=spf1 -all` (`cloudflare_dns_record.spf`); DMARC `v=DMARC1; p=reject` at `_dmarc` (`cloudflare_dns_record.dmarc`), with no report address. CAA `issue` records at the apex for each certificate authority that issues for a name in the zone (`cloudflare_dns_record.caa`, see [Certificate authorities](#certificate-authorities)). DNSSEC (`cloudflare_zone_dnssec.zone`) |
| `second_zone.tf` | The second zone's baseline, each resource declared only while `second_zone_id` is set: the zone settings `cloudflare.tf` sets (`cloudflare_zone_setting.second_zone_ssl`, `.second_zone_always_use_https`, `.second_zone_min_tls_version`, `.second_zone_hsts`); `www` (`cloudflare_dns_record.second_zone_www`) and the zone's redirect entry point (`cloudflare_ruleset.second_zone_redirects`), as in `zone.tf`; a null MX and SPF `v=spf1 -all` on the apex, `www` and the zone's three site names (`cloudflare_dns_record.second_zone_null_mx`, `.second_zone_spf`) and DMARC `v=DMARC1; p=reject` with no report address (`cloudflare_dns_record.second_zone_dmarc`); CAA `issue` records at the apex (`cloudflare_dns_record.second_zone_caa`); and DNSSEC (`cloudflare_zone_dnssec.second_zone`), declared only while `second_zone_dnssec` is also true. See [The second zone](#the-second-zone) |
| `second_zone_sites.tf` | The second zone's site names, each declared only while `second_zone_id` is set, on the Pages projects `cloudflare.tf` declares: the web application's two public names as custom domains of its project (`cloudflare_pages_domain.second_zone_public_name["production"]` and `["staging"]`), each with a proxied record (`cloudflare_dns_record.second_zone_public_name`) pointing where the first zone's counterpart points; the apex as the project site's custom domain (`cloudflare_pages_domain.second_zone_site`) with a proxied record to the site project's `pages.dev` name (`cloudflare_dns_record.second_zone_site_name`); and the demo site's name as the demo project's custom domain (`cloudflare_pages_domain.second_zone_demo`) with a proxied record to its `pages.dev` name (`cloudflare_dns_record.second_zone_demo_name`). See [The second zone](#the-second-zone) |
| `variables.tf`  | Every account-specific value -- the zone id, the Cloudflare account id, the three Pages project names, the two public names, the site's name, the demo site's name, and the DNS-only names (the relay host's, whose address records this root does not declare) -- with no default; and the second zone's id, apex, public names and demo site name, empty by default, and its DNSSEC switch, off by default ([The second zone](#the-second-zone))                                                                                                                                                                                                                                                                                                         |
| `providers.tf`  | The Cloudflare provider, which reads its token from the environment |

The records that serve a name, the Pages projects and DNSSEC have `prevent_destroy`, so a plan that would destroy or replace one fails instead of proposing it, as long as its block stays in the configuration. The Pages custom domains do not: a changed name replaces the domain, and a removed block deletes it. The mail and CAA records do not either: removing a name or a certificate authority from the list one comes from removes its record. The Pages projects' deployments are outside this root: [`pages_deploy.yaml`](../../.github/workflows/pages_deploy.yaml) uploads the web application's and the demo site's production deployments from a push to `main` and their `staging` previews from a push to `staging`, [`release.yaml`](../../.github/workflows/release.yaml) redeploys production from a release tag, [`site_publish.yaml`](../../.github/workflows/site_publish.yaml), run by hand, uploads the project site's production deployment, and [`site_deploy.yaml`](../../.github/workflows/site_deploy.yaml) its `staging` preview from a push to `staging`.

## State and credentials

Nothing this root reads or writes as a secret is in the repository:

- **State** is at `alcove/hosted/terraform.tfstate` in the AWS member account's state bucket, which [`infra/account`](../account/README.md#state-layout) declares private, versioned and encrypted at rest, configured by a gitignored `backend.hcl` passed at `tofu init` (template: `backend.hcl.example`). The state holds every value in `terraform.tfvars`, the Cloudflare account id and the zone id included. Moving a state from the management account's bucket: [infra/account/README.md](../account/README.md#moving-infrahosteds-state).
- **Values** are in a gitignored `terraform.tfvars` (template: `terraform.tfvars.example`), which `tofu` reads from this directory by default.
- **Credentials** come from the environment and are never variables: `CLOUDFLARE_API_TOKEN`, and the S3 state backend's AWS credentials, which the backend reads itself from its default chain (`AWS_PROFILE`, or the `AWS_*` variables): the maintainer's profile for the member account, or in a workflow one of two roles:
  - **Plan:** `alcove-infra-plan`, read-only, in the environments `infra-plan` and `infra-drift` ([infra/account/README.md, Plan role](../account/README.md#plan-role)).
  - **Apply:** `alcove-hosted-apply`, in the environment `infra-hosted-apply`, reads and writes this root's state and lock objects and nothing else ([infra/account/README.md, Hosted apply role](../account/README.md#hosted-apply-role)).

  With no AWS provider in this root, nothing checks which AWS account the credentials belong to; the backend's bucket name binds the state to the account that owns it.

  Two Cloudflare tokens keep reads apart from changes, and neither one's permissions are edited between runs:
  - **The plan token, `OpenTofu read`**, for import, plan and drift checks:
    - **Provider:** Cloudflare, an API token.
    - **Permissions:** Zone -> Zone Settings -> Read, Zone -> DNS -> Read and Zone -> Single Redirect -> Read on both zones, and Account -> Cloudflare Pages -> Read on the project's account.
    - **Scope:** both zones, and the project's account.
    - **Expiry:** none.
    - **Storage:** on the maintainer's Mac, the Keychain item `alcove-cloudflare-tofu`; in GitHub, the secret `CLOUDFLARE_API_TOKEN` of the environments `infra-plan` and `infra-drift` ([infra/account/README.md, Secrets](../account/README.md#secrets)).
  - **The apply token, `OpenTofu apply`**, used for the workflow's applies, and by hand only for an apply whose plan changes a Cloudflare resource:
    - **Provider:** Cloudflare, an API token.
    - **Permissions:** the same with Edit: Zone -> Zone Settings -> Edit, Zone -> DNS -> Edit and Zone -> Single Redirect -> Edit on both zones, and Account -> Cloudflare Pages -> Edit on the project's account. Applies have used each zone permission on both zones: on 2026-12-11 in the second, and by 2026-12-14 in the first.
    - **Scope:** both zones, and the project's account.
    - **Expiry:** none.
    - **Storage:** on the maintainer's Mac, the Keychain item `alcove-cloudflare-tofu-apply`; in GitHub, the secret `CLOUDFLARE_API_TOKEN` of the environment `infra-hosted-apply` ([infra/account/README.md, Secrets](../account/README.md#secrets)).
    - **A limit:** Cloudflare grants DNS Edit on a whole zone, not on chosen records, so this token can also change the relay host's records in both zones, which [`infra/relay-cloud`](../relay-cloud/README.md#cloudflare-apply-token) declares. The two roots are kept apart at AWS, by the apply roles, but not at Cloudflare.
  - Both zones are in this one root under these two tokens, each widened to the second zone rather than paired with a new one (both are): the provider reads one token, and a second copy of this root for the second zone would try to create the Pages projects that `prevent_destroy` guards. The zone grants can name a zone in another account the maintainer has access to: the plan token reads the second zone while it is in another account ([measured](#the-second-zone-as-measured) on 2026-12-03).
  - Single Redirect is for `cloudflare_ruleset.redirects` and `cloudflare_ruleset.second_zone_redirects`; DNSSEC needs nothing beyond DNS ([measured](#what-the-live-account-and-zone-do) on 2026-10-26: the DNSSEC import ran under DNS Read). A plan of the ruleset sends its rules to the API as a dry run (`POST .../rulesets?dry_run=true`, measured against a stand-in API on 2026-10-26); a refused dry run is a plan warning, not an error.

  Creating a record needed DNS Edit, and creating a Pages project and adding its domain needed Cloudflare Pages Edit, both measured on the first site apply (2026-10-12); changing a zone setting needs Zone Settings Edit. A token's policy shows only in the Cloudflare dashboard: a read through the token succeeds whatever Edit it lacks, and an apply missing one fails with `403` partway, after creating what it could (2026-10-22). Without Zone Settings Read, the zone-setting imports fail with `403`. The permission list `GET /zones` returns is the account member's, not the token's, so it does not show what the token holds.

Neither token above goes to the relay host, and no Cloudflare token exists for it. The host renews by ACME TLS-ALPN-01, which its 443 front passes to the ACME client, so it holds no Cloudflare credential and writes no DNS record ([infra/relay/README.md](../relay/README.md#certificates)).
The relay host's names (`dns_only_names`, whose address records this root does not declare) must stay unproxied, since the authority validates each on 443 at the name's address.

`.gitignore` in this directory keeps `.terraform/`, state, plan files, tfvars and `backend.hcl` out of a commit. Commit `.terraform.lock.hcl`, which `tofu init` writes: it pins the provider builds a later run installs.

A plan run by hand prints the account ids unmasked, so do not paste its output anywhere public. What a workflow run's public log and summary mask, and what stays readable there: [infra/account/README.md](../account/README.md#what-a-runs-log-shows).

## Applying

1. **Open a pull request into `staging`.** Its plan waits for the maintainer's approval in `infra-plan`, then shows in the run's summary.
2. **Read the plan.** Read every `will be destroyed` and `must be replaced` in it. `prevent_destroy` refuses to destroy or replace a record that serves a name, a Pages project or DNSSEC while its block is in the configuration, but removing the block removes the protection with it, and the Pages custom domains have none ([What this root declares](#what-this-root-declares)).
3. **Merge.** The apply waits for the maintainer's approval in `infra-hosted-apply`, then plans again and applies that plan in the same job.

An apply that fails partway keeps in the state what it changed, and [a run started by hand](#starting-a-run-by-hand) applies the rest. How the runs queue, what they print and what Dependabot's pull requests need: [infra/account/README.md](../account/README.md#the-infrastructure-workflows).

### Starting a run by hand

This plans and applies `staging` with the stored values, once the maintainer approves it in `infra-hosted-apply`:

```sh
gh workflow run infra_hosted.yaml --ref staging
```

GitHub accepts `gh workflow run` only for a workflow file that is on the default branch, `main`. While `infra_hosted.yaml` is not there, do this instead:

- **A changed value:** store it in all three environments ([Changing a value](#changing-a-value)), then apply [by hand](#by-hand).
- **A failed apply:** re-run the failed run (`gh run rerun <id> --failed`) while `staging` holds no newer change to this root, since a re-run applies that run's own commit. Otherwise apply [by hand](#by-hand).
- **Drift:** apply [by hand](#by-hand) to put the declared setting back. A change to the configuration goes through a pull request, whose merge starts its own run.

### Changing a value

The values are in the `TFVARS_HOSTED` secret, not in the repository, so changing one starts no run and shows no plan. Edit `terraform.tfvars`, then, with `gh` authenticated as a repository admin:

1. Store it in the environment the drift plan reads, plan it, and read the plan. The run fails on any difference, which here is the change:

   ```sh
   gh secret set TFVARS_HOSTED --env infra-drift --repo georgetown-mdi/alcove < infra/hosted/terraform.tfvars
   gh workflow run infra_drift.yaml --ref main
   ```

2. Store it in `infra-plan` and `infra-hosted-apply` with the same command, then [start the apply](#starting-a-run-by-hand) and approve it.

A value a merged change needs is stored in all three before the merge. Write each map on one line ([infra/account/README.md](../account/README.md#secrets)).

### By hand

These take the maintainer's own machine:

- **The tokens and secrets:** creating a Cloudflare token, and storing it and `TFVARS_HOSTED` in the GitHub environments.
- **Adopting live resources** into a fresh state ([below](#adopting-the-live-resources)), and any `tofu state` command.
- **The dashboard steps:** renaming a Pages project, and moving a zone between accounts or its DS record ([DNSSEC](#dnssec), [The order around the move](#the-order-around-the-move)).
- **An apply without the workflow**, while GitHub Actions is unavailable or [no run can be started by hand](#starting-a-run-by-hand). Apply `staging`'s tip with the values `TFVARS_HOSTED` holds, and nothing else: the next workflow run applies those, and so undoes anything they do not hold. The state's lock keeps the two from running at once.

```sh
cd infra/hosted
cp backend.hcl.example backend.hcl            # fill in the state bucket
cp terraform.tfvars.example terraform.tfvars  # fill in every <...>
export AWS_PROFILE=<profile> CLOUDFLARE_API_TOKEN=<token>
tofu init -backend-config=backend.hcl
tofu plan -out=hosted.tfplan
tofu apply hosted.tfplan
```

`tofu init` and `tofu plan` run with the plan token. An apply whose plan changes a record, a zone setting, the redirect ruleset, DNSSEC or a Pages project runs with the apply token, exported as `CLOUDFLARE_API_TOKEN` for that apply alone; an apply whose plan lists no Cloudflare change runs with the plan token.

### Changing state and values together

A `tofu import` or `tofu state` change made by hand and a changed value reach the workflow separately, and a run between the two can plan to create, replace or remove live resources. For a change that needs both:

1. See that no `infra_hosted.yaml` run is in progress or waiting for approval. Until the last step, merge nothing that changes this root and approve no run of it.
2. Make the imports or state changes with the new values in `terraform.tfvars`, until a plan by hand shows only what you expect.
3. Store those values in `TFVARS_HOSTED`'s three environments, and apply if the plan lists a change ([Changing a value](#changing-a-value)). Do this before opening or merging any pull request that touches this root.

[Removing the second zone from this root](#removing-the-second-zone-from-this-root) stores the values first, for the reason given there.

### Adopting the live resources

On a fresh state the resources already exist, so the first run adopts them into state rather than creating them: an apply that tried to create them would collide with the live ones. The maintainer does this by hand, with no apply run waiting for approval: import each once, after `tofu init` and before any apply, then plan, and import whatever the plan still lists as a create but already exists live. The import needs the plan token and the maintainer's own AWS profile, since the plan role cannot write the state.

A single live resource added to a state that already holds the others goes through a pull request instead, with an `import` block beside its declaration, removed once applied. Its pull request's plan lists it under `to import`, and the merge imports it. Name the ids by variable, as [`infra/relay-cloud/dns.tf`](../relay-cloud/dns.tf) does, since the repository is public:

```hcl
import {
  to = cloudflare_zone_setting.ssl
  id = "${var.cloudflare_zone_id}/ssl"
}
```

Do not run `tofu import` by hand for a resource `staging` does not declare yet: an apply of `staging` before the merge would destroy the live resource.

The imports by hand:

```sh
tofu import 'cloudflare_dns_record.public_name["staging"]' '<zone-id>/<record-id>'
tofu import 'cloudflare_dns_record.public_name["production"]' '<zone-id>/<record-id>'
tofu import cloudflare_zone_setting.ssl '<zone-id>/ssl'
tofu import cloudflare_zone_setting.always_use_https '<zone-id>/always_use_https'
tofu import cloudflare_zone_setting.min_tls_version '<zone-id>/min_tls_version'
tofu import cloudflare_zone_setting.hsts '<zone-id>/security_header'
```

The minimum TLS version is the one setting a state that already holds the others lacks. Until it is in state, `tofu plan -detailed-exitcode` exits `2` and lists `cloudflare_zone_setting.min_tls_version` as a create; import it with the line above, and the plan lists it as an update to `1.2` only when the zone's current value differs, which the apply with the apply token sets. The plan exits `0` once the zone's value is `1.2`, after that apply or at once when it already is. The second zone's is imported or created with the rest of its baseline ([Adopting or creating it](#adopting-or-creating-it)).

The Pages project and its domains are imported the same way, under the same names, with these import ids, measured on the web application's project on 2026-10-22:

```sh
tofu import cloudflare_pages_project.hosted '<account-id>/<project-name>'
tofu import cloudflare_pages_domain.production '<account-id>/<project-name>/<production public name>'
tofu import cloudflare_pages_domain.staging '<account-id>/<project-name>/<staging public name>'
```

Renaming a Pages project is a dashboard step, not a change to `pages_project_name` alone: the provider replaces a project whose `name` changes, which `prevent_destroy` refuses. With no run of this root able to start in between ([Changing state and values together](#changing-state-and-values-together)):

1. Rename the project in the dashboard, and set the deploy variable that names it on both environments before any deploy runs.
2. Update `terraform.tfvars`, then `tofu state rm` the project and its domains, in both zones, and import them again under the new name with the ids above. The next plan has no changes.
3. Store the new name in `TFVARS_HOSTED`'s three environments ([Changing a value](#changing-a-value)). There is nothing to apply. A workflow run before this step fails, since the old name against the new state plans a replacement.

The rename keeps the project's `pages.dev` address, so the records pointing at it need no change: the web application's project, `alcove-app`, answers at `alcove-link.pages.dev`, the address it was created with. The demo site's project, `alcove-demo`, answers at `alcove-demo.pages.dev`.

A record id is the `id` of `GET https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records?name=<public name>`.

The project site's project, domain and record were not imported: the apply created them. Before an apply that creates the record, list what the zone already holds at the apex with the same request, `name` set to the site's name. A record there of type `A`, `AAAA` or `CNAME` collides with the one this root creates; delete it, or import it as `cloudflare_dns_record.site_name` when it is already the `CNAME` this root declares.

The demo site's project, domain and record are created by an apply the same way, and the same request with `name` set to the demo site's name lists what would collide with its record. After that apply, check in the Cloudflare dashboard that Web Analytics is off for the demo project, as [Services we host](../../docs/SERVICE_FACT_SHEET.md#the-hosted-sites) records for the web application's project. Set the deploy variable `CLOUDFLARE_DEMO_PAGES_PROJECT` to the demo project's name only after both: the deploy workflow skips the demo upload while it is unset ([The demo site's upload](#the-demo-sites-upload)).

The zone's records in `zone.tf` are created by an apply, except DNSSEC, which was already on (2026-10-26, below) and is imported. The id forms are the ones the provider's import names when given a wrong one (5.25.0, 2026-10-26):

```sh
tofu import cloudflare_zone_dnssec.zone '<zone-id>'
tofu import cloudflare_ruleset.redirects 'zones/<zone-id>/<ruleset-id>'
```

Import the ruleset only when the zone already has an entry point for the redirect phase, which `GET .../zones/<zone-id>/rulesets/phases/http_request_dynamic_redirect/entrypoint` answers; a `404` there means none, and the apply creates it. An entry point that already holds rules made in the dashboard loses them to the apply unless they are first added to `cloudflare_ruleset.redirects`. Before the apply, list the zone's `MX`, `TXT` and `CAA` records and the records at `www` (the same `dns_records` request, with `type` or `name` set): an `MX`, an SPF or DMARC `TXT`, or a `CAA` record already there is a second policy beside the one this root declares, and a record at `www` collides with `cloudflare_dns_record.www`. Delete each, or import it under the name this root gives it.

## Reading a plan for drift

Run `tofu plan -detailed-exitcode`. Its exit code is the answer: `0` the zone and the Pages project match this root, `2` they differ and the plan lists how, `1` the plan could not run. Read a `2` as follows:

- **`~` on a `cloudflare_zone_setting`, or on `content` or `proxied` of a record.** An edge setting or a record was changed in the dashboard. [Start a run by hand](#starting-a-run-by-hand) to put it back, or change `cloudflare.tf` and apply, if the change was meant.
- **`~` on the Pages project or a domain.** A project setting was changed in the dashboard. The same choice.
- **`~` on `cloudflare_ruleset.redirects` or `cloudflare_zone_dnssec.zone`.** A redirect rule or the DNSSEC setting was changed in the dashboard. The same choice; for DNSSEC, read [DNSSEC](#dnssec) first.
- **Anything that must be replaced.** Stop and read it. `prevent_destroy` makes the plan fail for the records and the project rather than proposing it.

Above the planned changes, `Objects have changed outside of OpenTofu` lists what the refresh found changed, including a change the configuration then agrees with. Read it too.

## Certificate authorities

The CAA records at the apex name every certificate authority allowed to issue for a name in the zone. Three kinds of certificate are issued for names in it, and the CAA set has to admit each one's authority:

- **Cloudflare's edge certificate** for the zone, which covers the apex and `*.<zone>`, `www` among them.
- **The Pages custom-domain certificates** for the apex, the two public names and the demo site's name.
- **The relay host's Let's Encrypt certificate**, renewed by TLS-ALPN-01 ([infra/relay/README.md](../relay/README.md#certificates)), and the broker's, renewed the same way ([infra/broker/README.md](../broker/README.md)). The CAA records name no `validationmethods`, so they admit any challenge.

A CAA set that leaves out an authority in use does nothing until that certificate's next renewal, which then fails, and nothing reports the failure until the certificate expires. Before changing `caa_issuers` in `zone.tf`, read the issuer of the certificate each name serves (`openssl s_client -connect <name>:443 -servername <name>`), and after the change, run an issuance for the relay's names against Let's Encrypt's staging directory, so a refused issuance shows before the next real renewal.

Observed on 2026-10-26: once the zone held a CAA record, the apex also answered CAA lines Cloudflare adds itself -- `issue` for `comodoca.com`, `digicert.com` and `ssl.com`, and `issuewild` lines for those and the two declared authorities -- and the declared `pki.goog` was answered as `pki.goog; cansignhttpexchanges=yes`. A plan after the apply showed no change, so the provider does not read these as drift.

## DNSSEC

DNSSEC is on, Cloudflare signing the zone, with the DS record at the `.org` registry pointing at Cloudflare's key-signing key. The order matters in both directions, because a DS record at the registry with no signed zone behind it makes every name in the zone fail validation:

- **Turning it on:** the zone is signed first (`status = "active"`), then the DS record that Cloudflare shows (`ds` on the resource) is added at the registrar.
- **Turning it off:** the DS record is removed at the registrar first, then DNSSEC is turned off in the zone only after the registry's DS TTL has passed since the removal (`dig DS <zone>` shows the TTL). `prevent_destroy` on `cloudflare_zone_dnssec.zone` refuses a plan that destroys or replaces the resource, but not one that sets `status` to `disabled`, which is an in-place update: read the plan before an apply that touches it.

Check it from a validating resolver: `dig @1.1.1.1 <zone> A +dnssec` answers with the `ad` flag.

The second zone's DNSSEC follows the same order, around its move between accounts ([The order around the move](#the-order-around-the-move)).

## The second zone

`second_zone.tf` declares the baseline of a second zone, `alcoveproject.org`, and `second_zone_sites.tf` its names for the three Pages projects. With `second_zone_id` empty, the default, the root declares nothing in it, and the second zone adds nothing to a plan of the first. Set, it declares:

- **Zone settings:** SSL/TLS mode `Full (strict)`, Always Use HTTPS, a minimum TLS version of 1.2 and HSTS, with the values [Custom domains and zone settings](#custom-domains-and-zone-settings) gives for the first zone.
- **Site names:** the two names in `second_zone_public_names` (`psi.alcoveproject.org` for production and `staging.alcoveproject.org` for staging) as custom domains of the web application's project, the apex as the project site's, and `second_zone_demo_name` (`demo.alcoveproject.org`) as the demo project's. Each has a proxied `CNAME` to the same target as its first-zone counterpart: the production name to the project's `pages.dev` name, the staging name to its `staging` branch alias, and the apex and the demo site's name to their projects' `pages.dev` names. Each of the first zone's site names redirects to its counterpart here ([Redirecting to the second zone](#redirecting-to-the-second-zone)). `second_zone_apex`, `second_zone_demo_name`, and both names in `second_zone_public_names` are required with `second_zone_id`: a plan with any of them empty fails on a precondition of `cloudflare_dns_record.second_zone_site_name`.
- **`www`:** a proxied `AAAA` to `100::`, and the zone's entry point for the redirect phase, whose one rule answers every request on `www` with a `301` to the same path and query on the apex.
- **No mail:** a null MX and SPF `v=spf1 -all` on the apex, `www` and the three site names, and DMARC `v=DMARC1; p=reject` at `_dmarc`, with no report address.
- **CAA:** `issue` records at the apex for `pki.goog` and `letsencrypt.org`. Both come from the first zone's set ([Certificate authorities](#certificate-authorities), measured 2026-10-26), where Google Trust Services (`pki.goog`) issues Cloudflare's edge and Pages certificates. Let's Encrypt is also there for the relay host's names, which renew from it ([infra/relay/README.md](../relay/README.md#certificates)), so it is in this set before any of those names is added to this zone. Measured on 2026-12-14: Google Trust Services issued the certificates the apex and the three site names serve, and Let's Encrypt the one `www` serves. The zone answers a wider CAA set than its two records, the lines Cloudflare adds according to the zone's SSL/TLS configuration, as on the first zone: `issue` and `issuewild` for `comodoca.com`, `digicert.com; cansignhttpexchanges=yes`, `letsencrypt.org`, `pki.goog; cansignhttpexchanges=yes` and `ssl.com`.
- **DNSSEC:** only while `second_zone_dnssec` is also true, off by default.

Until the baseline and site names are applied after the transfer, no name in the zone answers; once they are, the apex and the three site names serve their projects, and `www` answers only with a redirect to the apex.

The site names' records, `cloudflare_dns_record.second_zone_www` and `cloudflare_zone_dnssec.second_zone` have `prevent_destroy`, so emptying `second_zone_id` or changing it to another zone's id fails the plan rather than proposing their removal.

Observed on the move: a Pages project takes custom domains in two zones at once. The apply of 2026-12-11 added the four second-zone `cloudflare_pages_domain` resources beside the first zone's with no error, and on 2026-12-14 the apex and the three site names each served their project's pages.

### Removing the second zone from this root

To stop managing the zone, with no run of this root able to start in between ([Changing state and values together](#changing-state-and-values-together)); for DNSSEC, read [DNSSEC](#dnssec) before:

1. Empty the second-zone values in `terraform.tfvars` and store them in `TFVARS_HOSTED`'s three environments first. Until step 2, `prevent_destroy` fails any plan that reads them. In the other order, a run would plan to create every resource of the zone again.
2. `tofu state rm` every second-zone resource in one command. With only the protected ones removed, a plan would destroy the rest.
3. The next plan lists one change: the first zone's names stop redirecting, `www` apart ([Redirecting to the second zone](#redirecting-to-the-second-zone)). [Start a run](#starting-a-run-by-hand) to apply it.

To point the root at a new id instead, `tofu state rm` every second-zone resource in one command, then follow [Adopting or creating it](#adopting-or-creating-it) with the new id, which stores the values once the imports are done.

### Adopting or creating it

Set `second_zone_id`, `second_zone_apex`, `second_zone_public_names` and `second_zone_demo_name` in `terraform.tfvars` only once the zone is in the project's account, because before the move nothing of the second zone is in state. No run of this root may start until they are stored, below ([Changing state and values together](#changing-state-and-values-together)): with the old values, it would plan to remove what the imports added. Leave `second_zone_dnssec` false, and plan with the plan token. Import the four zone settings, as the first zone's were, so the plan shows each one's change from the values the zone has:

```sh
tofu import 'cloudflare_zone_setting.second_zone_ssl[0]' '<zone-id>/ssl'
tofu import 'cloudflare_zone_setting.second_zone_always_use_https[0]' '<zone-id>/always_use_https'
tofu import 'cloudflare_zone_setting.second_zone_min_tls_version[0]' '<zone-id>/min_tls_version'
tofu import 'cloudflare_zone_setting.second_zone_hsts[0]' '<zone-id>/security_header'
```

The records, the Pages custom domains and the redirect entry point are created by the apply. Before it, list what the zone holds with the requests in [Adopting the live resources](#adopting-the-live-resources), against the second zone's id: a record at `www`, at the apex or at a site name, an `MX`, an SPF or DMARC `TXT`, or a `CAA` record, or an entry point for the redirect phase, is deleted or imported under the name `second_zone.tf` or `second_zone_sites.tf` gives it, with the id forms above and `[0]` or `["<name>"]` after the resource name. A record at the apex or at a site name of type `A`, `AAAA` or `CNAME` collides with the site name's record. List each Pages project's custom domains too (`GET .../accounts/<account-id>/pages/projects/<project-name>/domains`): a second-zone name already there is imported with the Pages domain id form above, as `'cloudflare_pages_domain.second_zone_public_name["production"]'`, `["staging"]`, `cloudflare_pages_domain.second_zone_site[0]` or `cloudflare_pages_domain.second_zone_demo[0]`.

Once the plan by hand lists only what the next paragraph describes, store the values in `TFVARS_HOSTED`'s three environments and apply, as [Changing a value](#changing-a-value) sets out, before any pull request or merge that touches this root.

With the four settings imported and nothing else in the zone, the plan with `second_zone_dnssec` false changes the four settings whose values differ from the baseline ([as measured](#the-second-zone-as-measured), all four) and adds 23 resources: the nine of the baseline (`www`, the redirect entry point, DMARC, two `CAA`, and a null MX and SPF on the apex and `www`), and fourteen for the site names (four records, four Pages custom domains, and a null MX and SPF on each of the three names). It changes and destroys nothing in the first zone, apart from the first zone's minimum TLS version when its value differs ([Adopting the live resources](#adopting-the-live-resources)).

### The order around the move

The zone is held in another Cloudflare account until its registration moves to the project's. Cloudflare's documentation, read and not tested, describes a move between accounts that both confirm, which drops the zone's configuration in the source account and locks the registration for 30 days. Whether the zone keeps its id and its signing keys through the move is not known. A DS record at the registry over a zone signed with other keys, or not signed, makes every name in the zone fail validation, so:

1. **Before the move:** the DS record is removed at the registrar, and DNSSEC is turned off in the source account only after the registry's DS TTL has passed since the removal (`dig DS alcoveproject.org` shows the TTL). No name in the zone answers, so nothing is lost while it is unsigned.
2. **The move.**
3. **The zone id:** after the move, read the zone's id in the project's account and set `second_zone_id`, `second_zone_apex`, `second_zone_public_names` and `second_zone_demo_name`, then import what the zone already holds and store the values, as [Adopting or creating it](#adopting-or-creating-it) sets out. If its name servers differ from those [measured](#the-second-zone-as-measured), check that the registry names the new ones (`dig +short NS alcoveproject.org`) before going on.
4. **The baseline, site names and redirect:** apply the values stored in step 3, `second_zone_dnssec` false among them, then re-plan with `-detailed-exitcode`, which exits `0`. The one apply creates the second zone's names and turns on the redirect from the first zone's ([Redirecting to the second zone](#redirecting-to-the-second-zone)), so the old names redirect before the new names' certificates are issued, and a redirected request reaches a name that does not serve yet. On this deployment the names already serve, from an apply of 2026-12-11 that declared no redirect, so its next apply only turns the redirect on. Read each new Pages custom domain's `status` (`GET .../accounts/<account-id>/pages/projects/<project-name>/domains/<name>`) until it is `active`, then check that each name serves `/.well-known/security.txt` as `text/plain` and that `www` answers with a `301` to the apex, then read each name's certificate issuer as [Certificate authorities](#certificate-authorities) describes and compare it with the CAA set.
5. **DNSSEC:** set `second_zone_dnssec` to true, store it and apply ([Changing a value](#changing-a-value)), so Cloudflare signs the zone.
6. **The DS record:** Cloudflare Registrar adds the DS record itself, and its DNSSEC card offers no control to add it ("DNSSEC is pending while we automatically add the DS record on your domain.", 2026-12-11). Check that the registry publishes the one the resource shows (`ds`) with `dig DS alcoveproject.org`, then check it from a validating resolver: `dig @1.1.1.1 alcoveproject.org SOA +dnssec` answers with the `ad` flag. On the move, the DS record did not reach the registry for about two and a half days, until DNSSEC was turned off and on again; which of the two restarts published it is not known.

Before any name in the zone serves, read its plan, its Logpush jobs and its Web Analytics in the project's account, and correct what [Services we host](../../docs/SERVICE_FACT_SHEET.md#domains-and-certificates) and [PRIVACY.md](../../PRIVACY.md#hosted-web-application) state for it. On 2026-12-14 the plan token was refused both the Logpush and the Web Analytics read (Cloudflare error `10000`), and the maintainer read them in the dashboard instead: no Logpush job, and Web Analytics real user measurements enabled, excluding visitor data in the EU, which the maintainer turned off.

### Redirecting to the second zone

With `second_zone_id` set, `cloudflare_ruleset.redirects` answers every request on the first zone's site names with a `301` to the same path and query on the second zone's counterpart: the apex to the apex, `www` to the apex in one step, and the two public names and the demo site's name to theirs. The relay host's DNS-only names are not proxied, so no redirect rule reaches them, and the host answers at its names in both zones. There is no separate switch: applying this root with `second_zone_id` set turns the redirect on, whatever else the apply is for.

- **What stays:** the first zone's records and Pages custom domains are unchanged. The records stay proxied, so a request reaches the edge, which answers it with the redirect before it reaches Pages.
- **The plan:** an in-place update of `cloudflare_ruleset.redirects`, its `www_to_apex` rule replaced by the five rules `zone.tf` lists. On this deployment, whose second-zone names already serve, it is the plan's only change; on a fresh setup it comes in the same plan as the second zone's names ([The order around the move](#the-order-around-the-move), step 4). Observed on 2026-12-14: the plan showed `www_to_apex` changed in place to `apex_to_second_zone` and the other four rules added, `Plan: 0 to add, 1 to change, 0 to destroy.`, and the re-plan after the apply showed no changes.
- **The names it lands on:** each redirect lands on a second-zone name, so until that name's Pages custom domain is `active`, a redirected request reaches a name that does not serve yet. On this deployment they serve (2026-12-14), and a fresh setup checks them as step 4 describes. `alcove invite` refuses a redirect from a web application's `/alcove.json`, so the old web application address stops working with it once the apply lands ([docs/WEB_APP.md](../../docs/WEB_APP.md)).
- **After the apply:** check that each of the five names answers `301` with a `Location` on its counterpart that keeps the path and query, and that a link with a fragment (`/docs/CLI#recurring-exchange`, `/accept#<code>`) opened in a browser lands on the same fragment. The fragment is not part of the request, so the browser, not the edge, keeps it across the redirect. Observed on 2026-12-14: each of the five names answered `301` with the path and query kept, and in Chrome 158 a link to `psi.data-bridge.org/accept#<code>` landed on `psi.alcoveproject.org/accept#<code>` and one to `data-bridge.org/docs/CLI#recurring-exchange` on `alcoveproject.org/docs/CLI#recurring-exchange`.
- **The registration:** `data-bridge.org` keeps renewing for as long as its names redirect, and for as long as the relay host's names are in it.

### The second zone as measured

Read on 2026-12-03 through the plan token, in the dashboard, and from outside, while the zone was in the other account:

- **Tokens:** the plan token's zone grants name both zones, and it reads each; Cloudflare Pages Read is on the project's account only. The apply token was not yet widened to the second zone; it was by the apply of 2026-12-11 ([State and credentials](#state-and-credentials)).
- **Plan and logging:** the Free plan, and no Logpush job. Web Analytics was turned on for the zone during the read and then deleted; it was not read again after.
- **Records:** none, no redirect ruleset (only Cloudflare's managed rulesets), and no `CAA`. No name in the zone has an address, and no certificate was seen.
- **Settings that differ from the baseline:** SSL/TLS mode `full`, Always Use HTTPS off, HSTS off, and a minimum TLS version of 1.0, where the baseline sets 1.2. Email obfuscation is on, which neither zone's resources declare.
- **DNSSEC:** on, and the `.org` registry publishes its DS record (key tag 2371, algorithm 13, digest type 2); the delegation is signed.
- **Name servers:** `ernest.ns.cloudflare.com` and `mallory.ns.cloudflare.com`.
- **Registration:** at Cloudflare Registrar, registered 2026-12-01 and expiring 2027-12-01, with registry status `client transfer prohibited` and `add period`, and no hold status.

## What the live account and zone do

Planning and applying this root against the live account and zone settles these of its assumptions:

- **Confirmed:** OpenTofu 1.10 or later (1.12.6), and the S3 backend with `use_lockfile`.
- **Confirmed:** the Cloudflare provider's v5 schema. In 5.25.0, `cloudflare_zone_setting` takes `setting_id` and `value`, and `cloudflare_dns_record` requires `ttl`. The HSTS `security_header` value as a `strict_transport_security` object imports with no difference, and the zone-setting import id is `<zone-id>/<setting_id>`.
- **Confirmed:** the zone settings. SSL/TLS mode `strict`, Always Use HTTPS on, and HSTS with no `includeSubDomains`, no preload and `nosniff` `false` all import with no difference.
- **Confirmed:** `min_tls_version` (2026-12-11). The second zone's imported with the id `<zone-id>/min_tls_version`, and the apply took it from `1.0` to `1.2`; the first zone's plan showed `"1.0" -> "1.2"`, and a re-plan after the apply showed no change.
- **Confirmed:** each public name is a proxied `CNAME` with automatic TTL, the production name to the project's `pages.dev` name and the staging name to `staging.<project>.pages.dev`, and the staging name is a custom domain on the `staging` branch alias; whether it serves the newest `staging` deployment or tracks production is checked on the next staging deploy that changes a web file.
- **Confirmed:** the Read-only token, with Cloudflare Pages Read added, plans the root with no change, measured before the project site's resources were added.
- **Confirmed:** the project site's first apply (2026-10-12). The plan was `cloudflare_pages_project.site`, `cloudflare_dns_record.site_name` and `cloudflare_pages_domain.site` to add, with 0 to change and 0 to destroy; the apply added the three, and a re-plan with `-detailed-exitcode` exited `0`. No record answered at the apex before the apply, and the apex record was accepted.
- **Not yet observed:** the site's name was still `initializing`, with validation `pending`, right after the apply. Whether it reaches `active` as a custom domain of the site project has not been observed.
- **Confirmed:** before the zone's records were added (2026-10-26, asking the zone's authoritative server): no record at `www`, and no `MX`, `TXT` or `CAA` record at the apex, at `_dmarc`, or at any name in the zone.
- **Confirmed:** DNSSEC was already on (2026-10-26). The registry's DS record (key tag 2371, algorithm 13, digest type 2) names the zone's key-signing key, and `1.1.1.1` and `8.8.8.8` both answer the apex with the `ad` flag.
- **Confirmed:** the issuer of each name's certificate (2026-10-26). Google Trust Services issues for the apex, `psi.`, `staging.`, `demo.` and `www`; Let's Encrypt issues for `signal.`, `turn.`, `registrar.` and `relay.`. Pages' `certificate_authority` is `google` on all four Pages domains. Every issuer is within `caa_issuers`.
- **Confirmed:** the dashboard's permission names (2026-10-26). Zone -> Single Redirect -> Read on the plan token and Edit on the apply token. DNSSEC needs nothing beyond DNS: the DNSSEC import ran under DNS Read.
- **Confirmed:** DNSSEC imports with one difference (2026-10-26): three attributes, `dnssec_multi_signer`, `dnssec_presigned` and `dnssec_use_nsec3`, which the provider reads as unset. `zone.tf` does not declare them, and a plan after the apply showed no change.
- **Confirmed:** the zone accepted the `MX` and `TXT` records beside the proxied names (2026-10-26).
- **Confirmed:** plain HTTP to `www` is redirected to `https://data-bridge.org` in one step, not through `https://www` (2026-10-26).

## Other resources the AWS management account keeps

The AWS organization's management account has resources no root manages, created by hand or by AWS. The account owner owns each one below, and each is kept.

- **Budget `alcove-hosted-monthly`:** 33 USD a month, with no filters and no actions. It has three email notifications, for actual spend above 26 USD, actual spend above 30 USD and forecast spend above 33 USD, each sent to the account owner.
- **Service-linked roles:** AWS creates these for a service on first use, and they cost nothing while standing. `AWSServiceRoleForAutoScaling`, `AWSServiceRoleForElasticBeanstalk`, `AWSServiceRoleForOrganizations`, `AWSServiceRoleForResourceExplorer`, `AWSServiceRoleForSSO` and `AWSServiceRoleForSupport` are kept. None shows a recorded use. The SSO login depends on `AWSServiceRoleForSSO`, and `AWSServiceRoleForSupport` is an account default.

## Deploying to Cloudflare Pages

The web application builds only as a static site: `npm run build -w apps/web` writes `apps/web/dist/hosted/` and no server ([hosted-static-build.md](../../docs/notes/hosted-static-build.md)). Two workflows upload that directory to the Pages project by direct upload, each only when every suite in [`web_build_and_test.yaml`](../../.github/workflows/web_build_and_test.yaml) passes:

- **Production, from a push to `main`:** [`pages_deploy.yaml`](../../.github/workflows/pages_deploy.yaml) uploads on a push to `main` that changes a deploy-affecting source, and on a manual dispatch on `main`, so a change to the site goes out without a release. It uploads only once a signed manifest of the build exists ([VERIFYING_A_RELEASE.md](../../docs/VERIFYING_A_RELEASE.md#the-manifest-of-a-main-deploy)). The trigger, path filter and gate are described in the workflow file.
- **Production, from a release tag:** [`release.yaml`](../../.github/workflows/release.yaml) builds the site from the pushed `vX.Y.Z` tag and uploads it once the release images are published, so a tag the release refuses deploys nothing ([RELEASES.md](../../docs/RELEASES.md#8-build-and-publish-the-container-image-ci)). It redeploys production from the tag's commit only for a tag on the newest release line or a prerelease tag ([RELEASES.md](../../docs/RELEASES.md#prereleases)), so a hotfix on an older line deploys nothing ([RELEASES.md](../../docs/RELEASES.md#hotfix-releases)), and only while `main` holds no commit the tag's commit lacks, so a release run that ends after a newer push to `main` has deployed leaves that build in place ([RELEASES.md](../../docs/RELEASES.md#8-build-and-publish-the-container-image-ci)); the next push to `main` replaces it.
- **Staging preview:** `pages_deploy.yaml` uploads on a push to `staging` that changes a deploy-affecting source, and on a manual dispatch on `staging`.

What each build shows and how each upload runs:

- **Version shown:** a deployment from a release tag shows the product version of the tag in its footer, `Version X.Y.Z`, and its commands name that release's image. A build from a push to `main` or `staging` shows the short commit hash instead, `Commit 1a2b3c4`, and its commands name the `latest` image ([RELEASES.md](../../docs/RELEASES.md#versioning)).
- **Build and artifact:** the gate's packaging job builds the site with `VITE_SIGNALING_SERVER_URL` set from the variable of that name, and fails when it is unset. The same job builds [the demo site](#the-demo-site) as a second artifact. Off a pull request it installs from the lockfile rather than restoring `node_modules` from the Actions cache, and it reports each artifact's id and a SHA-256 over its files.
- **Upload:** a job of its own in each workflow. It checks out only the deploy tool's `package.json` and lockfile (`scripts/wrangler/`) and installs wrangler from them with `npm ci`, downloads each artifact by the id the build reported, stops if its files do not match the build's digest, and runs `wrangler pages deploy`. A deployment to the project's production branch, `main`, is the production deployment, whether it comes from a push to `main` or a release tag; one to `staging` is a preview, served on the project's `staging` branch alias (`staging.<project>.pages.dev`). The same job then uploads the demo site's artifact to the demo project. These two jobs and the project site's two upload jobs ([The project site](#the-project-site)) are the only jobs in any workflow that hold the deploy credentials, and none runs repository code other than the locked deploy tool.
- **Post-deploy check of `security.txt`:** a later job, holding no credentials, fetches `/.well-known/security.txt` from each deployment the upload made, at the deployment's own `pages.dev` address, and fails the run unless the file is served as `text/plain` with the contacts `SECURITY.md` names (`scripts/check-served-security-txt.mjs`).
- **Post-deploy check of the files:** a workflow of its own, [`served_assets_check.yaml`](../../.github/workflows/served_assets_check.yaml), which the deploying run starts wherever the site's upload succeeded, also when the demo site's failed. It checks the site and, where its upload succeeded, the demo site.
  - **What it checks:** it asks the public name for every file the new deployment's pages name, and fails, naming the address, on one that is missing, answers with a page, or has the wrong type (`scripts/check-served-assets.mjs`). A `staging` deploy of the demo site has no public name, so its files are asked for at the deployment's own `pages.dev` address. The check asks again for up to four minutes while a new file answers 404, and rolls nothing back. A newer deploy's check cancels one still running for the same branch, or for production. When the newer deploy's demo upload failed, which fails that deploy's run, the cancelled check of the demo site is not repeated.
  - **Where a failure shows:** as a failed run of "Check the Deployed Web App" on the Actions page, whose title states the branch or tag and the commit that were deployed. It does not change the result of the deploy's own run, so [the host pull](../host-pull/README.md#what-a-run-does), which waits for every push run on `main`, does not wait for this check.
  - **When it does not start:** the deploying run keeps its result and shows a warning that the files were not checked. After a production deploy, from `main` or a release tag, it also opens an issue titled "The check of the deployed web app did not start", or comments on the open one ([`start_served_assets_check.yaml`](../../.github/workflows/start_served_assets_check.yaml)); a `staging` deploy opens none. When the issue cannot be written either, the run still passes, with a second warning. GitHub starts a workflow by hand or from a run only once its file is on `main`, so until then every deploy shows the first warning.
  - **How to start it:** start the check of the newest production deploy only, or of the newest `staging` deploy for `staging`, even when an older deploy's check did not start either. The check of a deploy that a newer one has replaced would ask for files the site may no longer serve, and would cancel the newer deploy's check if that is still running. If it has not started, re-run the job "Start the site check / Start the check" of the run that made that deploy, or start the check by hand with the command below. For the command, `--ref` is the branch or tag that was deployed. The log of that job shows the two addresses, as `SITE_URL` and `DEMO_URL`; leave out `demo_url` when `DEMO_URL` is empty.

    ```sh
    gh workflow run served_assets_check.yaml --ref main \
      -f commit=<deployed commit> \
      -f site_url=https://<hash>.alcove-link.pages.dev \
      -f demo_url=https://<hash>.alcove-demo.pages.dev
    ```
- **Environment rule:** under Settings -> Environments, give `Staging` a deployment branch rule allowing only `staging`, and give `Production` one allowing the `main` branch, for the project site and the hosted app, and tags matching `v*.*.*`, for the release upload.

It reads two secrets and six variables. The release upload and the upload from a push to `main` run in the GitHub environment `Production`, and the upload from a push to `staging` in `Staging`, so the two secrets and the two Pages project names are set on each of those environments. `VITE_SIGNALING_SERVER_URL` and the default relay variables are read by the gate's builds, which run in no environment, so they are repository variables, under Settings -> Secrets and variables -> Actions.

| Name | Kind | Set on | What it is |
| ---- | ---- | ------ | ---------- |
| `CLOUDFLARE_API_TOKEN` | Secret | Environments `Production` and `Staging` | An API token scoped to Account -> Cloudflare Pages -> Edit on the one account, and nothing else. The grant is account-wide, so `Staging`'s token can deploy production too, without a signed manifest: the environment rule keeps a staging job from `Production`'s token, not from production. After a token incident, rotate the token on both environments |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | Environments `Production` and `Staging` | The Cloudflare account the project is in |
| `CLOUDFLARE_PAGES_PROJECT` | Variable | Environments `Production` and `Staging` | The Pages project's name |
| `CLOUDFLARE_DEMO_PAGES_PROJECT` | Variable | Environments `Production` and `Staging` | The demo site's Pages project's name; unset, the job skips the demo site's upload |
| `VITE_SIGNALING_SERVER_URL` | Variable | Repository | The peer-coordination broker's `wss:` address, built into the site and the demo site |
| `VITE_DEFAULT_RELAY_TURN_URL` | Variable | Repository | The project relay's TURN url, `turns:turn.alcoveproject.org:443?transport=tcp`, built into the site and the demo site as [the default relay](../../docs/DEPLOYMENT.md#the-default-relay); unset, neither names one |
| `VITE_DEFAULT_RELAY_REGISTRAR_URL` | Variable | Repository | That relay's registrar, `https://registrar.alcoveproject.org`; set with the variable above or not at all |
| `VITE_DEFAULT_RELAY_WEBSOCKET_URL` | Variable | Repository | That relay host's WebSocket relay, `wss://relay.alcoveproject.org/relay`, built into the site and the demo site; set only beside the two above |
| `VITE_DEFAULT_RELAY_STUN_URL` | Variable | Repository | That relay's STUN server, `stun:turn.alcoveproject.org:3478`, built into the site and the demo site; set only beside the first two, and only once the relay answers STUN on UDP 3478 ([infra/relay/README.md, STUN over UDP](../relay/README.md#stun-over-udp)) |

The site's build sets no `VITE_DEFAULT_RELAY_MODE`, so production and staging offer the project's relay switched off ([The default relay](../../docs/DEPLOYMENT.md#the-default-relay)). The demo site's build sets `VITE_DEFAULT_RELAY_MODE=on` in the workflow, not as a repository variable ([The demo site](#the-demo-site)).

## Custom domains and zone settings

Both public names are custom domains of the Pages project, each a proxied DNS record in the Cloudflare zone: the production name points at the project's `pages.dev` name, and the staging name at the `staging` branch alias. The demo site's name is a custom domain of the demo site's project in the same way, its record pointing at that project's `pages.dev` name. Public TLS terminates on a Cloudflare-managed edge certificate for the zone. The zone settings the root declares:

| Setting | Value |
| ------- | ----- |
| SSL/TLS mode | `Full (strict)` |
| Always Use HTTPS | On, so plain HTTP to any of these names is answered `301` at the edge |
| Minimum TLS version | `1.2`, so the edge refuses a handshake at TLS 1.0 or 1.1 |
| HSTS | On, `max-age=15552000`, without `includeSubDomains` and without preload |

The root also declares the zone's own records:

- **The site names redirect.** With the second zone set, every request on `data-bridge.org`, `www.data-bridge.org`, `psi.data-bridge.org`, `staging.data-bridge.org` and `demo.data-bridge.org` is answered at the edge with a `301` to the same path and query on its counterpart in `alcoveproject.org`, `www` going to the apex ([Redirecting to the second zone](#redirecting-to-the-second-zone)). There is no separate switch: applying this root with `second_zone_id` set turns this redirect on. Without it, `www.data-bridge.org` alone redirects, to the project site at `https://data-bridge.org`.
- **No mail.** No name in the zone sends or receives mail. Each name that answers with an address has a null MX (RFC 7505) and SPF `v=spf1 -all`, and DMARC `p=reject` at `_dmarc.data-bridge.org` covers every name, with no report address.
- **CAA** records limit certificate issuance to the authorities that issue for the zone's names: Cloudflare's edge and Pages certificates, and Let's Encrypt for the relay host ([Certificate authorities](#certificate-authorities)).
- **DNSSEC** is on, with the DS record at the registry ([DNSSEC](#dnssec)).
- **`/.well-known/security.txt`** (RFC 9116) is served by the web application's build, on the two public names and the demo site's, and by the project site's build at the apex. It names the reporting routes [SECURITY.md](../../SECURITY.md#reporting-a-vulnerability) names, and its `Expires` date is renewed by hand: `scripts/security-txt.test.mjs` fails 45 days before it. Each deploy checks the file it served ([Deploying to Cloudflare Pages](#deploying-to-cloudflare-pages)).

## The demo site's upload

[The demo site](#the-demo-site) is uploaded by the same workflows as the site:

- **When it deploys:** the deploy gate's packaging job builds it beside the site, and the upload job uploads it after the site's own upload. A push to `main` is the demo project's production deployment, served at `demo.alcoveproject.org`, and a release tag on the newest release line, or a prerelease tag, redeploys it from the tag's commit until the next push to `main`; a push to `staging` is a preview on the demo project's `staging` branch alias, `staging.<demo project>.pages.dev`, which no custom domain names.
- **What a failed upload does:** the site's own upload has already finished, so the site stays deployed and the run fails.
- **Turning the upload on:** the upload job skips the demo site's steps while its environment sets no `CLOUDFLARE_DEMO_PAGES_PROJECT`. Set it on both environments only after the demo project exists ([Adopting the live resources](#adopting-the-live-resources)).

## The project site

The project site, at `alcoveproject.org`, publishes the Markdown under `docs/` and `site/` and the repository's top-level changelog, contributing guide, license, privacy statement, security policy, and support page. The design notes under `docs/notes/` are not published: a link to one points at the file on GitHub. [VitePress](https://vitepress.dev/) builds it, configured by `site/.vitepress/config.mjs`, and a Cloudflare Pages project of its own serves it, declared in this root.

- **Two sections:**
  - **Project pages and guides:** the project pages under `site/` (home, who it is for, about, and contact) and the step-by-step guides under `site/guides/` are served at the site root: the home page at `/`, the guides' home page at `/guides`, and every other page at `/<file name without .md>`. They share a layout of their own (`site/.vitepress/theme/GuideLayout.mjs`) whose menus list these pages and, under About, one link to the documentation. The project pages state no versions, channel or command names, or feature comparison: those stay in the guides and the reference documentation, which the pages link to.
  - **Reference documentation:** every other page, served at its repository path in VitePress's default theme, with its own navigation and links back to the home page and the guides. The overview, `docs/index.md`, is at `/docs/overview`.
- **Fonts:** the guides' fonts are npm packages (`@fontsource-variable/*`) bundled into the site.
- **Building it:** `npm run site:build` writes `site/.vitepress/dist/`, and `npm run site:dev` serves the site locally. A relative link to a page the site publishes becomes that page's address, and one to any other file in the repository points at the file on GitHub. The build fails on a relative link to a Markdown page that does not exist; `npm run linkcheck` checks every other relative link and each `#anchor`.
- **Staging preview:** [`site_deploy.yaml`](../../.github/workflows/site_deploy.yaml) builds the site on a pull request into `main` or `staging` and on a push to `staging` that changes a source the build reads. It uploads the build of the push, or of a manual dispatch on `staging`, as a preview on the site project's `staging` branch alias. A push to `main` builds and uploads nothing.
- **Pull requests that change only the project pages:** a pull request that changes only the Markdown pages directly under `site/` or their images under `site/img/` skips the PR checklist check ([`pr_checklist.yaml`](../../.github/workflows/pr_checklist.yaml)). A change to the guides or to `site/.vitepress/` runs it.
- **Production, published by hand:** the "Publish site" workflow, [`site_publish.yaml`](../../.github/workflows/site_publish.yaml), builds the site from a ref chosen when it is run, `main` unless another is named, and uploads it as the production deployment. It then moves the `site-published` tag to the commit it built. It fails unless dispatched from `main`, and unless the chosen commit is on `main` or `staging`. When to run it, and the review of the changes since the last publish: [RELEASES.md](../../docs/RELEASES.md#11-publish-the-project-site).
- **Build:** the push, dispatch and publish builds install from the lockfile rather than restoring from the Actions cache.
- **Upload:** a job of its own in each workflow. Like the web application's, it installs wrangler from the locked deploy tool with `npm ci` and runs `wrangler pages deploy`; unlike it, the job downloads the build's artifact by name and does not check it against a digest. It has the same post-deploy check, and uses the same environments and secrets: the preview runs in `Staging` and the publish in `Production`. It also reads `CLOUDFLARE_SITE_PAGES_PROJECT`, the site project's name, a variable set on both environments.
- **The tag:** the publish moves `site-published` in a later job, the only job in either workflow with write access to the repository. That job holds no deploy credential and runs no repository code: it sets the tag through the GitHub API.
- **Headers:** the build writes no `_headers` file, so Pages serves the site with its default headers and the [zone settings](#custom-domains-and-zone-settings).
- **Redirects:** the build's `_redirects` file (`site/.vitepress/public/_redirects`) sends `/instructions` to `/guides` and `/instructions/<page>` to `/<page>`, the removed page `/docs/COMMUNICATION` to `/guides`, and the design notes' former addresses, `/docs/notes` and `/docs/notes/<name>`, to the same files on GitHub.
