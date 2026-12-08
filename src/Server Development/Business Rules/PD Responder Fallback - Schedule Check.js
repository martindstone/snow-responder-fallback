(function executeRule (current, previous) {
  // Must never break regular responder request processing.
  try {
    new PagerDutyResponderFallback().onResponderImport(current);
  } catch (ex) {
    gs.error('PD Responder Fallback - Schedule Check {0}: {1}', current.getUniqueValue(), ex);
  }
})(current, previous);
