#!/bin/sh
# Aber's server installer: from a fresh Ubuntu machine to a running site and its first administrator.
#
#   curl -sfL https://raw.githubusercontent.com/Harri-Llewelyn/Aber/v<version>/deploy/install.sh | sudo sh -
#   ... | sudo sh -s -- --domain=aber.plant.example --admin-email=you@plant.example --site-name=plant1 --yes
#
# It does what help/site/install.md *Run it on a site* does by hand (steps 2 and 4 to 8); `--help` lists
# the flags. Every step skips what an earlier run finished, so running it again resumes an
# interrupted install or upgrades a finished one. Answers and credentials are kept in /etc/aber.
#
# The body is functions called on the last line, so a truncated download runs nothing. stdin is
# this script when it is piped, so questions read /dev/tty and every command reads /dev/null.
# POSIX sh (Ubuntu's dash): no `local`, no pipefail, so downloads land in a file before they run.

# The release this file belongs to and installs, and the cert-manager it applies. check-docs-drift
# holds them to Chart.yaml's `version:`, the installer URL in help/site/install.md, and step 4's pin.
ABER_VERSION=1.11.0
CERT_MANAGER_VERSION=v1.16.2
# The SHA-256 of that release's cert-manager.yaml, checked before it is applied. It changes with the
# version: download the new release's cert-manager.yaml and run sha256sum on it. check-docs-drift
# holds it to the dev loop's and the help's.
CERT_MANAGER_SHA256=1d51cdecd442f1f5f89783e9e0169b95d372724da203cc75dd7a5c4e50a10ce6

REPO_URL=https://github.com/Harri-Llewelyn/Aber
CHART=oci://ghcr.io/harri-llewelyn/aber/aber
ETC=/etc/aber
VALUES=$ETC/values-local.yaml
SITE=$ETC/site.yaml
CA_FILE=$ETC/aber-ca.crt
K3S_CONFIG=/etc/rancher/k3s/k3s.yaml
# The forge's SSH port, which `npm run setup` writes into the values file so the machine keeps 22.
FORGE_SSH_PORT=2222
# The minimum (help/site/install.md) as a machine reports it: one sold with 8 GiB shows a little less
# in /proc/meminfo, and a 100 GiB disk a little less in df once partitioned and formatted.
MIN_CPUS=4
MIN_MEMORY_KIB=7864320   # 7.5 GiB
MIN_DISK_KIB=94371840    # 90 GiB
# The chart's kubeVersion floor and the oldest Helm that installs from an OCI registry. Node.js
# older than MIN_NODE is replaced with NodeSource's 24, as help/site/install.md step 2 installs.
MIN_K3S=1.25
MIN_HELM=3.8
MIN_NODE=20.0
# The kubelet opens an inotify instance for every container log it follows, and the log collector
# follows them all: about 140 on one node, past the kernel's default of 128 per user. Raised to
# these floors, never lowered, and kept across reboots in INOTIFY_CONF (help/site/install.md step 2).
INOTIFY_CONF=/etc/sysctl.d/60-aber-inotify.conf
INOTIFY_INSTANCES=1280
INOTIFY_WATCHES=655360
# How many steps an install prints; check-docs-drift holds it to the `step` calls below.
STEPS=10
# A failed image download is tried this many times, this many seconds apart, before the install stops.
PULL_TRIES=3
PULL_PAUSE=10
# A failed download of cert-manager's manifest is tried this many times before the install stops,
# waiting this many seconds after the first failure and twice as long after each next one. Each try
# is cut off after 60 s, so a GitHub that never answers stops the install in about 6 minutes.
CERT_MANAGER_TRIES=5
CERT_MANAGER_PAUSE=5

say() { printf '%s\n' "$*"; }
warn() { printf '\nWARNING: %s\n' "$*" >&2; }
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
step() {
  STEP=$((STEP + 1))
  printf '\n[%s/%s] %s\n' "$STEP" "$STEPS" "$*"
}
kc() { k3s kubectl "$@"; }

# Runs a command, or only prints it on a dry run.
run() {
  if [ "$DRY_RUN" = 1 ]; then
    if [ "$1" = kc ]; then shift && say "  would run: kubectl $*"; else say "  would run: $*"; fi
    return 0
  fi
  "$@"
}

# Downloads an installer script, then runs it with $2. A failed download stops here, where
# `curl | sh` would run nothing and report success.
run_remote() {
  if [ "$DRY_RUN" = 1 ]; then
    say "  would run: curl -fsSL $1 | $2 -"
    return 0
  fi
  rr_file=$WORK/$(basename "$1")
  curl -fsSL "$1" -o "$rr_file" || die "could not download $1. Check that this machine can reach it, then run this again."
  "$2" "$rr_file" || die "$1 failed. Its messages are above: fix what they name, then run this again."
}

# Whether MAJOR.MINOR[.PATCH] $1 is at least MAJOR.MINOR $2.
version_at_least() {
  va_major=${1%%.*}
  va_minor=${1#*.}
  va_minor=${va_minor%%.*}
  vb_major=${2%%.*}
  vb_minor=${2#*.}
  [ "$va_major" -gt "$vb_major" ] || { [ "$va_major" -eq "$vb_major" ] && [ "$va_minor" -ge "$vb_minor" ]; }
}

# KiB as GiB to one decimal, rounded down so a figure just under a floor never prints as the floor.
gib() { awk -v k="$1" 'BEGIN { printf "%.1f", int(k * 10 / 1048576) / 10 }'; }

# Seconds as 4m 07s, or 42s under a minute.
duration() {
  if [ "$1" -ge 60 ]; then printf '%dm %02ds' $(($1 / 60)) $(($1 % 60)); else printf '%ds' "$1"; fi
}

# The registry an image reference $1 is pulled from: Docker Hub when its first part is no host.
image_registry() {
  case $1 in
    */*) ir_host=${1%%/*} ;;
    *) ir_host= ;;
  esac
  case $ir_host in
    *.* | *:* | localhost) printf '%s' "$ir_host" ;;
    *) printf 'docker.io' ;;
  esac
}

# The value of the first `key: value` line in file $1, quotes removed.
yaml_value() {
  sed -n "s/^[[:space:]]*$2:[[:space:]]*[\"']\{0,1\}\([^\"'#]*[^\"'#[:space:]]\)[\"']\{0,1\}[[:space:]]*\(#.*\)\{0,1\}\$/\1/p" "$1" | head -n 1
}

usage() {
  cat <<EOF
Installs Aber $ABER_VERSION on this machine: k3s, Helm and Node.js where they are missing, then Aber.

  curl -sfL https://raw.githubusercontent.com/Harri-Llewelyn/Aber/v$ABER_VERSION/deploy/install.sh | sudo sh -s -- [flags]

Answers, asked on the terminal when a flag does not give them:
  --domain=NAME          the domain every part of Aber is published under, such as aber.plant.example
  --admin-email=EMAIL    the first administrator's email
  --site-name=NAME       a short name for the site, such as plant1; it can never change
  --address=IPV4         this machine's address on the site network, which gateways connect to
  --base-iri=URL         the start of every asset id; permanent once an asset shell is exported or read

Other flags:
  --yes, -y              accept the suggested address and base IRI, and do not ask to continue
  --dry-run              run every check and question, then print what would run; change nothing
  --source-dir=DIR       use a checkout of Aber instead of downloading the release
                         (or set ABER_SOURCE_DIR)
  --skip-hardware-check  carry on below the minimum machine size; for testing only
  --help, -h             show this

The guide: $REPO_URL/blob/v$ABER_VERSION/help/site/install.md
EOF
}

parse_args() {
  for arg in "$@"; do
    case $arg in
      --domain=*) F_DOMAIN=${arg#*=} ;;
      --admin-email=*) F_EMAIL=${arg#*=} ;;
      --site-name=*) F_SITE=${arg#*=} ;;
      --address=*) F_ADDRESS=${arg#*=} ;;
      --base-iri=*) F_IRI=${arg#*=} ;;
      --source-dir=*) SOURCE_DIR=${arg#*=} ;;
      --yes | -y) YES=1 ;;
      --dry-run) DRY_RUN=1 ;;
      --skip-hardware-check) SKIP_HARDWARE=1 ;;
      --help | -h)
        usage
        exit 0
        ;;
      *) die "'$arg' is not a flag this installer knows. --help lists them." ;;
    esac
  done
}

# --- Checks: each reads, none changes anything ------------------------------------------------

os_field() { sed -n "s/^$1=//p" /etc/os-release 2>/dev/null | tr -d '"' | head -n 1; }

check_platform() {
  [ "$(id -u)" -eq 0 ] || die "run this as root: pipe it to 'sudo sh -', as help/site/install.md shows."
  cp_id=$(os_field ID)
  cp_version=$(os_field VERSION_ID)
  cp_name=$(os_field PRETTY_NAME)
  cp_arch=$(uname -m)
  case "$cp_id $cp_version $cp_arch" in
    "ubuntu 22.04 x86_64" | "ubuntu 24.04 x86_64") ;;
    *) die "this installer supports Ubuntu 22.04 and 24.04 on amd64 (x86_64).
This machine runs ${cp_name:-an unknown system} on $cp_arch.
On another Linux, follow the numbered steps in help/site/install.md by hand." ;;
  esac
  for tool in curl tar; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed. Install it with 'sudo apt-get install -y $tool', then run this again."
  done
  say "  System     $cp_name on $cp_arch"
}

check_hardware() {
  hw_cpus=$(nproc)
  hw_memory=$(awk '$1 == "MemTotal:" { print $2 }' /proc/meminfo)
  # k3s keeps its images and every volume under /var/lib/rancher; before it exists, the
  # filesystem it will be created on.
  hw_dir=/var/lib/rancher
  while [ ! -d "$hw_dir" ]; do hw_dir=$(dirname "$hw_dir"); done
  hw_disk=$(df -Pk "$hw_dir" | awk 'NR == 2 { print $2 }')
  hw_mount=$(df -Pk "$hw_dir" | awk 'NR == 2 { print $6 }')

  hw_short=
  hw_cpu_note=ok
  hw_memory_note=ok
  hw_disk_note=ok
  if [ "$hw_cpus" -lt "$MIN_CPUS" ]; then
    hw_cpu_note="too few: Aber needs $MIN_CPUS"
    hw_short=1
  fi
  if [ "$hw_memory" -lt "$MIN_MEMORY_KIB" ]; then
    hw_memory_note="too little: Aber needs 8 GiB"
    hw_short=1
  fi
  if [ "$hw_disk" -lt "$MIN_DISK_KIB" ]; then
    hw_disk_note="too small: Aber needs 100 GiB"
    hw_short=1
  fi
  printf '  %-10s %-32s %s\n' "CPU cores" "$hw_cpus" "$hw_cpu_note"
  printf '  %-10s %-32s %s\n' "Memory" "$(gib "$hw_memory") GiB" "$hw_memory_note"
  printf '  %-10s %-32s %s\n' "Disk" "$(gib "$hw_disk") GiB on $hw_mount" "$hw_disk_note"
  [ -n "$hw_short" ] || return 0

  if [ "$SKIP_HARDWARE" = 1 ]; then
    warn "--skip-hardware-check: carrying on below the minimum of $MIN_CPUS CPU cores, 8 GiB of memory
and 100 GiB of disk. Parts of Aber may never start: they wait as Pending, with nothing in any log.
Use this flag for testing only."
    return 0
  fi
  hw_hint=
  if [ "$hw_disk_note" != ok ]; then
    hw_hint="
If the disk is bigger than $hw_mount shows, Ubuntu's installer may have left the rest unused:
'sudo vgs' shows any free space. On Ubuntu's default layout this grows $hw_mount into it:
  sudo lvextend -r -l +100%FREE /dev/ubuntu-vg/ubuntu-lv"
  fi
  die "this machine is smaller than Aber needs (the lines above say which part).
On a smaller machine parts of Aber never start. Use a machine with at least $MIN_CPUS CPU cores,
8 GiB of memory and 100 GiB of disk under $hw_mount.$hw_hint"
}

# Whether something listens on TCP port $1; sets PORT_HOLDER to who. Read from /proc, which needs
# no package the machine may lack.
port_listener() {
  pl_hex=$(printf '%04X' "$1")
  pl_files=
  for pl_file in /proc/net/tcp /proc/net/tcp6; do
    if [ -r "$pl_file" ]; then pl_files="$pl_files $pl_file"; fi
  done
  # shellcheck disable=SC2086 # one word per file
  pl_inode=$(awk -v port="$pl_hex" 'FNR > 1 && $4 == "0A" {
      n = split($2, a, ":"); if (toupper(a[n]) == port) { print $10; exit } }' $pl_files)
  [ -n "$pl_inode" ] || return 1
  pl_fd=$(find /proc/[0-9]*/fd -maxdepth 1 -lname "socket:\\[$pl_inode\\]" 2>/dev/null | head -n 1)
  pl_pid=$(printf '%s' "$pl_fd" | cut -d/ -f3)
  if [ -n "$pl_pid" ]; then
    PORT_HOLDER="$(cat "/proc/$pl_pid/comm" 2>/dev/null || echo unknown) (process $pl_pid)"
  else
    PORT_HOLDER="a process this installer cannot name (socket $pl_inode)"
  fi
}

check_forge_port() {
  if port_listener "$FORGE_SSH_PORT"; then
    die "port $FORGE_SSH_PORT is in use, by $PORT_HOLDER.
Aber's forge serves git over SSH to gateways on port $FORGE_SSH_PORT, and k3s gives it that port on
this machine's address. Whatever listens there now would stop being reachable.
Move it to another port, then run this again. If it is this machine's own SSH, moved there by an
older version of help/site/install.md, it can go back to port 22: Aber leaves that port alone."
  fi
  say "  Port $FORGE_SSH_PORT  free for the forge"
}

check_existing_install() {
  if [ -f "$VALUES" ]; then RERUN=1; fi
  if command -v k3s >/dev/null 2>&1 && kc get --raw /readyz >/dev/null 2>&1; then CLUSTER_UP=1; fi
  if [ "$CLUSTER_UP" = 0 ] || [ "$RERUN" = 1 ]; then return 0; fi
  if command -v helm >/dev/null 2>&1 && helm status aber -n aber >/dev/null 2>&1; then
    die "Aber is already installed on this cluster, but not by this installer: $VALUES does not exist.
Running it would give every part of Aber new passwords that its databases do not know.
Upgrade it as the runbook says (help/site/running-the-server.md, Upgrade / uninstall). Or copy its values
file to $VALUES and its site.yaml to $SITE, then run this again."
  fi
}

# --- The five questions ---------------------------------------------------------------------
# Each check sets CHECKED to the value as it will be used, or REASON to why it cannot be.

check_domain() {
  CHECKED=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  case $CHECKED in
    '') REASON="give a domain, such as aber.plant.example." ;;
    *://* | */* | *:*) REASON="'$1' is a web address or has a port. Give the domain alone, such as aber.plant.example." ;;
    localhost | *.localhost) REASON="'$1' names this machine only, so gateways could not reach it. Give a domain on the site's DNS." ;;
    *[!0-9.]*)
      case $CHECKED in
        *[!a-z0-9.-]* | .* | *. | *..* | -* | *- | *.-* | *-.*) REASON="'$1' is not a domain name." ;;
        *.*) return 0 ;;
        *) REASON="'$1' has no dot. Give the whole domain, such as aber.plant.example." ;;
      esac
      ;;
    *) REASON="'$1' is an address. Give a domain name, such as aber.plant.example." ;;
  esac
  return 1
}

check_email() {
  CHECKED=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  case $CHECKED in
    *[[:space:]]* | *\"* | *\\* | *@*@* | @* | *@) ;;
    *@*) return 0 ;;
  esac
  REASON="'$1' is not an email address."
  return 1
}

check_site_name() {
  CHECKED=$1
  case $1 in
    '') REASON="give a short name, such as plant1." ;;
    *[!A-Za-z0-9._-]*) REASON="'$1' has a character a site name cannot use. Use letters, digits, '.', '_' and '-'." ;;
    [!A-Za-z0-9]*) REASON="'$1' must start with a letter or a digit." ;;
    *) return 0 ;;
  esac
  return 1
}

check_address() {
  CHECKED=$1
  REASON="'$1' is not an IPv4 address, such as 10.20.0.50."
  case $1 in
    '' | *[!0-9.]* | .* | *. | *..*) return 1 ;;
  esac
  ca_rest=$1
  ca_count=0
  while [ -n "$ca_rest" ]; do
    ca_octet=${ca_rest%%.*}
    case $ca_rest in
      *.*) ca_rest=${ca_rest#*.} ;;
      *) ca_rest= ;;
    esac
    ca_count=$((ca_count + 1))
    if [ "${#ca_octet}" -gt 3 ] || [ "$ca_octet" -gt 255 ]; then return 1; fi
  done
  [ "$ca_count" -eq 4 ] || return 1
  case $1 in
    127.* | 0.*)
      REASON="'$1' is not an address other machines can reach. Give this machine's address on the site network."
      return 1
      ;;
  esac
}

check_base_iri() {
  CHECKED=$1
  case $1 in
    *[[:space:]]* | *\"* | *\\*)
      REASON="'$1' has a space, a quote or a backslash in it."
      return 1
      ;;
    http://?* | https://?*) ;;
    *)
      REASON="'$1' is not a web address. Give one such as https://plant.example/ids/asset/."
      return 1
      ;;
  esac
  cb_host=${1#*://}
  cb_host=${cb_host%%/*}
  if [ -z "$cb_host" ]; then
    REASON="'$1' has no host name after the '//'."
    return 1
  fi
  case $1 in
    */) ;;
    *) CHECKED=$1/ ;;
  esac
}

# The source address of the route to the internet: the address other machines see this one at.
# Nothing is sent; `ip route get` only looks the route up.
detect_address() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }'
  elif command -v hostname >/dev/null 2>&1; then
    hostname -I 2>/dev/null | awk '{ print $1 }'
  fi
}

# Asks $1 on the terminal, offering $2; sets ANSWER, which is $2 on an empty line.
ask() {
  if [ -n "$2" ]; then
    printf '%s [%s]: ' "$1" "$2" >/dev/tty
  else
    printf '%s: ' "$1" >/dev/tty
  fi
  IFS= read -r ANSWER </dev/tty || die "no answer was given."
  ANSWER=$(printf '%s' "$ANSWER" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  if [ -z "$ANSWER" ]; then ANSWER=$2; fi
}

# One answer, from (in order) what an earlier run saved, its flag, the default under --yes, or
# the terminal. Reads the Q_* variables; sets VALUE, or adds the flag to MISSING.
resolve() {
  VALUE=
  if [ "$Q_SAVED_IN" ]; then
    if [ -n "$Q_GIVEN" ]; then
      "$Q_CHECK" "$Q_GIVEN" || die "$Q_FLAG: $REASON"
      [ "$CHECKED" = "$Q_SAVED" ] || die "$Q_FLAG=$Q_GIVEN differs from '${Q_SAVED:-?}', which an earlier run saved in
$Q_SAVED_IN. Leave the flag out to keep the saved answer. To change it, edit that file, then run
this again. The site name and the base IRI are permanent once in use."
    fi
    VALUE=${Q_SAVED:-"(as in $Q_SAVED_IN)"}
    return 0
  fi
  if [ -n "$Q_GIVEN" ]; then
    "$Q_CHECK" "$Q_GIVEN" || die "$Q_FLAG: $REASON"
    VALUE=$CHECKED
    return 0
  fi
  if [ -n "$Q_DEFAULT" ] && [ "$YES" = 1 ]; then
    VALUE=$Q_DEFAULT
    return 0
  fi
  if [ "$HAVE_TTY" = 0 ]; then
    MISSING="$MISSING $Q_FLAG"
    return 0
  fi
  printf '\n%s\n' "$Q_TEXT"
  while :; do
    ask "$Q_PROMPT" "$Q_DEFAULT"
    if "$Q_CHECK" "$ANSWER"; then
      VALUE=$CHECKED
      return 0
    fi
    say "  $REASON"
  done
}

ask_questions() {
  HAVE_TTY=0
  if (: </dev/tty) 2>/dev/null; then HAVE_TTY=1; fi

  S_DOMAIN=
  S_EMAIL=
  S_SITE=
  S_ADDRESS=
  S_IRI=
  VALUES_SAVED=
  SITE_SAVED=
  if [ -f "$VALUES" ]; then
    VALUES_SAVED=$VALUES
    S_DOMAIN=$(yaml_value "$VALUES" publicBaseDomain)
    S_EMAIL=$(yaml_value "$VALUES" email)
    if [ -z "$S_DOMAIN" ] || [ -z "$S_EMAIL" ]; then
      die "$VALUES has no global.publicBaseDomain or no supabaseAuth.firstAdministrator.email.
An earlier run of this installer writes both. Add the missing one to that file, then run this again."
    fi
  fi
  if [ -f "$SITE" ]; then
    SITE_SAVED=$SITE
    S_SITE=$(yaml_value "$SITE" primaryHostId)
    S_IRI=$(yaml_value "$SITE" baseIri)
    S_ADDRESS=$(sed -n 's/^[[:space:]]*extraIpSans:[[:space:]]*\[[[:space:]]*"\{0,1\}\([0-9.]*\).*/\1/p' "$SITE" | head -n 1)
  fi
  if [ -n "$VALUES_SAVED$SITE_SAVED" ]; then
    say ""
    say "Reusing the answers an earlier run saved in $ETC."
  fi

  Q_FLAG=--domain Q_GIVEN=$F_DOMAIN Q_SAVED=$S_DOMAIN Q_SAVED_IN=$VALUES_SAVED Q_DEFAULT='' Q_CHECK=check_domain
  Q_PROMPT=Domain
  Q_TEXT="Every part of Aber gets a name under one domain: the dashboard is app.<domain>.
Browsers and gateways on the site must be able to look these names up."
  resolve
  DOMAIN=$VALUE

  Q_FLAG=--admin-email Q_GIVEN=$F_EMAIL Q_SAVED=$S_EMAIL Q_SAVED_IN=$VALUES_SAVED Q_DEFAULT='' Q_CHECK=check_email
  Q_PROMPT="Administrator's email"
  Q_TEXT="The first administrator signs in with this email. The password is printed at the end."
  resolve
  EMAIL=$VALUE

  Q_FLAG=--site-name Q_GIVEN=$F_SITE Q_SAVED=$S_SITE Q_SAVED_IN=$SITE_SAVED Q_DEFAULT='' Q_CHECK=check_site_name
  Q_PROMPT="Site name"
  Q_TEXT="A short name for this site, such as plant1. Every gateway's settings carry it, so it can
never change. Use letters, digits, '.', '_' and '-'."
  resolve
  SITE_NAME=$VALUE

  dq_detected=
  if [ -z "$SITE_SAVED" ] && [ -z "$F_ADDRESS" ] && check_address "$(detect_address)"; then dq_detected=$CHECKED; fi
  Q_FLAG=--address Q_GIVEN=$F_ADDRESS Q_SAVED=$S_ADDRESS Q_SAVED_IN=$SITE_SAVED Q_DEFAULT=$dq_detected Q_CHECK=check_address
  Q_PROMPT="This machine's address"
  Q_TEXT="This machine's address on the site network. Gateways connect to it, and the broker's
certificate names it."
  resolve
  ADDRESS=$VALUE

  dq_iri=
  if [ -n "$DOMAIN" ]; then dq_iri=https://$DOMAIN/ids/asset/; fi
  Q_FLAG=--base-iri Q_GIVEN=$F_IRI Q_SAVED=$S_IRI Q_SAVED_IN=$SITE_SAVED Q_DEFAULT=$dq_iri Q_CHECK=check_base_iri
  Q_PROMPT="Base IRI for asset ids"
  Q_TEXT="Every asset's id starts with this web address, so it should be under a domain your
organisation controls. It is permanent once an asset shell has been exported or read through
the AAS API."
  resolve
  BASE_IRI=$VALUE

  [ -z "$MISSING" ] || die "there is no terminal to ask on, and these answers were not given:$MISSING
Give them as flags after 'sh -s --'. --yes accepts the suggested address and base IRI. For example:
  curl -sfL https://raw.githubusercontent.com/Harri-Llewelyn/Aber/v$ABER_VERSION/deploy/install.sh | sudo sh -s -- \\
    --domain=aber.plant.example --admin-email=you@plant.example --site-name=plant1 --yes"
}

# The addresses app.<domain> resolves to on this machine, space-separated; empty when none.
app_addresses() {
  getent ahostsv4 "app.$DOMAIN" 2>/dev/null | awk '{ print $1 }' | sort -u | tr '\n' ' ' | sed 's/ $//'
}

# Says what the DNS record needs, when app.<domain> does not already resolve to the address.
dns_advice() {
  da_found=$(app_addresses)
  case " $da_found " in
    *" $ADDRESS "*) return 0 ;;
  esac
  if [ -z "$da_found" ]; then
    say "app.$DOMAIN does not resolve yet. On the site's DNS server, add this record:"
  else
    say "app.$DOMAIN resolves to $da_found, not to $ADDRESS. On the site's DNS server, change it to:"
  fi
  say "  *.$DOMAIN  ->  $ADDRESS"
  say "Browsers and gateways find every part of Aber through it."
}

confirm() {
  dq_saved=
  if [ -n "$VALUES_SAVED$SITE_SAVED" ]; then dq_saved=" (some saved by an earlier run)"; fi
  say ""
  say "Aber $ABER_VERSION will be installed with these answers$dq_saved:"
  say ""
  printf '  %-24s %s\n' "Domain" "$DOMAIN" "Administrator's email" "$EMAIL" "Site name" "$SITE_NAME" \
    "This machine's address" "$ADDRESS" "Base IRI for asset ids" "$BASE_IRI"
  say ""
  say "It installs k3s, Helm and Node.js where they are missing, then Aber. The first install takes"
  say "5 to 20 minutes, most of it downloading Aber's images, and longer on a slow link. A step of"
  say "its own downloads them before Aber starts, with a line for each image."
  dc_dns=$(dns_advice)
  if [ -n "$dc_dns" ]; then
    say ""
    say "$dc_dns"
    say "You can add it while this runs."
  fi
  say ""
  if [ "$YES" = 1 ]; then return 0; fi
  [ "$HAVE_TTY" = 1 ] || die "there is no terminal to confirm on. Add --yes to go ahead without asking."
  ask "Continue? (y/N)" ""
  case $ANSWER in
    [yY] | [yY][eE][sS]) ;;
    *)
      say "Stopped. Nothing was changed."
      exit 0
      ;;
  esac
}

# --- The install: each step skips what an earlier run finished --------------------------------

fetch_source() {
  step "Aber $ABER_VERSION's setup files"
  if [ -n "$SOURCE_DIR" ]; then
    SRC=$(cd "$SOURCE_DIR" 2>/dev/null && pwd) || die "--source-dir: '$SOURCE_DIR' is not a directory."
    for fs_file in scripts/setup.mjs deploy/k8s/traefik-config.yaml deploy/k8s/internal-ca.yaml; do
      [ -f "$SRC/$fs_file" ] || die "--source-dir: $SRC has no $fs_file, so it is not a checkout of Aber."
    done
    fs_chart=$(yaml_value "$SRC/deploy/helm/aber/Chart.yaml" version 2>/dev/null || true)
    if [ "$fs_chart" != "$ABER_VERSION" ]; then
      warn "the checkout at $SRC is chart ${fs_chart:-?}, and this installer installs $ABER_VERSION."
    fi
    say "  using the checkout at $SRC"
    return 0
  fi
  fs_url=$REPO_URL/archive/refs/tags/v$ABER_VERSION.tar.gz
  SRC=$WORK/source
  if [ "$DRY_RUN" = 1 ]; then
    curl -fsSLI -o /dev/null "$fs_url" || die "could not reach $fs_url. Check that this machine can reach github.com."
    say "  would download $fs_url"
    return 0
  fi
  curl -fsSL "$fs_url" -o "$WORK/source.tar.gz" || die "could not download $fs_url. Check that this machine can reach github.com, then run this again."
  mkdir "$SRC"
  tar -xzf "$WORK/source.tar.gz" -C "$SRC" --strip-components=1 || die "$fs_url did not unpack."
  say "  downloaded $fs_url"
}

raise_inotify_limits() {
  step "Room for the kubelet to follow every container's log"
  ri_i=$(cat /proc/sys/fs/inotify/max_user_instances 2>/dev/null || echo 0)
  ri_w=$(cat /proc/sys/fs/inotify/max_user_watches 2>/dev/null || echo 0)
  if [ "$ri_i" -ge "$INOTIFY_INSTANCES" ] && [ "$ri_w" -ge "$INOTIFY_WATCHES" ]; then
    say "  inotify allows $ri_i instances and $ri_w watches per user, which is enough"
    return 0
  fi
  [ "$ri_i" -ge "$INOTIFY_INSTANCES" ] || ri_i=$INOTIFY_INSTANCES
  [ "$ri_w" -ge "$INOTIFY_WATCHES" ] || ri_w=$INOTIFY_WATCHES
  if [ "$DRY_RUN" = 1 ]; then
    say "  would write $INOTIFY_CONF ($ri_i instances, $ri_w watches) and apply it"
    return 0
  fi
  printf '# Written by the Aber installer: the kubelet follows every container log.\nfs.inotify.max_user_instances = %s\nfs.inotify.max_user_watches = %s\n' \
    "$ri_i" "$ri_w" >"$INOTIFY_CONF"
  sysctl -q -p "$INOTIFY_CONF" >/dev/null || die "sysctl could not apply $INOTIFY_CONF"
  say "  inotify now allows $ri_i instances and $ri_w watches per user ($INOTIFY_CONF)"
}

install_k3s() {
  step "k3s, the Kubernetes that runs Aber"
  ik_have=
  if command -v k3s >/dev/null 2>&1; then
    ik_have=$(k3s --version 2>/dev/null | sed -n 's/^k3s version v\([0-9]*\.[0-9]*\).*/\1/p')
  fi
  if [ -n "$ik_have" ] && version_at_least "$ik_have" "$MIN_K3S"; then
    say "  k3s $ik_have is installed"
    if [ "$CLUSTER_UP" = 0 ] && systemctl cat k3s.service >/dev/null 2>&1; then run systemctl start k3s; fi
  else
    if [ -n "$ik_have" ]; then say "  k3s $ik_have is older than $MIN_K3S, which Aber needs: upgrading it"; fi
    run_remote https://get.k3s.io sh
  fi
  if [ "$DRY_RUN" = 1 ] && [ "$CLUSTER_UP" = 0 ]; then
    say "  would wait for the node to be Ready"
  else
    wait_until "k3s's node is Ready" 300 node_ready || die "k3s's node was not Ready within 5 minutes. 'sudo journalctl -u k3s' says why."
    CLUSTER_UP=1
  fi
  user_kubeconfig
}

node_ready() { kc get nodes 2>/dev/null | grep -q ' Ready '; }

# Polls $3 every 5 seconds, for up to $2 seconds.
wait_until() {
  if [ "$DRY_RUN" = 1 ]; then
    say "  would wait until $1"
    return 0
  fi
  wu_end=$(($(date +%s) + $2))
  until "$3"; do
    [ "$(date +%s)" -lt "$wu_end" ] || return 1
    sleep 5
  done
}

# The sudo user gets the cluster's kubeconfig in ~/.kube/config, and KUBECONFIG naming it, because
# k3s's kubectl reads only its own root-owned file otherwise.
user_kubeconfig() {
  if [ -z "${SUDO_USER:-}" ] || [ "$SUDO_USER" = root ]; then return 0; fi
  USER_HOME=$(getent passwd "$SUDO_USER" | cut -d: -f6)
  if [ -z "$USER_HOME" ] || [ ! -d "$USER_HOME" ]; then
    USER_HOME=
    say "  $SUDO_USER has no home directory here, so only root can use kubectl and helm"
    return 0
  fi
  USER_GROUP=$(id -gn "$SUDO_USER")
  if [ "$DRY_RUN" = 1 ]; then
    say "  would write $USER_HOME/.kube/config for $SUDO_USER"
    return 0
  fi
  kc config view --raw >"$WORK/kubeconfig"
  if [ -f "$USER_HOME/.kube/config" ] && ! cmp -s "$WORK/kubeconfig" "$USER_HOME/.kube/config"; then
    say "  left $USER_HOME/.kube/config as it was: it is not this cluster's, which is $K3S_CONFIG"
  else
    install -d -m 700 -o "$SUDO_USER" -g "$USER_GROUP" "$USER_HOME/.kube"
    install -m 600 -o "$SUDO_USER" -g "$USER_GROUP" "$WORK/kubeconfig" "$USER_HOME/.kube/config"
    # shellcheck disable=SC2016 # written for the user's shell to expand
    uk_line='export KUBECONFIG=$HOME/.kube/config'
    if ! grep -qsF "$uk_line" "$USER_HOME/.bashrc"; then
      printf '%s\n' "$uk_line" >>"$USER_HOME/.bashrc"
      chown "$SUDO_USER:$USER_GROUP" "$USER_HOME/.bashrc"
    fi
    say "  $SUDO_USER can use kubectl and helm on this cluster, in a new shell"
  fi
}

install_helm_and_node() {
  step "Helm and Node.js"
  ih_helm=
  if command -v helm >/dev/null 2>&1; then
    ih_helm=$(helm version --template '{{.Version}}' 2>/dev/null | sed 's/^v//')
  fi
  if [ -n "$ih_helm" ] && version_at_least "$ih_helm" "$MIN_HELM"; then
    say "  Helm $ih_helm is installed"
  else
    run_remote https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 bash
  fi

  # Node.js runs only `npm run setup`'s script, which needs no `npm install`.
  ih_node=
  if command -v node >/dev/null 2>&1; then ih_node=$(node -p process.versions.node 2>/dev/null || true); fi
  if [ -n "$ih_node" ] && version_at_least "$ih_node" "$MIN_NODE"; then
    say "  Node.js $ih_node is installed"
  else
    run_remote https://deb.nodesource.com/setup_24.x bash
    run env DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs || die "Node.js did not install. apt-get's messages are above."
  fi
}

traefik_is_local() {
  [ "$(kc -n kube-system get svc traefik -o jsonpath='{.spec.externalTrafficPolicy}' 2>/dev/null)" = Local ]
}

ca_is_ready() {
  [ "$(kc get clusterissuer aber-ca -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" = True ]
}

# Downloads cert-manager's manifest to CERT_MANAGER_FILE and stops unless its SHA-256 is the pinned
# one. A failed download is tried again (CERT_MANAGER_TRIES), each failure saying what GitHub
# answered. A dry run downloads and checks it too: the file goes to WORK, which the exit removes.
fetch_cert_manager() {
  fc_url=https://github.com/cert-manager/cert-manager/releases/download/$CERT_MANAGER_VERSION/cert-manager.yaml
  CERT_MANAGER_FILE=$WORK/cert-manager.yaml
  fc_try=1
  fc_pause=$CERT_MANAGER_PAUSE
  while :; do
    printf '  %s ' "downloading cert-manager $CERT_MANAGER_VERSION's manifest..."
    # No --fail, so the status GitHub answered is printed; a body with any other status than 200 is
    # neither checked nor applied.
    fc_exit=0
    fc_status=$(curl -sSL --connect-timeout 15 --max-time 60 -o "$CERT_MANAGER_FILE" -w '%{http_code}' "$fc_url" 2>"$WORK/curl.log") || fc_exit=$?
    if [ "$fc_exit" = 0 ] && [ "$fc_status" = 200 ]; then
      say "done"
      break
    fi
    if [ "$fc_exit" = 0 ]; then
      fc_why="GitHub answered with HTTP status $fc_status"
    else
      fc_why=$(tail -n 1 "$WORK/curl.log")
      [ -n "$fc_why" ] || fc_why="curl exited with code $fc_exit"
    fi
    say "failed: $fc_why"
    [ "$fc_try" -lt "$CERT_MANAGER_TRIES" ] || die "could not download cert-manager $CERT_MANAGER_VERSION's manifest, after $CERT_MANAGER_TRIES tries. What GitHub answered is above.
Run the same command again once this machine can reach github.com. Or apply cert-manager by hand,
as help/site/install.md step 4 does, then run the same command again:
  curl -fsSLo cert-manager.yaml $fc_url
  echo \"$CERT_MANAGER_SHA256  cert-manager.yaml\" | sha256sum -c - && kubectl apply -f cert-manager.yaml"
    fc_try=$((fc_try + 1))
    say "    trying again in ${fc_pause}s (try $fc_try of $CERT_MANAGER_TRIES)"
    sleep "$fc_pause"
    fc_pause=$((fc_pause * 2))
  done
  fc_sum=$(sha256sum "$CERT_MANAGER_FILE" | cut -d ' ' -f 1)
  [ "$fc_sum" = "$CERT_MANAGER_SHA256" ] || die "cert-manager $CERT_MANAGER_VERSION's manifest is not the file that release published, so nothing was applied.
Its SHA-256 is $fc_sum, and this installer expects $CERT_MANAGER_SHA256.
Run the same command again. If it stops here again, something on this network changes the download,
such as a proxy: let github.com's downloads through unchanged."
  say "  its SHA-256 is the one this installer pins"
}

prepare_cluster() {
  step "Prepare the cluster: Traefik, cert-manager and the internal CA"
  # Traefik keeps each client's address, so sign-in limits apply per client
  # (help/site/running-the-server.md, Install).
  run kc apply -f "$SRC/deploy/k8s/traefik-config.yaml" || die "Traefik's settings did not apply."
  wait_until "Traefik keeps each client's address" 300 traefik_is_local || die "Traefik's Service did not switch to externalTrafficPolicy Local within 5 minutes.
Aber needs the Traefik that k3s installs. 'kubectl -n kube-system get svc traefik' shows its state."

  if [ "$CLUSTER_UP" = 1 ] && ca_is_ready; then
    say "  cert-manager and the internal CA are already set up"
    return 0
  fi
  # An existing cert-manager is kept, whatever its version: applying this one would replace it.
  if [ "$CLUSTER_UP" = 0 ] || ! kc get namespace cert-manager >/dev/null 2>&1; then
    fetch_cert_manager
    run kc apply -f "$CERT_MANAGER_FILE" || die "cert-manager $CERT_MANAGER_VERSION did not apply."
  fi
  run kc -n cert-manager wait --for=condition=Available deployment --all --timeout=300s ||
    die "cert-manager did not start within 5 minutes. 'kubectl -n cert-manager get pods' shows why."
  if [ "$DRY_RUN" = 1 ]; then
    say "  would run: kubectl apply -f $SRC/deploy/k8s/internal-ca.yaml"
  else
    # cert-manager's webhook can refuse for a few seconds after its Deployment reports Available.
    pc_try=0
    until kc apply -f "$SRC/deploy/k8s/internal-ca.yaml"; do
      pc_try=$((pc_try + 1))
      [ "$pc_try" -lt 12 ] || die "the internal CA did not apply within a minute. The messages above say why."
      sleep 5
    done
  fi
  run kc -n cert-manager wait --for=condition=Ready certificate/aber-ca --timeout=120s ||
    die "the internal CA's root certificate was not issued. 'kubectl -n cert-manager describe certificate aber-ca' says why."
  run kc wait --for=condition=Ready clusterissuer/aber-ca --timeout=120s ||
    die "the internal CA did not become Ready. 'kubectl describe clusterissuer aber-ca' says why."
}

# Whether a values file sets a `port:` to the forge's SSH port.
sets_forge_port() {
  grep -v '^[[:space:]]*#' "$1" 2>/dev/null | grep -Eq "(^|[{,[:space:]])port:[[:space:]]*[\"']?${FORGE_SSH_PORT}[\"']?[[:space:]]*([,}#]|\$)"
}

# An earlier run's values file, given what this release needs and it lacks: `npm run setup` adds it
# and keeps every value the file holds (the signing key pair, its tokens signed again, the services'
# own secrets). The file as it was is kept beside it the first time.
complete_site_values() {
  # The values 1.8.0 needs would break an earlier chart: a tree between releases still installs
  # the last one (ABER_VERSION moves at the release), so it keeps the file as it is.
  if ! version_at_least "$ABER_VERSION" 1.8; then
    say "  keeping the passwords and keys in $VALUES"
    return 0
  fi
  cs_keep=$ETC/values-local.before-$ABER_VERSION.yaml
  cs_made=
  if [ ! -f "$cs_keep" ]; then
    install -m 600 "$VALUES" "$cs_keep"
    cs_made=1
  fi
  cs_out=$(node "${SRC}/scripts/setup.mjs" --out="$VALUES" 2>&1) || {
    printf '%s\n' "$cs_out" >&2
    die "adding what Aber $ABER_VERSION needs to $VALUES failed, and the file is as it was. The messages above say why."
  }
  chmod 600 "$VALUES"
  case $cs_out in
    *"Completed "*)
      say "  completed $VALUES with what Aber $ABER_VERSION needs; every other value is as it was:"
      printf '%s\n' "$cs_out" | sed -n 's/^   - /    - /p'
      say "  the file as it was: $cs_keep"
      case $cs_out in
        *"HS256 until now"*) warn "this site signed its tokens HS256 until now, and from this release the API refuses every
token signed that way. After the upgrade, mint each machine identity's token again on Access Control
(Issue Token). People may need to sign in again." ;;
      esac
      ;;
    *)
      if [ -n "$cs_made" ]; then rm -f "$cs_keep"; fi
      say "  keeping the passwords and keys in $VALUES"
      ;;
  esac
}

write_site_files() {
  step "The site's passwords and settings, in $ETC"
  run install -d -m 700 "$ETC"
  if [ -f "$VALUES" ] && [ "$DRY_RUN" = 1 ]; then
    say "  would run: node ${SRC}/scripts/setup.mjs --out=$VALUES, which adds any key this release needs"
  elif [ -f "$VALUES" ]; then
    complete_site_values
  elif [ "$DRY_RUN" = 1 ]; then
    say "  would run: node ${SRC}/scripts/setup.mjs --domain=$DOMAIN --admin-email=$EMAIL --out=$VALUES"
  else
    ws_out=$(node "${SRC}/scripts/setup.mjs" --domain="$DOMAIN" --admin-email="$EMAIL" --out="$VALUES" 2>&1) || {
      printf '%s\n' "$ws_out" >&2
      die "creating the site's passwords failed. The messages above say why."
    }
    [ -f "$VALUES" ] || {
      printf '%s\n' "$ws_out" >&2
      die "creating the site's passwords wrote no $VALUES. The messages above say why."
    }
    chmod 600 "$VALUES"
    say "  created every password and key the site needs, in $VALUES"
  fi
  if [ -f "$VALUES" ] && ! sets_forge_port "$VALUES" && ! sets_forge_port "$SITE"; then
    die "$VALUES does not move the forge's SSH to port $FORGE_SSH_PORT. The forge would take port 22,
and new SSH connections to this machine would reach the forge instead.
Add these lines to the end of $VALUES, then run this again:
gitea:
  ssh:
    external:
      port: $FORGE_SSH_PORT"
  fi

  if [ -f "$SITE" ]; then
    say "  keeping the site settings in $SITE"
  elif [ "$DRY_RUN" = 1 ]; then
    say "  would write $SITE"
  else
    cat >"$SITE.new" <<EOF
# Written by Aber's installer: what only this site can say (help/site/install.md, step 6).
# The site name and the base IRI are permanent once in use. To change the address, edit it here
# and run the installer again.
global:
  scheme: https
ingestion:
  primaryHostId: "$SITE_NAME"
  sparkplugGroup: "$SITE_NAME"
supabaseFunctions:
  aas:
    baseIri: "$BASE_IRI"
ingress:
  tls:
    enabled: true
    certManager:
      clusterIssuer: aber-ca
mosquitto:
  tls:
    enabled: true
    clusterIssuer: aber-ca
    extraIpSans: ["$ADDRESS"]
EOF
    chmod 600 "$SITE.new"
    mv "$SITE.new" "$SITE"
    say "  wrote $SITE"
  fi
}

# The images the rendered manifest $1 runs, once each, in the order it names them: every container
# and init container of its Deployments, StatefulSets, DaemonSets, Jobs, CronJobs and Pods, which
# include Helm's hook Jobs and test Pods. A document's images are held until it ends, so its `kind:`
# may come before or after them.
manifest_images() {
  awk -v sq="'" '
    function flush(i) {
      if (workload) for (i = 1; i <= n; i++) if (!(found[i] in seen)) { seen[found[i]] = 1; print found[i] }
      n = 0
      workload = 0
    }
    /^---/ { flush(); next }
    /^kind:[[:space:]]*(Pod|Deployment|StatefulSet|DaemonSet|ReplicaSet|Job|CronJob)[[:space:]]*$/ { workload = 1; next }
    /^[[:space:]]*(-[[:space:]]+)?image:[[:space:]]*[^[:space:]]/ {
      v = $0
      sub(/^[[:space:]]*(-[[:space:]]+)?image:[[:space:]]*/, "", v)
      sub(/[[:space:]]+#.*$/, "", v)
      gsub(/"/, "", v)
      gsub(sq, "", v)
      if (v != "") found[++n] = v
    }
    END { flush() }' "$1"
}

# Every image the install runs is downloaded here, one at a time, before anything starts: a slow
# link shows as progress, and the next steps' waits time start-up alone. `k3s crictl` asks the
# node's container runtime, as the kubelet does, so each image lands where the kubelet looks and
# k3s's proxy and registry settings (registries.yaml) apply to it.
pull_images() {
  step "Download Aber's images"
  if [ "$DRY_RUN" = 1 ] && { [ ! -f "$VALUES" ] || [ ! -f "$SITE" ] || ! command -v helm >/dev/null 2>&1; }; then
    say "  would run: helm template aber $CHART --version $ABER_VERSION -n aber -f $VALUES -f $SITE"
    say "  would run: k3s crictl pull <each image it names that is not on this machine>"
    return 0
  fi
  # The chart, version, namespace and values install_aber passes: change them together. The node's
  # version stands in for the cluster's, which `helm template` does not ask.
  pi_kube=$(k3s --version 2>/dev/null | sed -n 's/^k3s version \(v[0-9]*\.[0-9]*\.[0-9]*\).*/\1/p' | head -n 1)
  helm template aber "$CHART" --version "$ABER_VERSION" -n aber -f "$VALUES" -f "$SITE" \
    ${pi_kube:+--kube-version "$pi_kube"} >"$WORK/aber.yaml" 2>"$WORK/render.log" || {
    cat "$WORK/render.log" >&2
    die "Helm could not render Aber's chart. Its error is above: if it names a setting, correct it in
$SITE or $VALUES, then run this again."
  }
  pi_images=$(manifest_images "$WORK/aber.yaml") || die "could not read the image names from Aber's chart."
  [ -n "$pi_images" ] || die "Aber's chart, as rendered, names no images. This installer cannot read it."
  if grep -q '^[[:space:]]*imagePullSecrets:' "$WORK/aber.yaml"; then
    say "  the site's values give Aber's pods imagePullSecrets, which this step cannot use;"
    say "  each part of Aber downloads its own images as it starts"
    return 0
  fi
  pi_count=$(printf '%s\n' "$pi_images" | wc -l | tr -d ' ')
  say "  $pi_count images, one at a time"
  pi_pulled=0
  pi_begin=$(date +%s)
  for pi_image in $pi_images; do
    if k3s crictl inspecti "$pi_image" >/dev/null 2>&1; then
      printf '  %-54s already on this machine\n' "$pi_image"
      continue
    fi
    if [ "$DRY_RUN" = 1 ]; then
      say "  would run: k3s crictl pull $pi_image"
      continue
    fi
    pi_try=1
    while :; do
      printf '  %-54s downloading... ' "$pi_image"
      pi_start=$(date +%s)
      if k3s crictl pull "$pi_image" >"$WORK/pull.log" 2>&1; then
        say "done in $(duration $(($(date +%s) - pi_start)))"
        break
      fi
      say "failed"
      sed 's/^/    /' "$WORK/pull.log" >&2
      [ "$pi_try" -lt "$PULL_TRIES" ] || die "could not download $pi_image, after $PULL_TRIES tries. crictl's message is above.
Check that this machine can reach $(image_registry "$pi_image"). Behind a proxy or a registry mirror,
k3s's own settings for them apply (help/site/install.md, Run it on a site). Running the same
command again carries on from here, and keeps the images already downloaded."
      pi_try=$((pi_try + 1))
      say "    trying again in ${PULL_PAUSE}s (try $pi_try of $PULL_TRIES)"
      sleep "$PULL_PAUSE"
    done
    pi_pulled=$((pi_pulled + 1))
  done
  if [ "$pi_pulled" -gt 0 ]; then
    say "  downloaded $pi_pulled of $pi_count images in $(duration $(($(date +%s) - pi_begin)))"
  fi
}

install_aber() {
  step "Install Aber $ABER_VERSION"
  if [ "$CLUSTER_UP" = 1 ]; then
    ia_last=$(helm history aber -n aber --max 1 -o json 2>/dev/null | sed -n 's/.*"status":"\([a-z-]*\)".*/\1/p')
    case $ia_last in
      pending-*) die "an earlier Helm command on Aber never finished (its status is $ia_last), and Helm
refuses another until it is cleared. 'helm history aber -n aber' shows it. A pending upgrade is
cleared with 'helm rollback aber -n aber'; a pending first install with 'helm uninstall aber -n aber',
which keeps the data volumes. Then run this again." ;;
    esac
  fi
  # pull_images renders this chart with these values to know what to download.
  run helm upgrade --install aber "$CHART" --version "$ABER_VERSION" -n aber --create-namespace \
    -f "$VALUES" -f "$SITE" --timeout 15m ||
    die "Helm stopped. Its error is above: if it names a setting, correct it in $SITE or $VALUES,
then run this again."
}

# What workload $1's pods were doing when its wait ran out, as the rest of the stop message: still
# downloading an image or creating its containers (more time is the cure), failing a download, or
# something its own messages explain. Called only once the wait has failed.
not_ready_reason() {
  # shellcheck disable=SC2016 # the single quotes are meant: $k and $v are go-template variables, not the shell's
  nr_selector=$(kc -n aber get "$1" -o go-template='{{range $k, $v := .spec.selector.matchLabels}}{{$k}}={{$v}},{{end}}' 2>/dev/null) || nr_selector=
  nr_states=
  nr_events=
  if [ -n "$nr_selector" ]; then
    # A line per container: pod, init or main, container, state, its reason, image. A state with
    # neither running nor terminated is waiting, even when Kubernetes leaves it empty.
    nr_container='{{.name}} {{if .state.running}}running -{{else if .state.terminated}}done -{{else}}waiting {{with .state.waiting}}{{or .reason "-"}}{{else}}-{{end}}{{end}} {{.image}}{{"\n"}}'
    nr_states=$(kc -n aber get pods -l "${nr_selector%,}" -o go-template="{{range .items}}{{\$pod := .metadata.name}}{{range .status.initContainerStatuses}}{{\$pod}} init $nr_container{{end}}{{range .status.containerStatuses}}{{\$pod}} main $nr_container{{end}}{{end}}" 2>/dev/null) || nr_states=
    nr_events=$(kc -n aber get events --field-selector involvedObject.kind=Pod -o go-template='{{range .items}}{{.involvedObject.name}} {{.reason}} {{.message}}{{"\n"}}{{end}}' 2>/dev/null) || nr_events=
  fi
  # The first of: a failed download, an image a pod began and never finished downloading, an init
  # container still running, a container still being created. As `kind pod what`.
  nr_found=$(printf '%s\n--events--\n%s\n' "$nr_states" "$nr_events" | awk '
    $0 == "--events--" { events = 1; next }
    !events && NF == 6 {
      pod[$1] = 1
      if ($4 == "waiting" && ($5 == "ErrImagePull" || $5 == "ImagePullBackOff")) { if (failed == "") failed = $1 " " $6 }
      else if ($2 == "init" && $4 == "running") { if (init == "") init = $1 " " $3 }
      else if ($4 == "waiting" && ($5 == "ContainerCreating" || $5 == "PodInitializing")) { if (creating == "") creating = $1 " -" }
      next
    }
    events && ($1 in pod) && ($2 == "Pulling" || $2 == "Pulled") {
      split($0, quoted, "\"")
      if ($2 == "Pulling") began[$1 " " quoted[2]] = 1; else finished[$1 " " quoted[2]] = 1
    }
    END {
      for (k in began) if (!(k in finished)) { pulling = k; break }
      if (failed != "") print "failed " failed
      else if (pulling != "") print "pulling " pulling
      else if (init != "") print "init " init
      else if (creating != "") print "creating " creating
    }') || nr_found=
  # Its kind, pod and what, at the single spaces awk put between them.
  nr_kind=${nr_found%% *}
  nr_rest=${nr_found#* }
  nr_pod=${nr_rest%% *}
  nr_what=${nr_rest#* }
  case $nr_kind in
    failed) printf '%s' "Its pod $nr_pod could not download $nr_what.
Kubernetes keeps trying. Check that this machine can reach $(image_registry "$nr_what"), then run the
same command again: it carries on from here." ;;
    pulling) printf '%s' "Its pod $nr_pod was still downloading $nr_what.
Nothing needs fixing: run the same command again, and it carries on from here." ;;
    init) printf '%s' "Its pod $nr_pod was still in its init container $nr_what, which runs first.
'kubectl -n aber logs $nr_pod -c $nr_what' says what it waits for.
Running the same command again carries on from here." ;;
    creating) printf '%s' "Its pod $nr_pod was still creating its containers, which usually needs only more time.
Run the same command again: it carries on from here. If it stops here again,
'kubectl -n aber describe pod $nr_pod' says why." ;;
    *) printf '%s' "'kubectl -n aber describe $1' and its pods' logs say why.
Running the same command again carries on from here." ;;
  esac
}

wait_and_test() {
  step "Wait for every part of Aber to start, then test it"
  if [ "$DRY_RUN" = 1 ]; then
    say "  would run: kubectl -n aber rollout status <each StatefulSet and Deployment> --timeout=10m"
    say "  would run: helm test aber -n aber"
    return 0
  fi
  # One workload at a time, never `helm install --wait`: on a first install the workloads wait for
  # database roles that Helm's post-install hooks create, and --wait holds the hooks back.
  wt_list=$(kc -n aber get statefulset,deploy -o name) || die "could not list Aber's workloads."
  for wt_name in $wt_list; do
    kc -n aber rollout status "$wt_name" --timeout=10m ||
      die "$wt_name did not start within 10 minutes.
$(not_ready_reason "$wt_name")"
  done
  helm test aber -n aber ||
    die "Aber's checks failed. 'helm test aber -n aber --logs' shows what each found."
}

save_root_certificate() {
  step "Save the root certificate"
  if [ "$DRY_RUN" = 1 ]; then
    say "  would write $CA_FILE"
    return 0
  fi
  kc -n cert-manager get secret aber-ca-key-pair -o jsonpath='{.data.tls\.crt}' >"$WORK/ca.b64" ||
    die "could not read the root certificate from cert-manager."
  base64 -d "$WORK/ca.b64" >"$WORK/aber-ca.crt" || die "the root certificate cert-manager holds did not decode."
  grep -q 'BEGIN CERTIFICATE' "$WORK/aber-ca.crt" || die "the root certificate cert-manager holds is not a certificate."
  install -m 644 "$WORK/aber-ca.crt" "$CA_FILE"
  CA_COPY=
  if [ -n "${USER_HOME:-}" ]; then
    CA_COPY=$USER_HOME/aber-ca.crt
    install -m 644 -o "$SUDO_USER" -g "$USER_GROUP" "$WORK/aber-ca.crt" "$CA_COPY"
  fi
  say "  saved to $CA_FILE${CA_COPY:+ and $CA_COPY}"
}

finish() {
  if [ "$DRY_RUN" = 1 ]; then
    say ""
    say "Dry run finished. Nothing was changed."
    return 0
  fi
  fi_password=$(yaml_value "$VALUES" firstAdministratorPassword)
  [ -n "$fi_password" ] || fi_password="(not in $VALUES)"
  say ""
  say "Aber $ABER_VERSION is installed, and its checks passed: the link between the databases,"
  say "the API through the gateway, the broker over TLS, ingestion and the dashboard."
  say ""
  printf '  %-12s %s\n' "Sign in at" "https://app.$DOMAIN" "Email" "$EMAIL" "Password" "$fi_password"
  if [ "$RERUN" = 1 ]; then
    say "               The password the account was created with. If it has been changed since,"
    say "               the new one stands."
  fi
  say ""
  say "Every password and key is in $VALUES. Keep it safe."
  fi_dns=$(dns_advice)
  if [ -n "$fi_dns" ]; then
    say ""
    say "$fi_dns"
  fi
  fi_copy=
  [ -z "$CA_COPY" ] || fi_copy=" (copied to $CA_COPY)"
  say ""
  say "Install the root certificate, $CA_FILE$fi_copy, on every"
  say "browser and gateway that will use Aber. Until then every page shows a certificate warning:"
  say "$REPO_URL/blob/v$ABER_VERSION/help/site/install.md#8-install-the-root-certificate"
}

aber_install() {
  set -eu
  # Files that hold secrets get their mode set where they are written. A tighter umask would leak
  # into the k3s, Helm and NodeSource installers, and apt ignores a keyring it cannot read.
  umask 022
  F_DOMAIN='' F_EMAIL='' F_SITE='' F_ADDRESS='' F_IRI=''
  SOURCE_DIR=${ABER_SOURCE_DIR:-}
  YES=0 DRY_RUN=0 SKIP_HARDWARE=0
  STEP=0 MISSING='' CLUSTER_UP=0 RERUN=0 USER_HOME='' USER_GROUP='' CA_COPY=''
  export KUBECONFIG="$K3S_CONFIG"
  parse_args "$@"

  say "Aber $ABER_VERSION server installer"
  if [ "$DRY_RUN" = 1 ]; then say "Dry run: every check and question, then what would run. Nothing is changed."; fi
  say ""
  say "Checking this machine"
  check_platform
  check_hardware
  check_forge_port
  check_existing_install
  ask_questions
  confirm

  WORK=$(mktemp -d /tmp/aber-install.XXXXXX)
  trap 'rm -rf "$WORK"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  fetch_source
  raise_inotify_limits
  install_k3s
  install_helm_and_node
  prepare_cluster
  write_site_files
  pull_images
  install_aber
  wait_and_test
  save_root_certificate
  finish
}

aber_install "$@" </dev/null
