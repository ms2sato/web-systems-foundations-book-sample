#!/usr/bin/env bash
# `docker compose up -d` 済みの環境に対して、README の基本操作をひと通り確かめる。
# リポジトリのルートで実行する（必要なもの: docker compose, curl, jq, unzip）。
# データを作り、app を3台に増やすので、使い捨ての環境（CI）向け。
set -euo pipefail

APP=http://localhost:8080
GRAFANA=http://localhost:3001
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

step() { echo; echo "== $*"; }
fail() { echo "NG: $*" >&2; exit 1; }

# wait_for <説明> <秒> <コマンド...>: 成功するまで2秒間隔で繰り返す
wait_for() {
  local desc=$1 timeout=$2
  shift 2
  local deadline=$((SECONDS + timeout)) started=$SECONDS
  until "$@"; do
    ((SECONDS < deadline)) || fail "${desc}（${timeout}秒でタイムアウト）"
    sleep 2
  done
  echo "OK: ${desc}（$((SECONDS - started))秒）"
}

get() { curl -fsS --max-time 10 "$@"; }
post_json() { get -X POST -H 'Content-Type: application/json' -d "$2" "$1"; }

step "起動"
app_is_healthy() { get "$APP/health" 2>/dev/null | jq -e '.status == "ok"' >/dev/null; }
wait_for "ヘルスチェックが通る" 120 app_is_healthy

for service in db-init garage-init; do
  state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$(docker compose ps -a -q "$service")")
  [[ $state == "exited 0" ]] || fail "$service が正常終了していない: $state"
  echo "OK: $service は正常終了"
done

get "$APP/" >/dev/null
echo "OK: トップページ"

step "アップロードとサムネイル生成"
# テスト画像は、app コンテナに入っている sharp で作る
make_image() { # <png|jpeg> <色> <出力先>
  docker compose exec -T app node -e "
    require('sharp')({ create: { width: 400, height: 300, channels: 3, background: '$2' } })
      .$1().toBuffer().then((b) => process.stdout.write(b))" >"$3"
}

image_info() { # <ファイル> → 「形式 幅 高さ」
  docker compose exec -T app node -e "
    const chunks = []
    process.stdin.on('data', (c) => chunks.push(c)).on('end', async () => {
      const m = await require('sharp')(Buffer.concat(chunks)).metadata()
      console.log(m.format, m.width, m.height)
    })" <"$1"
}

# ブラウザと同じ順（署名付きURL → S3 へ直接 PUT → 登録）でアップロードし、FILE_ID を返す
upload() { # <ファイル> <Content-Type>
  local file=$1 type=$2 res url key
  res=$(post_json "$APP/api/upload-url" "{\"contentType\":\"$type\"}")
  url=$(jq -er .uploadUrl <<<"$res")
  key=$(jq -er .key <<<"$res")

  # curl は CORS を強制しないので、ブラウザが必要とする応答ヘッダーを明示的に確かめる
  get -o /dev/null -D "$WORK/preflight" -X OPTIONS "$url" \
    -H "Origin: $APP" \
    -H 'Access-Control-Request-Method: PUT' \
    -H 'Access-Control-Request-Headers: content-type'
  grep -qi '^access-control-allow-origin:' "$WORK/preflight" || fail "CORS の preflight が許可されない"

  get -o /dev/null -D "$WORK/put" -X PUT "$url" \
    -H "Origin: $APP" -H "Content-Type: $type" --data-binary "@$file"
  grep -qi '^access-control-allow-origin:' "$WORK/put" || fail "PUT の応答に CORS ヘッダーが無い"

  res=$(post_json "$APP/api/files" "{\"s3Key\":\"$key\",\"originalName\":\"$(basename "$file")\"}")
  FILE_ID=$(jq -er .file.id <<<"$res")
}

thumbnail_is_ready() { get -o "$WORK/thumbnail.json" "$APP/api/files/$1/thumbnail" 2>/dev/null; }

make_image png red "$WORK/smoke-red.png"
make_image jpeg blue "$WORK/smoke-blue.jpg"

file_ids=()
for spec in "smoke-red.png image/png" "smoke-blue.jpg image/jpeg"; do
  read -r name type <<<"$spec"
  upload "$WORK/$name" "$type"
  file_ids+=("$FILE_ID")
  echo "OK: $name をアップロード（CORS を含む）"

  wait_for "$name のサムネイル生成" 60 thumbnail_is_ready "$FILE_ID"
  get -o "$WORK/thumbnail.jpg" "$(jq -er .thumbnail.url "$WORK/thumbnail.json")"
  info=$(image_info "$WORK/thumbnail.jpg")
  [[ $info == "jpeg 200 150" ]] || fail "$name のサムネイルが期待と違う: $info"
  echo "OK: サムネイルは $info"
done

step "ZIP アーカイブ"
res=$(post_json "$APP/api/archives" "{\"fileIds\":[\"${file_ids[0]}\",\"${file_ids[1]}\"]}")
archive_id=$(jq -er .archive.id <<<"$res")

archive_is_finished() {
  get -o "$WORK/archive.json" "$APP/api/archives/$archive_id" &&
    jq -e '.archive.status | . == "COMPLETED" or . == "FAILED"' "$WORK/archive.json" >/dev/null
}
wait_for "ZIP の作成が終わる" 60 archive_is_finished
status=$(jq -r .archive.status "$WORK/archive.json")
[[ $status == COMPLETED ]] || fail "ZIP の作成に失敗: $status"

get -o "$WORK/archive.zip" "$(jq -er .archive.downloadUrl "$WORK/archive.json")"
unzip -q "$WORK/archive.zip" -d "$WORK/unzipped"
for name in smoke-red.png smoke-blue.jpg; do
  cmp "$WORK/$name" "$WORK/unzipped/$name" || fail "ZIP の中の $name が元のファイルと違う"
done
echo "OK: ZIP の中身が元のファイルと一致"

step "管理画面とログ"
get "$APP/admin/queues" >/dev/null
get "$APP/admin/queues/api/queues" | jq -e 'any(.queues[]; .name == "jobs")' >/dev/null ||
  fail "Bull Board に jobs キューが出ない"
echo "OK: Bull Board"

s3manager_lists_bucket() { get -L http://localhost:9000/ 2>/dev/null | grep uploads >/dev/null; }
wait_for "S3 Manager に uploads バケットが出る" 60 s3manager_lists_bucket

grafana_is_healthy() { get "$GRAFANA/api/health" 2>/dev/null | jq -e '.database == "ok"' >/dev/null; }
wait_for "Grafana が応答する" 120 grafana_is_healthy

# README の手順と同じく Grafana のデータソース経由で引く（Promtail → Loki → Grafana が通る）
app_log_is_searchable() {
  get -G "$GRAFANA/api/datasources/proxy/uid/loki/loki/api/v1/query_range" \
    --data-urlencode 'query={service="app"} |= "/api/upload-url"' 2>/dev/null |
    jq -e '.data.result | length > 0' >/dev/null
}
wait_for "app のログが Loki に届く" 180 app_log_is_searchable

step "スケールアウト"
docker compose up -d --scale app=3
: >"$WORK/hostnames"
three_hosts_respond() {
  local _
  for _ in 1 2 3 4 5 6; do
    # 起動中のインスタンスに振られると失敗するので、失敗は無視して次の周回で確かめる
    get "$APP/health" 2>/dev/null | jq -r .hostname >>"$WORK/hostnames" || true
  done
  (($(sort -u "$WORK/hostnames" | grep -c .) >= 3))
}
wait_for "3つのホスト名が応答する" 90 three_hosts_respond

step "README のテスト手順"
docker compose exec -T app npm run test

# テストは app_test を使うので、デモ側のデータは残るはず
files=$(get "$APP/api/files")
for id in "${file_ids[@]}"; do
  jq -e --arg id "$id" 'any(.files[]; .id == $id)' <<<"$files" >/dev/null ||
    fail "テストの実行後、デモ側のファイルが消えた: $id"
done
echo "OK: デモ側のデータは残っている"

echo
echo "すべて成功（${SECONDS}秒）"
