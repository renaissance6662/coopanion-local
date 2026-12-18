# 文件与缓存清单（含可删说明）

根目录：`/Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local`

## 最终交付物（保留）

| 路径 | 大小 | 用途 | 可删？ |
| --- | --- | --- | --- |
| `dist/Coopanion-0.2.28-mac-arm64.dmg` | 185 MB | 最终 macOS 安装镜像 | 保留；可删但需重打包 |
| `dist/Coopanion-0.2.28-mac-arm64.zip` | 187 MB | 同上，zip 分发包 | 保留 |
| `dist/Coopanion.app` | ~430 MB | 从 `Coopanion/dist/mac-arm64` 移出的最终 app | 保留；可删，dmg/zip 里有副本 |
| `Coopanion/` | ~1.7 GB（见下方细分） | 修改后的完整源码，可继续开发/重打包 | 保留 |
| `api-proxy/` | 72 KB | 本地 API 代理服务、测试、文档 | 保留 |
| `scripts/self-check.mjs` | 小 | 离线裁剪自检脚本 | 保留 |
| `README.md` / `ARTIFACTS.md` | 小 | 使用说明与本清单 | 保留 |

交付物 SHA-256：

```text
0f8deb48a6ea3d3dc80cc39617398ff09e6ca6dafe9b2b9de422c0d5c7e63c50  dist/Coopanion-0.2.28-mac-arm64.dmg
76a0850cca7cdef67cbe5fbab0709774ec04cfa93de15798ebf39eaedf5b371a  dist/Coopanion-0.2.28-mac-arm64.zip
```

`Coopanion/` 内部细分：

| 路径 | 大小 | 用途 | 可删？ |
| --- | --- | --- | --- |
| `Coopanion/node_modules` | 620 MB | 运行/构建依赖 | 做完后**可删**，删后需 `pnpm install` 才能再构建/从源码启动 |
| `Coopanion/build` | 185 MB | stage 后的 Core/设置窗口/面板资源（启动源码/构建时需要） | 可删，运行 `pnpm run build:cortico` 重新生成 |
| `Coopanion/vendor/cortico` | 14 MB | Cortico 源码（原为子模块，现作为普通文件纳入本仓库；含本次离线汇率/版本检查修改） | 保留 |
| `Coopanion/src` 等源码 | 其余 | 修改后的 Coopanion 源码（相对上游的改动见下方「本次修改的源码文件」） | 保留 |

## 项目内工具与缓存

| 路径 | 大小 | 用途 | 做完后可删？ |
| --- | --- | --- | --- |
| `.tools/fnm` | 192 MB | 项目内 Node 22（v22.24.0） | 可删；删后需系统 Node 22+ 才能用 `start.sh`/重打包 |
| `.cache/corepack` | 23 MB | corepack 下载的 pnpm 11.28.6 | 可删；重打包时需联网重新准备 |
| `.cache/npm` | 64 MB | npm 缓存（打包时 `build/app` npm install 用） | 可删；离线重打包会需要重新下载依赖 |
| `.cache/pnpm-store` | 303 MB | pnpm 内容寻址仓库 | 可删；删后 `node_modules` 仍可用，但重新安装依赖需联网 |
| `.cache/pnpm-cache` | 128 MB | pnpm 元数据缓存 | 可删 |
| `.cache/electron-builder` | 132 MB | electron-builder 下载的 electron / dmgbuild / icons 缓存 | 可删；重新打包会重新下载 |
| `.cache/electron` | 0 B | 预留的 Electron 缓存目录 | 可删 |
| `.cache/xdg` | 0 B | 预留的 XDG 缓存目录 | 可删 |
| `.tmp/` | — | 本次构建/测试临时目录 | **已删除**；如重打包会再次创建，可随时删 |

> 项目内的 `.cache/`、`.tools/`、`Coopanion/node_modules`、`Coopanion/build` 均集中在本目录，没有散落到系统其他位置。

## 项目外文件（需要你确认/手动清理）

1. **`/Users/liuqingyang/Library/Application Support/Coopanion`**
   - 来源：第一次冒烟测试（13:35）在发现 `CORTICO_COMPANION_DATA` 之前，Electron 默认把隔离测试数据写到了这里。目录是本次测试新建的（所有内容时间戳均为 13:35，只含测试生成的 `local-proxy` 占位配置、空对话/运行日志与 Chromium 缓存，没有你的 API Key 或真实聊天内容）。
   - 是否可删：**可删，建议删**。后续冒烟都已改用项目内 `.tmp/smoke-data`。
   - 由于工具对真实用户数据目录的保护限制，我无法代你删除；请确认后自行执行：
     ```bash
     rm -rf "/Users/liuqingyang/Library/Application Support/Coopanion"
     ```
   - 如果你之前确实装过原版 Coopanion 并保留过配置，请不要删，改为只删除其中 `home/providers/local-proxy` 和 `home/companion/config.json` 等测试生成项。

2. **`~/.npm/_logs/`**
   - 来源：子任务在 `api-proxy` 里跑 `npm test` 时 npm 自动写了一条调试日志（唯一一条）。
   - 是否可删：**可删**。

3. **`~/Library/pnpm`**
   - 来源：探测 pnpm store 路径时 pnpm 自动创建的空目录（如存在）。
   - 是否可删：**可删**（若为空）。

4. **`/tmp`**
   - 子任务的冒烟临时文件已由其自行删除；本次项目内测试全部使用项目下 `.tmp/` 并已清理。未发现其他 `/tmp` 残留。

## 本次修改的源码文件（相对上游 Coopanion `721c1e2`）

路径相对 `Coopanion/`：

- 修改：`app/main.cjs`、`app/settings-preload.cjs`、`console/advanced/console-pages/host.ts`、`console/advanced/features/providers/index.ts`、`console/features/home/index.ts`、`console/features/pet/index.ts`、`console/features/release.ts`、`console/index.ts`、`core/companion.ts`、`core/i18n/*.ts`（11 个语言文件，停用的 `autoUpdate`/`telemetry` 文案已注释）、`core/guide.ts`、`core/persona.ts`、`core/seed.ts`、`electron-builder.yml`、`packages/cortico-world-desktop-pet/host/electron-main.cjs`、`packages/cortico-world-desktop-pet/src/config.ts`、`packages/cortico-world-desktop-pet/src/definition.ts`、`packages/cortico-world-desktop-pet/src/world.ts`、`packages/cortico-world-desktop-pet/web/pet-app.js`、`packages/cortico-world-desktop-pet/tests/world.test.ts`、`vendor/cortico/src/core/usage-rates.ts`、`vendor/cortico/src/web/framework-release.ts`
- 新增：`scripts/after-pack.cjs`（打包后移除 Info.plist 权限描述）
- 删除：`app/updater.cjs`、`core/telemetry.ts`、`core/update-settings.ts`、`telemetry-server/*`、`packages/cortico-world-desktop-pet/web/mic.js`、8 个对应旧功能的上游测试文件（`console-cua`、`console-release`、`console-voice`、`pet-mic`、`telemetry-shutdown`、`telemetry`、`update-settings`、`updater`）
- 新增项目文件：`api-proxy/`（全部）、`scripts/self-check.mjs`、`README.md`、`ARTIFACTS.md`

## Git 仓库

- 本目录是 git 仓库，远端为 `https://github.com/renaissance6662/coopanion-local`（`master`），仓库内提交身份为 `renaissance6662 <renaissance6662@users.noreply.github.com>`。`.cache/`、`.tools/`、`dist/`、`node_modules`、`build/`、`api-proxy/config.json` 已忽略。
- `Coopanion/` 与 `Coopanion/vendor/cortico` 作为普通文件纳入本仓库，不再是独立仓库或子模块。
- 上游 git 数据备份在 `~/coopanion-upstream-git-backup/`：`Coopanion.git`（原 `Coopanion/.git`，含 cortico 子模块数据）、`cortico/dot-git-file`（原 `Coopanion/vendor/cortico/.git`）、`Coopanion.gitmodules`。需要和上游对比或合并时，把它们放回原位置即可恢复。

## 建议的最终清理（可选）

如果只是使用、不再重打包，想进一步释放空间，可以删除：

```bash
cd /Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local
rm -rf .cache Coopanion/node_modules Coopanion/build
```

保留 `dist/`、`api-proxy/`、`Coopanion/`（源码）、`README.md`、`ARTIFACTS.md` 即可运行应用与本地代理。
