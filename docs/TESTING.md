# Testing PagerDuty Responder Fallback

When someone adds an escalation policy to a PagerDuty incident as a **responder**, and nobody on that policy accepts before
it runs out, ServiceNow automatically adds a second escalation policy (the **fallback**, for example a leadership escalation)
as a responder.

This guide sets up one fallback rule and tests it.

## Before you start

- The **PagerDuty Responder Fallback** update set is installed.
- You have the `x_pd_integration.admin` role.
- Your incidents are already flowing between PagerDuty and ServiceNow, and each one is linked: the ServiceNow incident shows its
  PagerDuty incident.
- The ServiceNow group whose escalation policy gets added as a responder (the **primary group**) has the **PagerDuty default
  escalation** field filled in on its group record.

## 1. Create the fallback escalation policy in PagerDuty

1. In PagerDuty, go to **People > Escalation Policies** and click **New Escalation Policy**.
2. Add the people who should get the fallback request, for example your leadership.
3. Save it.
4. Copy its ID: the part of the page address after `/escalation_policies/`. It looks like `PABC123`.

## 2. (Optional) Create a ServiceNow group for it

Skip this step if you want to use the policy ID directly.

1. In ServiceNow, open **User Administration > Groups**. Open an existing group or click **New**.
2. Paste the policy ID from step 1 into **PagerDuty default escalation**.
3. Save the group.

Don't use **Provision Group into PagerDuty** for this group: that creates new objects in PagerDuty. Pasting the ID is
enough.

## 3. Create the fallback rule

1. In the navigator, go to **PagerDuty > Responder Fallback Rules** and click **New**.
2. **Primary group**: choose the group whose escalation policy gets added as a responder.
3. Fill in **one** of these (not both):
   - **Fallback group**: the group from step 2.
   - **Fallback PagerDuty escalation policy ID**: the policy ID from step 1.
4. Leave **Active** checked. Optionally add a **Description**.
5. Click **Submit**.

The rule won't save if:

- both fallback fields are filled in, or neither is;
- the primary group, or the fallback group, has no **PagerDuty default escalation**;
- the fallback is the primary group's own escalation policy.

Each primary group can have only one rule.

## 4. Test it

**Testing pages real people.** Warn everyone on both escalation policies before you start.

1. Open a PagerDuty incident that is linked to a ServiceNow incident, or create one.
2. In PagerDuty, click **Add Responders** and choose the **primary group's escalation policy**. Add a message and send.
3. Don't accept the request. Let it escalate through every level until the policy runs out.
4. Wait about **2 more minutes**.

The wait depends on the escalation policy: the time from the request until it runs out is the sum of the level delays ×
(number of repeats + 1). For example, two levels of 30 minutes with 2 repeats takes 3 hours. To test quickly, temporarily
use a primary group whose policy has short levels and no repeats.

## 5. Check the results

| Where | What you should see |
|---|---|
| ServiceNow incident, **Work notes** | `[PagerDuty Responder Fallback] Nobody accepted the responder request to <policy>: requested fallback escalation policy <ID> (rule: <primary group>).` |
| PagerDuty incident | A new responder request to the fallback policy. Its message starts with `[PD responder fallback ...]`. |
| **PagerDuty > Responder Fallback Checks** | One record for your request, with **State** `requested` and the reason in **Result**. |

The check record is created as soon as the request arrives in ServiceNow. Its **State** is `scheduled` until the
**Check due** time.

### Other results you may see

The **Result** field says why no fallback was requested:

| State | Result says | Meaning |
|---|---|---|
| `skipped` | someone accepted the request | It worked: someone accepted, so no fallback was needed. |
| `skipped` | the PagerDuty incident is resolved | The incident was resolved before the policy ran out. |
| `skipped` | ...already has a request in progress or accepted | The fallback policy is already a responder on this incident. |
| `skipped` | ...already has 3 fallback requests | The limit per incident was reached. This prevents loops between rules. |
| `failed` | the error from PagerDuty | The request to PagerDuty failed. The incident also gets a work note. |

No check record at all usually means one of these:

- the primary group has no rule, or its rule is inactive;
- the policy you added isn't the primary group's **PagerDuty default escalation**;
- the PagerDuty incident wasn't linked to a ServiceNow incident when the request was made.

## Settings

These are system properties. You normally don't need to change them.

| Property | Default | What it does |
|---|---|---|
| `x_pd_integration.responder_fallback.enabled` | `true` | Set to `false` to stop requesting fallbacks. Checks still run and record what they would have done. |
| `x_pd_integration.responder_fallback.requester` | blank | The PagerDuty user ID shown as the requester. If blank, the PagerDuty app's default user is used. |
| `x_pd_integration.responder_fallback.max_per_incident` | `3` | The most fallback requests per PagerDuty incident. |
| `x_pd_integration.responder_fallback.buffer_seconds` | `120` | How long after the policy should have run out to check. |
