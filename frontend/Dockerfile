# check=skip=SecretsUsedInArgOrEnv
#
# THAT SKIP IS NARROW AND THE REASONING IS AT THE ARG BLOCK BELOW. In short: the rule matches on
# the NAME (`..._KEY`), and a Supabase anon key is not a secret -- it is a public, RLS-gated JWT
# whose entire purpose is to be served to browsers. Do not widen this to other rules, and if you
# add an ARG here, add it to FRONTEND_BUILD_ARGS in scripts/check-docs-drift.mjs, which exists to
# stop this line quietly covering a future ARG that IS sensitive.

# Stage 1: Build Vite application
FROM node:24.22.3-alpine3.24 AS builder
# Opt this stage into the release's SBOM scan (release.yml builds with `sbom: true`). The shipped
# image is nginx plus a minified bundle that carries no manifest of what was compiled into it, so
# the final filesystem's SBOM would list Alpine and nginx and none of the npm tree the bundle IS.
# BuildKit scans a build stage only when the stage itself declares this ARG; it changes nothing in
# either stage's filesystem. The stage's document lists devDependencies too, which overstates
# rather than omits. Not a VITE_ variable, so it reaches no bundle.
ARG BUILDKIT_SBOM_SCAN_STAGE=true
# The stage mirrors the repository: this context at /app/frontend and the help pages at /app/help,
# so src/help/index.js's `../../../help/pages` resolves here as it does in a checkout.
WORKDIR /app/frontend

COPY package*.json ./
RUN npm ci

# `help` is a named build context, the repository's help/ folder: pass `--build-context help=./help`
# (release.yml `build-contexts`, scripts/dev-cluster.mjs, the runbook). Without it BuildKit reads
# `help` as an image name and the build stops at this line with `pull access denied`.
COPY --from=help . /app/help
COPY . .

# TWO WAYS TO CONFIGURE THIS IMAGE, and the build arg below picks between them.
#
#   1. BAKED (the default for a bare build). The values below are inlined into the bundle by
#      Vite. Simple, and correct when the image is built against the stack it serves.
#
#   2. RUNTIME (VITE_RUNTIME_CONFIG=true, and what the chart uses). Nothing is baked; the
#      deployment mounts a ConfigMap over /usr/share/nginx/html/config.js and src/config.js reads
#      it from window.__ABER_CONFIG__ at load. This is what allows ONE image to serve any
#      environment, which a baked bundle cannot do.
#
# Both paths run the same code -- src/config.js prefers the runtime value and falls through to the
# baked one -- so a runtime-config image handed a config.js is fully configured, and a baked image
# with the shipped no-op placeholder behaves exactly as it did before runtime config existed.
# NO `ENV` MIRRORS BELOW, AND NONE ARE NEEDED. An `ARG` is already exposed to `RUN` as an
# environment variable, and it is inherited by child processes -- so Vite reads these from
# `process.env` during `npm run build` exactly as it did when each line had an `ENV` twin. The
# twins were pure duplication, and each one also raised its own `SecretsUsedInArgOrEnv` warning.
#
# WHY THE REMAINING `ARG VITE_SUPABASE_PUBLISHABLE_KEY` WARNING IS SKIPPED RATHER THAN FIXED.
#
# BuildKit's rule matches the NAME, not the value: anything ending `_KEY`, `_TOKEN` or `_SECRET`
# trips it. The publishable key is not a secret. The gateway translates it to the `anon` role,
# which is useful only in combination with the RLS policies that gate every table -- its whole
# purpose is to be handed to every browser that loads the app. Treating it as a build secret would
# mean it could not be inlined into the bundle, which is the one thing it exists to do. The name
# cannot be changed either: Vite inlines by exact `VITE_`-prefixed name.
#
# Verified, so the skip rests on facts rather than on the argument above:
#   - `docker inspect` on the FINAL image shows no `VITE_*` variable in `Config.Env`, on either
#     build path. Stage 2 is a fresh `FROM` of nginx that copies only `/app/frontend/dist`, so
#     nothing from this stage's environment survives the stage boundary -- which is precisely the
#     leak the rule guards against, already closed by the structure.
#   - The PUBLISHED image passes no key at all. release.yml builds with `VITE_RUNTIME_CONFIG=true`
#     and nothing else, and a JWT-shaped grep over the served bundle finds nothing.
#   - On the baked path the value does reach the bundle. That is what baking means, and it is the
#     same exposure as serving the app at all.
ARG VITE_RUNTIME_CONFIG=false
ARG VITE_SUPABASE_URL
# Public by construction: readable in any built bundle, which is why it is a build ARG rather
# than a secret.
ARG VITE_SUPABASE_PUBLISHABLE_KEY
# Gates every supabase.channel() subscription.
ARG VITE_ENABLE_REALTIME
# Where the Report Bug button files issues. Unset is survivable -- constants.js falls back to
# this repository -- but a fork that leaves it unset sends its reports to the wrong tracker.
ARG VITE_GITHUB_REPO_URL
# Where "View in Grafana" points from an active alert. Unset is survivable -- constants.js falls back
# to localhost:3002 -- but a deployment that has moved Grafana gets a dead link.
ARG VITE_GRAFANA_URL
# Supabase Studio's door, used ONLY to end Studio's own session when the user signs out -- the
# gateway holds that session, not this bundle, so nothing else here ends it. Unset is survivable:
# constants.js falls back to 127.0.0.1:54323, the port `npm run dev:forward` publishes and
# unreachable anywhere else. The HOST must match STUDIO_PUBLIC_URL's, not merely the port -- see
# constants.js.
ARG VITE_STUDIO_URL
# The forge's door -- the gateway drawer links to a gateway's repository under it, and sign-out ends
# the session the gateway holds there. Unset is survivable: constants.js falls back to
# localhost:3003, the port `npm run dev:forward` publishes and nowhere else. HOST must match
# GITEA_ROOT_URL's.
ARG VITE_GITEA_URL
# Storage bucket names, matching STORAGE_BUCKET / CAPTURE_BUCKET in scripts/storage-init.mjs. Unset
# is the ordinary case: src/api.js defaults to the same names those default to. They are build args
# at all so a deployment that RENAMED a bucket can move the dashboard with everything else, rather
# than leaving it reading the old name and 404ing on upload.
ARG VITE_MODEL_3D_BUCKET
# The version shown in the account menu (issue #57). UNLIKE EVERY OTHER ARG HERE, this one has no
# runtime-config twin: a version is a property of this artefact, not of the environment it is
# deployed into, so allowing a ConfigMap to override it would let an install claim a version its
# bundle is not. It must be passed IN because the build context is ./frontend -- there is no .git
# here for vite.config.js to read, which is exactly why that file tries the environment first.
# Unset yields "unknown", which the UI shows verbatim rather than inventing a number.
ARG VITE_APP_VERSION

# The .gz beside each built text file is what nginx sends a client that accepts gzip (nginx.conf,
# gzip_static), so it is written here, once, rather than by nginx on every request.
RUN npm run build && node precompress.mjs dist

# Stage 2: Serve static production assets using NGINX
FROM nginx:1.31.9-alpine3.24

# Alpine packages from the base, taken to the current fixes the distribution ships: a fix Alpine ships
# between two base cuts reaches the release rather than waiting for the next base (#347).
RUN apk upgrade --no-cache
# THE OS PACKAGES' LICENCES: every Alpine package with its licence, and the written offer of the
# copyleft ones' source, written to /usr/share/licenses/ after the last apk step so the list is what
# the image ships (NOTICE.md). The script comes through the named context `licenses`
# (`--build-context licenses=./licenses`), since this context is frontend/.
COPY --from=licenses os-packages.sh /tmp/os-packages.sh
RUN sh /tmp/os-packages.sh && rm /tmp/os-packages.sh
# nginx.conf is a template: the base image's entrypoint renders /etc/nginx/templates/*.template into
# conf.d at start, substituting only the variables the filter names (nginx's own $uri stays). The
# stock default.conf goes, so a skipped render serves nothing rather than nginx's welcome page.
ENV NGINX_ENVSUBST_FILTER=^ABER_ \
    ABER_STRICT_TRANSPORT_SECURITY=""
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/templates/default.conf.template
# Read by nginx as it is, not rendered: the chart mounts its rendered policy over it.
COPY content-security-policy.conf /etc/nginx/aber/content-security-policy.conf
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

# NON-ROOT: nginx starts as its own user (101) rather than starting as root and dropping to it. The
# master writes its pid to /tmp, creates its temp directories in /var/cache/nginx, and the entrypoint
# renders the template into conf.d, so those two directories are nginx's. The port is above 1024.
RUN sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && chown -R 101:101 /var/cache/nginx /etc/nginx/conf.d
USER 101:101

EXPOSE 3000
CMD ["nginx", "-g", "daemon off;"]
