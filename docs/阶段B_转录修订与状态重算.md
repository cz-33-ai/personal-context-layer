# 阶段 B：转录修订与状态重算

日期：2026-10-03；实施更新：2026-10-10。状态：E1 内部服务已实现并通过合成验收。前序：[音频理解管道](阶段B_音频理解与验收.md)。

2026-10-10：用户授权按 E0 → E1 实施聚焦场景。正文合同为本次实现基线；结果见 [验收记录](聚焦场景_E1_验收记录.md)。

## 本轮合同

更正是整份录音解释的新版本。接收 `baseRevision + segments + idempotencyKey`，只允许本人管理入口；不允许模型或外部只读 Agent 修改。已存在转录后才能修订，音频文件、scope、录音起点保持原值。文本核对不代表用户确认其中事实或说话人身份。

1. 音频 `revision` 从 1 开始。更正事务检查版本、保存历史、切到新转录、清除当前理解指针、撤销旧租约、重置该版本重试计数，并推进 Memory 序号与 outbox。同样正文不制造新版本；同一幂等键重试返回原回执，不回滚较新版本。
2. 每版使用独立 Capture 集合和 streamId。允许增段、删段和重排；更正前后没有人为伪造的一一对应 Event ID。旧转录、Event、推断与原句保留供历史读取。
3. 来源链校验音频当前版本。更正一提交，旧 Capture 不能再支持当前 Memory，直接拿旧 Capture 创建新 Event 也拒绝。音频管理的 Capture 必须通过整份转录修订，不允许绕开管道单独编辑。
4. 旧音频生成的对象标为 superseded，留在 Memory 历史但不再进入 State。重新理解期间 State/Context 明确报告正在重算或失败的缺口；新版本成功后移除该缺口。其他依赖旧来源的独立对象仍需重新核验，不自动声称全部重建。
5. 新版无需再次 ASR，直接理解校正版。检查点、最终提交、异常回写和返回都绑定 revision + lease token；旧任务的成功或失败都不能改新版本。
6. 本人提交空 segments 代表撤回该版转录，状态为 withdrawn，旧推断失效，不调用模型。它不表示现实中没有事项。E1 为保持当前内部接口，Provider 空 ASR 暂保留现有失败语义；E4 正式 worker 按 [运行合同 R07](Personal_Context_Layer_连续采集与维护运行合同.md) 区分无可用语音、合法零产物与损坏响应，不能一概盲重试。
7. 删除录音遍历所有版本的 Capture，清除所有原句/派生历史、转录/理解历史和媒体；历史读取仍按当前 owner/scope 鉴权。

## 存储与接口

- 第 4 号迁移新增 `pcl_audio.revision`、`transcript_origin` 和 withdrawn 状态，保留前 3 号迁移内容。
- `pcl_audio_versions`：每版 transcript、origin、understanding、capture_ids、memory_ids、处理/模型版本和 recorded_at；正文在该版本处理完成后保持，后续修订追加版本。
- `pcl_audio_capture_links`：owner + audio_id + audio_revision + capture_id + capture_revision + segment_index。
- `pcl_audio_memory_links`：owner + audio_id + audio_revision + memory_id，标识本次理解生成的对象；generation 被替代时仅退出当前视图。
- `pcl_audio_edits`：owner + key_hash + input_hash + audio_id + revision + memory_sequence + changed，保留幂等回执，不保存重复正文。
- 迁移回填既有第 1 版转录与关联。关联到历史版本的外键禁止直接删除父音频后把旧来源降格成普通有效来源；通过服务删除或删除账户时，关联随来源清除。
- `AudioService.reviseTranscript(actor, id, {baseRevision, segments, idempotencyKey})` 返回 `{audioId, revision, memorySequence, changed, duplicate}`；`history(actor,id)` 返回按 revision 排序的版本快照。
- `AudioJob` 增加 revision、transcriptOrigin；`CaptureRecord` 可附 audio origin（音频 ID、版本、是否 current）；`MemoryRecord.superseded` 区分被替代的历史与尚未修复的依赖。

当前仍是内部服务与隔离演示。真实模型、公开 Web/MCP、跨录音实体归并和完整媒体导出恢复分别验收。本轮没有新增对外模型接口，沿用此前核验过的 Provider。

## 验证记录

已新增第 4 号迁移、修订/历史接口、generation 绑定和 superseded/withdrawn 语义。修订只排队，当前由内部 `process` 执行重新理解，尚未接入持续维护 worker。历史的处理状态表示该版本最后保存的截面，不表示旧版本仍有有效任务租约。

新增 17 项纠错测试和 1 项真实形状的 v3 数据升级测试；全项目检查与演示结果见验收记录。合成验收不代表真实 ASR、外部 Agent 配对、身份确认或日期归一化通过。
