#!/bin/sh
# Validates that a release images.env only contains immutable image digests.
# Usage: sh check-image-refs.sh <images.env> [<compose.yml>] [<release-manifest.json>]
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
    echo "usage: $0 <images.env> [<compose.yml>] [<release-manifest.json>]" >&2
    exit 64
fi

images_env=$1
compose_file=${2:-}
manifest_file=${3:-}

require_file() {
    if [ ! -r "$1" ]; then
        echo "Required release file is not readable: $1" >&2
        exit 1
    fi
}

require_file "$images_env"

check_ref() {
    name=$1
    value=$2
    if [ -z "$value" ] || [ "$value" = "${value#*@sha256:}" ]; then
        echo "Refusing unpinned image in $name: '${value}' (expected ref@sha256:<64 lowercase hex>)" >&2
        exit 1
    fi
    case $value in
        *'$'*|*' '*|*'	'*|*'@@'*)
            echo "Refusing malformed image reference in $name" >&2
            exit 1
            ;;
    esac
    if ! printf '%s\n' "$value" | grep -Eq '^[^[:space:]@]+(:[^[:space:]@]+)?@sha256:[0-9a-f]{64}$'; then
        echo "Refusing malformed image reference in $name: '$value'" >&2
        exit 1
    fi
}

read_unique() {
    key=$1
    count=$(grep -c "^${key}=" "$images_env" || true)
    if [ "$count" -ne 1 ]; then
        echo "Release images.env must contain exactly one ${key}= line (found $count)" >&2
        exit 1
    fi
    value=$(sed -n "s/^${key}=//p" "$images_env")
    printf '%s' "$value"
}

api_ref=$(read_unique GURACH_API_IMAGE)
client_ref=$(read_unique GURACH_CLIENT_IMAGE)
mongo_ref=$(read_unique GURACH_MONGO_IMAGE)
check_ref GURACH_API_IMAGE "$api_ref"
check_ref GURACH_CLIENT_IMAGE "$client_ref"
check_ref GURACH_MONGO_IMAGE "$mongo_ref"

if [ -n "$compose_file" ]; then
    require_file "$compose_file"
    if ! grep -Eq '^[[:space:]]+image:[[:space:]]+\$\{GURACH_MONGO_IMAGE:-mongo@sha256:[0-9a-f]{64}\}[[:space:]]*$' "$compose_file"; then
        echo "Refusing compose file without a pinned default MongoDB image: $compose_file" >&2
        exit 1
    fi
    if grep -E '^[[:space:]]+image:' "$compose_file" | grep -Ev '(\$\{GURACH_(API|CLIENT|MONGO)_IMAGE([:-][^}]*)?\}|@sha256:[0-9a-f]{64})' >/dev/null; then
        echo "Refusing unpinned image entry in $compose_file" >&2
        exit 1
    fi
fi

if [ -n "$manifest_file" ]; then
    require_file "$manifest_file"
    for ref in "$api_ref" "$client_ref" "$mongo_ref"; do
        digest=${ref##*@}
        if ! grep -Fq "\"ref\":\"$ref\"" "$manifest_file" || ! grep -Fq "\"digest\":\"$digest\"" "$manifest_file"; then
            echo "Release images.env does not match release manifest: $ref" >&2
            exit 1
        fi
    done
fi

echo "Release image references are immutable and accepted."
