/**
 * Responder fallback: when a PagerDuty responder request to an escalation policy runs out with nobody accepting, request
 * the fallback configured for that policy's ServiceNow group.
 *
 * PagerDuty sends no webhook when a responder request runs out, and keeps everyone "pending" afterwards. The only signal
 * is a responder_request_for_escalation_policy_log_entry with action "exhausted" on the incident. So:
 *
 *   1. "PD Responder Fallback - Schedule Check" (async rule on the response request import table) -> onResponderImport():
 *      a row arrives for every user a responder request pages (first level, each escalation, and repeat requests, which
 *      the stock transform otherwise drops as "ignored"). If the row's policy has an active fallback rule and the row
 *      belongs to a new request (a "created" log entry near it), insert a check record and schedule
 *      x_pd_integration.responder_fallback_due for when the request should have run out.
 *   2. "PagerDuty Responder Fallback - Due" (Script Action) -> runCheck(): read the PD incident and its log, and request
 *      the fallback if the request ran out. Retries a few times if it has not run out yet.
 *
 * Decisions are in PagerDutyResponderFallbackLogic (tested in lib/fallback.js).
 */
var PagerDutyResponderFallback = Class.create();
PagerDutyResponderFallback.prototype = {
  EVENT_NAME: 'x_pd_integration.responder_fallback_due',
  CHECK_TABLE: 'x_pd_integration_responder_fallback_check',
  RULE_TABLE: 'x_pd_integration_responder_fallback',
  PROP: 'x_pd_integration.responder_fallback.',
  MAX_ATTEMPTS: 3,
  RETRY_SECONDS: 300,
  LOG: 'PagerDutyResponderFallback: ',

  initialize: function (deps) {
    this.deps = deps || {};
    this.logic = PagerDutyResponderFallbackLogic;
  },

  /**
   * A response request import row was inserted.
   * @param {GlideRecord} row x_pd_integration_pagerduty_response_requests_import
   */
  onResponderImport: function (row) {
    var epId = row.getValue('pd_group_id');
    var incident = row.incident.getRefRecord();
    if (!epId || !incident || !incident.isValidRecord()) return;
    var pdId = incident.getValue('x_pd_integration_incident');
    if (!this.logic.isRealPdIncidentId(pdId)) return;

    var rule = this.findRule(epId);
    if (!rule) return;

    var rowMs = new GlideDateTime(row.getValue('sys_created_on')).getNumericValue();
    var entries = this._logEntries(pdId, rowMs - 30 * 60 * 1000);
    var requestEntry = this.logic.findCreatedEntry(entries, epId, rowMs);
    if (!requestEntry) {
      gs.debug(this.LOG + '{0}: row for {1} belongs to no new request (a user paged by escalation)', incident.getDisplayValue(), epId);
      return;
    }
    if (this._findCheck(requestEntry.id)) return;

    var check = new GlideRecord(this.CHECK_TABLE);
    check.initialize();
    check.setValue('request_log_entry', requestEntry.id);
    check.setValue('incident', incident.getUniqueValue());
    check.setValue('pd_incident_id', pdId);
    check.setValue('requested_policy_id', epId);
    check.setValue('requested_policy_name', (requestEntry.escalation_policy && requestEntry.escalation_policy.summary) || '');
    check.setValue('requested_at', this._pdTime(requestEntry.created_at));
    check.setValue('rule', rule.getUniqueValue());
    check.setValue('attempts', 0);

    var dueMs = null;
    try {
      var policy = this._rest().getRESTThrowable('escalation_policies/' + epId).data.escalation_policy;
      dueMs = this.logic.dueMs(requestEntry, policy, this._intProp('buffer_seconds', 120));
      check.setValue('policy_minutes', this.logic.policyMinutes(policy) || 0);
    } catch (e) {
      gs.error(this.LOG + '{0}: reading escalation policy {1} failed: {2}', incident.getDisplayValue(), epId, e.message);
    }
    if (dueMs === null) {
      check.setValue('state', 'failed');
      check.setValue('result', 'Could not tell how long escalation policy ' + epId + ' takes to run out; no check scheduled.');
      check.insert();
      return;
    }
    var due = new GlideDateTime();
    due.setNumericValue(dueMs);
    check.setValue('due', due.getValue());
    check.setValue('state', 'scheduled');
    // request_log_entry is unique: when two rows of the same request race here, the second insert fails and schedules nothing.
    if (!check.insert()) {
      gs.debug(this.LOG + '{0}: a check for request {1} already exists', incident.getDisplayValue(), requestEntry.id);
      return;
    }
    gs.eventQueueScheduled(this.EVENT_NAME, check, '1', '', due);
    gs.info(this.LOG + '{0}: responder request {1} to {2}: check scheduled for {3}', incident.getDisplayValue(), requestEntry.id, epId, due.getValue());
  },

  /**
   * A check is due.
   * @param {GlideRecord} check x_pd_integration_responder_fallback_check
   * @param {string} attempt "1" for the first check
   */
  runCheck: function (check, attempt) {
    attempt = parseInt(attempt, 10) || 1;
    if (check.getValue('state') !== 'scheduled') return;
    var incident = check.incident.getRefRecord();
    var epId = check.getValue('requested_policy_id');
    var pdId = check.getValue('pd_incident_id');
    var rule = check.rule.getRefRecord();
    var fallbackEpId = rule && rule.isValidRecord() && String(rule.active) === 'true' ?this.fallbackPolicyId(rule) : '';
    check.setValue('attempts', attempt);
    check.setValue('fallback_policy_id', fallbackEpId);

    var state = {
      enabled: gs.getProperty(this.PROP + 'enabled', 'true') === 'true',
      primaryPolicyId: epId,
      fallbackPolicyId: fallbackEpId,
      requestEntry: { id: check.getValue('request_log_entry'), created_at: this._isoTime(check.getValue('requested_at')) },
      logEntries: [],
      runMinutes: parseInt(check.getValue('policy_minutes'), 10) || 0,
      pdIncident: null,
      maxPerIncident: this._intProp('max_per_incident', 3),
      attempt: attempt,
      maxAttempts: this.MAX_ATTEMPTS
    };
    try {
      state.pdIncident = this._rest().getRESTThrowable('incidents/' + pdId).data.incident;
      // The whole log, not just what followed this request: the per-incident cap and the "fallback already paging"
      // test have to see fallbacks made earlier on the incident.
      var sinceMs = this.logic.logSinceMs(state.pdIncident);
      if (sinceMs === null) sinceMs = new GlideDateTime(check.getValue('requested_at')).getNumericValue() - 24 * 60 * 60 * 1000;
      state.logEntries = this._logEntries(pdId, sinceMs);
    } catch (e) {
      return this._finish(check, incident, 'failed', 'Reading the PagerDuty incident failed: ' + e.message, true);
    }

    var decision = this.logic.decide(state);
    if (decision.action === 'retry') {
      var next = new GlideDateTime();
      next.addSeconds(this.RETRY_SECONDS);
      check.setValue('due', next.getValue());
      check.setValue('result', 'Check ' + attempt + ': ' + decision.reason + '; checking again at ' + next.getValue() + '.');
      check.update();
      gs.eventQueueScheduled(this.EVENT_NAME, check, String(attempt + 1), '', next);
      return;
    }
    if (decision.action !== 'request') {
      // A person would want a work note only when the request ran out and nothing was done about it.
      var worthANote = decision.reason.indexOf('already has') !== -1 || decision.reason.indexOf('disabled') !== -1 ||
        decision.reason.indexOf('no fallback') !== -1;
      return this._finish(check, incident, 'skipped', 'Fallback not requested: ' + decision.reason + '.', worthANote);
    }

    var label = incident && incident.isValidRecord() ? incident.getValue('number') + ' ' + incident.getValue('short_description') : '';
    try {
      this._request(pdId, fallbackEpId, this.logic.requestMessage(state.requestEntry.id, check.getValue('requested_policy_name'), label));
    } catch (e) {
      return this._finish(check, incident, 'failed', 'Requesting fallback escalation policy ' + fallbackEpId + ' failed: ' + e.message, true);
    }
    this._finish(check, incident, 'requested', 'Nobody accepted the responder request to ' +
      (check.getValue('requested_policy_name') || epId) + ': requested fallback escalation policy ' + fallbackEpId +
      ' (rule: ' + check.rule.getDisplayValue() + ').', true);
  },

  /**
   * The active fallback rule for an escalation policy: the rule whose primary group is linked to it.
   * @returns {GlideRecord|null}
   */
  findRule: function (epId) {
    var rule = new GlideRecord(this.RULE_TABLE);
    rule.addActiveQuery();
    rule.addQuery('primary_group.x_pd_integration_pagerduty_escalation', epId);
    rule.setLimit(1);
    rule.query();
    return rule.next() ? rule : null;
  },

  /** The fallback escalation policy of a rule: the fallback group's policy, or the raw policy id. */
  fallbackPolicyId: function (rule) {
    if (!rule.fallback_group.nil()) return String(rule.fallback_group.x_pd_integration_pagerduty_escalation || '');
    return String(rule.getValue('fallback_policy_id') || '').trim();
  },

  /**
   * Checks a fallback rule before it is saved.
   * @returns {string} what is wrong, or '' when it is fine
   */
  validateRule: function (rule) {
    var hasGroup = !rule.fallback_group.nil();
    var hasId = !!String(rule.getValue('fallback_policy_id') || '').trim();
    if (hasGroup === hasId) return 'Set either a fallback group or a fallback PagerDuty escalation policy ID, not both.';
    var primaryEp = String(rule.primary_group.x_pd_integration_pagerduty_escalation || '');
    if (!primaryEp) return 'The primary group is not linked to a PagerDuty escalation policy.';
    if (hasGroup && !String(rule.fallback_group.x_pd_integration_pagerduty_escalation || '')) {
      return 'The fallback group is not linked to a PagerDuty escalation policy.';
    }
    if (hasId && !/^P[A-Z0-9]{5,}$/.test(String(rule.getValue('fallback_policy_id')).trim())) {
      return 'The fallback PagerDuty escalation policy ID does not look like one (for example PABC123).';
    }
    if (this.fallbackPolicyId(rule) === primaryEp) return 'The fallback escalation policy is the primary group\'s own policy.';
    return '';
  },

  _request: function (pdId, fallbackEpId, message) {
    var requester = gs.getProperty(this.PROP + 'requester') || gs.getProperty('x_pd_integration.default_user');
    if (!requester) throw new Error('no requester: set ' + this.PROP + 'requester or x_pd_integration.default_user');
    var from = this._pd().getUserEmailByPDID(requester);
    this._rest().postRESTThrowable('incidents/' + pdId + '/responder_requests',
      this.logic.responderRequestBody(fallbackEpId, requester, message), from);
  },

  _finish: function (check, incident, state, text, note) {
    gs[state === 'failed' ? 'error' : 'info'](this.LOG + '{0}: {1}', check.getDisplayValue(), text);
    check.setValue('state', state);
    check.setValue('result', text.substring(0, 1000));
    check.update();
    if (note && incident && incident.isValidRecord()) {
      incident.work_notes = '[PagerDuty Responder Fallback] ' + text;
      incident.update();
    }
  },

  // Log entries of a PD incident since sinceMs (all pages; is_overview=false keeps the responder request entries).
  _logEntries: function (pdId, sinceMs) {
    var since = new GlideDateTime();
    since.setNumericValue(sinceMs);
    var out = [];
    for (var offset = 0, more = true, guard = 0; more && guard < 20; guard++) {
      var data = this._rest().getRESTThrowable('incidents/' + pdId + '/log_entries?is_overview=false&limit=100&offset=' + offset +
        '&since=' + encodeURIComponent(this._isoTime(since.getValue()))).data;
      out = out.concat(data.log_entries || []);
      more = !!data.more;
      offset += 100;
    }
    return out;
  },

  _findCheck: function (requestEntryId) {
    var check = new GlideRecord(this.CHECK_TABLE);
    return check.get('request_log_entry', requestEntryId) ? check : null;
  },

  _intProp: function (name, fallback) {
    var n = parseInt(gs.getProperty(this.PROP + name, String(fallback)), 10);
    return isNaN(n) ? fallback : n;
  },

  // PagerDuty times are ISO 8601 UTC ("2026-12-07T03:32:49Z"); GlideDateTime values are "yyyy-MM-dd HH:mm:ss" UTC.
  _pdTime: function (iso) {
    return String(iso || '').replace('T', ' ').replace(/(\.\d+)?Z$/, '').substring(0, 19);
  },
  _isoTime: function (glideValue) {
    return String(glideValue || '').replace(' ', 'T') + 'Z';
  },

  _rest: function () { return this.deps.rest || new x_pd_integration.PagerDuty_REST(); },
  _pd: function () { return this.deps.pd || new x_pd_integration.PagerDuty(); },

  type: 'PagerDutyResponderFallback'
};
