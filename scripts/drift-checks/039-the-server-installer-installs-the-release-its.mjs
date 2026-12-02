import { fail, gitignored, MARKDOWN, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 39. The server installer installs the release its URL names, with the cert-manager the manual
// steps apply. deploy/install.sh carries both versions as variables, and the documentation hands
// out its URL at a tag, so three things that are written separately have to agree: its version
// and Chart.yaml's, its cert-manager and every documented one, and the tag in every URL. The SHA-256
// each checks cert-manager.yaml against is held the same way, and every manual download is checked.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const INSTALLER = 'deploy/install.sh';
  const script = read(INSTALLER);
  const version = script.match(/^ABER_VERSION=["']?([^"'\s]+)["']?\s*$/m)?.[1];
  const certManager = script.match(/^CERT_MANAGER_VERSION=["']?([^"'\s]+)["']?\s*$/m)?.[1];
  const certManagerSum = script.match(/^CERT_MANAGER_SHA256=([0-9a-f]{64})\s*$/m)?.[1];
  const chart = read('deploy/helm/aber/Chart.yaml').match(/^version:\s*["']?([^"'\s]+)/m)?.[1];

  // Where a person applies cert-manager by hand, and the version the dev loop (and so CI) applies.
  // Each download by hand is followed by its `sha256sum -c` line.
  const CERT_MANAGER = /cert-manager\/releases\/download\/(v[\w.-]+)\/cert-manager\.yaml/g;
  const CHECKED = /\b([0-9a-f]{64}) {2}cert-manager\.yaml" \| sha256sum -c -/g;
  const pins = [];
  const sums = [];
  const unchecked = [];
  for (const file of ['help/site/install.md', 'help/site/running-the-server.md']) {
    let downloads = 0;
    read(file).split('\n').forEach((line, i) => {
      for (const m of line.matchAll(CERT_MANAGER)) { pins.push({ at: `${file}:${i + 1}`, version: m[1] }); downloads++; }
      for (const m of line.matchAll(CHECKED)) sums.push({ at: `${file}:${i + 1}`, sum: m[1] });
    });
    const checked = sums.filter((s) => s.at.startsWith(`${file}:`)).length;
    if (checked !== downloads) unchecked.push(`${file} downloads cert-manager.yaml ${downloads} time(s) and checks its SHA-256 ${checked} time(s)`);
  }
  const devSource = read('scripts/dev-cluster.mjs');
  const devLoop = devSource.match(/^const CERT_MANAGER_VERSION = '([^']+)'/m)?.[1];
  if (devLoop) pins.push({ at: 'scripts/dev-cluster.mjs (CERT_MANAGER_VERSION)', version: devLoop });
  const devSum = devSource.match(/^export const CERT_MANAGER_SHA256 = '([0-9a-f]{64})'/m)?.[1];
  if (devSum) sums.push({ at: 'scripts/dev-cluster.mjs (CERT_MANAGER_SHA256)', sum: devSum });

  const URL = /raw\.githubusercontent\.com\/Harri-Llewelyn\/Aber\/([^/\s]+)\/deploy\/install\.sh/g;
  const urls = [];
  for (const file of MARKDOWN.filter((f) => !gitignored(f))) {
    read(file).split('\n').forEach((line, i) => {
      for (const m of line.matchAll(URL)) urls.push({ at: `${file}:${i + 1}`, tag: m[1] });
    });
  }

  const wrong = [];
  if (!version || !certManager) {
    wrong.push(`${INSTALLER} no longer sets ABER_VERSION= and CERT_MANAGER_VERSION= on lines of their own; the extraction no longer matches`);
  }
  if (version && chart && version !== chart) {
    wrong.push(`${INSTALLER} installs ABER_VERSION=${version}, and Chart.yaml's version: is ${chart}. Change ABER_VERSION to ${chart}`);
  }
  if (!pins.some((p) => p.at.startsWith('help/site/install.md')) || !pins.some((p) => p.at.startsWith('help/site/running-the-server.md')) || !devLoop) {
    wrong.push('help/site/install.md, help/site/running-the-server.md or scripts/dev-cluster.mjs no longer names a cert-manager version; the extraction no longer matches');
  }
  const stalePins = pins.filter((p) => certManager && p.version !== certManager);
  if (stalePins.length) {
    wrong.push(
      `${INSTALLER} applies cert-manager ${certManager}, and ` +
        stalePins.map((p) => `${p.at} applies ${p.version}`).join(', ') +
        '. They move together: change whichever side is stale'
    );
  }
  if (!certManagerSum || !devSum) {
    wrong.push(`${INSTALLER} (CERT_MANAGER_SHA256=) or scripts/dev-cluster.mjs (export const CERT_MANAGER_SHA256 = '...') no longer pins cert-manager.yaml's SHA-256 on a line of its own; the extraction no longer matches`);
  }
  wrong.push(...unchecked);
  const staleSums = sums.filter((s) => certManagerSum && s.sum !== certManagerSum);
  if (staleSums.length) {
    wrong.push(
      `${INSTALLER} checks cert-manager.yaml against SHA-256 ${certManagerSum}, and ` +
        staleSums.map((s) => `${s.at} against ${s.sum}`).join(', ') +
        '. They move together, and with the version: download that release\'s cert-manager.yaml and run sha256sum on it'
    );
  }
  if (!urls.some((u) => u.at.startsWith('help/site/install.md'))) {
    wrong.push('help/site/install.md no longer gives the installer\'s URL (raw.githubusercontent.com/Harri-Llewelyn/Aber/<tag>/deploy/install.sh)');
  }
  for (const u of urls.filter((x) => chart && x.tag !== `v${chart}`)) {
    wrong.push(`${u.at} fetches the installer at ${u.tag}, and the release is ${chart} (Chart.yaml). Change the URL's tag to v${chart}`);
  }

  if (wrong.length) {
    fail('the server installer disagrees with what it installs or where it is fetched from:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(
      `the server installer installs ${version} (Chart.yaml's version), applies cert-manager ${certManager} as ` +
        `${pins.length} other place(s) do, checked against the SHA-256 ${sums.length} other place(s) pin, and ` +
        `${urls.length} documented URL(s) fetch it at v${version}`
    );
  }
}
