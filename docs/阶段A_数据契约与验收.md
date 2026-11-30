# 阶段 A：数据契约与验收

日期：2026-10-03  
状态：阶段 A 内核已实现；合成材料验证通过，尚未接入产品公开入口。  
依据：[已接受的系统设计](Personal_Context_Layer_系统架构与实现设计.md)。

## 范围

本阶段实现版本化 schema migration、采集片段及修订、Event/Assertion/FutureItem 提交、来源与对象依赖、同事务 journal/outbox、有限自动 State 与按范围组装的上下文，用合成转录端到端验证。尚不接收真实媒体、不调用 ASR 或模型、不迁移旧条目、不切换现有 Web/MCP 接口；通过内核 API 与内存数据库演示运行。

新内核先使用独立表和明确合同；旧产品保持单一旧真源，不把同一事实双写到两套系统。旧界面导出只覆盖旧产品；新内核本阶段不得经公开入口保存用户真实资料。后续切换必须同时完成真实采集、生命周期及完整导出恢复适配。

## 固定合同

- Capture 的流内序号用于去重，发生时间可未知；同一片段更正使用原 ID 与 baseRevision。重复幂等键不同载荷拒绝，重复载荷只返回原回执。
- 结构化 Memory 提交是已鉴权的本人管理入口，本阶段不是模型提取结果。Event 的每份原句必须存在于精确 Capture 版本；派生对象必须经 Event 追到来源。外部只读/提议 Agent 不能直接提交事实或改变 scope。
- 仅实现 Event、Assertion、FutureItem 的底座；Procedure 与实体归并暂不宣称完成。发生时间、有效时间、截止时间分别保存。
- journal、owner 内提交序号与 `project_state` outbox 同事务写入。模型阶段未来在事务外运算，提交必须校验输入及目标版本。
- 采集或 Event 修订使旧依赖不可用于当前 State/Context；删除清除受控正文与派生历史，保留最小删除标记，旧任务/旧幂等重试不得复活。
- State 首版只投影项目阶段、当前约束和开放事项，自动标明 reported/inferred 与 unconfirmed；估计可用不代表本人确认或行动授权。读时检查有效期，逾期承诺仍开放。
- 同一 owner 短事务锁保护读写版本。按 scope 过滤全部来源依赖；State 显示上限不截断任务范围内必要约束。投影与 Context 返回真实输入版本。
- 同主体的项目阶段是单值字段，存在同时有效的不同判断时显示冲突；约束和一般事实允许多项并存，首版不宣称自动判断任意语义矛盾。
- 完成/取消目前只支持本人管理入口提交的用户报告：需已有开放事项、新的直接用户表达事件和新增来源依据；不表示系统已核验外部交付。Agent 报告、原承诺的复制事件不足以关闭。
- 删除采用保守策略：清除曾依赖被删来源的对象及全部历史，即使某个对象另有其他来源也先清除；保留独立依据后的语义重建属于后续实现，不能用本阶段声称已自动重算多源结论。

## 合成故事与失败分支

1. 同一录音以多段传入：两名说话人、一段迟到、一次日期纠正；同一流片段重传不重复。
2. 明确提交 Event 与关联承诺，自动投影开放事项；说话人未知不能伪装成已确认用户承诺。
3. 更正 Event/来源后旧派生变为不可用，旧 baseRevision 提交拒绝；新版本提交后 State 和 Context 反映更新。
4. 只读 Agent 取得指定项目 Context；另一账户和其他 scope 均不能读取来源或写入。
5. 核心 State 超出显示上限时，Context 仍包含该任务范围内的全部必要约束；预算不足明确返回不足。
6. 来源删除后旧版本、派生对象、状态和查询均不包含正文；旧 worker 输入和原幂等键重试不能恢复。
7. 相同迁移重复运行不变更数据；事务中途失败不得留下半个 commit 或 outbox。

## 验证记录

新增 24 项自动化验收，分为迁移 9 项、合同 13 项、跨模块闭环 2 项。包含迁移重复执行和失败回滚、旧数据保留、跨账户外键、作用域隔离、幂等别名、原句/说话人校验、乱序时间、并发版本冲突、循环依赖、结果证据、字段到期、逾期未闭环、冲突、显示上限、整包预算、任务处理与删除。

2026-10-03 实际验证：`npm run check` 通过 TypeScript、ESLint、8 个测试文件共 68 项测试和 Next.js 生产构建；`npm run demo:context-layer` 退出码为 0，重复输入返回同一提交回执，删除后输出明确的信息缺口。

运行方式：

```bash
npm run check
npm run demo:context-layer
```

演示使用全新内存数据库和合成材料，模型调用数为 0，不读取 `.data` 或真实资料。输出重复采集回执、自动 State、只读 Agent 角色的 Context，以及删除后的信息缺口。Event 和承诺为显式结构化提交，不把演示称为自动语音理解。真实 HTTP/MCP 客户端接入仍属于后续验证。

实现入口：

| 文件 | 职责 |
| --- | --- |
| [合同](../src/shared/context-layer.ts) | Capture、三种 Memory、State 和 Working Context 的 TypeScript 类型 |
| [migrations.ts](../src/server/context-layer/migrations.ts) | 旧 schema 纳入版本历史、新表、checksum 与未来版本保护 |
| [memory.ts](../src/server/context-layer/memory.ts) | 采集/修订、提交、来源链、幂等、删除及原子 outbox |
| [state.ts](../src/server/context-layer/state.ts) | 有限确定性投影、读时有效性、同范围 Context、内部 outbox 消费 |
| [演示脚本](../scripts/context-layer-demo.ts) | 可重复的内存合成闭环 |

尚未实现：ASR/媒体存储、自动 Event 切分或 consolidation、完整 Entity/Procedure/Graph 历史查询、Current Situation、语义任务理解、模型置信度校准、独立 State transition 历史、自然语言撤销解释、定时维护调度、新格式导出恢复及旧产品数据迁移。State 目前在读取或显式调用 `processPending` 时投影；新 outbox 尚未接入公开产品的 worker。内核的账户提交计数器仅供内部验收，公开接入前需改为授权视图绑定的 freshness token。

本轮未执行真实设备、外部 PostgreSQL 多进程、真实模型、OAuth 客户端配对或云端部署验收。原 Memory 定义、Memory 用例与原始架构资料的 SHA-256 与修改前一致。

后续进展：[阶段 B 音频理解与验收](阶段B_音频理解与验收.md) 已加入内部音频管道和本机脚本；上文保留阶段 A 当时的范围与验证记录。
