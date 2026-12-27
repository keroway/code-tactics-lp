# keroway 標準 justfile（package.json scripts への薄い委譲のみ）

default:
    @just --list

build:
    pnpm run build

# ユニットテスト(CI ゲートスクリプト)に加え、build + `pnpm run preview` 起動後に a11y スモークを実行する
test:
    #!/usr/bin/env bash
    set -euo pipefail
    pnpm run test
    pnpm run build
    # 4321 が応答するなら別のサーバーなので、それを検査しないよう先に失敗する
    # 接続拒否 (curl の exit 7) 以外は、応答が無くタイムアウトした場合も使用中とみなす
    curl_status=0
    curl -s -o /dev/null --max-time 5 http://localhost:4321/ || curl_status=$?
    if [ "$curl_status" -ne 7 ]; then
        echo "port 4321 is already in use; stop that server first" >&2
        exit 1
    fi
    # --ignore-lock: agent 環境でもフォアグラウンド起動になり、下の kill が効く
    NO_COLOR=1 pnpm run preview --ignore-lock > preview.log 2>&1 &
    preview_pid=$!
    trap 'kill "$preview_pid" 2>/dev/null || true' EXIT
    # 別のサーバーの応答を準備完了と誤認しないよう、自分のログの ready 行を待つ
    for _ in $(seq 1 30); do
        grep -q "localhost:4321/code-tactics-lp" preview.log && break
        kill -0 "$preview_pid" 2>/dev/null || break
        sleep 1
    done
    if ! grep -q "localhost:4321/code-tactics-lp" preview.log; then
        echo "preview server failed to start" >&2
        cat preview.log >&2
        exit 1
    fi
    # 親環境の BASE_URL に左右されず、待機も検査も自分で起動した preview に向ける
    export BASE_URL=http://localhost:4321/code-tactics-lp/
    bash scripts/wait-for-preview.sh
    pnpm run smoke:a11y

lint:
    pnpm run lint

format:
    pnpm run format

# lint / format:check / astro check / test をまとめて実行（コミット前の全通し確認）
check:
    pnpm run check
