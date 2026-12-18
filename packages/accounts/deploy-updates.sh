#!/bin/bash
set -euo pipefail
cd /opt/lmp/stage1218
b=$(mktemp -d /opt/lmp/backup-updates-XXXXXX)
echo "$b"
c=/etc/caddy/lmp.caddy
cp -a "$c" /opt/lmp/accounts/accounts.mjs /opt/lmp/ops/ops.* /srv/lmp-beta/beta.* "$b/"
python3 - "$b" <<'PY'
import sqlite3,sys
db=sqlite3.connect('/opt/lmp/data/accounts/accounts.sqlite')
bak=sqlite3.connect(sys.argv[1]+'/snapshot.db')
db.backup(bak)
assert bak.execute('pragma integrity_check').fetchone()[0]=='ok'
PY
rollback(){
 cp "$b/lmp.caddy" "$c"
 cp "$b/accounts.mjs" /opt/lmp/accounts/
 cp "$b"/ops.* /opt/lmp/ops/
 cp "$b"/beta.* /srv/lmp-beta/
 systemctl restart lmp-accounts lmp-ops
 systemctl reload caddy-aihub
}
trap rollback ERR
sed -i 's|@lmpaccount path /v1/\* /account|@lmpaccount path /v1/* /updates/* /account|' "$c"
grep -Fq '/updates/*' "$c"
/usr/local/bin/caddy validate --config /etc/caddy/Caddyfile >"$b/validate.log" 2>&1
install -m644 accounts.mjs releases.mjs /opt/lmp/accounts/
install -m644 ops.mjs ops.js ops.html releases.mjs /opt/lmp/ops/
install -m644 beta.html beta.js /srv/lmp-beta/
systemctl restart lmp-accounts lmp-ops
sleep 3
curl --retry 8 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:3103/health
curl --retry 6 --retry-connrefused --retry-delay 1 -fsS --unix-socket /run/lmp-ops/admin.sock http://127.0.0.1:13114/ -o "$b/check"
grep -q candidate "$b/check"
systemctl reload caddy-aihub
systemctl is-active lmp-accounts lmp-ops caddy-aihub
