#!/bin/sh
# 在这个仓库里启用 scripts/git-hooks 里的钩子（pre-push：推送前扫敏感词）。
# 这会改仓库的 git 配置（core.hooksPath），所有工作树共用，装之前先确认。
ROOT=$(git rev-parse --show-toplevel) || exit 1
git -C "$ROOT" config core.hooksPath scripts/git-hooks
echo "已启用：core.hooksPath = scripts/git-hooks（词表默认 ~/.config/bot-mothership/deny-words.txt，缺失时推送会被拒绝）"
