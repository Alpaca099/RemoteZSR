#!/bin/bash
set -euo pipefail
cd /opt/lmp/stage1218
b=$(mktemp -d /opt/lmp/backup-beta-XXXXXX)
echo "$b"
c=/etc/caddy/lmp.caddy
d=/etc/systemd/system/lmp-accounts.service.d
cp -a "$c" /opt/lmp/accounts/accounts.mjs /opt/lmp/ops/ops.* "$b/"
python3 - "$b" <<'PY'
import sqlite3,sys
db=sqlite3.connect('/opt/lmp/data/accounts/accounts.sqlite')
bak=sqlite3.connect(sys.argv[1]+'/snapshot.db')
db.backup(bak)
assert bak.execute('pragma integrity_check').fetchone()[0]=='ok'
from pathlib import Path
p=Path('/etc/caddy/lmp.caddy')
s=p.read_text()
assert s.count(' @lmpaccount path')==1
Path('new.caddy').write_text(s.replace(' @lmpaccount path',''' handle /beta {
  root * /srv/lmp-beta
  rewrite * /beta.html
  header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  header Cache-Control "no-store"
  file_server
 }
 redir /beta/ /beta 302
 @downloads path /beta/beta.js /beta/LICENSE /beta/LMP-Setup-0.22.9-x64.exe /beta/LMP-Beta-0.22.11-arm64.apk
 handle @downloads {
  uri strip_prefix /beta
  root * /srv/lmp-beta
  file_server
 }
 @lmpaccount path''').replace('reverse_proxy 127.0.0.1:3103','''reverse_proxy 127.0.0.1:3103 {
   header_up X-LMP-Client {remote_host}
  }''',1))
PY
mkdir -p "$d" /srv/lmp-beta
test ! -e "$d/beta.conf"
install -m644 beta.html beta.js LMP-* LICENSE /srv/lmp-beta/
rollback(){
 cp "$b/lmp.caddy" "$c"
 cp "$b/accounts.mjs" /opt/lmp/accounts/
 cp "$b"/ops.* /opt/lmp/ops/
 rm -f "$d/beta.conf"
 systemctl daemon-reload
 systemctl restart lmp-accounts lmp-ops
 systemctl reload caddy-aihub
}
trap rollback ERR
cat new.caddy > "$c"
/usr/local/bin/caddy validate --config /etc/caddy/Caddyfile >/dev/null
install -m644 accounts.mjs /opt/lmp/accounts/
install -m644 ops.mjs ops.js ops.html /opt/lmp/ops/
printf '[Service]\nEnvironment=LMP_BETA_ONLY=1\n' > "$d/beta.conf"
systemctl daemon-reload
systemctl restart lmp-accounts lmp-ops
sleep 2
curl --retry 6 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:3103/health
curl --retry 6 --retry-connrefused --retry-delay 1 -fsS --unix-socket /run/lmp-ops/admin.sock http://127.0.0.1:13114/ | grep -q issue
systemctl reload caddy-aihub
systemctl is-active lmp-accounts lmp-ops caddy-aihub
