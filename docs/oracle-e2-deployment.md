# 名刺管理のOracle E2デプロイ

ふたば家計簿と同じE2にDjango版を配置する手順です。Nginxでは名刺管理に `tsunagu.duckdns.org` 専用の仮想ホストを割り当てます。名刺管理は専用のOSユーザー、PostgreSQLのDBとロール、systemdサービスで動かします。

| 項目 | 配置先 |
| --- | --- |
| 公開URL | `https://tsunagu.duckdns.org/` |
| 旧URL | `https://129.203.164.189/tsunagu/` から公開URLへ転送 |
| アプリ | `/srv/tsunagu/current` → `/srv/tsunagu/releases/<コミット>` |
| 設定 | `/etc/tsunagu/production.env`（rootのみ読み取り） |
| サービス | `tsunagu.service`、Gunicorn `127.0.0.1:8001` |
| DB | `tsunagu_live`、ロール `tsunagu`、PostgreSQL Unixソケット、ポート5433 |
| 非公開の名刺画像 | `/var/lib/tsunagu/media`（アプリ経由で配信） |
| バックアップ | `/var/lib/tsunagu/backups`（rootのみ読み取り） |

## 初回準備

家計簿のデプロイと同じSSH経路で接続し、ホスト鍵を照合します。空きメモリ、ディスク、既存の家計簿とNginxの状態、8001番が空いていることを確認します。

```sh
free -m
df -h /
systemctl is-active household-e2 nginx
ss -ltn 'sport = :8001'
```

E2上で専用ユーザーとディレクトリを用意します。PostgreSQLは既存の5433番のクラスタに専用DBを作ります。接続テストで、専用OSユーザーがUnixソケットから同名ロールとして接続できることを確認します。

```sh
sudo useradd --system --no-create-home --user-group --shell /usr/sbin/nologin tsunagu
sudo install -d -m 0755 /srv/tsunagu/releases /var/lib/tsunagu
sudo install -d -m 0700 -o tsunagu -g tsunagu /var/lib/tsunagu/media
sudo install -d -m 0700 /etc/tsunagu /var/lib/tsunagu/backups

sudo -u postgres createuser -p 5433 --no-createdb --no-createrole --no-superuser tsunagu
sudo -u postgres createdb -p 5433 --owner=tsunagu tsunagu_live
sudo -u postgres psql -Xp 5433 -v ON_ERROR_STOP=1 \
  -c 'REVOKE CONNECT ON DATABASE tsunagu_live FROM PUBLIC;'
sudo -u tsunagu psql -Xh /var/run/postgresql -p 5433 -d tsunagu_live \
  -c 'SELECT current_database(), current_user;'
```

本番設定を初回に作成します。後のリリースでも同じ `DJANGO_SECRET_KEY` を使います。

```sh
sudo sh -eu -c '
  umask 077
  set -C
  {
    printf "DJANGO_SECRET_KEY=%s\n" "$(python3 -c "import secrets; print(secrets.token_urlsafe(48))")"
    cat
  } > /etc/tsunagu/production.env
' <<'ENV'
DJANGO_ALLOWED_HOSTS=tsunagu.duckdns.org
DJANGO_CSRF_TRUSTED_ORIGINS=https://tsunagu.duckdns.org
DJANGO_SECURE=true
DJANGO_MEDIA_ROOT=/var/lib/tsunagu/media
DB_NAME=tsunagu_live
DB_USER=tsunagu
DB_HOST=/var/run/postgresql
DB_PORT=5433
ENV
```

旧URLで稼働中の環境を切り替える場合は、既存環境ファイルをrootだけが読める場所へ退避し、`sudoedit /etc/tsunagu/production.env` で上記のホストとオリジンを設定します。ルートパスで配信するため `DJANGO_SCRIPT_NAME` の行を除きます。`DJANGO_SECRET_KEY` とデータの保存先は既存値を引き継ぎます。環境ファイルの更新は証明書の発行後に行い、名刺管理サービスを再起動します。

### 写真の読み取りを有効にする

OpenAI APIの認証情報は、systemdの `LoadCredential` 経由で名刺管理サービスに渡します。`sudo systemctl edit tsunagu.service` で、`/path/to/openai-key` を利用するキーファイルの絶対パスに置き換えます。

```ini
[Service]
LoadCredential=openai_card_api_key:/path/to/openai-key
Environment=OPENAI_CARD_API_KEY_FILE=%d/openai_card_api_key
```

`sudo systemctl restart tsunagu.service` で反映します。登録画面で架空の名刺写真を読み取り、項目が候補として入ることを確認します。APIキーの値はユニットや環境ファイルへ記載せず、写真は読み取りボタンを押したときだけOpenAIに送信されます。

## リリース

MacでDjangoのテストを実行し、配信するコミットを決めます。Gitで追跡されている `oracle/` の内容を転送します。`e2_ssh_config` には、Mac上で家計簿のSSH接続に使っている設定ファイルを指定します。

```sh
revision=$(git rev-parse --verify 'HEAD^{commit}')
git archive --format=tar.gz "${revision}:oracle" |
  ssh -F "$e2_ssh_config" oracle-futaba \
    "umask 077 && mkdir -p ~/tsunagu-releases && cat > ~/tsunagu-releases/$revision.tar.gz"
```

E2で同じ `revision` を指定し、配信用ファイルを準備します。仮想環境と収集済みの静的ファイルはリリースごとに置きます。

```sh
release=/srv/tsunagu/releases/$revision
sudo test ! -e "$release"
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" "$release"
tar --no-same-owner --no-same-permissions -xzf "$HOME/tsunagu-releases/$revision.tar.gz" -C "$release"
python3 -m venv "$release/.venv"
"$release/.venv/bin/pip" install -r "$release/requirements.txt"
sudo install -d -m 0755 -o tsunagu -g tsunagu "$release/staticfiles"

run_manage() {
  sudo systemd-run --wait --pipe --quiet --collect --uid=tsunagu \
    --property=EnvironmentFile=/etc/tsunagu/production.env \
    --working-directory="$release" "$release/.venv/bin/python" manage.py "$@"
}
run_manage check --deploy
run_manage migrate --plan
run_manage collectstatic --noinput
```

`check --deploy` の結果を確認します。HSTSは名刺管理のホストに適用され、サブドメインの一括適用とpreloadを指定しないため、関連する警告が出ます。

更新時は、現行のリンク先を控え、`tsunagu.service` を停止してから [バックアップ](#バックアップと復旧) を作成します。初回は空のDBにマイグレーションを適用します。

```sh
run_manage migrate --noinput
run_manage migrate --check
sudo chown -hR root:root "$release"

sudo install -m 0644 "$release/deploy/tsunagu.service" /etc/systemd/system/tsunagu.service
sudo ln -s "$release" "/srv/tsunagu/.current-$revision"
sudo mv -Tf "/srv/tsunagu/.current-$revision" /srv/tsunagu/current
sudo systemctl daemon-reload
sudo systemctl enable tsunagu.service
sudo systemctl restart tsunagu.service
systemctl is-active tsunagu.service
```

## Duck DNSとHTTPS

Duck DNSで `tsunagu` を登録し、IPv4をE2の固定IP `129.203.164.189` に設定します。公開DNSがこのIPを返してから証明書を発行します。Nginxの `listen` に指定した `10.0.0.120` はE2のプライベートIPです。E2を移設した場合は、実際のプライベートIPに合わせます。

証明書が未発行のときは、まず設定ファイルの先頭にあるHTTP用 `server` ブロックだけを有効にします。Let's EncryptはHTTPの `/.well-known/acme-challenge/` から検証ファイルを取得します。

```sh
sudo install -d -m 0755 /var/www/tsunagu-acme/.well-known/acme-challenge
awk '/^server \{/ && ++blocks == 2 {exit} {print}' "$release/deploy/nginx-tsunagu-duckdns.conf" |
  sudo tee /etc/nginx/sites-available/tsunagu-duckdns >/dev/null
sudo ln -s /etc/nginx/sites-available/tsunagu-duckdns /etc/nginx/sites-enabled/tsunagu-duckdns
sudo nginx -t && sudo systemctl reload nginx
sudo /opt/household-ip-certbot/bin/certbot certonly --webroot \
  --webroot-path /var/www/tsunagu-acme --cert-name tsunagu-duckdns \
  --domain tsunagu.duckdns.org --keep-until-expiring
```

証明書の発行後、HTTPとHTTPSを含む設定に差し替えます。`conf.d` のレート制限は名刺管理のドメインへのログインPOSTに適用されます。旧URLからの転送には既存のIP用HTTPS `server` ブロック内で `include /etc/nginx/snippets/tsunagu.conf;` を使います。`nginx -T` で設定元を特定し、必要な場合だけ `include` を追加します。

```sh
sudo install -m 0644 "$release/deploy/nginx-tsunagu-rate.conf" /etc/nginx/conf.d/tsunagu-rate.conf
sudo install -m 0644 "$release/deploy/nginx-tsunagu.conf" /etc/nginx/snippets/tsunagu.conf
sudo install -m 0644 "$release/deploy/nginx-tsunagu-duckdns.conf" /etc/nginx/sites-available/tsunagu-duckdns
sudo nginx -t && sudo systemctl reload nginx
sudo /opt/household-ip-certbot/bin/certbot renew --cert-name tsunagu-duckdns --dry-run
```

既存の `household-ip-cert-renew.timer` がCertbotの証明書をまとめて更新します。Nginxが更新後の証明書を読み込めるよう、更新後にNginxを再読み込みする仕組みを確認します。

初回は名刺管理の所有者アカウントを作成し、パスワードを本人に安全な経路で渡します。公開URLで未ログイン時のリダイレクト、ログイン、テスト用データの登録・写真表示・削除を確認します。旧URLからの転送と、家計簿のログインページも確認します。

```sh
curl -fsS -o /dev/null https://tsunagu.duckdns.org/accounts/login/
curl -fsSL -o /dev/null https://129.203.164.189/tsunagu/accounts/login/
curl -fsS -o /dev/null https://futaba-kakeibo.duckdns.org/accounts/login/
curl -fsS -o /dev/null https://129.203.164.189/accounts/login/
free -m
```

## バックアップと復旧

名刺管理への書き込みを止めてから、PostgreSQLのダンプと画像のアーカイブを同じバックアップにまとめます。バックアップに個人データが入るため、別の場所へ保管する場合も暗号化した経路と保管先を使用します。

```sh
sudo systemctl stop tsunagu.service
sudo bash /srv/tsunagu/current/deploy/backup.sh
```

バックアップには `postgresql.dump`、`media.tar.gz`、`SHA256SUMS` が生成されます。更新を中断した場合は、旧リリースへのリンクを確認して `sudo systemctl start tsunagu.service` でサービスを再開します。

コードの復旧は、DBのスキーマが旧リリースと互換なら `current` を旧リリースへ戻して再起動します。DBまたは画像を復旧する場合は、いまのDBと画像を別バックアップとして確保し、対象バックアップを `sha256sum --check SHA256SUMS` で検証します。別DBと別ディレクトリへ復元した結果を確認してから、名刺管理の接続先を切り替えます。復元後は件数、写真の表示、家計簿のヘルスチェックを確認します。
