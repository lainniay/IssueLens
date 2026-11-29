#!/bin/sh
# Run inside the OceanBase container after an interrupted first boot.
set -eu
case "${OB_TENANT_PASSWORD:-}" in
  ''|*[!a-zA-Z0-9]*) echo 'Expected the generated alphanumeric tenant password.' >&2; exit 1 ;;
esac
sql() {
  obclient -h127.0.0.1 -P2881 -A -N -B "$@"
}
exists=$(MYSQL_PWD="$OB_SYS_PASSWORD" sql -uroot@sys -Doceanbase -e "SELECT COUNT(*) FROM DBA_OB_TENANTS WHERE TENANT_NAME='test'")
case "$exists" in
  0) obd cluster tenant create obcluster -n test -o express_oltp ;;
  1) ;;
  *) echo 'Unexpected tenant lookup result' >&2; exit 1 ;;
esac
for attempt in $(seq 1 60); do
  if MYSQL_PWD="$OB_TENANT_PASSWORD" sql -uroot@test -e 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  if MYSQL_PWD='' sql -uroot@test -e 'SELECT 1' >/dev/null 2>&1; then
    printf "ALTER USER root IDENTIFIED BY '%s';\n" "$OB_TENANT_PASSWORD" | MYSQL_PWD='' sql -uroot@test
    break
  fi
  sleep 2
done
export MYSQL_PWD="$OB_TENANT_PASSWORD"
sql -uroot@test -e 'CREATE DATABASE IF NOT EXISTS issuelens'
sql -uroot@test -Dissuelens -e 'SELECT DATABASE(), 1'
