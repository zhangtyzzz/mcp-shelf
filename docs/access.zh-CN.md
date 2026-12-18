# 权限视角与工具授权

[English](access.md) · [CLI](cli.md) · [技能分发](skills.zh-CN.md)

为不同使用者分配独立的视角地址和凭据。主入口可调用全部全局已授权工具，不分发技能。视角不能启用被停用的连接，也不能跳过全局授权。

## 切换工具展示方式

在「接入 Agent」里切换工具展示方式，或运行 `mcp-shelf profile update reader --tool-mode direct`，用 `--tool-mode gateway` 切回聚合。连接范围、工具权限、技能、地址和凭据都保持不变。切换后请重新连接客户端以刷新工具列表。

聚合模式提供 `list_mcps`、`search_tool` 和 `call_tool`。直通模式直接列出授权工具。明确单选一个连接时保留原名，多选或选择全部时使用 `parallel__web_search` 这样的名称。个别上游掉线不会改变其他工具的名称。过长或分隔符有歧义的名称会缩短并带上哈希，实际名称以预览或 `tools/list` 为准。授权仍按原名配置。未选任何连接时不开放工具。

## 查看工具定义变更

聚合和直通都按连接和工具名保留授权。新工具名默认不开放。更换连接地址、启动命令或认证配置仍会重置授权。调用时按最新参数结构校验。即使名称和定义不变，上游的实际行为也可能变化，请只授权可信的上游。

在**工具目录**点击变更数量筛选工具，点击**查看变更**对比标题、描述、输入参数、返回结构和行为标记。**标为已读**会为所有管理员更新对比起点，权限保持不变。**全部标为已读**处理所有匹配的变更，包括超出页面展示上限的结果。搜索和连接筛选会限定操作范围，期间再次更新的工具仍保留未读提示。CLI 对应命令为 `tool list --state changed`、`tool get <tool_id>` 和 `tool mark-read <tool_id>`。批量操作使用 `tool mark-read --all`，可加 `--server ID` 限定连接。

每个已授权工具保存一份加密快照，单份定义上限 128,000 字节，加密快照总上限 8 MiB。快照不进入备份或 MCP 响应。旧版和恢复的备份只保留摘要，缺少历史内容时界面会明确提示。一次最多展示 80 处差异。

## 按连接设置规则

在**接入 Agent**中编辑视角，选择连接，展开**工具权限**中的对应行。可筛选工具名后批量勾选。即使勾选全部可用项，保存的仍是固定名单。

| 规则 | toolGrants 存储形式 | 今后新授权的工具 |
| --- | --- | --- |
| 继承全局授权 | 不含该连接的键 | 自动纳入 |
| 仅选中的工具 | 原始工具名数组 | 仅纳入名单中的工具 |
| 禁用全部工具 | 空数组 | 全部排除 |

移除连接或工具暂不可用时，保留原有限制。规则按连接 ID 与工具名生效。如果复用连接 ID，请先核对相关视角，再进行全局审批。

启动本地演示并在工具目录授权 demo/echo 和 demo/add 后，可尝试以下命令。

```sh
mcp-shelf profile add reader --server demo --only-tool demo/echo
mcp-shelf profile add calculator --server demo --tool-mode direct --only-tool demo/add
mcp-shelf profile access reader --json
mcp-shelf profile update reader --no-tools demo
mcp-shelf profile update reader --inherit-tools demo
```

重复传入 --only-tool 可替换指定连接的名单，其他连接规则保持不变。--all 会纳入未来启用的连接。需要严格限制时请选择固定连接和工具。技能始终单独分配。允许来源连接但禁用其全部工具，仍能提供该连接上单独授权的技能。

权限报告按当前目录解释规则，不发起上游请求。实际可用性请通过刷新连接或检查技能确认。若批准的工具本身能调用其他工具，内部权限由上游账号决定。

## 管理接口和维护约定

POST /api/profiles 创建视角。PUT /api/profiles/&lt;id&gt; 保留未传字段，传入 toolGrants 则整体替换该映射。将编辑前的 scope、servers、toolMode、toolGrants 和 skillIds 放入 expectedAccess，可检查并发修改。遇到 HTTP 409 应重新加载后核对。GET /api/profiles/&lt;id&gt;/access 可查看当前授权原因。

配置格式 v3 和备份格式 v2 要求视角具有明确的工具规则映射。旧配置首次启动自动升级，旧备份禁止直接恢复。技能审批和分配不随备份迁移。

扩展权限时优先修改 src/access.mjs 中的判断规则。工具目录负责将规则用于发现、提示、调用、通知与任务，技能模块另行校验文件清单。工具变更提示由 src/tool_changes.mjs 单独处理。撤权后会重新检查任务结果，已发往上游的操作无法撤回。详细模块边界与回归清单见[英文维护约定](access.md#implementation-contract)。
