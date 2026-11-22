# pi-knowledge 补丁基线

基线：`v0.15.0` / `352d976826821c2534e3ef067bf3c50625c40f16`，详见 `baseline.json`。
四个 `0001`–`0004` 补丁从 akis 原样归档，按编号应用；`identity.json` 保存补丁 SHA-256
与当前已装包的全部 `dist/`、`src/` 文件 SHA-256（90 个文件）。这是受 Git 管理的交付来源。

选择保留 `settings.json` 的精确 `npm:pi-knowledge@0.15.0`，装后用 vendor 脚本覆盖并校验。
本机旧构建目录的 node_modules 达 630 MiB，直接把该目录作为 Pi source 会保留第二份依赖树；
仓库只保存补丁与身份，构建留在 `~/tmp`。**重装 / npm ci 会还原上游裸包，必须恢复补丁。**
Doctor 的 `pi-knowledge identity` 为 FAIL 级，区分 `upstream-unpatched`、`drifted` 与 `patched`，
因此不能仅靠版本号放行。不要用 `--write` 给未知产物重新背书。

## 从受控基线重建

```bash
set -euo pipefail
VENDOR="$HOME/.pi/agent/vendor/pi-knowledge"
BUILD=$(mktemp -d "$HOME/tmp/pi-knowledge-build-XXXXXX")
timeout 120 git clone https://github.com/nczz/pi-knowledge.git "$BUILD"
cd "$BUILD"
timeout 30 git checkout --detach 352d976826821c2534e3ef067bf3c50625c40f16
test "$(git rev-parse v0.15.0^{commit})" = 352d976826821c2534e3ef067bf3c50625c40f16
for patch in "$VENDOR"/000*.patch; do timeout 30 git apply "$patch"; done
# npm 自己核对 patched package.json 的 optionalDependencies，不手改 lock。
timeout 120 npm install --package-lock-only --ignore-scripts --no-audit --no-fund
# 只构建 JS，不构建第二套原生运行依赖；运行仍用已装 npm 包的依赖。
timeout 180 env ONNXRUNTIME_NODE_INSTALL=skip npm ci --ignore-scripts --omit=optional --no-audit --no-fund
timeout 120 npm run build
cd "$HOME/.pi/agent"
# 退出 Pi 后再执行覆盖；先核对 BUILD 的 90 文件身份，再覆盖和复验。
node scripts/pi-knowledge-identity.mjs --apply-from "$BUILD"
node scripts/pi-knowledge-identity.mjs --verify
node scripts/pi-doctor.mjs
```

先 `pi install npm:pi-knowledge@0.15.0` 装上游运行依赖，再执行上述覆盖。
`--apply-from` 只覆盖 dist/src 并同步 QML optional 元数据；不碰知识库或 MC 数据。

## npm lock 的限制与本机验证（2026-11-22）

（历史记录，`~/tmp/pi-knowledge-probe` 已删除；需要在隔离目录重建同名工作树后再复现）
隔离执行 `npm install --package-lock-only --ignore-scripts --install-links <重建的工作树>`
后，npm 生成的记录是 `resolved=file:../pi-knowledge-probe`、`optionalDependencies.tree-sitter-qmljs=0.3.1`、
`dependencies.tree-sitter-qmljs` 不存在，证明正确本地元数据能由 npm 自己锁定。
但该来源是临时目录，不能写进受管配置，也不能把 file: lock 伪造成 registry 包。
因此本仓库 `npm/package-lock.json` 保持上游 registry 身份，QML 仍列在 dependencies；
**lock 不保证反映补丁包元数据，以 identity.json 的源码/产物与校验脚本的 optional 检查为准。**
这是已知限制；后续若制作完整受管本地发布包，应重新由 npm 生成 lock。

本机从基线 archive 建独立 Git 工作树，顺序应用本目录四补丁，npm 自行更新构建 lock，
`npm ci --ignore-scripts --omit=optional` + `npm run build` 成功；重建产物与清单 90 文件全等。
构建使用 shell Node v24.21.0；本次只验证编译产物身份，不代表原生依赖生命周期或生产库恢复通过。
首次用未初始化 Git 的 home 子目录执行 git apply，补丁被忽略；复验使用独立 Git 工作树后全等。

维护者更新可信基线时才用 `node scripts/pi-knowledge-identity.mjs --write` 生成清单；
随后必须独立复核新补丁来源和差异，并提交清单。日常只用 `--verify`，不自动重写身份。
