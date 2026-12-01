#!/bin/sh
set -eu

# Cat Duel Online — 远程构建脚本
# 安装生产依赖并组装 dist/ 运行时产物（入口 + 静态资源 + node_modules）

export NPM_CONFIG_REGISTRY='https://registry.npmjs.org/'
npm ci --registry='https://registry.npmjs.org/'
npm prune --omit=dev

mkdir -p dist
cp run.sh package.json package-lock.json server.js killmatch.js dist/
cp -R public dist/public
cp -R node_modules dist/node_modules

chmod 755 dist/run.sh
