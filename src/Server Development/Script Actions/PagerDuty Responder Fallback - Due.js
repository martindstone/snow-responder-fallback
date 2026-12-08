(function () {
  // current: the PagerDuty Responder Fallback Check; event.parm1: the attempt number.
  try {
    new PagerDutyResponderFallback().runCheck(current, event.parm1);
  } catch (ex) {
    gs.error('PagerDuty Responder Fallback - Due {0}: {1}', current.getDisplayValue(), ex);
  }
})();
