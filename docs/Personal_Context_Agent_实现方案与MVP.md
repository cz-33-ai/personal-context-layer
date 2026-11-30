# Personal Context Agent：实现方案与 MVP

日期：2026-10-01  
阶段：原始产品与架构方案；现已开发本机可运行版本，实际覆盖与未验收项见 [实施记录](IMPLEMENTATION.md)。  
首版范围：根据 CZ 的选择，直接做多人可用的云端产品；每个用户有独立的个人 context，先验证 Codex / Claude Code 两个客户端。团队共同记忆和协作后置。

2026-10-02 补充：Memory 的组织方式与来源、时间机制以 [Memory 架构讨论基线](Memory_架构定义.md) 补充；当前按架构定义、典型用例推演、evaluation 的顺序讨论，尚未据此修改实现。本文件其他部分保留为首版历史方案。

## 1. 产品定义与最小价值

建议做一个云端个人上下文服务，配备负责维护、更新和分发 context 的 Agent：每个用户在不同 AI 工具之间切换时，可以继续当前工作，使用同一份最新、可追溯、可带走的 context。

首轮建议服务频繁使用多个 AI 工具的知识工作者，先邀请使用 Codex / Claude Code 的用户试用。这是切入人群假设；后续根据实际接入成功率与持续使用再扩大客户端范围。用户注册即可使用默认模型服务，不要求自行部署或先申请模型 API key。

第一项要验证的价值是：**我在 A 工具形成的项目状态与决定，换到 B 工具后可以接着工作；修改后，再回到 A 也能拿到新状态。**

原设计中的三层应直接保留：

- **Memory**：发生过什么，以及支持判断的证据。
- **Current User State**：当前偏好、项目、目标、关系与未完成承诺。
- **Working Context**：为本次任务筛选出来的最少且足够的信息。

本方案参考 [原架构](../资料/Personal_Context_Architecture_and_Personal_AI_CN.md)，补充产品化需要的真源、生命周期、访问范围、适配与迁移协议。原架构保持不变。

## 2. Waku 已经证明什么

以下外部事实在 2026-10-01 通过官方页面和当前公开源码核验；没有登录后的产品实测。

| 对象 | 已核验的能力 | 对本项目的启示 |
| --- | --- | --- |
| 开源 Waku Agent | 本地 SQLite、事实与事件记忆、按需检索、批量提炼、可读 Markdown 镜像 | 借鉴小而清晰的持久化与记忆维护流程 |
| Waku Memory | 多个客户端通过 MCP 访问同一个云端记忆服务；官方 Docs 提供 Claude Code / Codex 自动采集接入 | 共享服务能减少每个平台各存一份带来的分叉 |
| 本地与云端的关系 | 接入 Waku Memory 本身没有自动复制本地记忆；源码将二者作为独立 store | 连接服务、同步数据、完整迁出要分别实现和验证 |
| 导出 | Privacy 页面说明云端目前没有导出按钮，需要申请副本 | 开放导出与恢复可以从首版成为产品契约 |
| 三类记忆 | Waku 的 procedural memory 表示技能/方法；原架构的 prospective memory 表示未来承诺 | 首版保留承诺状态，技能迁移作为后续扩展 |

来源：[仓库 README](https://github.com/ShenSeanChen/waku-agent)、[本地 schema](https://github.com/ShenSeanChen/waku-agent/blob/main/waku/db.py)、[记忆整合](https://github.com/ShenSeanChen/waku-agent/blob/main/waku/memory/consolidation.py)、[本地/远程连接代码](https://github.com/ShenSeanChen/waku-agent/blob/main/waku/tools/waku_memory.py)、[Waku Docs](https://www.waku.one/docs)、[Waku Privacy](https://www.waku.one/privacy)。

因此，本项目可以借鉴 Waku 的共享记忆体验；完整迁移、状态管理和任务上下文组装需要作为自己的明确设计与验收目标。产品差异能否带来持续使用，仍需要真实任务验证。

## 3. 把“迁移”拆成三种能力

| 能力 | 用户得到什么 | 首版范围 |
| --- | --- | --- |
| 共享最新上下文 | A 和 B 按任务读取同一个 context store | 通过两个客户端适配器实现 |
| 完整导出与恢复 | 离开本产品、更换机器或存储系统，仍保留内容、结构和来源 | 开放迁移包，首版必须支持 |
| 写入目标平台原生记忆 | 信息进入平台自己的 memory 系统 | 按平台接口逐一验证，暂不作通用承诺 |

对缺少可用连接接口的系统，先提供可复制或上传的 Markdown Context Pack。它是某项任务的快照，有生成时间与版本；后续更新需要重新生成。

MCP 提供 context 交换接口，应用如何使用这些 context 由客户端决定。因此“配置成功”“实际调用”“回答正确”必须分开观察。[MCP 官方架构](https://modelcontextprotocol.io/docs/learn/architecture)

## 4. 最小产品闭环

1. 用户注册登录，导入一份会议记录、项目文档，或明确保存一次 AI 对话结论。
2. Agent 提取候选事实、偏好、项目变更与承诺，附原文出处。
3. 明确陈述按规则生效；推断和冲突进入待核对区。
4. 用户看到“现在系统认为我正在做什么”，并能直接修改。
5. 用户指定一项任务，系统组装允许共享的 Working Context。
6. 用户通过浏览器授权连接两个客户端，在各端用这些信息继续工作；必要时查询证据。
7. 新决定通过 `propose_update` 回写，更新同一份状态。
8. 用户能导出全部资产，并在空白存储中恢复。

采集先覆盖用户主动交付的材料。长期自动采集可按客户端逐步增加；每个适配器要明确能读到哪些消息、何时运行、数据发往哪里。

## 5. 必须有的十项功能

| 必须有 | 首版最低实现 | 缺少后的影响 |
| --- | --- | --- |
| 账户与用户隔离 | 托管登录；记忆、附件、任务、缓存和导出均绑定用户；退出和删除账户 | 云端多人使用会发生数据混用 |
| 可控的输入与来源 | 文本/Markdown 文件导入、粘贴、保存本轮结论；保留来源 ID、时间、原文定位；重复导入幂等 | 无法判断信息可信度，也难以纠错 |
| 结构化 Memory 与当前状态 | 偏好、项目/目标、人物关系、承诺、事件；区分来源陈述和模型推断 | 换工具后仍要重新解释“现在在做什么” |
| 状态生命周期 | 更新、完成、取消、过期、冲突、纠正；旧版本保留必要关联 | 旧偏好、旧计划和已完成待办持续污染回答 |
| 按任务组装 context | 任务、允许范围、目标客户端、长度预算；返回当前状态与必要证据 | 全量注入成本高，也会混入无关信息 |
| 两个真实接入端 | 远程 MCP + 浏览器授权；第一轮验证 Codex / Claude Code 的读取和回写；提供手动 Context Pack | 单独有数据库无法兑现跨系统价值 |
| 完整迁移包 | 版本化 JSON/JSONL、可读 Markdown、可解析来源；支持导出后在空库恢复 | 产品停用时用户仍被绑定 |
| 访问范围与变更权限 | personal / work / project 标签；客户端授权绑定范围；外部 Agent 默认提议修改 | 私人信息可能进入工作任务，客户端也可能误改真源 |
| 可见、可改、可验证 | 查看当前状态、待核对变更、来源与访问记录；展示实际接入检查结果 | 用户难以发现错误，系统也无法建立信任 |
| 后台处理与用量边界 | 排队、进度、重试；每用户上传/调用配额；成本记录和可恢复备份 | 处理失败难恢复，单用户也可能消耗全部服务资源 |

首版访问规则由用户预先设置，避免每次读取都弹确认。用户可查看本次 Context Pack 并删掉某项；高风险冲突集中核对。范围检查由服务端依据可信配置执行，客户端自行传入 `scope=all` 不会扩大权限。

## 6. 如何实现

```mermaid
flowchart LR
    U[账户登录 / 客户端授权] --> A[文件导入 / 对话结论]
    A --> B[按用户保存来源和任务]
    B --> C[后台 Context Agent 提取和维护]
    C --> D[(云端 PostgreSQL + 私有附件)]
    D --> E[当前状态 + 按需证据]
    E --> F[按权限和任务组装]
    F --> G[远程 MCP / Context Pack]
    G --> H[不同 AI 客户端]
    H -->|提议新决定| C
    D --> I[完整导出 / 恢复]
```

### 6.1 Context Core：保存个人资产

首版建议用 **Next.js + TypeScript、PostgreSQL、私有对象存储和后台 worker**。Web、业务 API、远程 MCP 与 worker 共用一个 Context Core 和代码仓库；部署为 Web 服务与后台 worker，数据在托管数据库中持久化。

可先评估 Supabase 承担 Auth、Postgres 与 Storage，减少基础设施搭建；网页登录能力和远程 MCP 授权能力需要分别验证。首版使用共享服务按用户隔离 context，按需运行提取任务，每个用户无需常驻一个完整 Agent 容器。

PostgreSQL 是运行时真源；开放迁移包是带走资产的契约；Markdown 是可读视图，搜索索引与当前状态投影可以重建。首版不维护多份可独立编辑的真源。

原始材料、记忆条目、状态投影分别存放。来源内容在正常更新时保留；用户执行删除时，按删除策略处理来源和全部派生数据。

检索先使用用户/授权范围及项目/人物/时间过滤，加适合中文的分词全文检索。用真实中文任务验证召回；概念检索不足时再增加 embedding，向量可保存在同一个 Postgres 中，不必先部署独立向量数据库。

所有表、对象存储路径、后台任务和缓存带可信的 `owner_id`；身份从验证后的登录或 MCP token 取得。请求提供的用户 ID 不作为授权依据。应用层强制用户范围，数据库增加行级访问规则作为第二层隔离。对象存储同样需要私有访问规则，不能只保护数据库。[数据库 RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)、[Storage 访问控制](https://supabase.com/docs/guides/storage/security/access-control)

后台 worker 即使使用高权限数据库连接，也必须校验任务归属与来源关联；不能认为 RLS 自动保护全部管理连接。日志以任务 ID、版本和错误类型为主，避免默认记录完整个人 context。

### 6.2 Context Agent：维护上下文

Agent 的首版职责：提取候选信息、判断是否值得长期保存、识别重复/冲突、维护当前状态、按任务挑选证据。

执行路径：

`新材料 → 保存来源 → 提取候选 → 校验与归并 → 提交版本 → 更新状态`

读取路径：

`任务 → 权限过滤 → 读取当前状态 → 必要时补充证据 → 按预算组装`

模型负责提出判断；字段校验、权限、幂等写入、版本检查和提交由普通代码执行。提取失败保留来源并显示可重试状态，不把失败标成已处理。

明确的用户修正按已授权规则更新。文档陈述和助手回答保留各自来源类型；助手猜测、建议和生成文本不会因为被重复引用而升级为用户确认事实。置信度用于分流核对，不当作经过校准的真实性概率。

### 6.3 最小数据模型

```text
Source
  id, owner_id, origin, content_hash, captured_at, source_locator, scope

ContextItem
  id, owner_id, kind, subject_id, value
  evidence_kind, source_ids, evidence_locator
  scope, status, valid_from, valid_until
  observed_at, updated_at, revision, supersedes_id

Change
  id, owner_id, item_id, operation, base_revision
  origin_client, evidence_ids, decision, idempotency_key

CurrentState
  owner_id, derived_from_items, revision, as_of

ClientGrant
  id, owner_id, client_id, allowed_scopes, allowed_operations, revoked_at

ProcessingJob
  id, owner_id, source_ids, status, attempt, idempotency_key, usage

ContextPack
  owner_id, task, authorized_scope, store_revision, generated_at
  selected_item_ids, evidence_refs, content, budget, omitted_reasons
```

`kind` 首版使用 `preference / fact / project / relationship / commitment / episode`。人物与项目用稳定 ID 和别名建立简单关系，不先引入图数据库。

`status` 随类型定义：承诺有 `open / done / cancelled`，事实可有 `active / superseded / disputed`，过期状态不能默认进入当前视图。

发生时间、被系统得知的时间和有效时间需要区分。例如“下个月开始新项目”应进入未来计划，日期到来或新证据确认后再改变当前状态。

### 6.4 三个面向 AI 客户端的接口

```text
get_context(task, requested_scope, budget)
search_evidence(query, filters)
propose_update(changes, evidence, base_revision, idempotency_key)
```

`requested_scope` 只是请求范围；最终范围由用户授予该客户端的权限决定。查询先过滤权限，再检索和排序。

`get_context` 优先给当前状态，并附版本、来源和信息有效期。`search_evidence` 用来补细节、查历史或解决不确定性。`propose_update` 返回 `applied / pending_review / rejected / conflict` 等真实处理结果和变更 ID，客户端据此报告是否已经保存。

编辑、删除、导出和恢复先放在用户自己的 Web 管理界面，避免所有客户端同时获得完全管理权限。

远程 MCP 使用 HTTPS / Streamable HTTP，并实现兼容客户端的授权流程。登录识别用户，授权决定某个客户端能读取哪些 context、是否可以提议修改；这两种能力分别验收。token 需验证签发方、目标服务、过期时间和已授予范围，用户可以在 Web 界面撤销客户端访问。[MCP 授权规范](https://modelcontextprotocol.io/specification/latest/basic/authorization)

MCP 是第一种适配方式，Context Pack 是另一种。同一 Context Core 支撑二者；具体客户端的配置格式、可用 hook 和调用触发方式在接入里程碑逐一核验。首版可用清晰的“继续这个项目”和“保存本轮结论”入口，逐步验证自动触发。

### 6.5 开放迁移包

```text
context-bundle/
  manifest.json       # schema_version、导出时间、校验值、包含范围
  sources.jsonl      # 来源记录与证据定位
  items.jsonl        # 记忆、关系、项目、承诺与版本
  changes.jsonl      # 必要变更记录与删除标记
  current_state.json # 状态快照；恢复时校验或重建
  sources/           # 用户选择携带的原文/附件，使用包内相对路径
  CONTEXT.md         # 可读摘要与使用说明
```

完整包携带可恢复的证据；精简包明确列出未包含的附件。外部文件引用使用稳定来源 ID、校验值和可解析定位，避免只保留换机器就失效的绝对路径。密钥与客户端凭据不进入包。

导入时校验版本与关联，保留稳定条目 ID，避免重复；相同 ID 内容冲突时生成待处理变更，旧包不能静默覆盖新状态。包内的 owner_id 不构成授权依据：恢复到登录用户自己的存储，跨账户恢复由该用户明确发起。未知 schema_version 返回明确的不兼容提示。先支持同版格式并预留升级入口，不急于兼容所有第三方记忆库。

区分“隐藏/归档”与“永久删除”：永久删除要清除目标内容、相关来源或源片段、派生摘要、索引和缓存，按依赖关系重算状态；保留最小的删除标记避免系统通过仍保留的原文再次提取。恢复旧包前检查删除标记，历史备份中的副本需要单独处理。

已经发送给外部平台的内容，其删除取决于对方接口和用户操作。界面记录提供过哪些条目、哪个版本；产品的删除承诺明确覆盖自己控制的存储范围。

### 6.6 最小用户界面

先做 Web 产品。第一次使用的流程是：`注册 → 导入一份材料 → 看见当前 context → 连接一个 AI → 实际召回 → 连接第二个 AI`。让用户先看到提取出的价值，再进行工具连接。

三个主要入口：

- **当前 context**：当前项目、目标、偏好、承诺；点开看来源，直接纠正。
- **新增与待核对**：导入材料、查看提取结果、集中处理冲突。
- **连接与迁移**：目标端状态、允许范围、读取测试、导出与恢复。

账户设置中提供配额、模型处理说明、撤销访问与删除账户。首发可以是邀请码 beta，使用固定免费配额；支付与复杂套餐在使用价值验证后增加。

读取记录只能证明系统提供了某些信息。客户端有没有用对，需要真实任务检查；若尚未验证，界面显示“已连接，待任务验证”，避免误导。

云端提取时，选中的文本会发往模型提供商。用户应能知道处理范围、服务商、采集是否开启和数据保存方式。传输与存储使用加密；第一版的服务器需要处理明文内容，不能宣称端到端加密。

### 6.7 后台处理与服务运行

导入返回持久任务 ID，前端展示排队/处理/完成/待核对/失败状态。worker 按用户执行，设置大小限制、超时、有限重试与幂等写入；提取结果和状态更新在事务中提交。

先用一个持久任务队列与一个 worker，不拆成大量微服务。每用户配额和速率限制覆盖导入、context 查询与模型调用；模型调用前原子预留预算，重试与重复投递不重复扣减同一项额度。额度耗尽时仍可查看、纠正和导出已有 context。重复内容按用户去重，模型支持时使用 prompt caching；缓存键包含用户、授权范围与状态版本，避免错误复用。

保留数据库/对象存储备份，并演练恢复；个人数据删除需要明确主存储、派生数据、临时导出与备份的处理期限。删除账户或来源时先阻断读取与相关写入，再执行清除；worker 提交前再次检查删除状态，避免运行中的提取任务把内容写回来。账户删除还会撤销客户端授权，并返回可查看的处理状态。备份恢复后先应用删除记录，再恢复对外服务。

## 7. 功能优先级

| 阶段 | 范围 |
| --- | --- |
| 首发保留 | 上述十项功能，云端账户和隔离，文本输入，当前状态，承诺生命周期，两个客户端，共享上下文，完整导出恢复 |
| 有限 beta | 逐端验证的会话自动采集、增量更新、语义检索、技能/方法迁移、更多客户端 |
| 后续能力 | 邮件/日历/录音连接器、主动提醒、通用执行、团队共享、全天候采集、复杂计费套餐 |

对原架构的映射：Capture 首版缩成文本输入；Understand/Memory/State Update/Context Assembly 是主线；Reason 主要由用户已有 AI 工具承担；Proactive Surface 与外部 Action 在上下文可靠后逐步扩展。

技能迁移还要描述依赖的工具、权限和运行环境；单独复制 SKILL 文件不能保证行为可执行。Waku 的 exporter 也提醒目标 Agent 可能只有指令而没有相应工具。[Skill exporter 源码](https://github.com/ShenSeanChen/waku-agent/blob/main/waku/memory/procedural/exporter.py)

## 8. 实现里程碑与验收

| 顺序 | 交付 | 验收 |
| --- | --- | --- |
| 1. 定义契约 | schema、用户隔离、状态规则、授权规则、包格式、真实任务样例 | 同一条信息的用户归属、来源、时间、范围和更新行为能明确解释 |
| 2. 跑通云端核心 | 登录、导入队列、提取、纠正、状态视图、Context Pack、导出恢复 | 两个独立账户均能完成流程；恢复保留关键内容与来源；重复导入无重复 |
| 3. 接两个客户端 | 远程 MCP 授权、context 读取与提议回写、撤销连接 | A 保存的决定在 B 可用于继续任务，B 的更新可在 A 读取 |
| 4. 验证隔离与生命周期 | 跨用户请求、附件权限、并发/旧版本冲突、删除依赖、失败重试、备份恢复 | 数据不串用户，旧信息不会复活，任务失败可恢复 |
| 5. 验证日常价值 | 小批邀请用户，用一至两周真实项目任务试用 | 记录减少了多少重复交代、错误事实、无关信息与手动纠正 |

第一轮验收至少覆盖：

1. A 中保存项目目标、已作决定、一个未完成承诺；新开的 B 会话能接着起草下一步材料，并指出关键来源。
2. 更新一条偏好后，两个客户端下一次读取都返回新版本；已经完成的承诺不再进入待办。
3. 导入旧文档或旧包时，不把过期事实覆盖成当前事实；冲突可见。
4. 工作范围请求中放入几条明确标为 private 的测试信息，结果和上下文包均不包含这些信息。
5. 导出到空库恢复后，条目 ID、有效期、承诺状态、来源定位和语义内容一致；索引重建后仍能检索。
6. 删除源片段及派生记忆后，后续检索、状态、摘要和新导出都不再包含内容；重跑提取不会再次恢复。
7. 回写重试与同时修改不会产生重复项或静默丢失更新；客户端能收到准确结果。
8. 相同任务使用与不使用 Context Pack 对比，检查背景是否准确、是否减少重复交代；模型差异导致的行为仍需分别验证。
9. 用户甲尝试访问用户乙的记忆 ID、附件、任务和导出链接时均被拒绝；缓存与后台提炼也不会串用户。
10. 撤销客户端授权后，新请求不能继续读取；账户删除会停止后台任务，并给出实际处理结果。
11. 服务重启后任务可以继续处理；模型调用失败、重复投递和达到配额时返回明确且可恢复的状态。
12. 删除与提取/导出同时发生时，旧任务不能重新写入内容；两个并发模型任务不能共同突破同一用户的预算。

这些是待实现的验收条件。现阶段没有声称客户端已经接通或产品已经满足这些条件。

## 9. 是否从 Waku 开始

建议独立实现小型云端 Context Core，参考 Waku 的检索 gate、异步整合与简洁接口；按需要复用明确许可的 MIT 核心代码片段。这样更容易让用户隔离、源证据、当前状态、访问范围与迁移包围绕同一个契约发展。

仓库对主代码、`hosted/` 与品牌分别声明许可：主代码 MIT，`hosted/` 为 Elastic License 2.0，品牌和设计系统另有声明。我们的 SaaS backend、用户隔离、部署、品牌与 UI 独立实现；使用 MIT 代码时保留相应许可声明。Waku 的 hosted README 描述一人一个容器运行完整 Agent；本产品先用共享服务与按需任务处理。[仓库许可说明](https://github.com/ShenSeanChen/waku-agent#readme)、[Hosted README](https://github.com/ShenSeanChen/waku-agent/blob/main/hosted/README.md)

最先要做实的交付是：**一个按用户隔离的云端 Context Store、一个状态维护 Agent、两个授权接入的客户端、一个能完整恢复的迁移包。**
