# 连接与迁移

核验日期：2026-10-01。当前提供可运行的服务与自动化验证；真实 ChatGPT、Claude、Codex 账户连接尚未验收。

## 使用路径

1. 在个人空间导入资料，核对提取的上下文。
2. 在支持远程 MCP + OAuth 的 AI 客户端中添加 `https://你的域名/mcp`。
3. 客户端发现授权服务后，跳转到本站登录与授权页面；用户选择私人、工作或项目范围。
4. 客户端读取上下文；需要回写时申请 `context:propose`，更新会进入待核对列表。
5. 在“连接与迁移”中撤销连接。客户端下次请求立即失去访问权。

本机 `localhost` 地址用于开发验证。运行在云端的 AI 客户端无法直接访问用户电脑的 `localhost`；真实连接需要可访问的 HTTPS 域名。

不支持远程 MCP 的系统可以使用任务 Context Pack：生成后复制或下载 Markdown。完整数据迁移使用 JSON 迁移包；复制一份任务 context 不包含全部资料和历史。

## 已实现的接口

| 接口                                            | 行为                                     |
| ----------------------------------------------- | ---------------------------------------- |
| `POST /mcp`                                     | 经过 OAuth Bearer 授权的 MCP JSON 请求   |
| `GET /.well-known/oauth-protected-resource/mcp` | 受保护资源、授权服务位置和读取/提议权限  |
| `GET /.well-known/oauth-protected-resource`     | 同一 MCP 资源的根级发现入口              |
| `GET /.well-known/oauth-authorization-server`   | OAuth 端点、PKCE、客户端注册和权限元数据 |
| `POST /oauth/register`                          | 注册使用 PKCE 的公开客户端与精确回调地址 |
| `GET /oauth/authorize`                          | 用户登录、选择范围并明确授权的页面       |
| `POST /oauth/token`                             | 授权码兑换、刷新令牌轮换                 |
| `POST /oauth/revoke`                            | 按客户端撤销令牌所属授权                 |

浏览器登录 Cookie 只用于个人空间；MCP 请求每次携带服务签发的 Bearer 令牌，不能用账户 ID 或浏览器 Cookie 替代授权。

### 三个 MCP 工具

| 工具                     | 最低权限          | 结果                                     |
| ------------------------ | ----------------- | ---------------------------------------- |
| `get_task_context`       | `context:read`    | 按任务、授权范围和预算组装当前已确认信息 |
| `search_evidence`        | `context:read`    | 搜索获准范围中的原始资料                 |
| `propose_context_update` | `context:propose` | 提交待用户核对的新增或更新建议           |

客户端只能缩小授权范围；模型输出和客户端建议不会自动成为用户确认的事实。更新重试使用相同 `idempotencyKey`。工具权限不包括账户删除、直接确认事实和完整导出。

### OAuth 对接约定

- 公开客户端使用授权码 + PKCE `S256`；回调地址必须精确匹配注册值，并使用 HTTPS 或本机 HTTP。
- 授权请求和令牌请求的 `resource` 均为 `APP_URL` 所在 origin 加 `/mcp`。
- `context:read` 允许读取，`context:propose` 允许提议更新。
- 内容权限使用 `content:personal`、`content:work`，项目范围使用 `content:` 加 URL 编码的范围，例如 `content:project%3Amy-project`。未指定内容范围时，授权页让用户从当前已有范围中选择；不会自动授予未来新增的项目范围。
- 初始授权 challenge 请求读取与提议权限，授权页默认仅勾选读取；用户明确勾选后才能提议更新。工具列表展示三个工具的 schema；调用未获授权的工具返回 403 与 `insufficient_scope` challenge，客户端可以申请扩大权限并重新让用户确认。
- `state` 原样返回；授权成功或拒绝的响应都包含 `iss`，元数据声明支持授权响应 issuer 校验。
- 授权码有效 5 分钟且只能兑换一次；访问令牌有效 1 小时；刷新令牌有效 30 天，每次刷新轮换。重复使用已花费的刷新令牌会撤销整项授权。
- 客户端注册支持 DCR 和预注册；尚未实现 Client ID Metadata Documents、托管企业身份和机密客户端凭据。

## MCP 版本与覆盖范围

当前官方协议是 **2026-07-28**，已核验[官方版本说明](https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning)。该版本采用每请求元数据，区别于 2025 年的初始化握手。

本服务对上述三项工具实现 2026-07-28 请求响应路径：`server/discover`、每请求 `_meta` 的协议版本和客户端能力、`MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` 一致性校验、Base64 名称头解码、`resultType: complete`、服务身份元数据和标准版本错误。参考[官方发现接口](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)、[HTTP 绑定](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)。

同时保留 `2025-11-25`、`2025-06-18`、`2025-03-26` 的 `initialize` 路径，适配使用旧版协议的客户端。服务不签发 MCP 会话 ID，GET / DELETE 返回 405；不提供 SSE、订阅、采样、elicitation、prompts、resources 或 Tasks 等扩展。所列版本表示本项目工具路径的已测范围，不代表完整协议或全部客户端认证。

2026 请求示例（令牌由 OAuth 流程取得，不写进仓库）：

```http
POST /mcp
Authorization: Bearer <access-token>
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: get_task_context
```

```json
{
  "jsonrpc": "2.0",
  "id": "task-1",
  "method": "tools/call",
  "params": {
    "name": "get_task_context",
    "arguments": { "task": "继续推进我的项目", "budget": 2000 },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}
    }
  }
}
```

不同客户端的配置格式、菜单、OAuth 支持和协议版本可能不同。界面中的配置和命令作为接入示例；未验证具体客户端可直接使用。注册的客户端名称由客户端自报，授权前应核对回调域名。

## 验证结果与上线条件

自动化测试已覆盖密码与会话哈希、来源校验、会话绑定 consent、精确回调、PKCE、资源绑定、授权码重放、跨用户与跨范围隔离、待核对回写、撤销、刷新轮换，以及 2026 发现、工具调用、头部不匹配和不支持版本的响应。

真实外部客户端还需完成 A 保存决定 → B 读取 → B 提议更新 → 用户核对 → A 读到新状态，并验证撤销和导出恢复。当前不能据本机测试宣称 ChatGPT / Claude / Codex 接入全部完成。

云端上线需要配置 PostgreSQL `DATABASE_URL`、真实 HTTPS `APP_URL`、模型服务并启动独立 worker；开发 PGlite 和规则提取用于本机验证。账户目前为邮件地址 + 密码登录，邮箱验证、找回密码、MFA、托管身份尚未实现。公开注册运营前需补齐身份恢复流程、代理层速率限制、日志与告警、数据库备份及恢复演练；实际模型调用和云端持久化仍需在部署环境验收。
