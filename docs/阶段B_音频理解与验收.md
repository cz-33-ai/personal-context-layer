# 阶段 B：音频理解与验收

日期：2026-10-03。状态：内部音频管道、本机验收入口及离线测试已完成；真实模型效果尚未验收，阶段 B 整体验收尚未完成。

2026-10-10 补充：E1 转录修订、旧推断同步失效、新版重新理解与第二只读 Agent 读取已完成内部合成验收，见 [聚焦场景记录](聚焦场景_E1_验收记录.md)。下文 10-03 的测试与未实现清单为历史快照；跨录音整合、正式身份/时间机制、真实效果与公开接入仍待验收。

## 本轮边界

先打通一段有界录音 → 带时间偏移和说话人标签的转录 → 事件切分 → 有来源的 Memory → 自动 State → Working Context。新增可替换 Provider 和内部服务，以及本机命令行验收入口；现有 Web/MCP 和旧导出格式不切换。长时间连续流、跨录音归并、说话人身份确认、Procedure、自然语言时间归一化和媒体完整导出恢复另行验收。

本机验收脚本只读取用户显式指定的录音，在隔离的内存数据库运行，结果写入用户指定的检查文件，不接入旧产品数据库。检查文件包含转录、来源、记忆、State 和 Context，是分析结果，不是可恢复的完整账户备份。需要模型密钥才调用真实服务；没有密钥明确失败，不能生成假转录替代。

内部服务为后续 worker 保留持久化合同：音频、转录检查点、作业状态与租约按 owner 隔离。此阶段有界媒体直接使用 PostgreSQL BYTEA（小于 25 MB），简化删除原子性；云端对象存储、容量配额与完整媒体迁移完成前不开放公开上传。数据库适配同时支持内存 PGlite 验收。

## 固定合同

- `AudioInput`：bytes、filename、scope、occurredAt（录音起点，可未知）、idempotencyKey。接收大小有界的常见音频文件，内部生成 ID；文件名只作显示和供应商 multipart 名，不解析为服务器路径。同幂等键不同内容拒绝。
- `AudioTranscript`：模型名与 segments（text、startMs、endMs、speakerLabel）。ASR 标签不是身份，Capture 中一律为 unknown。时间偏移保留，未知发生时间不以接收时间冒充。
- `AudioUnderstanding`：events，每个包含 title、summary、evidence（segmentIndex、逐字 quote）、observations（kind 为 fact/project_phase/constraint/open_loop，subject、value）。模型不能指定 owner、scope、对象 ID、用户确认、行动结果或权限。
- 事件边界由模型按语义切分，ASR segment 只作来源片段。逐字引用和索引必须通过服务端校验。空语音、无有效事件、格式错误、拒绝和超时分别可识别；不把空结果当作“用户没有待办”。
- 录音起点加偏移只标记这次表达的时间；Event 明确标为“录音表达”，不把说话人回忆的历史事件误标成录音时发生。原始 ASR 模型、处理版本、理解模型配置与 speakerLabel 保留在作业记录中。
- 模型产生的派生记忆一律 inferred、low confidence、unconfirmed。未来事项只能创建 open；原话中的相对日期保留在 value，dueAt 暂为空，不自动猜日期或关闭历史事项。有限 schema 不能证明语义正确，必须用真实录音另做人工评估。
- 模型调用在数据库事务外。领取作业使用 owner 短锁及有限租约；ASR 完成保存检查点，理解失败后可复用转录。写入前重新校验租约和来源存续。
- 整份理解结果、Capture/Event/派生记忆、outbox 和 completed 状态同事务提交，失败不得留下半份记忆。并发处理、失败重试、删除后迟到结果不得产生重复或复活。
- 删除录音清除媒体、转录和其全部来源/派生历史；保留不含正文的最小删除标记。供应商已接收的数据和用户导出的文件不属于本地删除范围。
- 单次 Provider 请求最多 180 秒；作业租约 240 秒，转录检查点写入时续租。最多领取 3 次，内部 `process` 调用触发重试，尚无独立后台轮询。数据库提交只发生一次，不承诺供应商调用/计费恰好一次。
- 超限结果明确拒绝、不静默截断：最多 1,000 个转录片段、80,000 个转录字符、32 个事件；每个事件最多 16 份引文和 12 个派生观察。早期验收宜用短录音。

## 验收分层

1. 离线协议测试：注入合成响应，验证 multipart / JSON Schema / 缓存参数、错误处理及不泄露响应正文。不是实际识别效果。
2. 数据闭环测试：内存 PostgreSQL 验证租约、幂等、跨用户/scope、检查点、原子提交、来源引用、日期与说话人不确定、删除与迟到结果。
3. 真实录音：显式文件 + 配置密钥，保存可逐条检查的报告，核对时间、事件边界、错归属、错误待办及 Context 缺失。真实供应商调用成功也不等于达到生产质量。

## 已核验的接口依据

2026-10-03 核验 OpenAI 官方文档：普通文件转录推荐 gpt-transcribe；本管道需要说话人分段，采用专门的 gpt-4o-transcribe-diarize，`diarized_json` + `chunking_strategy=auto`。分段不替代超大文件切割。

- [转录选择](https://developers.openai.com/api/docs/guides/transcription)
- [说话人分段](https://developers.openai.com/api/docs/guides/speech-to-text#speaker-diarization)
- [结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs)
- [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)：当前用于有界结构化理解的默认模型，可通过 `OPENAI_CONTEXT_MODEL` 配置。是否适合本项目质量要求仍需录音评估。

## 实现与验证结果

实现入口：

| 文件 | 内容 |
| --- | --- |
| [audio.ts 合同](../src/shared/audio.ts) | 音频输入、转录、事件理解、作业状态与 Provider 接口 |
| [audio-provider.ts](../src/server/context-layer/audio-provider.ts) | OpenAI multipart ASR、Responses JSON Schema、缓存、超时、输出与引文校验 |
| [audio.ts 服务](../src/server/context-layer/audio.ts) | 内部 ingest/get/process/remove、owner/scope、租约、检查点、事务提交与删除 |
| [migrations.ts](../src/server/context-layer/migrations.ts) | 新增第 3 号迁移，保留已发布的第 1/2 号迁移内容 |
| [本机脚本](../scripts/audio-context-layer.ts) | 读取指定文件，在隔离内存数据库运行并保存检查结果 |

2026-10-03 实际执行 `npm run check` 成功：TypeScript、ESLint、11 个测试文件共 **99 项测试**、Next.js 生产构建全部通过。本轮新增 31 项测试，包括：

- Provider 协议 15 项：二进制 multipart、说话人偏移、严格结构化输出、缓存参数、无密钥、非法/超大文件、伪造引用、越权字段、空结果、拒绝、未完成、错误脱敏与超时。
- 管道 12 项：并发重复接收、来源链、未知身份、发生时间、跨账户/scope、只读 Agent、转录复用、原子回滚、租约抢占与过期、删除后迟到结果、删除清理、重试上限及账户级联删除。
- 本机入口 4 项：合成 WAV 文件 → 注入的 HTTP 响应 → 新内核 → 私有检查文件；失败时保留转录供检查；不覆盖原文件；缺少密钥/非法日期不发出请求。

原 Memory 定义、Memory 用例和原始架构资料的 SHA-256 均未变化。测试未读取真实录音，也未对外发送合成录音。

## 本机使用

在项目 `.env.local` 配置 `OPENAI_API_KEY`；可选配置 `OPENAI_CONTEXT_MODEL`，未指定时沿用 `OPENAI_MODEL`，再默认 `gpt-6-luna`。密钥无需发送到聊天中。以下命令会把显式指定的音频发送给 OpenAI 转录，再发送转录用于理解。

```bash
npm run trial:audio -- --help
npm run trial:audio -- --file "/absolute/path/recording.m4a" --scope "project:demo"
```

如果知道录音起点，添加 `--occurred-at "2026-10-03T09:00:00+08:00"`。不填则保留未知，不从文件创建时间推断。

默认检查文件写到忽略目录 `.data/audio-trials/`，权限为 0600；也可以用 `--output "/absolute/path/report.json"` 指定新文件。终端只输出路径、状态和计数，正文在检查文件中。已有目标文件不会覆盖，输入音频不会修改。`--task` 可指定本次任务，但当前 Context 仍按 scope 组装，不宣称已具备语义任务检索。

检查文件包括：输入哈希、模型/处理版本、带标签和偏移的转录、结构化理解、Capture、Memory、State、Working Context 和限制说明。处理失败返回非零退出码，并在有可用检查点时保存转录与安全错误码。脚本每次为独立内存试验；跨进程重启的重试和恢复尚未接入此 CLI，重跑会重新调用模型。

## 真实效果验收尚未完成

本轮环境没有配置模型密钥，也未指定试验录音，因此真实 ASR/模型调用数为 0。HTTP 替身通过仅证明本地协议、提交和生命周期，不证明供应商当日账号可用性、实际识别准确率或模型语义质量。

真实样本至少逐条核听：时间偏移是否正确、说话人是否混淆、否定/假设是否被误转成待办、引用是否支持结论、关键约束是否进入 Context。当前逐字引文校验不能替代语义蕴含评估；low confidence 是保守标签，未经概率校准。

阶段 B 仍待实现或验收：跨录音 Event 归并/修订与派生重算、承诺/项目实体整合、身份确认、日期归一化、长音频切块、设备连续流、实际录音效果及云端 PostgreSQL 并发。公开接入还需媒体容量策略、对象存储、完整导出恢复和新旧入口迁移；现有 Web/MCP 和独立 worker 均未切换。

2026-10-04 方案状态补充：上述是实现/验收清单，不等同于全部尚未设计。后续首版的业务分支见 [语义整合与纠错](Personal_Context_Layer_语义整合与纠错规格.md)、[时间解析与长音频](Personal_Context_Layer_时间解析与长音频规格.md)、[完整迁移与入口切换](Personal_Context_Layer_完整迁移与入口切换规格.md)，连续流运行见 [运行合同](Personal_Context_Layer_连续采集与维护运行合同.md)。文档已给出明确默认行为、未知/冲突/失败分支及验收预期；这些新增机制仍未实施，模型效果、容量调参、生产供应商与真实并发分别验证。
