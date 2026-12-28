#!/usr/bin/env bash
# Look at production without changing it.
#   prod.sh query "<sql>"   read-only SQL on PROD_DB (or SQL on stdin)
#   prod.sh log [since]     the SERVICE log, since "1 day ago" by default
# Both go through sudo to helpers server_ship_setup.sh installs, which is why
# .claude/settings.json can allow this script while sudo itself still asks.

set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"

case "${1:-}" in
    query)
        [ -n "$PROD_DB" ] || die "PROD_DB is not set in workflow.conf"
        [ -x "$QUERY" ] || die "$QUERY missing: run server_ship_setup.sh as root"
        if [ $# -ge 2 ]; then
            printf '%s\n' "$2" | sudo -n -u "$SERVICE_USER" "$QUERY"
        else
            sudo -n -u "$SERVICE_USER" "$QUERY"
        fi
        ;;
    log)
        [ -n "$SERVICE" ] || die "SERVICE is not set in workflow.conf"
        [ -x "$LOGS" ] || die "$LOGS missing: run server_ship_setup.sh as root"
        sudo -n "$LOGS" "${2:-1 day ago}"
        ;;
    *) sed -n '2,4p' "$0" >&2; exit 1 ;;
esac
