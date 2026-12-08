(function executeRule (current, previous) {
  var problem = new PagerDutyResponderFallback().validateRule(current);
  if (problem) {
    gs.addErrorMessage(problem);
    current.setAbortAction(true);
  }
})(current, previous);
