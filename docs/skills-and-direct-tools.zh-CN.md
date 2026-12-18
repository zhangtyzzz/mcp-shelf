# MCP Shelf 设计提案 · Skill 分发与工具直通

本文记录基于 alpha 14a1781 的初始设计。实际操作请参考[技能分发](skills.zh-CN.md)和 [CLI](cli.md)。

## 1. 用户如何使用

在「接入 Agent → 新建视角」选择连接后，分别设置工具展示方式与可用 Skill。连接决定可以访问哪个上游，工具审批决定可以调用什么，展示方式决定客户端看到的名字。Skill 单独授权，只提供工作说明与配套文件。

| 视角 | 连接 | 工具展示 | 可读 Skill | 客户端体验 |
| --- | --- | --- | --- | --- |
| 默认主入口 | 全部已启用 | 聚合 | 无 | 仍然只有 list_mcps、search_tool、call_tool |
| research | 一个自带搜索和调用的上游 | 直通 | 一个研究流程 | 客户端直接调用上游的 search_tool 和 call_tool，按需加载研究流程 |
| writing | Exa、Parallel | 聚合 | 一个查证流程 | 通过 Shelf 搜索和调用，Skill 解释如何引用公开来源 |
| handbook | 无 | 聚合 | 一个写作指南 | 无可用上游工具，支持 Skills 的客户端仍能取指南 |

首版让用户新建独立视角试用。沿用 /mcp/:profile、OAuth 与 Bearer，无独立端口。切换已有视角的展示方式前显示工具列表差异及受影响客户端提示。旧客户端可能需要重新连接。禁止根据上游的工具名或客户端品牌自动开启直通。

## 2. 工具直通

### 请求路径

1. 保存时校验 toolMode 为 gateway 或 direct。缺省 gateway。两种模式共用 scope、servers、toolGrants 和 skillIds，切换模式不修改这些字段。保存前预览将展示的工具名、数量、定义总字节数和未批准数量。删除已选连接不会切换为全部连接。
2. 每次请求先完成原有鉴权，从当前配置取得视角。由同一个解析函数生成对外名称到内部工具 ID 的映射。聚合使用原有三个入口。直通仅列出目标连接当前已批准且有效的工具。没有可用工具时返回空列表。部分上游离线时保留其余可用工具。没有可用结果且有已授权的上游离线时给出可重试的发现错误。
3. tools/list 在明确单选一个连接时保留原名，多选或全部连接时使用 `连接ID__工具名`，过长或有歧义时使用带哈希的短名。保留标题、描述、输入输出 schema 和受支持的 annotations。仅返回白名单字段，剔除内部编译器、哈希、鉴权及未支持的执行能力。不得静默改写 schema。保持现有单项大小限制，按名称稳定排序，按字节分页，单工具不可拆。游标绑定视角和目录版本，过期要求重列。
4. tools/call 先按模式路由。例：research 收到 call_tool({id:"x"}) 时，若该名称在直通映射中，将完整参数交给 research-upstream/call_tool；不能先套 Shelf 的 meta schema。拒绝未列出的名称、伪造前缀及旧路由。下发前重新校验权限和定义，复用 Catalog.call → executeTool 的 Ajv、并发、取消、超时与脱敏日志。禁止用 testCall 代替。普通结果、结构化结果与 isError 原样保留。
5. 旧协议的异步请求沿用 Tasks，持有内部目标和视角隔离信息。执行前再次验权，撤权后不再向客户端披露结果。直通使用独立且精简的说明，去掉 Shelf 的搜索引导，不自动注入上游 instructions。更新 fingerprint，包含模式、可见名称、定义哈希、可用状态；仅为受影响的旧版订阅触发 tools/list_changed。
6. 首版只直通工具。上游 prompts、任意 resources、OAuth 凭据、客户端请求头和服务端发起的交互不随之透传。若上游只提供会话相关的动态工具集合，需先验证其能否跨 Shelf 请求使用。

**审批边界**。批准一个具备二次分发能力的 call_tool 等同于开放该上游账号可通过它执行的操作。Shelf 只理解外层协议，无法推断嵌套参数中的授权规则。审批界面明确提示这个范围，推荐上游使用最小权限账号。聚合模式也存在同一边界。对委派调用默认不记录参数正文。后续如支持混合模式，须显式分配稳定别名并解决冲突，不能合并后按顺序覆盖同名工具。

## 3. Skill 从哪里来

### 首版从只读目录发布

- 管理员在进程启动时配置一个明确的只读根目录。此环境通过 Skills Manager CLI 确认可发布的中央库条目，直接读取选定目录，不安装、不部署、不复制。远程 Docker 使用只读挂载。禁止经 REST 指定主机任意路径，不自动发布整个库或 Agent 私有目录。
- 选定一个目录后解析根 SKILL.md 的 YAML frontmatter。使用安全模式、禁用任意类型和别名展开，验证 name、description 与目录名，保留其余合法字段。仅支持静态清单。展示所有文件、大小、类型和摘要，列出被拒文件及原因。拒绝隐藏文件、密钥材料、软链接、非常规文件、路径穿越和编码歧义。发现不安全文件阻止整包发布，避免悄悄删掉依赖。
- 首版上限每包 512 文件、16 MiB。脚本可以作为经审阅的静态文件分发，界面显著标注，Shelf 不运行它们。审批只对完整清单有效，任何增删、修改或源身份变化立即冻结。用户在界面审阅差异后重新批准，视角未选择的包不可见。未批准内容不进入提示词。
- 每个视角只勾选明确的 Skill。主入口、旧视角和新建视角默认均为空。即使勾选所有连接也不自动增加 Skill。Skill 中写到的工具仍按当前视角独立验权。展示依赖建议和缺失工具，禁止自动授权。聚合与直通对工具的称呼可能不同，在发布预览中分别测试；禁止悄悄修改 SKILL.md。

### 第二阶段聚合远端 Skill

支持声明 Skills 扩展的上游。复用现有连接与 OAuth，从 skills/list 分页获取完整条目，也允许管理员对指定连接用 skills/get 按 URI 查找。只接受有静态清单的条目，dynamic 显示为暂不支持。列表、连接和批准均不预抓正文。真正请求时只向原始连接发 resources/read，不对上游提供的 URL 发任意 HTTP 请求。若源连接被禁用、重配、移出视角或失去认证则立即停止分发。

内部标识使用稳定来源身份 + 原始 Skill URI。下游使用 skill://<source-key>/<name>/SKILL.md，配套文件位于同一目录。source-key 为仅由安全字符组成的稳定、不透明标识，包含来源和原 URI 的区分信息。重写清单 URI 并维护反向映射，不改正文和 frontmatter。只支持相对引用可用的包，跨包绝对引用需显式独立授权。不同来源同名可共存，界面标注来源。客户端若按名称去重则提示分配至不同视角。

## 4. 协议与兼容性

以 [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) 和 [Skills 扩展](https://modelcontextprotocol.io/extensions/skills/overview) 为准。仓库锁定的 SDK 1.32.2 最高支持 2025-11-25。先在独立测试夹具里验证新版 SDK 的能力；若覆盖不全，用独立协议适配器封装缺口。不得只改版本常量。

| 客户端 | 处理方式 |
| --- | --- |
| 原有客户端 | 保留 initialize、现有工具与任务、GET 事件流和 stdio 桥。直通先走 profile HTTP。 |
| 现代 HTTP 客户端 | 在同一鉴权后的 POST 路由按协议元数据分派。校验版本、客户端能力、客户端信息及适用的 Mcp-Method / Mcp-Name 等头和正文一致性。按规范返回版本错误，绝不把失败写请求降级重放。 |
| 支持 Skills 的现代客户端 | server/discover 声明 resources 和 extensions 下的 io.modelcontextprotocol/skills。返回完整清单，按需读文件。 |
| 仅支持工具的客户端 | 首版仍可用工具；不假定支持 Skill。若后续需要，另设显式兼容入口，避免默认增加元工具或与直通原名冲突。 |

现代响应使用 resultType。可缓存结果包含 ttlMs 与 cacheScope，视角相关数据使用 private，首版 ttlMs=0，HTTP no-store。现代路径不声明未实现的 Tasks、subscriptions 或 directoryRead。新版能力与旧版初始化隔离。正式开放前覆盖现代工具调用、资源方法、认证与错误语义，避免只实现一条成功路径。

| 方法 | 行为 |
| --- | --- |
| skills/list | 仅可见条目。每项含入口 URI、全部 frontmatter、完整 resources 清单，每文件含 URI、sha256: 前缀摘要和原始字节数。分页不拆包。 |
| skills/get | 以入口 URI 直接查找并重新验权，不依赖之前列举过。与列表共用条目构造器。 |
| resources/list、resources/templates/list | 提供已授权的入口资源和空模板列表，避免列出无关本机文件。 |
| resources/read | 从已批准清单精确匹配 URI。打开文件时验证路径与文件类型，读取同一文件句柄并校验原始字节数和摘要，正文额外核验 frontmatter。文本按原字节 UTF-8 返回，二进制使用 blob。未知与越权统一返回无效参数。 |

访问顺序为鉴权 → 当前视角 → 来源和清单审批 → 精确文件映射 → 字节校验 → 返回。拒绝双重编码、绝对路径、跨目录链接、文件替换竞态、重复 URI 和摘要不符。传输中发生权限变更时返回前复查。缓存按来源、版本及权限隔离。撤销只阻止后续读取，客户端已保存的内容无法收回。

## 5. 实现与运维

- src/config.mjs 新增 profile.toolMode、profile.skillIds 和顶层 skillSources、skillApprovals。旧配置按 gateway、空数组迁移，视角更新保留未提交字段。审批摘要覆盖来源、完整 frontmatter 和按 URI 排序的清单。仅在原子 0600 JSON 保存配置、审批与引用，正文留在源端。导出剔除本机路径、正文、凭据和授权材料，换机恢复需要重新绑定与审批。
- src/catalog.mjs 负责工具可见性、名称映射、定义与调用。src/skills.mjs 负责来源、清单、审批和读取。src/server.mjs 复用现有鉴权，分离现代与旧版协议适配层。管理接口复用现有 CSRF、远程密码与限速。日志只记视角、条目 ID、结果、字节数和耗时，不记录正文或秘密。
- UI 在「接入 Agent」提供模式选择、工具预览、Skill 选择和连接测试。独立 Skills 页提供来源、待审核、已发布、变更冻结、撤销。显示被影响视角并支持按视角预览。中英文同步，不增加内联样式。
- CLI 拟扩展 profile add/update 的 --tool-mode、--skill 与清空选项。新增 skill list、inspect、refresh、approve、revoke。修改均走管理 REST，批准携带刚审阅的摘要，版本变化返回冲突。更新命令表后重新生成 docs/cli.md。
- 运维开关分别控制现代协议与 Skill 来源。关闭分发即停止发现及读取。直通异常时可撤销视角，显式改回 gateway 前显示变化。不可自动回退到权限更宽的配置。保留现有 serverReminder 和 search_tool 预算。

## 6. 交付与验收顺序

1. **工具直通**。先用有同名 search_tool、call_tool 的离线假上游验证，原名原参数一次调用到达，定义更新保留授权，未批工具和越权调用均被拒绝。覆盖视角 CRUD、刷新、撤权、并发取消、任务、分页、UI、CLI 与导入导出。原有客户端仍只看到三个工具。
2. **现代协议兼容**。独立测 server/discover、请求头、错误、缓存、工具和资源，覆盖有无版本信息、冲突、OAuth、隔离与旧客户端回归。用独立现代客户端完成互操作测试后再启用。
3. **本地 Skill 分发**。管理员选取一个无敏感信息的包，测试空视角不可见、授权后可列举、按 URI 单独获取、按需读取引用、篡改冻结和撤销。用支持该扩展的真实宿主确认能发现并加载。把「协议通过」和「客户端自动采用」分别记录。
4. **远端聚合与组合验证**。同名不同源、仅 URI 可查、超大清单、摘要不符、断连和凭据变更均有回归用例。组合场景中，Skill 引导模型调用直通搜索与执行工具，移除工具审批后调用失败，移除 Skill 后已批工具不受影响。

每步独立提交到 alpha 的功能分支，运行 npm test、npm run test:ui、node test/codex.mjs --roundtrip、node test/grok.mjs、npm pack --dry-run。线上服务仅用于可选冒烟测试，CI 使用本地夹具。

参考 [版本兼容规则](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)、[Resources](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)、[Agent Skills 格式](https://agentskills.io/specification)。

## 7. 本地可行性验证

在 14a1781 上启动两个临时 Shelf。内层启用 demo，外层以 HTTP 连接内层，仅批准 inner/search_tool 和 inner/call_tool。使用 SDK 内存传输搭建临时直通处理器，通过 Catalog.scoped 和 isUsable 枚举，使用 Catalog.call 路由到内层。该实验未修改线上服务或产品代码。

| 验证 | 结果 |
| --- | --- |
| 列出工具 | 仅 search_tool 和 call_tool |
| 搜索 add | 找到 demo/add |
| 调用 call_tool，传入 demo/add 和 2、3 | 返回 sum=5，无需在客户端再包装一次 |
| 调用未批准的 list_mcps | 拒绝 |
| 从 research 移除 inner 后用原客户端再次调用 | 拒绝 |

这验证了现有调用层可以复用。实验当时尚未接入 HTTP 模式分派、UI、配置持久化、新版 MCP 与 Skill 分发。撤权测试要用 profile update research --remove-server inner，单独使用 --selected 会保留已有选择。
