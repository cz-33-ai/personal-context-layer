# E2 标准SourceEvidence引用核验内核验收

2026-10-14。按《标准SourceEvidence引用核验内核合同》交付服务器内部独立原始引用与最终持久栅栏，接入历史业务材料qualify的标准来源分支。本轮没有安装标准Memory Evidence、解除原责任或新增公开入口。

## 结果与实际边界

新增 `src/server/context-layer/standard-evidence.ts`，严格standard_source/declare_original_release_standard引用与业务接手Evidence分开。绑定唯一sourceId、原字节/payload摘要、issuer/key、准确F/member/完整条款与原责任摘要/有效时间、声明角色、标准版本、分别的声明主体和解除主体、解除/完成标准摘要，以及精确控制key/anchor/version/语义摘要与本次窗口。不复制标准全文或根签名，不将声明标准当作条件已满足、接手、解除成立或完成。

历史原材料从唯一完整UTF8根响应/原签名重新验签核对全部query/data/challenge/domain/anchor/三摘要，不使用snapshot重建原文。旧Root短窗只作历史验签，新的明确核验窗口最多30秒且不超过标准业务expiresAt。标准仍retired或超过旧10秒接纳期限时，未删除本机完整正文可在独立当前根认证后核验；旧来源/floor/字节/期限不延期或复活。同版刷新不延长已有引用validUntil。

标准来源当前栅栏检查准确活动owner/dataset、标准行scope/issuer/稳定replay key与原签名一致、本机floor的sourceId/语义摘要/完整query-control绑定hash、最高包外控制anchor/version/digest/未撤销未隔离、新鲜snapshot与checked_at严格相同及完整时间窗口。删除、缺floor、错dataset、错owner/组范围、错误key/主体/版本/条款、失效快照明确拒绝。

修复此前标准资格分支只取data/standard_key但没有核对来源行scope/issuer/standard_key与原签名一致的缺口。现在即使完整原签名正文和floor尚有效，列信息不一致也不登记Q；恢复该准确列信息并重新完整认证才可进入原有无许可资格流程。保留当前F/所有来源/Context/epoch/本人会话/两轮业务与标准根认证和10秒总期限最终事务，不把这个内核的布尔结果当写许可。

没有增加持久字段、Source/Q/Memory正文或新许可token。Q格式仍handover-current-qualification-1/permission:none/canApply:false/atomicCommitImplemented:false；引用只在现行独立资格验证事务内部使用。Memory SourceEvidence仍只接收已交付的业务kind，标准kind不能注入旧Memory/schema28。本切片没有声称标准Evidence已安装、当前支撑已刷新、原责任已解除或恢复包可启用。

## 验证

新增9项原始引用核验/持久窗口测试及1项完整业务资格集成测试。覆盖原始UTF8空白/emoji逐字节保留、原签名域/篡改/无效UTF8、两主体混淆、准确F/member/key/条款/标准/三摘要/anchor/版本、更改scope与owner、退役历史及旧窗之后独立当前核验、旧行保持、过期/未来窗口/同版刷新不续期、删除/缺floor/错dataset/隔离恢复不安装、控制撤销/隔离/字段及快照时间不一致。完整业务集成在scope/issuer/稳定键分别错配时拒绝Q且原Memory/floor不变，纠正后仍只登记无许可资格。

相关2文件107项81.91秒通过；最终冻结代码59文件1402项188.45秒通过。类型、无警告lint、生产构建与构建后单独类型均通过。首次测试1项错误为Buffer与Uint8Array类型断言，改为相同字节数组后完整重跑；移除未用standardReplayKey导入，未压制失败或安全规则。

新空白PostgreSQL15 peer库 `/tmp/pcl-standard-evidence-pg.NbFWg6`，无密码、禁TCP。在虚拟+40000ms跨旧接纳/旧根窗口后，新进程分别拒绝3种来源列错配；四竞争完整根核验至少一次登记，初次1次最新性保守拒绝后明确重核幂等成功。插入后故障回滚、旧来源/标准正文和floor逐项不变、资格ID/首份期限重复不变、标准撤销退役、另一个新进程有效回声拒绝通过。同批67342字节实际ZIP隔离恢复lifecycle_pending，不安装Q/控制/floor/信任，原Memory不变。

证明 `/tmp/pcl-standard-evidence-postgres-proof.json`；本轮临时脚本 `/tmp/pcl-standard-evidence-postgres-demo.mts` 从已有资格多进程脚本构造并加入3种新列错配，不覆盖旧证明。第一次临时.ts在/tmp被按CJS处理导致顶层await错误，库 `/tmp/pcl-standard-evidence-pg.WfdXus` 自动停库；明确.mts后在另一全新库重跑完成。两库均已停止。没有读取或绕过旧被拒测试库密码。

源HTTPS为mock；真实外部/模型调用0，无本轮Next GUI、外部OAuth Agent、新活动恢复或生产升级证明。前轮工作台TLS/Agent证据仍属于前轮，不冒充本轮标准引用安装/解除验收。无新DDL，迁移1–28与 `/tmp/pcl-migrations-through28.ts` 完全相同，schema28/无Evidence27/26/25及State stage-e2-9保持；原始Memory两文档SHA256保持。

## 下一个依赖

标准引用核验内核已可供独立标准Evidence消费者调用。下一步必须冻结并实际接入唯一Memory的受控标准来源Evidence、完整原文解释/导出/删除及历史退出闭包，才可交付真正解除的独立命令/条件锚点/归因/有效时间/幂等与旧读退出。不能只靠Qmetadata或本内核匹配结果解除；原义务完整保留。既有效果独立新支撑资格/专门字段更正和隔离跨owner受信恢复/E8继续独立推进。
