# E8：版本化 Agent 授权与 MCP

2026-10-12。承接 [完整产品门槛](完整产品_交付清单.md) 和 [活动读写合同](阶段E8_活动数据集读写合同.md)，先接新授权和任务接力入口，不启用隔离数据。

## 目录与入口

- `src/server/context-layer-mcp.ts` 为新领域工具清单与适配，复用现有无状态 MCP 传输。`src/app/mcp/v2/route.ts` 仅负责新资源的 Next 适配，不从路径/参数选择 dataset；该新目录不放业务状态。
- 新资源为 APP_URL/mcp/v2，保护资源发现为 /.well-known/oauth-protected-resource/mcp/v2。旧 /mcp 固定旧合同。OAuth 端点可接受两种精确目标资源，代码/令牌/刷新不能在它们之间转换。
- 追加迁移 19 保存 owner/grant/client/resource/pcl-v2 关系，不修改已发布 1–18，也不把旧 grant 回填成新合同。控制关系不进入个人完整包。每次新授权必须本人明确同意，页面显示新版本和目标地址；输入声明不能选择控制合同。

## 权限与生命周期

- 令牌同时核验本人、grant/client、目标 resource、新合同持久关系、期限与当前撤销状态。刷新保持原合同/范围；旧令牌不能访问新接口，新令牌不能访问旧接口。
- 核心调用同事务重新核验 live grant 与版本化关系，旧 Actor 快照、撤销/收窄授权和关系变化不能继续发表。新的凭据不授予 manage、删除、完整导出、完成报告或恢复/激活。
- 可先为新版本明确授权，但工具业务读取/成果写入始终 requireOwnerRoute(pcl)。legacy、maintenance、隔离 migrate/restore 或伪造非原生活动目标全部拒绝。发现/工具清单不读取个人正文，不把连接成功称为迁移完成。
- 仅开放有限的 prepare/validate/continue、当前记忆/精确原文版本读取、generated_artifact 成果提交。请求 scope 只能缩小当前授权，不能选择 owner/dataset、回放旧判断、写 Memory 或关闭事项；草稿核对/本人完成仍是本人入口。
- Context 使用前 validate，更正后 stale，continue 重新组装；成果需当前上下文和准确事项版本，始终 completionEffect=none。

## 验收

合成 PKCE/同意/交换/刷新/撤销与目标资源隔离；真实代码路径的两 Agent：更正旧包失效、第二授权客户端读取最新约束、回传草稿；范围收窄、撤销、旧资源/旧 actor、伪造控制、维护及隔离路由拒绝，失败回滚与 v18 升级无旧 grant 升格。UI 同意的实际新权限须另行核验，真实外部客户端/多进程云端仍待交付。

参考 [MCP 授权规范 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)，2026-10-12 核验；继续使用现有传输版本，不将数据合同版本与协议版本混淆。

当前 access token 的哈希由服务端加入内部 Actor；新领域同事务核验它的资源、有效期和撤销状态。Actor 不携带令牌正文，内部快照不能在刷新、过期或撤销后继续使用。单条记忆/原文及历史读取同样重新核验当前授权，不能只信缓存范围。

新资源初始挑战只请求读取权限；成果提交可按需请求提议权限。请求接收期间令牌过期/撤销时，核心拒绝正文并重新返回 401 的新资源挑战，而非把它误报为缺少提议权限。
