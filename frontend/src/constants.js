import { readFlag, readSetting, studioDoorUrl } from './config';

export const SPARKPLUG_TYPES = {
  1: 'Int8', 2: 'Int16', 3: 'Int32', 4: 'Int64',
  5: 'UInt8', 6: 'UInt16', 7: 'UInt32', 8: 'UInt64',
  9: 'Float', 10: 'Double', 11: 'Boolean', 12: 'String',
  13: 'DateTime', 14: 'Text',
};

export const PERMISSION_UUIDS = {
  QUARANTINE_VIEW:    'cb46a943-42e1-4c1d-8706-933e08544e30',
  QUARANTINE_APPROVE: 'cb46a943-42e1-4c1d-8706-933e08544e31',
  QUARANTINE_REJECT:  'a123b456-7890-4c1d-8706-933e08544e32',
  DEVICE_MANAGE:      'd987c654-3210-4c1d-8706-933e08544e33',
  CELL_MANAGE:        'c456d789-0123-4c1d-8706-933e08544e34',
  GATEWAY_MANAGE:     'e789a012-3456-4c1d-8706-933e08544e35',
  TELEMETRY_READ:     'f012a345-6789-4c1d-8706-933e08544e36',
  ARCHIVE_MANAGE:     'b345c678-9012-4c1d-8706-933e08544e37',
  // Renamed from DOCUMENT_MANAGE (archive/0049_documents_become_links.sql). The UUID is unchanged
  // and must stay so: role_permissions references it by id, so only the permission's `name` moved.
  LINK_MANAGE:        'a012b345-6789-4c1d-8706-933e08544e38',
  AUTHZ_MANAGE:       'e012c345-6789-4c1d-8706-933e08544e39',
  SCHEMA_MANAGE:      'f123d456-7890-4c1d-8706-933e08544e40',
  AUDIT_TRAIL_READ: 'd345e678-9012-4c1d-8706-933e08544e42',
  // The first write grant Operator holds, and it is a write to a queue rather than to an entity:
  // the entity write policies are unchanged.
  PROPOSAL_CREATE:    'b678f901-2345-4c1d-8706-933e08544e43',
};

/**
 * Every value `audit_trail.action` can hold, with the label the filter offers for it.
 *
 * Shared because the Audit Trail filter renders these as options and `api.js` uses the same
 * keys as an allow-list before building a SQL predicate: an unlisted action would apply no
 * predicate and return every kind. The labels name the database action rather than reusing the
 * marker vocabulary (Created / Operational / Configuration / Lifecycle), so the filter and the
 * event drawer's badge name the same thing.
 */
export const AUDIT_TRAIL_ACTIONS = {
  INSERT:           'Insert',
  UPDATE:           'Update',
  DELETE:           'Delete',
  SCHEMA_REJECTION: 'Schema rejection',
  // Not written by the audit trigger, like SCHEMA_REJECTION above. A broker credential minted for a
  // gateway (archive/0041_virtual_gateway_credential.sql) and a long-lived token signed for a machine
  // identity (archive/0043_record_service_token_issued.sql) each file one: "who was given what, when".
  // Showing a Host gateway's kept copy again (0164) files CREDENTIAL_SHOWN: "who looked, and when".
  CREDENTIAL_ISSUED: 'Credential issued',
  CREDENTIAL_SHOWN: 'Credential shown',
  TOKEN_MINTED:      'Token minted',
  // The pair is the question: "who was given what" is only half an answer without "and when was
  // it taken away".
  TOKEN_REVOKED:     'Token revoked',
  // A machine identity's own lifecycle, written by the functions that withdraw, reinstate and
  // describe one. Its creation is an INSERT. The stored names keep "principal".
  PRINCIPAL_REVOKED:    'Principal revoked',
  PRINCIPAL_REINSTATED: 'Principal reinstated',
  PRINCIPAL_DESCRIBED:  'Principal described',
  // An approval writes one row naming both parties, and is filterable because "what has been
  // approved lately" is a question this page answers. Rejected and withdrawn proposals are absent:
  // neither changed anything, and the proposal row carries the refusal.
  PROPOSAL_APPLIED:  'Proposal applied',
  // A per-asset bundle stored beside the cold tier (asset_exports): the one row of a device's
  // history that says a copy of it left the platform, and who took it.
  EXPORTED:          'Exported',
  // Readings exported from History (0279): one row an export that returned rows, naming who, the
  // devices and metrics, the window, the resolution and how many rows left. A read, in one lane.
  TELEMETRY_EXPORTED: 'Readings exported',
  // Written by the expiry timer, with `changed_by` NULL because a timer is not a person.
  PROPOSAL_EXPIRED:  'Proposal expired',
  // Written by `log_role_assignment()`, not the generic audit trigger (`user_roles` has no `id`).
  // Named rather than INSERT/DELETE because what happened is that somebody became an Administrator.
  ROLE_GRANTED:      'Role granted',
  ROLE_REVOKED:      'Role revoked',
  // The People tab's acts on an account (0166, 0167), in the person's lane beside the role rows.
  PERSON_ADDED:      'Person added',
  ACCESS_REMOVED:    'Access removed',
  ACCESS_RESTORED:   'Access restored',
  PASSWORD_SET:      'Password set',
  // A person's display name set, changed or cleared (0203), by them or an Administrator: one row
  // per change, in the person's lane, with the old and new name.
  DISPLAY_NAME_CHANGED: 'Display name changed',
  // An Administrator's acts from a person's drawer (0207): a new address, with the old one, and
  // every session the person held ended, with how many. A new address ends the sessions too.
  EMAIL_CHANGED:     'Email address changed',
  SESSIONS_ENDED:    'Sessions ended',
  // An Administrator's Reset MFA (0216): every second factor the person held, deleted, with how many.
  MFA_RESET:         'MFA reset',
  // An Administrator's Remove Picture (0365): the picture a person put on their account, deleted.
  PICTURE_REMOVED:   'Picture removed',
  // An app that signs people in (0217): written by triggers on the sign-in service's own tables,
  // so an act inside it is recorded too. Registration and removal are in the app's lane, and a
  // person's approval, given or revoked, in theirs.
  APP_REGISTERED:       'App registered',
  APP_REMOVED:          'App removed',
  APP_RESTORED:         'App restored',
  // What an outside app may read as the person who signed in, changed by an Administrator (0381).
  APP_GRANT_CHANGED:    'App grant changed',
  APP_APPROVED:         'App allowed',
  APP_APPROVAL_REVOKED: 'App approval revoked',
  // Written by `ingest_record_gateway_health()` (archive/0100_a_deployed_flow_is_an_event_and_a_reading_is_not.sql)
  // when an appliance reports a different flow hash: the digest before and after, and what the
  // forge's main held at that moment. Actor `ingestion`, no user.
  FLOW_DEPLOYED:     'Flow deployed',
  // The backup lane (archive/0101_a_backup_an_operator_can_take_without_a_shell.sql). The first
  // three are a person's acts and name them; the last three are the backup service's, actor
  // `service`, no user.
  BACKUP_REQUESTED:  'Backup requested',
  BACKUP_CANCELLED:  'Backup cancelled',
  BACKUP_RELEASED:   'Backup released',
  BACKUP_TAKEN:      'Backup taken',
  BACKUP_FAILED:     'Backup failed',
  BACKUP_PRUNED:     'Backup pruned',
  // The capture lane (0193), each written by the function that performs the act. A recording's
  // progress writes none. CAPTURE_RECORDED is the ingestion daemon's, naming who asked for it.
  CAPTURE_STARTED:         'Recording started',
  CAPTURE_STOPPED:         'Recording stopped',
  CAPTURE_RECORDED:        'Capture recorded',
  CAPTURE_UPLOADED:        'Capture uploaded',
  // Written when the page asks for a download link: the moment the plant's traffic can leave.
  CAPTURE_DOWNLOAD_ISSUED: 'Capture download issued',
  CAPTURE_DELETED:         'Capture deleted',
  PLAYBACK_STARTED:        'Playback started',
  PLAYBACK_STOPPED:        'Playback stopped',
  // An Administrator reading a service's log lines on the System page (0225). The database writes
  // one when the read's service, level, filter or range differs from their last, so a refresh
  // writes none.
  SERVICE_LOGS_READ:       'Logs read',
  // A person acknowledging a firing alert from the alert counter, or withdrawing it (0231): in the
  // alert's lane, or a machine identity's alert in the identity's.
  ALERT_ACKNOWLEDGED:              'Alert acknowledged',
  ALERT_ACKNOWLEDGEMENT_WITHDRAWN: 'Acknowledgement withdrawn',
  // A suppression window scheduled, changed, ended early or cancelled before it started, from the
  // drawer of the device, gateway or cell it covers (0240): in that subject's lane.
  SUPPRESSION_WINDOW_SCHEDULED: 'Suppression window scheduled',
  SUPPRESSION_WINDOW_CHANGED:   'Suppression window changed',
  SUPPRESSION_WINDOW_ENDED:     'Suppression window ended',
  SUPPRESSION_WINDOW_CANCELLED: 'Suppression window cancelled',
  // An automation created, changed, switched on or off, or deleted, by the Automations page or by
  // the lifecycle that follows a device (0256, 0257): in the automation's own lane.
  AUTOMATION_CREATED:           'Automation created',
  AUTOMATION_CHANGED:           'Automation changed',
  AUTOMATION_ENABLED:           'Automation enabled',
  AUTOMATION_DISABLED:          'Automation disabled',
  AUTOMATION_DELETED:           'Automation deleted',
  // A blueprint saved, changed or deleted on the Automations page's Blueprints tab (0376): in the
  // blueprint's own lane. A change and the automations it expanded again share a causation id.
  AUTOMATION_BLUEPRINT_CREATED: 'Blueprint created',
  AUTOMATION_BLUEPRINT_CHANGED: 'Blueprint changed',
  AUTOMATION_BLUEPRINT_DELETED: 'Blueprint deleted',
  // An Administrator issuing or rotating the webhook's signing key on Settings › Notifications
  // (0248), in the webhook's lane. The key itself is never in the row.
  SIGNING_KEY_ISSUED:              'Signing key issued',
  // An Administrator adding, changing or removing where the platform's events go (0373), in the
  // notification channels' lane. The address is never in the row.
  EVENT_SUBSCRIPTION_ADDED:        'Subscription added',
  EVENT_SUBSCRIPTION_CHANGED:      'Subscription changed',
  EVENT_SUBSCRIPTION_REMOVED:      'Subscription removed',
  // A site's imported vocabulary (0306): imported from an AAS file, removed, or its definitions
  // shared or not, by an Administrator, in the vocabulary's own lane.
  SITE_VOCABULARY_IMPORTED:        'Vocabulary imported',
  SITE_VOCABULARY_REMOVED:         'Vocabulary removed',
  SITE_VOCABULARY_SHARING_CHANGED: 'Vocabulary sharing changed',
  // A submodel template the site added from an AAS file, or removed, by an Administrator (0353), in the
  // template's own lane.
  SITE_TEMPLATE_ADDED:             'Template added',
  SITE_TEMPLATE_REMOVED:           'Template removed',
};

/**
 * Every entity type the Audit Trail records, in the order the timeline draws them.
 *
 * One list: the timeline's sections, the filter dropdown and `api.js` each held their own and
 * disagreed silently (a kind missing from the api.js map matched no row and read as "no events").
 * `table` is the string the trigger stores (TG_TABLE_NAME, or `service_principals` written by
 * hand for identities in GoTrue's schema). `kind` is the UI's spelling, which a handover from
 * another page arrives carrying; both forms normalise through here. Adding a kind here makes it
 * drawable, filterable and resolvable at once, and `auditTrailEntityTypes.test.js` fails if
 * any consumer is left behind.
 */
// `domain: 'asset'` is the database's audit-domain value; the UI calls these rows entities. `group`
// is the heading the filter draws the kind under (AUDIT_TRAIL_ENTITY_GROUPS), security for the
// security domain.
export const AUDIT_TRAIL_ENTITY_TYPES = [
  { kind: 'AREA',             table: 'areas',              label: 'Areas',              domain: 'asset', group: 'plant' },
  { kind: 'CELL',             table: 'cells',              label: 'Cells',              domain: 'asset', group: 'plant' },
  { kind: 'GATEWAY',          table: 'gateways',           label: 'Gateways',           domain: 'asset', group: 'plant' },
  { kind: 'DEVICE',           table: 'devices',            label: 'Devices',            domain: 'asset', group: 'plant' },
  // An alert's acknowledgements (0231), one lane per alert across its occurrences (0232).
  { kind: 'ALERT',            table: 'platform_alerts',    label: 'Alerts',             domain: 'asset', group: 'plant' },
  // Readings exported from History (0279): one lane for every export, in the asset lane, which the
  // roles that export and an Auditor read.
  { kind: 'READINGS',         table: 'telemetry',          label: 'Readings',           domain: 'asset', group: 'plant' },
  // The security lane (archive/0070_audit_domain_and_the_acts_nothing_recorded.sql), in the order a
  // reader meets it: who holds what, what the machines are, then the contracts and settings that
  // shape both.
  { kind: 'ACCESS',           table: 'user_roles',         label: 'Role assignments',   domain: 'security', group: 'security' },
  { kind: 'SERVICE IDENTITY', table: 'service_principals', label: 'Machine identities', domain: 'security', group: 'security' },
  // A read-only broker account made or deleted on Access Control (0218): an INSERT and a DELETE,
  // filed under security by audit_domain_for()'s fail-closed default. No table holds the account.
  { kind: 'BROKER ACCOUNT',   table: 'broker_accounts',    label: 'Broker accounts',    domain: 'security', group: 'security' },
  // The apps that sign people in (0217): the sign-in service's OAuth clients.
  { kind: 'APP',              table: 'oauth_clients',      label: 'Apps',               domain: 'security', group: 'security' },
  // Reads of a service's log lines (0225), one lane per service, filed under security by
  // audit_domain_for()'s fail-closed default: the lines carry sign-ins and addresses.
  { kind: 'SERVICE LOGS',     table: 'service_logs',       label: 'Service logs',       domain: 'security', group: 'security' },
  // The webhook's signing key, issued or rotated (0248), one lane per channel, filed under security
  // by audit_domain_for()'s fail-closed default: only an Administrator issues it.
  { kind: 'NOTIFICATION CHANNEL', table: 'notification_channels', label: 'Notification channels', domain: 'security', group: 'security' },
  { kind: 'SCHEMA',           table: 'schemas',            label: 'Schemas',            domain: 'asset', group: 'model' },
  // Deprecate and restore are UPDATEs on the catalog row (0143, #468).
  { kind: 'METRIC',           table: 'metric_catalog',     label: 'Metric catalog',     domain: 'asset', group: 'model' },
  // A metric's further semantic ids, added or removed (0299); the entity id is the metric's, so they
  // share its lane.
  { kind: 'METRIC SEMANTIC ID', table: 'metric_semantic_ids', label: 'Metric semantic IDs', domain: 'asset', group: 'model' },
  // An automation's acts (0256), one lane per automation, in the asset lane: an Administrator or a
  // Shopfloor Manager writes it and every role reads it.
  { kind: 'AUTOMATION',       table: 'automations',        label: 'Automations',        domain: 'asset', group: 'model' },
  // A blueprint's acts (0376, 0377), one lane per blueprint, in the asset lane, as an automation's are.
  { kind: 'BLUEPRINT',        table: 'automation_blueprints', label: 'Blueprints',      domain: 'asset', group: 'model' },
  // A vocabulary a site imported from an AAS file (0306), one lane per file, in the asset lane: an
  // Administrator imports it and every role reads it.
  { kind: 'IMPORTED VOCABULARY', table: 'site_vocabularies', label: 'Imported vocabularies', domain: 'asset', group: 'model' },
  // A submodel template a site added from an AAS file (0353), one lane per template, in the asset lane:
  // an Administrator adds it and every role reads it.
  { kind: 'SITE TEMPLATE',    table: 'site_templates',     label: 'Site templates',     domain: 'asset', group: 'model' },
  { kind: 'SETTING',          table: 'system_settings',    label: 'Settings',           domain: 'security', group: 'security' },
  // Without these two a proposal row lands with no kind, unlabelled and unfilterable.
  { kind: 'NAMEPLATE',        table: 'device_nameplate',   label: 'Device nameplates',  domain: 'asset', group: 'model' },
  { kind: 'PROPOSAL',         table: 'change_proposals',   label: 'Change proposals',   domain: 'asset', group: 'model' },
  // A schema attached to or detached from a device; the entity id is the device's (0168).
  { kind: 'DEVICE SCHEMA',    table: 'device_submodels',   label: 'Device schemas',     domain: 'asset', group: 'model' },
  // The capture lane (0193): the act of recording, the capture it stores, and its replays. Asset,
  // because the roles that read the asset lane are the roles that read captures.
  { kind: 'RECORDING',        table: 'capture_jobs',       label: 'Recordings',         domain: 'asset', group: 'capture' },
  { kind: 'CAPTURE',          table: 'captures',           label: 'Captures',           domain: 'asset', group: 'capture' },
  { kind: 'PLAYBACK',         table: 'playback_jobs',      label: 'Playbacks',          domain: 'asset', group: 'capture' },
  // The backup lane: the act and the artefact, both filed under security by audit_domain_for()'s
  // fail-closed default, which is where an act on the whole database belongs.
  { kind: 'BACKUP JOB',       table: 'backup_jobs',        label: 'Backup jobs',        domain: 'security', group: 'security' },
  { kind: 'BACKUP',           table: 'backups',            label: 'Backups',            domain: 'security', group: 'security' },
];

/**
 * The groups the Audit Trail's entity filter draws its kinds under, in this order: each kind's
 * `group` above. The security group is the security domain, which only some roles may read.
 */
export const AUDIT_TRAIL_ENTITY_GROUPS = [
  { id: 'plant', label: 'The plant' },
  { id: 'model', label: 'The model' },
  { id: 'capture', label: 'Capture' },
  { id: 'security', label: 'Security' },
];

/**
 * The groups the Audit Trail's action filter draws AUDIT_TRAIL_ACTIONS under, by what each act is
 * about, and the reads together: the acts that record access and change nothing, the legend's Read
 * class (0228). Every action is in exactly one (`auditTrailFilterGroups.test.js`). Otherwise not the
 * legend's classes, which classify an event rather than name its action.
 */
export const AUDIT_TRAIL_ACTION_GROUPS = [
  { label: 'Row changes', actions: ['INSERT', 'UPDATE', 'DELETE'] },
  {
    label: 'The plant and the model',
    actions: ['SCHEMA_REJECTION', 'PROPOSAL_APPLIED', 'PROPOSAL_EXPIRED', 'FLOW_DEPLOYED'],
  },
  {
    label: 'Alerts',
    actions: ['ALERT_ACKNOWLEDGED', 'ALERT_ACKNOWLEDGEMENT_WITHDRAWN', 'SUPPRESSION_WINDOW_SCHEDULED',
      'SUPPRESSION_WINDOW_CHANGED', 'SUPPRESSION_WINDOW_ENDED', 'SUPPRESSION_WINDOW_CANCELLED'],
  },
  {
    label: 'Automations',
    actions: ['AUTOMATION_CREATED', 'AUTOMATION_CHANGED', 'AUTOMATION_ENABLED', 'AUTOMATION_DISABLED',
      'AUTOMATION_DELETED', 'AUTOMATION_BLUEPRINT_CREATED', 'AUTOMATION_BLUEPRINT_CHANGED', 'AUTOMATION_BLUEPRINT_DELETED'],
  },
  { label: 'Subscriptions', actions: ['EVENT_SUBSCRIPTION_ADDED', 'EVENT_SUBSCRIPTION_CHANGED', 'EVENT_SUBSCRIPTION_REMOVED'] },
  {
    label: 'Imported vocabularies',
    actions: ['SITE_VOCABULARY_IMPORTED', 'SITE_VOCABULARY_REMOVED', 'SITE_VOCABULARY_SHARING_CHANGED'],
  },
  { label: 'Site templates', actions: ['SITE_TEMPLATE_ADDED', 'SITE_TEMPLATE_REMOVED'] },
  {
    label: 'Capture and playback',
    actions: ['CAPTURE_STARTED', 'CAPTURE_STOPPED', 'CAPTURE_RECORDED', 'CAPTURE_UPLOADED',
      'CAPTURE_DELETED', 'PLAYBACK_STARTED', 'PLAYBACK_STOPPED'],
  },
  {
    label: 'People and access',
    actions: ['PERSON_ADDED', 'ROLE_GRANTED', 'ROLE_REVOKED', 'ACCESS_REMOVED', 'ACCESS_RESTORED',
      'PASSWORD_SET', 'DISPLAY_NAME_CHANGED', 'EMAIL_CHANGED', 'SESSIONS_ENDED', 'MFA_RESET', 'PICTURE_REMOVED'],
  },
  {
    label: 'Apps',
    actions: ['APP_REGISTERED', 'APP_REMOVED', 'APP_RESTORED', 'APP_GRANT_CHANGED', 'APP_APPROVED', 'APP_APPROVAL_REVOKED'],
  },
  {
    label: 'Machine identities and credentials',
    actions: ['PRINCIPAL_REVOKED', 'PRINCIPAL_REINSTATED', 'PRINCIPAL_DESCRIBED', 'TOKEN_MINTED',
      'TOKEN_REVOKED', 'CREDENTIAL_ISSUED', 'SIGNING_KEY_ISSUED'],
  },
  {
    label: 'Backups',
    actions: ['BACKUP_REQUESTED', 'BACKUP_CANCELLED', 'BACKUP_RELEASED', 'BACKUP_TAKEN', 'BACKUP_FAILED',
      'BACKUP_PRUNED'],
  },
  { label: 'Reads', actions: ['SERVICE_LOGS_READ', 'CREDENTIAL_SHOWN', 'CAPTURE_DOWNLOAD_ISSUED', 'EXPORTED', 'TELEMETRY_EXPORTED'] },
];

/**
 * The classes `audit_event_class()` (0228) sorts Audit Trail events into, in the legend's order.
 * The words are the server's, and the address's (`?class=lifecycle,read`). Mirror check 44 holds
 * them to the function and its indexes.
 */
export const AUDIT_TRAIL_CLASSES = ['created', 'operational', 'configuration', 'lifecycle', 'read'];

/**
 * Which kinds each action is written for, and the classes such a row can be in: the database's
 * `audit_trail_action_kinds()` (0229), row for row, as `[action, tables, classes]`. Mirror check 43
 * holds the two together. The Audit Trail's filters narrow by it: chosen kinds hide the actions
 * none of them can have, chosen actions the kinds none of them apply to, and chosen classes the
 * actions none of them can hold.
 */
export const AUDIT_TRAIL_ACTION_KINDS = [
  // The audit trigger, on every table it is attached to.
  ['INSERT', ['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'], ['created']],
  ['INSERT', ['device_submodels', 'system_settings', 'service_principals', 'broker_accounts'], ['configuration']],
  ['UPDATE', ['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
    ['operational', 'configuration', 'lifecycle']],
  ['UPDATE', ['device_submodels', 'system_settings'], ['configuration']],
  ['DELETE', ['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'], ['lifecycle']],
  ['DELETE', ['device_submodels', 'system_settings', 'broker_accounts'], ['configuration']],
  // The plant and the model.
  ['SCHEMA_REJECTION', ['devices'], ['configuration']],
  ['PROPOSAL_APPLIED', ['areas', 'cells', 'devices', 'device_nameplate', 'gateways', 'schemas'],
    ['operational', 'configuration', 'lifecycle']],
  ['PROPOSAL_EXPIRED', ['change_proposals'], ['operational', 'configuration', 'lifecycle']],
  ['EXPORTED', ['devices'], ['read']],
  // Readings exported from History (0279), in the one lane for readings.
  ['TELEMETRY_EXPORTED', ['telemetry'], ['read']],
  ['FLOW_DEPLOYED', ['gateways'], ['operational', 'configuration', 'lifecycle']],
  ['CREDENTIAL_ISSUED', ['gateways'], ['operational', 'configuration', 'lifecycle']],
  ['CREDENTIAL_SHOWN', ['gateways'], ['read']],
  // Capture and playback.
  ['CAPTURE_STARTED', ['capture_jobs'], ['created']],
  ['CAPTURE_STOPPED', ['capture_jobs'], ['operational']],
  ['CAPTURE_RECORDED', ['captures'], ['created']],
  ['CAPTURE_UPLOADED', ['captures'], ['created']],
  ['CAPTURE_DOWNLOAD_ISSUED', ['captures'], ['read']],
  ['CAPTURE_DELETED', ['captures'], ['lifecycle']],
  ['PLAYBACK_STARTED', ['playback_jobs'], ['created']],
  ['PLAYBACK_STOPPED', ['playback_jobs'], ['operational']],
  // People and access, in the person's lane.
  ['PERSON_ADDED', ['user_roles'], ['configuration']],
  ['ROLE_GRANTED', ['user_roles'], ['configuration']],
  ['ROLE_REVOKED', ['user_roles'], ['configuration']],
  ['ACCESS_REMOVED', ['user_roles'], ['configuration']],
  ['ACCESS_RESTORED', ['user_roles'], ['configuration']],
  ['PASSWORD_SET', ['user_roles'], ['configuration']],
  ['DISPLAY_NAME_CHANGED', ['user_roles'], ['configuration']],
  ['EMAIL_CHANGED', ['user_roles'], ['configuration']],
  ['SESSIONS_ENDED', ['user_roles'], ['configuration']],
  ['MFA_RESET', ['user_roles'], ['configuration']],
  ['PICTURE_REMOVED', ['user_roles'], ['configuration']],
  ['APP_APPROVED', ['user_roles'], ['configuration']],
  ['APP_APPROVAL_REVOKED', ['user_roles'], ['configuration']],
  // Apps, in the app's lane.
  ['APP_REGISTERED', ['oauth_clients'], ['configuration']],
  ['APP_REMOVED', ['oauth_clients'], ['configuration']],
  ['APP_RESTORED', ['oauth_clients'], ['configuration']],
  ['APP_GRANT_CHANGED', ['oauth_clients'], ['configuration']],
  // Machine identities and credentials.
  ['PRINCIPAL_REVOKED', ['service_principals'], ['configuration']],
  ['PRINCIPAL_REINSTATED', ['service_principals'], ['configuration']],
  ['PRINCIPAL_DESCRIBED', ['service_principals'], ['configuration']],
  ['TOKEN_MINTED', ['service_principals'], ['configuration']],
  ['TOKEN_REVOKED', ['service_principals'], ['configuration']],
  // Backups: the request, then the backup it took.
  ['BACKUP_REQUESTED', ['backup_jobs'], ['configuration']],
  ['BACKUP_CANCELLED', ['backup_jobs'], ['configuration']],
  ['BACKUP_FAILED', ['backup_jobs'], ['configuration']],
  ['BACKUP_TAKEN', ['backups'], ['configuration']],
  ['BACKUP_RELEASED', ['backups'], ['configuration']],
  ['BACKUP_PRUNED', ['backups'], ['configuration']],
  // The System page.
  ['SERVICE_LOGS_READ', ['service_logs'], ['read']],
  // Alerts, in the alert's lane, or a machine identity's alert in the identity's.
  ['ALERT_ACKNOWLEDGED', ['platform_alerts', 'service_principals'], ['operational']],
  ['ALERT_ACKNOWLEDGEMENT_WITHDRAWN', ['platform_alerts', 'service_principals'], ['operational']],
  // A suppression window's acts, in its subject's lane.
  ['SUPPRESSION_WINDOW_SCHEDULED', ['devices', 'gateways', 'cells'], ['operational', 'configuration', 'lifecycle']],
  ['SUPPRESSION_WINDOW_CHANGED', ['devices', 'gateways', 'cells'], ['operational', 'configuration', 'lifecycle']],
  ['SUPPRESSION_WINDOW_ENDED', ['devices', 'gateways', 'cells'], ['operational', 'configuration', 'lifecycle']],
  ['SUPPRESSION_WINDOW_CANCELLED', ['devices', 'gateways', 'cells'], ['operational', 'configuration', 'lifecycle']],
  // An automation's acts, in its own lane.
  ['AUTOMATION_CREATED', ['automations'], ['created']],
  ['AUTOMATION_CHANGED', ['automations'], ['configuration']],
  ['AUTOMATION_ENABLED', ['automations'], ['operational']],
  ['AUTOMATION_DISABLED', ['automations'], ['operational']],
  ['AUTOMATION_DELETED', ['automations'], ['lifecycle']],
  // A blueprint's acts, in its own lane.
  ['AUTOMATION_BLUEPRINT_CREATED', ['automation_blueprints'], ['created']],
  ['AUTOMATION_BLUEPRINT_CHANGED', ['automation_blueprints'], ['configuration']],
  ['AUTOMATION_BLUEPRINT_DELETED', ['automation_blueprints'], ['lifecycle']],
  // The webhook's signing key, issued or rotated, in the webhook's lane.
  ['SIGNING_KEY_ISSUED', ['notification_channels'], ['configuration']],
  // A subscription's acts, each in its own lane among the channels.
  ['EVENT_SUBSCRIPTION_ADDED', ['notification_channels'], ['configuration']],
  ['EVENT_SUBSCRIPTION_CHANGED', ['notification_channels'], ['configuration']],
  ['EVENT_SUBSCRIPTION_REMOVED', ['notification_channels'], ['configuration']],
  // A site's imported vocabulary, in its own lane.
  ['SITE_VOCABULARY_IMPORTED', ['site_vocabularies'], ['created']],
  ['SITE_VOCABULARY_REMOVED', ['site_vocabularies'], ['lifecycle']],
  ['SITE_VOCABULARY_SHARING_CHANGED', ['site_vocabularies'], ['configuration']],
  // A template the site added, in its own lane.
  ['SITE_TEMPLATE_ADDED', ['site_templates'], ['created']],
  ['SITE_TEMPLATE_REMOVED', ['site_templates'], ['lifecycle']],
];

/**
 * The roles the `audit_trail_select_security` policy admits to the security domain. The asset
 * domain is readable by every role that holds `audit_trail:read`.
 */
export const AUDIT_TRAIL_SECURITY_ROLES = ['Administrator', 'Auditor'];

/**
 * The entity types a role may ask the Audit Trail for. A kind the policy would return no rows
 * for is left out of the filter, so a Shopfloor_Manager is not offered a lane that always reads
 * "no events". An unknown role (still loading) is offered everything.
 */
export function auditTrailEntityTypesFor(userRole) {
  if (!userRole || AUDIT_TRAIL_SECURITY_ROLES.includes(userRole)) return AUDIT_TRAIL_ENTITY_TYPES;
  return AUDIT_TRAIL_ENTITY_TYPES.filter(e => e.domain !== 'security');
}

/** Stored `entity_type` -> the UI's spelling. What the timeline reads rows through. */
export const ENTITY_KIND_BY_TABLE = Object.fromEntries(
  AUDIT_TRAIL_ENTITY_TYPES.map(e => [e.table, e.kind])
);

/** The UI's spelling -> stored `entity_type`. What a filter has to become before it is a query. */
export const ENTITY_TABLE_BY_KIND = Object.fromEntries(
  AUDIT_TRAIL_ENTITY_TYPES.map(e => [e.kind, e.table])
);

/** How many rows one search on the Entities page answers: find_entities()' own default (0321). */
export const ENTITY_FIND_LIMIT = 200;

/**
 * Every tab id the router will accept. This list and `TABS` in navigation.jsx must agree:
 * `handleNavClick` returns early on an id that is not here, so a tab declared there and forgotten
 * here renders and does nothing when clicked. `appRouting.test.jsx` asserts the two match.
 */
export const VALID_TABS = [
  'site-map', 'history', 'approvals', 'areas', 'cells', 'gateways', 'devices', 'audit-trail', 'schemas', 'metrics', 'automations', 'vocabulary', 'system',
  'capture', 'entities', 'cold-storage', 'access-control', 'backups', 'settings',
  'profile'
];

// Realtime rollout flag and the polling intervals paired with it. REALTIME_ENABLED gates every
// supabase.channel() subscription; off, the tabs fall back to the 3s poll. With Realtime on,
// polling becomes a reconciliation loop rather than the refresh mechanism, and it is kept because
// Realtime has no replay and usePolling carries the backoff (hooks/useRealtimeTable.js).
export const REALTIME_ENABLED = readFlag('VITE_ENABLE_REALTIME');
export const POLL_INTERVAL_MS = 3000;
const RECONCILE_INTERVAL_MS = 60000;

/**
 * Where the Report Bug button files an issue. Configurable so a fork's reports do not land on the
 * upstream tracker. A fallback is kept, unlike VITE_SUPABASE_URL: a wrong-but-present default is
 * recoverable, and a dead reporting button hides every other defect.
 */
export const GITHUB_REPO_URL = readSetting(
  'VITE_GITHUB_REPO_URL',
  'https://github.com/Harri-Llewelyn/Aber'
).replace(/\/+$/, '');

/**
 * Grafana, as the browser reaches it, for the "View in Grafana" action in a built-in alert's drawer. The
 * default is 3002 (`npm run dev:forward` puts it there; the frontend has 3000). Same value as
 * GRAFANA_PUBLIC_URL, which the seed registers as the OAuth redirect origin, so a deployment that
 * moves Grafana sets both. A fallback is kept for the reason GITHUB_REPO_URL keeps one.
 */
export const GRAFANA_URL = readSetting('VITE_GRAFANA_URL', 'http://localhost:3002')
  .replace(/\/+$/, '');

/**
 * Supabase Studio's door, as the browser reaches it, or null where the chart runs no Studio. Not a
 * link (Studio is reached from the System page); this exists for sign-out alone
 * (`utils/studioSignOut.js`). The fallback matches STUDIO_PUBLIC_URL's, `127.0.0.1` and not
 * `localhost`: cookies key on host, so a session opened on one cannot be ended on the other.
 */
export const STUDIO_URL = studioDoorUrl('http://127.0.0.1:54323')?.replace(/\/+$/, '') ?? null;

/**
 * The forge's door, as the browser reaches it (GITEA_ROOT_URL on the server side). A link as
 * well as a sign-out. The fallback is the port `npm run dev:forward` uses.
 */
export const GITEA_URL = readSetting('VITE_GITEA_URL', 'http://localhost:3003')
  .replace(/\/+$/, '');

/**
 * The i3X server's origin as a client reaches it, without `/v1`, for the Issue Token dialog's
 * setups. Blank in a built bundle means no i3X server is published, and the dialog then leaves the
 * address out rather than name one that goes nowhere. Only the Vite dev server falls back, to the
 * port `npm run dev:forward` uses, as GRAFANA_URL does. Read per call, so a test can set it.
 */
export const i3xUrl = () =>
  readSetting('VITE_I3X_URL', import.meta.env.DEV ? 'http://localhost:8090' : '').replace(/\/+$/, '');

/**
 * The organisation every gateway repository lives in. Named here and in
 * supabase/functions/_shared/forge.ts, and the two must agree. A repository is
 * `<organisation>/gateway-<sparkplug_id>`.
 */
export const FORGE_ORGANISATION = 'gateways'

/**
 * Whether Aber's own evaluator raised an alert: its fingerprint starts `condition:`, the prefix
 * automation_alert_fingerprint() composes (0255). Grafana has no rule for one.
 */
export const isAutomationAlert = (alert) => String(alert?.fingerprint ?? '').startsWith('condition:')

/**
 * The Grafana page for the rule that raised a `platform_alerts` row: the rule itself by its
 * `rule_uid`, which the webhook keeps. A row written before the column existed has none, and opens
 * the alert list searched by the rule's name. That search reads rule definitions, so a
 * `label:sparkplug_id=` filter (a label on evaluated series) would match nothing. An alert an
 * automation raised has no rule there, and answers null.
 *
 * Only the Built-in tab calls this: its drawer's View in Grafana, and the notice for a uid no built-in
 * rule has. Every other surface that shows a platform alert opens that drawer instead (builtInAlertUrl
 * in routes.js), and a test holds it to that.
 */
export const grafanaAlertUrl = (alert) => {
  if (isAutomationAlert(alert)) return null
  const { rule_uid: ruleUid, alert_name: alertName } = alert ?? {};
  if (ruleUid) return `${GRAFANA_URL}/alerting/grafana/${encodeURIComponent(ruleUid)}/view`;
  return alertName
    ? `${GRAFANA_URL}/alerting/list?search=${encodeURIComponent(`rule:"${alertName}"`)}`
    : `${GRAFANA_URL}/alerting/list`;
};

/**
 * One panel of a provisioned dashboard, opened on its own: `/d/<uid>?viewPanel=<id>`. The uid and
 * the panel id are the dashboard JSON's, which stay stable when a dashboard is edited or renamed.
 */
export const grafanaPanelUrl = ({ uid, panel }) =>
  `${GRAFANA_URL}/d/${encodeURIComponent(uid)}?viewPanel=${encodeURIComponent(panel)}`;

// How often tabs that render wall-clock-derived state re-render (hooks/useClockTick.js). A
// gateway going quiet writes nothing, so it emits no Realtime event; 15s keeps STALE detection
// close to the polling behaviour at no network cost.
export const STALENESS_TICK_MS = 15000;

/** Refresh interval a tab should use given whether Realtime is carrying its updates. */
export const refreshInterval = (realtimeEnabled = REALTIME_ENABLED) =>
  (realtimeEnabled ? RECONCILE_INTERVAL_MS : POLL_INTERVAL_MS);
