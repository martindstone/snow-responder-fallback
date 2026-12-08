// Copies lib/fallback.js into src/ as the PagerDutyResponderFallbackLogic Script Include (lib/ is the tested source of truth).
// Usage: node scripts/sync-to-src.js
const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'src', 'Server Development', 'Script Includes', 'PagerDutyResponderFallbackLogic.js');
let src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'fallback.js'), 'utf8');
src = src
  .replace('var FallbackLogic = (function () {', 'var PagerDutyResponderFallbackLogic = (function () {')
  .replace(/\n\nif \(typeof module !== 'undefined'\) module\.exports = FallbackLogic;\n$/, '\n');
if (!src.includes('var PagerDutyResponderFallbackLogic =') || src.includes('module.exports')) throw new Error('sync transform failed');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, src);
console.log('wrote', target);
