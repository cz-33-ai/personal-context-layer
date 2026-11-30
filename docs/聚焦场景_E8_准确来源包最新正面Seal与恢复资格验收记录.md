# E8 准确来源包最新正面 Seal 与恢复资格验收记录

2026-10-30。先合同后代码：[准确来源包最新正面Seal与恢复资格合同](阶段E8_准确来源包最新正面Seal与恢复资格合同.md)。本轮交付实际来源签发、目标独立两轮请求、持久登记/历史/当前资格和普通恢复检查消费者。不是活动dataset准入、跨账户同人身份/业务角色关联，亦非完整产品或通用latest ledger-seal交付。

## 已接通的实际依赖

独立 portable-origin-package-seal-1 域从实际普通完整导出回执和当前活动 snapshot/basis、完整媒体摘要、来源稳定instance/portabilityId与原账本头重建。准确packageId/digest，无最近选择；回执已撤销/删除/过期、准备包、当前真源变化均不能签发正面资格。签名完整query绑定新challenge、目标owner/dataset/epoch/准确restoreRunId、原来源owner/instance/portabilityId/package/digest，另绑定来源当前dataset/epoch/basis/content/lifecycleRevision/head revision及30秒窗，同事务嵌入原完整负面签名。严格canonical UTF8/base64/深度32/256KiB；根只用显式ORIGINS原公共Ed25519账户绑定，不借包内自签根或名字。

专用机器 POST `/api/portability/origin-package-seal` 只读/签发，采用独立服务端 PORTABILITY_SEAL_ISSUERS 账户与随机环境令牌，实际来源账户须仍verified、当前pcl路由成立；普通会话与OAuth/MCP不会接受该令牌。原全局同源规则不变，Provider带固定来源Origin，不跟随redirect。目标PORTABILITY_SEAL_SOURCES只固定HTTPS准确路径与环境令牌定位，与原ORIGINS绑定；URL/根/凭据不能来自客户端或包。未修改任何实际配置。

本人 POST `/api/v2/portability/register-origin-package-seal` 仅writeEpoch/connectionId/restoreRunId/idempotencyKey。本人事务先核完整当前路由/恢复实际副本/配置/容量，保存不可消费reserved无凭据原命令；随后锁外两次不同新challenge，分别完整验原根/query/来源账本/实际content/嵌入负面签名。经认证的负面观察复用原receive、稳定控制键、最高floor及粘性隔离，不另命名空间；两轮basis/content/ledger/lifecycle/源dataset-epoch/撤销集合一致，时点不倒退且不缩短，第二轮不延长首轮30秒。一次登记整体10秒，亦受原回执和恢复期限，卡住的自定义响应体仍可取消并关闭reader。

最终本人事务重新核实际副本完整内容、准确原行、原公共配置和控制anchor/revision/content/撤销集合/观察时点，完整SQL JSON保留微秒。网络跨越只允许本次准确来源控制行、两条负面命令及自身准备行变化，其余owner数据/历史/路由/用户/会话/OAuth等集合冻结。实际资格写后重核真实会话、取消、路由、控制、配置、实际内容、自身RETURNING整行及最终集合，失败只将本次资格及事务内注入变化整批回滚。原reserved和网络阶段已提交负面观察可以保留，不声称失败后数据库无行。

追加迁移34的包外 pcl_portability_origin_seals 只存原无凭据命令、准确副本定位与两份公共proof/摘要，不复制原文/私钥/环境令牌/Q/活Context。完整128-owner历史含reserved，不裁剪；既有负面命令共享128/控制128容量预检，完整临时帧每表4096行/合计8MiB，任何上限先达到即整体拒绝，不承诺128条必可用。

相同原命令无论reserved或qualified都只历史，不重新请求根或续期；独立 POST origin-package-seal-history 未找到仍可能在途，返回none/false/pending，不拿历史当当前资格。未知保留原命令，只主动history，不重发换key。本轮无新增seal GUI/浏览器命令缓存。

独立 POST origin-package-seal-status 仅writeEpoch/准确restoreRunId，必须从实际恢复副本重建contentBasis并重新验原完整proof/原根/完整query/两轮一致/原最高floor/实际控制/当前配置/恢复生命周期和期限。不能仅信登记receipt；到期、控制推进/隔离、根/URL/令牌配置变化、内容/路由/epoch/删除变化退出。普通 GET restores/<id> 有登记时也接这个当前消费者，仍active:false/lifecycle_pending；不请求网络或自动续期。

固定 source_package_current_only/permission:none/canApply:false/currentTrust:pending/activationAvailable:false。来源根对“这份导出当前仍对应来源内容”的声明不是同人身份、业务角色同意或现实事实独立核实；不安装Memory/Q或让Agent读取隔离副本。资格只在签名的有界窗口及本地最新已接收控制下有效，不能声称远程变化在未回流时瞬时可见。后续活动恢复必须再独立当前来源重核，并同时满足完整账户/人物/角色关联及活动dataset准入，不能直接用该缓存资格放行。

## 反例与中间失败

- 新资格UPDATE之后修改准确控制观察或连接令牌配置，初版两项均错误HTTP200。已用实际写后注入先复现两失败，再补最后准确控制/配置/实际内容重读、整行RETURNING及完整集合守卫；相同断言均拒绝，资格回滚为原reserved，已认证负面观察保留。这是本轮真实产品反例。
- 首轮20项19过1失败为SQL夹具把Capture的JSON正文误当独立text列；改为实际data更新，不改产品规则。
- 扩展38项37过1为验证撤回夹具误期望401；现有assertVerifiedActor应403，保留原权限规则修正断言，真实会话删除与自然到期仍严格401。
- 4文件137项136过1为既有迁移测试硬编码到33；追加明确34名称/摘要和新表为空断言，不改旧迁移或runner。
- 后续4文件140项通过仅中间回归。一次拟最终回归因类型检查发现register分支联合类型可能undefined而中止130，构建退出1；给原历史分支明确失败守卫以收窄，未改测试超时、关闭规则或放宽产品边界。相关aborted-type日志保留。补完整目标HTTP→机器来源HTTP正向链后才冻结最终版本。

## 最终验证

新增53项。真实两份独立PGlite、Ed25519、字节ZIP和程序内verified本人/机器来源HTTP；包括实际双新challenge、同命令四竞争只一次登记/两个请求、原命令历史零网络、128容量/共享容量零网络拒绝、原已撤销/删除/过期/当前真源变化拒绝、根替换粘性隔离、配置/控制/内容/epoch退出、网络阶段无关微秒变化、卡响应体取消、当前读取写后回滚。自然会话期限实际设为clock_timestamp()+50毫秒并真实等100毫秒，证明transaction_valid=true而actually_valid=false，目标HTTP401及资格/会话注入回滚；未模拟Date来冒充数据库到期。

290项代码测试冻结后，threads单worker/无文件并行，单次13文件372项70.53秒全部通过，退出0：

| 文件 | 项数 |
| --- | ---: |
| portable-origin-seals.test.ts（新增） | 53 |
| portable-origin-revocations.test.ts | 48 |
| context-layer-migrations.test.ts | 22 |
| context-layer-portability.test.ts | 25 |
| native-portability-http.test.ts | 18 |
| portable-legacy.test.ts | 22 |
| portable-zip.test.ts | 22 |
| prepared-activation-owner.test.ts | 54 |
| prepared-activation.test.ts | 19 |
| prepared-portability.test.ts | 21 |
| migration-http.test.ts | 20 |
| activation-recovery.test.ts | 35 |
| activation-workbench-client.test.ts | 13 |

无警告lint、生产构建及构建后独立类型全部退出0；最终测试之后代码测试未变，290项冻结末次匹配。没有运行871项业务来源整文件或产品全量；不把140或单项HTTP与372分次相加。最终回归复验原有字节ZIP/删除/隔离和同实例切换，不代表新活动恢复或跨实例格式。

日志 `/tmp/pcl-positive-seal-{related-final2,lint-final2,build-final2,postbuild-type-final2}.log`；准确372名单 `/tmp/pcl-positive-seal-related-final2.json`，范围摘要 `/tmp/pcl-positive-seal-final-summary.json`；最终290项 `/tmp/pcl-positive-seal-final2-frozen-hashes.json`。初轮、after-write-before/after-write-fixed、related3/4、http-chain、aborted-type等均保留，不能充当最终全量。

## 冻结与未交付

新增shared/portable-origin-seals、server/context-layer/portable-origin-seals、server/portable-origin-seal-http三个实现模块及一个测试。既有Portability只增加准确源/隔离副本的内部重建方法，负面模块只导出原配置解析/Signer复用；本人HTTP/全局精确路由与原RestoreInspection元数据、迁移测试按新协议变化。

只追加迁移34；剥离34后旧1–33及runner逐字与原冻结副本一致，原SHA256 `aa84266d877d42cf5d29fade87978ff9c901203f2a6584a41ca50c62544f94a5`。新1–34及runner冻结 `/tmp/pcl-migrations-through34.ts`，SHA256 `b1d4cff1aa02d7154437d1bfc5e0f9be95c3e89e543e3078e066601ca3e2956a`，后续不可改。原始两Memory摘要、State stage-e2-15/包schema最高33不变，资格表不导出或恢复安装。

没有真实浏览器/HTTP客户端、真实HTTPS/独立PG、OAuth客户端、生产共同升级或多账户云端证明；生产来源/接收/导出/恢复/资格/读取写入者需共同升级34，未修改默认关闭的正式切换配置。原受阻服务与4273页未动，不推送部署。完整产品仍未交付。

下一步不要重复本source签发/两轮Provider/持久登记/history/status/普通检查消费者或负面回流/正式切换GUI。优先先合同后准确跨账户人物/角色受信关联与活动恢复消费者（必须独立新来源重核，不能借本包资格启用pending），或受控责任变化/原F修订解除/第二修订的完整实际消费者，不再只造preview或计划。继续保留原PG/GUI限制与用户当前调度状态。

旧epoch或路由已退出时，重复写入口仍可因当前写准入拒绝；应使用独立history定位原命令，不能因此改key重发。独立history不要求原epoch仍是当前写资格。
