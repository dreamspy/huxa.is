#!/usr/bin/env bash
# One-time server setup for deploying from the box: installs the root half of a
# deploy (<PROJECT>-activate), the read-only helpers behind prod.sh and the
# sudoers rules that let the dev user run them, and nothing else, as root. Safe to re-run; re-run after changing the activate
# script in the repo:
#   ssh <host> 'sudo bash <REPO>/<SCRIPTS_DIR>/server_ship_setup.sh'

set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
need_root

install -m 755 -o root -g root "$REPO/$INFRA_DIR/sudo/$PROJECT-activate" "$ACTIVATE"
# The read-only helpers behind prod.sh, when the conf asks for them.
for helper in "$QUERY" "$LOGS"; do
    src="$REPO/$INFRA_DIR/sudo/$(basename "$helper")"
    if [ -f "$src" ]; then
        install -m 755 -o root -g root "$src" "$helper"
    else
        rm -f "$helper"
    fi
done
install -m 440 -o root -g root "$REPO/$INFRA_DIR/sudo/$DEV_USER" "/etc/sudoers.d/$DEV_USER"
visudo -cf "/etc/sudoers.d/$DEV_USER"
echo "== what $DEV_USER may run as root"
sudo -Hu "$DEV_USER" sudo -n -l | sed -n '/may run/,$p'
