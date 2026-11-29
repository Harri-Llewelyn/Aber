import { libTests, testFilesInTree } from '../lib-tests.mjs';
import { fail, pass, read, REPO } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 632. A lib test's before hook is inside a describe, never at the root of its file. When a name
// pattern matches none of a file's tests, Node 24 runs a root-level after without waiting for the
// root-level before, so whatever the before goes on to start outlives the after meant to stop it,
// and `npm run test:lib -- --test-name-pattern=...` can run on with no end. A describe runs neither
// hook when none of its tests runs.
// -------------------------------------------------------------------------------------------------
const ROOT_BEFORE = /^before\s*\(/m;

export default function check() {
  const files = libTests(testFilesInTree(REPO));
  const found = files.filter((f) => ROOT_BEFORE.test(read(f)));
  if (found.length) {
    fail(`a lib test has a before hook at the root of its file: ${found.join(', ')}\n` +
      '      Move the hook, its after and the tests that need them into one describe, which runs neither\n' +
      '      hook when a name pattern matches none of its tests, as scripts/gateway-credential-service.test.mjs does.');
  } else {
    pass(`none of the ${files.length} lib test files has a before hook at its root, so a name pattern that skips a file starts nothing in it`);
  }
}
