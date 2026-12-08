#!/usr/bin/env node
// Writes the YAML records under src/ from the spec below (tables, columns, labels, ACLs, modules, properties, rules,
// event, script action, script includes). Scripts themselves are hand-written .js files next to their yaml ($ref).
// Ids are md5 hashes of each record's name, so re-running gives the same records.
//   node scripts/gen-records.js
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const SRC = path.join(__dirname, '..', 'src');
const BY = 'pd-responder-fallback';
const WHEN = '2026-12-07 04:00:00';
const APP_ID = '39a9d9664f834e00dd657bb28110c77b';
const APP_NAME = 'PagerDuty Incident Resolution Platform';
const ADMIN_ROLE = { $: { display_value: 'x_pd_integration.admin', name: 'x_pd_integration.admin' }, _: 'f2d919a64f834e00dd657bb28110c7fd' };
const MENU = { $: { display_value: 'PagerDuty' }, _: 'eeda99a64f834e00dd657bb28110c748' };

const id = (key) => crypto.createHash('md5').update('pd-responder-fallback:' + key).digest('hex');
const app = () => ({ $: { display_value: APP_NAME }, _: APP_ID });
const pkg = () => ({ $: { display_value: APP_NAME, source: 'x_pd_integration' }, _: APP_ID });
const stamps = (sysId, updateName, sysName) => ({
  sys_created_by: BY, sys_created_on: WHEN, sys_id: sysId, sys_mod_count: '0', sys_name: sysName,
  sys_package: pkg(), sys_policy: '', sys_scope: app(), sys_update_name: updateName, sys_updated_by: BY, sys_updated_on: WHEN
});

const written = [];
function write(dir, file, record) {
  const full = path.join(SRC, dir, file + '.yaml');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, YAML.stringify(record, { lineWidth: 0 }));
  written.push(path.relative(SRC, full));
}

function wrapper({ name, type, table, targetName, payload }) {
  const guid = id('guid:' + name);
  return {
    $: { action: 'INSERT_OR_UPDATE' }, action: 'INSERT_OR_UPDATE', application: app(), category: 'customer', comments: '',
    name, payload: { record_update: payload }, replace_on_upgrade: 'false', sys_mod_count: '0', table: table || '',
    target_name: targetName, type, update_domain: 'global', update_guid: guid, update_guid_history: guid + ':0',
    update_set: { $: { display_value: '' } }, view: ''
  };
}

// ---------------------------------------------------------------- tables
const TABLES = [
  {
    name: 'x_pd_integration_responder_fallback', label: 'PagerDuty Responder Fallback Rules', module: 'Responder Fallback Rules', order: '3050',
    columns: [
      { element: 'primary_group', label: 'Primary group', type: 'reference', ref: 'sys_user_group', mandatory: true, display: true, unique: true,
        hint: 'When a responder request to this group\'s PagerDuty escalation policy runs out with nobody accepting, request the fallback.' },
      { element: 'fallback_group', label: 'Fallback group', type: 'reference', ref: 'sys_user_group',
        hint: 'Request this group\'s PagerDuty escalation policy. Leave empty to use a PagerDuty escalation policy ID instead.' },
      { element: 'fallback_policy_id', label: 'Fallback PagerDuty escalation policy ID', type: 'string', length: '32',
        hint: 'Used when no fallback group is set, for example PABC123.' },
      { element: 'active', label: 'Active', type: 'boolean', defaultValue: 'true' },
      { element: 'description', label: 'Description', type: 'string', length: '1000' }
    ]
  },
  {
    name: 'x_pd_integration_responder_fallback_check', label: 'PagerDuty Responder Fallback Checks', module: 'Responder Fallback Checks', order: '3051',
    columns: [
      { element: 'request_log_entry', label: 'Request log entry', type: 'string', length: '40', display: true, unique: true,
        hint: 'Id of the PagerDuty log entry that created the responder request being watched.' },
      { element: 'incident', label: 'Incident', type: 'reference', ref: 'incident' },
      { element: 'pd_incident_id', label: 'PagerDuty incident ID', type: 'string', length: '32' },
      { element: 'requested_policy_id', label: 'Requested escalation policy ID', type: 'string', length: '32' },
      { element: 'requested_policy_name', label: 'Requested escalation policy', type: 'string', length: '255' },
      { element: 'requested_at', label: 'Requested at', type: 'glide_date_time' },
      { element: 'due', label: 'Check due', type: 'glide_date_time' },
      { element: 'policy_minutes', label: 'Policy run-out minutes', type: 'integer', defaultValue: '0',
        hint: 'How long the requested policy took to run out when the request was made: sum of level delays x (repeats + 1).' },
      { element: 'rule', label: 'Fallback rule', type: 'reference', ref: 'x_pd_integration_responder_fallback' },
      { element: 'fallback_policy_id', label: 'Fallback escalation policy ID', type: 'string', length: '32' },
      { element: 'state', label: 'State', type: 'string', length: '40', hint: 'scheduled, requested, skipped or failed' },
      { element: 'attempts', label: 'Attempts', type: 'integer', defaultValue: '0' },
      { element: 'result', label: 'Result', type: 'string', length: '1000' }
    ]
  }
];

const TYPE_LABELS = { reference: 'Reference', string: 'String', boolean: 'True/False', integer: 'Integer', glide_date_time: 'Date/Time', collection: 'Collection' };
const LENGTHS = { reference: '32', boolean: '40', integer: '40', glide_date_time: '40', collection: '40' };

function dictionary(table, tableLabel, col) {
  const element = col ? col.element : '';
  const updateName = `sys_dictionary_${table}_${col ? element : 'null'}`;
  const type = col ? col.type : 'collection';
  const rec = {
    $: { action: 'INSERT_OR_UPDATE', element, table },
    active: 'true', array: 'false', attributes: '', audit: 'false', calculation: '', choice: '', choice_field: '', choice_table: '',
    column_label: col ? col.label : '', comments: '', create_roles: '', default_value: (col && col.defaultValue) || '', defaultsort: '',
    delete_roles: '', dependent: '', dependent_on_field: '', display: col && col.display ? 'true' : 'false', dynamic_creation: 'false',
    dynamic_creation_script: '', dynamic_default_value: '', dynamic_ref_qual: '', element, element_reference: 'false', foreign_database: '',
    function_definition: '', formula: '', function_field: 'false',
    internal_type: { $: { display_value: TYPE_LABELS[type] }, _: type },
    mandatory: col && col.mandatory ? 'true' : 'false', max_length: (col && col.length) || LENGTHS[type] || '40', name: table, next_element: '',
    primary: 'false', read_only: 'false', read_roles: '',
    reference: col && col.ref ? { $: { display_value: '', name: col.ref }, _: col.ref } : '',
    reference_cascade_rule: '', reference_floats: 'false', reference_key: '', reference_qual: '', reference_qual_condition: '', reference_type: '',
    spell_check: 'false', staged: 'false', sys_class_name: 'sys_dictionary',
    ...stamps(id('dict:' + table + '.' + element), updateName, col ? col.label : ''),
    table_reference: 'false', text_index: 'false', unique: col && col.unique ? 'true' : 'false', use_dependent_field: 'false',
    use_dynamic_default: 'false', use_reference_qualifier: 'simple', virtual: 'false', virtual_type: 'script', widget: '', write_roles: '', xml_view: 'false'
  };
  delete rec.sys_mod_count;
  write('Data Model/Table Columns', `${table} - ${col ? col.label : ''}`.trim(), wrapper({
    name: updateName, type: 'Dictionary', table, targetName: `${tableLabel}.${col ? col.label : ''}`, payload: { sys_dictionary: rec }
  }));
}

function fieldLabel(table, tableLabel, col) {
  const element = col ? col.element : '';
  const label = col ? col.label : tableLabel;
  const updateName = `sys_documentation_${table}_${element}_en`;
  write('Other/Field Label', updateName, wrapper({
    name: updateName, type: 'Field Label', table, targetName: `${tableLabel}.${col ? col.label : ''}`,
    payload: {
      sys_documentation: {
        $: { element, label, language: 'en', table },
        sys_documentation: {
          $: { action: 'INSERT_OR_UPDATE' }, element, help: '', hint: (col && col.hint) || '', label, language: 'en', name: table,
          plural: col ? label + 's' : label, sys_class_name: 'sys_documentation',
          ...stamps(id('doc:' + table + '.' + element), updateName, label), url: '', url_target: ''
        }
      }
    }
  }));
}

function tableRecord(t) {
  const sysId = id('table:' + t.name);
  const updateName = 'sys_db_object_' + sysId;
  write('Data Model/Tables', t.label, wrapper({
    name: updateName, type: 'Table', table: t.name, targetName: t.label,
    payload: {
      $: { table: 'sys_db_object' },
      sys_db_object: {
        $: { action: 'INSERT_OR_UPDATE' }, access: 'public', actions_access: 'false', alter_access: 'false', client_scripts_access: 'false',
        configuration_access: 'false', create_access: 'false', create_access_controls: 'true', delete_access: 'false', extension_model: '',
        is_extendable: 'false', label: t.label, live_feed_enabled: 'false', name: t.name, provider_class: '', read_access: 'true', super_class: '',
        sys_class_code: '', sys_class_name: 'sys_db_object', sys_class_path: '', ...stamps(sysId, updateName, t.label),
        update_access: 'false', user_role: ADMIN_ROLE, ws_access: 'true'
      }
    }
  }));
}

function acl(t, operation) {
  const sysId = id('acl:' + t.name + ':' + operation);
  const updateName = 'sys_security_acl_' + sysId;
  write('Access Control/Access Controls', `${t.name} - ${operation}`, wrapper({
    name: updateName, type: 'Access Control', table: t.name, targetName: t.name,
    payload: {
      $: { table: 'sys_security_acl' },
      sys_security_acl: {
        $: { action: 'INSERT_OR_UPDATE' }, active: 'true', admin_overrides: 'true', advanced: 'false', applies_to: '', condition: '',
        decision_type: 'allow', description: `${operation} access to ${t.label}`, local_or_existing: 'Local', name: t.name,
        operation: { $: { display_value: operation }, _: operation }, script: '', security_attribute: '', sys_class_name: 'sys_security_acl',
        ...stamps(sysId, updateName, t.name), type: { $: { display_value: 'record' }, _: 'record' }
      }
    }
  }));
  const roleId = id('aclrole:' + t.name + ':' + operation);
  const roleUpdate = 'sys_security_acl_role_' + roleId;
  write('Access Control/Roles', `x_pd_integration.admin - ${t.name} - ${operation}`, wrapper({
    name: roleUpdate, type: 'Access Roles', table: t.name, targetName: `${t.name}.x_pd_integration.admin`,
    payload: {
      $: { table: 'sys_security_acl_role' },
      sys_security_acl_role: {
        $: { action: 'INSERT_OR_UPDATE' }, sys_class_name: 'sys_security_acl_role', ...stamps(roleId, roleUpdate, `${t.name}.x_pd_integration.admin`),
        sys_security_acl: { $: { display_value: t.name }, _: sysId }, sys_user_role: ADMIN_ROLE
      }
    }
  }));
}

function moduleRecord(t) {
  const sysId = id('module:' + t.name);
  const updateName = 'sys_app_module_' + sysId;
  write('Navigation/Modules', t.module, wrapper({
    name: updateName, type: 'Module', table: t.name, targetName: t.module,
    payload: {
      $: { sys_domain: 'global', table: 'sys_app_module' },
      sys_app_module: {
        $: { action: 'INSERT_OR_UPDATE' }, active: 'true', application: MENU, assessment: '', device_type: '', filter: '', hint: '', homepage: '',
        image: '', link_type: 'LIST', map_page: '', mobile_title: t.module, mobile_view_name: 'Mobile', name: t.name, order: t.order,
        override_menu_roles: 'false', query: '', report: '', require_confirmation: 'true', roles: 'x_pd_integration.admin',
        sys_class_name: 'sys_app_module', sys_domain: 'global', sys_domain_path: '/', ...stamps(sysId, updateName, t.module), sys_overrides: '',
        timeline_page: '', title: t.module, uncancelable: 'false', view_name: '', window_name: ''
      }
    }
  }));
}

for (const t of TABLES) {
  tableRecord(t);
  dictionary(t.name, t.label, null);
  fieldLabel(t.name, t.label, null);
  for (const c of t.columns) { dictionary(t.name, t.label, c); fieldLabel(t.name, t.label, c); }
  for (const op of ['read', 'write', 'create', 'delete']) acl(t, op);
  moduleRecord(t);
}

// ---------------------------------------------------------------- properties
const PROPERTIES = [
  { name: 'x_pd_integration.responder_fallback.enabled', type: 'boolean', value: 'true',
    description: 'Responder fallback: false stops new fallback requests (checks still run and record why they skipped).' },
  { name: 'x_pd_integration.responder_fallback.requester', type: 'string', value: '',
    description: 'Responder fallback: PagerDuty user id shown as the requester of fallback responder requests. Blank: x_pd_integration.default_user.' },
  { name: 'x_pd_integration.responder_fallback.max_per_incident', type: 'integer', value: '3',
    description: 'Responder fallback: most fallback requests made on one PagerDuty incident. Stops chains such as A -> B -> A from looping.' },
  { name: 'x_pd_integration.responder_fallback.buffer_seconds', type: 'integer', value: '120',
    description: 'Responder fallback: seconds after a responder request should have run out before checking it.' }
];
for (const p of PROPERTIES) {
  const sysId = id('prop:' + p.name);
  const updateName = 'sys_properties_' + sysId;
  write('Properties/System Properties', p.name, wrapper({
    name: updateName, type: 'System Property', targetName: p.name,
    payload: {
      $: { table: 'sys_properties' },
      sys_properties: {
        $: { action: 'INSERT_OR_UPDATE' }, choices: '', description: p.description, ignore_cache: 'false', is_private: 'false', name: p.name,
        read_roles: '', suffix: p.name.replace('x_pd_integration.', ''), type: p.type, value: p.value, write_roles: '', sys_class_name: 'sys_properties',
        ...stamps(sysId, updateName, p.name)
      }
    }
  }));
}

// ---------------------------------------------------------------- business rules
const RULES = [
  { name: 'PD Responder Fallback - Schedule Check', collection: 'x_pd_integration_pagerduty_response_requests_import', when: 'async',
    insert: true, update: false, order: '200', condition: "!current.incident.nil() && !current.pd_group_id.nil()",
    description: 'A responder request webhook arrived: if it is a new request to a policy with a fallback rule, schedule the check for when it would run out.' },
  { name: 'PD Responder Fallback - Validate Rule', collection: 'x_pd_integration_responder_fallback', when: 'before',
    insert: true, update: true, order: '100', condition: '',
    description: 'A fallback rule needs exactly one of fallback group and fallback escalation policy ID, and groups linked to PagerDuty escalation policies.' }
];
for (const r of RULES) {
  const sysId = id('rule:' + r.name);
  const updateName = 'sys_script_' + sysId;
  write('Server Development/Business Rules', r.name, wrapper({
    name: updateName, type: 'Business Rule', table: r.collection, targetName: r.name,
    payload: {
      $: { sys_domain: 'global', table: 'sys_script' },
      sys_script: {
        $: { action: 'INSERT_OR_UPDATE' }, abort_action: 'false', access: 'package_private', action_delete: 'false',
        action_insert: String(r.insert), action_query: 'false', action_update: String(r.update), active: 'true', add_message: 'false',
        advanced: 'true', change_fields: 'false', client_callable: 'false', collection: r.collection, condition: r.condition,
        description: r.description, execute_function: 'false', is_rest: 'false', message: '', name: r.name, order: r.order, priority: '100',
        rest_method: '', rest_method_text: '', rest_service: '', rest_service_text: '', rest_variables: '', role_conditions: '',
        script: { $ref: r.name + '.js' }, sys_class_name: 'sys_script', sys_domain: 'global', sys_domain_path: '/',
        ...stamps(sysId, updateName, r.name), sys_overrides: '', template: '', when: r.when
      }
    }
  }));
}

// ---------------------------------------------------------------- event + script action
const EVENT = 'x_pd_integration.responder_fallback_due';
{
  const sysId = id('event:' + EVENT);
  const updateName = 'sysevent_register_' + sysId;
  write('Server Development/Event Registry', EVENT, wrapper({
    name: updateName, type: 'Event Registration', targetName: EVENT,
    payload: {
      $: { table: 'sysevent_register' },
      sysevent_register: {
        $: { action: 'INSERT_OR_UPDATE' }, caller_access: '', derived_priority: '100',
        description: 'A responder fallback check is due (record: PagerDuty Responder Fallback Check; parm1: attempt number)',
        event_name: EVENT, fired_by: 'PagerDutyResponderFallback', priority: '100', queue: '', suffix: 'responder_fallback_due',
        sys_class_name: 'sysevent_register', ...stamps(sysId, updateName, EVENT), table: 'x_pd_integration_responder_fallback_check'
      }
    }
  }));
}
{
  const name = 'PagerDuty Responder Fallback - Due';
  const sysId = id('action:' + name);
  const updateName = 'sysevent_script_action_' + sysId;
  write('Server Development/Script Actions', name, wrapper({
    name: updateName, type: 'Script Action', table: EVENT, targetName: name,
    payload: {
      $: { sys_domain: 'global', table: 'sysevent_script_action' },
      sysevent_script_action: {
        $: { action: 'INSERT_OR_UPDATE' }, active: 'true', condition_script: '', description: 'Runs a due responder fallback check',
        event_name: EVENT, name, order: '100', script: { $ref: name + '.js' }, synchronous: 'false', sys_class_name: 'sysevent_script_action',
        sys_domain: 'global', sys_domain_path: '/', ...stamps(sysId, updateName, name), sys_overrides: ''
      }
    }
  }));
}

// ---------------------------------------------------------------- script includes
const INCLUDES = [
  { name: 'PagerDutyResponderFallback', description: 'Requests a fallback escalation policy when a PagerDuty responder request runs out with nobody accepting' },
  { name: 'PagerDutyResponderFallbackLogic', description: 'Pure decision logic for PagerDutyResponderFallback (generated from lib/fallback.js)' }
];
for (const s of INCLUDES) {
  const sysId = id('include:' + s.name);
  const updateName = 'sys_script_include_' + sysId;
  write('Server Development/Script Includes', s.name, wrapper({
    name: updateName, type: 'Script Include', targetName: s.name,
    payload: {
      $: { table: 'sys_script_include' },
      sys_script_include: {
        $: { action: 'INSERT_OR_UPDATE' }, access: 'package_private', active: 'true', api_name: 'x_pd_integration.' + s.name, caller_access: '',
        client_callable: 'false', description: s.description, mobile_callable: 'false', name: s.name, sandbox_callable: 'false',
        script: { $ref: s.name + '.js' }, sys_class_name: 'sys_script_include', ...stamps(sysId, updateName, s.name)
      }
    }
  }));
}

console.log(`wrote ${written.length} records`);
