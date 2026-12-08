/**
 * The reads the tables outside the list pages make beyond the list pages' (tablesOutsideTheLists.jsx),
 * which a test file's `../api` mock adds as `vi.fn()`s. A module of its own, with no imports, so a
 * mock's factory can read it before anything it mocks is loaded.
 */
export const OUTSIDE_READS = [
  'listPeople', 'listUserAccounts', 'personSessionSummary', 'personSessions', 'listApps', 'appApprovals',
  'listGatewayCredentials', 'listBrokerInventory', 'listServicePrincipals', 'listServiceTokens',
  'listRevokedServiceTokens', 'listRevokedServicePrincipals', 'readAlertOccurrences', 'readAutomationBlueprints', 'readBuiltInAlerts',
  'listMySessions', 'listMyAppApprovals', 'listMyFactors', 'assuranceLevel', 'readServiceLogs',
]
