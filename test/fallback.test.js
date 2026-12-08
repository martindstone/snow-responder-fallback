const assert = require('assert');
const L = require('../lib/fallback');

// Real data from the PDI test incident Q1IIJD6EV7TLBI (INC0010001): two requests to "exhaustion test ep" (PYG5NYO),
// both ran out. Times (UTC, 2026-12-07): created 03:11:39, escalated 03:16:40, exhausted 03:26:40,
// created 03:32:49, escalated 03:37:49, exhausted 03:47:49.
const LOG = require('./fixtures/log_entries.json');
const INCIDENT = require('./fixtures/incident.json');
const POLICY = require('./fixtures/policy.json');
const EP = 'PYG5NYO';
const FALLBACK = 'PFALLBK';
const at = (hms) => Date.parse(`2026-12-07T${hms}Z`);
const byId = (id) => LOG.find((e) => e.id === id);
const FIRST = byId('R8J9BPOSBYFH5CHWN96R9XCLPH');
const SECOND = byId('R15CBAVNXAG2Q0RP88CZUCE9EV');
const clone = (x) => JSON.parse(JSON.stringify(x));

function created(id, hms, epId, message) {
  return { id, type: 'responder_request_for_escalation_policy_log_entry', action: 'created', created_at: `2026-12-07T${hms}Z`, message: message || '', escalation_policy: { id: epId } };
}
function exhausted(id, hms, epId) {
  return { id, type: 'responder_request_for_escalation_policy_log_entry', action: 'exhausted', created_at: `2026-12-07T${hms}Z`, message: '', escalation_policy: { id: epId } };
}

describe('policyMinutes', () => {
  it('sums delays once per pass', () => {
    assert.strictEqual(L.policyMinutes(POLICY), 15);
    assert.strictEqual(L.policyMinutes({ num_loops: 2, escalation_rules: [{ escalation_delay_in_minutes: 5 }, { escalation_delay_in_minutes: 10 }] }), 45);
  });
  it('is null when it cannot be told', () => {
    assert.strictEqual(L.policyMinutes(null), null);
    assert.strictEqual(L.policyMinutes({ escalation_rules: [] }), null);
    assert.strictEqual(L.policyMinutes({ escalation_rules: [{ escalation_delay_in_minutes: 0 }] }), null);
  });
});

describe('findCreatedEntry', () => {
  it('finds the request a first-level row belongs to (webhook stored 1-2 s after the request)', () => {
    assert.strictEqual(L.findCreatedEntry(LOG, EP, at('03:11:40')).id, FIRST.id);
    assert.strictEqual(L.findCreatedEntry(LOG, EP, at('03:32:50')).id, SECOND.id);
  });
  it('tolerates a webhook that arrives minutes late', () => {
    assert.strictEqual(L.findCreatedEntry(LOG, EP, at('03:42:00')).id, SECOND.id);
  });
  it('finds nothing for a row of a user paged by escalation long after the request', () => {
    assert.strictEqual(L.findCreatedEntry(LOG, EP, at('03:59:00')), null);
  });
  it('ignores other policies', () => {
    assert.strictEqual(L.findCreatedEntry(LOG, 'POTHER', at('03:11:40')), null);
  });
  it('tolerates the instance clock being a little behind PagerDuty', () => {
    assert.strictEqual(L.findCreatedEntry(LOG, EP, at('03:11:10')).id, FIRST.id);
  });
});

describe('findExhausted', () => {
  it('matches each request with its own exhausted entry', () => {
    assert.strictEqual(L.findExhausted(LOG, EP, FIRST).id, 'R6LL50G1DGQUEIZIFSNQE8AG3G');
    assert.strictEqual(L.findExhausted(LOG, EP, SECOND).id, 'R4YBMYRR04CFBFUROZ304ARHL4');
  });
  it('does not take a later request\'s exhausted entry for an earlier request that has not run out', () => {
    const log = LOG.filter((e) => e.id !== 'R6LL50G1DGQUEIZIFSNQE8AG3G');
    assert.strictEqual(L.findExhausted(log, EP, FIRST), null);
  });
  it('is null while the request is still paging', () => {
    const log = LOG.filter((e) => e.id !== 'R4YBMYRR04CFBFUROZ304ARHL4');
    assert.strictEqual(L.findExhausted(log, EP, SECOND), null);
  });
});

describe('findExhausted by expected run-out time', () => {
  // Policy runs out 2 minutes after a request. A1 at 05:00:00, A2 at 05:00:40 (overlapping).
  const A1 = created('A1', '05:00:00', 'PA');
  const A2 = created('A2', '05:00:40', 'PA');
  const E1 = exhausted('E1', '05:02:00', 'PA');
  const E2 = exhausted('E2', '05:02:40', 'PA');

  it('matches the real requests by time (15-minute policy)', () => {
    assert.strictEqual(L.findExhausted(LOG, EP, FIRST, 15).id, 'R6LL50G1DGQUEIZIFSNQE8AG3G');
    assert.strictEqual(L.findExhausted(LOG, EP, SECOND, 15).id, 'R4YBMYRR04CFBFUROZ304ARHL4');
  });
  it('keeps overlapping requests to the same policy apart', () => {
    const log = [A1, A2, E1, E2];
    assert.strictEqual(L.findExhausted(log, 'PA', A1, 2).id, 'E1');
    assert.strictEqual(L.findExhausted(log, 'PA', A2, 2).id, 'E2');
  });
  it('does not credit the other request\'s run-out when only one ran out', () => {
    assert.strictEqual(L.findExhausted([A1, A2, E2], 'PA', A1, 2), null); // A1 was accepted
    assert.strictEqual(L.findExhausted([A1, A2, E2], 'PA', A2, 2).id, 'E2');
    assert.strictEqual(L.findExhausted([A1, A2, E1], 'PA', A2, 2), null); // A2 was accepted
    assert.strictEqual(L.findExhausted([A1, A2, E1], 'PA', A1, 2).id, 'E1');
  });
  it('the order-based match gets overlap wrong (why the time match exists)', () => {
    assert.strictEqual(L.findExhausted([A1, A2, E1, E2], 'PA', A1), null);
    assert.strictEqual(L.findExhausted([A1, A2, E1, E2], 'PA', A2).id, 'E1');
  });
  it('ignores an exhausted entry far from the expected time (policy edited, or not this request)', () => {
    assert.strictEqual(L.findExhausted([A1, exhausted('EX', '05:06:00', 'PA')], 'PA', A1, 2), null);
  });
  it('tolerates a few seconds of jitter', () => {
    assert.strictEqual(L.findExhausted([A1, exhausted('EJ', '05:02:03', 'PA')], 'PA', A1, 2).id, 'EJ');
  });
});

describe('logSinceMs', () => {
  it('reads from just before the incident started', () => {
    assert.strictEqual(L.logSinceMs({ created_at: '2026-12-07T03:11:07Z' }), at('03:10:07'));
  });
  it('is null without a start time', () => assert.strictEqual(L.logSinceMs({}), null));
});

describe('requestAccepted', () => {
  it('is false when everyone is still "pending" (PagerDuty keeps that after the request runs out)', () => {
    assert.strictEqual(L.requestAccepted(INCIDENT, EP, FIRST.created_at), false);
  });
  it('is true when someone from that request joined', () => {
    const inc = clone(INCIDENT);
    inc.responder_requests[0].responder_request_targets[0].responder_request_target.incidents_responders[0].state = 'joined';
    assert.strictEqual(L.requestAccepted(inc, EP, FIRST.created_at), true);
  });
  it('does not credit a different request to the same policy', () => {
    const inc = clone(INCIDENT);
    inc.responder_requests[0].responder_request_targets[0].responder_request_target.incidents_responders[0].state = 'joined';
    const other = inc.responder_requests.find((r) => r.requested_at.startsWith('2026-12-07T03:32'));
    assert.ok(other, 'fixture has the second request');
    assert.strictEqual(L.requestAccepted(inc, EP, SECOND.created_at), inc.responder_requests.indexOf(other) === 0);
  });
});

describe('fallback markers', () => {
  it('builds a message that starts with the marker and fits in 1000 characters', () => {
    const m = L.requestMessage('RABC', 'DBA primary', 'INC0010001 SnowStart test incident');
    assert.ok(m.startsWith('[PD responder fallback RABC] '));
    assert.ok(L.requestMessage('RABC', 'x'.repeat(2000), '').length <= 1000);
  });
  it('counts and recognizes earlier fallback requests', () => {
    const log = LOG.concat([created('RFB1', '03:48:30', FALLBACK, L.requestMessage(SECOND.id, 'exhaustion test ep', ''))]);
    assert.strictEqual(L.countFallbackRequests(LOG), 0);
    assert.strictEqual(L.countFallbackRequests(log), 1);
    assert.strictEqual(L.alreadyFellBack(log, SECOND.id), true);
    assert.strictEqual(L.alreadyFellBack(log, FIRST.id), false);
  });
});

describe('hasRequestInFlight', () => {
  it('is false for a policy never requested', () => assert.strictEqual(L.hasRequestInFlight(LOG, FALLBACK, INCIDENT), false));
  it('is false when its last request ran out', () => assert.strictEqual(L.hasRequestInFlight(LOG, EP, INCIDENT), false));
  it('is true while its last request is paging', () => {
    assert.strictEqual(L.hasRequestInFlight(LOG.concat([created('RX', '03:50:00', FALLBACK)]), FALLBACK, INCIDENT), true);
  });
});

describe('dueMs', () => {
  it('is created + policy minutes + buffer', () => {
    assert.strictEqual(L.dueMs(FIRST, POLICY, 120), at('03:28:39'));
  });
  it('is null when the policy length is unknown', () => assert.strictEqual(L.dueMs(FIRST, { escalation_rules: [] }, 120), null));
});

describe('decide', () => {
  const base = () => ({
    enabled: true, primaryPolicyId: EP, fallbackPolicyId: FALLBACK, requestEntry: SECOND, logEntries: LOG,
    pdIncident: clone(INCIDENT), maxPerIncident: 3, attempt: 1, maxAttempts: 3
  });
  const act = (patch) => L.decide(Object.assign(base(), patch));

  it('requests the fallback when the request ran out (real data)', () => {
    assert.strictEqual(act({}).action, 'request');
    assert.strictEqual(act({ requestEntry: FIRST }).action, 'request');
    assert.strictEqual(act({ runMinutes: 15 }).action, 'request');
    assert.strictEqual(act({ requestEntry: FIRST, runMinutes: 15 }).action, 'request');
  });
  it('retries an overlapping request whose own run-out has not come yet', () => {
    const log = [created('A1', '05:00:00', EP), created('A2', '05:00:40', EP), exhausted('E1', '05:02:00', EP)];
    const d = act({ logEntries: log, requestEntry: log[1], runMinutes: 2 });
    assert.strictEqual(d.action, 'retry');
  });
  it('counts fallbacks made before the checked request (the whole log is passed in)', () => {
    const earlier = [
      created('RFB1', '02:00:00', 'PA', L.requestMessage('R1', '', '')),
      created('RFB2', '02:10:00', 'PB', L.requestMessage('R2', '', ''))
    ];
    assert.ok(act({ logEntries: earlier.concat(LOG), maxPerIncident: 2 }).reason.includes('already has 2 fallback requests'));
  });
  it('skips when disabled, without a fallback, or when the fallback is the requested policy', () => {
    assert.strictEqual(act({ enabled: false }).action, 'skip');
    assert.strictEqual(act({ fallbackPolicyId: '' }).action, 'skip');
    assert.strictEqual(act({ fallbackPolicyId: EP }).action, 'skip');
  });
  it('skips a resolved or unreadable incident', () => {
    const inc = clone(INCIDENT); inc.status = 'resolved';
    assert.strictEqual(act({ pdIncident: inc }).action, 'skip');
    assert.strictEqual(act({ pdIncident: null }).action, 'skip');
  });
  it('still requests for an acknowledged incident: the requester wanted more people', () => {
    const inc = clone(INCIDENT); inc.status = 'acknowledged';
    assert.strictEqual(act({ pdIncident: inc }).action, 'request');
  });
  it('retries, then gives up, while the request has not run out', () => {
    const log = LOG.filter((e) => e.id !== 'R4YBMYRR04CFBFUROZ304ARHL4');
    assert.strictEqual(act({ logEntries: log }).action, 'retry');
    assert.strictEqual(act({ logEntries: log, attempt: 3 }).action, 'skip');
  });
  it('skips when someone accepted', () => {
    const log = LOG.filter((e) => e.id !== 'R4YBMYRR04CFBFUROZ304ARHL4');
    const inc = clone(INCIDENT);
    for (const r of inc.responder_requests) if (r.requested_at.startsWith('2026-12-07T03:32')) r.responder_request_targets[0].responder_request_target.incidents_responders[0].state = 'joined';
    const d = act({ logEntries: log, pdIncident: inc });
    assert.deepStrictEqual(d, { action: 'skip', reason: 'someone accepted the request' });
  });
  it('requests once per request', () => {
    const log = LOG.concat([created('RFB1', '03:48:30', FALLBACK, L.requestMessage(SECOND.id, '', ''))]);
    assert.strictEqual(act({ logEntries: log }).reason, 'a fallback for this request was already requested');
  });
  it('stops at the per-incident cap, so A -> B -> A mappings cannot loop forever', () => {
    const log = LOG.concat([
      created('RFB1', '03:00:00', 'PA', L.requestMessage('R1', '', '')), exhausted('RFE1', '03:01:00', 'PA'),
      created('RFB2', '03:02:00', 'PB', L.requestMessage('R2', '', '')), exhausted('RFE2', '03:03:00', 'PB'),
      created('RFB3', '03:04:00', 'PA', L.requestMessage('R3', '', '')), exhausted('RFE3', '03:05:00', 'PA')
    ]);
    assert.ok(act({ logEntries: log }).reason.includes('already has 3 fallback requests'));
    assert.strictEqual(act({ logEntries: log, maxPerIncident: 4 }).action, 'request');
  });
  it('skips when the fallback is the incident\'s own policy or is already paging', () => {
    const inc = clone(INCIDENT); inc.escalation_policy.id = FALLBACK;
    assert.strictEqual(act({ pdIncident: inc }).action, 'skip');
    assert.strictEqual(act({ logEntries: LOG.concat([created('RX', '03:40:00', FALLBACK)]) }).action, 'skip');
  });
});

describe('responderRequestBody', () => {
  it('targets the fallback policy', () => {
    assert.deepStrictEqual(L.responderRequestBody('PF', 'PU', 'm'), {
      requester_id: 'PU', message: 'm',
      responder_request_targets: [{ responder_request_target: { id: 'PF', type: 'escalation_policy_reference' } }]
    });
  });
});
