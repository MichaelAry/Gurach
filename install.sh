#!/bin/sh
set -eu
umask 077
source_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
state=${GURACH_INSTALL_DIR:-"$HOME/.local/share/gurach"}
mkdir -p "$state"
state=$(CDPATH='' cd -- "$state" && pwd)
chmod 700 "$state"
chmod 600 "$state/install.lock" 2>/dev/null || true
exec 9>"$state/install.lock"
chmod 600 "$state/install.lock" 2>/dev/null || true
flock -n 9 || { echo 'Gurach installation is already running.' >&2; exit 1; }

install_env="$state/install.env"
images_env="$state/images.env"
images_pending="$images_env.pending"
env_pending="$state/install.env.pending"
cleanup() {
    rm -f "$state/install.env.tmp" "$env_pending" "$images_pending"
}
trap cleanup EXIT

env_value() {
    sed -n "s/^$2=//p" "$1" | sed -n '1p'
}

validate_port() {
    _name=$1
    _value=$2
    case "$_value" in
        ''|*[!0-9]*|0*)
            printf 'Invalid %s in %s: expected a port number from 1 to 65535.\n' "$_name" "$install_env" >&2
            exit 1
            ;;
    esac
    if [ "${#_value}" -gt 5 ] || [ "$_value" -gt 65535 ]; then
        printf 'Invalid %s in %s: expected a port number from 1 to 65535.\n' "$_name" "$install_env" >&2
        exit 1
    fi
}

field_keyring_b64() {
    key=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    printf '{"active":"v1","keys":{"v1":"%s"}}' "$key" | base64 | tr -d '\n'
}

validate_keyring_value() {
    _value=$1
    case "$_value" in
        ''|*[!A-Za-z0-9+/=]*) return 1 ;;
    esac
    if [ $(( ${#_value} % 4 )) -ne 0 ]; then return 1; fi
    if ! printf '%s' "$_value" | base64 -d >/dev/null 2>&1; then return 1; fi
    _decoded=$(printf '%s' "$_value" | base64 -d 2>/dev/null || true)
    case "$_decoded" in
        *'"active"'*'"keys"'*) return 0 ;;
        *) return 1 ;;
    esac
}

validate_migrator_value() {
    case "$1" in
        ''|*[!A-Za-z0-9._~-]*) return 1 ;;
        *) return 0 ;;
    esac
}

append_env_line() {
    _path=$1
    _name=$2
    _value=$3
    if [ -s "$_path" ] && [ -n "$(tail -c 1 "$_path")" ]; then
        printf '\n' >> "$_path"
    fi
    printf 'GURACH_%s=%s\n' "$_name" "$_value" >> "$_path"
}

validate_pinned_ref() {
    _name=$1
    _value=$2
    if [ -z "$_value" ] || ! printf '%s\n' "$_value" | grep -Eq '^[^[:space:]@]+(:[^[:space:]@]+)?@sha256:[0-9a-f]{64}$'; then
        printf 'Refusing unpinned or malformed image for %s: %s\n' "$_name" "$_value" >&2
        exit 1
    fi
}

validate_install_env() {
    for key in MONGO_KEY MONGO_ROOT_PASSWORD MONGO_APP_PASSWORD CACHE_SECRET INITIAL_PASSWORD; do
        value=$(env_value "$install_env" "GURACH_$key")
        if [ -z "$value" ]; then
            printf 'Missing GURACH_%s in %s. Restore the file from backup or move it aside before a new installation.\n' "$key" "$install_env" >&2
            exit 1
        fi
    done
    for key in GURACH_WEB_PORT GURACH_API_PORT; do
        value=$(env_value "$install_env" "$key")
        if [ -n "$value" ]; then validate_port "$key" "$value"; fi
    done
    if grep -q '^GURACH_FIELD_KEYRING_B64=' "$install_env"; then
        keyring=$(env_value "$install_env" GURACH_FIELD_KEYRING_B64)
        if ! validate_keyring_value "$keyring"; then
            printf 'Invalid GURACH_FIELD_KEYRING_B64 in %s. Restore the file from backup or move it aside before a new installation.\n' "$install_env" >&2
            exit 1
        fi
    fi
    if grep -q '^GURACH_MONGO_MIGRATOR_PASSWORD=' "$install_env"; then
        migrator=$(env_value "$install_env" GURACH_MONGO_MIGRATOR_PASSWORD)
        if ! validate_migrator_value "$migrator"; then
            printf 'Invalid GURACH_MONGO_MIGRATOR_PASSWORD in %s. Restore the file from backup or move it aside before a new installation.\n' "$install_env" >&2
            exit 1
        fi
    fi
}

if [ -s "$install_env" ]; then
    # Validate existing secrets read-only before any mutation or Docker action.
    validate_install_env
fi

admin() {
    if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi
}

engine() {
    docker --host unix:///var/run/docker.sock "$@"
}

docker_cmd() {
    if [ "$docker_as_root" = yes ]; then admin docker --host unix:///var/run/docker.sock "$@"; else engine "$@"; fi
}

verify_pulled_image() {
    _ref=$1
    _digest=${_ref##*@}
    _repo=${_ref%@*}
    _last=${_repo##*/}
    case "$_last" in *:*) _repo=${_repo%:*} ;; esac
    _expected="${_repo}@${_digest}"
    _found=$(docker_cmd image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$_ref" 2>/dev/null || true)
    if ! printf '%s\n' "$_found" | grep -Fxq "$_expected"; then
        printf 'Refusing to deploy %s: pulled image digest does not match %s\n' "$_ref" "$_expected" >&2
        exit 1
    fi
}

docker_as_root=no
if ! engine info >/dev/null 2>&1 || ! engine compose version >/dev/null 2>&1; then
    if [ -S /var/run/docker.sock ] && engine compose version >/dev/null 2>&1 &&
        admin docker --host unix:///var/run/docker.sock info >/dev/null 2>&1; then
        docker_as_root=yes
    else
        . /etc/os-release
        if [ "${ID:-}" != ubuntu ] || [ "${VERSION_ID:-}" != 24.04 ] ||
            [ "$(uname -m)" != x86_64 ] || [ ! -d /run/systemd/system ]; then
            echo 'Automatic Docker installation requires Ubuntu 24.04 x64 with systemd.' >&2
            exit 1
        fi
        if engine compose version >/dev/null 2>&1; then
            :
        elif dpkg-query -W -f='${db:Status-Status}' docker.io 2>/dev/null | grep -qx installed; then
            admin apt-get update
            admin env DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-v2
        else
            admin apt-get update
            admin env DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl
            admin install -d -m 0755 /etc/apt/keyrings
            curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$state/docker.asc"
            admin install -m 0644 "$state/docker.asc" /etc/apt/keyrings/docker.asc
            printf '%s\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable' |
                admin tee /etc/apt/sources.list.d/gurach-docker.list >/dev/null
            admin apt-get update
            admin env DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
        fi
        admin systemctl enable --now docker
        if ! engine info >/dev/null 2>&1; then docker_as_root=yes; fi
    fi
fi
docker_cmd info >/dev/null
docker_cmd compose version

prepare_env_pending() {
    if [ -s "$install_env" ]; then
        cp "$install_env" "$env_pending"
    else
        : > "$env_pending"
    fi
    if [ ! -s "$env_pending" ]; then
        for key in MONGO_KEY MONGO_ROOT_PASSWORD MONGO_APP_PASSWORD MONGO_MIGRATOR_PASSWORD CACHE_SECRET INITIAL_PASSWORD; do
            append_env_line "$env_pending" "$key" "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
        done
    fi
    if ! grep -q '^GURACH_FIELD_KEYRING_B64=' "$env_pending"; then
        # Upgrade an existing installation: keep every existing secret and append one keyring.
        append_env_line "$env_pending" FIELD_KEYRING_B64 "$(field_keyring_b64)"
    fi
    if ! grep -q '^GURACH_MONGO_MIGRATOR_PASSWORD=' "$env_pending"; then
        # Upgrade an existing installation: keep existing keyring/secrets and append a separate migrator secret.
        append_env_line "$env_pending" MONGO_MIGRATOR_PASSWORD "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
    fi
    chmod 600 "$env_pending"
}
prepare_env_pending

payload="$state/runtime"
mkdir -p "$payload/deploy" "$payload/docker/mongo"
cp "$source_dir/deploy/compose.yml" "$source_dir/deploy/mongo-ready.js" "$source_dir/deploy/setup.mjs" "$payload/deploy/"
for extra in base-images.env release-manifest.json check-image-refs.sh; do
    if [ -f "$source_dir/deploy/$extra" ]; then cp "$source_dir/deploy/$extra" "$payload/deploy/"; fi
done
cp "$source_dir/docker/mongo/"*.js "$source_dir/docker/mongo/"*.sh "$payload/docker/mongo/"
# Bind-mounted scripts must be readable by the unprivileged container users.
chmod 644 "$payload/deploy/"* "$payload/docker/mongo/"*
compose() {
    docker_cmd compose --env-file "$images_env" --env-file "$install_env" -f "$payload/deploy/compose.yml" "$@"
}

rm -f "$images_pending"
if [ -f "$source_dir/deploy/images.env" ]; then
    if [ ! -f "$source_dir/deploy/release-manifest.json" ]; then
        printf 'Refusing release archive without deploy/release-manifest.json\n' >&2
        exit 1
    fi
    sh "$source_dir/deploy/check-image-refs.sh" \
        "$source_dir/deploy/images.env" \
        "$source_dir/deploy/compose.yml" \
        "$source_dir/deploy/release-manifest.json"
    cp "$source_dir/deploy/images.env" "$images_pending"
    chmod 600 "$images_pending"
    for key in GURACH_API_IMAGE GURACH_CLIENT_IMAGE GURACH_MONGO_IMAGE; do
        value=$(env_value "$images_pending" "$key")
        if [ -z "$value" ]; then
            printf 'Missing %s in %s.\n' "$key" "$source_dir/deploy/images.env" >&2
            exit 1
        fi
        validate_pinned_ref "$key" "$value"
    done
    if ! docker_cmd compose --env-file "$images_pending" --env-file "$env_pending" \
        -f "$payload/deploy/compose.yml" pull mongodb api client; then
        printf 'Could not download Gurach images. Check network access and free disk space, then run the installer again. Existing data was not changed.\n' >&2
        exit 1
    fi
    for key in GURACH_API_IMAGE GURACH_CLIENT_IMAGE GURACH_MONGO_IMAGE; do
        verify_pulled_image "$(env_value "$images_pending" "$key")"
    done
else
    if [ ! -s "$source_dir/deploy/base-images.env" ]; then
        printf 'Missing %s/deploy/base-images.env for a source build.\n' "$source_dir" >&2
        exit 1
    fi
    node_image=$(env_value "$source_dir/deploy/base-images.env" GURACH_NODE_IMAGE)
    mongo_image=$(env_value "$source_dir/deploy/base-images.env" GURACH_MONGO_IMAGE)
    validate_pinned_ref GURACH_NODE_IMAGE "$node_image"
    validate_pinned_ref GURACH_MONGO_IMAGE "$mongo_image"
    printf 'GURACH_NODE_IMAGE=%s\nGURACH_MONGO_IMAGE=%s\n' "$node_image" "$mongo_image" > "$images_pending"
    chmod 600 "$images_pending"
    if ! docker_cmd compose --env-file "$images_pending" --env-file "$env_pending" \
        -f "$source_dir/deploy/compose.yml" -f "$source_dir/deploy/compose.build.yml" build api client; then
        printf 'Could not build Gurach images. Check network access, free disk space and Docker, then run the installer again. Existing data was not changed.\n' >&2
        exit 1
    fi
fi
chmod 600 "$images_pending"
mv "$images_pending" "$images_env"
chmod 600 "$images_env"
chmod 600 "$env_pending"
mv "$env_pending" "$install_env"
chmod 600 "$install_env"
validate_install_env

if [ -n "${GURACH_WEB_PORT:-}" ]; then validate_port GURACH_WEB_PORT "$GURACH_WEB_PORT"; fi
if [ -n "${GURACH_API_PORT:-}" ]; then validate_port GURACH_API_PORT "$GURACH_API_PORT"; fi

if ! compose up -d --wait --wait-timeout 180; then
    {
        printf 'Gurach services did not become ready. Recent container logs:\n'
        compose logs --no-color --tail 35 mongodb setup api client 2>&1 || true
    } 2>&1 | tee "$state/install-error.log" >&2
    chmod 600 "$state/install-error.log" 2>/dev/null || true
    printf 'Setup log: %s/install-error.log\n' "$state" >&2
    printf 'Existing data was not deleted. Check the reported cause, local port availability and free disk space, then run the installer again.\n' >&2
    exit 1
fi
web_port=${GURACH_WEB_PORT:-$(env_value "$install_env" GURACH_WEB_PORT)}
printf 'Gurach is ready at http://localhost:%s\nInitial account: gurach. Password: GURACH_INITIAL_PASSWORD in %s/install.env\n' "${web_port:-3000}" "$state"
