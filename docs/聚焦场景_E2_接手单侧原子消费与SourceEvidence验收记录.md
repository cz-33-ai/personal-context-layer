# E2 接手单侧原子消费与 Source Evidence 验收

2026-10-14。按[合同](阶段E2_接手单侧原子消费与SourceEvidence合同.md)完成同账户活动dataset的 accept_new_obligation 内核、有限本人HTTP、准确来源依赖、删除与完整包闭包。本轮首次写入受信来源归因的独立新F和来源声明Event；原F及原责任完整payload保持开放，不自动解除、完成、same_as、self或组代表承诺。

本人POST `/api/v2/workspace/business-sources/<id>/consume-acceptance` 严格接收 `{input,effect:"accept_new_obligation",idempotencyKey}`。不接受资格ID、核验结果、许可、上传原文或公钥。已验证会话、邮箱、当前scope/Context/epoch，网络锁外独立两轮business根认证；最终原始双摘要/本机floor/完整F与人物/不同主体决定/条款/持久两控制栅栏，写入后再查会话、期限与取消。旧历史材料可独立重核，但旧接纳初始期限和原始正文、旧source/replay状态不延期或复活。

`SourceEvidenceRef` 独立于Capture EvidenceRef。Event的sourceRefs为空，只引用准确唯一原始业务来源和原字节/payload双摘要、issuer/principal、接受与有效时点、原F/member/精确different_from、完整条款/原责任摘要和两控制。事件受控正文不抄原文、姓名或来源ID；没有伪造Capture。新F直接依赖Event、原F及准确人物/不同主体，并保留明确acceptance沿革。条款继承原轮次/交付物/标准/日期/强度，新责任归因为other；变更权威/完成证据仍unresolved，原责任basis及本人接手/外部要求报告留在原F。普通Memory不能添加、剥离或改写这两类受控记录，后续字段更正须专门渠道。

owner级消费账本仅存receipt/命令hash与Memory定位，每owner最多4096历史记录。同命令重复只回history_locator_only，不请求源、续期或生成另一F；不同命令重复同receipt拒绝。两个Memory对象、journal/任务读取失效及幂等定位同事务保存，插入后会话失败整批回滚。消费自身publish正常退休同scope一次性来源和qualification；Source Evidence支撑独立于这些退休标签。当前支撑仅在首次根认证保守30秒以内窗口可用，不自动刷新，窗口结束/源控制变化/撤销/隔离/原对象更正/指定原材料删除退出当前解释，历史承接仍在，不断言现实承诺取消或复活原关系。

State为stage-e2-9，当前新F条目携带准确承接沿革；支撑退出明确提示历史曾登记、当前支撑缺口和原义务未解除。Context必要闭包计入完整原签名正文与精确Source Evidence，整体容量不足时不输出该正文；读取有效期受首次来源窗口限制，旧Context在消费或撤销后退出。历史GET不会刷新控制或安装当前资格。

有受控Evidence的完整包schema28，严格校验原材料、双摘要/签名、准确历史F条款/原责任/member/不同决定及新F完整继承条件；仅ID存在、错摘要/条款/人物、旧25/26/27信封携带新字段拒绝。指定材料删除保留最小business_source墓碑与owner防重放，删除原文、旧包及隔离副本退出；无原文历史引用仍可完整导出。隔离恢复一律lifecycle_pending，不安装消费账本/floor/控制/当前资格；无Evidence继续schema27/26/25。原签名owner不重绑。

最终验证：

- 57文件1383项全量通过，174.60秒；新增13项，相关2文件113项通过。类型、无警告lint、生产构建和构建后独立类型均通过。日志 `/tmp/pcl-accept-{full-test,related-final,typecheck-final,lint-final,build,postbuild-typecheck}.log`。
- 程序内本人会话HTTP401、资格ID额外字段400、解除effect400、准确消费/重复200；来源语义未决、未来时点、当前不同主体缺口拒绝。原F/原材料保持、旧读取stale、新来源全文容量边界、禁止普通写入、重复/并发、插入后回滚、源撤销/过期、指定删除和schema28 ZIP历史恢复通过。
- 新空白PostgreSQL15，Unix socket peer、无密码、禁TCP；脚本 `scripts/handover-acceptance-postgres-demo.ts`，库 `/tmp/pcl-acceptance-pg.uBOaBA` 已停止。先同scope提交令旧接纳退休，再虚拟时钟+40000ms跨过旧接纳/旧根窗口（政策期限未改），独立新进程重核。四竞争一committed、三rejected（输家须重读/重复定位），随后三个新进程均already_committed；没有第二义务。故障插入后回滚、原始来源/floor逐项不变、原义务完整保留、撤销2后新进程有效3回声拒绝通过。
- 同批71323字节schema28 ZIP隔离恢复lifecycle_pending；恢复前后owner消费账本仍只有原来1条，包未携带或安装账本。证明 `/tmp/pcl-handover-acceptance-postgres-proof.json` 的旧字段installedConsumptionCount=1表示恢复后保留的原行数，不表示本次安装；脚本已改为明确的consumptionLedgerCountUnchangedByRestore命名。
- 仅追加迁移28（Source Evidence列及最小消费定位表）。迁移1–27逐字前缀一致，`/tmp/pcl-migrations-through28.ts`为后续基线；原始两Memory文档SHA256保持原值。

早期问题均已修复并最终全量重跑：迁移后默认空列的旧断言需验证旧字段不变且新增列为空；不同主体比对误将EntityRef的type参与普通MemoryRef hash，改为精确objectId/revision；archive28空标准表counts与旧包默认列补齐；撤销Provider会明确拒绝撤销响应，测试先接受该拒绝再核验持久退出。独立PG初次消费安全拒绝source_evidence_unavailable，定位到最终写入遗漏统一核验时钟，补齐同一now后全新空库重跑，未放宽期限/角色/身份规则。早期拒绝不算成功。

真实限制：HTTPS仍mock，真实外部调用和模型增量均0。没有本轮Next GUI、外部OAuth Agent、真实第三方接手、生产全体写入者升级或云端证明。当前来源控制必须与唯一原材料保存控制精确一致；来源角色版本已变但未保留新版完整根来源时拒绝消费，不用snapshot补造可导出新Evidence。实际原责任解除、标准Source Evidence消费、既有效果的新当前支撑资格、隔离/跨账户受信资格、活动恢复、正式启用均未交付。本人工作台及这些门槛继续后续；registered/stored/观察/本人报告仍不能当写许可，permission:none/canApply:false结果不提供可复用执行许可。
