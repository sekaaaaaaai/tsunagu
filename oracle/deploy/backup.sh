#!/bin/bash
set -euo pipefail
umask 077

if [[ $(id -u) != 0 ]]; then
    printf '%s\n' 'rootで実行してください。' >&2
    exit 1
fi

case $(systemctl show --property=ActiveState --value tsunagu.service) in
    inactive|failed) ;;
    *)
        printf '%s\n' 'DBと画像の整合性を保つため、tsunagu.serviceを停止してください。' >&2
        exit 1
        ;;
esac

backup_root=/var/lib/tsunagu/backups
postgres_bin=/usr/lib/postgresql/17/bin
install -d -m 0700 "$backup_root"
backup_time=$(date -u +%Y%m%dT%H%M%S%NZ)
staging=$(mktemp -d "$backup_root/.pending.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT

runuser -u tsunagu -- "$postgres_bin/pg_dump" --host=/var/run/postgresql --port=5433 \
    --dbname=tsunagu_live --format=custom > "$staging/postgresql.dump"
tar --directory=/var/lib/tsunagu --create --gzip --file="$staging/media.tar.gz" media
"$postgres_bin/pg_restore" --list "$staging/postgresql.dump" > /dev/null
tar --list --gzip --file="$staging/media.tar.gz" > /dev/null
(
    cd "$staging"
    sha256sum postgresql.dump media.tar.gz > SHA256SUMS
)
mv -T "$staging" "$backup_root/$backup_time"
printf '%s\n' "$backup_root/$backup_time"
