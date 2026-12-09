#!/usr/bin/env bash
# 公開の前の全部の検査．node のテスト，画面の検査（flows.py），位置揃え（align.py --all）を並行して走らせる
# 終わりは子の番号を wait で待つ（pgrep -f の待ちは自分のコマンド行に一致して止まらなかった．2026-12-09）
# 使い方: tools/ui/all.sh [public のディレクトリ]．どれかが失敗すると 1 で終わる
set -u
cd "$(dirname "$0")/../.."
PUB=${1:-public}
LIBS=$HOME/.local/opt/chromelibs/usr/lib/x86_64-linux-gnu
[ -d "$LIBS" ] && export LD_LIBRARY_PATH=$LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
EXE=${EXE:-$(ls ~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell 2>/dev/null | head -1)}
[ -n "$EXE" ] || { echo "chrome-headless-shell が見つからない（EXE で指定する）"; exit 2; }
LOG=$(mktemp -d)
node --test tests/*.test.js > "$LOG/node.log" 2>&1 & n=$!
uv run -q tools/ui/flows.py --exe "$EXE" "$PUB" > "$LOG/flows.log" 2>&1 & f=$!
uv run -q tools/ui/align.py --exe "$EXE" --all > "$LOG/align.log" 2>&1 & a=$!
rc=0
wait $n || rc=1; grep -E '^# (pass|fail)' "$LOG/node.log"
wait $f || rc=1; grep '^NG' "$LOG/flows.log"; tail -1 "$LOG/flows.log"
wait $a || rc=1; tail -1 "$LOG/align.log"
echo "ログ: $LOG"
exit $rc
