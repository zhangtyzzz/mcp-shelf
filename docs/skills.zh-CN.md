# 分发技能

[English](skills.md) · [CLI 参考](cli.md)

MCP Shelf 通过带认证的 Streamable HTTP 权限视角分发[静态 Agent Skills](https://modelcontextprotocol.io/extensions/skills/overview)。每个技能包含 SKILL.md 和可选的配套文件。Shelf 不执行文件，也不会修改已安装的技能。

## 从链接或本机导入

在「技能」中选择「链接导入」，粘贴 skills.sh 技能详情页（如 `https://skills.sh/vercel-labs/skills/find-skills`），或公开 GitHub 仓库、文件夹、SKILL.md 链接。Shelf 读取公开仓库目录，用 Git 文件标识校验下载内容。有多个候选时，按提示选择文件夹。请核对实际来源、名称、正文与配套文件。链接本身不代表安全审核。不支持私有仓库、重定向和名称带斜杠的分支。GitHub 限流时可改用本机导入。

选择「本机导入」可以上传单个技能文件夹及其参考资料，也能单选独立的 `SKILL.md`。**上传预览前**检查文件是否含隐私、隐藏文件、密钥和嵌套仓库。上限为 512 个文件、合计 16 MiB，反向代理可能对编码后的请求另有限制。「从已有来源发现」用于扫描服务器目录或已有 MCP 连接。

确认「加入技能目录」后才保存副本。服务器最多暂存四次预览，五分钟后过期。信任来源后，在列表点**授权**。**详情**中可按需展开正文、文件列表和 JSON 清单。授权仅针对当前版本。到「接入 Agent」把技能分配给视角。移除副本会删除它的历史版本，原始文件不受影响。副本保存在数据目录的 `oauth/_skill-*.json`，请私下备份完整数据目录。导出的配置不含副本和授权。恢复配置后副本保留，须重新审核。

## 更新与回滚

**检查全部更新**会对比 GitHub 来源中目标目录的文件路径和内容。同一仓库、同一分支的技能共用一次目录查询。其他目录变化或仅修改执行权限不会触发更新。HEAD 和分支链接跟随上游，指定提交的链接固定在该版本。链接技能默认开启**每天自动检查**，可在目录关闭。检查不会自动发布，网络错误也不会停用正在分发的副本。

1. 选择**查看变更**。本机技能请重新预览同名的完整文件夹。遗漏的文件会显示为删除。服务器目录和上游 MCP 技能仍按原有规则校验来源。
2. 核对生效视角、文件增删和文本逐行差异。每个文件可查看大小及 SHA-256。新旧文本合计超过 128 KiB 或 4,000 行、总对比量超过 512 KiB，或文件为二进制时，请到来源核对内容。页面上的版本号是清单摘要的缩写。
3. **授权并更新**只发布刚审核过的版本，保留视角分配、技能 URI 和工具权限。未授权的副本更新后仍待审核。预览过期、视角分配或当前版本变化时，须重新预览。客户端可能需要重新读取技能。
4. **管理 → 历史版本**可离线对比并回滚至最近三个不同版本之一。回滚前的版本会进入历史记录。成功的变更会记入当前进程的活动日志，日志不含文件正文。

想快速试用，可以先导入测试文件夹，修改一份参考资料，重新预览同一文件夹。保存后对比历史版本并回滚。建议使用单独的测试视角验证分发。

## 从本地目录发布

1. 启动时设置只读父目录。例如运行 `MCP_SHELF_SKILLS_ROOT=/srv/skills mcp-shelf serve`，即可发现 `/srv/skills/review/SKILL.md`。Docker 使用只读挂载，环境变量填写容器内路径。默认关闭本地发现。
2. 在**技能**页选择**从已有来源发现 → 服务器目录**，点击**发现技能**。先检查源文件，再在列表中点**授权**。客户端可能执行脚本，文件摘要只能验证内容一致性，不能判断来源是否可信。
3. 在**接入 Agent**中新建或编辑权限视角，勾选技能并保存。未选择任何连接的视角也可分发本地技能。工具需单独授权。
4. 在支持扩展的客户端中使用该视角的 URL 和 OAuth 或 Bearer 令牌，验证能列出技能、按 URI 获取清单并读取相对路径引用的文件。主入口不分发技能。

目录名须与 YAML 前置元数据的 name 一致，使用小写字母、数字和单个连字符，最多 64 个字符。description 不能为空。单个技能最多 512 个文件、16 MiB。隐藏文件、链接、异常路径或常见密钥文件名可能导致整包被拒。请使用专用目录并自行检查敏感内容。一次最多发现 128 个技能。

## 从上游发布

在技能页选择已启用的 Streamable HTTP 连接。上游需支持新版服务发现、Skills 扩展和静态清单。未列出的条目可输入具体的 `skill://…/SKILL.md` 地址查询。Shelf 先获取清单，按需通过原连接读取文件。权限视角还需包含该连接。OAuth 凭据过期时，在连接管理中重新授权。

请在正文中使用相对路径。Shelf 按来源和原始条目 URI 分配独立命名空间。暂不支持动态清单、远程目录读取、非规范路径及其他 URI 方案。

## 命令行

根据来源选择一条发现命令。以下 ID 与版本请替换为实例实际返回的值。

```sh
mcp-shelf skill refresh
mcp-shelf skill refresh --server docs
mcp-shelf skill list
mcp-shelf skill inspect <id> --json
mcp-shelf skill approve <id> --manifest-version <version>
mcp-shelf profile add reader --skill <id>
mcp-shelf profile update reader --server docs --skill <remote-id>
mcp-shelf connect --profile reader
```

先预览，再使用结果中的 `version` 与 `update.expected`。后者对应审核时的生效版本、授权和视角分配。

```sh
mcp-shelf skill preview --link https://skills.sh/vercel-labs/skills/find-skills --json
mcp-shelf skill preview --folder ./review --json
mcp-shelf skill import --manifest-version <version>
mcp-shelf skill schedule daily
mcp-shelf skill check
mcp-shelf skill preview <id> --json
mcp-shelf skill apply <id> --manifest-version <version> --expected <review-hash>
mcp-shelf skill preview <id> --target <previous-version> --json
```

多次传入 `--skill` 可一次指定多个条目，替换原有选择。用 `profile update reader --clear-skills` 清空视角的技能，或用 `skill revoke <id>` 撤销单个技能的授权并移除全部分配。

## 兼容与恢复

使用 MCP `2026-07-28` 的 `server/discover`、`skills/list`、`skills/get` 和 `resources/read`。官方 TypeScript 客户端 v2 需设置 `versionNegotiation: { mode: 'auto' }`，再用 `SkillsClient` 读取。只走旧版握手的客户端及本地 stdio 桥保留原有工具接口。新版 HTTP 暂未提供订阅、目录读取及新版 Tasks 扩展。

检测到清单变更或校验失败时会冻结访问。请重新发现、核对来源并授权当前版本。撤销会阻止后续读取，已下载文件可能仍在客户端。网关备份不含技能正文、审批和分配记录，恢复后需要重新发现、审核和分配。
