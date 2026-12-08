// Pure decision logic for the responder fallback: no Glide APIs, so it runs under mocha.
// scripts/sync-to-src.js copies it into src/ as the PagerDutyResponderFallbackLogic Script Include.
// ES5 only: it runs in the platform's script engine.
var FallbackLogic = (function () {
  'use strict';

  var RR_TYPE = 'responder_request_for_escalation_policy_log_entry';
  // Every responder request this feature makes starts its message with MARKER_PREFIX + <id of the request it backs up> + ']'.
  // PagerDuty copies the message into the request's "created" log entry, which is how earlier fallbacks are recognized.
  var MARKER_PREFIX = '[PD responder fallback ';
  // Responder request webhooks can reach ServiceNow minutes after the request was made.
  var CREATED_LOOKBACK_MS = 15 * 60 * 1000;
  // Clock differences between PagerDuty and the instance.
  var CLOCK_SLACK_MS = 60 * 1000;
  // A request runs out at created + the policy's run-out time; measured to the second, so this only absorbs jitter.
  var EXHAUSTED_TOLERANCE_MS = 90 * 1000;

  function isRealPdIncidentId(id) {
    return !!id && String(id).indexOf('---') !== 0;
  }

  function ms(iso) {
    var t = Date.parse(String(iso || ''));
    return isNaN(t) ? null : t;
  }

  // Minutes until a responder request to this policy has paged every level the maximum number of times: the sum of the
  // rules' delays, once per pass (the first pass plus num_loops repeats). Measured: created + 5 + 10 for a two-level policy
  // with no repeats ran out to the second. null when it cannot be told.
  function policyMinutes(policy) {
    if (!policy || !policy.escalation_rules || !policy.escalation_rules.length) return null;
    var perPass = 0;
    for (var i = 0; i < policy.escalation_rules.length; i++) {
      var delay = Number(policy.escalation_rules[i].escalation_delay_in_minutes);
      if (!(delay > 0)) return null;
      perPass += delay;
    }
    var loops = Number(policy.num_loops) > 0 ? Number(policy.num_loops) : 0;
    return perPass * (loops + 1);
  }

  function rrEntries(logEntries, epId, action) {
    var out = [];
    for (var i = 0; i < (logEntries || []).length; i++) {
      var e = logEntries[i];
      if (e.type !== RR_TYPE || e.action !== action) continue;
      if (epId && !(e.escalation_policy && e.escalation_policy.id === epId)) continue;
      var t = ms(e.created_at);
      if (t !== null) out.push({ entry: e, at: t });
    }
    out.sort(function (a, b) { return a.at - b.at; });
    return out;
  }

  /**
   * The request a response request import row belongs to, if the row is for a new request.
   * Rows also arrive for users paged later by the same request (its "escalated" entries); those have no "created" entry
   * near them, or share one with an earlier row (the check table's unique key then drops them).
   * @param {Array} logEntries the PD incident's log entries (is_overview=false)
   * @param {string} epId the row's pd_group_id
   * @param {number} rowMs when the row was created, epoch ms
   * @returns {Object|null} the "created" log entry
   */
  function findCreatedEntry(logEntries, epId, rowMs) {
    var created = rrEntries(logEntries, epId, 'created');
    var best = null;
    for (var i = 0; i < created.length; i++) {
      var at = created[i].at;
      if (at <= rowMs + CLOCK_SLACK_MS && at >= rowMs - CREATED_LOOKBACK_MS) best = created[i].entry;
    }
    return best;
  }

  /**
   * The "exhausted" entry of one request. The entry names the policy but not the request, so with runMinutes (how long
   * the policy takes to run out) every exhausted entry belongs to the request whose expected run-out time
   * (created + runMinutes) is nearest to it, within EXHAUSTED_TOLERANCE_MS. That keeps overlapping requests to the same
   * policy apart. Without runMinutes: the first exhausted entry after the request and before the next request.
   * @param {Array} logEntries the PD incident's log entries
   * @param {string} epId the requested policy
   * @param {Object} requestEntry the request's "created" log entry
   * @param {number} [runMinutes] the policy's run-out time when the request was made
   */
  function findExhausted(logEntries, epId, requestEntry, runMinutes) {
    if (Number(runMinutes) > 0) return findExhaustedByTime(logEntries, epId, requestEntry, Number(runMinutes) * 60 * 1000);
    var createdAt = ms(requestEntry.created_at);
    var nextCreated = null;
    var created = rrEntries(logEntries, epId, 'created');
    for (var i = 0; i < created.length; i++) {
      if (created[i].at > createdAt && created[i].entry.id !== requestEntry.id) { nextCreated = created[i].at; break; }
    }
    var exhausted = rrEntries(logEntries, epId, 'exhausted');
    for (var j = 0; j < exhausted.length; j++) {
      var at = exhausted[j].at;
      if (at >= createdAt && (nextCreated === null || at <= nextCreated)) return exhausted[j].entry;
    }
    return null;
  }

  function findExhaustedByTime(logEntries, epId, requestEntry, runMs) {
    var created = rrEntries(logEntries, epId, 'created');
    var mine = ms(requestEntry.created_at) + runMs;
    var exhausted = rrEntries(logEntries, epId, 'exhausted');
    var best = null;
    var bestGap = null;
    for (var i = 0; i < exhausted.length; i++) {
      var at = exhausted[i].at;
      var gap = Math.abs(at - mine);
      if (gap > EXHAUSTED_TOLERANCE_MS) continue;
      // Another request's expected run-out time is nearer: the entry is that request's.
      var taken = false;
      for (var j = 0; j < created.length; j++) {
        if (created[j].entry.id === requestEntry.id) continue;
        if (Math.abs(at - (created[j].at + runMs)) < gap) { taken = true; break; }
      }
      if (!taken && (bestGap === null || gap < bestGap)) { best = exhausted[i].entry; bestGap = gap; }
    }
    return best;
  }

  // When to read the incident's log from at check time: from the incident's start, so the per-incident cap and the
  // "fallback already paging" test see everything, not just what happened after the checked request.
  function logSinceMs(pdIncident) {
    var created = ms(pdIncident && pdIncident.created_at);
    return created === null ? null : created - CLOCK_SLACK_MS;
  }

  function markerFor(requestEntryId) {
    return MARKER_PREFIX + requestEntryId + ']';
  }

  function isFallbackRequest(entry) {
    return String(entry.message || '').indexOf(MARKER_PREFIX) === 0;
  }

  function countFallbackRequests(logEntries) {
    var created = rrEntries(logEntries, null, 'created');
    var n = 0;
    for (var i = 0; i < created.length; i++) if (isFallbackRequest(created[i].entry)) n++;
    return n;
  }

  function alreadyFellBack(logEntries, requestEntryId) {
    var marker = markerFor(requestEntryId);
    var created = rrEntries(logEntries, null, 'created');
    for (var i = 0; i < created.length; i++) {
      if (String(created[i].entry.message || '').indexOf(marker) === 0) return true;
    }
    return false;
  }

  // A request to the policy is still paging: its latest "created" entry is later than its latest "exhausted" entry.
  // (An accepted request also counts: someone from that policy is already responding.)
  function hasRequestInFlight(logEntries, epId, pdIncident) {
    var created = rrEntries(logEntries, epId, 'created');
    if (!created.length) return false;
    var lastCreated = created[created.length - 1];
    var exhausted = rrEntries(logEntries, epId, 'exhausted');
    var lastExhausted = exhausted.length ? exhausted[exhausted.length - 1].at : null;
    if (lastExhausted === null || lastCreated.at > lastExhausted) return true;
    return requestAccepted(pdIncident, epId, lastCreated.entry.created_at);
  }

  /**
   * Whether anyone accepted the request to epId made at requestedAtIso. PagerDuty keeps everyone else "pending" even
   * after the request runs out, so only "joined" means anything.
   */
  function requestAccepted(pdIncident, epId, requestedAtIso) {
    var want = ms(requestedAtIso);
    var requests = (pdIncident && pdIncident.responder_requests) || [];
    for (var i = 0; i < requests.length; i++) {
      var at = ms(requests[i].requested_at);
      if (want !== null && at !== null && Math.abs(at - want) > CLOCK_SLACK_MS) continue;
      var targets = requests[i].responder_request_targets || [];
      for (var j = 0; j < targets.length; j++) {
        var t = targets[j].responder_request_target || targets[j];
        if (!t || t.id !== epId) continue;
        var people = t.incidents_responders || [];
        for (var k = 0; k < people.length; k++) if (people[k].state === 'joined') return true;
      }
    }
    return false;
  }

  // When to check: when the request should have run out, plus a buffer. null when the policy's length is unknown.
  function dueMs(requestEntry, policy, bufferSeconds) {
    var minutes = policyMinutes(policy);
    var created = ms(requestEntry && requestEntry.created_at);
    if (minutes === null || created === null) return null;
    return created + minutes * 60 * 1000 + Math.max(0, Number(bufferSeconds) || 0) * 1000;
  }

  /**
   * Decides what to do when a check is due.
   * @param {Object} s
   * @param {boolean} s.enabled            x_pd_integration.responder_fallback.enabled
   * @param {string}  s.primaryPolicyId    the policy that was requested
   * @param {string}  s.fallbackPolicyId   the policy to request if that request ran out ('' when the rule gives none)
   * @param {Object}  s.requestEntry       the request's "created" log entry
   * @param {Array}   s.logEntries         the PD incident's whole log (see logSinceMs)
   * @param {number}  [s.runMinutes]       the requested policy's run-out time when the request was made
   * @param {Object}  s.pdIncident         GET /incidents/{id} "incident" object
   * @param {number}  s.maxPerIncident     most fallback requests this feature makes on one PagerDuty incident
   * @param {number}  s.attempt            1 for the first check
   * @param {number}  s.maxAttempts        checks before giving up on a request that has not run out
   * @returns {{action: string, reason: string}} action: "request", "retry" (check again later) or "skip"
   */
  function decide(s) {
    if (!s.enabled) return skip('the responder fallback is disabled (x_pd_integration.responder_fallback.enabled)');
    if (!s.fallbackPolicyId) return skip('the fallback rule has no fallback escalation policy');
    if (s.fallbackPolicyId === s.primaryPolicyId) return skip('the fallback escalation policy is the policy that was requested');
    if (!s.pdIncident) return skip('the PagerDuty incident could not be read');
    if (s.pdIncident.status === 'resolved') return skip('the PagerDuty incident is resolved');
    if (alreadyFellBack(s.logEntries, s.requestEntry.id)) return skip('a fallback for this request was already requested');

    if (!findExhausted(s.logEntries, s.primaryPolicyId, s.requestEntry, s.runMinutes)) {
      if (requestAccepted(s.pdIncident, s.primaryPolicyId, s.requestEntry.created_at)) {
        return skip('someone accepted the request');
      }
      if (s.attempt < s.maxAttempts) return { action: 'retry', reason: 'the request has not run out yet' };
      return skip('the request had not run out after ' + s.attempt + ' checks');
    }

    if (countFallbackRequests(s.logEntries) >= s.maxPerIncident) {
      return skip('this PagerDuty incident already has ' + s.maxPerIncident + ' fallback requests (x_pd_integration.responder_fallback.max_per_incident)');
    }
    var ownEp = s.pdIncident.escalation_policy && s.pdIncident.escalation_policy.id;
    if (ownEp === s.fallbackPolicyId) return skip('the fallback escalation policy is the incident\'s own escalation policy');
    if (hasRequestInFlight(s.logEntries, s.fallbackPolicyId, s.pdIncident)) {
      return skip('the fallback escalation policy already has a request in progress or accepted');
    }
    return { action: 'request', reason: 'the request ran out with nobody accepting' };
  }

  function skip(reason) { return { action: 'skip', reason: reason }; }

  function requestMessage(requestEntryId, primaryPolicyName, incidentLabel) {
    var text = markerFor(requestEntryId) + ' Nobody from ' + (primaryPolicyName || 'the requested escalation policy') +
      ' accepted the responder request' + (incidentLabel ? ' for ' + incidentLabel : '') + '.';
    return text.substring(0, 1000);
  }

  function responderRequestBody(fallbackPolicyId, requesterId, message) {
    return {
      requester_id: requesterId,
      message: message,
      responder_request_targets: [{ responder_request_target: { id: fallbackPolicyId, type: 'escalation_policy_reference' } }]
    };
  }

  return {
    MARKER_PREFIX: MARKER_PREFIX,
    isRealPdIncidentId: isRealPdIncidentId,
    policyMinutes: policyMinutes,
    findCreatedEntry: findCreatedEntry,
    findExhausted: findExhausted,
    logSinceMs: logSinceMs,
    markerFor: markerFor,
    countFallbackRequests: countFallbackRequests,
    alreadyFellBack: alreadyFellBack,
    hasRequestInFlight: hasRequestInFlight,
    requestAccepted: requestAccepted,
    dueMs: dueMs,
    decide: decide,
    requestMessage: requestMessage,
    responderRequestBody: responderRequestBody
  };
})();

if (typeof module !== 'undefined') module.exports = FallbackLogic;
