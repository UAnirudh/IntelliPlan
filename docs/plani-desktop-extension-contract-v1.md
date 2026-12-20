# Plani desktop and browser extension contract

**Proposed v1.** The [server policy evaluator](../intelliplan/services/focus_bridge.py) resolves local schedule windows and builds time-limited focus snapshots. The [SQL pairing routes](../intelliplan/api/desktop_pairing.py) support request, claim, browser approval, status and disconnect. The desktop tray and companion expose pairing controls. The paired browser supports an opt-in reminder for a single HTTPS site during a running session. It checks eligibility through a separate read-only endpoint and keeps matching local. A separate opt-in also enables automatic closing of the focused tab on one selected HTTPS site and its www host for the current session. The browser stores a random consent key with the pair, session reference and selected host in session storage. A fresh server check starts an eight-second maximum window for a single close. Local pause and stop controls invalidate pending checks. Full policy snapshots, acknowledgements, blocking and recurring multi-site closing are still pending. It defines coordination for a paired browser profile. A desktop session can run before the browser connects, and a missing browser acknowledgement means its enforcement state is unknown.

## Existing integration points

- The desktop Study Assistant calls `/api/active` from its Electron session. It uses the server's current session and handles desktop controls for start, pause, resume and finish. See [the desktop Study Assistant](../desktop/src/study-assistant.js).
- The Study Companion has its own browser-approved account connection and bearer-authenticated `/api/extension/active` routes. These share Active Study lifecycle state with the web and omit focus configuration. The companion's manifest currently has no site-blocking permission. See [extension account pairing](../intelliplan/api/extension_pairing.py), [the companion manifest](../extension-companion/manifest.json) and [the lifecycle tests](../tests/test_extension_active.py).
- The older testing extension under `extension/Testing` already consumes `/extension/focus/current` and updates its own browser rules. Its rules, manual timers, breaks, and cached plan are outside this proposal. See [Focus Shield routes](../focus_shield_glue.py) and [the legacy background worker](../extension/Testing/background.js).

## Pairing and authority

Use an IntelliPlan same-origin HTTPS relay for v1. The desktop main process authenticates with its existing IntelliPlan session. The approved extension authenticates independently with its own bearer credential and only its trusted background context may use the relay. Existing browser sign-in establishes account access. The new, explicit pairing approval authorizes one desktop installation and one extension profile to coordinate focus. The first version supports one active pair per desktop installation.

The relay issues a single-use, five-minute pairing request and an opaque pairing ID. Desktop displays a short comparison code derived by the relay. From the extension, the user requests pending desktop pairings for the authenticated account. The extension opens a first-party approval page for the selected opaque request. The page displays the same comparison code, device name and browser profile label for the user to confirm. The code helps the user select the right devices. It grants no access on its own. The browser approval must use a CSRF-protected POST in the initiating flow and the relay must atomically consume the request. It verifies the same authenticated account on both sides, the approved extension identity, the two installation identities and current study policy before recording the pair. Requests expire after five minutes, are throttled and cannot be reused. A replacement pair requires confirmation and revokes the prior pair. Installation registrations are issued by the relay against each client's existing authentication. The relay resolves the installation from its bound registration credential and checks the requested pair ID against it. Submitting an installation ID alone grants no access. Keep registration credentials in main-process or extension background storage and omit them from renderer messages and diagnostics.

Bind every operation to the authenticated account, client role and registration and active pair. Validate the exact extension origin against the server allowlist and keep session-authenticated desktop writes same-origin and CSRF-protected. Apply existing study access and account restrictions on every operation, including renewals. Revoke pair access on unpairing, sign-out, account change, authentication revocation, or loss of study eligibility. Device labels are escaped display text. Requests and snapshots use `Cache-Control: no-store`.

The relay derives desired focus from authoritative Active Study state, saved schedules and explicit user opt-in. Desktop manages focus settings through authenticated same-origin operations and requests reconciliation after a confirmed session or settings change. The extension may only read desired focus, report its own browser state, and unpair. Local pauses and temporary overrides apply within that browser profile. These bridge operations grant no session mutation or account access. The relay sends only opaque session and policy references, normalized domain lists, mode, expiry and operational metadata. It carries no assignment titles or IDs, Canvas data, tab URLs, browsing history, tutor content, credentials, or provider keys. Diagnostics contain only message type, error code and latency.

## Focus policies

The user explicitly enables each policy for the paired browser profile and selects its action and activation scope.

| Mode | Browser behavior |
| --- | --- |
| `warn` | Show an extension-owned warning for a matching top-level tab. Leave the tab open and allow navigation. |
| `block` | Prevent matching top-level navigations using browser rules owned by this bridge. Leave existing tabs open. |
| `close_tab` | Automatically close individual matching tabs within the selected policy after the user explicitly enables this mode during setup. |

When the user selects close-tab mode, show the warning “Matching tabs will close automatically. Unsaved work may be lost.” Show the included domains, active times and paired browser profile, then require an affirmative **Enable automatic tab closing** action. Pairing, general focus opt-in and browser permissions do not grant this consent. Save consent with that policy and profile. Obtain fresh consent if the profile changes or the closing scope expands. Issue an opaque consent reference for the approved policy and profile. A close-tab lease is valid only with its current consent reference. Once enabled, matching tabs close automatically without per-tab prompts.

Immediately before closing a tab, revalidate the current revision and lease, same tab and navigation, granted permissions, hostname match, allowlists and overrides. Use only the browser's single-tab close operation. Never request a window close, and skip the last remaining tab in a window or any tab whose window membership cannot be verified. Limit the action to matching top-level HTTP(S) tabs in the paired profile where the browser grants the required access. Leave restricted or unreadable tabs open. If required capabilities are absent or permissions are revoked, stop the action and report its availability accurately. Keep tab identifiers, page URLs and closure events in the browser.

| Scope | Activation |
| --- | --- |
| `session` | Active while the selected authoritative Active Study session is running. Pause suspends the session policy, resume restores it with a fresh revision and finish ends it. |
| `always_on` | Independent of Active Study. The user can select continuous coverage or recurring days and time windows in a named IANA time zone. |

Treat windows as half-open intervals. An overnight window ends on the next local day. Resolve a boundary in a DST gap to the first valid instant after the gap. For a repeated hour, choose the earlier instant for a start and the later instant for an end. Ignore empty intervals. When both scopes are active, the session policy sets the mode and targets. Allows and exceptions from either active policy take precedence. Pause or finish can expose the always-on policy, so the new revision can either apply the always-on mode or request a clear.

Each policy has target domains, a permanent allowlist and optional hostname exceptions with an expiry. Protect IntelliPlan, sign-in, recovery and extension UI with a built-in allowlist. Match only top-level HTTP(S) navigations. Check built-in and user allows and active exceptions before targets. Hostname matches cover the exact host and dotted subdomains. Normalize and deduplicate with the Focus Shield hostname constraints. On the wire, reject raw URLs, schemes, paths and wildcards. Cap each effective list at 60 hostnames. Resolve temporary exceptions into the effective allowlist while they are active. Revise the snapshot when policy, schedule or exceptions change. If required exceptions cannot be honored, clear the bridge-owned behavior and report the failure.

Provide **Pause focus** and **Allow this site temporarily** in extension-owned controls. Pause takes effect immediately and cancels pending browser actions. It suppresses a session or scheduled window until it ends or the user explicitly resumes. A continuous policy stays paused until explicitly resumed. A temporary override records the chosen hostname and expiry and takes precedence over targets. Allow pausing, overriding and disconnecting locally while offline. Cache overrides with the policy occurrence, enforce their expiry, and preserve them across lease renewal. Desktop can disable the policy through the relay.

## Message model

Use JSON over HTTPS between each client and the relay. The desktop registration can create a pairing request, read pairing and browser status, and ask the relay to reconcile after an Active Study update. The extension registration can list pending requests for its account, initiate first-party pairing approval, read the current focus snapshot, and send acknowledgements. Both clients can revoke a pair. Reconciliation ignores caller-supplied session state and computes desired focus from the relay's authorized account state. Versions are integer major versions. Pairing advertises supported versions and the browser's independent `navigation_warn`, `navigation_block`, and `tab_close_automatic` capabilities. Both clients must support v1. An apply lease requires the capability for the selected mode. A supported version with an unsupported mode yields `unsupported_mode` and a clear revision to remove earlier behavior. The extension also checks available permissions at application time and reports missing permissions separately. The bridge never substitutes another mode. For an unsupported major version, reject the operation and show an update prompt. Unknown additive fields in a known version may be ignored. Validate required fields, value ranges and recognized enum values before doing work.

| Field | Type and meaning |
| --- | --- |
| `version` | Integer. The value is `1` for this contract. |
| `type` | `focus.snapshot`, `focus.ack`, `bridge.status`, or `bridge.error`. |
| `pairId` | Opaque string scoped to the active pairing. |
| `revision` | Positive, monotonically increasing safe integer per pair. Issued by the relay and echoed by the extension. |
| `issuedAt`, `leaseExpiresAt` | UTC RFC 3339 timestamps. Both apply only to `focus.snapshot` with `intent: "apply"`. |
| `sessionRef` | Opaque pair-scoped Active Study reference on a session apply, or `null`. |
| `policyRef`, `occurrenceRef` | Opaque pair-scoped references on apply. A policy keeps the same occurrence reference across lease renewals within a single active window. |
| `scope` | `session` or `always_on` on apply. |
| `mode` | `warn`, `block` or `close_tab` on apply. |
| `consentRef` | Opaque relay-issued approval reference bound to the policy and profile. Required only for a `close_tab` apply. |
| `targetDomains`, `allowDomains` | Effective normalized hostname arrays with at least one target on apply. Browser-managed built-in protections apply regardless of wire contents. |

A `focus.snapshot` carries the entire desired state. Its `intent` is `apply` or `clear`. A session apply requires a running session and a non-null session reference. An always-on apply has a null session reference. Clear has empty domain arrays and omits mode, scope, policy, occurrence and consent references, and lease timestamps. `reason` is one of `running`, `scheduled`, `paused`, `finished`, `outside_schedule`, `disabled`, `unsupported_mode`, `consent_required`, `unpaired` or `unavailable`.

This recurring always-on policy has valid consent for automatic tab closing and exempts a subdomain from its target domain.

```json
{
  "version": 1,
  "type": "focus.snapshot",
  "pairId": "example-pair",
  "revision": 14,
  "sessionRef": null,
  "policyRef": "example-policy",
  "occurrenceRef": "example-window",
  "scope": "always_on",
  "mode": "close_tab",
  "consentRef": "example-close-consent",
  "intent": "apply",
  "reason": "scheduled",
  "targetDomains": ["distraction.example"],
  "allowDomains": ["project.distraction.example"],
  "issuedAt": "2030-01-01T18:00:00Z",
  "leaseExpiresAt": "2030-01-01T18:01:30Z"
}
```

A `focus.ack` confirms browser configuration after verification. For block this means rule read-back. For warn it means verifying the matching handler and warning surface. For close-tab it means verifying policy consent, the matching handler, single-tab close capability, current browser permissions and local pause and override controls. It does not report any individual navigation, warning or tab closure. It echoes the pair and revision and, on apply, the requested `mode`. It has `result` equal to `applied`, `cleared`, `denied` or `failed`. `applied` is valid only for apply. `cleared` is valid only for clear. For denied or failed, include a bounded `reason` from `permission_missing`, `mode_unsupported`, `user_stopped`, `expired`, `consent_required`, `rule_update_failed` or `rule_verification_failed`. Rejection or failed verification must trigger best-effort cleanup of bridge-owned rules. A failed cleanup is itself a failure. A transport response such as HTTP 200 means the relay received a message. Only a valid matching acknowledgement confirms the browser result.

```json
{
  "version": 1,
  "type": "focus.ack",
  "pairId": "example-pair",
  "revision": 14,
  "mode": "close_tab",
  "result": "applied"
}
```

An independent per-session policy can warn on a target while allowing selected subdomains.

```json
{
  "version": 1,
  "type": "focus.snapshot",
  "pairId": "example-pair",
  "revision": 15,
  "sessionRef": "example-session",
  "policyRef": "example-session-policy",
  "occurrenceRef": "example-session-occurrence",
  "scope": "session",
  "mode": "warn",
  "intent": "apply",
  "reason": "running",
  "targetDomains": ["distraction.example"],
  "allowDomains": ["project.distraction.example"],
  "issuedAt": "2030-01-01T18:02:00Z",
  "leaseExpiresAt": "2030-01-01T18:03:30Z"
}
```

A `bridge.status` returns the desired revision and current verified state to the desktop. The relay computes it using the most recent authenticated browser contact and acknowledgement. Return the state below as `state`, `lastBrowserContactAt` as a UTC timestamp or `null`, `ackRevision` as a positive integer or `null`, and a bounded `reason` when applicable. An unpaired response omits `pairId` and has `revision: null`. Evaluate unpairing first. Outside the initial 90-second pairing window, missing or stale contact takes precedence over any acknowledgement. An expired apply lease yields unavailable. Otherwise use the current acknowledgement or show awaiting browser. Browser status applies only to the paired profile and bridge-owned behavior. Report `requestedMode` when a policy requests an action and `confirmedMode` only for a verified apply. Display mode-specific text such as “Warnings active”, “Navigation blocking active”, or “Automatic tab closing active”. Keep showing `unsupported_mode` or `consent_required` after cleanup if the underlying condition still applies.

| State | When to show it |
| --- | --- |
| `unpaired` | There is no active pairing. |
| `awaiting_browser` | The current revision is waiting for a browser acknowledgement and contact is recent, or fewer than 90 seconds have passed since a new pairing. |
| `applied` | The browser verified configuration for the selected mode on the current apply revision, reported recently, and the lease remains valid. |
| `cleared` | The browser confirmed the current clear revision and reported recently. |
| `unsupported_mode` | The selected action is unavailable in the paired browser. Show any pending or failed cleanup separately from the capability state. |
| `permission_needed` | The browser reported `permission_missing` for the current revision. Direct the user to the browser to approve. |
| `consent_required` | The selected close-tab policy lacks current consent. Show its setup warning before enabling it. |
| `stopped` | The paired browser reported `user_stopped` for the active policy occurrence. |
| `unavailable` | The browser never responded, last contact is over 90 seconds old, or the lease expired. Browser rule state is unconfirmed. |
| `error` | The paired browser reported a failed update or verification. Show the bounded reason. |

`bridge.error` carries a bounded `code`: `invalid_payload`, `auth_required`, `pairing_required`, `policy_denied`, `unsupported_version`, `stale_revision`, `rate_limited` or `temporarily_unavailable`. Suggested HTTP statuses are 400 for malformed data, 401 for expired authentication, 403 for lost policy access, 404 for a missing or revoked pair, 409 for version or revision conflicts, 429 for rate limits, and 503 for relay downtime. Do not expose details about a different account or installation. A relay failure or browser denial leaves the study timer usable.

## Reconnect and recovery

- The extension reads a full snapshot on browser startup, worker wake, reauthorization, and reconnect. While connected, use a browser-supported alarm at a target interval of 30 seconds. Network errors use jittered backoff capped at two minutes and respect a server `Retry-After`. A new browser report is required to restore confirmed status after a disconnection.
- Each apply lease lasts at most 90 seconds and ends early at the next policy boundary, scheduled exception change or known session end. After 60 seconds, an authenticated read may atomically renew the lease while the policy remains eligible. At a boundary, recompute desired state before serving a snapshot. A renewal gets a new revision, so a prior acknowledgement cannot confirm it. Reads before the renewal window return the same revision and lease. An outcome for an older revision cannot confirm a newer one. A duplicate successful update to the same revision is idempotent and a replayed successful acknowledgement is a no-op. A denial or failure invalidates prior success for that revision and takes precedence over any later success for that same revision. Recovery after a denial or failure requires a fresh revision and fresh read-back.
- Serialize browser changes for each pair. Keep the last processed revision and lease deadline in trusted extension storage. Ignore older revisions and discard pending work on a pairing change. Validate time using the relay's issuance time as a reference and reject an already expired lease. If the worker wakes after expiry or with a clock or storage inconsistency, clear owned rules before reading or applying the latest snapshot.
- Use a dedicated rule set isolated from the legacy Focus Shield and all other extension features. The browser must also clear bridge-owned rules, warnings and pending tab actions on local disconnect, release, identity change and lease expiry, with a cleanup check on startup. The user must be able to clear the rules in the browser even when the relay is unreachable. Prefer rules that clear on browser exit. A suspended worker or sleeping device can delay cleanup, so the UI must stop reporting confirmed enforcement at lease expiry. Do not ship this bridge on a browser where expired rules can persist without a reliable cleanup path.
- On reconnect, apply only the latest authoritative snapshot. A pause, finish, sign-out or local stop during disconnection must never be undone by reapplying an older revision. On a lost acknowledgement, the relay leaves status pending and accepts a repeated acknowledgement after local read-back. A read-back acknowledgement can also report that previously verified rules are missing. On rule API failure, show the failure and retry reconciliation on a subsequent snapshot. Avoid blind retries of session mutations.

## Acceptance cases for the separate implementation

Verify with synthetic accounts, domains and sessions in a supported browser profile.

- A running session produces an applied acknowledgement only after browser rule read-back. With no always-on policy active, pause clears, resume reapplies under a newer revision, and finish clears. Desktop displays each result from the current revision.
- In warn mode, a matching page loads and a warning appears. In block mode, the same top-level navigation is prevented and existing tabs stay open. Switching modes requires a fresh acknowledgement and removes the previous mode.
- Select close-tab with a synthetic policy and verify the setup warning about unsaved work appears before opt-in. Dismiss setup and confirm no automatic close occurs. Enable the policy and verify an individually matching tab closes automatically without a per-tab prompt while an allowlisted tab and the last tab in any window stay open. Verify expansion of the policy requires renewed consent and permission loss suspends closing. Pause and temporarily allow a matching site, then verify pending actions are cancelled and both controls work offline. Check that the configuration acknowledgement contains no tab activity.
- Allow an exact hostname and a subdomain, expire a temporary exception, and verify allows win over matching targets in all modes. If the browser cannot represent an exception, verify it clears the bridge behavior and reports failure.
- Test both continuous and recurring always-on configurations, including overnight and DST boundaries, with no running study session. Verify overlapping session policies retain both policies' allows and that finishing the session restores the scheduled policy. A restart or delayed message cannot re-open an expired window.
- Pair with profiles supporting different capabilities. Unsupported warn, block and close-tab modes produce distinct requested-mode context and no confirmed mode. Permission denial produces the permission state and no fallback mode. Verify mode status comes from the latest revision.
- A browser that is absent, stale, offline or lacking permission does not prevent a session from running. The UI shows the appropriate pending, unavailable or permission state and recovers only after a fresh response.
- Cross-account pairing, expired requests, replayed approvals and an unapproved extension origin are rejected. Sign-out, profile change and unpairing clear bridge rules and reject prior pair messages.
- A worker restart, lost acknowledgement, duplicate snapshot and delayed message from a prior revision converge on the latest snapshot. Test expired rules across browser sleep and restart. Verify local stop remains in force when an apply lease is renewed within the same occurrence.
- Simulated permission loss, storage failure, rule API failure and read-back mismatch never yield an applied acknowledgement. Removing bridge rules leaves existing legacy rules intact. Inspect synthetic relay traffic and diagnostics for forbidden fields.
