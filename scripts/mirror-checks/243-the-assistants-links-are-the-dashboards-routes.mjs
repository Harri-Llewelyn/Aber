import { need, ok, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 243. A link in an assistant tool's answer opens what the same link in the dashboard opens. The
// tools build their dashboard URLs in Python (class Links in i3x/assistant_tools.py) and the
// dashboard builds its own in frontend/src/routes.js. Each Python link is held to the routes.js
// export it copies: the same page and tab, and only query keys that page reads. A link that drifts
// still answers 200, on the wrong page or with a filter nobody reads.
// -------------------------------------------------------------------------------------------------

const PAIRS = {
  held_device: 'heldDeviceUrl',
  gateways_down: 'offlineGatewaysUrl',
  schema: 'schemaUrl',
  metric: 'metricSearchUrl',
  trail: 'trailUrl',
  trail_event: 'auditEventUrl',
  changes_by: 'changesByUrl',
  built_in_rule: 'builtInRuleUrl',
  automation_for_trigger: 'automationForTriggerUrl',
};

const ASSETS = { area: 'areaUrl', cell: 'cellUrl', gateway: 'gatewayUrl', device: 'deviceUrl' };

// A Python dict's keys, and a JavaScript object's, shorthand ones included.
const pythonKeys = (text) => [...(text || '').matchAll(/"(\w+)":/g)].map((m) => m[1]);
const routeKeys = (text) => text.split(',').map((part) => part.match(/^\s*(\w+)\s*(?::|$)/))
  .filter(Boolean).map((m) => m[1]);

const agree = (label, python, browser) => {
  if (python === browser) ok.push(`assistantLinks: ${label} = ${JSON.stringify(python)}`);
  else problems.push(`assistantLinks: ${label} disagree — Python has ${JSON.stringify(python)}, routes.js has ${JSON.stringify(browser)}`);
};

export default function check() {
  const py = read('i3x/assistant_tools.py').replace(/\r\n/g, '\n');
  const js = read('frontend/src/routes.js').replace(/\r\n/g, '\n');
  const links = need(py, /\nclass Links:\n([\s\S]*?)\n\n\n/, 'class Links in i3x/assistant_tools.py');
  const tabs = need(read('frontend/src/constants.js'), /export const VALID_TABS = \[([^\]]*)\]/,
    'VALID_TABS in frontend/src/constants.js');
  if (!links || !tabs) return;
  const validTabs = [...tabs[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]);

  // The text from `start` to the next definition, or '' when `start` is not there.
  const from = (text, start, next) => {
    const at = text.indexOf(start);
    if (at < 0) return '';
    const end = text.indexOf(next, at + start.length);
    return text.slice(at, end < 0 ? undefined : end);
  };
  const pythonCall = (method) => {
    const m = need(from(links[1], `def ${method}(`, '\n    def '),
      /^def \w+\([^)]*\)[^\n]*\n(?:\s*#[^\n]*\n)*\s+return self\._page\("([\w-]+)"(?:, \{([^}]*)\})?(?:, "([\w-]+)")?\)/,
      `Links.${method} in i3x/assistant_tools.py`);
    return m && { page: m[1], keys: pythonKeys(m[2]), tab: m[3] || '', body: m[2] || '' };
  };
  const routeCall = (name) => {
    const m = need(from(js, `export const ${name} = `, '\nexport '),
      /^export const \w+ = \([^)]*\) =>\s*pageUrl\('([\w-]+)', \{([^}]*)\}(?:, '([\w-]+)')?\)/,
      `${name} in frontend/src/routes.js`);
    return m && { page: m[1], keys: routeKeys(m[2]), tab: m[3] || '', body: m[2] };
  };
  const compareCall = (label, python, browser) => {
    agree(`${label} page`, python.page, browser.page);
    agree(`${label} tab`, python.tab, browser.tab);
    const unread = python.keys.filter((key) => !browser.keys.includes(key));
    if (unread.length) problems.push(`assistantLinks: ${label} writes ${unread.join(', ')}, which the page does not read`);
    else ok.push(`assistantLinks: ${label} keys ${python.keys.join(', ') || '(none)'} are read by the page`);
  };

  for (const [method, name] of Object.entries(PAIRS)) {
    const python = pythonCall(method);
    const browser = routeCall(name);
    if (python && browser) compareCall(`Links.${method} / ${name}`, python, browser);
    if (method === 'gateways_down' && python && browser) {
      agree('the statuses a gateway that is down has', python.body.match(/"status": "([A-Z,]+)"/)?.[1],
        [...browser.body.matchAll(/'([A-Z]+)'/g)].map((m) => m[1]).join(','));
    }
  }

  const asset = need(links[1], /def asset\([^)]*\)[^\n]*\n\s+return self\._page\((\{[^}]*\})\.get\(kind, "([\w-]+)"\),\s*\{([^}]*)\}\)/,
    'Links.asset in i3x/assistant_tools.py');
  if (asset) {
    const pages = Object.fromEntries([...asset[1].matchAll(/"(\w+)": "([\w-]+)"/g)].map((m) => [m[1], m[2]]));
    for (const [kind, name] of Object.entries(ASSETS)) {
      const browser = routeCall(name);
      if (browser) {
        compareCall(`Links.asset(${kind}) / ${name}`, { page: pages[kind] || asset[2], keys: pythonKeys(asset[3]), tab: '' },
          browser);
      }
    }
  }

  const history = need(links[1], /def device_history\([^)]*\)[^\n]*\n\s+return f"\{self\.base\}([\w/-]+)\{/,
    'Links.device_history in i3x/assistant_tools.py');
  const historyRoute = need(js, /export const deviceHistoryUrl = \([^)]*\) => `([\w/-]+)\$\{/, 'deviceHistoryUrl in frontend/src/routes.js');
  if (history && historyRoute) agree('Links.device_history / deviceHistoryUrl path', history[1], historyRoute[1]);

  for (const m of links[1].matchAll(/self\._page\("([\w-]+)"/g)) {
    if (!validTabs.includes(m[1])) problems.push(`assistantLinks: Links opens /${m[1]}, which is not in VALID_TABS`);
  }
  const coldStorage = pythonCall('cold_storage');
  if (coldStorage) {
    agree('Links.cold_storage is a page the router accepts', validTabs.includes(coldStorage.page), true);
    agree('Links.cold_storage tab, none for a page of its own', coldStorage.tab, '');
  }
}
