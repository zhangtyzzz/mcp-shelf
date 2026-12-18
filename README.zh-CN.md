# MCP Shelf

> [English](README.md) · **简体中文**

[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-007aff.svg)](LICENSE)
[![Zero Build](https://img.shields.io/badge/ui-zero--build%20vanilla%20ESM-5856d6)](#)

**集中管理 MCP 工具和技能，为每个 Agent 分配所需权限。**

MCP Shelf 是一个轻量、零构建的 MCP 网关与可视化工作台，支持本地运行和远程自部署。为不同项目创建独立的接入地址，按视角分配工具和审核过的技能。客户端可以通过聚合模式按需发现工具，也可以通过直通模式直接看到多个连接下的已授权工具。

> [!TIP]
> **AI Agent 请从这里开始。** 工作台里的每个操作都有对应的 `mcp-shelf` 命令，并支持 `--json` 输出：部署、添加连接、授权工具、配置权限视角、接入客户端、导出与导入。运行 `mcp-shelf help --json` 获取机器可读的命令清单，或直接跳到 [面向 AI Agent 的 CLI](#面向-ai-agent-的-cli)。

![MCP Shelf 工具目录](docs/catalog.png)

## 为什么选择 MCP Shelf？

| 痛点 | 传统做法（逐个直连 MCP） | MCP Shelf 方案 |
|---|---|---|
| 多客户端配置同步 | Codex / Claude / Antigravity 各自配一遍 | **一处配置、多端共用** |
| 上下文 Token 膨胀 | 上百个工具的完整 Schema 全部塞进首屏 | **动态精简服务摘要 + 按需搜索**：首屏只暴露 3 个元工具与一行式服务清单 |
| 模型“盲目”不知有哪些工具 | 纯搜索网关需要用户手动提醒 | **自动注入服务摘要**（MCP `instructions` + 元工具描述），开局即感知能力边界 |
| 工具权限与安全 | 上游全量开放，难审计 | **默认禁止、逐个/批量白名单**，Ajv 参数强校验、调用记录与在线试调 |
| 自动化 | 逐个客户端手动点设置 | **AI 原生 CLI**：Agent 在终端里即可完成部署、配置、授权与备份 |

## 系统架构

![MCP Shelf 系统架构，包含 Agent 与管理后台入口、上游传输方式及持久化数据](docs/architecture/system.zh-CN.png)

[工具发现与权限校验](docs/architecture/catalog.zh-CN.png) · [OAuth 信任边界](docs/architecture/oauth.zh-CN.png) · [D2 源文件](docs/architecture)

## 聚合模式（默认）

也可以配置[直通视角](docs/access.zh-CN.md)，同时展示多个连接下的已授权工具。两种模式都能独立分配[技能](docs/skills.zh-CN.md)。

| 元工具 | 用途 |
|---|---|
| `list_mcps` | 列出已启用的上游连接、状态、已开放工具数与名称预览（描述自动附带当前服务摘要）。 |
| `search_tool` | 关键词或精确 `tool_id` 检索已开放工具；**默认直接附带完整 `inputSchema` / `outputSchema`**（传 `include_schema: false` 可切回精简列表），支持中英文模糊匹配。 |
| `call_tool` | 用 `连接ID/工具名` 与 JSON 参数调用已开放工具，经本机 JSON Schema 校验后转发，完整保留上游结构化内容与错误标记。 |

支持通知的 Streamable HTTP 客户端可在原地址用 `GET /mcp`（或 `GET /mcp/<profile>`）打开经过鉴权的 SSE 流，接收 `notifications/tools/list_changed`。stdio 桥接也会转发该通知。每次 `tools/list` 返回最新的元工具描述，单个上游工具的描述在下次 `search_tool` 时读取。缓存工具定义且没有监听通知的客户端可能需要重连。提供给模型的连接摘要只使用已保存的连接与工具授权，上游探测和健康状态不会改写这部分提示词。实际可用工具以 `list_mcps` 和 `search_tool` 的结果为准。

连接摘要最多预览 20 个连接。详细描述超出字符预算时，会切换为精简的服务 ID 列表。可用 `list_mcps` 返回的 `next_offset` 分页查看完整目录。

启动时，Shelf 对已启用且有工具授权的连接预读一次目录。预读失败后，首次相关发现或调用可以立即重连。若仍然失败，后续发现请求按 30、60、120、300 秒逐级冷却，最长 300 秒。冷却结束后等下次访问再试，空闲时不定时重试。并发请求共享一次刷新。

聚合和直通共用 60 秒内存目录缓存。发现时可以先返回上次成功的完整目录，再按需刷新。调用时只访问目标连接，可以跳过发现冷却，但必须有可用连接并通过当前权限和有效参数结构校验。Shelf 不缓存执行结果，也不自动重放失败的调用。

## 快速开始

需要 **Node.js 22+**（macOS / Linux）。

```sh
git clone https://github.com/zhangtyzzz/mcp-shelf.git MCP-Shelf
cd MCP-Shelf
npm ci
```

### 方式 A：正式启动本机网关（默认 `MCP_SHELF_MODE=local`）

```sh
npm start
```

打开[本机工作台](http://127.0.0.1:8787)，按以下步骤接入。

1. 在 **连接管理** 选一个精选模板，点击 **添加连接**，或用 **导入 JSON** 粘贴包含 `mcpServers` 的配置。旧版 SSE 上游可选 **旧版 HTTP+SSE**，也可在 JSON 中指定 `"type": "sse"`。
2. 点击 **读取工具** 测试连接，在 **工具目录** 勾选要开放的工具。
3. 打开 **接入 Agent**，把 **Streamable HTTP** 地址复制到客户端，使用 OAuth 2.1 登录或配置 Bearer 令牌。每个权限视角有独立的地址和凭据。

查看[上游接入示例](docs/integrations/README.zh-CN.md)，了解如何配置连接并验证工具调用。

**直通模式**沿用聚合模式的视角权限。单选连接保留原名，多选或选择全部时使用 `parallel__web_search` 这样的工具名。在**接入 Agent**中新建权限视角并选择**直通模式**，或运行 `mcp-shelf profile add native --server exa --server parallel --tool-mode direct`，然后使用该视角的地址。批准可代为调用其他工具的入口前，请检查上游账号权限。

导入 URL 本身就是凭据的托管端点时，保留 **加密保存远程 URL**。Shelf 把密钥留在实例的数据目录。把 Shelf JSON 备份恢复到其他实例后，需要重新输入受保护的 URL 和直接粘贴的 Token。

上游 URL 可以带 `?bouquet=ptc` 等公开查询选项。凭据请在「认证方式」下单独配置。修改查询参数会重置该连接的工具授权。

在「认证方式」中选择 **Bearer Token** 后，可以直接粘贴上游 Token 加密保存，也可以输入 `${MY_MCP_TOKEN}` 引用 Shelf 服务进程里的环境变量。

把 CLI 加入 `PATH` 后，人和 AI Agent 都可以在终端管理 Shelf（详见 [面向 AI Agent 的 CLI](#面向-ai-agent-的-cli)）：

```sh
npm link
mcp-shelf start    # 在后台启动本机网关
mcp-shelf help     # 查看全部命令；加 --json 输出机器可读清单
```

如默认端口 `8787` 被占用，可通过环境变量指定端口或配置目录：

```sh
MCP_SHELF_PORT=8788 MCP_SHELF_HOME=~/.config/mcp-shelf-alt npm start
```

### 方式 B：Docker 远程自部署（跨设备访问 + Caddy / NPM 反代）

GitHub Actions 自动构建并推送多架构（`linux/amd64`, `linux/arm64`）镜像至 GHCR：
- `ghcr.io/zhangtyzzz/mcp-shelf:stable` / `:latest` — 正式 `vX.Y.Z` 标签对应的提交通过协议和浏览器 CI 后发布。
- `ghcr.io/zhangtyzzz/mcp-shelf:master-<sha>` — `master` 分支构建。
- `ghcr.io/zhangtyzzz/mcp-shelf:alpha` — `alpha` 分支与 `vX.Y.Z-alpha.N` 标签的预览构建。

适合部署到你自己的 VPS / 服务器，前置于 Caddy、Nginx Proxy Manager 或 Cloudflare Tunnel 提供 HTTPS；部署后任意电脑的 Grok / Claude / Codex / Antigravity 都可以直连你的统一 MCP 网关：

```sh
# 1. 生成强管理密码（至少 12 位）
export MCP_SHELF_ADMIN_PASSWORD=$(openssl rand -base64 24)
export MCP_SHELF_PUBLIC_URL=https://mcp.example.com

# 2. 启动容器（默认拉取 :stable 镜像，仅监听宿主机 127.0.0.1:8787）
docker compose up -d
```

MCP Shelf 签给客户端的 OAuth 访问令牌默认有效 24 小时。可在 Docker 环境中设置 `MCP_SHELF_OAUTH_ACCESS_TTL_SECONDS`，调整新签发令牌的有效期。已签发的访问令牌按原时间到期。支持刷新令牌的 OAuth 客户端可以自动续期。刷新令牌每次使用都会轮换，有效期从首次授权起最长 30 天。

Caddy 反向代理示例见 [deploy/Caddyfile.example](deploy/Caddyfile.example)：

```caddy
mcp.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

**远程模式安全机制：**
- 启用 `MCP_SHELF_MODE=remote`（或非回环绑定）时，**强制要求**至少 12 位的 `MCP_SHELF_ADMIN_PASSWORD`，未设置直接拒绝启动。
- 管理台使用 `scrypt` 校验密码 + 防爆破速率限制（15 分钟 10 次，并发请求同样计数） + HMAC-SHA256 签名的 `HttpOnly; SameSite=Strict; Secure` Session Cookie。会话签名密钥是数据目录中单独生成的随机密钥，与任何 MCP 令牌无关。修改管理密码会让所有浏览器重新登录，退出登录在重启后依然有效。
- `/mcp` 支持 OAuth 2.1 或 64 位十六进制 Bearer 令牌。令牌可在「接入 Agent」页查看、复制和轮换。轮换后，使用旧令牌的设备立即失效。
- OAuth 授权页会显示授权码的回调地址，对非本机地址给出警告，并要求明确选择访问范围。
- 部署在反向代理后时，请设置 `MCP_SHELF_TRUST_PROXY=true`（自带的 `docker-compose.yml` 已设置），这样速率限制才会按客户端计算并能识别 HTTPS。仅当端口只能经由代理访问时才开启。

## 面向 AI Agent 的 CLI

MCP Shelf 自带完整 CLI：人在工作台能做的事，Agent 都可以在终端完成。管理命令调用的是与工作台相同的 REST API，工具授权、定义变更提示和 `tools/list_changed` 通知的行为完全一致。

```sh
npm link                      # 在仓库目录执行一次，把 `mcp-shelf` 加入 PATH
node src/main.mjs <command>   # 或不链接，直接在仓库内运行
```

**Agent 使用约定**

| 约定 | 行为 |
|---|---|
| 发现命令 | `mcp-shelf help --json` 列出所有命令、选项、环境变量和退出码；`mcp-shelf help <命令>` 附带示例。 |
| 输出 | 默认输出便于阅读的文本；任意命令加 `--json` 输出结构化结果。`--json` 模式下错误也写到 stdout：`{"error":{"message","exitCode","hint"}}`。 |
| 退出码 | `0` 成功 · `1` 操作失败 · `2` 用法错误 · `3` 网关不可达 · `4` 需要登录 |
| 下一步提示 | 修改状态的命令会给出后续命令（JSON 中为 `next`），例如还有哪些工具待授权。 |
| 安全 | 删除、轮换和恢复必须加 `--yes`。新发现的上游工具在 `tool approve` 之前保持禁止。 |
| 凭据 | 密码和令牌只从 stdin、文件或环境变量读取，不接受命令行参数值。`connect` 默认隐藏令牌，加 `--show-token` 才显示。 |
| 目标网关 | 依次为 `--gateway <URL>`、`MCP_SHELF_URL`、`login` 保存的默认地址、`http://127.0.0.1:$MCP_SHELF_PORT`。 |

**常用流程**

```sh
# 本机运行
mcp-shelf start                                   # 后台启动，等待 /healthz 就绪
mcp-shelf status

# 添加上游 MCP（新工具默认禁止）
mcp-shelf templates
mcp-shelf server add --template exa
mcp-shelf server add context7 --command npx -- -y @upstash/context7-mcp
mcp-shelf server add linear --url https://mcp.linear.app/mcp --auth oauth
mcp-shelf server oauth linear --open --wait
printf %s "$TOKEN" | mcp-shelf server add acme --url https://mcp.acme.dev/mcp --bearer-token-stdin
printf %s "$SECRET_URL" | mcp-shelf server add hosted --url-stdin   # URL 自带密钥时从 stdin 读取并加密保存

# 控制权限
mcp-shelf tool list --state pending
mcp-shelf tool approve --server context7 --all
mcp-shelf tool approve --server linear --read-only    # 只授权标注 readOnlyHint 的工具
mcp-shelf tool approve exa/web_search_exa
mcp-shelf tool revoke linear/delete_issue
mcp-shelf tool get context7/resolve-library-id         # 调用前先看 inputSchema
mcp-shelf tool call context7/resolve-library-id --args '{"libraryName":"react"}'

# 权限视角：每台机器或每个项目一个独立地址和令牌
mcp-shelf profile add laptop --server exa --server context7
mcp-shelf profile update laptop --add-server linear
mcp-shelf connect --profile laptop --show-token --json

# 导出、导入、恢复
mcp-shelf export -o shelf-backup.json
mcp-shelf import ~/.cursor/mcp.json --refresh     # 从 mcpServers 配置追加连接
mcp-shelf restore shelf-backup.json --yes         # 用备份替换全部配置

# 健康检查
mcp-shelf doctor                                  # 每个问题都附带修复命令
```

**远程部署**

```sh
mcp-shelf deploy docker --public-url https://mcp.example.com --up   # 生成 compose、0600 的 .env 和 Caddyfile
mcp-shelf login --gateway https://mcp.example.com --password-file mcp-shelf-deploy/.env
mcp-shelf server list                             # 之后的命令默认指向远程网关
docker exec mcp-shelf node src/main.mjs doctor    # 也可以在容器内运行 CLI
```

`deploy docker` 把管理密码生成到 `.env`，不会打印出来。`login` 只在 `~/.config/mcp-shelf/cli-sessions.json`（权限 `0600`）中保存签名的 24 小时会话 Cookie。设置了 `MCP_SHELF_ADMIN_PASSWORD` 时，管理命令会自动登录，且不保存任何内容。

**命令一览**

| 范围 | 命令 |
|---|---|
| 运行与部署 | `start`、`stop`、`serve`、`status`、`doctor`、`deploy docker` |
| 远程登录 | `login`、`logout` |
| 连接 | `server list`、`server get`、`server add`、`server update`、`server enable`、`server disable`、`server remove`、`server refresh`、`server oauth`、`server oauth-reset`、`templates` |
| 工具 | `tool list`、`tool get`、`tool approve`、`tool revoke`、`tool mark-read`、`tool describe`、`tool call` |
| 权限视角 | `profile list`、`profile access`、`profile add`、`profile update`、`profile remove`、`profile token`、`profile rotate` |
| 接入 Agent | `connect`、`stdio`、`token show`、`token rotate` |
| 备份 | `export`、`import`、`restore` |
| 管理 | `settings get`、`settings set`、`meta get`、`meta set`、`meta reset`、`logs`、`logs clear`、`tasks`、`tasks cancel`、`config` |

全部选项见 [docs/cli.md](docs/cli.md)。该文件由 `mcp-shelf help --markdown` 生成，内容过期时测试会失败。

## 管理台功能

1. **连接管理**：管理本地 `stdio`、远程 Streamable HTTP 和旧版 HTTP+SSE 连接，支持模板、手动添加、MCP Server JSON 导入、Shelf 备份恢复及单个或批量刷新。
2. **工具目录**：实时搜索（按 `/` 快速聚焦）、按连接/授权状态筛选、查看输入/输出 Schema 与 SHA-256 指纹、覆盖工具描述、批量允许/撤销，以及内置 **在线试调**（自动生成参数骨架，`Cmd/Ctrl + Enter` 执行）。
3. **调用记录**：查看本机网关内存中最近 200 条 Agent 与试调活动流水（耗时、状态、拦截原因），支持 3 秒自动刷新、按来源筛选与清空，不落盘敏感参数。
4. **元工具描述**：实时预览自动注入给 Agent 的精简服务摘要与目录指纹，自定义三个元工具文案或一键恢复默认。
5. **接入 Agent**：复制 Streamable HTTP 地址，查看和轮换令牌，管理权限视角。

## 技能分发

可从 skills.sh、公开 GitHub、本机文件夹、只读服务器目录或 HTTP 上游[分发静态技能](docs/skills.zh-CN.md)。在列表中授权可信版本并分配给权限视角。客户端需支持 MCP `2026-07-28` 和 Skills 扩展。

## 备份与恢复

在 **连接管理** 下载 Shelf 备份，保存连接、工具授权、设置、描述和权限视角。恢复会用 Shelf 备份替换当前配置。同 ID 的权限视角沿用本机令牌。环境变量值、网关令牌和 OAuth 凭据由当前实例单独保存。命令行可用 `mcp-shelf export -o shelf-backup.json` 导出，用 `mcp-shelf restore shelf-backup.json --yes` 恢复。

## 权限视角与升级

权限视角可选择连接并按连接设置[工具权限](docs/access.zh-CN.md)。可继承全局授权、仅允许指定工具，或禁用全部工具但保留已分配的技能。运行 `mcp-shelf profile access <id>` 可查看各项权限的判断结果。

通过 `/mcp/<profile>` 进行 OAuth 授权时，使用该端点的完整 URL 作为资源地址。授权页会将授权绑定到 URL 对应的权限视角。

首次启动时，Shelf 将 v1 或 v2 配置升级为 v3，保留令牌和连接范围。原配置以 `config.v1.json` 或 `config.v2.json` 保存在私有配置目录。新版本要求备份格式 v2，请在升级后重新导出备份。恢复备份会清除技能审批和分配记录。

## 安全与边界

- **本地凭据隔离**：默认配置 `~/.config/mcp-shelf/config.json`（权限 `0600`），网关令牌可以在管理台按需查看。导出的连接 JSON 不包含令牌。
- **上游凭据**通过 `envKeys` 和 `bearerEnv` 引用环境变量名。受保护的端点 URL 和直接粘贴的 Bearer Token 加密保存，OAuth 令牌与配置备份分开存储。
- **四重本机管理台防护**：仅监听 `127.0.0.1`，严格校验 `Host`、`Origin`、`Sec-Fetch-Site` 与 `X-Shelf-CSRF`。请勿将管理台暴露至公网或共享网络。
- **最小权限原则**下，新发现的工具默认禁止。更改上游命令、URL 或凭据设置会自动重置旧授权。`stdio` 进程继承当前系统用户权限，**请仅添加可信服务**。
- **定义变更**。同一连接下，同名工具保留授权，即使上游改变行为也会继续可用。在**工具目录 → 查看变更**中对比新旧定义。如果不再信任该工具，请撤销授权。新增或改名的工具需要单独授权。
- **静态加密范围**：加密保护的是 `config.json` 和下载的备份。加密密钥、上游 OAuth 令牌和会话状态位于数据目录的 `oauth/` 文件夹（权限 `0600`），能以 Shelf 用户身份读取该目录的人即可使用这些凭据。
- **调用约束**：输入请求上限 1 MiB，上游回包上限 512 KB，发现超时 12s，调用超时 30s，不自动重试写操作。

更多架构权衡与边界见 [设计说明](docs/design.zh-CN.md) 与 [验收记录](docs/verification.zh-CN.md)。

## 开发与测试

```sh
npm test                          # 全部协议、权限、备份恢复、搜索、安全与 CLI 集成测试
npm run test:ui                   # Playwright 浏览器 E2E（自动探测本机 Chrome/Chromium）
node test/codex.mjs --roundtrip   # Codex CLI 真实发现与工具调用往返（无需 API Key）
node test/grok.mjs                # Grok Build CLI 注册与 doctor 健康检查（需已安装 grok）
node test/claude.mjs              # Claude Code CLI 连接验证（需已安装 claude）
```

## 许可证

[MIT](LICENSE)
