#!/usr/bin/env bash
# 公開の前の全部の検査．node のテスト，画面の検査（flows.py），位置揃え（align.py --all），字体を読み込んだ条件の詳細ページの配置，変更履歴の検査を走らせる
# 長い処理の検査（check_long_task．200 ms の判定）は負荷で誤って落ちるため，ほかを走らせる前に単独で走らせる
# 終わりは子の番号を wait で待つ（pgrep -f の待ちは自分のコマンド行に一致して止まらなかった．2026-12-09）
# 使い方: tools/ui/all.sh [public のディレクトリ]．どれかが失敗すると 1 で終わる
set -u
cd "$(dirname "$0")/../.."
PUB=${1:-public}
LIBS=$HOME/.local/opt/chromelibs/usr/lib/x86_64-linux-gnu
[ -d "$LIBS" ] && export LD_LIBRARY_PATH=$LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
EXE=${EXE:-$(ls ~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell 2>/dev/null | sort -V | tail -1)}
[ -n "$EXE" ] || { echo "chrome-headless-shell が見つからない（EXE で指定する）"; exit 2; }
LOG=$(mktemp -d)
rc=0
uv run -q tools/ui/flows.py --exe "$EXE" --only check_long_task "$PUB" > "$LOG/flows-long.log" 2>&1 || rc=1
grep '^NG' "$LOG/flows-long.log"
node --test tests/*.test.js > "$LOG/node.log" 2>&1 & n=$!
uv run -q tools/ui/flows.py --exe "$EXE" --skip check_long_task "$PUB" > "$LOG/flows.log" 2>&1 & f=$!
uv run -q tools/ui/align.py --exe "$EXE" --pub "$PUB" --all > "$LOG/align.log" 2>&1 & a=$!
wait $n || rc=1; grep -E '^# (pass|fail)' "$LOG/node.log"
wait $f || rc=1; grep '^NG' "$LOG/flows.log"; tail -1 "$LOG/flows.log"
wait $a || rc=1; tail -1 "$LOG/align.log"
# 詳細ページの時刻の列の配置は，利用者の端末と同じく Google Fonts を読み込んだ条件でも確かめる（読み込みが描画の後に終わると
# 途中の停留所のボタンがずれたまま残っていた．2026-12-09）．ほかの検査の負荷と重ならないよう最後に単独で走らせる
uv run -q tools/ui/flows.py --exe "$EXE" --webfont --only mid,now_marker,two_times,walk_wait "$PUB" > "$LOG/flows-font.log" 2>&1 || rc=1
grep '^NG' "$LOG/flows-font.log"; tail -1 "$LOG/flows-font.log"
# 変更履歴（public/data/changelog.json）の形と，manifest の全部の時刻表のファイルが載っているか（tools/changelog/changelog.py）
python3 tools/changelog/changelog.py || rc=1
echo "ログ: $LOG"
exit $rc
