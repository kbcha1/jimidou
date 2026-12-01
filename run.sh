#!/bin/sh
set -eu

# Cat Duel Online — 前台启动服务器，透传退出状态
exec node server.js
