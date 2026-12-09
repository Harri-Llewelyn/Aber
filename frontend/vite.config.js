import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { modelViewerDecoders } from './modelViewerDecoders.js'
import { helpCorpus } from './helpCorpus.js'
import { appPreload } from './appPreload.js'

/**
 * The version this bundle reports in the account menu (issue #57).
 *
 * TWO SOURCES, IN THIS ORDER, and the order is the whole design:
 *
 *   1. `VITE_APP_VERSION` from the environment. This is the ONLY source a container build has.
 *      frontend/Dockerfile's context is `./frontend`, so `.git` is not in the build at all and
 *      the command below cannot run -- the value has to be handed in from outside.
 *   2. `git describe`, for `npm run dev` and any build run from a working tree. This is what makes
 *      a developer's build label itself without anyone remembering to set a variable.
 *
 * `--tags` counts lightweight tags, `--match 'v[0-9]*'` takes release tags only (the GPL
 * source-mirror releases are `gpl-sources-…` tags, which name no version), `--always` degrades to a
 * bare commit id rather than failing on a repository with no tag yet, and `--dirty` marks a build
 * made over uncommitted edits -- which is precisely the build whose identity is otherwise a lie.
 * scripts/dev-cluster.mjs's DESCRIBE_ARGS is the same list, held equal by its test.
 *
 * FAILURE IS NOT FATAL AND IS NOT DISGUISED. No git, no repository, no tags: the version resolves
 * to `unknown` and src/version.js renders that as the answer. A build that cannot know its version
 * must not invent one -- see the note there.
 */
function resolveAppVersion() {
  const supplied = process.env.VITE_APP_VERSION
  if (typeof supplied === 'string' && supplied.trim() !== '') return supplied.trim()

  try {
    // execFileSync, not execSync: no shell, so nothing here is interpolated into a command line.
    return execFileSync('git', ['describe', '--tags', '--match', 'v[0-9]*', '--always', '--dirty'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || 'unknown'
  } catch {
    return 'unknown'
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), '')

  // Fail the build when the bundle would carry no Supabase configuration AND no runtime source is
  // declared -- the combination that produces an image which throws on first load.
  //
  // VITE_RUNTIME_CONFIG=true is the deliberate opt-out: a Kubernetes image bakes nothing and gets
  // its configuration from the /config.js a ConfigMap mounts at deploy time (see src/config.js).
  // Without this escape hatch that build would have to be fed dummy values purely to get past the
  // check, which is worse than not checking -- the dummies end up in the bundle as a fallback that
  // masks a missing ConfigMap instead of surfacing it.
  if (command === 'build') {
    const runtimeConfig =
      (env.VITE_RUNTIME_CONFIG || process.env.VITE_RUNTIME_CONFIG || '').toLowerCase() === 'true'
    const supabaseUrl = env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const supabasePublishableKey =
      env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY
    if (!runtimeConfig && (!supabaseUrl || !supabasePublishableKey)) {
      throw new Error(
        '[FATAL] Production build failed: the VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY ' +
          'environment variables are required. Set VITE_RUNTIME_CONFIG=true instead to build a ' +
          'bundle that is configured at deploy time through /config.js.'
      )
    }
  }

  return {
    plugins: [react(), modelViewerDecoders(), helpCorpus(), appPreload()],
    build: {
      // @google/model-viewer is a 1 MB chunk, loaded only when a device's 3D model view is opened.
      chunkSizeWarningLimit: 1100,
      // Legal comments stay: the copied icons' ISC/MIT notices and npm's must travel (NOTICE.md).
      rolldownOptions: { output: { comments: { legal: true } } },
    },
    // Injected rather than left to Vite's own VITE_* inlining, because the git fallback above has
    // no environment variable behind it -- `define` is what lets one spelling in the app cover the
    // container build and the working-tree build alike.
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(resolveAppVersion()),
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      // src/help/index.js bundles ../help, which is outside this package: the dev server and
      // vitest refuse to load a file there unless it is allowed. `allow` replaces the default, so
      // the default (the workspace root) is named again beside it.
      fs: {
        allow: [searchForWorkspaceRoot(import.meta.dirname), resolve(import.meta.dirname, '../help')],
      },
    },
    preview: {
      host: '0.0.0.0',
      port: 3000,
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/test/setup.js',
    },
  }
})
