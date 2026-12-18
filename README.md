# Coopanion 本地离线定制版

基于 `Pal-AI-Lab/Coopanion`（commit `721c1e2`，版本 `0.2.28`）拉取到本地裁剪、并配合本地 API 代理的离线桌宠构建。
所有源码、依赖、构建产物和缓存都集中在本目录内。

## 目录结构

```text
coopanion-local/
├── Coopanion/                 # 修改后的 Coopanion 源码（含 node_modules、build 产物）
├── api-proxy/                 # 本地 OpenAI 兼容代理服务（Node 22，零第三方依赖）
├── dist/                      # 最终安装包与自检产物
│   ├── Coopanion-0.2.28-mac-arm64.dmg
│   ├── Coopanion-0.2.28-mac-arm64.zip
│   └── Coopanion.app
├── scripts/self-check.mjs     # 离线构建自检脚本
├── .tools/fnm/.../node        # 项目内 Node 22 运行时
├── .cache/                    # 项目内构建/依赖缓存（见 ARTIFACTS.md）
└── README.md / ARTIFACTS.md
```

## 相比原版删除了什么

- **匿名使用统计**：`core/telemetry.ts`、`telemetry-server/` 及调用点全部移除，不再向 `survey.palailab.org` 发送任何数据。
- **自动更新**：`app/updater.cjs`、`core/update-settings.ts`、设置页更新检查与 `coopanionUpdate` 桥接全部移除；`electron-builder.yml` 不再包含更新逻辑。Cortico 框架自身在设置页打开时的版本检查也改为只读本地 `package.json`。
- **扩展市场 / 投票评论 / 扩展管理**：Core 不再加载任何扩展（`createBot(loaded, definition)` 不传 extensions，`/api/extensions` 返回 503）；设置窗口删除「我的 World」入口和模型供应商页的扩展市场标签页，World 页的扩展详情按钮也移除。
- **电脑操作（CUA）**：不再实例化 CUA 引擎，不注册 `pet_cua_*` 工具，删除工具声明、CUA 设置 UI、`onCuaAnswer` 与相关权限请求；`pet-app.js` 中 CUA 按钮已删除。因此不需要「屏幕录制」「辅助功能」。
- **语音输入 / 麦克风 / 全局热键**：默认关闭 ASR，`recognitionWanted()`/`micWanted()` 恒为 false；删除语音面板与设置页入口、`mic.js` 前端录音模块与 `createMic` 调用；移除 `host/electron-main.cjs` 中的 `askForMediaAccess('microphone')`，媒体权限处理器改为一律拒绝；删除说话键、打字键、暂停穿透键的 watcher 与设置行。因此不需要「麦克风」「输入监控」。
- **AI 长期记忆**：`core/persona.ts` 不再注入 `PARTNER.md` / 记忆说明，不再做 Git 快照，`tools()` 返回空（不暴露读/写/编辑/删除工作区文件的工具）；系统提示词明确 `Memory is disabled`；设置窗口隐藏/过滤 Memory 页面。
- **外网请求收紧**：
  - 设置窗口的 Electron 会话只允许访问 `127.0.0.1` / `localhost` / `[::1]`，其余 HTTP(S)/WS(WSS) 请求一律取消（包括更新、市场图标等）。
  - Cortico 汇率改用内置静态表（`vendor/cortico/src/core/usage-rates.ts`）；框架版本检查不再联网（`vendor/cortico/src/web/framework-release.ts`）。
  - macOS `Info.plist` 中默认附加的麦克风/相机/屏幕与音频录制/蓝牙/Apple Events 等 `NS*UsageDescription` 在打包后由 `scripts/after-pack.cjs` 删除。
- **保留的功能**：桌宠（Coo / 大肥鱼 DeepSeek Chan / Gemini Chan 猫娘及形象包）、拖动/戳/摸/拎起甩出、屏幕底边走动、眼睛跟随光标、悬停按钮、气泡对话、聊天、装扮、模型供应商设置（仅设置页）、提示词（Persona）、用量、音效与环境声（动物森友会式说话声，不需要麦克风）、闹钟/提醒、OBS 覆盖层、世界列表等本地功能。

> 说明：为保持可编译性与上游测试结构，仓库里仍保留了一些**未被引用/不可达**的历史模块文件（例如 `packages/cortico-world-desktop-pet/src/cua/`、`src/asr/` 的引擎实现、`console/features/cua`、`console/features/voice` 等）。它们的入口、UI、工具注册、权限请求、自动下载和网络路径均已移除或阻断；打包后不会执行，也不会触发任何 TCC 权限弹窗。`self-check.mjs` 会检查活跃路径与打包产物。

## 使用步骤

### 1. 配置并启动本地 API 代理

```bash
cd /Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local
cp api-proxy/config.example.json api-proxy/config.json
# 编辑 api-proxy/config.json，至少填好：
#   upstreamBaseUrl: 上游服务地址，例如 https://api.deepseek.com/v1
#   upstreamApiKey:  你的 API Key
#   upstreamModel:   上游真实模型名，例如 deepseek-chat
# 可选：localToken 给本地代理加一层鉴权
./api-proxy/start.sh
```

`start.sh` 会优先使用项目内 Node 22（`.tools/fnm/node-versions/v22.24.0/installation/bin/node`）。
启动后验证：`curl http://127.0.0.1:8787/health` 应返回 `{"ok":true,"upstreamConfigured":true}`。

代理只监听 `127.0.0.1:8787`，默认提供：

- `GET /health`
- `GET /v1/models`
- `POST /v1/chat/completions`（逐块透传 SSE，支持 tool_calls / 图片等任意 JSON，保留状态码与主要响应头）

上游地址与请求头细节见 `api-proxy/README.md` 与 `api-proxy/config.example.json`。

### 2. 安装并启动 Coopanion

1. 打开 `dist/Coopanion-0.2.28-mac-arm64.dmg`，将 `Coopanion.app` 拖到「应用程序」。
2. 本包是本地 ad-hoc 签名（未公证）。如果从网络传输后首次打开被 Gatekeeper 拦截：点「完成」，然后执行：
   ```bash
   xattr -cr /Applications/Coopanion.app
   open /Applications/Coopanion.app
   ```
3. 首次启动会自动在 `~/Library/Application Support/Coopanion` 生成配置，并写入默认模型端点：
   - 端点名：`local-proxy`
   - Base URL：`http://127.0.0.1:8787/v1`
   - 协议：`chat`（OpenAI 兼容 chat completions）
   - 模型：`local-model`（如果代理配置了 `upstreamModel`，会由代理强制替换为上游模型名）
   - 不需要在 Coopanion 里填写 API Key。
4. 启动后屏幕底边出现桌宠，菜单栏出现图标；右键桌宠或菜单栏图标可打开设置。
5. 本构建**不会请求麦克风、屏幕录制、辅助功能或输入监控权限**。如果系统弹出无关权限提示，可以直接拒绝。

> 首次运行前建议先删掉之前冒烟测试留下的数据目录（详见 `ARTIFACTS.md` 的「项目外文件」），避免读到测试配置：
>
> ```bash
> rm -rf "/Users/liuqingyang/Library/Application Support/Coopanion"
> ```
>
> 如果你在该目录已有真实 Coopanion 数据，请不要执行这条删除命令。

### 3. 桌面交互

- 拖动/戳/摸/拎起甩出：直接对桌宠操作
- 悬停桌宠：显示已启用的悬停按钮（默认仅聊天；习惯页可调整）
- 右键桌宠：菜单（设置、聊天、装扮、显示/隐藏、点击穿透、大小、透明度、退出等）
- 屏幕底边行走：默认开启；眼睛跟随鼠标
- 装扮：设置 → 装扮，可切换 Coopanion / 大肥鱼 / Gemini Chan 及配色服装
- 输入框聊天：点击聊天气泡或设置里的聊天页；模型请求只发给 `http://127.0.0.1:8787/v1`

### 4. 如果你在设置里改供应商

默认已经指向本地代理。若到「模型供应商 → local-proxy」把地址改成外部 API，Coopanion 就会直接请求外部地址（这仍属于聊天请求，但绕过了本地代理）；想保持「只有本地代理出网」的架构，请保持 `http://127.0.0.1:8787/v1` 不变。

## 重新构建

```bash
ROOT=/Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local
export PATH="$ROOT/.tools/fnm/node-versions/v22.24.0/installation/bin:$PATH"
export COREPACK_HOME="$ROOT/.cache/corepack"
export npm_config_cache="$ROOT/.cache/npm"
export ELECTRON_CACHE="$ROOT/.cache/electron"
export electron_config_cache="$ROOT/.cache/electron"
export ELECTRON_BUILDER_CACHE="$ROOT/.cache/electron-builder"
export TMPDIR="$ROOT/.tmp"
export CSC_IDENTITY_AUTO_DISCOVERY=false
mkdir -p "$ROOT/.tmp"
cd "$ROOT/Coopanion"
corepack pnpm run typecheck
corepack pnpm run typecheck:web
corepack pnpm run typecheck:worlds
corepack pnpm run build:installer
```

产物输出到 `Coopanion/dist/`（`mac-arm64/Coopanion.app`、`Coopanion-0.2.28-mac-arm64.dmg`、`.zip`）。本目录的 `dist/` 是整理后的最终副本。

## 验证记录

| 检查                                                                    | 结果                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `scripts/self-check.mjs`                                                | 63/63 通过                                                                      |
| `api-proxy` 单元测试（`npm test`）                                      | 12/12 通过（本地 mock upstream，不访问外网）                                    |
| `pnpm run typecheck` / `typecheck:web` / `typecheck:worlds`             | 全部通过                                                                        |
| `codesign --verify --deep --strict dist/Coopanion.app`                  | 通过（ad-hoc）                                                                  |
| `hdiutil verify` DMG                                                    | 校验有效                                                                        |
| 冒烟启动（隔离 `CORTICO_COMPANION_DATA`）                               | 3 秒内 Core 启动，控制台 API 正常                                               |
| `/api/capabilities`                                                     | `extensions: false`，`/api/extensions` 返回 503                                 |
| `/api/config`                                                           | 无 `telemetry`/`autoUpdate`/`cua`/`asr`/`typeKey`/`throughPauseKey` 配置项      |
| `/api/prompts/prefix`                                                   | 含 `Memory is disabled`，无 `PARTNER.md`、`partner/`、`write_file`、`edit_file` |
| 端到端模型测试（mock upstream 18999 → proxy 8787 → Core provider test） | `{"ok":true,"status":200,"model":"mock-model"}`                                 |
| 运行期间 Coopanion 进程 TCP 连接                                        | 未发现任何外部地址连接                                                          |
| `Info.plist`                                                            | 无任何 `NS*UsageDescription`，仅保留 `LSUIElement`                              |

说明：`tests/` 中已删除本次移除模块对应的 8 个测试文件。其余上游单元测试（`pnpm run test`）的基线是 **86 个文件中 5 个失败，824 条用例中 22 条失败、801 条通过、1 条跳过**。失败用例都断言了被删除的功能，本次没有改写：

| 测试文件                                | 失败数 | 断言的已删除功能                  |
| --------------------------------------- | ------ | --------------------------------- |
| `tests/console-extensions-page.test.js` | 8      | 扩展市场、World 扩展详情          |
| `tests/persona.test.ts`                 | 7      | `PARTNER.md`、记忆工作区 Git 快照 |
| `tests/pet-status.test.js`              | 4      | 电脑操作按钮、语音按钮            |
| `tests/console-prompts-page.test.js`    | 2      | 设置窗口侧栏的「我的 World」入口（`#/world`） |
| `tests/seed.test.ts`                    | 1      | 旧版首启供应商                    |

失败数超出这张表，或者出现了其他文件，说明有新的回归。功能验证以类型检查、自检脚本与上述冒烟/端到端测试为准。

关于网络限制的范围：系统层面只拦截了设置窗口 Electron 会话的外网请求。`Info.plist` 里仍保留 Electron 默认的 `NSAllowsArbitraryLoads`，但 Electron 和 Node 的网络请求本来就不受 ATS 约束。Core 进程和桌宠窗口没有这层拦截，它们不访问外网，是因为统计、更新、扩展市场等出网代码已经删除（由 `self-check.mjs` 检查）。

## 依赖与缓存位置

见 [ARTIFACTS.md](ARTIFACTS.md)，包含每个目录/文件的用途、是否可删以及项目外残留的处理方式。
