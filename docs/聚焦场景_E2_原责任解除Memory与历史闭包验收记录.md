# E2 原责任解除唯一Memory与历史闭包验收

2026-10-14。合同：[原责任解除Memory与历史闭包](阶段E2_原责任解除Memory与历史闭包合同.md)，沿[精确证据与效果](阶段E2_原责任解除证据与效果合同.md)。本轮确实实施内部原子解除效果，不开放本人consume-release HTTP/GUI或独立外层消费者。

固定other来源解除Event恰好一个business_release_source和一个standard_source，源声明condition_satisfied时点/完整锚点/有权releasePrincipal与独立标准declarer分别绑定，不复制业务/标准原文、条件正文或名字。原F同ID升一版本status=released，全部原subject/value/dueAt/terms/原责任member/refers_to/完整组依赖/轮次/标准/来源/置信完整保留，仅新增准确release沿革和Event依赖。旧F版本不改写。不是done/cancelled，不确认新责任接受或事项完成。首版原责任须准确单个人物/本轮/标准且非组归属未决，不释放已生成的另一接受义务F。

最终内部writer检查原F/member/当前依赖与两原始材料/三持久控制/floor，保存Event/新F版本/两次publish/幂等/旧读退出一次事务；写后首次两Evidence窗口再查，失败整批回滚。自身提交正常退休Source/Q，已写支撑另受首次短窗/准确对象/来源控制/指定原文删除约束。重复准确原F版本/member/有效时间只history_locator_only，不请求源/续期/第二Event。该内部writer仍要求外层可信消费者独立两轮认证/当前Context/epoch/会话/route/取消及插入后10秒总期限栅栏，本切片不证明公开解除消费者。

受控历史原F边只在准确released后继、原payload/来源/依赖完全保留及固定paired解除Event匹配时启用；version键循环检测保留32深度/512节点上限。解除Event、原标准声明Event和既有接受另一主体的Event/新F依赖能追溯精确原版本，不让自身修订造成失效自环，也不将一般历史快照变当前信任。原依赖更正仍退出；不同新义务不被原义务解除自动取消/续期。

State stage-e2-11不把released放open_loops；当前支撑缺口明确为历史解除曾登记、非完成、不重新开放旧义务。Context完整两原签名正文及historical_obligation_origin_not_current原F，历史版本不列current selectedRefs，不可据此写旧目标；不足预算整批不输出。acceptance.originalObligation明确仅说明接受登记当时状态，当前原义务看最新F/解除沿革/支撑缺口。普通Memory/日期/责任/完成路径不能创建、剥离或修改released。

schema30只在实际解除Evidence/released特征启用，旧29/28/27/26/25按原特征严格保留。格式核验完整paired两原始签名及锚点/旧责任/条款/member/原标准/满足和有效时点、固定解除Event及精确同对象后继payload和依赖；重算包hash仍不能改成done、替换条款/原版本置信或来源时点。指定业务/标准原文删除后无原文released沿革可导出，当前支撑退出，旧包及隔离副本原文失效；恢复一律lifecycle_pending，不安装源根配置/包外控制/floor/Q/消费当前资格或重绑原签名owner。原历史状态不会因来源退出自动恢复open。

## 验证

新增15项，聚焦17.07秒全部通过；最终59文件1454项223.50秒全量通过。类型、无警告lint、生产构建及构建后独立类型通过。新增验证实际一Event/同ID新released版本和完整旧版本、原材料不变、无自环current依赖、已有另一主体接受义务完整保留、旧Context staleness、普通/只读写入拒绝、期限/撤销/原成员变化退出不复活、两原文与历史原F必要预算、业务/标准分别删除、schema30实际ZIPpending及严格旧格式/条款/时间/旧版本篡改拒绝。保存后窗口失败对objects/versions/journal/idempotency/两来源/两floor逐项整批回滚。

专用新空白PostgreSQL15库/tmp/pcl-release-memory-pg.MGaJ9v，无密码Unix socket peer/禁TCP，已自动停止；证明/tmp/pcl-release-memory-postgres-proof.json，脚本/tmp/pcl-release-memory-postgres-demo.mts。旧来源先同scope退休，虚拟+40000ms跨旧接纳和根窗，新进程两类mock根两轮认证及当前F/Context前后核对后调用内部writer。四竞争一committed、两handover_source_unavailable、一future_field_conflict；后续明确重复只同一历史、首份引用期限不变。插入两对象后release_write_late故障整批回滚；原F旧完整payload保留、最新status released，旧两来源/floor逐项不变。标准撤销后current依赖退出、更高有效回声新进程拒绝，原F仍released。80704字节schema30 ZIP隔离pending、包外持久控制不安装。

初次5项聚焦失败来自测试误用getState接口名、Context多传不存在freshness字段、普通受控写入实际400而非409；修正测试接口/断言后通过，没有压制产品错误或放宽规则。一个MemoryRef未用导入lint警告已移除；最终lint零警告。纯解除schema拆release-evidence-schema以保持Memory初始化无循环，不改变既有原始协议。

无新DDL，迁移1–28与/tmp/pcl-migrations-through28.ts逐字一致；原始Memory两文SHA256仍1dd94285db18b95f1fb70eded9269089c673c5a8e0848d2979f85d79a3c5aee7、e55002f578832268b0710393f19e35a99b3cd6f9a8a1f23b2e961a1ce40dc077。日志/tmp/pcl-release-memory-focused-final.log、full.log、type-final.log、lint-final.log、build.log、postbuild-type.log均同pcl-release-memory前缀。原始Memory文档与旧F历史版本保持，合成F的最新版本按明确内部命令变released。

HTTPS transport仍mock、真实外部/模型0；无本轮本人解除HTTP/Next GUI/实际OAuth Agent/真实第三方解除/生产写入者升级/受信活动恢复/云端。80704字节包及内部PG签名只证明机制，不证明源身份真实性或正式启用。下一步完整明确解除消费者及有限本人HTTP、插入后会话/Context/epoch/取消/route/10秒总期限最终栅栏，随后准确原文工作台、两获准Agent旧读退出/新版续接，再既有效果独立当前支撑/专门更正与E8受信恢复及真实多账户云端。
