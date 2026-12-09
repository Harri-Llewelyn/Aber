# Security model

How Aber protects its data and who may reach what. To report a vulnerability, see
[`SECURITY.md`](../SECURITY.md).

What an administrator does about it, in plain terms, is in the help page
[Keeping Aber secure](../help/site/security.md), which the dashboard shows too. This page stays the
reference that the code and the tests cite for each claim.

**Aber runs on a site's own network.** It is built for the devices, gateways and people on one
shopfloor network, with every service behind the deployment's internal CA
([`deploy/k8s/internal-ca.yaml`](../deploy/k8s/internal-ca.yaml)). Reaching it from outside that network
is the operator's to arrange, over a VPN they manage. It is not built or supported as an
internet-facing or cloud-hosted service, and public certificates are not a supported configuration.

Fail-closed throughout: edge functions and RLS policies deny by default, and a missing or
unrecognised role produces `403`.

| Layer | Control |
| :--- | :--- |
| **Broker** | `allow_anonymous false`; the Dynamic Security plugin's roles ([`mosquitto/dynsec-roles.json`](../mosquitto/dynsec-roles.json), [`mosquitto/README.md`](../mosquitto/README.md)) confine each gateway to `spBv1.0/+/+/<own-id>/#`, and revocation drops a live session |
| **Ingestion** | Gateway↔device binding; quarantine gating; append-only historian writes — a **grant**, not a promise: the daemon connects as `ingest_writer` (`ingestion.dbUser`, with `secrets.ingestWriterPassword`), which may INSERT and cannot UPDATE, DELETE or TRUNCATE, and it refuses to run as the historian superuser — see [Historian roles](#historian-roles) |
| **Gateway** | Envoy's `apikey` check on `/rest`, `/realtime`, `/storage`, `/functions` — with **five** documented exemptions ([`supabase/README.md`](../supabase/README.md)); a token GoTrue issued to an app reaches only `/auth/v1/` and its own app's functions, and an outside app's the reads its grant allows ([below](#an-apps-token-reaches-only-its-own-routes)); password sign-ins and recovery limited per client address and in total, ahead of GoTrue's own limits; a multipart boundary over 70 characters refused before storage-api; `nosniff` on every response, `no-store` on sign-in, `Strict-Transport-Security` under `https`; every request in an access log that leaves out the query and credentials ([`docs/gateway.md`](gateway.md)) |
| **API** | PostgREST JWT verification plus RLS on every table |
| **Database** | `has_role()` reads `user_roles` directly, so revocation is immediate; `audit_trail` is append-only against `service_role` too |
| **Edge functions** | Explicit router allow-list; per-function secret scoping; role resolved from the database, never a stale JWT claim |
| **Edge automation** | Node-RED's editor, admin API and webhook receiver each authenticate separately |
| **Supabase Studio** | Off by default, with postgres-meta. Where a site runs it: behind the gateway's `studio` listener, an OAuth login against this stack's GoTrue and an `Administrator` check (`0081`), and off the Ingress unless `ingress.routes.studio` |
| **The forge** | Behind the gateway's `forge` listener: the same login, admitting `Administrator` and `Shopfloor_Manager` (`0094`). Gitea's own HTTP port is reachable only from the gateway; the edge functions reach its API through the gateway's `forge-api` listener, which serves `/api/` alone and removes the identity headers |

**An error tells the caller what to fix, never how the platform is built.** A refusal the caller
can act on says what to change. An edge function that fails unexpectedly answers a fixed sentence
and a request id. The error's own text can name an internal host, a table or a constraint, so it
goes only to the function's log, under that id
([`supabase/functions/README.md`](../supabase/functions/README.md#when-a-function-fails)). PostgREST
is not covered: an RPC's error still carries the database's message.

## Historian roles

The historian is a separate database, and a grant issued in a Supabase migration does not reach it.
Its roles live in [`timescaledb/roles.sql`](../timescaledb/roles.sql), reconciled on **every boot** by
`timescaledb-maintenance` — the same replay-and-reconcile model the migration chain uses, and for
the same reason: `/docker-entrypoint-initdb.d` runs only on an empty data directory.

| Role | May | Used by |
| :--- | :--- | :--- |
| `ingest_writer` | INSERT + SELECT on `telemetry`; upsert `assets`; INSERT on `rollup_refresh_requests` | the ingestion daemon |
| `fdw_reader` | SELECT only, on each object Supabase projects as a foreign table | Supabase's `postgres_fdw` PUBLIC mapping |
| `grafana_reader` | SELECT everything the dashboards query | Grafana |
| `powerbi_reader` | SELECT the three rollups only | external BI |

**`ingest_writer` and `fdw_reader` are required; the two readers are optional.** BI and Grafana are
consumers a stack can simply not have. The daemon and the FDW are not — each must authenticate as
*something* on every query, and the only alternative to these roles is the superuser they replaced.
So `npm run setup` mints both passwords, and the chart fails to render without them. A stack that comes up on the superuser saying nothing is the state this closes.

**The daemon checks its own credential at startup** and refuses to run as a superuser on the
historian, naming `ALLOW_HISTORIAN_SUPERUSER=true` as the deliberate way to say otherwise. Every
other guarantee here is enforced where it can be observed — the broker ACL by delivery, the write
gates by `is_ingestion_caller()`, the audit trail by a trigger. This one used to depend on nobody
having changed a variable, and it was wrong for months without anything noticing.

**An authentication failure is fatal; an unreachable historian is not.** The daemon is built to
survive a database that is down — it warns, drops what it cannot store, and resumes. A refused
credential never resolves by retrying, so it exits instead of running indefinitely discarding every
reading. Those two wore the same clothes until a wrong password was tried on purpose.

**`ingest_writer` needs SELECT, which is not obvious.** Both of the daemon's statements carry an
`ON CONFLICT` clause, and inferring the arbiter index reads the target. So the role is *append-only*
rather than write-only: it can add a row and cannot change or remove one, which is the distinction
the security model above depends on. The statement that records a late replay's hours for the
rollups names no conflict target, so that table needs INSERT alone.

**Why `fdw_reader` exists at all.** `0001` maps every local Supabase role onto this database through
`postgres_fdw`. That mapping used the historian's superuser, so an FDW session opened for
`authenticated` ran here with full rights, contained only by the grant on the *other* database. No
application role could abuse it — the point is that nothing stopped the next widened grant or new
foreign table from inheriting that reach silently. The `postgres` mapping is deliberately unchanged:
it is what a human debugging the FDW connects through.

`timescaledb/test_historian_role_grants.py` asserts both halves for both roles — what they can do,
and what they must not.

**Supabase Studio is off in a default install,** with postgres-meta, which serves it alone: Aber's
dashboard does the site's work. What follows holds where a site turns both on. Then a
NetworkPolicy, rendered whatever `networkPolicy.enabled` says, lets only the gateway reach Studio's
port and only Studio reach postgres-meta, which runs any SQL as `supabase_admin` with no login.

**Supabase Studio is a database console with no login, roles or session of its own.** Whoever
reaches it holds the SQL editor, the table editor and the Vault UI **as the database owner** — for
whom RLS is not enforced — which is why it sits behind a door rather than a port.

**It has a door, and the gateway is it.** `supabase-envoy` holds a second listener
(`studio.<domain>`, off by default): an OAuth 2.1 authorization-code flow against this stack's own GoTrue,
a session cookie, and an `Administrator` check before anything reaches the console. The Studio
pod publishes nothing of its own.

Three things follow, and none of them is obvious:

- **The role is read from the token, then from `user_roles` on every request.**
  `custom_access_token_hook` mirrors it into the access token, and the gateway verifies that token
  itself and refuses any other role cheaply. Then its `ext_authz` step asks `studio-admission`,
  which asks GoTrue whether the session still exists and reads `user_roles`, so a removed or demoted
  Administrator is refused on the next request, not when the token expires. A 5xx from that step
  admits on the claim already checked, as the forge's door does, so a broken edge runtime does not
  also take away the console. `openid` is absent from the requested scope: the door needs the
  access token alone.
- **It closes the unauthenticated MCP server.** Studio's port also served `/api/mcp` — a Supabase
  MCP server exposing `execute_sql` and `apply_migration` as the owner, completing `initialize` with
  no credential at all. It is covered because it is not exempted, and an MCP client cannot complete
  a browser flow. The model-facing surface this stack intends is the i3X one, where RLS is in the
  path.
- **The credential fails closed.** `STUDIO_OAUTH_CLIENT_SECRET` and `STUDIO_PROXY_HMAC_SECRET` are
  generated by `node scripts/setup.mjs`. Without them the stack runs normally and Studio answers a
  login nobody can complete — including on an existing stack upgraded before the variables exist.

**The same door can be published, and is not by default.** `ingress.routes.studio` stays `false`.
The route points at the gateway's studio listener rather than at Studio itself, so leaving it off is
a decision about *exposure* rather than about authentication — a console on a hostname is reachable
by anyone who can reach the ingress.
Turning it on requires `secrets.studioOAuthClientSecret` and `secrets.studioProxyHmacSecret`, and
the render fails naming them rather than publishing a login nobody can complete. Without the route,
reaching it is a port-forward:

```bash
kubectl -n <ns> port-forward svc/supabase-studio 54323:3000
```

Two consequences worth stating on the front page; both are detailed in
[`supabase/README.md`](../supabase/README.md):

- **Node-RED is not an open port.** A `function` node runs arbitrary JavaScript in a container
  holding the MQTT credential, so anyone who could replace a flow had remote code execution on the
  edge host. The editor and `/flows` use OAuth2 + PKCE; an `http in` node accepts only a 60-second
  per-event signed token, deliberately not the admin credential, because any flow author can read it
  from `msg.req.headers`.
- **The `asset-3d-models` bucket is public-read**, because an exported AAS `File` URL must resolve
  for a viewer holding no session and a signed URL would turn every shell already handed out into a
  time bomb. Anything in it must carry nothing beyond machine geometry. The objects are public; the
  listing is not: keys are `<device_uuid>/<file>`, so listing the bucket, like writing to it, is
  gated on `device:manage`, not merely `authenticated`. A file a device no longer names is deleted:
  at once by the page that replaced or removed it, and otherwise by the hourly `device-model-sweep`
  (`0329`). The sweep runs as the ingestion principal, which lists and deletes such a file and no
  other.

**A capture is read only through its audited download** (`0195`). A file in `broker-captures` holds
the plant's raw traffic. Administrator, Shopfloor_Manager and Auditor read a stored capture's file
only in the minute after `issue_capture_download()` wrote `CAPTURE_DOWNLOAD_ISSUED` for them. That
call opens a grant the bucket's read policy checks, and the Capture page signs its link straight
after it. A link signed without the call, or a read with a person's own token, is refused, so every
download names its person in the Audit Trail. The ingestion daemon and the playback worker reach
only the object of the job each is running, and the daemon a file nothing claims, as before
([`supabase/README.md`](../supabase/README.md#a-capture-is-downloaded-only-through-the-audited-call-0195)).

## People

**An Administrator adds people, sets their roles and passwords, and removes their access on the
Access Control page's People tab** (`0166`, `0167`). It is the one dashboard path that changes other
people's accounts in GoTrue, and it is narrow by construction.

- **Who can call it.** Administrators only, checked at every server step. The tab is shown only to
  an Administrator. The `manage-people` edge function resolves the caller's role from `user_roles`
  before it makes any admin call. Every database function behind the tab (`list_people()`,
  `set_person_role()`, `record_person_added()`, `remove_person_access()`,
  `restore_person_access()`, `record_person_password_set()`, `0207`'s
  `end_person_sessions()`, `person_session_summary()`, `check_person_email_change()` and
  `record_person_email_change()`, `0212`'s `person_sessions()` and `end_person_session()`, and
  `0216`'s `record_person_mfa_reset()`, and `0365`'s `remove_person_picture()`) checks
  `has_role(ARRAY['Administrator'])` again in its own body.
- **Two rules no Administrator can break.** Nobody changes their own role, access, password or
  email address here, ends their own sessions, resets their own second factor or removes their own picture, and no act may leave the site without an
  Administrator who can sign in (a banned one does not count). Both are checked in SQL under one
  lock on `user_roles`, so two Administrators cannot demote each other at once. The function refuses your own access before calling the database, and calls the database
  before GoTrue, so a refused act never reaches GoTrue.
- **The secret key stays in the edge function.** GoTrue's admin API needs the service-role key.
  `manage-people` holds it, granted in `main/index.ts` beside two settings, and uses it for GoTrue
  alone. Every database act runs in the caller's session, so RLS applies and the Audit Trail names
  the person who acted.
- **Ban, never delete.** Removing access deletes the person's `user_roles` row, then GoTrue bans the
  account (`ban_duration` `876000h`), which refuses sign-in and token refresh. The account stays,
  because `audit_trail.changed_by` references it and the trail names the person through it.
  Restoring gives back the role kept in `access_removals` and lifts the ban.
- **The initial password.** Without a mail relay (`supabaseAuth.smtp.host` empty), `manage-people`
  mints 24 characters from the alphabet `npm run setup` uses (about 119 bits, by
  `crypto.getRandomValues`), creates the account with it and `email_confirm`, and returns it once
  with `Cache-Control: no-store`. Nothing stores or logs it: GoTrue keeps a bcrypt hash, the
  `PERSON_ADDED` row records only the method, and the dialog holds it until it closes. With a relay,
  GoTrue sends an invitation instead, and no password exists until the person chooses one. If the
  new person cannot be recorded, the account is deleted again, so no account exists that the trail
  does not mention.
- **A new password, set by an Administrator.** Set New Password mints the same way, with or without
  a relay, and returns it once. `manage-people` asks `record_person_password_set()` first with
  `p_check_only`, which refuses your own account, a machine identity and a person whose access is
  removed, so a refusal never reaches GoTrue. Then GoTrue sets the password, and the same function
  writes `PASSWORD_SET` (email and method, no password). If that record fails, the answer is a 500
  that withholds the password: it was changed, nobody has seen it, and setting it again records it.
  So no password anyone holds was set without a row in the trail.
- **Ending a person's sessions** (`0207`). End Sessions, in a person's drawer, deletes every
  `auth.sessions` row they hold, for every browser and service, and writes one `SESSIONS_ENDED`
  row naming who ended whose and how many. None of their refresh tokens works again, and the API
  refuses each access token at its next request. The other surfaces follow on the schedule in
  [An ended session keeps Storage, Realtime and Grafana until its token expires](#an-ended-session-keeps-storage-realtime-and-grafana-until-its-token-expires).
  The person keeps their role and may sign in again; Remove Access is what stops them. An
  Administrator also lists a person's sessions and ends one (`0212`), for a lost laptop. The list
  shows what the person's own Security tab shows them: the browser and system or the service, when
  it started and when it was last active. Never an address or a token. Ending one writes the same
  `SESSIONS_ENDED` row, with a count of 1 and that session's facts.
- **A new email address, set by an Administrator** (`0207`). Sign-in autoconfirms and a site may
  have no mail relay, so nothing can prove a person owns an address they type: only an
  Administrator changes one, never their own. `manage-people` asks `check_person_email_change()`
  first, which refuses a removed person and an address another account holds without naming that
  account's role. GoTrue's admin update then changes the address with `email_confirm`, which
  sends no mail and clears GoTrue's pending recovery and invitation links. `record_person_email_change()`
  writes `EMAIL_CHANGED` with both addresses and ends every session the person holds, in one
  transaction, because their access token carries the old address and `stamp_proposal_author()`
  stamps `proposed_by_email` from it. Grafana matches a person by account id and takes the new
  address, as its login too, at their next sign-in there. The forge matches them by account id too,
  and keeps the address its forge account was made with.
- **The forge never finds a person by email address** (1.7.0). Gitea's
  `ENABLE_REVERSE_PROXY_EMAIL` is off. With it on, a first visit whose forge account could not be
  made, because another forge user held the address, was signed in as that user, found by
  `X-WEBAUTH-EMAIL`. A change of address frees the old one for someone else, so that made the
  old holder's forge account reachable by the new one. It also let a forge user add someone else's
  address to their own account, unconfirmed, before that person's first visit. Forge accounts made
  before 1.7.0 keep their address. A new one holds Gitea's `<uuid>@localhost` placeholder, and
  its full name is still the person's address. A commit authored with the person's address links
  to their forge profile only once they add the address in the forge's settings, which Gitea
  accepts without confirmation. That is attribution only: no sign-in reads it.
- **A person's own password.** Change Password, on the Profile page, sends the current password
  with the new one in a single `PUT /auth/v1/user`, and GoTrue checks the current one before it
  sets anything. The chart always sets `GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD`,
  so a request without it is refused (400 `current_password_required`, or
  `current_password_invalid` for a wrong one), and an access token taken from a browser cannot
  change the password by itself. GoTrue exempts the two flows that have no current password: a
  recovery link's session (*Forgot your password?*) and an account with no password yet (an
  invitation's first). Set New Password uses the admin API, which the setting does not reach. The new
  password needs at least 12 characters (the chart's rule for the first administrator; GoTrue's own
  minimum is 6). It works without a relay because the chart leaves
  `GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION` off. GoTrue keeps the session that made
  the change and ends the person's others. No Audit Trail row is written: GoTrue records
  `user_updated_password` in its own audit log (`auth.audit_log_entries`).
- **A second factor can be enrolled by anyone, and Settings can require one** (1.7.0, 1.8.0). Any
  person, every role, may add a TOTP factor on Profile › MFA through GoTrue's factor API (auth-js
  `supabase.auth.mfa`). The chart sets the `GOTRUE_MFA_*` variables in
  `templates/supabase/auth.yaml`: TOTP enrol and verify on, as GoTrue defaults; phone off (it needs
  an SMS provider); WebAuthn off (it needs a hostname relying-party id and a secure context);
  recovery codes off (auth-js has no client for them). A password sign-in with a factor enrolled is
  `aal1`. The dashboard then asks for the code before it opens, before the OAuth consent page
  approves a service, and before a password reset, which GoTrue refuses from `aal1` for an account
  with a factor. It does not ask when `amr` names a federated method (`oauth`, `sso/saml`). That
  question is the dashboard's. **Enforcement is the Settings row** described in
  [MFA required to change the platform](#mfa-required-to-change-the-platform): off by default, and
  while it is off nothing reads `aal`. GoTrue's own rules always apply. Removing a verified factor,
  and adding another, need an `aal2` session. Verifying a code deletes every other `aal1` session
  the person holds, and GoTrue issues the OAuth clients' sessions (Grafana, Node-RED, Studio, the
  forge) at `aal1`, so each code ends those. A person adding or removing their own factor writes no
  Audit Trail row; GoTrue records it in `auth.audit_log_entries`.
- **Reset MFA, by an Administrator** (`0216`). For someone who has lost their authenticator.
  `manage-people`'s `reset-mfa` asks `record_person_mfa_reset()` first with `p_check_only`, which
  refuses your own account and a machine identity (a removed person's factors may be reset). Then
  GoTrue's admin API lists the person's factors and deletes each, and the same function writes one
  `MFA_RESET` row with how many went. The person's sessions stay; GoTrue lowers those that used a
  deleted factor to `aal1`. End Sessions is the act that ends them. A delete that fails part-way
  records the ones that went, and the answer says to reset again. With one Administrator, nobody
  can reset theirs: [Resetting the only Administrator's second factor](#resetting-the-only-administrators-second-factor).
- **Everyone who signs in sees a person's picture; only the person sets it** (`0213`, `0365`).
  The `avatars` bucket's read policy, `avatars_read_any_role`, admits any account holding one of
  the four roles, so the dashboard draws a person's picture beside their name on People, Approvals
  and the Audit Trail. A machine identity, a person whose access is removed and `anon` read none.
  Insert, update and delete admit the object's own person alone, at `<user_id>/avatar`. The bucket
  takes PNG, JPEG or WebP up to 128 KiB (`scripts/storage-init.mjs`), and the dashboard shrinks a
  picture to 256 by 256 pixels before it uploads. The picture never stands in for the person:
  anyone can upload any face, so their name and email address always show beside it.
- **Remove Picture, by an Administrator** (`0365`). For a picture that should not be there.
  `manage-people`'s `remove-picture` asks `remove_person_picture()` first with `p_check_only`,
  which refuses your own picture (Profile removes it) and a machine identity. Then it deletes the
  object with the service-role key, the one Storage write it makes, and the same function clears
  `avatar_path` and writes one `PICTURE_REMOVED` row. If that record fails, the answer is a 500
  that says the picture went and to select Remove Picture again, which records it. The person may
  upload another. Remove Access still deletes the picture too.
- **Machine identities are never people.** `list_people()` leaves them out, every function refuses
  them, and `refuse_role_for_machine_principal()` still refuses a role at the table.
- **A person's own preferences are theirs alone.** `user_settings` (`0188`) holds each person's
  theme, sidebar layout, whether single-key shortcuts are on (`0194`) and whether a firing alert
  raises a desktop notification (`0264`). RLS admits the row's own person and nobody else, an
  Administrator included; `anon` and `service_role` hold nothing on it, and deleting the account deletes the row.
  It is not audited: a display choice is not platform state.
- **Every role reads the site's settings.** The Settings page is shown to every signed-in account,
  read-only for anyone but an Administrator, because `system_settings_select_authenticated` already
  admits them; the rows marked `sensitive` stay Administrator-only. Changing a setting is
  `system_settings_update_admin`'s, which names Administrator alone.

What a removal does not reach at once is an [accepted risk](#a-removed-person-keeps-what-a-session-already-holds),
and so is what an ended session still reaches ([below it](#an-ended-session-keeps-storage-realtime-and-grafana-until-its-token-expires)).

### MFA required to change the platform

A Settings row, **Require MFA to change the platform** (`security.require_mfa_for_managers`, Settings
› Security), turns enforcement on (`0251`). It is off on every install, so a new stack's first
sign-in is not an enrolment. Only an Administrator may change it, and each change is an Audit Trail
row, as every setting's is. While it is on, an **Administrator or a Shopfloor Manager** changes the
platform only from a session that gave its code (`aal2`), or one another identity provider signed
in (`amr`). Operators and Auditors are never asked. A refused act answers 403 with one sentence,
which says to add an authenticator on Profile › MFA; the dashboard links it there.

| Surface | With the switch on, at `aal1` |
| :--- | :--- |
| Every write policy that admits either role (the areas, devices, gateways, cells, schemas, settings and their kin; the storage writes to 3D models, plans, captures and exports) | Refused: `require_mfa()` beside `has_role()`, which raises rather than answering false, so an UPDATE is never a silent zero rows |
| Every function that changes the platform for them: proposals' decisions, relocation, schemas, credentials and enrolment tokens, machine identities and tokens, backups, apps, every People act, captures and playback | Refused, after the role check |
| `aas-export`, `approve-quarantine`, `broker-inventory`, `broker-subscriber`, `gateway-bundle`, `gateway-credential`, `manage-people`, `mint-service-token` | Refused before they act, by `_shared/secondFactor.ts` |
| Signing in to Node-RED, Studio, the forge or any app an Administrator adds | Refused at the consent step (below) |
| Grafana's sign-in, and `grafana-userinfo` | Not covered: Grafana changes dashboards, not the plant |
| Every read, and a person's own account (sessions, picture, name, factors), and an alert's acknowledgement | Not covered |
| Machine identities | Never covered: they hold no role, so the predicate admits them wherever they write |

`supabase/mfa-exemptions.json` names each role-checked site that does not ask, with its reason.
Mirror check 59 fails on a new write policy or function that neither asks nor is named there.

**The consent step.** GoTrue issues every token an app holds at `aal1`, whatever the person's
dashboard session is, so no door can read the assurance from its own token. Every app's token is
won through the dashboard's consent page, whose two calls (`GET /auth/v1/oauth/authorizations/{id}`
and `POST …/{id}/consent`) carry the person's own session. The gateway's `ext_authz` filter asks
`consent-gate` on that prefix alone. The function reads the switch, the person's role, the token's
`aal` and `amr`, and the sign-in's app, live, and admits Grafana's sign-in at `aal1`. It fails
closed: when `consent-gate` gives no answer within 3 seconds, or a 5xx, no app's sign-in is
approved, Grafana's included, while the dashboard and open app sessions carry on. Every other
spelling of the prefix is answered by the gateway itself.

**App sessions won at `aal1` end.** No app session records the assurance of the consent that won
it, and every one is `aal1`. So when the switch turns on, every covered person's app sessions end,
Grafana's excepted, and when a person gains a covered role while it is on, theirs do. Each is one
`SESSIONS_ENDED` row per person, naming the apps.

**Why `aal2` means something here.** 1.8 signs every token with GoTrue's ES256 key alone, and no
service accepts one signed with the shared secret (#1007). So whoever holds that secret cannot mint
an `aal2` claim. Whoever holds the ES256 private key (`JWT_KEYS`, held by GoTrue and
`mint-service-token`) still can, as they can mint any role.

**Recovery.** An Administrator resets another person's factor from a session that gave its own code.
A site whose only Administrator has lost their authenticator uses the secret key, below, then adds a
new authenticator on Profile › MFA. Adding one brings that session to `aal2`, so nothing locks out.

### Resetting the only Administrator's second factor

Reset MFA needs another Administrator. A site whose only Administrator has lost their
authenticator needs whoever runs the server, with the secret key: `secrets.secretKey` in the values
file, or `SUPABASE_SECRET_KEY` in the site's Secret. The gateway hands GoTrue's admin API the
`service_role` token that key stands for. First find the account's id and its factors' ids, then
delete each factor:

```sh
curl -s "https://api.<domain>/auth/v1/admin/users?filter=<their email>" -H "apikey: $KEY" -H "Authorization: Bearer $KEY"
curl -s -X DELETE "https://api.<domain>/auth/v1/admin/users/<user id>/factors/<factor id>" -H "apikey: $KEY" -H "Authorization: Bearer $KEY"
```

The first answer lists the account under `users`, with its `factors`. A deletion this way writes no
Audit Trail row; GoTrue's own audit log records it. Keep two Administrators, so that each can reset
the other's from People. With MFA required, each resets the other's from a session that gave its own
code; the secret key's way works whatever the switch says, and afterwards the Administrator adds a
new authenticator on Profile › MFA.

## Machine identities

Six identities here are held by software rather than people, and each is narrow by construction:
`Service_Ingestor`, `Service_Playback` and the Read-only API client hold `telemetry:read` **as a
grant of their own** rather than a person's role (`0080`), `Service_ReleaseCheck` holds nothing and reaches one
gate, `record_release_check()` (`0181`), `aber_i3x` reads the broker namespace and
publishes nothing, and `gateway-credential-service` can issue, re-issue and disable gateway broker
accounts, create and delete read-only accounts holding the `subscriber` role alone, list them and
serve the broker's root, and nothing else. Its delete refuses any username outside the read-only
scheme, so it cannot remove a gateway's account or a platform principal (`0218`).
The four database identities are `auth.users` rows with no email, no password and no identity
provider, so none can sign in — and a trigger on `user_roles` refuses any of them a role, so widening
`Operator` for the people who hold it cannot widen them by accident. An Administrator can create a
further one from the **Access Control** page (`0125`): a name, a purpose and permissions from a
fixed menu, then its first token shown once. Such an identity reaches the database only, never the
broker. **Machines propose, people decide** (`0146`): the menu is four reads and two writes, filing
change proposals and versioning schemas, and `create_machine_principal()` refuses a machine device
writes, quarantine and proposal decisions, and access control, each with its reason. The Audit
Trail files a machine's writes as a service's whatever it declares (`0152`), and the person
deciding its proposal sees it by name (`0154`).

**The ingestion daemon does not hold `SUPABASE_SERVICE_ROLE_KEY`.** It used to, and that was the one
credential whose compromise no policy written anywhere else could contain, sitting in the process
most exposed to the plant network. It authenticates as `Service_Ingestor` — a principal that cannot
write a single row directly — and every write it makes goes through a `SECURITY DEFINER` gate that
checks the caller is that principal. Its `telemetry:read` grant being insufficient is the design, not
an oversight: it makes those gates the only route rather than the tidy one.

**Tokens are revocable at PostgREST** (`0074`–`0076`): `auth_pre_request` runs before every request
and refuses a JWT whose `jti` has been revoked, and a whole machine identity can be withdrawn.
Expiry still bounds everything else — 90 days for any token naming a **principal**, ten years only
for the anon and service-role keys, which name nobody. The i3X server, `aas-api` and the Factory+
Directory check every token through PostgREST, so a revocation reaches them too. Storage and
Realtime verify the signature for themselves and are not reached by a revocation (see
[Accepted risks](#accepted-risks)). The **Access Control** tab states what is outstanding.

The mechanism and its limits are in
[`supabase/README.md`](../supabase/README.md#the-access-control-page-states-what-is-outstanding).

## An app's token reaches only its own routes

GoTrue's OAuth server signs a person in to an app, and the app gets an access token that names the
person. The token also names the app, in its `client_id` claim. A token with a `client_id` reaches
GoTrue and its own app's functions. The person's role does not travel with it (`0235`). A token with
no `client_id` is the dashboard's, a script's or a machine identity's, and is unchanged.

An Administrator can register an app of their own on Access Control › Apps (`0260`, the
[app author's guide](sign-in-with-aber.md)). **An outside app is sign-in only until an
Administrator gives it a grant.** It learns who the person is, and the gateway lets its token reach
the sign-in endpoints. With a grant it also reads, as the person, what the grant and the person's own
role both allow, and never writes ([below](#an-outside-apps-token-reads-what-its-grant-allows),
`0381`). The stack's four apps keep all of GoTrue, and are given no grant.

| Surface | A token GoTrue issued to one of the stack's four apps | A token issued to any other app |
| :--- | :--- | :--- |
| GoTrue's sign-in endpoints: the token endpoints, `GET /auth/v1/user` and the user-info endpoint, a local logout, discovery and the key set | Reached: every app's functions check the session at `/auth/v1/user`, and the forge's sign-out ends it at `/auth/v1/logout` | Reached |
| The rest of `/auth/v1/`: the person's password and email (`PUT /user`), their second factors, their other approvals, the consent calls, the admin routes | Reached, as the person's own session reaches it | 403 at the gateway |
| Its own app's functions | Reached, on the API listener: `grafana-userinfo` for Grafana, `nodered-userinfo` for Node-RED | 403 at the gateway |
| `aas-api` | 403 at the gateway | `GET` passes the gateway. `aas-api` reads as its caller, so the database serves what the grant allows, and with no grant answers 401 |
| Every other function, gated or exempt | 403 at the gateway | 403 at the gateway |
| PostgREST, directly or relayed by i3X, `aas-api` or the Directory | 403 at the gateway. `auth_pre_request()` refuses it too, before every other check, since the gateway cannot tell a relayed request from a direct one | A write: 403 at the gateway. `GET` and `HEAD` pass it, and `auth_pre_request()` serves only the routes the reads its grant and its person both hold open, refusing every other with 403 and, with no such read, all of them |
| Storage | 403 at the gateway. `has_role()` and `has_authority()` answer false for it, so a row a role gates is closed even to a request that reached Storage another way | 403 at the gateway. `has_role()` answers false, and `has_authority()` the grant's intersection |
| Realtime | 403 at the gateway when the token is in the handshake. Inside the join message the gateway cannot see it: a row a role gates is closed, and so is a row any signed-in account reads, by `0382`'s restrictive policies, since no stack app holds a grant | 403 at the gateway in the handshake. Inside the join message: the published rows of the five tables any signed-in account reads only with `telemetry:read` in the intersection, and a row a role gates never |

The refusal is decided on a token the gateway has verified. A token that does not verify, has
expired or carries no `client_id` goes on as before, and its upstream answers it.

**The four apps, and what each calls with its token.** Each was checked against the code. Every one
reads the person's role from `user_roles` with the service key, never with the app's token, and
exchanges and refreshes its token with its own client secret, not with the token.

| App | Client id | Calls with its token | How |
| :--- | :--- | :--- | :--- |
| Grafana | `c0ffee00-0000-4000-8000-000000000001` | `grafana-userinfo` (its `api_url`), which asks GoTrue for `/auth/v1/user` | through the API listener |
| Node-RED | `c0ffee00-0000-4000-8000-000000000002` | `nodered-userinfo`, at sign-in and once a minute, which asks GoTrue for `/auth/v1/user` | through the API listener |
| Studio's door | `c0ffee00-0000-4000-8000-000000000003` | `studio-admission`, on every request, which asks GoTrue for `/auth/v1/user` | from its own listener, straight to the edge runtime; the function reaches GoTrue through the API listener |
| The forge's door | `c0ffee00-0000-4000-8000-000000000004` | `forge-membership` on every request, which asks GoTrue for `/auth/v1/user`, and `forge-signout` at Gitea's Sign Out, which ends the session at `/auth/v1/logout` | from its own listener, straight to the edge runtime; the functions reach GoTrue through the API listener |

So the doors reach `/auth/v1/` alone on the API listener.

**An app an Administrator registers is sign-in only** (`0260`). Its token reaches eight sign-in
requests: the OAuth token endpoint and GoTrue's own, `GET` of the user-info endpoint and of
`/auth/v1/user`, a logout of the local scope, and `GET` of the discovery document, its RFC 8414 twin and the key set.
The rest of `/auth/v1/` is closed to it, so it cannot do what the person's own session can: change
their password or email, add or remove a second factor, list or revoke their approvals, or approve
another app's sign-in. With no grant nothing it holds reaches Aber's data or functions, by the rows
above. What it learns is the person's identity: their account id, and with the scopes it asked for
and the person allowed, their email address and name. It never learns their role.

- **The person allows each app once**, on Aber's consent page, which shows the app's name, the
  scopes and what its grant lets it read as them. While Settings requires a second factor, an Administrator or Shopfloor Manager gives a code
  first, as for every app but Grafana ([MFA required to change the platform](#mfa-required-to-change-the-platform)).
- **An Administrator registers it, never the app,** and the registration is an Audit Trail row that
  names them. The secret of a confidential app is shown once and kept only as a hash. Dynamic
  registration stays off. Addresses are `https`, or plain `http` on the site's own network alone.
- **The person or an Administrator takes an approval back,** and the app's sessions for that person
  end. An Administrator removes the app, and every approval and session of it ends.
- **An app's session is always `aal1`.** It ends whenever the person gives a second-factor code in
  any browser, which ends every other `aal1` session they hold. The app is told by a refused refresh.
- **The logout is the local scope alone.** GoTrue's default scope ends every session the person
  holds, the dashboard's among them, and an app is not given that.

**GoTrue's issuer is the site's public auth address** (`GOTRUE_JWT_ISSUER`, from 1.8.0). Every token
carries it as `iss` and the discovery document names it, so a standard sign-in library accepts it.
Nothing on the stack checks `iss`: the gateway's `jwt_authn` names no issuer, so a token signed before
the issuer was set still verifies, and PostgREST, Realtime, Storage and the edge functions' calls to
`getUser()` check the signature and the expiry, and GoTrue and `auth_pre_request()` the session as well.
A site changes nothing.

The routes are fixed in the gateway's configuration (`supabase/envoy.yaml`, the API listener's
`rbac` filter). `scripts/check-gateway-surface.mjs` holds them as `APP_ROUTES`, `OUTSIDE_SIGN_IN`
and `OUTSIDE_READS`, and mirror check 48 holds their client ids to the apps the stack registers and
their functions to the ones that exist. The [app author's guide](sign-in-with-aber.md) says what an
app is given and how to use it.

### An outside app's token reads what its grant allows

**An Administrator chooses what an outside app may read as the person who signed in** (`0381`),
with **Change Grant** in its drawer on Access Control › Apps. The grant is Aber's record, kept per
app by its `client_id` in `app_grants`: GoTrue v2.197.0 accepts no scope beyond its five OpenID
ones, so a grant cannot travel in the token, and the token an app holds already answers to a changed
grant at its next request.

- **Reads alone, from a fixed menu.** `telemetry:read` (Read AAS: the assets, their readings, the
  AAS, the platform alerts and the alerts fired, and what data is held, Cold Storage's catalogue
  among it) and `audit_trail:read` (Read Audit Trail: the asset lane, the record of deleted assets,
  and the names `display_names_for()` gives the person). They are permissions the
  roles hold, so the grant compares with a role directly. An app's token is `aal1`, so a write
  would be refused for the people a second factor covers in any case, and none is offered.
- **The intersection, never more.** A read is served only where the app's grant names it and the
  person's own role holds it (`app_token_reads()`). `has_authority()` answers that intersection,
  so a policy that admits a permission admits the app exactly where both allow. `has_role()` stays
  false for an app's token, so every row and act a role gates stays closed to it, and a function
  that answers by a role answers an app less than its person. One is given an arm of its own:
  `cold_storage_rows()` answers an app that reads telemetry for a person whose role reads the Cold
  Storage page, or every app would be told nothing is on Cold Storage.
- **Where, as well as what.** The gateway admits an outside app's `GET` and `HEAD` on
  `/rest/v1/` and its `GET` on `/functions/v1/aas-api/`, and refuses every other method and
  route as before. In the database, `auth_pre_request()` serves an app's token only on a `GET` or
  `HEAD` of a route its reads open (`app_read_routes()`), in the `public` schema, so a relation a
  policy leaves open to any signed-in account, such as the site's settings, is not read through an
  app. History is read through the functions that bound a read, not the raw table. A served request
  then meets every check after it: a removed person, an ended session, a revoked token.
- **Realtime.** It never runs `auth_pre_request()`, so `0382` puts a restrictive policy on the five
  published tables any signed-in account reads, asking `app_may_read('telemetry:read')`. A token
  that names no app is answered as before.
- **Only an Administrator changes a grant**, with a second factor while Settings requires one, never
  for the stack's own four apps, and each change is an `APP_GRANT_CHANGED` row in the app's lane
  with the grant before and after.

**Revisit when** an app needs a write, or a read that is not a permission a role holds, or a
published table carries something a person's role alone should read.

## An alert or an event that leaves the site

**Aber posts an alert to one webhook, and only where an Administrator has said it may** (`0247`,
`0248`). The address is a foreign credential in the vault, and its host must be on
`notifications.webhook_allowed_hosts`, an Administrator-only setting matched exactly, or the message
is refused before it is posted. The post follows no redirect, so a receiver cannot send it anywhere
the list does not name. Each message is signed with an HMAC-SHA256 key Aber generates and shows once
(the Standard Webhooks headers), so a receiver can tell it came from this site, unaltered. The
dispatcher runs as the service role, past RLS, so the database applies each row's visibility
itself: **no alert about a machine identity's token ever leaves**, because only an Administrator may
read one and a webhook is read by whoever the receiver lets in. The dispatcher itself answers only
the database, which proves itself with a secret it generated.

**Aber posts the platform's events only to the systems an Administrator subscribes** (`0373`), and
to none on a fresh install. Each event is an Audit Trail row in the asset lane, a device or gateway
added, held, approved, archived, restored or deleted, a gateway's credential issued or a schema
added, and goes out as the webhook's messages do: to an address in the vault, on the allowed hosts,
signed, with no redirect followed. An event's delivery log row is read as the event is, so an
Operator reads none. Each subscription's change is an Audit Trail row that never holds its address.

**Aber emails an alert to the people in the roles an Administrator names** (`0262`, `0263`), and to
nobody until one does. The people are found when the message is sent, from `user_roles` and the
address on their account (`auth.users.email`), so a person removed or banned after the message was
queued is not told. A person with no address, a banned or removed account and a machine identity get
nothing. **A machine identity's alert goes to Administrators alone,** and only when Administrator is
among the roles told: email is read by the person it is sent to, so it carries what that person may
read. The recipients are in the SMTP envelope and never in a header, so no person sees another's
address, and the delivery log, which every role reads, keeps how many people a message went to and never
who. The relay is the site's own, through the settings GoTrue reads. A password is never sent without
TLS, and the certificate is checked against the public roots and the site's authority, never skipped.
An alert's text reaches a header only as an encoded word with no line break, so an alert named by
a person cannot add a header or a recipient.

## Readings that leave the site

**The dashboard exports readings through one function, `export_telemetry()`, for an Administrator or
a Shopfloor Manager** (`0278`, `0279`). It refuses anyone else, and a session without its second
factor while [MFA is required](#mfa-required-to-change-the-platform), and a window longer than
`history.export_max_days` (14 days unless an Administrator changes it), all before it reads a row. It
returns at most 50,000 rows, and writes one `TELEMETRY_EXPORTED` row in the Audit Trail, in the asset
lane, naming who exported which devices and metrics over which window. Nothing in the browser decides
any of this: a call that skips the dashboard meets the same refusals.

**This bounds the export, not access to the readings.** An Operator holds `telemetry:read` and reads
whatever a chart reads, through the telemetry views, `telemetry_carried()` and `derived_series()`, and a person can
page those at the API. The function stops the dashboard's bulk file, and records the ones it makes. It
does not stop anyone reading the readings a row at a time. **Revisit when** a site needs readings kept
from a role, which is a change to who may read them (RLS on the telemetry views), not to the export.

**Known issues** — things that can be worked on — are tracked as
[GitHub issues](https://github.com/Harri-Llewelyn/Aber/issues). **Accepted risks are not**, and
live below.

## Accepted risks

An accepted risk is a decision, not a task. Kept here rather than in the issue tracker because an
issue is a bulletin of work somebody could pick up, and one that will never be picked up teaches
readers to skim the list. It also decays differently: an open issue nobody acts on starts to look
like neglect, where a documented decision reads as what it is.

**Each says what would change the decision**, which is the part that stops an accepted risk becoming
a forgotten one. Nothing here is accepted permanently; each is accepted *for a stated deployment
model*, and the model is what to re-check.

### Realtime leaks the timing of changes, though not their contents

An unauthenticated subscriber that can reach the Realtime WebSocket receives the change **envelope**
for every published table. Realtime redacts the payload to `{}` and attaches a 401, but the message
arrives — so the **fact and timing** of a change leak, even though its contents do not. Seven tables
are published because the dashboard needs them live: `cells`, `gateways`, `devices`, `areas`,
`platform_alerts`, `capture_jobs` and `playback_jobs`. So an observer can infer when an asset or
an area was created, edited, archived or changed state, and when a platform alert fired or cleared.
They can also see when a broker capture or a replay started, made progress and ended. In practice
that is a timing side-channel on shift patterns, commissioning activity, the rate of configuration
change and fault investigation. `captures` itself is not published (0190), so the list of stored captures does
not leak this way.

**It cannot be fixed here** — it is upstream `supabase/realtime` behaviour. The gateway's `apikey`
check does not mitigate it either: the publishable key is a registered key that is necessarily
shipped to every browser, so holding it proves nothing about the caller. What *was* done is narrowing the
publication: `audit_trail` was removed from it, being the most operationally sensitive stream and
one nothing subscribed to.

**Accepted because** the target environment is an isolated shopfloor network reached over VPN, with
services behind an internal CA. Reaching the socket at all means already being inside that boundary,
where an observer has considerably more direct means of learning the same facts — and the exposure
does not justify degrading the dashboard's live updates.

**Revisit if** the stack is exposed to a network where reaching the WebSocket is not already
evidence of access: a public or partner-facing deployment, a shared cluster, or any move to
multi-tenancy. At that point the choice is dropping these tables from the publication and
polling instead, or waiting for upstream to authenticate before delivering the envelope.

### Revocation reaches PostgREST and what checks a token through it

`0074` made a token revocable at the one choke point PostgREST offers (`PGRST_DB_PRE_REQUEST`).
It reaches whatever checks a token with a PostgREST call made as the caller: the i3X server, within
its 15-second cache, and `aas-api` and the Factory+ Directory, which call `auth_probe()` (`0224`).
Storage and Realtime verify the signature for themselves and consult no table, so a revoked token
still opens those doors until its own `exp` — at most 90 days for a token naming a principal. The
other edge functions check a caller with GoTrue's `getUser()`, which refuses every machine
identity's token, revoked or not, because it carries no `aud`.

Who can sign one is narrow: GoTrue and `mint-service-token` hold the ES256 private key, and every
verifier holds the public key, which signs nothing. No service accepts a token signed with the
shared secret (`secrets.jwtSecret`): GoTrue alone reads it, because it requires one, and the key
set it verifies with holds no `oct` key ([supabase/README.md](../supabase/README.md#signing-with-es256)).
Two services keep an HS256 secret, each its own. Realtime verifies its `/api` routes with
`secrets.realtimeJwtSecret`, and Storage signs its signed URLs with `secrets.storageJwtSecret`.
A leaked one forges tokens for its own service alone, as Realtime's metrics secret already does.

Node-RED's webhook secret (`secrets.noderedWebhookJwtSecret`) also stays HS256, and stays apart:
the database signs a 60-second token with it for one Node-RED route (`aud` `node-red-hooks`),
and nothing else accepts it. Postgres cannot sign ES256 without an extension the platform database
does not have ([node-red/README.md](../node-red/README.md)).

**Accepted because** every write that matters goes through PostgREST and RLS, including the two a
machine identity may hold, the other surfaces are read-side or gated by a separate login, and the
ceiling bounds the exposure.

**Revisit if** tokens are issued to parties outside the operating organisation, or if a write path
that bypasses PostgREST is ever added.

### A removed person keeps what a session already holds

Removing a person's access (`0166`) deletes their role at once, and GoTrue bans the account, which
refuses a new sign-in and a token refresh. What they already hold ends as follows:

| Surface | When it refuses them |
| :--- | :--- |
| The API (PostgREST), and i3X and the edge functions that query through it | The next request. `auth_pre_request()` refuses a subject with a row in `access_removals` (`0170`) |
| Edge functions that read `user_roles` | The next request |
| The forge | The next request (`forge-membership`) |
| Studio | The next request (`studio-admission`: GoTrue refuses the banned token, and the role is gone) |
| Node-RED's editor | Within 60 seconds. `adminAuth.users` asks `nodered-userinfo` again once a minute |
| Node-RED's admin API, with a Supabase token | Within 30 seconds (the `tokens` cache) |
| Grafana | When the access token it holds expires, at most `supabaseAuth.jwtExpiry` (3600 s by default). GoTrue refuses the refresh, and Grafana logs the session out |
| Storage and Realtime | When the access token expires, at most `supabaseAuth.jwtExpiry`. They verify the token themselves and do not run `auth_pre_request()`; with no role it reaches what RLS grants any signed-in account |

Restore Access deletes the `access_removals` row and lifts the ban, so the same token works again
at the API at once.

Three windows remain:

- **Grafana, up to an hour.** A removed Administrator keeps Grafana's Admin role until the refresh is
  refused. Grafana maps a role only at sign-in, so a role changed without a removal lasts until the
  next sign-in.
- **Storage and Realtime, up to an hour.** Read-only, and only what any signed-in account reads.
  An app's token reads over Realtime only what its grant reads
  ([above](#an-outside-apps-token-reads-what-its-grant-allows)).
- **Studio when its check fails.** A 5xx from `studio-admission` admits on the token's claim, so a
  removed Administrator could reach Studio while the edge runtime or the API is down, until the
  door's cookie expires (3600 s).

**Accepted because** the API, where every write that matters goes, Studio, the forge and Node-RED
refuse the person within a minute; Storage and Realtime only read; and Grafana's window is bounded by
the token's expiry, which was the bound on every surface before `0170`.

**Revisit if** `jwtExpiry` is raised, which lengthens the Grafana, Storage and Realtime windows with
it, or if a role change in Grafana ever has to be immediate.

### An ended session keeps Storage, Realtime and Grafana until its token expires

Every sign-in through GoTrue, to the dashboard or to a service, is a session of its own. A session
ends when:

- the person selects **Sign Out**. That ends the dashboard's session in that browser alone, and
  every Studio and forge door session the person holds (`0208`). Their other browsers keep the
  dashboard, and Grafana and Node-RED keep theirs.
- the person ends it on the Profile page's Security tab, which lists every session they hold
  (`list_my_sessions()`, `0206`). **End** ends one (`end_my_session()`), never the one in use,
  after a dialog that names it; **Sign Out of All Other Sessions** ends every one but that
  (`end_my_other_sessions()`, `0211`, the same rows GoTrue's `scope=others` deletes). A person
  sees and ends only their own: another person's session is answered as one that does not exist.
  Each act writes one `SESSIONS_ENDED` row in the person's lane of the Audit Trail, with the person
  as the actor (`0211`): End's names the session, the other says how many ended. Sign Out writes
  none.
- an Administrator ends it from the person's drawer on People: **End** on one row of their list of
  sessions (`end_person_session()`, `0212`), or **End Sessions** for all of them (`0207`). Each
  writes one `SESSIONS_ENDED` row in the person's lane, with the Administrator as the actor.
- the person, or an Administrator, revokes their approval of the app that holds it: an app's
  sessions are the person's sessions with that OAuth client. The person revokes on Profile's
  Security tab through GoTrue's own `DELETE /user/oauth/grants`; an Administrator on Access
  Control's Apps tab through `revoke_app_approval()` (`0217`), which runs the same two statements.
  Removing an app (`remove_app()`) ends every session it holds. The app asks again at the next
  sign-in. Triggers on GoTrue's tables write `APP_APPROVED` and `APP_APPROVAL_REVOKED` in the
  person's lane, naming who acted.
- the person changes their password, which ends their other sessions.
- an Administrator sets a new password (`0167`), which ends all of them.
- nothing refreshes it for `supabaseAuth.sessionInactivityTimeout`, 7 days by default. An open
  dashboard refreshes about hourly, so a wall display stays signed in.

**The door sessions are the exception, because a door session belongs to a browser, not to the
person.** Studio's and the forge's doors each sign in through GoTrue as an OAuth client and refresh
their token, so a door session left alive keeps that browser signed in for as long as someone uses
it. The dashboard cannot name the one in its own browser, because the door's code exchange happens
on the server, and it cannot always clear the door's cookie, which is another site's when the hosts
share no registrable domain. So Sign Out ends every door session the person holds. A door in
another browser then sends its next request through its own sign-out, and signs in again by itself
through the consent already given while the dashboard is signed in there.

GoTrue deletes an ended session, so none of its refresh tokens works again. A timed-out session
keeps its row, but GoTrue refuses its refresh, and its last access token expired days before. The
access token an ended session issued is refused:

| Surface | When it refuses the token |
| :--- | :--- |
| The API (PostgREST), and i3X and the edge functions that query through it | The next request. `auth_pre_request()` refuses a token whose `session_id` names no session, with 401 and the code `session_not_found` (`0205`). The dashboard then says the session has ended and offers Sign In Again |
| Edge functions, Studio and the forge | The next request: each asks GoTrue for the session |
| Node-RED's editor | Within 60 seconds |
| Grafana | When the access token it holds expires, at most `supabaseAuth.jwtExpiry`. GoTrue refuses the refresh, and Grafana logs the session out |
| Storage and Realtime | When the access token expires, at most `supabaseAuth.jwtExpiry`. They verify the token themselves and do not run `auth_pre_request()` |

Unlike a removal, the person keeps their role.

The Security tab shows what GoTrue records, and no more. A service's session (Grafana, Node-RED,
Studio, the forge) was started by the service's server, so it carries no device, only the service's
name. No session carries an address: `auth.sessions.ip` is empty. The Studio and forge sessions
are listed by service like the others, and the person can end any of them.

**Accepted because** the API, where every write that matters goes, refuses the token at once;
Storage and Realtime only read; and Grafana's window is bounded by the token's expiry. A new
password is how a person who lost theirs gets back in, not how one is stopped. Remove Access stops
one, and its own limits are [above](#a-removed-person-keeps-what-a-session-already-holds).

**Revisit if** `jwtExpiry` is raised, which lengthens the Grafana, Storage and Realtime windows with
it.

### Any site can sign a browser out of the forge and the dashboard

Two addresses sign out the browser that follows a link to them, with no confirmation:

- **The forge's own Sign Out**, `GET /user/logout` on the forge's host. The forge listener routes it
  to `forge-signout`, which ends the door's GoTrue session (scope `local`), the one issued to the
  forge's OAuth client. It then answers 302 to the dashboard's `/sign-out?from=forge`.
- **The dashboard's `/sign-out`**. It runs the account menu's **Sign Out**: it ends the person's
  door sessions and the dashboard's session in that browser. The sign-in page then says the person
  signed out. It reads only the `from` values it knows and never shows the query.

The forge's sign-out needs the dashboard's route. Gitea's own sign-out does nothing under
reverse-proxy authentication, and the door's next login goes through the dashboard's consent page,
which approves at once while the dashboard is signed in in that browser. Ending the door's session
alone would sign the person straight back in. Without `FRONTEND_PUBLIC_URL`, which the chart sets
from `publicUrls.frontend`, `forge-signout` sends the browser through the door's own sign-out
instead and logs a warning. A dashboard still signed in in that browser then signs the person
straight back in.

The door's cookies stay `SameSite=Lax` (`supabase/envoy.yaml`, the forge listener's
`cookie_configs`): the door's callback is a top-level GET, which Lax admits. So a top-level link
from any site to `/user/logout` carries the door's token. Since 1.7.0 that signs out the browser
that followed it, and the person's door sessions, as a link to `/sign-out` does. Before, it ended
every session the person held, in every browser and service.

**Accepted because** either address ends the dashboard's session only in the browser that follows
it. The door sessions it ends elsewhere sign in again by themselves wherever the dashboard is still
signed in. It costs the person nothing but signing in again, and changes no data.

**Revisit if** a page ever holds work that a sign-out would lose, or a sign-out ever ends more than
this browser's dashboard session and the door sessions.

### The broker's internal CA has no revocation list

There is no CRL and no OCSP for the root `deploy/k8s/internal-ca.yaml` issues. A compromised root private key has no remedy
short of re-minting the root and re-walking the fleet. Broker *credentials* are revocable and
immediate (archiving a gateway disables its account and drops its session); the trust anchor is the one thing that is not.

**Accepted because** the key never leaves its Secret or volume, is never mounted into an application
pod, and never reaches an appliance, which receives `ca.crt` alone; for a fleet of this size a CRL
would add a reload-dependent mechanism nothing here consumes.

**Revisit if** the root is ever exported, or if client certificates replace password authentication
on the broker. The re-walk itself is no longer a visit: the sweep publishes the current root to
`trust/` on the platform repository and every appliance installs it at its next hourly convergence,
which is what the compromised-key case needs (`docs/remote-gateways.md` §8).

### An appliance's deploy key can write its repository's wiki

Since `0104` an appliance's deploy key is writable on its own repository, so that it can report
what it is running on the `appliance` branch. The forge's rules confine it there. Measured against
`gitea/gitea:28.3.0`:

| With its key, an appliance can | It cannot |
| :--- | :--- |
| Read its own repository, and the platform's | Push to `main`, or to any branch but `appliance` |
| Add commits to `appliance` | Rewrite or delete `appliance` |
| Push to its repository's wiki | Make, move or delete a tag of any name (from 1.9.1) |
| | Open a pull request, or write the platform's repository |

The tags have rules of their own because branch rules do not cover them, and a tag can stand in for a
branch: Git takes a short name for a tag first. So nobody can make a tag named `main` or `appliance`
on a gateway's repository, people in either team included, and the appliance names every branch in
full. Both teams make any other tag. The design is in
[`supabase/README.md`](../supabase/README.md#the-appliance-reports-on-a-branch-of-its-own-archived-migration-0104).

A person has what their team has there, and no more (from 1.9.1). Gitea makes whoever creates a
repository its administrator, also after their role has gone, so enrolment and every sweep remove
anybody who holds a gateway's repository by name. They put back what makes the approval on `main` real,
remove any other rule that could loosen it, and keep `main` the default branch, the only branch an
appliance is told. What stays outside is what a repository made by hand already held when its gateway
enrolled: that is deployed as it is, and nobody approved it
([*A gateway seeded from the example*](remote-gateways.md#a-playbook-of-the-gateways-own)).

The wiki is a second git repository beside the first, and Gitea has no
rule for it: a clone of `<repo>.wiki.git` with the key and
a push to it succeed. A compromised appliance, or its key taken from a cabinet, could therefore
rewrite the notes people keep about that gateway. The flow is unaffected.

**Accepted because** the wiki is a git history, so a rewrite is recoverable and visible in it;
the key opens nothing beyond its own gateway's repository; the alternative homes for the notes
(a second repository per gateway, or a fork in a second organisation) double the furniture the
sweep reconciles for a page that holds where a box is and who to call; and `flows_cred.json`,
the only secret on the appliance, is on no list the pusher commits.

**Revisit if** the wiki comes to hold anything a person acts on without checking (a commissioning
sign-off, a safety note), or if Gitea gains a per-unit permission for deploy keys, at which point
the key loses the wiki unit and nothing else changes.

### NetworkPolicy is opt-in

A default-deny NetworkPolicy (`networkPolicy.enabled`) says which pod may reach which. Off, any
pod in the namespace can reach any other pod's port, and Gitea signs in whoever the identity
header names from any peer.

**Accepted because** a single-node k3s box is one machine, every internal port is ClusterIP, and
the policy is one value away; the runbook says to enable it on any cluster where the forge holds
real flows.

**Revisit if** a second service ever relies on "only these pods can reach me" as a control, or if
the cluster is shared with anything else.

### Host gateway passwords are kept, and Administrators can see them

A Host or Simulated gateway's broker password is typed into the Node-RED editor by a person, and a
Third-party gateway's into its edge node's own settings (`0196`). So that it is not lost, the
platform keeps an encrypted copy in Vault, and an Administrator can show it again from the gateway's
drawer (`0164`). Anyone who holds `Administrator`, or who holds both a database dump and its Vault
key, can therefore read every Host and Third-party gateway's broker password. Before `0164` the
platform kept no copy at all: the broker stores only a hash.

**Accepted because** the copy is limited to the passwords a person handles anyway. Remote gateways'
credentials never reach a browser, and the Playback gateway's is delivered to its worker, so neither
keeps one. Only a Playback gateway's password is delivered to the playback worker (`0183`): a Host
or Simulated gateway's never reaches it. Showing a password is Administrator only, each showing is
a `CREDENTIAL_SHOWN` row in the Audit Trail, and the copy is deleted when the gateway is archived
or deleted. An Administrator could already issue a new password for any gateway, which gives the
same access. Showing one is a read, so it is not refused when Settings requires MFA (`0251`).

**Revisit if** Host gateways come to publish for machines whose data matters more than the
platform's own, or if a role other than `Administrator` needs to see a password. At that point,
issuing a new password instead of keeping a copy is the stricter choice.
