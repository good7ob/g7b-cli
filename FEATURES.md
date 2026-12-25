# good7ob CLI — 功能文档

> **Version:** 0.1.0  
> **Tech Stack:** TypeScript · Node.js 16+ · Commander.js

---

## 目录

- [安装与配置](#安装与配置)
- [命令结构](#命令结构)
- [infra app — 应用组合管理](#infra-app--应用组合管理)
- [infra resource — 云资源管理](#infra-resource--云资源管理)
- [infra cost — 成本分析](#infra-cost--成本分析)
- [infra bill — 账单管理](#infra-bill--账单管理)
- [pm project — 项目管理](#pm-project--项目管理)
- [pm task — 任务管理](#pm-task--任务管理)
- [pm plan — 执行计划管理](#pm-plan--执行计划管理)
- [pm workflow — 工作流管理](#pm-workflow--工作流管理)
- [pm report — 进度报告](#pm-report--进度报告)
- [pm tag — 标签管理](#pm-tag--标签管理)
- [pm health — 产品健康度](#pm-health--产品健康度)
- [pm activity — 任务 / 项目动态](#pm-activity--任务--项目动态)
- [idea — Idea 池](#idea--idea-池)
- [workspace — 我的工作台](#workspace--我的工作台)
- [release — 发布管理](#release--发布管理)
- [approval — 审批](#approval--审批)
- [automation — 自动化](#automation--自动化)
- [trace — 追溯关系](#trace--追溯关系)
- [template — 模板中心](#template--模板中心)
- [whoami — 当前身份](#whoami--当前身份)
- [org ai-employee — AI 员工 Key 与档案](#org-ai-employee--ai-员工-key-与档案)
- [heartbeat — 本地 Agent 在线心跳](#heartbeat--本地-agent-在线心跳)
- [run — 自动化运行与步骤回报](#run--自动化运行与步骤回报)
- [agent hooks — 任务状态同步](#agent-hooks--任务状态同步)
- [worktree — 本机 worktree 占用登记](#worktree--本机-worktree-占用登记)
- [test-run — 测试运行上传](#test-run--测试运行上传)
- [uc — 用户用例](#uc--用户用例)
- [输出格式](#输出格式)
- [依赖列表](#依赖列表)

---

## 安装与配置

```bash
# 安装依赖
npm install

# 编译 TypeScript
npm run build

# 全局安装（可选）
npm link

# 开发模式运行
npm run dev -- <command>
```

### 认证配置

```bash
# 方式一：环境变量
export GOOD7OB_API_KEY=g7b_sk_...

# 方式二：配置文件 (~/.good7ob/config.json)
good7ob config set api-key "your-api-key"
```

API 地址固定为生产 `https://api.good7ob.com`，不可配置。访问 dev / test：另 clone 一份仓库，在 `package.json` 同级放
`dev-env.json`（`{"name":"dev","apiUrl":"https://api-dev.good7ob.net"}`，已 git 忽略、不随包发布），该 clone 的配置与
本地状态独立放在 `~/.good7ob-dev`。

---

## 命令结构

```
good7ob
├── infra                    # 基础设施管理
│   ├── app                  # 应用组合管理
│   ├── resource             # 云资源管理
│   ├── cost                 # 成本分析与监控
│   └── bill                 # 账单导入与管理
├── pm                       # 项目管理
│   ├── project              # 项目 CRUD、归档、参与者
│   ├── task                 # 任务 CRUD、批量更新
│   ├── workflow             # 工作流模板与阶段管理
│   ├── report               # AI 进度报告
│   ├── tag                  # 标签管理
│   ├── health               # 产品健康度、模块进度、范围基线、进度配置、范围变更、Burnup、快照重建；P50/P80 预测、成本/预算、What-if、诊断、AI 解读、管理报告
│   └── activity             # 任务 / 项目动态：分页 / 游标增量拉取、类型与来源过滤、写 NOTE / REPORT_UPLOADED
├── org                      # 组织管理
│   └── ai-employee          # AI 员工：CLI/MCP Key 签发 / 重生成 / 停用 / 启用、档案（昵称 / 角色 / 能力范围）、能力目录
├── idea                     # Idea 池：估算对比、审批/选定生成 PRD 会话、评论/附件/标签/关联、合并/恢复、AI 生成方案与估算修正、变更集、效果复盘
├── req                      # 仅标题快速记录想法（`idea create` 的别名）
├── workspace                # 个人工作台：待办队列（就地审批/稍后/忽略/按优先分排序）、总览、我的任务/产品/组织、我的 AI 团队、AI 日报、下一步推荐
├── release                  # 发布管理：计划、关联任务、开始、申请审批、Release 健康度与基线
├── approval                 # 通用审批：列表、批准、驳回、撤销
├── trace                    # 追溯关系：对象之间的有向关联
├── template                 # 模板中心：检索/详情、创建与版本、提交发布、依赖与差异、收藏与评价、模板包、安装与实例化、升级提示、管理端审核
├── whoami                   # 当前 Key 的身份：人类用户或 AI 员工（昵称 / 角色 / 能力 / 产品范围）
├── heartbeat                # 本地 Agent 在线心跳（AI 员工 Key）：start / stop / beat / status
├── test-run                 # 测试运行：上传 Playwright / JUnit 报告与截图、查最新运行（= qc run upload / latest）
├── worktree                 # 本机 worktree 占用登记：claim / heartbeat / release / list（纯本地，不调后端）
└── uc                       # 用户用例（prd-0180）：用例 / 角色 / 渠道与入口 / 关联 FP 与测试 / include·extend 关系；push 流程图、render 总图与过期图（本机 PlantUML）
```

---

## infra app — 应用组合管理

### `infra app create`

创建新应用。

| 选项 | 说明 |
|------|------|
| `--name` | 应用名称 |
| `--environment` | 环境（prod/staging/dev） |
| `--owner-id` | 负责人 ID |
| `--co-owner-id` | 协同负责人 ID |
| `--description` | 应用描述 |
| `--tags` | 标签（逗号分隔） |
| `--tech-stack` | 技术栈 |
| `--arch-type` | 架构类型 |
| `--deps` | 依赖项 |
| `--launch-date` | 上线日期 |
| `--eol-date` | EOL 日期 |
| `--status` | 应用状态 |
| `--created-by` | 创建人 |

### `infra app update <app-id>`

更新应用信息，支持与 `create` 相同的字段（除 `--created-by`）。

### `infra app delete <app-id>`

删除应用。

| 选项 | 说明 |
|------|------|
| `-f, --force` | 强制删除，不提示确认 |
| `--soft-delete` | 软删除（保留记录） |
| `--hard-delete` | 硬删除（彻底清除） |

### `infra app get <app-id>`

查看应用详情。

| 选项 | 说明 |
|------|------|
| `--show-resources` | 同时展示关联资源 |
| `--json` | JSON 格式输出 |
| `--yaml` | YAML 格式输出 |

### `infra app list`

列出所有应用，支持多维度过滤。

| 选项 | 说明 |
|------|------|
| `--environment` | 按环境过滤 |
| `--owner-id` | 按负责人过滤 |
| `--tags` | 按标签过滤 |
| `--status` | 按状态过滤 |
| `--search` | 关键词搜索 |
| `--sort` | 排序字段 |
| `--order` | 排序方向（asc/desc） |
| `--page` / `--limit` | 分页 |
| `--json` / `--csv` | 导出格式 |

### `infra app import`

从 CSV/JSON 文件批量导入应用。

| 选项 | 说明 |
|------|------|
| `--file` | 文件路径（必填） |
| `--format` | 文件格式（csv/json） |
| `--preview` | 预览模式，不实际写入 |
| `--skip-errors` | 跳过错误行继续导入 |
| `--overwrite` | 覆盖已存在的应用 |

### `infra app export`

导出应用清单到文件。

| 选项 | 说明 |
|------|------|
| `--file` | 输出文件路径 |
| `--format` | 导出格式（csv/json/xlsx） |
| `--include-resources` | 包含关联资源 |
| `--include-costs` | 包含成本数据 |

### `infra app tag <app-id>`

管理应用标签。

| 选项 | 说明 |
|------|------|
| `--add` | 添加标签 |
| `--remove` | 移除标签 |
| `--replace` | 替换全部标签 |
| `--list` | 列出当前标签 |

### `infra app bind-resource <app-id>`

将云资源关联到应用。

| 选项 | 说明 |
|------|------|
| `--resource-ids` | 资源 ID 列表（必填） |
| `--relation-type` | 关联类型 |
| `--replace` | 替换已有关联 |

### `infra app unbind-resource <app-id> <resource-id>`

解除应用与资源的关联。

### `infra app auto-bind`

配置基于标签的自动资源关联规则。

| 选项 | 说明 |
|------|------|
| `--add-rule` | 添加规则 |
| `--rule-name` | 规则名称 |
| `--tag-key` / `--tag-value` | 匹配标签键值 |
| `--app-id` | 目标应用 |
| `--remove-rule` | 移除规则 |
| `--list-rules` | 列出所有规则 |
| `--execute` | 立即执行规则 |
| `--dry-run` | 演习模式，只输出匹配结果 |

### `infra app health-check`

对应用清单执行健康检查。

| 选项 | 说明 |
|------|------|
| `--check-unassociated` | 检查未关联资源的应用 |
| `--check-incomplete` | 检查信息不完整的应用 |
| `--check-stale` | 检查长期未更新的应用 |
| `--stale-days` | 定义"陈旧"的天数阈值 |
| `--fix` | 自动修复可修复的问题 |
| `--json` / `--report` | 输出报告 |

---

## infra resource — 云资源管理

### `infra resource list`

列出云资源，支持多维度过滤。

| 选项 | 说明 |
|------|------|
| `--type` | 资源类型（EC2/RDS/S3 等） |
| `--provider` | 云提供商（aws/azure/gcp/aliyun） |
| `--environment` | 环境 |
| `--status` | 资源状态 |
| `--app-id` | 按关联应用过滤 |
| `--search` | 关键词搜索 |
| `--sort` / `--order` | 排序 |
| `--page` / `--limit` | 分页 |
| `--json` / `--csv` | 导出格式 |

### `infra resource get <resource-id>`

查看资源详情。

| 选项 | 说明 |
|------|------|
| `--show-costs` | 展示成本信息 |
| `--show-metrics` | 展示使用指标 |
| `--show-apps` | 展示关联应用 |
| `--json` / `--yaml` | 输出格式 |

### `infra resource import`

从 CSV/JSON 文件批量导入资源。

| 选项 | 说明 |
|------|------|
| `--file` | 文件路径（必填） |
| `--provider` | 云提供商（必填） |
| `--format` | 文件格式 |
| `--preview` | 预览模式 |
| `--skip-errors` | 跳过错误行 |
| `--update-existing` | 更新已存在的资源 |

### `infra resource export`

导出资源清单。

| 选项 | 说明 |
|------|------|
| `--file` | 输出文件路径 |
| `--format` | 导出格式（csv/json/xlsx） |
| `--type` / `--provider` / `--environment` | 过滤条件 |
| `--app-id` | 按应用过滤 |
| `--include-costs` / `--include-metrics` | 包含额外数据 |

---

## infra cost — 成本分析

### `infra cost overview`

查看指定月份的成本总览。

| 选项 | 说明 |
|------|------|
| `--month` | 月份（YYYY-MM，默认当月） |
| `--compare-last` | 与上月对比 |
| `--currency` | 货币单位 |
| `--json` | JSON 格式输出 |

### `infra cost app`

按应用维度的成本明细。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--limit` | 返回条数 |
| `--include-breakdown` | 包含资源类型细项 |
| `--sort` / `--order` | 排序 |
| `--json` | JSON 格式输出 |

### `infra cost env`

按环境维度的成本明细。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--compare-prod` | 与生产环境对比 |
| `--json` | JSON 格式输出 |

### `infra cost type`

按资源类型的成本明细。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--provider` | 按云提供商过滤 |
| `--limit` | 返回条数 |
| `--json` | JSON 格式输出 |

### `infra cost provider`

按云提供商的成本明细。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--json` | JSON 格式输出 |

### `infra cost trend`

查看历史成本趋势。

| 选项 | 说明 |
|------|------|
| `--months` | 历史月数 |
| `--dimension` | 分析维度（app/env/type/provider） |
| `--dimension-value` | 维度过滤值 |
| `--json` | JSON 格式输出 |

### `infra cost waste`

识别浪费和低利用率资源。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--dimension` | 分析维度 |
| `--min-waste` | 最小浪费金额阈值 |
| `--limit` | 返回条数 |
| `--json` | JSON 格式输出 |

### `infra cost reconcile`

对账：将分摊成本与原始账单比对。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--provider` | 云提供商 |
| `--tolerance` | 允许误差比例 |
| `--verbose` | 输出详细差异 |
| `--json` | JSON 格式输出 |

### `infra cost export`

导出成本报告。

| 选项 | 说明 |
|------|------|
| `--month` | 月份 |
| `--file` | 输出文件路径 |
| `--format` | 导出格式（csv/json/xlsx） |
| `--include-trends` | 包含趋势数据 |
| `--include-waste` | 包含浪费分析 |
| `--include-recommendations` | 包含优化建议 |

### `infra cost forecast`

基于历史趋势预测未来成本。

| 选项 | 说明 |
|------|------|
| `--months-ahead` | 预测月数 |
| `--confidence` | 置信区间（0-1） |
| `--dimension` | 预测维度 |
| `--json` | JSON 格式输出 |

---

## infra bill — 账单管理

### `infra bill import`

从云提供商账单文件导入数据。

| 选项 | 说明 |
|------|------|
| `--file` | 账单文件路径（必填） |
| `--provider` | 云提供商（必填） |
| `--format` | 文件格式（csv/json/tsv） |
| `--month` | 账单月份 |
| `--preview` | 预览模式，不实际写入 |
| `--skip-errors` | 跳过错误行 |
| `--skip-duplicate` | 跳过重复记录 |
| `--start-row` | 从第几行开始读取 |

### `infra bill list`

查看已导入的账单列表。

| 选项 | 说明 |
|------|------|
| `--provider` | 按云提供商过滤 |
| `--month` | 按月份过滤 |
| `--status` | 按状态过滤 |
| `--sort` / `--order` | 排序 |
| `--page` / `--limit` | 分页 |
| `--json` / `--csv` | 导出格式 |

### `infra bill get <bill-id>`

查看账单详情及导入摘要。

| 选项 | 说明 |
|------|------|
| `--show-records` | 展示明细记录 |
| `--show-errors` | 展示导入错误 |
| `--show-reconcile` | 展示对账状态 |
| `--limit` | 明细条数限制 |
| `--json` | JSON 格式输出 |

### `infra bill schedule`

配置账单自动导入计划任务。

| 选项 | 说明 |
|------|------|
| `--add-schedule` | 添加计划任务 |
| `--schedule-id` | 计划任务 ID |
| `--provider` | 云提供商 |
| `--frequency` | 频率（daily/weekly/monthly） |
| `--day` | 执行日期（按频率） |
| `--time` | 执行时间 |
| `--bucket` / `--prefix` | S3 数据源配置 |
| `--enabled` / `--disable` | 启用/停用 |
| `--list-schedules` | 列出所有计划 |
| `--remove-schedule` | 删除计划 |
| `--test` | 测试计划是否可访问数据 |
| `--json` | JSON 格式输出 |

### `infra bill delete <bill-id>`

删除账单记录。

| 选项 | 说明 |
|------|------|
| `-f, --force` | 强制删除 |
| `--soft-delete` | 软删除 |
| `--hard-delete` | 硬删除 |
| `--keep-costs` | 保留已分摊的成本数据 |

---

## pm project — 项目管理

API 端点前缀：`/progress/projects`

| 命令 | 说明 |
|------|------|
| `pm project list` | 列出项目，支持状态/关键词过滤、分页 |
| `pm project get <id>` | 查看项目详情（进度及其口径和明细：已完成 / 计入、待验收、按状态估算、人工填写、缺工时；全部任务数、剩余天数等） |
| `pm project create` | 创建项目（名称必填） |
| `pm project update <id>` | 更新项目信息 |
| `pm project delete <id>` | 软删除项目（需 `-f` 确认） |
| `pm project archive <id>` | 归档项目（`--unarchive` 取消归档） |
| `pm project recalculate <id>` | 按任务的有效进度重新计算项目进度，输出「重算前 → 重算后（按任务数 / 按预估工时）」 |
| `pm project gantt <id>` | 获取 Gantt 图表数据 |
| `pm project participants <id>` | 列出项目参与者 |
| `pm project add-participant <project-id>` | 添加参与者（需 `--user-id`） |
| `pm project remove-participant <participant-id>` | 移除参与者（需 `-f` 确认） |

**`pm project list` 选项：**

| 选项 | 说明 |
|------|------|
| `--status` | 状态过滤（not_started\|in_progress\|paused\|completed） |
| `--search` | 关键词搜索 |
| `--include-archived` | 包含已归档项目 |
| `--page` / `--limit` | 分页 |
| `--json` / `--csv` | 输出格式 |

**`pm project create` 选项：**

| 选项 | 说明 |
|------|------|
| `--name` | 项目名称（必填） |
| `--description` | 项目描述 |
| `--start-date` | 开始日期（YYYY-MM-DD） |
| `--end-date` | 截止日期（YYYY-MM-DD） |
| `--owner-id` | 负责人用户 ID |
| `--status` | 初始状态（默认 not_started） |

---

## pm task — 任务管理

API 端点前缀：`/progress/tasks`

| 命令 | 说明 |
|------|------|
| `pm task list <project-id>` | 列出项目任务，支持状态/优先级/标签过滤 |
| `pm task get <id>` | 查看任务详情（含任务号、执行者类型、阻塞原因等）；`<id>` 也可写子任务号 `1600-3`（配 `--project` / `--org`，缺省用当前项目） |
| `pm task create` | 创建任务（project-id 和 name 必填） |
| `pm task update <id>` | 更新任务；`<id>` 同样可写 `1600-3`，先打印换号结果（任务名与项目）再写入 |
| `pm task submit-acceptance <id>` | 提交验收：进行中 → 完成待验收，在产品「成果验证」中由人通过 / 退回 |
| `pm task verifier <id> --verifier-id <用户id>` | 转移验证人（g7b #2586）：完成待验收时把验证交给本组织另一名真人成员，新验证人收到通知；`--json` 输出结果 |
| `pm task move <ids...>` | 把一个或多个任务移到另一个项目（带前置校验） |
| `pm task delete <id>` | 删除任务（需 `-f` 确认） |
| `pm task batch-update` | 批量更新多个任务的状态/优先级/负责人，批量增删标签 |

**`pm task list` 选项：**

| 选项 | 说明 |
|------|------|
| `--status` | 状态过滤（not_started\|in_progress\|completed\|awaiting_completion_approval\|blocked\|cancelled\|on_hold） |
| `--priority` | 优先级过滤（high\|medium\|low） |
| `--tags` / `--tag` | 按标签名过滤（`--tags a,b` 逗号分隔；`--tag` 可重复，两者合并；命中任一标签即列出） |
| `--parent-task-id` | 列出指定父任务的子任务 |
| `--json` / `--csv` | 输出格式 |

**`pm task create` 选项：**

| 选项 | 说明 |
|------|------|
| `--project-id` | 项目 ID（必填） |
| `--name` | 任务名称（必填） |
| `--description` | 任务描述 |
| `--priority` | 优先级（high\|medium\|low，默认 medium） |
| `--status` | 初始状态（默认 not_started） |
| `--deadline` | 截止日期（YYYY-MM-DD） |
| `--owner-id` | 负责人用户 ID |
| `--parent-task-id` | 父任务 ID（创建子任务） |
| `--tag` | 标签名（可重复或逗号分隔）；系统标签和自己的标签按名称匹配，没有的自动创建为自己的标签 |
| `--tag-id` | 标签 ID（可重复或逗号分隔，见 `pm tag list`）；不能与 `--tag` 同时使用 |
| `--fp-id` / `--rp-id` | 功能点 / 规则点 ID，放请求体 `functionPointId` / `rulePointId`（AI 自建任务的关联；人类调用后端不处理） |
| `--run-id` / `--step-id` | 自动化运行 / 步骤 ID，放请求头 `X-Automation-Run-Id` / `X-Automation-Step-Id`（不在请求体）；必须同时给，原样发送（由后端校验，不查询）；都不给时读本机 `agent listen` 状态文件里当前步骤，并先 `GET /api/v1/orgs/{orgId}/runs/{runId}`（组织取步骤所属组织，其次 `GOOD7OB_ORG_ID` / `config set org-id` / Key 的唯一组织），响应 `loop` 非空（窗口长运行）才带头；`loop` 为空（普通运行）、没有占用、查询失败（stderr 一行警告，不影响创建）都不带头 |
| `--no-run-context` | 不查询也不带运行上下文，即使 `agent listen` 正占用着一个步骤 |
| `--template <id>` | 另选任务模板（请求体 `templateId`）；默认沿用生效模板；被组织/项目/产品强制的范围会拒绝 |
| `--no-template` | 不套模板（请求体 `noTemplate`）；与 `--template` 互斥，本地先校验；强制范围同样拒绝 |

**模板强制（prd-0091）：** 后端答 1001 且消息含「已强制」时，输出「创建被拒：<组织|项目|产品>已强制使用模板」，把「；」分隔的不符项拆成多行并给出改法（标题过长 → 缩短到 N 字内；含类名/路径/字段名 → 放进描述；格式不符 → 用「[范围] 动作 + 对象」，范围词与动作词见任务命名规范），退出码 1；其他 1001 输出不变。推荐模式命中时响应带 `warnings`，创建成功行之后逐条打印「提示：…」（退出码 0；`--json` 原样保留在输出里）。

**AI 员工自建任务（窗口长 Run，prd-0187）：** 用 AI 员工 Key 调用时服务端强制执行者为该员工（不需要 `--ai-employee` / `--executor-type`），
并按自动化的自建限额过守卫。响应 `data.spawnResult` 决定输出，三种结果退出码均为 0：
`CREATED` →「已创建任务 #N」；`DEDUPED` →「已存在任务 #N（去重）」；`DRAFTED` →「已提交草案 #D（原因：POLICY|QUOTA|DEPTH|PRIORITY|NO_LINK）」
（`draftExisted=true` 时加「同键草案已存在」；草案由人 `automation draft approve` 批准后才创建任务）。没有 `spawnResult`（人类 / 无运行上下文）保持原输出；`--json` 原样输出响应数据。
运行上下文无效 → HTTP 409 `SPAWN_CONTEXT_INVALID`：打印「运行上下文无效…」并以退出码 1 结束，不创建任务也不落草案。

**任务标签（想法 #245）：** `pm task update` 的标签选项：

| 选项 | 说明 |
|------|------|
| `--tag <名称>` | 整体替换为这些标签（可重复或逗号分隔，缺失的自动创建） |
| `--tag-id <ID>` | 按标签 ID 整体替换 |
| `--add-tag <名称>` | 追加标签，保留原有标签（先读任务当前标签再合并写回） |
| `--remove-tag <名称>` | 移除标签，保留其余标签 |
| `--clear-tags` | 清空全部标签 |

`--tag` / `--tag-id` / `--clear-tags` 互斥，且不能与 `--add-tag` / `--remove-tag` 同用；`--add-tag` 与 `--remove-tag` 可组合。
增删后标签集合没有变化时不写入。标签名 1–50 字符，按名称精确匹配（区分大小写），同时支持中文逗号「，」分隔。
AI 员工 Key（task_write）同样可以按名称建标签，标签归属 Key 的签发人；`pm tag create` 需要后端放开 `POST /progress/tags`（同一想法的后端 PR）。

```bash
good7ob pm task create --project-id 4 --name "导出报表" --tag 想法#245 --tag CLI
good7ob pm task create --project-id 4 --name "补集成测试" --fp-id 12 --rp-id 34 --run-id 7 --step-id 31   # AI 自建任务
good7ob pm task update 2900 --add-tag 后端 --remove-tag 待评估
good7ob pm task batch-update --ids 2747,2748 --add-tag AI员工二期
good7ob pm task list 4 --tag AI员工二期
```

**完成与验收（想法 #210）：** 关联了产品的项目里，AI 员工（CLI / MCP / API 的 AI 员工 Key）把任务改为
`completed`，或执行人是 AI 员工的任务被改为 `completed` 时，平台实际存为 `awaiting_completion_approval`（完成待验收），
任务出现在产品「成果验证」页签。此时 `pm task update` / `batch-update` 打印
「已提交验收（完成待验收），等待在成果验证中通过」。任务负责人可 `--status completed --skip-acceptance --reason <理由>`
跳过验收直接完成（写任务动态与审计）；AI 员工不能跳过（2000）。`pm task submit-acceptance <id> [--summary <说明>]`
显式提交验收（仅进行中的任务，否则 1007）。

**AI 执行改为人工执行（backend #1960，prd-0071 `rp-pm-task-0110`）：** 任务离开过「未开始」以后，把执行人从 AI 改成人工
（如 `--executor-type HUMAN`），服务端要求理由：`pm task update <id> --executor-type HUMAN --executor-id <用户 ID>
--executor-change-reason <理由>`（1–500 字，请求字段 `executorChangeReason`）。只有任务创建人、负责人、属主、项目属主或项目创建人、
组织 owner / 管理员能改（靠认领得来的属主、负责人不算，2000）；不带理由时服务端回 1000「把 AI 执行改为人工执行须填写理由」，
命令行原样打出来、退出码 1。`--executor-change-reason` 要和 `--executor-type` 一起用，空或超过 500 字在本地先拒绝。

**`pm task move` 选项：**

任务 ID 支持空格或逗号分隔：`pm task move 871 872 --to-project 4` 或 `pm task move 871,872 --to-project 4`。

| 选项 | 说明 |
|------|------|
| `--to-project` | 目标项目 ID（必填） |
| `--with-subtasks` | 连同子任务一起移动，会递归到整棵子树 |
| `--force` | 无视校验错误强制执行 |
| `--dry-run` | 只打印移动计划，不写入 |
| `--json` | 以 JSON 输出计划与结果 |

**移动前的校验规则：**

| 代码 | 级别 | 触发条件 |
|------|------|---------|
| `ALREADY_IN_TARGET` | 警告 | 任务已在目标项目，跳过 |
| `DEADLINE_AFTER_PROJECT_END` | 错误 | 任务截止日期晚于目标项目结束日期 |
| `PARENT_LEFT_BEHIND` | 错误 | 父任务不在本次移动范围内，移动后形成跨项目悬挂引用 |
| `SUBTASKS_LEFT_BEHIND` | 警告 | 子任务会留在原项目，提示可加 `--with-subtasks` |

出现错误级问题时**不做任何写入**并以 exit 1 退出；加 `--force` 可降级为警告后继续。
移动完成后会逐个读回校验 `projectId` 是否真的落到目标项目。

> 后端 `PUT /progress/tasks/{id}` 本身接受 `projectId` 变更但不做上述任何校验
> （`TaskService.saveOrUpdateTask` 的截止日期守卫只在请求体带 deadline 时才触发，
> 仅传 projectId 的移动请求会绕过它），因此这些检查放在 CLI 侧。
> `pm task update --project-id` 是不带校验的直通写法，供脚本使用，日常请用 `pm task move`。

**`pm task batch-update` 选项：**

| 选项 | 说明 |
|------|------|
| `--ids` | 任务 ID 列表（逗号分隔，必填） |
| `--status` | 批量设置状态 |
| `--priority` | 批量设置优先级 |
| `--owner-id` | 批量设置负责人 |
| `--skip-acceptance` / `--reason` | 与 `--status completed` 一起：负责人跳过验收直接完成（理由 1–500 字） |
| `--add-tag` / `--remove-tag` | 逐个任务增删标签（保留其它标签，未变化的任务不写入），可与上面的选项同用 |

---

## pm plan — 执行计划管理

API 端点前缀：`/progress/execution-plans`

把项目中的若干任务编成一条有序执行链，设定开始时间与预计耗时，由后端按序推进；
支持两种暂停、运行中编辑未开始的节点、失败沿任务依赖自动传播。设计详见
`docs/需求检讨/04-执行计划设计.md`，需求见 `docs/prd/progress/execution-plan/prd-0075-*.md`。

| 命令 | 说明 |
|------|------|
| `pm plan create` | 创建计划（draft），可选带初始 task 链 |
| `pm plan list <project-id>` | 列出项目下的执行计划 |
| `pm plan get <id>` | 查看计划详情（含链、派生的预计开始时刻、警告） |
| `pm plan edit <id>` | 编辑计划属性（乐观锁） |
| `pm plan delete <id>` | 删除计划（仅 draft 或已终结状态） |
| `pm plan add-task <id>` | 向链中追加/插入一个任务 |
| `pm plan remove-item <id>` | 移除一个未开始的节点 |
| `pm plan reorder <id>` | 重排未开始的节点顺序 |
| `pm plan skip-item <id>` | 跳过一个未开始的节点 |
| `pm plan schedule <id>` | draft → scheduled |
| `pm plan start <id>` | 立即启动（draft / scheduled → running） |
| `pm plan pause <id>` | 优雅暂停：等当前节点跑完再停 |
| `pm plan halt <id>` | 强制暂停：立即终止当前节点，需显式确认 |
| `pm plan resume <id>` | 恢复（累计暂停时长） |
| `pm plan cancel <id>` | 取消计划 |
| `pm plan events <id>` | 事件时间线（只追加，不可篡改） |

**`pm plan create` 选项：**

| 选项 | 说明 |
|------|------|
| `--project-id` | 项目 ID（必填） |
| `--name` | 计划名称（必填） |
| `--description` | 计划描述 |
| `--start` | 计划开始时间，`"YYYY-MM-DD HH:mm"`（不填 = 等待手动启动） |
| `--tasks` | 初始 task 链，按顺序逗号分隔的任务 ID |
| `--execution-mode` | `sequential`（默认）\| `parallel_where_possible` |

预计耗时默认由链上各任务的估算工时自动推导（`estimatedDurationSource=derived`），
不需要手填；改用 `pm plan edit --estimated-minutes` 手动覆盖后不再跟随任务估算变化。

**乐观锁与 `--version`：**

`edit` / `add-task` / `reorder` / `skip-item` 都要求提交时携带计划当前的 `version`，
不提供 `--version` 时 CLI 会先 `GET` 一次自动获取，日常使用不需要手动追踪版本号。
两个客户端并发编辑时，后提交的一方仍会收到后端的"计划已被他人修改，请刷新后重试"。

**两种暂停的区别：**

| | `pause`（优雅） | `halt`（强制） |
|---|---|---|
| 行为 | 不再启动新节点，当前节点跑完再停 | 当前节点立即终止 |
| 需要确认 | 否 | 是（`--yes`），CLI 在发请求前先本地拦截一次 |
| 被中止的节点 | 正常完成 | 标记 `aborted`（≠`failed`），对应任务回退，可另行重排 |
| 何时用 | 默认选择，避免留下半成品 | 紧急止损（如发现方向错误、线上事故） |

```bash
# 不带 --yes 会被 CLI 拒绝并提示，不会发出请求
good7ob pm plan halt 12 --reason "线上事故，立即止损" --yes
```

**失败传播（无全局开关）：**

某个节点失败后，是否阻塞后续节点由该链上任务之间的依赖关系决定，而不是一个全局配置：
依赖失败节点（`finish_to_start`）的后续任务会被标记 `blocked`（`get`/`events` 里可见
`blockedByItemId` 指向哪个节点），不依赖的任务照常执行。全部终结后计划状态为
`completed`，用 `failedItemCount` / `blockedItemCount` 两个计数表达，不会出现
"部分完成"这种额外状态。

---

## pm workflow — 工作流管理

API 端点前缀：`/progress/workflows`

| 命令 | 说明 |
|------|------|
| `pm workflow templates` | 列出所有工作流模板 |
| `pm workflow template-get <id>` | 查看模板详情及阶段列表 |
| `pm workflow start` | 为任务应用工作流模板 |
| `pm workflow complete-stage <task-id>` | 完成当前工作流阶段 |
| `pm workflow next-action <task-id>` | 获取任务的下一步操作 |
| `pm workflow project-status <project-id>` | 获取项目内所有任务的工作流状态 |
| `pm workflow add-dependency` | 添加任务依赖关系 |
| `pm workflow dependencies <task-id>` | 查看任务的依赖列表 |

**`pm workflow start` 选项：**

| 选项 | 说明 |
|------|------|
| `--task-id` | 任务 ID（必填） |
| `--template-id` | 工作流模板 ID（必填） |

**`pm workflow add-dependency` 选项：**

| 选项 | 说明 |
|------|------|
| `--task-id` | 被依赖的任务 ID（必填） |
| `--depends-on` | 前置任务 ID（必填） |
| `--type` | 依赖类型（默认 finish_to_start） |

---

## pm report — 进度报告

API 端点前缀：`/progress/reports`

| 命令 | 说明 |
|------|------|
| `pm report list <project-id>` | 列出项目的进度报告 |
| `pm report get <id>` | 查看报告详情及内容 |
| `pm report generate <project-id>` | 触发 AI 自动生成进度报告 |
| `pm report update <id>` | 更新报告标题或内容 |
| `pm report publish <id>` | 发布报告 |
| `pm report archive <id>` | 归档报告 |
| `pm report delete <id>` | 软删除报告（需 `-f` 确认） |

---

## pm tag — 标签管理

API 端点前缀：`/progress/tags`

| 命令 | 说明 |
|------|------|
| `pm tag list` | 列出所有标签（系统标签 + 用户标签） |
| `pm tag create` | 创建用户自定义标签 |
| `pm tag delete <id>` | 删除用户标签（需 `-f` 确认） |

**`pm tag list` 选项：**

| 选项 | 说明 |
|------|------|
| `--system` | 只显示系统标签 |
| `--user` | 只显示用户标签 |
| `--json` | JSON 格式输出 |

**`pm tag create` 选项：**

| 选项 | 说明 |
|------|------|
| `--name` | 标签名称（必填） |
| `--color` | 标签颜色（如 #FF5733） |

---

## pm health — 产品健康度

API 端点前缀：`/progress/products/{productId}`（需登录 + 产品所属组织成员）。对应后端 C1 + C2（`api-0090`）；C2（预测、成本、What-if、诊断、管理报告）见本节末尾「进度智能」。

| 命令 | 说明 |
|------|------|
| `pm health <productId>` | 产品健康度 KPI：进度、工作量口径、范围基线与增长、加权进度、阻塞占比、AI 贡献、速度与预计完成日期 |
| `pm health modules <productId>` | 各模块进度（按延期天数降序，含加权进度；表尾注明加权进度口径） |
| `pm health baseline <productId> [--note <text>]` | 把**当前**范围快照为新基线（备注 ≤500 字符） |
| `pm health config get <productId>` | 读进度配置：工作量口径 + 各任务状态的默认 / 生效 / 覆盖完成度（从未配置则显示默认值） |
| `pm health config set <productId> --basis <B> [--status-completion s=n,...]` | **整体替换**配置（仅组织 owner/admin）。`--basis`：`ESTIMATED_HOURS` \| `STORY_POINT` \| `WEIGHT`（不区分大小写）；`--status-completion` 形如 `in_progress=30,blocked=50`（0–100；状态取 not_started / pending_agent / pending_info / awaiting_plan_approval / in_progress / paused / awaiting_completion_approval / blocked，`completed` / `cancelled` 不可覆盖）。**省略 `--status-completion` 会清空已有覆盖** |
| `pm health scope-changes <productId>` | 范围变更历史（新的在前；`auto` 由每日快照自动写入，`manual` 为手动记录）；`--release <id>` `-p/--page` `--page-size`（≤100，默认 20） |
| `pm health scope-change add <productId> --delta <±n> --reason <text>` | 手动记录一笔范围变更（任一成员）；`--delta` 非零有符号数，`--reason` ≤500 字符，`--release <id>` 归到某个 Release |
| `pm health scope-change annotate <id> --reason <text>` | 为任一条范围变更（含自动写入的）补充 / 修改原因（≤500 字符） |
| `pm health burnup <productId>` | 每日 范围 / 已完成 / 剩余：表格 + 文本走势图（`▁▂▃▄▅▆▇█`，范围 vs 已完成；超过 60 点时走势图抽样，表格保留全部）+ 完成度条；`--from` `--to`（`yyyy-MM-dd`，跨度 ≤366 天，默认最近 30 天）`--release <id>` |
| `pm health snapshots rebuild <productId> [--days N]` | 从任务历史补齐缺失的每日快照（仅 owner/admin；`--days` 1–90，默认 30；已有快照不覆盖；已删除任务无法还原） |

所有命令支持 `--json`（可放在子命令前或后）。后端算不出来的字段（无基线、无计划日期、数据不足等）显示为 `—`，绝不显示为 0；`velocityDataStatus=INSUFFICIENT_DATA` 时「预计完成」显示 `数据不足`，不给日期。
KPI 输出新增「工作量口径」「速度与预测」两段，并在以下情况给出 `⚠` 提示：有任务缺少所选口径的取值而回退到下一级（`basisFallbackTaskCount>0`，单位混合）；基线口径与当前口径不同（`baselineBasisMismatch`，此时基线范围 / 范围变化 / 范围增长 / 基线进度 的单位是基线口径，重设基线即可迁移）。

业务错误码：
- 旧端点（`health` / `modules` / `baseline`）：`40480` 产品不存在、`40380` 非组织成员、`40080` 备注过长。
- 新端点（其余命令）：`1000` 缺必填、`1001` 参数不合法（服务端消息会一并显示）、`1002` 产品 / Release / 记录不存在、`1008` 缺 Release id、`2000` 非成员（写配置 / 重建快照需 owner/admin）。
- 以上均为 HTTP 200 + 非 200 `code`；`999` = 未登录。

所有必填项、枚举、长度、范围在调用 API 前于 CLI 端校验；无任何确认提示。

```bash
good7ob pm health 10
good7ob pm health modules 10 --json
good7ob pm health baseline 10 --note "Q4 范围冻结"
good7ob pm health config get 10
good7ob pm health config set 10 --basis STORY_POINT --status-completion in_progress=40,blocked=10
good7ob pm health scope-changes 10 --release 5 -p 2
good7ob pm health scope-change add 10 --delta -12.5 --reason "砍掉导出功能" --release 5
good7ob pm health scope-change annotate 3 --reason "客户追加需求"
good7ob pm health burnup 10 --from 2026-09-01 --to 2026-09-19
good7ob pm health snapshots rebuild 10 --days 14
```

### 进度智能（C2）：预测 / 成本 / What-if / 诊断 / 解读 / 管理报告

对应后端 `api-0090` §8–§13（`ProductIntelligenceController`）。读 = 产品所属组织成员；**预算与成本条目的写入 = 组织 owner/admin**（否则 `2000`）。所有命令支持 `--json`（可放在子命令前或后），无任何确认提示，空值 / 算不出的值显示 `—`，绝不显示为 0。

| 命令 | 说明 |
|------|------|
| `pm health forecast <productId> [--release <id>]` | P50/P80 完成预测（按历史周速度蒙特卡洛，同一份数据结果固定）：预计完成日期、还需周数、相对计划的偏差（晚 / 早 N 天）、周完成量走势。**历史不足（`INSUFFICIENT_DATA`）时显示 `数据不足`，绝不给日期**；某分位 520 周内无法完成显示 `不收敛` |
| `pm health cost <productId> [--release <id>]` | 成本进度：预算、实际（按类别 + 推导人力 + 推导 AI token 成本，推导的会标明「非手工录入」）、剩余预算、开发 / 时间 / 成本三条进度线、成本偏差（正 = 成本消耗快于交付）、完工估算 EAC。`NO_BUDGET`（无预算）仍列出实际成本；`INSUFFICIENT_DATA`（含同范围多币种）不求和。`aiTokensConsumed` 是 token **数量**不是金额；预算设置了 token 单价时，AI token 成本会按任务 token 用量另行推导（手工 `ai_token` 条目仍单独计），否则仍只能手工录入 |
| `pm health budget get <productId> [--release <id>]` | 读预算（未设置会明确提示） |
| `pm health budget set <productId> --amount <n> --currency <C> [--labor-rate <n>] [--token-price-per-million <n>｜--clear-token-price] [--note <text>] [--release <id>]` | 设置 / 替换预算（owner/admin，幂等）。`--amount` > 0、最多 2 位小数、≤ 9999999999.99；`--currency` 3 位字母（自动大写；**一个产品只能用一种币种**，首次写入决定）；`--labor-rate` (0, 100000]，用于把任务实际工时推导成人力成本；`--token-price-per-million` [0, 100000]、最多 6 位小数（0 = 免费模型），用于把任务 token 用量推导成 AI token 成本；`--note` ≤500 字符；`--release` 设 Release 级预算。**该接口整体替换预算**：省略 `--token-price-per-million` 时 CLI 会先读同范围现有预算并把已保存的单价带上重发，不会被静默清空；要清空用 `--clear-token-price` |
| `pm health budget clear <productId> [--release <id>]` | 删除预算（owner/admin；之后可重设） |
| `pm health cost-entry list <productId> [--category c] [--release <id>] [--from d] [--to d] [-p n] [--page-size n]` | 成本条目，发生日新的在前；`--category` `labor｜cloud｜ai_token｜other`；`--from/--to`（`yyyy-MM-dd`，闭区间，`--from ≤ --to`）；`--page-size` ≤100（默认 20）。`source=auto` 的条目只读 |
| `pm health cost-entry add <productId> --category c --amount n --currency C --date yyyy-MM-dd [--release <id>] [--note <text>]` | 记录一笔实际成本（owner/admin）。`--date` 为 2000-01-01 ~ 明天（UTC）；币种须与该产品已有币种一致（否则 `1001`） |
| `pm health cost-entry update <id> --category … --amount … --currency … --date … [--release] [--note]` | **整体替换**一条手工条目（四个必填项都要给；省略 `--release` / `--note` 即清空它们）。`auto` 条目不可改（`1007`） |
| `pm health cost-entry delete <id>` | 删除一条手工条目（`auto` 条目不可删，`1007`） |
| `pm health what-if <productId> [--add-scope n] [--remove-scope n] [--velocity-multiplier x] [--extra-capacity n] [--deadline d] [--release <id>]` | What-if 模拟（**纯计算，不保存任何数据**）：基线 vs 场景的 P50/P80 日期、变化天数（提前 / 延后）、目标日期是否赶得上、成本影响。`--add-scope` / `--remove-scope` 0–1e9（移出只能移出未完成部分）；`--velocity-multiplier` 0.1–10；`--extra-capacity` 0–1e6（每周额外产能，「加人 / 加 AI」的抽象量）；`--deadline` 2000-01-01 ~ 2100-01-01。不带任何参数 = 场景等于基线（后端会给出提示） |
| `pm health diagnosis <productId> [--release <id>]` | 确定性诊断（**非 AI**）：总体严重度、发现清单（级别 / 代码 / 说明）、事实（加权进度、时间进度、加权延期、速度趋势、阻塞占比、范围增长、各模块延期贡献） |
| `pm health explain <productId> [--release <id>] [--question <text>]` | AI 解读（**AI 生成，需人工确认**，输出里会明确标注；消耗 AI token）。`--question` ≤500 字符（缺省 = 「为什么进度是现在这样？下一步该做什么？」）。AI 不可用（无余额 / 配额 / 密钥、调用失败）时后端仍返回 HTTP 200，CLI 显示原因并照常给出确定性发现；10 分钟内相同事实 + 问题命中缓存（`缓存命中`，不再扣费）。客户端超时 180 秒，超时会提示服务端可能仍在处理 |
| `pm health report generate <productId> --period week｜month｜custom [--from d] [--to d] [--release <id>] [--ai]` | 生成并保存一份管理报告（任一成员）。`week` / `month`：不给 `--from` = 上一个**完整**周（周一至周日）/ 月；给 `--from` = 其所在的周 / 月（不接受 `--to`）；`custom`：`--from` 与 `--to` 必填，`--from ≤ --to`，含首尾 ≤92 天，`--to` 不晚于今天（UTC）。`--ai` 在顶部加一节 AI 摘要（AI 生成，需人工确认；失败时报告照常生成并显示 `⚠ AI 摘要未生成` 及原因）。输出报告元信息 + Markdown 全文 |
| `pm health report list <productId> [--release <id>] [--period week｜month｜custom] [-p n] [--page-size n]` | 已保存的报告（新的在前，不含正文）；`--page-size` ≤100（默认 20） |
| `pm health report get <id> [--out file.md]` | 报告详情：元信息 + Markdown 全文；`--out` 把 Markdown 写入文件（覆盖已存在的文件，目录须已存在；写文件时终端只显示元信息和路径）。`--json` 另含结构化分节（`structured`） |

业务错误码（HTTP 200 + 非 200 `code`，服务端消息会一并显示）：`1000` 缺必填、`1001` 参数不合法（数值 / 日期越界、混币种、Release 不属于该产品、报告期不合法、问题超长）、`1002` 产品 / Release / 预算 / 条目 / 报告不存在、`1007` 自动入账（`auto`）条目只读、`2000` 无权限（非成员；写预算 / 成本需 owner/admin）、`999` 未登录。
所有必填项、枚举、长度、范围、日期在调用 API 前于 CLI 端校验（金额多于 2 位小数会被拒绝而不是被后端悄悄四舍五入）；`report generate` 的日期 / 区间规则与后端 `ReportPeriod` 一致。

```bash
good7ob pm health forecast 10
good7ob pm health cost 10 --release 5
good7ob pm health budget set 10 --amount 10000000 --currency CNY --labor-rate 200 --note "2026 H2"
good7ob pm health cost-entry add 10 --category cloud --amount 1200.50 --currency CNY --date 2026-09-01 --note EKS
good7ob pm health cost-entry list 10 --category cloud --from 2026-09-01 --to 2026-09-30
good7ob pm health cost-entry update 9 --category cloud --amount 1300 --currency CNY --date 2026-09-01
good7ob pm health what-if 10 --add-scope 100 --velocity-multiplier 1.5 --deadline 2026-12-01
good7ob pm health diagnosis 10
good7ob pm health explain 10 --question "为什么延期？"
good7ob pm health report generate 10 --period week --ai
good7ob pm health report list 10 --period custom
good7ob pm health report get 7 --out weekly.md
```

---

## idea — Idea 池

API 端点前缀：`/forge/ideas`（需登录 + 该 Idea 所属产品的组织成员）。契约见 api-0088（good7ob-forge-idea-management）。
状态：draft / evaluating / approved / rejected / archived / planning / developing / released / validated。`approved` / `rejected` 只能经 `idea select` / `idea reject` 到达；自 approved 起 Idea 自身字段锁定（错误码 1007），但 `--release` 在 approved / planning / developing 仍可改；方案仅 draft / evaluating 可增改删。

| 命令 | 说明 |
|------|------|
| `idea list --product <id>` | 列表；`--status` `-k/--keyword` `--tag <标签>`（精确、不区分大小写）`--release <发布ID>` `-p/--page` `--page-size`（≤100） |
| `idea get <id>` | 详情：发布、标签；方案并排对比（成本/周期/预期效果/是否选中）；有结构化估算时另出「估算对比」表（总人日及各角色人日、预计成本、月度成本、周期、技术/产品风险、可信度 + `[AI 估算]` 标记、预期效果、KPI、落选原因）；决策行（选定方案、理由、审批状态/审批单）；已批准时显示生成的 PRD 会话 ID |
| `idea create --product <id> --title <t> --source <s>` | 创建（始终 draft）；`--priority` `--description` `--expected-value` |
| `req add <标题...>` | `idea create` 的别名：只需标题（可不加引号），产品取 `GOOD7OB_PRODUCT_ID`（或 `--product`），来源默认 `pm`（`-s/--source` 可改）；同样支持 `--priority` `--description` `--expected-value` `--json`。需求池已下线，原 `req ls/show/active/inbox/close/edit/rm/history` 已移除，调用时提示改用 `good7ob idea` |
| `idea update <id>` | 修改（未给的字段保持不变）；`--release <发布ID>` 关联发布（须同产品且 planned / in_progress / awaiting_approval），`--clear-release` 解除（两者互斥） |
| `idea delete <id>` | 软删除（可用 `idea restore` 恢复） |
| `idea restore <id>` | 恢复：已删除 → 取消删除；已归档且未生成 PRD 会话 → draft |
| `idea status <id> <evaluating\|archived\|planning\|developing\|released\|validated>` | 状态流转（合法路径 draft→evaluating→approved→planning→developing→released→validated，任意态可→archived；released 通常由 Release 发布自动同步） |
| `idea reject <id> --reason <text>` | 驳回（evaluating → rejected） |
| `idea solution add <ideaId> --name <n>` | 添加方案；备注类 `--description` `--cost-note` `--cycle-note` `--effect-note`；结构化估算见下 |
| `idea solution update <ideaId> <solutionId>` | 修改方案（未给的字段不变；`--kpi` 整体替换 KPI 列表，`--clear-kpi` 清空） |
| `idea solution delete <ideaId> <solutionId>` | 删除方案 |
| `idea select <ideaId> <solutionId> --reason <text>` | 选定方案：Idea 变 approved，并在同一事务内生成 PRD 会话（想法 / 方案 / 决定理由作为首轮上下文）；`--rejected-reason <方案ID>:<原因>`（可重复，写入落选方案的 rejectionReason）；`--require-approval` 改为发起 `IDEA_DECISION` 审批，Idea 保持 evaluating，批准后才生成 PRD 会话 |
| `idea merge <id> --into <目标ID>` | 把本 Idea（源）并入目标：迁移方案/评论/附件/标签，源归档，并建立 duplicate_of 关联；要求同产品、双方 draft/evaluating、均无待审批决策 |
| `idea duplicates <id> [--limit N]` | 同产品内标题相似的 Idea（相似度 0–1）；`--limit` 1–20，默认 5 |
| `idea comment add <id> --text <t>` | 发表评论；`--parent <评论ID>` 回复同一 Idea 的评论；≤2000 字符 |
| `idea comment list <id>` | 评论列表（时间正序）；`-p/--page` `--page-size`（≤100） |
| `idea comment delete <id> <commentId>` | 删除评论（作者或组织 owner/admin） |
| `idea attachment add <id> --name <n> --url <u> --size <bytes>` | 登记附件元数据（文件须先经 `POST /file/upload2s3` 上传，把返回的 fileUrl 填到 `--url`）；`--content-type`；每个 Idea 最多 20 个，单个 ≤20 MiB |
| `idea attachment list <id>` | 附件列表 |
| `idea attachment delete <id> <attachmentId>` | 取消登记（不删 S3 对象；登记人或组织 owner/admin） |
| `idea tag set <id> --tags a,b,c` | **整体替换**标签集；最多 10 个、每个 1–30 字符；去空白、转小写、去重；`--tags ""` 清空 |
| `idea relation add <id> --to <ideaId> --type <t>` | 建立 `<id> —type→ to` 关联；`--type`：related\|duplicate_of\|blocks；同产品、不能自关联、重复报 1006 |
| `idea relation list <id>` | 双向关联列表（→ 本 Idea 指向对方，← 对方指向本 Idea） |
| `idea relation remove <id> <relationId>` | 删除关联（任一端 Idea 的成员均可） |

**方案结构化估算**（`idea solution add|update` 的可选参数，未给的不发送；全部在 CLI 侧先校验范围/小数位）：

| 参数 | 含义 / 限制 |
|------|------------|
| `--effort-frontend` `--effort-backend` `--effort-ai` `--effort-test` `--effort-pm` | 各角色人日，0–99999.9，1 位小数；`get` 里的「总人日」由后端按五项非空值求和，不能写入 |
| `--cost` | 预计总成本，0–9999999999.99，2 位小数 |
| `--cloud-cost` `--token-cost` `--maintenance-cost` | 云资源 / AI token / 维护成本，**每月**，2 位小数 |
| `--cycle-weeks` | 周期（周），0–999.9，1 位小数 |
| `--technical-risk` `--product-risk` `--confidence` | low\|medium\|high |
| `--estimation-source` | manual（默认）\|ai；ai 时 `get` 在可信度旁标 `[AI 估算]` |
| `--expected-effect` | 预期效果，≤2000 字符（与 ≤500 的 `--effect-note` 备注不同） |
| `--kpi "name:current:target:unit"` | 效果指标，可重复，最多 20 项；只有 name 必填（≤100），current/target ≤100，unit ≤20；各段内不能含冒号 |

`--source`：customer|feedback|pm|dev|ai|ops|bug|competitor|market|management；`--priority`：low|medium|high。
`--product` 缺省读环境变量 `GOOD7OB_PRODUCT_ID`。长度上限：标题/方案名 200，预期价值/方案备注 500，原因 1000，评论 2000。
`--url`（附件）形态：`https://<bucket>.s3[.-<region>].amazonaws.com/public/...`，无查询串 / `#` / 用户信息 / `..`；桶名由服务端配置，CLI 只校验形态。
所有命令支持 `--json`（删除类命令只输出确认行）；无确认提示。空值一律显示 `—`。
业务错误码（HTTP 200 + 非 200 `code`）：`1000` 缺参、`1001` 值非法、`1002` 不存在、`1006` 已存在（关联重复 / 已有待审批决策）、`1007` 状态不允许、`1008` 缺 id、`1009` 并发冲突（重试）、`2000` 无权限、`999/401` 未登录。

```bash
good7ob idea create --product 3 --title "订单导出" --source customer --priority high
good7ob idea status 12 evaluating
good7ob idea solution add 12 --name "前端导出" --cost-note "2 人天" --cycle-note "1 周"
good7ob idea solution add 12 --name "后端异步导出" --effort-frontend 2 --effort-backend 5 --effort-test 2 \
  --cost 30000 --cloud-cost 120 --cycle-weeks 3 --technical-risk medium --confidence medium \
  --expected-effect "对账耗时下降 60%" --kpi "对账耗时:5h:2h:小时"
good7ob idea get 12                                    # 方案并排 + 估算对比 + 决策
good7ob idea select 12 34 --reason "成本最低" --rejected-reason 35:周期过长   # → 生成 PRD 会话
good7ob idea select 12 34 --reason "成本最低" --require-approval             # → 待审批，Idea 仍是 evaluating
good7ob idea tag set 12 --tags backend,ai
good7ob idea duplicates 12 && good7ob idea merge 13 --into 12
good7ob idea comment add 12 --text "先做后端方案"
good7ob idea relation add 12 --to 15 --type blocks
good7ob idea update 12 --release 7 && good7ob idea list --product 3 --release 7 --tag backend
```

### A2：AI 生成方案、估算修正、变更集、效果复盘

契约见 api-0088 §4~§6（后端 PR #264）。所有命令支持 `--json`、无确认提示、空值显示 `—`，且在 CLI 侧先校验枚举 / 长度 / 范围（失败即退出码 1，不发请求）。

**AI 生成方案与估算修正**

| 命令 | 说明 |
|------|------|
| `idea generate <ideaId> [--count 2..4] [--hints <text>]` | AI 一次生成 2~4 个（默认 3）带估算的候选方案，单事务写入；仅 draft / evaluating 的 Idea（否则 1007）；`--hints` ≤1000 字符。**消耗 token / 月度配额**，客户端超时放宽到 180 s；超时时提示服务端可能仍在处理并已计费，先 `idea get` 核对再重试。输出标 `[AI 估算]`，附估算对比表、本次采用的修正系数、模型与 token 用量。AI 数值只是估算，须人工核对（`idea solution update`，可 `--estimation-source manual`）后再 `idea select` |
| `idea correction <productId>` | 产品的估算修正系数（人日 / 周期 / 成本）：已完成复盘中 实际 ÷ 预期 的均值，限幅 0.5~3.0；样本 <3 时系数恒为 1.000 并标「历史样本不足」 |

AI 错误码（调用失败时**无写入、不扣 token**）：`7101` 模型调用失败、`7102` 调用超时、`7103` 输出无法解析 / 字段不合法（服务端 msg 指出第几个方案的哪个字段）、`7104` 本月 API 配额用完、`7105` Token 余额不足（<15000）。

**变更集**（`idea change-set ...`）：把已批准 Idea 的选定方案落成「受影响对象清单」→ 审批 → Apply 成任务。状态：draft → impact_analyzed → pending_approval → approved → applied；draft / impact_analyzed / approved 可 cancel（`rejected` 为预留值，A2 不产生：审批被驳回 / 撤销后回到 impact_analyzed）。

| 命令 | 说明 |
|------|------|
| `idea change-set create <ideaId> --title <t> [--solution <id>] [--summary <s>]` | 创建 draft 变更集（Idea 须 approved / planning，否则 1007）；标题 ≤200、摘要 ≤2000；`--solution` 缺省取选定方案 |
| `idea change-set list [--idea <id> \| --product <id>] [--status <s>] [-p/--page] [--page-size]` | 倒序列表；`--idea` 与 `--product` 二选一（`--product` 缺省读 `GOOD7OB_PRODUCT_ID`）；`--status`：draft\|impact_analyzed\|pending_approval\|approved\|applied\|rejected\|cancelled；`--page-size` ≤100 |
| `idea change-set get <id>` | 详情 + 条目表（类型 / 变更 / 对象 / 说明 / 来源 / 可信度 / 是否已确认 / 生成的任务） |
| `idea change-set update <id> [--title <t>] [--summary <s>]` | 改标题 / 摘要（至少一个；仅 draft / impact_analyzed） |
| `idea change-set item add <id> --type <T> --kind <k> --description <d> (--object-id <n> \| --object-ref <r>)` | 加手工条目（加入即已确认）。`--type`：PRD\|FP\|RP\|UI\|API\|DB\|ARCH\|TEST_CASE\|TASK\|OTHER（不区分大小写）；`--kind`：add\|update\|remove；`--description` ≤1000；`--object-ref` ≤300；`--object-id` 与 `--object-ref` **至少给一个**（可同时给）；同一对象在同一变更集内只能有一条（1006） |
| `idea change-set item update <id> <itemId> [--type --kind --description --object-id --object-ref]` | 改条目（未给的不变，至少一个；不改确认状态）；仅 draft / impact_analyzed |
| `idea change-set item remove <id> <itemId>` | 删条目（软删除） |
| `idea change-set item confirm <id> <itemId> [--no]` | 确认条目；`--no` 取消确认。只有已确认条目会计入 submit / apply |
| `idea change-set analyze <id>` | 影响分析：沿追溯关系（≤2 跳）+ AI 建议**只追加**条目（均未确认）。AI 失败不报错，降级为仅追溯并打印 `⚠ 告警`；客户端超时同样放宽到 180 s |
| `idea change-set submit <id>` | 提交审批（须 impact_analyzed 且至少 1 个已确认条目）；打印审批单 ID，审批人 = 组织 owner / admin，走 `good7ob approval ...` |
| `idea change-set apply <id> [--module <id>]` | Apply（须 approved，原子且幂等）：为每个已确认条目建一个人工任务 + 追溯关系，Idea approved → planning。`--module` 缺省自动建 `Change <code>` 模块。打印任务列表、追溯条数、Idea 状态。**只生成任务与追溯，不会自动修改 PRD / UI / API / DB 文档** |
| `idea change-set cancel <id>` | 取消（审批中的须先撤销审批） |

**效果复盘**（`idea review ...`，每个 Idea 至多一条）：

| 命令 | 说明 |
|------|------|
| `idea review start <ideaId>` | 创建 / 刷新草稿：快照选定方案的预期，重新收集实际值（Idea 须 planning / developing / released；已完成的复盘不可刷新） |
| `idea review get <ideaId>` | 预期（AI 方案同时显示修正前原值）、实际、准确度（草稿实时计算，完成后冻结）、手工指标。实际值 `—` = 不可得（不是 0）；成本仅含人力成本（关联任务实际工时 × 预算人力费率），没有费率 / 关联任务 / 已记录工时时为 `—` |
| `idea review metrics <ideaId> [--metric "name:expected:actual:unit"]... [--clear-metrics] [--notes <n>]` | 填手工指标（**整体替换**，可重复，≤20）与备注（≤2000，`--notes ""` 清空）；至少给一项。`--metric`：只有 name 必填（≤100）；expected / actual 留空 = 不可得（如 `NPS:40::pts`），可为负数、≤4 位小数；unit ≤20；各段内不能含冒号；仅草稿可改 |
| `idea review complete <ideaId>` | 完成：冻结准确度，Idea released → validated，重算该产品的估算修正系数（Idea 须 released） |

A2 业务错误码在 A1 基础上：变更集 `1007`（创建要求 Idea approved / planning；改条目仅 draft / impact_analyzed；提交要求已确认条目；Apply 要求 approved 且未 Apply），`2000`（Apply 另要求 owner / admin 或创建人）；复盘 `1002` 表示尚无复盘（先 `idea review start`）。

```bash
good7ob idea generate 21 --count 3 --hints "面向中小企业，优先复用现有导出组件"
good7ob idea correction 12
good7ob idea select 21 41 --reason "成本最低"
good7ob idea change-set create 21 --title "订单导出落地" --summary "按方案 A 实施"
good7ob idea change-set item add 5 --type API --kind add --description "新增导出接口" --object-ref "POST /orders/export"
good7ob idea change-set analyze 5                       # 追加追溯 / AI 条目（未确认）
good7ob idea change-set item confirm 5 11               # 逐条确认；--no 取消
good7ob idea change-set submit 5 && good7ob approval get 8
good7ob idea change-set apply 5 --module 40             # 生成任务 + 追溯，不改文档
good7ob idea review start 21
good7ob idea review metrics 21 --metric "对账耗时:2:3:小时" --metric "NPS:40::pts" --notes "首月数据"
good7ob idea review complete 21                         # released → validated，重算修正系数
```

---

## workspace — 我的工作台

API 端点前缀：`/workspace`（需登录）。

### 待办队列（等待我处理的事项）

来源：我负责的等待态任务、未读消息、我能决定的审批、我所在组织的高风险产品、指派给我且未解决的缺陷（open / in_progress / reopen；缺陷被解决 / 关闭 / 转派后自动置 done）。
动作类型：`PLAN_APPROVAL` 计划审批 / `COMPLETION_APPROVAL` 完成审批 / `INFO_REQUEST` 信息请求 / `BLOCKED` 已阻塞 / `PAUSED` 已暂停 / `SYSTEM_ALERT` 系统提醒 / `REQUIREMENT_TRIAGE` 需求分诊（需求池已下线，不再产生新条目）/ `APPROVAL` 审批申请 / `RISK_ALERT` 风险预警 / `BUG_FIX` 缺陷修复（来源类型 `BUG`；`来源ID` 是缺陷 id，项目列即缺陷所属项目；优先级取严重度与优先级中更紧急者，两者都无法识别时为 —；无截止时间）。
状态：new / in_progress / waiting / snoozed / dismissed / done（到期的 snooze 读作 new）。

| 命令 | 说明 |
|------|------|
| `workspace queue` | 队列列表，默认新的在前；`-l/--limit` 1–200（默认 50）、`--status`（active｜snoozed｜dismissed｜done｜all｜new｜in_progress｜waiting，默认 active）、`--action-type`、`--product <id>`、`--sort newest｜score`（`score` = 按优先分从高到低，同分截止早的在前，无截止最后；先排序再取 `--limit`）。后端返回 `priorityScore` 时表格多一列「优先分」（0 显示 0，没有显示 `—`），旧后端不显示这一列 |
| `workspace queue counts` | 计数：活跃总数与各动作类型，以及已稍后 / 已忽略 / 已完成 |
| `workspace queue dismiss <id>` | 忽略（来源仍在时保持忽略；幂等；已完成的项不行） |
| `workspace queue done <id>` | 标记已处理（幂等） |
| `workspace queue reopen <id>` | 把已忽略 / 已稍后 / 已完成的项变回 new（对活跃项无操作） |
| `workspace queue snooze <id> --until <time>` | 稍后处理；`--until` 是 ISO 日期时间（`2026-09-20T09:00:00Z`、`2026-09-20T17:00:00+08:00`；**无时区按 UTC**）或相对时间 `+30m` / `+2h` / `+1d`；必须晚于现在且不超过 30 天；可对已稍后的项重设时间 |
| `workspace queue approve <id>` | 就地批准：审批申请 / 任务计划（会**同步恢复 Agent 执行**，可能较慢）/ 任务完成；`--comment` 可选（只对审批申请记录） |
| `workspace queue reject <id> --comment <text>` | 就地驳回；`--comment` 必填（不能为空白） |

`<id>` 是列表第一列 **ID（队列项 id）**，不是来源对象的 id（`来源ID` 列）。列表先显示各动作类型计数（总数与计数不受 `--limit` 影响，也不受 `--action-type` 影响），再列出事项表；已稍后的项在“到期/稍后”列显示 `稍后至 … UTC`，任务显示截止时间。
`approve` / `reject` 只对活跃项、且类型有就地审批（审批申请 / 计划审批 / 完成审批）；其他类型（阻塞、信息请求、风险预警、缺陷修复等）返回 `1007`，需到来源对象处理。成功后该项自动置 done。
`approve` 若客户端超时（默认 30 秒，Agent 执行可能更久），CLI 会提示服务端可能仍在处理，先用 `queue --status all` 核对，不要盲目重试。

### 总览与“我的”视图

| 命令 | 说明 |
|------|------|
| `workspace overview` | 一屏总览：队列计数、任务分组计数、开放任务最多的前 5 个产品、我的 AI 团队（各状态人数 + 最需要关注的员工）、最近动态；某一块加载失败时该块显示“（加载失败）”并在末尾列出 |
| `workspace tasks` | 不带 `--group`：开放任务摘要（今日 / 进行中 / 待审批 / 已逾期）+ 最紧急的几个（`-l/--limit` 1–50，默认 5） |
| `workspace tasks --group <g>` | 某分组一页：`today`｜`todo`｜`in_progress`｜`waiting`｜`blocked`｜`done`；`-p/--page`（默认 1）`--page-size`（1–100，默认 20）；各分组计数会重叠，不可相加 |
| `workspace products` | 我的产品卡片：我的开放任务、产品内阻塞数 / AI 执行中数、进度与风险；`--scope all｜owned｜participating｜following｜archived`（默认 all，最多 50 张；进度/风险只评估前 20 张，其余显示 —） |
| `workspace product follow <productId>` | 关注产品（幂等；仅产品所属组织的 active 成员） |
| `workspace product unfollow <productId>` | 取消关注（幂等，只影响自己） |
| `workspace orgs` | 我所在的组织：我的角色、成员 / AI 员工 / 产品 / 活跃任务数 |

所有命令支持 `--json`（`product follow|unfollow` 后端无返回，`--json` 输出 `{"productId":N,"following":true|false}`），无二次确认；空值一律显示 `—`（不会显示成 0）。
参数在 CLI 端先校验（枚举、范围、id 为正整数、snooze 时间），错误不发请求。`--group` 与 `--page/--page-size`、不带 `--group` 与 `--limit` 的组合被拒绝而不是被悄悄忽略。
业务错误码：`1000` 缺参、`1001` 值非法、`1002` 不存在（队列项不存在或不属于你 / 任务无待审批计划 / 产品不存在）、`1007` 状态不允许（对已完成 / 已忽略的项 dismiss·snooze，或该类型不能就地决定）、`1009` 已被他人处理（并发）、`2000` 无权限（审批需组织 owner/admin；任务门禁需责任人 / 创建人 / owner；关注非成员产品）、`400/999/401` 未登录。

```bash
good7ob workspace queue --status active --action-type PLAN_APPROVAL
good7ob workspace queue counts
good7ob workspace queue snooze 501 --until +2h          # 或 2026-09-20T17:00:00+08:00
good7ob workspace queue approve 501 --comment "LGTM"
good7ob workspace queue reject 502 --comment "范围不清，补充后重提"
good7ob workspace queue dismiss 503 && good7ob workspace queue reopen 503
good7ob workspace overview
good7ob workspace tasks --group waiting -p 2 --page-size 50
good7ob workspace products --scope following
good7ob workspace product follow 12
good7ob workspace orgs --json
```

### 我的 AI 团队 / AI 日报 / 下一步推荐（B2）

对应后端 `api-0089` §7–§9（`WorkspaceAiController`），都在 `/workspace` 下；只看自己所在组织（active 成员）的数据。

| 命令 | 说明 |
|------|------|
| `workspace ai-team [--status s] [--org <id>]` | 我的 AI 员工：状态（工作中 / 等待中 / 异常 / 空闲，异常会标注原因：有阻塞任务 / 最近工作记录失败）、当前任务（≤5，表里显示第一个 + `+N`）、排队任务数、累计统计（完成数、成功率、工时、tokens、说明充分度、被驳回数、阻塞次数）。`--status` `working｜waiting｜error｜idle｜all`（默认 all，不区分大小写）；`--org` 必须是你所在的组织（否则 `2000`）。各状态人数不受 `--status` 影响 |
| `workspace ai-team log <employeeId> [--from t] [--to t] [-p n] [--page-size n]` | 一个 AI 员工的时间线（新的在前）：工作记录 / 状态变更 / 评论 / 评审。`--from` / `--to` 为 `yyyy-MM-dd`（`--to` 取当天结束）或 `yyyy-MM-ddTHH:mm[:ss]`（服务器本地时间，无时区）；默认最近 7 天；两端都给时范围 ≤31 天且 `--from ≤ --to`；`--page-size` ≤100（默认 20） |
| `workspace daily-report [--date d]` | 读已保存的 AI 日报（默认今天；`--date` 为 `yyyy-MM-dd`，不能晚于今天）。**还没有 → `1002`，CLI 提示用 `daily-report generate` 生成**。输出来源（`template` 确定性 / `ai`）、生成时间、Markdown 全文；`--json` 另含结构化分节（`sections`） |
| `workspace daily-report generate [--date d] [--ai]` | 生成或**重新生成**该日期的日报（同一天只有一份，会替换已存的）。`--ai` 加一段 AI 叙述总结（AI 生成，需人工确认；配额不足 / 调用失败时降级为确定性日报并显示 `⚠ 未能使用 AI` 及原因）。带 `--ai` 时客户端超时 180 秒 |
| `workspace next-actions [-l n]` | 「现在先做哪几件事」：按得分排序（确定性规则、无 AI），每项给出得分、类型（队列项 / 任务）、队列项 / 任务 id、动作、优先级、到期时间和逐条理由（`--json` 另含机器可读的 `factors`）。`-l/--limit` 1–20（默认 5）。队列项可直接用 `workspace queue approve｜reject｜dismiss｜snooze <队列项id>` 处理 |

统计口径：累计值，只含执行者登记为 `emp:<员工id>` 的任务（默认 Agent、外部 Agent 名无法归属，不计入）；成功率 = 完成 /（完成 + 被驳回 + 阻塞），分母为 0 时显示 `—`；「说明充分度」是交给员工的任务说明是否充分，**不是员工质量评分**；`cost` 后端恒为 null（没有 token 单价来源），CLI 不显示成本列。
业务错误码：`400/999/401` 未登录、`1001` 参数不合法（status 未知、work-log 时间格式错 / 范围超 31 天、日报日期错或晚于今天）、`1002` 不存在（AI 员工不存在或不在你的组织里 / 该日期还没有日报）、`2000` `--org` 不是你所在的组织。
`--date` 的「不晚于今天」CLI 只拒绝比 UTC 明天还晚的日期（服务端按自己的时区判断「今天」，边界由服务端裁决）；`--from/--to` 等参数在调用 API 前于 CLI 端校验，错误不发请求。

```bash
good7ob workspace ai-team --status error
good7ob workspace ai-team log 7 --from 2026-09-12 --to 2026-09-19 -p 2
good7ob workspace daily-report --date 2026-09-18
good7ob workspace daily-report generate --ai
good7ob workspace next-actions --limit 10
good7ob workspace queue --sort score --limit 20
```

---

## release — 发布管理

API 端点前缀：`/forge/releases`（需登录 + 产品所属组织成员）。
状态：planned → in_progress → awaiting_approval → released（planned / in_progress 可 cancel → cancelled）。
批准/驳回发布走 `approval approve|reject`，不在这里。

| 命令 | 说明 |
|------|------|
| `release list --product <id>` | 该产品全部发布（不分页，新的在前）；`--status` |
| `release get <id>` | 详情；待审批时显示 `pendingApprovalId` |
| `release create --product <id> --name <n> --version <v>` | 创建（始终 planned，版本号在产品内唯一）；`--description` `--start` `--end`（`yyyy-MM-dd`） |
| `release update <id>` | 修改（未给的字段保持不变，仅 planned / in_progress）；`--name` `--version` `--description` `--start` `--end` |
| `release delete <id>` | 软删除并解除任务关联（仅 planned / cancelled） |
| `release start <id>` | planned → in_progress |
| `release request-approval <id>` | in_progress → awaiting_approval，同时创建一条 `RELEASE` 审批；`--description` 给审批人的说明 |
| `release cancel <id>` | planned / in_progress → cancelled |
| `release tasks <id>` | 该发布下的任务（状态、进度、项目、负责人） |
| `release tasks add <id> --task-ids 1,2,3` | 关联任务（幂等，全部成功或全部失败） |
| `release tasks remove <id> --task-ids 1,2,3` | 解除关联（只影响属于本发布的任务） |
| `release health <releaseId>` | Release 级 KPI：范围、基线、加权进度、阻塞、AI 贡献、速度与预计完成（口径 = 产品配置；`⚠` 提示同 `pm health`） |
| `release baseline <releaseId> [--note <text>]` | 把 Release **当前**范围存为新基线（追加式，只影响 Release 级，不动产品基线；备注 ≤500 字符） |

`--status`：planned|in_progress|awaiting_approval|released|cancelled。`--product` 缺省读 `GOOD7OB_PRODUCT_ID`。
`release health` / `release baseline` 走 `/progress/releases/{id}`（任一产品组织成员），错误码是进度模块的一套：`1001` 参数不合法、`1002` Release 不存在、`1008` 缺 id、`2000` 非成员（与 `/forge/releases` 的 `1006` / `1007` 不同）。
`--task-ids`：逗号分隔的正整数，去重后 1–200 个。名称 ≤200、版本号 ≤50 字符；`--end` 不得早于 `--start`。
`update` 传空字符串不会清空字段（后端把空值视为"不修改"）。所有命令支持 `--json`（`delete` 输出 `{"deleted":true,"id":N}`），无二次确认。
业务错误码：`1000` 缺参、`1001` 值非法（日期倒置 / 任务不存在或不属于该产品）、`1002` 不存在、`1006` 冲突（版本号重复 / 任务已属于另一个未取消的发布 / 已有待处理审批）、`1007` 状态不允许、`2000` 无权限、`999/401` 未登录。

> `--version` 注意：根命令 `-V/--version` 打印 CLI 版本。为让 `release create --version 1.2.0` 生效，`src/index.ts` 对根命令启用了 `enablePositionalOptions()`（根命令的选项只在子命令名之前生效）。

```bash
good7ob release create --product 12 --name "v1.2 发布" --version 1.2.0 --start 2026-10-01 --end 2026-10-15
good7ob release tasks add 7 --task-ids 101,102,103
good7ob release start 7
good7ob release request-approval 7 --description "测试通过，申请发布"   # → 输出新审批 ID
good7ob release baseline 7 --note "冻结范围"
good7ob release health 7
good7ob release get 7
```

---

## approval — 审批

API 端点前缀：`/approvals`（需登录 + 组织成员）。没有"创建审批"命令：申请由拥有目标对象的功能发起（发布用 `release request-approval`，PRD 用 `prd request-approval`）。
状态：pending / approved / rejected / cancelled。

| 命令 | 说明 |
|------|------|
| `approval list` | 我所在组织的审批（新的在前，分页）；`--status` `--target-type`（如 RELEASE、PRD，不区分大小写）`--target-id` `--product` `--mine` `-p/--page` `--page-size`（≤100，默认 20） |
| `approval get <id>` | 详情；显示我能否决定 / 撤销、决定人与意见、是否自批 |
| `approval approve <id> [--ack-blockers <判定 id>]` | 批准；`--comment` 可选。PRD 评审、修改提议的被审版本最新有效判定有未忽略的阻塞时，服务端拒绝（`1007`），命令行列出全部阻塞项（带证据）和判定 id；已知晓仍要批准（提议即合并）的，加 `--ack-blockers <判定 id>` 再批，审批记录写「带阻塞批准」/「带阻塞合并」（prd-0020 rp-forge-prd-0196，backend B3 #1786）。id 不是最新判定（期间有人补做或重新分析）时同样拒绝并给出新 id |
| `approval reject <id> --comment <text>` | 驳回；`--comment` 必填 |
| `approval cancel <id>` | 撤销（申请人或 owner/admin） |

`--mine`：只列**我能决定的** pending 申请（我是 owner/admin 且不是申请人；若我是唯一审批人，自己的申请也算），后端会忽略 `--status`，所以 `--mine` 不能与 pending 以外的 `--status` 同用。
`--product` 只是过滤条件，**不**读 `GOOD7OB_PRODUCT_ID`（否则会悄悄缩小"待我决定"的范围）。
决定权限：仅组织 owner/admin；申请人不能批准/驳回自己的申请，唯一例外是组织里没有其他审批人，此时批准会标记 `selfApproved`（CLI 会提示）。
业务错误码：`1000` 缺参（驳回没写意见）、`1001` 值非法、`1002` 不存在、`1007` 当前不能批准（PRD 有要确认的阻塞判定，见 `--ack-blockers`；或修改提议提交时的判定有阻塞，不能合并）、`1009` 已被处理（含并发的第二个决定者，用 `approval get` 看结果）、`2000` 无权限、`999/401` 未登录。所有命令支持 `--json`，无二次确认。

### PRD 审批（g7b #1061-D）

`{document-id}` 是 `forge_prd_documents.id`（与 `prd get`/`prd lock` 同一个 id）。批准/驳回/撤销走上面的通用 `approval approve|reject|cancel`——提交后用 `approval get <approvalId>` 看结果。

| 命令 | 说明 |
|------|------|
| `prd request-approval <document-id> [--description <text>] [--analyze-first]` | 提交该文档审批（仅会话所有者）；`--description` ≤2000 字。**默认不做 AI 分析、不扣 Credits**：草稿、待澄清、待评审都能直接提交，评审页标「未做 AI 分析」。`--analyze-first`：先做一次 AI 分析（扣 Credits，模型最长约 300 秒，超时后轮询审批状态），无阻塞才提交；结果未知时读当前版本的有效判定，说明下一步怎么做：当前版本已有有效判定时，再加 `--analyze-first` 重跑会复用它、不再扣费（backend #1794），没有时会分析一次、扣一次；超时后靠轮询确认已提交时，看不出这次是否复用，所以不说扣没扣费；输出分三种——「先做了 AI 分析并已提交」「已做 AI 分析，有阻塞，未提交」（PRD 退回待澄清，退出码 1）、额度不足（`4015 / 4031 / 4032`，没分析、没扣费、没提交，提示去掉 `--analyze-first` 直接提交） |
| `prd approval-status <document-id>` | 该文档最新一次审批状态（`none｜pending｜approved｜rejected｜cancelled`，仅所有者可查） |
| `prd approval-document <approval-id>` | 通过审批 id 只读查看 PRD 内容（申请人 / 该组织 owner-admin），显示 `⚠ 这不是最新版本`（当后端返回 `isLatest: false` 时） |
| `prd supplement-analyze <approval-id> [--dry-run] [--yes]` | 评审中对被审版本**补做** AI 分析（PRD 评审、修改提议审批都可以）。**扣点的人（或其组织额度）的 Credits，不扣发起人**；AI 员工的 Key 按现有归属记在签发人名下。只有发起人和有资格的评审人能做，AI 员工只能作为发起人；被审版本已有判定（不需要补做，退出码 0）、有人正在分析、审批不在待处理时不做；判定因改交付等级过期的算没有有效判定，可以补做（rp-forge-prd-0193）。须确认扣费：终端里会问，非交互环境加 `--yes`。`--dry-run` 只读：资格、有没有已有判定、会扣谁。同步等待（模型最长约 300 秒），超时后轮询评审页。不改 PRD 状态、不撤销审批单；补做出阻塞评审人仍可批准，但评审被撤回或打回后不改内容再提交，这条阻塞照样拦（rp-forge-prd-0196）。发起人自己补做时付费的就是发起人 |

业务错误码：`request-approval` — `1001` 说明超 2000 字、`1002` 文档不存在或不属于你、`1006` 已有待处理审批或该 PRD 正在做 AI 分析、`1007` 当前不能提交（PRD 不是草稿 / 待澄清 / 待评审、该版本最新的 AI 分析有阻塞、非最新版本 / 已锁定等，方括号里是服务端原因）、`2000` 非组织成员；`approval-document` — `1002` 审批不存在或不是 PRD 审批、`2000` 无权查看；`supplement-analyze` — `1001` 没带确认扣费、`1002` 不是 PRD 评审或修改提议审批、`1006` 已有判定或有人在分析、`1007` 审批已结束、`2000` 无权（审批不存在也是这条）、`4015 / 4031 / 4032` 额度不足（没扣费，评审照常）、`7101 / 7102` 模型不可用或超时（没扣费）。

提交评审和 AI 分析是两个独立动作（prd-0020 rp-forge-prd-0187～0196）：
- `prd analyze` 想提前知道质量时用：草稿、待澄清、待评审都能做。待评审只在当前版本没有**有效判定**时做（不进「AI 分析中」，无阻塞留在待评审，有阻塞退回待澄清），已有有效判定的跳过、不重复扣费。「有效判定」按后端 readiness 的 `gateFresh` / `staleReason`：判定针对当前版本，且之后没有出新版本、没有改交付等级（`DELIVERY_LEVEL_CHANGED`，改回原等级重新有效）、没有被评审打回（prd-0020 1.0.29 rp-forge-prd-0092、0190）。打回后的旧阻塞判定不再挡分析，但不改内容再提交时照样拦（rp-forge-prd-0098）。评审中要补做用 `prd supplement-analyze`。
- `prd proposal submit` 同一套规则：默认不做 AI 分析、不扣 Credits（审查页标「未做 AI 分析」，可以合并）；`--analyze-first` 提交时先判定（扣 Credits），有阻塞的提议不能合并。审查中补做的结论不拦合并。提议撤销后不带分析重提、被审版本已有以前的判定时，审查页显示那条判定（上次提交时做的），只作提醒，不拦合并，也不能再补做（rp-forge-prd-0121）。
- **AI 员工怎么选**：① 默认直接提交（不分析），省钱，由评审人判断；② 想提前知道质量，先 `prd analyze`（或 MCP `prd_analyze`），或提交时加 `--analyze-first`（MCP `analyzeFirst=true`），都扣该 Key 签发人（或其组织额度）的 Credits；③ AI 员工不能用 `approval approve` 批准评审，也不能作为评审人补做分析（只能作为发起人补做自己提交的那张）。

```bash
good7ob approval list --mine
good7ob approval list --target-type release --target-id 7 --status approved
good7ob approval approve 31 --comment "LGTM"
good7ob approval reject 31 --comment "范围不清，补充测试报告后重提"
```

---

## automation — 自动化

API 端点前缀：`/api/v1/orgs/{orgId}/automations`、`/api/v1/orgs/{orgId}/automation-settings`（prd-0135，backend #989）。
组织：`--org-id <id>`（或 `--org <id>`）→ `GOOD7OB_ORG_ID` → `config set org-id` → Key 只属一个组织时自动取（多个组织时报错并列出）。
定义状态：draft / enabled / paused / awaiting_approval / disabled。启用 = 授权：记录启用人与计费快照；组织开启「启用需审批」时启用 / 修改已启用的定义会进入审批（`approval` 命令组决定，`withdraw-approval` 撤回）。

| 命令 | 说明 |
|------|------|
| `automation list` | 组织的自动化（下次运行升序）；列：名称、状态、触发方式、下次运行、最近结果、项目；`--status` `--project` `--trigger` `--keyword` `-p/--page` `--page-size`（≤100） |
| `automation show <id>` | 详情：触发（含 cron / 时区）、运行窗口、窗口长运行的停止接单 / 硬截止 / 并发 / 预留、进行中长运行（阶段、等待原因、停止接单与硬截止倒计时）、自建限额、下次运行、最近结果、目标与当前匹配任务数、预算、计费与启用人、审批中 / 进行中运行、Runner 告警、最近 10 次运行（含跳过）与最近事件 |
| `automation create` | 新建草稿；必填 `--name` `--project` `--trigger cron\|periodic\|task-pool\|manual\|window-loop`，见下表 |
| `automation update <id> …` | 只改给出的字段（同 create 的选项）；先读当前定义，被改到的段整体回写 |
| `automation delete <id> [--yes]` | 删除（仅草稿 / 已停用，且无未结束运行）；非交互环境必须 `--yes` |
| `automation run <id> [--wait] [--wait-timeout <分钟>]` | 手动运行（已启用 / 已暂停，仅 owner/admin；window-loop 只由窗口自动触发，手动运行返回 `2702`）→ 运行 ID（= 执行计划 ID）、状态、任务；`--wait` 轮询直到 running 或未执行，最长一个宽限期 |
| `automation enable\|pause\|resume\|disable <id> [--reason]` | 启用 / 暂停 / 恢复 / 停用（仅 owner/admin）；启用后显示计费主体、单次上限与下次运行 |
| `automation withdraw-approval <id>` | 撤回审批中的启用 / 修改，回到原状态 |
| `automation preview --cron <expr> \| --every …` | 触发时刻预览（`trigger-preview`，不保存）：平台时间 JST、触发器时区、是否在 `--window` 内；`--timezone` `--count`（1-20，默认 5）。窗口长运行：`--trigger window-loop --window … --stop-accepting … --hard-deadline …`，列出每个窗口的开始 / 停止接单 / 硬截止 / 结束 |
| `automation draft list` | AI 员工自建任务落成的草案（新的在前）；`--automation-id` `--run-id` `--status pending\|approved\|rejected\|expired` `--limit`（1-200，默认 50）；`GET …/automations/task-drafts` |
| `automation draft approve <draftId>` | 批准草案并创建任务（`pending_agent`）；`POST …/task-drafts/{id}/approve`，无请求体；只能用人类 Key（AI 员工 Key 后端返回 `2703`），启用人或组织 owner/admin；幂等 |
| `automation draft reject <draftId>` | 驳回草案，不创建任务；同上 |
| `automation runs <id>` | 运行（= 执行计划）与被跳过的触发，新的在前；`--status` `-p` `--page-size` |
| `automation events <id>` | 定义事件（新建 / 修改 / 启用 / 暂停 / 审批 / 运行创建 / 跳过…） |
| `automation plans` | 「计划」：自动化 + 项目执行计划；`--source automation\|manual`（manual = 手动建的执行计划）`--status` `--project` `--trigger` `--keyword`；末尾显示待审批的自动化 / 运行数 |
| `automation settings get` | 组织设置：时区、启用需审批、每次运行需审批（生效值与来源）、审批超时、成员可编辑等 |
| `automation settings set` | `--timezone` `--[no-]require-enable-approval` `--[no-]require-run-approval` `--run-approval-timeout <1-168 小时>` `--[no-]member-can-edit`（仅 owner/admin，只发给出的项） |

create / update 的触发与目标选项：

| 选项 | 请求字段 |
|------|------|
| `--trigger cron --cron "0 22 * * 1-5"` | `trigger: {type: CRON, cronExpr}`（五段，两次触发间隔 ≥ 5 分钟） |
| `--trigger periodic --every daily\|weekly\|monthly --at HH:mm [--weekday mon,wed] [--day 1-28\|last]` | `trigger: {type: PERIODIC, periodic: {kind, time, weekdays\|monthDay}}`（星期 1=周一 … 7=周日） |
| `--trigger task-pool [--pool-interval 5-1440]` | `trigger: {type: TASK_POOL, poolMinIntervalMinutes}` |
| `--trigger manual` | `trigger: {type: MANUAL}`（只能 `automation run`） |
| `--timezone` `--window 22:00-06:00` `--window-weekday` `--grace 1-60` | `trigger.timeZone / window{start,end,weekdays} / graceMinutes`（窗口可跨午夜；`--window none` 取消） |
| `--trigger window-loop --window 22:00-06:00 --stop-accepting 05:30 --hard-deadline 06:00 [--max-concurrency 1-20] [--reserve-minutes 0-1440]` | `trigger: {type: WINDOW_LOOP, window, stopAcceptingAt, hardDeadlineAt, maxConcurrency, reserveMinutes}`（窗口、停止接单、硬截止必填，两个时刻须在窗口内且硬截止不早于停止接单，硬截止可等于窗口结束；`--stop-accepting` 等只用于 window-loop；update 只给其中一项时其余沿用当前值） |
| `--project <id>` `--max-tasks 1-20` / `--max-tasks-per-run` | `target: {type: TASK_FILTER, projectId, maxTasksPerRun}`（两个选项同一字段，只能给一个；window-loop 下上限 1000 = 整个长运行累计领取数） |
| `--spawn-max-per-run 1-1000` `--spawn-max-depth 0-3` `--spawn-max-priority low\|medium\|high` `--spawn-require-link true\|false` | `spawnLimits: {maxPerRun, maxDepth, maxPriority, requireLink}`（AI 自建任务限额，只发给出的字段；缺省取后端默认 1000 / 1 / medium / true；AI 员工 Key 不能写自动化，`2703`） |
| `--tags a,b` `--priority high,urgent` `--executor <AI 员工 ID>` 或 `--task-filter '<json>'` | `target.taskFilter: {labels, priorities, executorEmployeeId}`（二选一；`--task-filter none` 清空） |
| `--budget-tokens N` `--daily-budget-tokens N` | `budget: {runTokenBudget, dailyTokenBudget}`（`unlimited` = 不限；后端整段替换，只给一个时另一个按"不限"保存；单次 ≤ 当日） |
| `--billing org-pool\|byok` | `billing: {subject: ORG_POOL\|BYOK}` |

`--trigger event` 在 CLI 端直接拒绝（「第二期」，后端 EVENT 只能存草稿不能启用）。

业务错误码（`AutomationErrorEnum`，按消息里的 KEY 区分同码）：`1001` 参数不合法 / `EVENT_TRIGGER_PHASE2` 第二期、`1002` 不存在、`1006` 同名、`2004` 无权（owner/admin）、`2702` 状态不允许、`2703` AI 员工 Key 只读、`2704` 计费主体不可用、`2705` 目标无效、`2706` 触发器不合法、`2707` 有未结束运行不能删、`2708` 已有进行中运行、`2709` 预算用尽、`2710` 无可用 Runner、`2711` 无待执行任务、`2712` 无 DEV 岗位 AI 员工、`2724` 预算不合法（window-loop 下步骤超时不能超过由硬截止推导的运行时限）、`2726` 目标类型不支持。window-loop 的 `1001` 形如 `INVALID_FIELD: trigger.hardDeadlineAt: …`，原样附在提示后。草案命令另有：`1002` 草案不存在、`2000` 不是启用人也不是 owner/admin、`2702` 草案已不是待处理、`2703` AI 员工 Key。
退出码：0 成功；3 跳过 / 冲突（`2702 2708 2709 2710 2711`，以及 `run --wait` 未开始）；1 其他错误。所有命令支持 `--json`。

```bash
good7ob automation create --name "夜间开发" --project 7 --trigger cron --cron "0 22 * * 1-5" --tags auto --budget-tokens 200000 --daily-budget-tokens 1000000
good7ob automation update 12 --every weekly --weekday 1,3 --at 23:00
good7ob automation preview --every monthly --day last --at 23:00 --timezone Asia/Shanghai
good7ob automation run 12 --wait; echo $?      # 0 已开始 / 3 跳过或冲突 / 1 错误
good7ob automation plans --source manual
```

---

## trace — 追溯关系

API 端点前缀：`/forge/trace-links`（需登录 + 产品所属组织成员）。关系有方向：`source —linkType→ target`。
后端**不**校验来源/目标对象是否存在，由调用方保证。

| 命令 | 说明 |
|------|------|
| `trace create --product <id> --source-type <T> --source-id <n> --target-type <T> --target-id <n> --link-type <l>` | 创建；同一产品下相同的 (source, target, linkType) 重复返回 `1006` |
| `trace list --product <id>` | 查询（新的在前，分页）；`--source-type` + `--source-id`、`--target-type` + `--target-id`（各自必须成对）、`--link-type`、`-p/--page`、`--page-size`（≤200，默认 50） |
| `trace delete <id>` | 软删除（之后可重新创建） |

`--link-type`：derived_from|impacts|implements|verifies。类型代码 2–32 位字母/数字/下划线（如 IDEA、REQUIREMENT、TASK），不区分大小写，CLI 会转成大写再发送；来源与目标不能是同一个对象。
`--product` 缺省读 `GOOD7OB_PRODUCT_ID`。所有命令支持 `--json`（`delete` 输出 `{"deleted":true,"id":N}`），无二次确认。
业务错误码：`1000` 缺参、`1001` 值非法、`1002` 不存在、`1006` 已存在、`2000` 无权限、`999/401` 未登录。

```bash
good7ob trace create --product 12 --source-type IDEA --source-id 5 --target-type REQUIREMENT --target-id 9 --link-type derived_from
good7ob trace list --product 12 --source-type IDEA --source-id 5
good7ob trace list --product 12 --target-type TASK --target-id 101 --link-type implements
good7ob trace delete 3
```

---

## template — 模板中心

API 端点前缀：`/templates`（管理端 `/admin/templates`），设计见 `docs/documents/api/AI开发工具/api-0091-good7ob-template-center.md`。需登录，没有匿名接口。
模板类型（`--type`，不区分大小写，CLI 转大写）：PRD|PROJECT|TASK|UI|API|DB|TEST|ARCH|AI_PROMPT|AGENT_SKILL|WORKFLOW|RELEASE。
状态：模板 DRAFT → REVIEWING → PUBLISHED → SUSPENDED / ARCHIVED（REJECTED）；版本 DRAFT → REVIEWING → PUBLISHED → ARCHIVED。可见性 PUBLIC|ORGANIZATION|PRIVATE：PRIVATE / ORGANIZATION 提交后直接发布，PUBLIC 进入平台管理员审核（内容冻结）。
版本号一律 `x.y.z`（每段 1–6 位数字，按数值比较：1.10.0 > 1.9.0），新版本必须大于现有最高版本。

### 检索与浏览

| 命令 | 说明 |
|------|------|
| `template search` | 模板库（只含已发布且你可见的）；`-k/--keyword` `--type` `--category <id>` `--tag <name>`（可重复，须全部满足，≤10）`--industry` `--tech-stack` `--language` `--platform` `--pricing` `--min-rating <0-5>` `--author <userId>` `--official` / `--no-official` `--sort latest\|popular\|rating\|installs` `-p/--page` `--page-size`（1–50，默认 20） |
| `template get <id> [--version x.y.z]` | 详情 + 已发布版本的内容 / 变量 / 依赖；带 `--version` 时改为显示该版本（同 `version get`） |
| `template mine` | 我创建的（任意状态）；`--status` `--type` `-p` `--page-size` |
| `template org <orgId>` | 组织模板（成员看到库的可见范围，owner/admin 另见草稿 / 被驳回 / 已归档）；同上筛选 |
| `template favorites` | 我收藏且仍在库中的 |
| `template categories [--type T]` | 分类树（每个类型一个根） |
| `template tags` | 热门标签；`--kind GENERAL\|INDUSTRY\|TECH_STACK\|LANGUAGE\|PLATFORM` `-k/--keyword` `--limit`（1–100，默认 50） |

未评分的模板评分显示 `—`（后端对无评价返回 0.00，不是 0 分）。`content` 很长时文本输出只显示前 60 行，完整内容用 `--json`。

### 创建、维护与生命周期

| 命令 | 说明 |
|------|------|
| `template create --name <n> --type <T>` | 创建个人模板（`--org <orgId>` 为组织模板，须是 owner/admin）；`--description`（≤2000）`--category` `--visibility`（默认 PRIVATE；ORGANIZATION 必须带 `--org`）`--tags a,b`（≤10 个，每个 1–30 字符）`--license PERSONAL\|ORGANIZATION\|COMMERCIAL\|ENTERPRISE`；带 `--content-file` / `--content` 时同时建首个 DRAFT 版本（`--version` 默认 1.0.0，`--changelog` `--variables-file` `--compatibility-file`），只给 `--version` / `--variables-file` 而没有内容会被 CLI 拒绝 |
| `template update <id>` | 修改元数据（未给的字段不变）：`--name` `--description` `--category` `--visibility` `--tags`（整体替换）`--clear-tags` `--license` `--resubmit-for-review`（把已发布但从未过审的模板改为 PUBLIC 时必须带，模板与版本退回 DRAFT 重新审核） |
| `template delete <id>` | 软删除（仅 DRAFT / ARCHIVED 且没有实例） |
| `template archive <id>` / `unarchive <id>` | 归档（DRAFT / REJECTED / PUBLISHED）/ 恢复（有已发布版本 → PUBLISHED，否则 DRAFT） |
| `template favorite <id>` / `unfavorite <id>` | 收藏 / 取消收藏（幂等，输出当前收藏数） |

### 版本、提交、差异与依赖

| 命令 | 说明 |
|------|------|
| `template version add <id> --version x.y.z (--content-file f.json \| --content '<json>')` | 新建 DRAFT 版本；`--changelog`（≤5000）`--variables-file v.json`（≤50 个变量）`--compatibility-file k.json`（对象 ≤4 KB） |
| `template version update <id> <version>` | 编辑 DRAFT 版本（未给的不变；content 与 variables 会一起重新校验）；参数同上，至少一项 |
| `template version list <id>` | 版本列表（不含内容；非管理者只见发布过的版本） |
| `template version get <id> <version>` | 版本详情：审核结论、依赖、变量、内容 |
| `template version delete <id> <version>` | 删除 DRAFT 版本（释放版本号） |
| `template version submit <id> <version>` | 提交发布：PRIVATE / ORGANIZATION → PUBLISHED；PUBLIC → REVIEWING |
| `template diff <id> <from> <to>` | 两个版本的内容 / 变量差异（新增 `+` / 修改 `~` / 删除 `-`，每类最多 200 条，过多时提示已截断） |
| `template dependency list <id> <version>` | 依赖列表（对你不可见的被依赖模板名称显示 `—`） |
| `template dependency set <id> <version> --file deps.json` | **整体替换**（≤20，仅 DRAFT）：`[{"requiredTemplateId":7,"minVersion":"1.0.0","kind":"requires"}]`，也可写成 `{"dependencies":[…]}`；`kind` 为 requires（默认）或 optional |
| `template dependency add <id> <version> --template <id>` | 新增一条；`--min-version` `--kind` |
| `template dependency rm <id> <version> <dependencyId>` | 删除一条 |

**本地校验（上传前，与服务端同口径）：** `content` 必须是 JSON 对象，序列化后 ≤1 MB，嵌套 ≤32 层，全部值 ≤50,000 个，单个数组 / 对象 ≤10,000 个元素；`variables` 必须是数组且 ≤50 个；文件只接受普通文件（目录 / 设备 / 管道会被拒绝，读取上限 8 MB）；超大数字（如 `1e999`）会被拒绝，避免被静默改成 null。深度炸弹这类输入在解析前就被迭代扫描拦截，不会发出请求。各类型 `content` 的字段结构、变量的名称 / 类型规则由服务端校验（1001，消息以 JSON 路径开头，如 `content.tasks[2].name: 不能为空`）。`--content-file` 与 `--content` 互斥。

### 评价

| 命令 | 说明 |
|------|------|
| `template review add <id> --rating <1-5>` | 评价（已评价则覆盖）；`--comment`（≤1000）。只有安装 / 使用过该模板的用户可评，且不能评价自己的模板（`2000`） |
| `template review get <id>` | 我对该模板的评价（`GET /templates/{id}/reviews/mine`）；还没评价过输出「你还没有评价过」，`--json` 输出 `null` |
| `template review list <id>` | 评价列表（最新在前）；`-p` `--page-size` |
| `template review rm <id>` | 删除自己的评价（之后可重评） |

### 模板包

一组模板的命名集合，本身没有内容，不单独审核。条目 ≤30；发布要求所有条目都是 PUBLISHED 且可见范围不小于包。

| 命令 | 说明 |
|------|------|
| `template package create --name <n>` | 建 DRAFT 包；`--description` `--visibility` `--org <orgId>` `--item <templateId>[:<约束>]`（可重复）。约束：`*`（默认）\| `x.y.z` \| `^x.y.z` \| `~x.y.z` \| `>=x.y.z` |
| `template package get <id>` | 详情与条目（看不到的模板只显示 id 与约束，其余 `—`） |
| `template package update <id>` | 修改（未给的不变）：`--name` `--description` `--visibility`；`--item` **整体替换**条目，`--clear-items` 清空 |
| `template package delete <id>` | 软删除（仅 DRAFT / ARCHIVED） |
| `template package list` | 包库；`-k/--keyword`，或 `--mine` / `--org <orgId>`（后两者不能与 `--keyword` 同用），`-p` `--page-size` |
| `template package publish <id>` / `archive <id>` | 发布 / 归档 |

### 安装、实例化与升级提示

模板 → 真实业务对象。后端 `POST /templates/{id}/instantiate` 在**同一个事务**里完成依赖安装、渲染、创建对象、记录实例，任何一步失败整体回滚。渲染只做文本替换：内容里 `{{name}}`（花括号内可有首尾空格）被替换成变量值，**单趟、不嵌套**（替换进去的值不会再被展开），只替换字符串值、不替换键，没有表达式、不求值。

| 命令 | 说明 |
|------|------|
| `template install <id>` | 安装（幂等；评价资格的来源之一）；`--org <orgId>` 装到组织范围（须是活跃成员，默认个人范围）`--version x.y.z`（须发布过，默认当前已发布版本）`--with-deps` 把缺失 / 过旧的可安装依赖同事务装上。输出「已安装 / 已是安装状态（未变化）」、有新版本时提示、依赖检查表 |
| `template uninstall <id> [--org <orgId>]` | 卸载（软删除，**保留实例**；没装过也成功，提示未变化） |
| `template installed` | 我的安装（个人 + 我所在组织，最近的在前）；`--org` `-p` `--page-size`。模板已不可见时显示 `（已不可见）` 与 `—` |
| `template use <id> --org <N> --product <N>` | 实例化。`--version x.y.z` `--module <id>` `--suite <id>` `--start <yyyy-MM-dd>` `--end <yyyy-MM-dd>` `--var name=value`（可重复）或 `--vars-file vars.json`（二选一）`--with-deps` `--dry-run` `--out <file>` `--force` `--idempotency-key <key>`。**幂等**：每次都会带幂等键（不给就自动生成 UUID），超时 / 网络错误后用**同一个键**重试，服务端返回首次结果而不重复创建（键限 `A-Za-z0-9_.:-`、≤64，每用户唯一，同键换模板 `1001`）；超时错误信息里会打印该键。输出实例、产出对象（类型 / ID / 名称 / 引用）与 warnings；文档型模板（UI / API / DB / ARCH / AI_PROMPT / AGENT_SKILL）直接打印渲染出的正文，`--out` 改写入文件 |
| `template use <id> … --dry-run` | **预演，不创建任何东西**：只发 GET（模板 + 版本、`dependencies/check`），按该版本的变量定义在本地校验变量（类型 / 必填 / enum / ≤5000 字符 / ≤50 个）、补全默认值，本地单趟渲染（≤2 MB）并显示「将创建什么」。列出会导致失败的问题（缺必需依赖、TASK 缺 `--module`、RELEASE 渲染出的 version 为空、模板未发布…）与被忽略的选项；`--json` 含 `ready` / `issues` / `variables`（规范化后的值）/ `renderedContent`。组织成员资格、产品 / 模块 / 用例目录归属、渲染结果的类型结构校验只有服务端能判断，输出会明说「未验证」 |
| `template deps <id>` | 依赖检查（只读）：每个依赖的类型 / 最低版本 / 已装版本 / 最新发布 / 状态（OK、缺失、过旧、不可用）/ 可安装 / 深度 / 被谁依赖；`--org` `--version` |
| `template instances` | 我创建的实例（最新在前，不含渲染结果）；`--template <id>` `--type <T>` `--org` `--product` `--package <id>` `-p` `--page-size` |
| `template instance <id>` | 一个实例：变量、产出对象、渲染结果（文档全文；结构化内容只显示前 60 行，完整用 `--json`）；`--out <file>` `--force` |
| `template package use <packageId> --org <N> --product <N>` | 一次实例化整个包（按条目顺序、**整包一个事务**，任何一项失败整包回滚，合计创建 ≤1000 个对象）。`--module` `--suite` `--start` `--end` 是各条目的默认值；`--var` / `--vars-file` 是**共享变量**（只投给定义了该名字的模板，没有任何条目定义的名字服务端 1001）；`--item <templateId>:<name>=<value>`（可重复）覆盖某个条目的变量，按该模板自己的定义严格校验；`--item-opt <templateId>:<module\|suite\|start\|end>=<值>`（可重复）逐项覆盖 module/suite/日期（优先于默认值）；`--with-deps`；`--idempotency-key <key>` 同 `template use`（重试返回首次的整包结果，warnings 不保留） |
| `template upgrade <instanceId>` | 升级提示（只读）：当前版本 / 最新已发布版本，有新版本时显示差异（新增 `+` / 修改 `~` / 删除 `-`，同 `template diff`），并说明「**已有实例与它创建的业务对象不会被自动修改**；如需使用新版本，请用新版本重新实例化」。模板已下架 / 归档 / 不可见时显示原因 |
| `template upgrade <instanceId> --preview` | 用实例**保存的变量**（`--var` / `--vars-file` 可覆盖）渲染目标版本（`--version x.y.z`，默认最新已发布），**不创建对象、不改实例**；新版本新增的必填变量没有值时服务端 1001 并指出变量名；`--out` `--force` |

每种类型的目标选项：`TASK` 必须 `--module`（产出 `TASK_BATCH`）；`PROJECT` 无（建一个模块 + 任务）；`RELEASE` 可选 `--start` / `--end`（渲染出的版本号不能为空，同产品重复 1006）；`TEST` 可选 `--suite`；`PRD` 可选 `--module`；`WORKFLOW` 无；文档型无。不适用的选项服务端忽略（`--dry-run` 会提示）。上限：任务 ≤200、用例 ≤500、阶段 ≤50、包条目 ≤20、渲染结果 ≤2 MB。

**本地校验（任何请求之前）：** id 为正整数；日期为 `yyyy-MM-dd` 且是真实日期，`--end` 不早于 `--start`；变量名 `^[A-Za-z][A-Za-z0-9_]{0,49}$`，值 ≤5000 字符且不含 NUL，≤50 个，`--var` 不能重名，`--var` 与 `--vars-file` 不能同用；`--vars-file` 必须是普通文件、≤1 MB、JSON 嵌套 ≤32 层（迭代扫描，深度炸弹不会进入 `JSON.parse`），是扁平对象 `{"名称": 标量}`，**数字不接受指数写法**（`1e5`、`1e100000` 都拒绝）。number 类型的变量只接受普通小数（`12`、`-3.5`；整数部分与小数部分各 ≤30 位）；写不进 JS 双精度的数请在文件里写成字符串。

**`--out` 的安全规则：** 目标目录必须已存在；已存在的文件默认**不覆盖**（要覆盖须 `--force`）；只写普通文件（目录、符号链接、管道 / 设备一律拒绝，即使带 `--force`）；路径在**发请求之前**检查（不会「对象建好了但结果没法保存」），写入时再用 `O_EXCL` / `O_NOFOLLOW` 原子复查。文档型写正文，其他类型写渲染后的 JSON。若对象创建后写文件失败，仍会先打印结果，再报错并以非 0 退出。

**超时与重试：** 实例化是事务性的，但**不是幂等的**（重复调用会再建一份）。客户端超时（120 秒）或网关 502 / 503 / 504 时提示「服务端可能已执行，请先用 `template instances` 核对，勿盲目重试」。业务错误（HTTP 200 + 非 200 `code`）不带此提示。

T2 错误码含义：`1000` 缺 `--org` / `--product` / TASK 缺 `--module`；`1001` 变量缺失 / 未知 / 类型不符、目标模块或用例目录不属于该产品、渲染结果不合法或超 2 MB、超出数量上限；`1002` 模板 / 版本 / 包 / 实例不存在或不可见，**或产品不存在 / 不属于该组织**（不区分二者）；`1003` 非免费；`1006` RELEASE 版本号重复；`1007` 未发布 / 已下架 / 已归档、缺必需依赖（可加 `--with-deps`）、包条目不满足版本约束、该类型暂无实例化处理器；`2000` 不是目标组织的活跃成员。

### 生效模板与模式设置

API 端点：`/templates/settings`（prd-0091 FP-23）。每个范围（组织 / 项目 / 产品 / 个人 / AI 员工）按类型设置「生效模板」，组织、项目、产品层另有模式 `enforce`（强制）/ `recommend`（推荐），个人与 AI 员工没有模式。下面三条命令共用：`--scope org|project|product|user|ai-employee`、`--id <范围对象 id>`（user 不用；org 可只写 `--org`）、`--org <组织 id>`（project / product / ai-employee 必填）。类型 `--type` 为 TASK|PRD|UI|API|DB|ARCH|OTHER|TEST|RELEASE（不区分大小写）；项目只有 TASK，产品没有 TASK。

| 命令 | 说明 |
|------|------|
| `template setting get --scope <s> [--id <id>] [--org <orgId>] [--type T]` | 各类型的本层设置、模式，以及当前**最终生效**结果（生效层：组织强制 / 项目·产品强制 / 项目·产品推荐 / 个人 / 组织推荐 / 未设置；模板、版本、模式）。组织已强制该类型时标「组织已强制，只读」并列出组织所选模板；本层设置失效（模板下架等）标「已失效，视为没设」；被跳过的强制层也会列出。`--json` 原样输出 |
| `template setting set --scope <s> ... --type T --template <id> [--mode enforce\|recommend]` | 设置或替换；不带 `--mode` 时沿用已有模式，新设置默认 recommend；个人与 AI 员工带 `--mode` 会在本地被拒 |
| `template setting clear --scope <s> ... --type T` | 清除（幂等） |

写权限：组织、项目、产品、AI 员工仅组织 owner/admin；个人仅本人；读权限为组织成员 / 本人。错误码提示：`2000` 没有权限（需组织 owner/admin）；`1007` 组织已强制，项目 / 产品不能改；`1001` 类型 / 范围 / 模板不符（原样带上后端消息）；`1002` 对象不存在或不属于该组织。个人产品、个人项目（无组织）不支持设置。

### 管理端审核（平台管理员）

| 命令 | 说明 |
|------|------|
| `template admin reviews` | 待审核队列（先提交的在前）；`-p` `--page-size` |
| `template admin list` | 全部模板（用于下架 / 恢复）；`--status` `-k/--keyword` |
| `template admin show <versionId>` | 审核详情：模板 + 该版本的内容 / 变量 / 依赖 |
| `template admin approve <versionId> [--comment <t>]` | 批准：版本成为已发布版本，旧版本归档 |
| `template admin reject <versionId> --reason <t>` | 驳回（理由必填，≤1000）：版本退回 DRAFT，作者可修改后重提 |
| `template admin suspend <templateId> --reason <t>` | 下架已发布模板（理由必填）：不再出现在库中、不可实例化，已有实例保留 |
| `template admin unsuspend <templateId> [--reason <t>]` | 恢复上架 |

**认证：** 管理端只接受管理员身份的 Bearer token（Cognito 管理员池 ID token，或 `userType=admin` 的 JWT）。CLI 目前没有单独的管理员凭证配置，只发送已配置的那一个 token，普通 api-key / MCP key 会得到 HTTP 403（`Access denied: admin privileges required`），此时 CLI 会附上指引。需要时用环境变量临时覆盖：`GOOD7OB_API_KEY=<管理员 token> good7ob template admin reviews`。

所有命令支持 `--json`（各 `delete` 输出 `{"deleted":true,"id":N}`；`use --dry-run` 输出 `{"dryRun":true,"ready":…}`），无二次确认。列表命令输出 `共 N 条，第 p/n 页`；接口没有的值统一显示 `—`。
业务错误码：`1000` 缺必填、`1001` 值非法（含内容 / 变量校验失败）、`1002` 不存在**或对你不可见**（私有模板不可见时同样是它）、`1003` 商业化未开放（只能创建免费模板）、`1006` 已存在（同名 / 版本号 / 依赖 / 包条目重复）、`1007` 状态不允许、`1009` 已被处理或并发冲突、`2000` 无权限、`999/401` 未登录。模板内容是**不可信输入**，CLI 只按文本显示，并去掉终端控制字符。

> `--version` 注意：`template create` / `template version add` / `template get` / `template install` / `template use` / `template deps` / `template upgrade --preview` 的 `--version` 与根命令 `-V/--version` 同名；靠根命令的 `enablePositionalOptions()`（选项只在子命令名之前生效）才不会被吞掉。

```bash
good7ob template search -k 登录 --type TASK --tag Vue --tag 认证 --min-rating 4 --sort popular
good7ob template get 4
good7ob template create --name "登录流程" --type TASK --tags vue,auth --content-file tasks.json --version 1.0.0
good7ob template version add 21 --version 1.1.0 --content-file tasks.json --variables-file vars.json --changelog "补充估时"
good7ob template diff 21 1.0.0 1.1.0
good7ob template dependency set 21 1.1.0 --file deps.json
good7ob template version submit 21 1.1.0          # PUBLIC → REVIEWING，等待平台管理员
good7ob template review add 4 --rating 5 --comment "省了一天"
good7ob template package create --name "Web 起步包" --item 4:^1.0.0 --item 9
good7ob template deps 4 --org 3                     # 依赖检查
good7ob template use 4 --org 3 --product 9 --module 55 --var feature=登录 --dry-run   # 预演，不创建
good7ob template use 4 --org 3 --product 9 --module 55 --var feature=登录 --with-deps
good7ob template use 8 --org 3 --product 9 --var title=登录接口 --out ./api.md        # 文档型：正文写入文件
good7ob template package use 5 --org 3 --product 9 --module 55 --var project_name=商城 --item 4:owner=张三 --item-opt 4:module=56 --item-opt 7:suite=3
good7ob template instances --product 9 && good7ob template instance 31
good7ob template upgrade 31 && good7ob template upgrade 31 --preview --var owner=张三
GOOD7OB_API_KEY=<管理员 token> good7ob template admin reviews
GOOD7OB_API_KEY=<管理员 token> good7ob template admin reject 9 --reason "缺少描述"
```

---

## pm activity — 任务 / 项目动态

API 端点：`GET /progress/tasks/{id}/activities`、`GET /progress/projects/{id}/activities`、`POST /progress/tasks/{id}/activities`、`DELETE /progress/tasks/{id}/activities/{activityId}`（prd-0092 FP-6，`api-0092`，删除见 `rp-pm-activity-0047`）。动态基本是 append-only：没有编辑接口，系统自动产生的动态不能删；只有自己手动写的 NOTE / REPORT_UPLOADED 可以用 `delete` 物理删除（写错的内容也可以再写一条 NOTE 说明）。

| 命令 | 说明 |
|------|------|
| `pm activity --project <id>` \| `--task <id>` | 项目 / 任务动态（新的在前）。**两者必须且只能指定一个**。分页模式：`-p/--page`（默认 1）、`--page-size`（1–200，默认 20） |
| `pm activity ... --since <id> [--limit n]` | **游标模式**：只取 `id > since` 的动态（`--since 0` 从头开始），`--limit` 1–200（默认 50）；不能与 `--page/--page-size` 同用，`--limit` 也只在游标模式有效 |
| `pm activity --project <id> [--type a,b] [--actor USER\|AGENT\|SYSTEM]` | 只支持 `--project` 的过滤：`--type` 逗号分隔的动态类型（不区分大小写，CLI 转大写去重后作 `types` 发送）；`--actor` 来源类型 |
| `pm activity post --task <id> --summary <text> [--type NOTE\|REPORT_UPLOADED] [--url <https-url>]` | 写一条手动动态：`--summary` 必填 ≤500 字符；`--type` 默认 `NOTE`；`--url` 必须 `https://` 开头，存入 `metadata.url` |
| `pm activity delete <动态号> --task <任务号> [--json]` | 删除自己写的手动 NOTE / REPORT_UPLOADED（物理删除，不可恢复）；`<动态号>` 与 `--task` 都必填且是正整数；系统自动动态、别人或 AI 员工写的动态 → `2000` / `1001`；动态不在该任务下按不存在处理（`1002`）；输出被删动态的摘要，`--json` 输出其完整内容 |

文本输出为表格（ID、时间、来源、渠道、类型、任务、摘要）+ 表尾 `nextSinceId=… hasMore=…`（下一次 `--since` 直接用 `nextSinceId`）；来源列显示 `actorName`，没有名字时显示 `actorType:actorId`。摘要 / 来源 / 任务名等用户文本经 `stripControl` 剥离控制字符；`--json` 原样输出响应（`{items, nextSinceId, hasMore}` / 新建的 ActivityVo）。
业务错误码：`1000` 缺参、`1001` 参数不合法（类型 / actorType 未知、sinceId / limit 越界、summary 超长、url 非 https）、`1002` 任务 / 项目不存在或不属于你所在的组织、`2000` 无权限（AI 员工能力范围不含 `task_read` / `comment`，或任务在其产品范围之外）、`999/401` 未登录。所有参数在调用 API 前于 CLI 端校验，错误不发请求。

```bash
good7ob pm activity --project 1
good7ob pm activity --project 1 --since 0 --limit 100 --type HANDOFF,NOTE --actor AGENT
good7ob pm activity --task 7 -p 2 --page-size 50
good7ob pm activity --project 1 --since 120 --json
good7ob pm activity post --task 7 --summary "已联调完成，等待验收"
good7ob pm activity post --task 7 --type REPORT_UPLOADED --summary "测试报告" --url https://files.example.com/r.pdf
good7ob pm activity delete 13492 --task 7
```

---

## whoami — 当前身份

API 端点：`GET /api/v1/me/actor`（prd-0092 rp-org-ai-emp-0069）。显示配置的 Key 以谁的身份行事：人类用户（`USER`）或 AI 员工（`AGENT`）。

| 命令 | 说明 |
|------|------|
| `whoami` | 身份（actorType）、用户 ID（员工 Key 时为签发人，数据权限沿用其组织身份）、渠道；员工 Key 另显示员工 ID、昵称、组织、MCP 角色、能力列表、产品范围（空 = 不限） |

`--json` 原样输出。

```bash
good7ob whoami
GOOD7OB_API_KEY=g7b_sk_... good7ob whoami --json
```

---

## org ai-employee — AI 员工 Key 与档案

API 端点前缀：`/api/v1/orgs/{orgId}/ai-employees/{id}`（prd-0092 FP-8 / FP-9；签发 / 重生成 / 停用 / 启用 Key 与改档案仅组织 owner/admin）。员工列表 / 状态等见 `org` 其它命令与 `workspace ai-team`。

| 命令 | 说明 |
|------|------|
| `org ai-employee key issue <orgId> <employeeId>` | 签发该员工的 CLI/MCP Key（`POST .../key`）。**完整 Key 只在响应里返回一次**：CLI 打印一次并附 `good7ob config set api-key <key>` 提示，之后只能看到前缀。一个员工同时最多一把 active Key，再次签发使旧 Key `revoked` |
| `org ai-employee key regenerate <orgId> <employeeId>` | 重新生成（`POST .../key/regenerate`），旧 Key 立即失效；输出同上 |
| `org ai-employee key disable\|enable <orgId> <employeeId>` | `PATCH .../key/status {status: disabled\|active}`。员工被停用时其 Key 自动停用，重新启用员工**不**自动恢复 Key |
| `org ai-employee profile <orgId> <employeeId> [--nickname s] [--role VIEWER\|DEVELOPER\|MANAGER] [--tools a,b] [--products 1,2]` | `PATCH .../{id}`，只发送给出的字段（至少一项）。`--nickname` ≤50 字符；`--role` 不区分大小写；`--tools` 能力代码（见 `capabilities`），`--products` 产品 id（去重），两者任一给出即发送 `capabilityScope`；`--tools ""` / `--products ""` 清空（产品为空 = 不限） |
| `org ai-employee capabilities <orgId>` | 能力目录（代码、名称、是否仅 MANAGER、说明），供 `--tools` 取值 |

所有命令支持 `--json`（`key issue/regenerate` 输出 `{rawKey, keyPrefix, status, createdAt}`，同样只此一次）。
业务错误码：`1000` 缺参、`1001` 参数不合法（角色 / 能力项未知、产品不属于该组织、昵称超长）、`1002` 组织或 AI 员工不存在或不属于你、`1007` 当前状态不允许（员工已停用 / Key 已吊销）、`2000` 该 AI 员工无权执行此操作或你不是组织 owner/admin、`999/401` 未登录。

```bash
good7ob org ai-employee capabilities 58
good7ob org ai-employee profile 58 7 --nickname "Cursor Agent" --role DEVELOPER --tools task_read,task_write,comment --products 10,11
good7ob org ai-employee key issue 58 7          # prints the raw key once
good7ob org ai-employee key regenerate 58 7
good7ob org ai-employee key disable 58 7 && good7ob org ai-employee key enable 58 7
```

---

## heartbeat — 本地 Agent 在线心跳

让网站上的 AI 员工在本地 Agent 运行时显示「工作中」而不是「空闲」（prd-0092 FP-17）。**只接受 AI 员工的 Key**（员工取自 Key；用 `good7ob whoami` 确认身份是 AI 员工）。

| 命令 | 说明 |
|---|---|
| `heartbeat start [--pid <pid>] [--runner-id <id>] [--slots <n>] [--env <tags>]` | 先上报一次，再启动后台循环（每 30 秒），监视的 Agent 进程退出时循环自行结束；同一进程已有循环则不重复启动。`--pid` 默认是父进程，在 hook 脚本里要显式传长期存活的 Agent 进程。Key 被拒绝（401 / 403 / 404 / 非员工 Key）时报错且不启动。带 Runner 参数时心跳同时续 Runner 在线键与租约（prd-0136 `rp-auto-sched-0010`） |
| `heartbeat stop [--pid <pid>]` | 停止该 Agent 的循环；本机没有其他会话在为同一员工上报时才立即下线。Runner 循环总是带 `?runnerKey=&runnerId=` 下线（释放未领取的分配） |
| `heartbeat beat [--runner-id <id>] [--slots <n>] [--env <tags>] [--json]` | 手动上报一次（调试）；响应里的 `stopStepIds` 会打印出来 |
| `heartbeat status [--json]` | 列出本机运行中的心跳循环，含每个循环代表的 Runner（id / slots / env） |

Runner 参数（prd-0136 FP-2）：`--runner-id` 指定 Runner；只给 `--slots` / `--env` 时取 `agent listen` 注册在 `~/.good7ob/agent-state.json` 里的 Runner，没有则报错。不带任何 Runner 参数 = 旧行为，只续员工在线标记，不改 Runner 属性。请求体：`{ runnerId, runnerKey, slots?, envTags? }`；`--slots` 1~8，`--env` 为 `dev,test,prod` 的子集。`agent listen` 内部复用同一个心跳循环（进程内），不再另起一个。

后端 90 秒内没有收到心跳就把员工视为不在线，所以 Agent 崩溃也会自动变回空闲。循环状态文件在 `~/.good7ob/heartbeat/<agentPid>.json`。

## run — 自动化运行与步骤回报

prd-0137（想法 #188，任务 #2226），后端 #992：`/api/v1/orgs/{orgId}/runs/…`。平台不执行步骤，步骤数据都由 Runner 经 CLI 回报。

**默认值**：Runner 侧命令的 `--run / --step` 缺省取本地工作槽（`~/.good7ob/agent-state.json`，`agent listen / next` 领取调度分配时写入 `assignmentId / runId / stepId / nodeCode`，有则带 `orgId`）。只给 `--step` 且等于槽里的步骤时补 `--run`，反之亦然；其他步骤必须两者都给。组织：`--org-id` → 槽里该步骤的组织 → `GOOD7OB_ORG_ID` → `config set org-id` → 槽记录的本机组织（指定了其他步骤时）→ Key 唯一所属组织。

| 命令 | 说明 |
|---|---|
| `run log append [--run --step] (--file <path> \| --stdin \| --text "…") [--seq N]` | 先本地脱敏（Key / token / 密码 / Bearer / 私钥 / URL 凭据 → `***`），按 ≤ 1 MB 切段（尽量在换行处、不切断多字节字符），以 JSON `{seq, content}` 逐段 `POST …/logs`。序号：`--seq` 优先；槽里的步骤用槽内计数器 `logSeq` 续号（该槽首次上传先 `GET …/logs?limit=1` 取服务端最后一段，避免重领同一步骤时覆盖），其他步骤从服务端最后一段 +1。计数器在发送前推进；中途失败提示「原命令加 `--seq <首段>`」重试（同 seq 幂等，已存的段返回 duplicate）。本地上限 100 MB，单步 50 MB 由服务端 `2722` 截断 |
| `run step done [--run --step] [--summary "…"] [--result completed\|partial] [--pr <url>]… [--tokens N\|json] [--artifact <type>:<ref>]… [--from-git <base> \| --files <json\|@file>] [--branch] [--commit-range]` | `POST …/done`，body `{summary, prUrls, artifacts, tokens, files, branch, commitRange}`。`--result partial` 后端无字段，以 `[partial] ` 前缀写入摘要；`--tokens N` 记为 `{input: N}`，精确时给 JSON `{"input","output","cacheRead","cacheWrite"}`。成功且是槽里的步骤 → 槽置空闲。输出下一步 / 任务状态 / 运行状态 |
| `run step fail [--run --step] --reason "…" [--retryable] [--code <code>] [--message "…"]` | `POST …/fail` `{reason: <失败码>, message}`。失败码：`--code`；或 `--reason` 本身就是失败码（`TEST_FAILED` / `REVIEW_FAILED` / `AGENT_ERROR` / `BLOCKED` / `OTHER`）；否则 `--retryable` → `AGENT_ERROR`，不带 → `OTHER`，`--reason` 文字作为说明。`TEST_FAILED` / `REVIEW_FAILED` 触发后端返工（输出返工步骤） |
| `run tool-calls append [--run --step] --file <jsonl>` | 每行 `{tool, startedAt, durationMs, ok, note}`（也接受 `toolName / result / summary`）→ `{toolName, startedAt, durationMs, result: ok\|error, summary}`；note 脱敏并截到 200 字；每 500 条一次请求；错误行报行号 |
| `run files report [--run --step] (--from-git <base> \| --files <json\|@file>) [--pr <url>] [--branch] [--commit-range]` | `git diff --numstat -z -M <base>...HEAD` + `--name-status` 得到 `{path, changeType A/M/D/R, linesAdded, linesDeleted, oldPath?, prUrl?}`，只发路径与行数，**不发文件内容**；二进制计 0；分支默认当前分支，commit 范围默认 `merge-base..HEAD`（只含已提交改动）。超过 2000 条提示服务端截断 |
| `run artifacts add [--run --step] --type <type> --ref <id\|url> [--title]` | `POST …/artifacts` `{type, id \| url, title}`；`PR` → `PULL_REQUEST`；类型闭集 `PULL_REQUEST / REVIEW_REPORT / TEST_CASE / TEST_RUN / SCREENSHOT / BUG / REPORT / EXTERNAL / PRD / DESIGN / DOC / DELIVERABLE_PACKAGE / GATE_RESULT / ACCEPTANCE_RECORD / RELEASE / DEPLOY_RECORD`（否则 `2727`）；幂等 |
| `run list [--automation] [--project] [--status] [--page] [--page-size]` | 组织运行列表（默认近 90 天）；状态 `queued / running / paused / awaiting_approval / succeeded / failed / cancelled` |
| `run show <runId>` | 运行头、合计 token / 成本、等待原因、可执行操作、步骤表 |
| `run logs <runId> [--step <id>] [--after <seq>] [--limit N] [--follow]` | 不给 `--step` 取执行中的步骤，否则最后一个有日志的步骤；先显示最近约 200 KB。`--follow` 每 10 秒轮询 `GET /stream?since=`：打印新事件，对 `lastLogSeq` 前进的步骤按游标 `GET …/logs?after=` 取新段（其他步骤从当前末尾开始，新步骤从头），运行终结后退出 |
| `run pause \| resume <runId>`、`run halt <runId> [--reason]`、`run cancel \| abandon <runId> --reason "…"` | 先 `GET /runs/{id}` 读 `version`，再 `POST /{op}` `{version, reason?}`；`2723` 版本冲突提示重新执行 |
| `run step retry <runId> <stepId>` / `run step reassign <runId> <stepId> [--employee <id>] [--reason]` | 重跑带 `version`；改派释放租约后重新决定或指定员工 |

**与既有命令的衔接**

- `agent done <taskId>`：槽是该任务且带 `stepId` 时改为 `run step done`（可带 `--summary` / `--pr`），不再 `PUT /progress/tasks/{id}`（任务状态由运行引擎推进；`--status` 此时不使用并提示）；`--no-step` 保留旧路径（后端按任务状态兜底推进步骤）。回报失败时不清槽。
- `agent end <task> --done [--summary] / --blocked <原因>`（prd-0192 DD13）：槽持有该任务的步骤时先回报步骤（`--done` → `run step done`，`--blocked` → `run step fail` `BLOCKED`，原因作说明），再发不带结果的 `agent-exec/end` 释放占用；回报失败退出 1，不发 end。槽里没有步骤时照旧发带结果的 end，并清空同一任务的工作槽。Runner 默认提示词改用 `agent end`。
- `log save`：新增 `--run-id / --step-id / --node-code`；都不给时，若槽带步骤且 `--task-id` 未给或等于槽里的任务，自动带上槽里的 `runId / stepId / nodeCode`（未给 `--task-id` 时同时带 `taskId`），stderr 提示；`--no-run-link` 关闭。后端校验步骤属于该任务（否则 `1001`）。

**错误码**：`2718` 步骤回报只接受 AI 员工 Key；`2000 STEP_NOT_HELD` 步骤不是本员工持有（已改派 / 租约收回，提示 `agent reset --keep-runner`）；`2000 RUN_NOT_VISIBLE` 无权查看；`2719` 步骤结束超过 10 分钟；`2722` 单步日志超过 50 MB；`2703` AI 员工 Key 不能操作运行；`2723` version 冲突；`2720 / 2721` 不能重跑 / 达到重试上限；`2725` 只有已暂停的运行可放弃；`2727` 产物类型不在闭集。

## agent hooks — 任务状态同步

prd-0192（arc-0008 / api-0004 §6.6）：AI 会话开工、续期、结束时自动给平台任务发信号。

| 命令 | 说明 |
|---|---|
| `agent hooks install [--scope user\|project] [--no-claude] [--no-codex] [--no-skill] [--no-git] [--git-template] [--project <id>] [--cli <name>] [--dry-run] [--json]` | 安装各部件：`claude`（settings.json 的 `SessionStart` / `UserPromptSubmit` / `SessionEnd` hook，timeout 5，加上用量 `Stop` hook，timeout 30）、`skill`（`.claude/skills/good7ob-task-sync/SKILL.md`）、`codex`（`AGENTS.md` 区块 `<!-- good7ob:task-sync:begin v1 -->`）、`project-map`（`git config --local good7ob.projectId`）、`git`（已关联仓库的 `<git-common-dir>/hooks/pre-push`，见下）、`git-template`（仅 `--git-template`：`~/.good7ob/git-template`（hook 和 git 默认的 `info/exclude`）加全局 `init.templateDir`，已指向别处时不改）。user 级写 `~/.claude`、`~/.codex/AGENTS.md`，project 级写 `./.claude`、`./AGENTS.md`，会话 hook 命令带 ` --scope project`。幂等；别人的 hook 保持原值和顺序；settings 不是合法 JSON 时该部件失败、文件不动，其余照装，退出 1。每个部件一行 `<部件>  <动作>  <路径>`；`--json` 为 `[{part, path, action, version, note, snippet}]`（后三项没有时省略）。user 级且仓库未关联时末尾提示如何关联 |
| `agent hooks uninstall [同上]` | 只删安装加上的内容；安装时新建的文件和目录一并删除（清单 `~/.good7ob/task-sync/install-manifest.json`），原有文件逐字节还原 |
| git pre-push（`git` 部件） | 只装在已关联的仓库，Runner 的工作目录不装。已有 `pre-push` 时：① pre-commit / prek 生成的，我们的脚本放到它们会调用的 `pre-push.legacy`，它们重装、换 venv、卸载都照常（它们先跑 `pre-push.legacy`，检查没通过而被拦下的推送也可能已经上报）；② 能确认改名后照常工作的 shell 脚本，改名为 `pre-push.good7ob-prev` 并先运行，参数、stdin、退出码原样，它失败时推送照常被拦；③ 其他一律不动，只打印要手动加的内容：设置了 `core.hooksPath`、`.git/hooks` 是指向 `.git` 外面的链接、用到自己的文件名或路径、引入 `nvm.sh`、`~/.profile` 这类环境文件以外的文件、非 shell、husky 4、overcommit、lefthook，以及 pre-commit / prek 下面已有你自己的 `pre-push.legacy`。sh hook 给 sh 片段，husky 4 给配置片段，其他工具只说明怎么调用；加好之后认得。脚本带版本号和自校验：旧版本不靠安装记录也能升级和卸载，被人改过时不覆盖也不删除。卸载还原原 hook，安装记录丢失也可以；模板总会一并清理，已带进其他仓库的副本要在那里卸载 |
| `agent hooks status [--scope] [--json]` | 每个部件 已安装 / 未装 / 版本落后；末行 CLI 版本与平台规则版本（`GET /progress/task-sync/rules`，3 秒，不可达写「未知（平台不可达）」） |
| `agent hook session-start \| prompt \| session-end [--scope user\|project]` | Claude Code 调用，stdin 为其 JSON。总预算 3 秒（自进程启动 2.8 秒），永远退出 0，没有 Key 直接退出。任务号：env `GOOD7OB_TASK_ID` → 提示词（`#41-5` 显示号、链接 `taskId=`，仅 prompt）→ 分支名；多个任务时提示确认。开始 / 续期 `POST /progress/tasks/{id}/agent-exec/start` `{sessionId: <前 10 位>, source: HOOK, trigger, client}`；session-end 发不带结果的 end。user 级只在已关联仓库发信号，未关联时不调任何接口，同一仓库一天最多提示一次。会话状态 `<dataDir>/task-sync/sessions/<session10>.json`（与 `agent start / end` 共用），日志 `<dataDir>/task-sync/hook.log`（不记提示词和 Key，1 MB 滚动）；session-start 比对平台规则版本（缓存 24 小时），过低时提示升级 |
| `agent hook git-pre-push <remote> <url>` | 由 git pre-push 调用，stdin 为 git 的 ref 行，同一个 3 秒预算，永远退出 0。每个可能带任务号的分支发一次 `POST /progress/code-events` `{kind: PUSHED, projectId, repo: {name}, branch, pushedAt, commits, client}`：只传仓库名不传 URL；`commits` 是所有远端都还没有、且标题带 `g7b #` 号的提交（sha、标题、时间），从旧到新；本地最多看最近 500 条，最多发 50 条，每个号最早的那条一定在内。不带号的标题不上传（从 main 或 upstream 合进来的不算；同一批提交推到第二个远端时只按分支名报）。任务号由服务端解析，每个任务在 stderr 打一行（`good7ob：#41-5 已转进行中`）。没有任务号时不调接口，提示一次「本次推送未关联任务，可在分支名或提交信息中写 g7b #编号」。tag、删除分支、未关联的仓库、没有 Key：不发也不打印。平台故障只记 hook.log。限制：命令不在 git 的 PATH 里或启动不了时不发也不提示；没有其他远端的仓库第一次推到全新远端，会上报最近提交里的旧任务号；推送时平台出错，只写在提交标题里的号之后不会补报（分支名里的号下次推送会再报） |
| `agent install-hook` | 兼容别名：只装 `Stop` hook，并提示「已并入 good7ob agent hooks install」 |

`agent start / end <task>`：`<task>` 接受内部 id 与显示号（`41-5` / `#41-5`，作用域 `git config good7ob.projectId` → `GOOD7OB_PROJECT_ID` → `pm project use` → 组织，没有作用域时不发请求）；请求体加 `source: SKILL`、`trigger {type: MANUAL_CMD, idSource: EXPLICIT, ref}`、`client`；响应里的 `signal` 打印一行，`IGNORED`（如无编辑权限、非开发席位）退出 1；HTTP 403 `SEAT_PERMISSION_DENIED` 说明是席位问题。

Runner：注册过的 Runner 领取时带 `sessionId=rnr<runnerId>t<taskId>`，槽位记下会话号；转交的子进程有 `GOOD7OB_TASK_ID` 与 `G7B_SESSION_ID`；`agent listen` 在工作槽忙时每 20 分钟随心跳续期一次（`source: SKILL`，失败只记日志）。`setup` 在 MCP 之后把 hooks 装进配置档 work 目录（`--scope project`，`--no-hooks` 跳过，失败只警告）；`whoami` 在未安装时末尾提示一行（`--json` 不提示）。

## worktree — 本机 worktree 占用登记

本机多个 agent 并行时，登记「哪个任务占用哪个 git worktree 路径」，抢占同一路径时提前报冲突（prd-0098）。
纯本地文件 `~/.good7ob/worktree-state.json`，不调用后端；读改写由 `worktree-state.json.lock` 独占锁保护（等待 5 秒超时，超过 10 秒的残留锁自动清除），落盘用临时文件 + rename。

| 命令 | 说明 |
|---|---|
| `worktree claim --task <id> [--path <dir>] [--branch <name>] [--pid <pid>] [--summary <text>] [--force] [--json]` | 占用路径。`--path` 默认当前目录，`--branch` 默认 git 探测（失败留空），`--pid` 默认父进程。别的活跃任务占着同一路径、或同一任务在别的路径活跃时非 0 退出；`--force` 抢占；同任务同路径重复 claim 视为刷新 |
| `worktree heartbeat --task <id> [--pid <pid>] [--json]` | 刷新心跳；没有记录时非 0 退出 |
| `worktree release --task <id> [--json]` | 释放占用；没有记录时幂等（0 退出） |
| `worktree list [--all] [--json]` | 默认先清理失效记录（pid 不存在或心跳超过 240 分钟）并落盘；`--all` 不清理，失效记录标「疑似失效」 |

---

## test-run — 测试运行上传

API 端点：`POST /qc/runs/import`（multipart）、`GET /qc/runs/latest`（N-9，想法 #194，prd-0082 FP-17 `rp-qc-test-0106`～`0118`）。`good7ob test-run upload|latest` 与 `good7ob qc run upload|latest` 是同一实现；分步上报仍用 `qc run start / report / attach / finish`。

| 命令 | 说明 |
|---|---|
| `test-run upload --project <id> --type <unit\|api\|e2e\|regression> --report <file> [--format playwright\|junit\|g7b] [--screenshots <dir>] [--run <runId> --step <stepId>] [--task <id>] [--test-round <planId>] [--product <id>] [--env dev\|test\|staging\|prod] [--build <ref>] [--auto-bug] [--json]` | 一次导入：开始运行 → 上报结果 → 上传截图 → 结束（失败按项目设置建 Bug，`--auto-bug` 显式要求建；带 `--step` 时挂到自动化步骤）。输出 运行号、通过 / 失败 / 跳过、未匹配用例数、证据数、新建 / 复用 Bug、门禁结论 |
| `test-run latest [--project <id>] [--task <id> \| --step <stepId>] [--json]` | 最新测试运行（同一来源引用下完成时间最晚的一次）：统计、失败用例、证据；没有时输出「暂无测试运行」 |

**本地处理（上传前）**

- 格式：`--format` 优先；否则 `.xml` 或以 `<` 开头 → JUnit（根须为 `<testsuites>` / `<testsuite>`）；JSON 含 `suites` → Playwright；`[{caseId, result}]` 或 `{results:[…]}` → g7b（`qc run report` 的格式）。识别不了直接报错，不发请求。
- 预检：报告 ≤ 20 MB、≤ 2000 条结果；`--type` / `--env` 取值、ID 为正整数、`--run` 与 `--step` 成对。
- 截图：递归收集目录内 png / jpg / jpeg / gif / webp；单张 > 20 MB 跳过并警告，合计 > 200 MB 的部分跳过，每条用例 ≤ 20 张，非图片文件（trace.zip、视频）不上传并提示改用 `qc run attach`。
- 截图 → 用例：按 Playwright 报告里 `results[].attachments[].path` 匹配（先比绝对路径；报告来自 CI 等其他机器时比「结果目录/文件名」两段，唯一才算）；对上的写进 `meta.evidenceMap`，对不上的由服务端按文件名（`<结果目录>__<文件名>`）前缀匹配。

**请求（multipart）**：`meta`（JSON）`{projectId, productId?, testType, source: CLI|AUTOMATION_STEP, runId?, stepId?, taskId?, planId?, environment?, envTag?（同 --env）, buildRef?, reportFormat: playwright_json|junit_xml|g7b_json, autoBug?, evidenceMap?: [{file, kind: "screenshot", caseName?, titlePath?, specFile?}]}`；`report` 报告文件；`evidence` 0..n 张截图。超时 5 分钟。

**退出码**：0 全部通过；2 上传成功但有失败；1 参数 / 解析 / 上传错误（含服务端 `2728` 报告解析失败）。

```bash
good7ob test-run upload --project 7 --type e2e --report playwright-report.json --screenshots test-results --run 31 --step 32
good7ob test-run upload --project 7 --type api --report build/test-results/junit.xml --env test --build $(git rev-parse --short HEAD)
good7ob test-run latest --step 32
```

## uc — 用户用例

用户用例管理（prd-0180，契约 backend `docs/api/api-0180-use-case-management.md`）。`<uc>` 写 `UC-12`（产品内编号，需要 `--product` 或 `GOOD7OB_PRODUCT_ID`）或数字 id；`--product` 缺省读 `GOOD7OB_PRODUCT_ID`。所有命令都带 `--json`，并给请求加 `X-Client-Channel: cli`（动态里记为 CLI 来源）。查看需产品所属组织成员，编辑需组织 owner/admin；AI 员工 Key 暂时一律无权（#2357 之前）。

| 命令 | 说明 |
|---|---|
| `uc list [--priority P0\|P1\|P2] [--actor <id>] [--sub-module <id>] [--channel <c>] [--status <列表>] [--gap <列表>] [--release <id>] [--milestone <id>] [--sort code\|priority\|status] [--order asc\|desc] [--page <n>] [--size <n>]` | 用例列表（默认按编号升序），每行带派生状态、缺口标记、流程图状态。`--status`（NOT_STARTED/PARTIAL/AVAILABLE/VERIFIED）和 `--gap`（缺口码，如 NO_ENTRY、TEST_FAILED、DIAGRAM_NOT_FRESH）可逗号分隔，满足其一即可，大小写不敏感；带它们或 `--sort status` 时服务端要先派生，范围内超过 2000 条返回 15014，加 `--priority` / `--sub-module` / `--release` / `--milestone` 缩小范围 |
| `uc status <uc>` | 派生状态（未开始/部分/可用/已验证）及原因、逐渠道可达性（缺入口声明 / 承载 FP 未完成 / 承载 FP 已失效）与入口、缺口标记、已验证还缺哪几条（测试 / 流程图）、include 的用例状态；`--json` 原样输出 |
| `uc metrics [--release <id>] [--milestone <id>]` | 完成度指标：先单独突出 P0，再 P1 / P2 / 合计；显示可用率、已验证率（0～1 小数显示为百分比，用例数为 0 时显示「—」不是 0%）和四种状态的数量分布。实时计算、没有历史，只作参考，不接审批或质量门禁 |
| `uc gaps [--release <id>] [--milestone <id>]` | 缺口清单：P0 且状态为部分 / 未开始的用例，带缺口标记和「已通：API；缺：Web」 |
| `uc show <uc>` | 详情：渠道与入口声明（未声明入口的渠道标 ⚠）、关联 FP（含失效原因）、测试用例及最近结果、四个方向的关系 |
| `uc add --actor <id\|名称> --goal <文本> --priority <P0\|P1\|P2> --channel <WEB,APP,CLI,MCP,API> [--sub-module] [--note] [--release] [--milestone]` | 创建用例 |
| `uc update <uc> [--actor] [--goal] [--priority] [--sub-module] [--note] [--release] [--milestone] [--clear sub-module,note,release,milestone]` | 修改。后端 PUT 是整体替换，所以先 GET 当前值、合并、再 PUT；没给的字段保持原值，要清空用 `--clear`；什么都没给不发请求 |
| `uc delete <uc> [--confirm]` | 软删除。被其他用例 include/extend 引用时服务端返回 15007 并列出引用方，确认后加 `--confirm` 重发 |
| `uc actors list\|add <名称>\|rename <id> <名称>\|disable <id>\|enable <id>\|delete <id>` | 产品的用例角色清单（被未删除用例引用的角色不能删，只能停用） |
| `uc link-fp <uc> <fp>` / `uc unlink-fp <uc> <fp>` | 关联 / 取消关联 FP；`<fp>` 是 id 或编号（如 `fun-org-0001`，通过候选搜索按编号精确匹配） |
| `uc link-test <uc> <用例>` / `uc unlink-test <uc> <用例>` | 关联 / 取消关联测试用例（id 或用例编号） |
| `uc entry add <uc> --channel <c> --ref <入口> --fp <fp>` / `uc entry remove <uc> <entryId>` | 入口声明（承载 FP 必须已关联） |
| `uc channels set <uc> <WEB,CLI,...>` | 设置要求渠道（完整集合；去掉的渠道其入口声明作废） |
| `uc relation add <uc> --type include\|extend --target <uc> [--when <触发条件>]` / `uc relation remove <uc> <relationId>` | include / extend 关系；`<uc>` 是主语（`UC-4 extend UC-1`），extend 必须带 `--when`，include 不能带 |
| `uc candidates fp [关键词]` / `uc candidates test [关键词]` `[--limit 1-50]` | 搜索可关联的 FP（含已取消/已移除并标失效）/ 测试用例（带最近结果） |
| `uc diagrams <uc>` / `uc overviews` | 流程图 / 总图清单及新鲜度（最新、图已过期、未渲染） |
| `uc push <uc> <源码文件> --type SEQUENCE\|ACTIVITY [--name <名称>]` | 本机渲染 PNG，**成功后才**提交源码 + 渲染记录 + PNG（一次 multipart）。渲染失败：打印 PlantUML 的报错与行号，不发任何请求，退出码非 0。`--name` 缺省取文件名；同用例内按名称找图，没有就新建、源码变了就追加版本 |
| `uc render [--overview <key\|all>] [--diagrams] [--uc <uc>] [--all]` | 渲染并上传全部「过期或未渲染」的图（流程图 + 总图）；`--overview` / `--diagrams` / `--uc` 指定范围，`--all` 连已最新的一起重渲染。每张图独立成败，成功的保留，失败的逐张列出原因，任一失败则退出码非 0。上传遇 15013（数据已变）自动重新取源码再渲染一次 |
| `uc import <文件或目录…> --priority P0\|P1\|P2 --channels WEB,APP,... [--product] [--submodule <id>] [--apply] [--verbose] [--json]` | 导入存量 PlantUML 用例图（prd-0180 FP-12）。**默认只预览**，加 `--apply` 才写入。详见下节「uc import」 |

状态、缺口和度量都是服务端调用时现算的（不存储）；`metrics` / `gaps` 与带状态筛选的 `list` 一样，范围内用例超过 2000 条时报 15014，CLI 提示加筛选条件缩小范围。

### uc import（存量用例图导入）

`good7ob uc import <文件或目录…>`：把仓库里存量的 PlantUML 用例图（如 `./diagrams/*.puml`）导入为用例（`rp-ucase-0085`～`0092`）。

- **只在本机做文本处理**：不渲染、不上传 `.puml` / `.png`、不执行任何 PlantUML 指令（`!include` 等当作普通行跳过）。目录**递归**查找，只收 `.puml`；显式给的非 `.puml` 文件算读取失败。
- **只认三类行**：`actor "名称" as 别名`、`usecase "名称" as 别名`、`角色别名 --> 用例别名`（后面可带 `: 标签`）；`A ..> B : <<include>>` 导入为 include 关系（同一角色的两条用例之间各建一条）；`<<extend>>` 因缺触发条件不导入并写进报告；`rectangle` / `package` 分组、`note` 和其余虚线依赖（「基于」「审批对象」…，包括标签里写着 include / extend 但没有 `<<>>` 的）不转换，写进相关用例的补充说明。
- **映射**：角色名取 actor 名称首行（同名角色复用，忽略大小写与空白；没有则新建）；目标取用例名称（换行改空格；超过 200 字报错、不截断）；一个节点连了多个角色，每个角色各建一条；没连角色的节点不导入并列出。
- **必填不猜**：缺 `--priority` 或 `--channels` 直接拒绝（不读文件、不发请求）。`--submodule <id>` 可选，不给则「未分模块」。
- **预览 / 写入**：预览列出将创建、将跳过（重复）、无法解析的行（带文件名和行号）；用产品的角色清单和用例列表做本地预判，连不上后端时仍能预览并明确提示「未做重复预判」。`--apply` 才创建，走与 `uc add` 相同的服务端校验和权限；服务端返回 15001（重复）计为「跳过」，**以服务端为准**；已有用例不会被修改。
- **来源**：每条用例的补充说明记录「导入自 文件名」、图标题（含括号里的依据）、所在分组；**不关联 FP**，导入后带「未关联 FP」缺口，待人关联。「导入自 <文件>」的动态没有单独接口，由服务端的「创建用例」动态（来源 CLI）加补充说明承担。
- **退出码**：无法解析的行、没连角色的节点、extend 都不算失败；有文件读取失败、或 `--apply` 时有创建失败（非重复）→ 退出码 1，成功的保留，失败的逐条列出。`--verbose` 逐条明细，`--json` 机读。

### 本机渲染与安全

渲染只发生在本机，不使用任何在线 PlantUML 服务，也不依赖后端渲染。依赖不随 CLI 打包：PlantUML、Graphviz（`dot`）、Java。渲染命令默认 `plantuml`，用 `GOOD7OB_PLANTUML_CMD` 覆盖（如 `java -jar /path/plantuml.jar`、`docker run --rm -i plantuml/plantuml:latest`）。

- 安全档位固定 **SANDBOX**：渲染子进程环境里强制 `PLANTUML_SECURITY_PROFILE=SANDBOX`，用户环境里的值会被覆盖；PlantUML 还会优先读取 JVM 系统属性，所以 `JAVA_TOOL_OPTIONS` 等选项变量里若指定了档位会被丢弃，命令行里写档位会被拒绝。`docker run` 形式会在 `run` 之后插入 `-i --network none -e PLANTUML_SECURITY_PROFILE=SANDBOX`，并去掉用户写的同类 `-e` / `--network`。
- 渲染前检查：命令存在、版本不低于 1.2022.0（识别不出版本也拒绝）、Java 与 Graphviz（容器形式只检查 docker）。不满足时拒绝渲染并给出安装方法，不提交任何内容。
- PNG 超过对象文件单文件上限（100 MB）时不上传；超过 25 MB 时提示（服务端开启病毒扫描会拒绝）。
- 源码哈希（SHA-256，换行规范化为 `\n`，UTF-8）与服务端 `UseCaseSourceHash` 一致；push 和 render 提交的都是被渲染的那份文本的哈希。

---

## habit — 我的工作习惯与个人工作流

API 端点：`/api/v1/me/work-habits`、`/api/v1/me/work-workflows`（prd-0127 FP-7，`rp-user-habit-0047~0051 / 0079`；契约 api-0122 / api-0124）。只操作本人数据（身份取自 API Key，接口不接收用户 ID）；规则（重名、上限、乐观锁）由后端保证，CLI 只做参数校验与展示。**CLI 不提供启动运行命令**，运行只由 Agent / AI 员工经 MCP 启动。内容只打印到终端或 `--out` 指定的文件，不写日志文件。时间按 JST 显示。`--json` 输出接口返回的原始 `data`（接口无返回数据的 `remove` / `reject` 输出 `{id, removed:true}` / `{id, rejected:true}`）。**本期不含** `extract` / `workflow generate` / 修订 / 草稿 / 示例子命令（api-0124 §13 不在 CLI 范围），AI 提取与生成请用页面。

### 习惯

| 命令 | 说明 |
|------|------|
| `habit list [--category --level --source --status --keyword]` | 列出习惯，按分类分组；默认含启用与停用，不含待确认候选。枚举取英文码（不区分大小写）：category `PROCESS CODE COMMUNICATION TOOL OTHER DECISION`，level `STABLE LOCAL`，source `MANUAL AI_EXTRACTED`，status `ENABLED DISABLED` |
| `habit add --title --content --category [--level]` | 新增；标题 ≤50 字、内容 ≤500 字（按字符数），level 缺省 `LOCAL` |
| `habit edit <id> [--title --content --category --level] [--version n]` | 只改给出的字段，其余取当前值整体提交；version 自动取当前值，`--version` 指定你看到的版本，不一致返回 1009 |
| `habit enable <id>` / `habit disable <id>` | 启用 / 停用（取当前 version） |
| `habit remove <id> [--yes]` | 软删除；交互终端二次确认，非交互环境必须 `--yes` |
| `habit export [--out f] [--scope enabled\|filtered] [--include-workflows] [筛选项]` | 导出启用的习惯为 Markdown，默认标准输出（原样、可 `> file`），`--out` 写文件（已存在则覆盖）；`--file` / `--workflows` 分别是 `--out` / `--include-workflows` 的别名；`--scope filtered` 才应用筛选；没有可导出内容时服务端返回 1002 |
| `habit candidates [筛选项]` | 待确认的 AI 提取候选（置信度、证据摘要）。需后端 P2 已部署 |
| `habit confirm <id> [--title --content --category --level]` | 确认候选；带任一编辑项则四项整体校验提交，缺项取候选原值；不带则原样确认 |
| `habit reject <id>` | 拒绝候选 |

### 工作流 `habit workflow`

| 命令 | 说明 |
|------|------|
| `list [--scene daily\|task] [--status]` / `show <id>` | 列表（不含草稿）/ 详情（步骤、步骤 ID、关联的启用习惯） |
| `add --name --scene (--step <标题>... \| --from-file f)` | 新增（启用、非默认）；`--step` 可重复，按顺序，仅标题；需要步骤说明、关联习惯（`habitIds`，每步 ≤5）时用文件。1～20 步，名称 ≤50 字、说明 ≤200 字、步骤标题 ≤50 字、步骤说明 ≤300 字 |
| `edit <id> [--name --description --scene --step... --from-file] [--version n]` | 整体保存：给出的覆盖当前值；`--step` 会替换全部步骤（步骤 ID 与关联习惯丢失），要保留请用 `--from-file` 并写上 `id` |
| `enable <id>` / `disable <id>` / `default <id>` / `remove <id> [--yes]` | 启停（取当前 version）/ 设为场景默认（须已启用）/ 软删除 |

**步骤文件**（`--from-file`，扩展名 `.yml/.yaml` 按 YAML，其余按 JSON）：步骤数组，或对象；命令行 `--name/--scene/...` 优先于文件；`--step` 与 `--from-file` 不能同时用。

```yaml
name: 缺陷修复流程
description: 先复现再修
scene: task            # daily | task
steps:
  - id: 31             # 仅 edit：沿用已有步骤 ID
    title: 复现问题
    description: 先写失败用例
    habitIds: [101]
  - 补回归测试          # 纯字符串 = 只有标题
```

### 错误码

| code | 提示 |
|------|------|
| 1001 | 参数不合法 |
| 1002 | 数据不存在或不属于你 |
| 1006 | 已存在同名数据 |
| 1007 | 当前状态不支持该操作 |
| 1009 | 内容已被其他窗口修改，请刷新后重试 |
| 1017 | 已达数量上限（习惯 200 / 工作流 10） |
| 2000 | 暂无权限（AI 员工身份不能使用） |

退出码：成功 0，参数错误或接口失败 1。服务端原始提示附在中文提示后的方括号内。

```bash
good7ob habit add --title "一主题一分支一 PR" --content "每个主题单独建分支、单独提 PR" --category PROCESS --level STABLE
good7ob habit export --include-workflows --out my-habits.md
good7ob habit workflow add --name 每日开工 --scene daily --step 看待办 --step 定三件事
```

---

## decision — 个人决策记录

API 端点：`/api/v1/me/decisions`（prd-0127 FP-19，`rp-user-habit-0161~0177`；契约 api-0189）。只操作本人数据（接口不接收用户 ID）；状态流转与乐观锁由后端保证。决策原文只打印到终端，不写日志文件。时间按 JST 显示，`list --from/--to` 的 `yyyy-MM-dd` 按日本时间 0 点（也可直接给毫秒），区间为 `[from, to)`。

| 命令 | 说明 |
|------|------|
| `decision upload <文件> [--dry-run]` | 上传抽取脚本（`tools/decision-miner/mine_structured.py` 点选类、隐式抽取脚本）产出的 JSONL，点选与隐式可混在同一文件，见下 |
| `decision list [--source --review --domain --from --to --max-confidence --page --page-size]` | 默认不隐藏已排除；`--domain none` 为未分类；`--page-size` ≤100；`--max-confidence <0～100 整数>` 只看把握度不高于该值的隐式决策（点选类没有把握度，传了就不会返回），非法值本地报错、不发请求；表格与 `--json` 都带 `confidence`（点选类显示 `-`） |
| `decision get <id>` | 详情；显示 `confidence`，隐式决策的 `situationUser` 标为「本人原回复」（点选类仍是「用户原话」） |
| `decision update <id> [--rationale] [--domain]` | 先 GET 取当前 `version` 再 PUT；`--domain ""` 清除领域；领域九类：`product_scope architecture database deploy_release process_workflow quality_test security_compliance billing_pricing other` |
| `decision confirm\|exclude\|restore <id>` | 先 GET 取 `version`，再 POST `/{id}/review` |
| `decision delete <id...>` / `--batch <batchId>` | 软删（保留 1 年）；id 与 `--batch` 二选一，一次最多 500 个 id |
| `decision purge <id...>` / `--batch <batchId> --yes` | 永久删除，不可恢复，也不会再被重新导入；**没有 `--yes` 一律拒绝** |

**upload 规则**
- 每行按 `source` 分类：`structured`（或缺省）按下一条映射；`implicit` 按「隐式映射」；其他值算坏行。同一次命令一个 `batchId`，两类可混合。
- 隐式映射：`source_key`→`sourceKey`，`session` 前 64 字符→`sessionRef`，`ts`→`occurredAt`（**必填**），`question`，`reply`→`situationUser`（本人原回复），`situation_assistant`→`situationAssistant`，`options[]`（可空，每项补 `recommended:false`），`choice`→`choiceText`，`choice_type`→`choiceType`（`option|multi|custom|free_text`），`confidence`（0～100 整数），`domain`，`rationale`（可空）；`sourceKind` 固定 `implicit`、`client` 固定 `claude_code`、`isRecommendedChosen` 固定 false。`ts` 缺失/不可解析、`choice_type` 缺失/非法、`confidence` 缺失/非整数/越界、缺 `source_key` / `question` / `choice` 的行算坏行，不上传。
- 字段映射：`id`→`sourceKey`=`claude:`+id，`session`→`sessionRef`，`ts`→`occurredAt`（`Date.parse` 毫秒），`situation.user_said/assistant_said`→`situationUser/situationAssistant`，`options[]` 补 `recommended`（label 含 `（推荐）` / `(recommended)`），`choice`→`choiceText`，`choiceType`=`multi`（`multi` 为真）/`custom`（`custom` 为真）/`option`，`chose_recommended`→`isRecommendedChosen`（`custom` 时强制 false），`note`（空串为 null）→`rationale`；`sourceKind` 固定 `structured`、`client` 固定 `claude_code`，不传 `productId` / `taskId`。**`project` 字段丢弃，不上传**（含本机用户名路径）。
- 坏行（非法 JSON、缺 `id` / `question` / `choice` / `ts` / `options`）跳过，汇总里列出文件行号；空行忽略。
- 客户端脱敏（`redact.ts`）：发送前对 `situation*`、`question`、`options[].label/description`、`choiceText`、`rationale` 再应用 R1～R9（AWS key、`sk-` key、Bearer、`password/passwd/secret/token` 值、JWT、`/Users/<名>/` 等主目录、`-Users-<名>-` 短横线编码路径、R8 GitHub 令牌 `ghp_…` / `github_pat_…`→`[GITHUB_TOKEN]`、R9 连续 32 位以上且同时含大小写与数字的字母数字串→`[SECRET]`），`sourceKey` 不脱敏。隐式决策的 `reply` / `situation_assistant` / `options` / `choice` / `rationale` 同样脱敏。R7 已知限制：用户名本身含短横线时后半段会留下；R9 是启发式，会误伤长标识符、漏掉含 `-` `_` 的密钥，全小写十六进制（如提交 SHA）不会命中。
- 分块：按序列化后请求体 UTF-8 字节数每块 ≤4 MB，整次命令只生成一个 `batchId`（汇总里打印，撤销整批用 `--batch`）；单条自己就超限的在本地拒绝、不发送。某块失败即停，不重试：汇总里标出已发送 / 失败 / 未发送的块，退出码 1；同一文件重传是幂等的（按 `sourceKey` 跳过）。
- `--dry-run`：只解析、映射、脱敏、分块并打印汇总（含点选 / 隐式各自的有效条数与坏行数、无法识别的行数），不发任何请求。

### 错误码

| code | 提示 |
|------|------|
| 1001 | 参数不合法 |
| 1002 | 决策不存在或不属于你 |
| 1007 | 当前状态不支持该操作 |
| 1009 | 版本冲突，请重新读取后重试 |
| 1017 | 单次上传数据量超限，请分批上传 |
| 2000 | 暂无权限（AI 员工身份不能使用） |

---

## 输出格式

所有列表命令均支持多种输出格式：

| 格式 | 说明 | 触发方式 |
|------|------|---------|
| Table（默认） | 终端友好的 Unicode 表格 | 无需选项 |
| JSON | 结构化数据 | `--json` |
| CSV | 逗号分隔，适合导入 Excel | `--csv` |
| YAML | YAML 格式（部分命令） | `--yaml` |

**终端状态图标：**

| 图标 | 含义 |
|------|------|
| `✓` | 操作成功（绿色） |
| `✗` | 操作失败（红色） |
| `⚠` | 警告（黄色） |
| `ℹ` | 提示信息（蓝色） |

---

## 依赖列表

### 运行时依赖

| 包 | 版本 | 用途 |
|----|------|------|
| `axios` | ^0.26.1 | HTTP 请求 |
| `chalk` | ^4.1.2 | 终端彩色输出 |
| `commander` | ^9.4.1 | CLI 命令解析 |
| `form-data` | ^4.0.5 | 文件上传 |
| `table` | ^6.8.1 | 表格格式化 |
| `yaml` | ^2.5.1 | 工作流步骤文件（YAML） |
| `ts-node` | ^10.9.1 | TypeScript 运行时 |

### 开发依赖

| 包 | 版本 | 用途 |
|----|------|------|
| `typescript` | ^4.6.4 | 语言编译器 |
| `vitest` | ^0.15.0 | 单元测试框架 |
| `eslint` | ^8.15.0 | 代码风格检查 |
| `prettier` | ^2.6.2 | 代码格式化 |
| `@types/node` | ^17.0.34 | Node.js 类型定义 |

---

## API 集成

**Base URL：** `https://api.good7ob.com`（发布版固定生产；dev 见上文 `dev-env.json`）

**认证方式：** `Authorization: Bearer <api-key>`

**响应格式：**

```json
{
  "code": 200,
  "message": "success",
  "data": {},
  "meta": {
    "total": 100,
    "page": 1,
    "limit": 20
  }
}
```

**主要 API 端点：**

| 端点 | 功能 |
|------|------|
| `/api/infra/applications` | 应用 CRUD |
| `/api/infra/applications/{id}/resources` | 应用资源关联 |
| `/api/infra/resources` | 资源列表与详情 |
| `/api/infra/cost/*` | 成本分析系列接口 |
| `/api/infra/bills/*` | 账单导入与管理 |
| `/progress/projects` | 项目 CRUD |
| `/progress/projects/{id}/tasks` | 项目任务列表 |
| `/progress/tasks` | 任务 CRUD |
| `/progress/workflows/*` | 工作流与阶段管理 |
| `/progress/reports/*` | 进度报告 |
| `/progress/tags` | 标签管理 |
