# PagerDuty Responder Fallback

When a PagerDuty **responder request** to an escalation policy runs out with nobody accepting, request the **fallback**
configured for that policy's ServiceNow group: another group's escalation policy, or a raw PagerDuty escalation policy ID.

An Update Set in the PagerDuty app's scope (`x_pd_integration`) that overlays the stock integration (tested against 8.4.2).
It adds new records only and changes nothing in the app. Calls to PagerDuty go through the app's `PagerDuty_REST`, so they use
whatever authentication the app is configured with.

## Why it works this way (measured on a PDI, Dec 2026)

- PagerDuty sends **no webhook** when a responder request runs out, and keeps every paged user `pending` afterwards, in
  `GET /incidents/{id}` too. The only signal is a log entry: type `responder_request_for_escalation_policy_log_entry`,
  `action: "exhausted"` (also `created` and `escalated`). It only appears with `is_overview=false`.
- It runs out exactly at `created` + the sum of the levels' delays × (`num_loops` + 1).
- The stock app writes one `x_pd_integration_pagerduty_response_requests` row per **(incident, policy, user)**. A user paged by
  escalation gets a webhook with `message: null` (blank message). A **repeat** request to the same policy updates nothing
  (the import row is coalesced onto the existing row and marked `ignored`), so that table cannot tell new requests apart.
- Every responder webhook does insert a new `x_pd_integration_pagerduty_response_requests_import` row. That is the trigger.
  The app's tables don't allow business rules from other scopes, which is why this lives in the app's scope.

## How it works

```mermaid
sequenceDiagram
  participant PD as PagerDuty
  participant IMP as response request import
  participant BR as BR: Schedule Check (async)
  participant CHK as Fallback Check record
  participant SA as Script Action: Due
  PD->>IMP: incident.responder.added (one row per paged user)
  IMP->>BR: insert
  BR->>PD: GET log entries: is there a "created" entry for this policy near this row?
  BR->>PD: GET escalation policy (levels, loops)
  BR->>CHK: insert (unique per request), state scheduled
  BR->>SA: eventQueueScheduled at created + policy time + buffer
  SA->>PD: GET incident, GET log entries
  alt "exhausted" for this request, nobody joined
    SA->>PD: POST responder_requests (fallback policy)
    SA->>CHK: requested, work note on the incident
  else not run out yet
    SA->>SA: check again in 5 min (3 checks at most)
  else accepted / resolved / capped / ...
    SA->>CHK: skipped, with the reason
  end
```

- **Rows for users paged by escalation** have no `created` entry near them, so they schedule nothing. Several first-level rows
  of the same request share one `created` entry, and the check table's unique `request_log_entry` keeps one check.
- **Once per request:** fallback requests start their message with `[PD responder fallback <request log entry id>]`.
  PagerDuty copies the message into the `created` log entry, which is how the check knows a fallback was already made.
- **No loops:** at most `max_per_incident` fallback requests per PagerDuty incident (counted by that marker), so rules like
  A → B → A stop.
- Skipped: disabled, rule inactive or without a fallback, fallback = requested policy or the incident's own policy, incident
  resolved, someone accepted, the fallback policy already has a request paging. An acknowledged incident still gets the
  fallback (the requester wanted more people).
- Decisions live in `lib/fallback.js` (pure, unit-tested against real log data in `test/fixtures/`) and are synced into
  the `PagerDutyResponderFallbackLogic` Script Include.

## Configuration

**PagerDuty > Responder Fallback Rules** (`x_pd_integration_responder_fallback`, admin):

| Field | |
|---|---|
| Primary group | Unique. Its `PagerDuty Escalation` is the policy watched. |
| Fallback group | Request this group's PagerDuty escalation policy. |
| Fallback PagerDuty escalation policy ID | Used instead of a fallback group (exactly one of the two). |
| Active, Description | |

Saving checks: exactly one fallback, both groups linked to a PagerDuty escalation policy, the ID looks like one, and the
fallback isn't the primary's own policy.

**PagerDuty > Responder Fallback Checks** (`x_pd_integration_responder_fallback_check`): one record per watched request, with its
due time, state (`scheduled`, `requested`, `skipped`, `failed`), attempts and result.

| Property | Default | |
|---|---|---|
| `x_pd_integration.responder_fallback.enabled` | `true` | `false`: checks still run and record why they skipped, but request nothing. |
| `x_pd_integration.responder_fallback.requester` | blank | PD user id shown as requester. Blank: `x_pd_integration.default_user`. |
| `x_pd_integration.responder_fallback.max_per_incident` | `3` | Most fallback requests per PagerDuty incident. |
| `x_pd_integration.responder_fallback.buffer_seconds` | `120` | Seconds after a request should have run out before checking. |

## Build and install

```
npm install
npm test                 # unit tests for lib/fallback.js
node scripts/gen-records.js   # regenerate the yaml records under src/ from the spec in that script
npm run package          # lib/fallback.js -> src/, then src/ -> update_set/PagerDuty Responder Fallback v<version>.xml
node local/install.js    # upload, preview, and commit on the PDI in .env (local/ is not committed)
node local/status.js --since="2026-12-07 04:00:00"   # checks, import rows, queued events, log lines on the PDI
```

The packager (`lib/packager.js`, `docs/PACKAGER.md`) is the same as pd-ep-overlay's. Bump `version` in `src/defaults.yaml` and
the name in `src/sys_remote_update_set.yaml` for each release.

## Matching a request to its "exhausted" entry

The `exhausted` entry names the policy, not the request, and PagerDuty does allow a second request to a policy while the first is
still paging. Each check stores the policy's run-out time in minutes (`policy_minutes`, taken when the request is made). An
`exhausted` entry belongs to the request whose `created` + run-out time is nearest to it, within 90 s. Measured run-outs land
within a second of that. At check time the whole incident log is read (from the incident's start), so the per-incident cap and
the "fallback already paging" test see fallbacks made before the checked request.

## Tested on the PDI (scenarios in `local/scenario.js`, scaffolding from `local/test-setup.js`)

| Scenario | Result |
|---|---|
| single request runs out | fallback requested ~2 min after `exhausted` (buffer), work note |
| accepted at level 1 | PD stops paging (no `escalated`, no `exhausted`); check skipped: someone accepted |
| two users at level 1 (`multi-l1`) | two import rows in the same second, one check, one fallback |
| overlapping requests to one policy (`overlap-same-ep`) | each check matched its own `exhausted`; first requested F, second skipped (F already paging) |
| loop A → F → A (`loop-cap`, cap 2) | A → F, F → A, then skipped at the cap |
| invalid rule (both fallbacks set) | refused by the validation rule |

## Known limits

- **Accept detection uses PagerDuty's per-user state.** `joined` is per user on the incident, not per request: one accept marks
  that user `joined` on every request on the incident, including old ones. A check only looks at it when its request has no
  `exhausted` entry, so a request that ran out always gets its fallback; the worst case is a not-yet-run-out request skipped
  instead of retried. (pd-ep-renotify is meant to set re-paged users back to `pending`.)
- The check is scheduled from the policy's length **when the request is made**; if the policy is edited meanwhile, the
  retries (3 checks, 5 minutes apart) absorb small changes, and an `exhausted` entry more than 90 s off is not matched.
- If the ServiceNow incident isn't linked yet when the webhook arrives (`incident` empty on the import row), nothing is scheduled.
- Accept/decline webhooks (`incident.responder.replied`) also insert import rows; they find the existing check or no recent
  `created` entry and do nothing.
- A failed request to PagerDuty is not retried; the check is marked `failed` and the incident gets a work note.
- Backing out the update set drops both tables, rules included. Export the rules first.
