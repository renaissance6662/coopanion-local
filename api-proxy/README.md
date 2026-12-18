# api-proxy：Coopanion 本地 OpenAI 兼容反向代理

零第三方依赖的本地反向代理（Node.js 22+，ESM）。它只监听 `127.0.0.1`，把 Coopanion 发来的 `/v1/...` 请求原样转发给你配置的远程 AI 服务（DeepSeek、OpenAI、OpenRouter 或任何 OpenAI 兼容网关），并把上游 API Key 注入到转发请求里。这样 Coopanion 只需要访问本机地址，真实 Key 和远程地址只存在于代理的本地配置中。

## 特性

- 只绑定 loopback（`127.0.0.1`、`::1`、`localhost`），拒绝 `0.0.0.0` 等非本机地址。
- 支持 `GET /health`、`GET /v1/models`、`POST /v1/chat/completions` 及任意其它 `/v1/...` 路径。
- 流式 SSE 逐块透传，不缓冲整个响应；支持 `tool_calls`、多模态 `image_url` 等任意 JSON 请求体。
- 客户端中断时立即中止上游请求。
- 转发时把客户端 `Authorization` 替换为 `Bearer <upstreamApiKey>`；未配置 `upstreamApiKey` 时原样透传客户端 `Authorization`（便于本地 mock 上游调试）。
- 剥离 hop-by-hop 头，保留 `content-type`、`accept` 等端到端头；上游状态码和响应头原样返回。
- 请求体大小上限（默认 64MB）、请求体读取超时、上游超时、非法 JSON 校验，错误统一返回 OpenAI 风格 `{ "error": { "message": "...", "type": "..." } }`。
- 不记录 Authorization、API Key 或聊天内容；启动时只打印监听地址和是否已配置上游。
- `SIGINT` / `SIGTERM` 优雅关闭。

## 配置

优先级：**环境变量 > `api-proxy/config.json` > 默认值**。

复制示例文件后填入自己的 Key：

```bash
cp api-proxy/config.example.json api-proxy/config.json
# 编辑 api-proxy/config.json
```

`config.json` 字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `8787` | 本地监听端口（`0` 表示由系统分配） |
| `host` | `"127.0.0.1"` | 只允许 loopback 地址，其它值启动时直接报错 |
| `upstreamBaseUrl` | `""` | 上游地址，带不带 `/v1` 都可以，见下方表格 |
| `upstreamApiKey` | `""` | 上游 API Key，转发时注入为 `Authorization: Bearer <key>` |
| `upstreamModel` | `""` | 可选。设置后会把请求体 JSON 里的 `model` 强制替换为这个模型名；留空则使用 Coopanion 发来的模型名 |
| `upstreamWebSearch` | `false` | 可选，仅用于 DeepSeek（模型需为 `deepseek-flash`）。为 `true` 时，每个 `POST /v1/chat/completions` 请求会在 `tools` 中加入 `deepseek_web_search`（已声明则不重复）、去掉 `web_search_options`，并在开头的 system 消息末尾追加一句提示（说明可以联网搜索、实时信息先搜索、当天日期；没有 system 消息时新增一条）。是否搜索由模型决定，搜索本身不计费，只按 token 计费，有搜索的回答会慢几秒到十几秒。见 [DeepSeek 联网工具](https://api-docs.deepseek.com/zh-cn/guides/web_tools/) |
| `localToken` | `""` | 可选。设置后 `/v1/...` 请求必须带 `Authorization: Bearer <localToken>`；`/health` 不校验 |
| `requestTimeoutMs` | `30000` | 读取客户端请求体的超时，超时返回 408 |
| `upstreamTimeoutMs` | `120000` | 上游无响应超时，超时返回 504 |
| `maxBodyBytes` | `67108864` (64MB) | 请求体大小上限，超限返回 413 |

环境变量：`LOCAL_API_PORT`、`UPSTREAM_BASE_URL`、`UPSTREAM_API_KEY`、`LOCAL_API_TOKEN`、`UPSTREAM_MODEL`、`UPSTREAM_WEB_SEARCH`（`true`/`false`），以及可选的 `LOCAL_API_HOST`、`LOCAL_REQUEST_TIMEOUT_MS`、`UPSTREAM_TIMEOUT_MS`、`MAX_BODY_BYTES`。

### 常见上游配置示例

路径拼接规则：请求的 `/v1/...` 会拼到上游地址后面，且不会重复 `/v1`——上游地址本身以 `/v1` 结尾时直接追加剩余路径，否则先补 `/v1`。

| 上游 | `upstreamBaseUrl` | Coopanion 请求 `/v1/chat/completions` 实际打到的地址 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com`（或 `https://api.deepseek.com/v1`） | `https://api.deepseek.com/v1/chat/completions` |
| OpenAI | `https://api.openai.com/v1` | `https://api.openai.com/v1/chat/completions` |
| OpenRouter | `https://openrouter.ai/api/v1` | `https://openrouter.ai/api/v1/chat/completions` |
| 本地 Ollama / vLLM 等 | `http://127.0.0.1:11434` | `http://127.0.0.1:11434/v1/chat/completions` |

对应的 `config.json` 例子（DeepSeek）：

```json
{
  "port": 8787,
  "host": "127.0.0.1",
  "upstreamBaseUrl": "https://api.deepseek.com",
  "upstreamApiKey": "sk-你的DeepSeekKey",
  "localToken": ""
}
```

OpenAI：

```json
{
  "upstreamBaseUrl": "https://api.openai.com/v1",
  "upstreamApiKey": "sk-你的OpenAIKey"
}
```

OpenRouter：

```json
{
  "upstreamBaseUrl": "https://openrouter.ai/api/v1",
  "upstreamApiKey": "sk-or-你的OpenRouterKey"
}
```

## 启动

需要 Node.js 22 或更新版本。项目内自带的 Node 22：

```bash
export PATH="/Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local/.tools/fnm/node-versions/v22.24.0/installation/bin:$PATH"
cd api-proxy
npm start
# 或直接：node server.mjs
```

用环境变量临时覆盖（无需写 `config.json`）：

```bash
UPSTREAM_BASE_URL="https://api.deepseek.com" UPSTREAM_API_KEY="sk-..." LOCAL_API_PORT=8787 node server.mjs
```

启动日志示例：

```
[api-proxy] listening on http://127.0.0.1:8787 (upstream configured: yes, web search: on)
```

之后每个 `/v1/*` 请求结束时打印一行（`/health` 不打印）：
```
[api-proxy] 2026-12-18 14:36:12 POST /v1/chat/completions -> api.deepseek.com model=deepseek-chat stream=true websearch=on status=200 738ms ok
```
字段依次为：开始时间、方法与路径、上游主机、实际发给上游的模型、是否流式、是否开启联网搜索（仅开启时出现 `websearch=on`）、返回给 Coopanion 的状态码、耗时、结果（`ok` 为完整返回，`aborted` 为连接中途断开）。上游连接失败时追加 `error=<错误码>`。请求在转发前就被拒绝（如 400、401、413）时没有上游主机和模型字段。

健康检查：

```bash
curl http://127.0.0.1:8787/health
# {"ok":true,"upstreamConfigured":true}
```

## 在 Coopanion 中接入

1. 先启动本代理（`npm start`），确认 `http://127.0.0.1:8787/health` 返回 `ok: true` 且 `upstreamConfigured: true`。
2. 打开 Coopanion 设置窗口的模型供应商（端点）页面，新建或编辑一个端点，使用 Coo Pet Provider（自定义地址）：
   - **API 地址**：`http://127.0.0.1:8787/v1`（本机地址允许用 `http`）
   - **协议**：在高级/协议设置里选择 `chat`，即 OpenAI 兼容 chat completions（`POST <地址>/chat/completions`）。不要用默认的 `responses`。
   - **API Key**：如果代理配置了 `localToken`，填写该 token；否则填任意非空占位值（例如 `local`），代理会替换成真实的上游 Key。
   - **模型**：填写上游服务实际接受的模型名（如 `deepseek-chat`、`gpt-4o-mini`、`deepseek/deepseek-chat`）；若在代理的 `config.json` 里设置了 `upstreamModel`，这里保持默认 `local-model` 即可，代理会覆盖为上游模型名。
   - 需要图片输入时勾选「多模态」。
3. 保存并测试连接。请求链路为：Coopanion → `http://127.0.0.1:8787/v1/chat/completions` → 代理注入上游 Key → 上游服务。

## 测试

```bash
export PATH="/Users/liuqingyang/Documents/Trae-CN/temp_20261218_01/coopanion-local/.tools/fnm/node-versions/v22.24.0/installation/bin:$PATH"
cd api-proxy
npm test
# 或：node --test test/*.test.mjs
```

测试只启动本地 mock upstream 与随机端口代理，不访问外网。覆盖：配置加载与优先级、loopback 校验、路径拼接（上游带/不带 `/v1`、带前缀路径、查询串）、非流式转发与 Authorization 注入/透传、SSE 逐块透传与客户端中断、`/health`、404、超限 body、非法 JSON、请求/上游超时、上游不可达、`localToken` 校验。

## 安全提醒

- 上游 API Key 只保存在本机 `api-proxy/config.json`（或启动时的环境变量）里。`config.json` 已被 `.gitignore` 忽略，**不要提交到版本库，也不要发给别人**。
- 代理由设计只监听 `127.0.0.1`，不会对局域网或公网开放。
- 请求日志只包含上面列出的字段，不记录请求头（含 Authorization）、API Key、对话内容或模型回复。
- 若担心本机其它程序调用代理消耗额度，可在 `config.json` 里设置 `localToken`，并在 Coopanion 的 API Key 中填入同一个 token。
- 上游地址只支持 `http:` / `https:`，且不允许在 URL 里内嵌用户名密码，请用 `upstreamApiKey` 携带密钥。
