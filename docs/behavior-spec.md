# Notify 预期表现表

> **规范依据**：本文件遵循 `Chrona/docs/specs/README.md` 中的预期表现表规范。
> 后续测试标题引用 `[NOTIFY-NNN]`。`tested` 表示静态核查到明确的已有自动化断言，本次未执行测试，未作隔离验收。

- **模块 / 子系统**：`notify`
- **仓库位置**：`chrona-module-notify`
- **ID 前缀**：`NOTIFY`
- **最近核对**：`2026-12-05`（commit: `910f98a`）

---

## 1. 职责范围与非目标

- **职责范围**：通知记录、预算与摘要、渠道注册和路由、审批与跟进通知访问、内核事实消费、活动展示和 Web 设置工具。通知、回执、渠道状态与偏好在具名 SQLite 资源 `notifications` 中共同迁移和验证。
- **明确非目标（Out of Scope）**：外部渠道传输实现、内核审批授权本体、Chat 会话管理、Web 页面渲染。本应用无独立可执行页面，提供 Web 设置及展示数据接口。

---

## 2. 核心功能预期表现表

| ID | 场景 / 前置条件 (Given) | 触发动作 (When) | 预期表现 (Then) | 异常 / 边界表现 | 验证层级与用例 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `NOTIFY-001` | 已有或默认偏好 | `settings` 读写、`ui-settings` 表单读写 | 持久保存每日上限 0–50、时区、摘要时刻及完整免打扰窗口 | 非法参数返回 invalid，保持已存值；owner 工具由内核授权 | `API` `settings-page.bun.test.ts`（routed Web owner reads and saves Notify form, rejects invalid inputs, and retains owner guards，断言读写、非法表单不改值及无授权拒绝）；`Integration` `integration/notify-facts.bun.test.ts`（notification preferences persist privately and reject malformed changes without publishing facts，重建后值一致） | `tested` |
| `NOTIFY-002` | Web 使用通用设置表单 | `settings` action read/write | 返回 version 1、通知偏好、默认渠道选项、审批权限提示；仅提供就绪且允许接收的渠道选项 | 无效设置/路由返回错误；旧值不被无效表单覆盖 | `Unit` `runtime.bun.test.ts`（`[NOTIFY-002]`） | `tested` |
| `NOTIFY-003` | 应用发送通知 | `send` 同一调用者和 key | 返回 id、status、duplicate，同 key 返回先前记录；不同应用同 key 各有记录 | 重复请求不更改原标题、预算或发送次数；不同应用互不占用对方 key | `Integration` `integration/notify-delivery.bun.test.ts`（same-instance keys reserve the proactive budget once and send each admitted key once，断言相同 id、标题、一次投递）；`lifecycle.bun.test.ts`（two external channel owners: repeated registration, pause/resume, deletion, replacement and unreadable directory，跨应用 id 不同） | `tested` |
| `NOTIFY-004` | 发送方提交 text/markdown 通知 | `send` | 支持显式格式，缺省 text，展示保留原格式 | 非法格式、标题超过 200 或正文超过 4000 返回 invalid，无新记录；重复 key 保留原格式 | `Integration` `continuity.bun.test.ts`（Notify author tests preserve storage and pass repeatedly (existing preferences and fixtures: %s)，调用 `format-test.ts`，断言其 exitCode 0 和原数据不变；格式脚本具体断言重启后 markdown、默认 text、非法格式、长度和重复 key） | `tested` |
| `NOTIFY-005` | 用户设定每日预算和免打扰 | `send`、定时处理 | 主动 now 超额或免打扰折叠；用户请求的响应不消耗主动预算；web 留站内；紧急仍受预算 | 按配置时区计算，夏令时两次 01:30 都遵守窗口 | `Unit` `integration/builtin-notify-budget.bun.test.ts`（route %s；cross-midnight quiet hours in New York at %s，断言路由和原因）；`Integration` `integration/notify-delivery.bun.test.ts`（local receipt counts stay unchanged through midnight and both quiet-hours instances of 01:30，断言四条 folded 及实际接收次数） | `tested` |
| `NOTIFY-006` | 昨日主动通知已结算 | 到本地午夜 | 主动计数归零，新日按上限接收 | 春秋夏令时和重启不会提前重置 | `Integration` `integration/notify-delivery.bun.test.ts`（proactive delivery resets at local midnight through $season，断言重启后 sentToday 0、新日仅一个接收） | `tested` |
| `NOTIFY-007` | 昨日待发通知跨午夜 | 当日新通知同时待发 | 当日主动实际投递总数不超过当日上限 | 入队按提交日预占，投递前复核当日送达和在途数量，超额折叠 | `Integration` `integration/notify-delivery.bun.test.ts`（pending delivery from the previous local day shares the new day's proactive cap，仅一次接收） | `tested` |
| `NOTIFY-008` | 已折叠通知 | 到摘要时刻 | 摘要按应用分组、最多显示十项并标记剩余数量，截止前的折叠通知可纳入，空摘要不发送 | 当天截止及之后的通知延后，免打扰中摘要延后 | `Unit` `integration/builtin-notify-budget.bun.test.ts`（a local digest includes the previous day and ends strictly before its cutoff；digest count %s；groups %s，断言截止与内容）；`continuity.bun.test.ts`（Notify author tests preserve storage and pass repeatedly (existing preferences and fixtures: %s)，调用 `format-test.ts` 验证跨日摘要一次、混合格式输出 text）；`Unit` `nonconsumer.bun.test.ts`（`[NOTIFY-008]`，验证跨日延后、保留原通知、截止及免打扰结束边界、不重复发送与空摘要） | `tested` |
| `NOTIFY-009` | 活动应用发布兼容回调 | `channel`、`routing` | 注册渠道归实际应用，支持配置接收及主渠道；重复登记保持有效 | 非本应用、超限、不兼容拒绝；暂停或回调不可用回退站内，不能转发到同名替代应用 | `Integration` `integration/notify-delivery.bun.test.ts`（a %s channel falls back to Web without another local delivery，断言站内 sent、外部次数）；`Unit` `lifecycle.bun.test.ts`（two external channel owners: repeated registration, pause/resume, deletion, replacement and unreadable directory；channel length, callback ownership and %s callback incompatibility fail closed，断言隔离及拒绝） | `tested` |
| `NOTIFY-010` | 渠道处理通知 | 回执 accepted/rejected/uncertain | accepted → sent；明确可重试拒绝最多六次后 failed，延迟指数增长封顶 6 小时；不重试拒绝 → failed | uncertain 终止自动投递，保留原因 | `Unit` `nonconsumer.bun.test.ts`（`[NOTIFY-010]`，六次路由尝试、退避、拒绝和未知终态）；`integration/builtin-notify-budget.bun.test.ts`（delivery outcomes preserve unknown and cap retry delays，断言 6 小时退避封顶） | `tested` |
| `NOTIFY-011` | 投递回执未确认或 enqueue 回复丢失 | 重启、定时核查、重复 send 或 retry | 原回执查询，未知状态 uncertain；同 key 返回原记录，retry 对 uncertain 返回 conflict | 迟到或重复回执不能另起投递；原目标变更不改投；仅用户另行决定新通知可产生新效果 | `Integration` `integration/notify-delivery.bun.test.ts`（unknown delivery rereads the same key after restart and requires an explicit new key，断言原 callId 查询及一次原投递）；`Unit` `lifecycle.bun.test.ts`（%s is terminal uncertain across restart and late receipts never create a new attempt；interrupted delivery cannot resume against a same-name reinstalled module） | `tested` |
| `NOTIFY-012` | owner 查询通知 | `list`、`status`、`counts` | list 最多 50，`failedOnly` 在限量前筛选 failed 和 uncertain，显示状态、渠道、格式、attempts、lastError、反馈及时间；sending 对外 queued；counts 统计 queued/sending 与 failed/uncertain，status 附渠道和当天计数 | suppressed 不出现在列表；counts 不刷新渠道目录 | `Integration` `integration/notification-projection.bun.test.ts`（`[NOTIFY-012]`，覆盖公开字段、状态、50 项上限及排除 suppressed）；`Unit` `runtime.bun.test.ts`（`[NOTIFY-012]`，覆盖各状态计数和目录调用为零） | `tested` |
| `NOTIFY-013` | 用户反馈或明确失败 | `feedback`、`retry` | 反馈返回更新通知；30 日两次 not_useful 后普通 now 折叠；failed 可重新 queued，未知不可 retry | 无记录或被撤回 not_found；其他状态 conflict | `Unit` `nonconsumer.bun.test.ts`（`[NOTIFY-013]`，通过工具处理器验证 30 日反馈、折叠、明确失败用新 attempt 重试、未知状态及撤回拒绝）；`Integration` `integration/builtin-output-contracts.bun.test.ts`（当前模块的输出合同，第四阶段移除退役 Events 夹具后 4 项通过） | `tested` |
| `NOTIFY-014` | 已绑定审批能力渠道 | `routing`、`approval-access`、`approval-decision` | 用户授权绑定后可按具体审批逐项决定，拒绝或撤销后禁止；接收与主路由独立 | 绑定版本变化或陈旧授权修订不生效，替换旧请求撤回 | `API` `settings-page.bun.test.ts`（routed Web owner reads and saves Notify form, rejects invalid inputs, and retains owner guards，断言 forbidden/resolved、批准撤销、替换请求与撤回）；缺失及歧义审批引用分支待补（下一条） | `tested` |
| `NOTIFY-015` | 已获审批处理权限 | 决定不存在或不唯一的审批 | 返回 missing 或 ambiguous，无决议副作用 | 二次核查权限失效返回 forbidden | `API` `runtime.bun.test.ts`（`[NOTIFY-015]`，实际工具入口覆盖无效或缺失引用、前缀歧义、查询后失去权限及唯一精确决议） | `tested` |
| `NOTIFY-016` | Mind 授权原会话跟进 | `send`、`follow-up-access` | 仅使用原绑定渠道，预算/免打扰不允许即拒绝；发送前重新确认授权 | 解绑、升级、失效授权终止发送，临时授权不可用延期且队尾普通通知仍可推进 | `Unit` `lifecycle.bun.test.ts`（follow-up uses only the registered original channel, independent of the primary；temporarily unavailable follow-up authorization yields the next batch to ordinary notifications，断言原目标、权限拒绝、failed、普通消息 sent） | `tested` |
| `NOTIFY-017` | 原跟进通知已 sent 或 uncertain | `follow-up-status` | 仅所属跟进发起者获取原渠道相关的 receipt、acceptedAt、reply 与覆盖范围 | 渠道不可用、无权限或读取异常返回空证明及状态，不推断回复 | `Integration` `continuity.bun.test.ts`（`[NOTIFY-017]`，由 `test.ts` 驱动真实 Notify 工具与模拟 QQ，检查 `sent`/`uncertain` 证据、原路由版本、跨调用者隔离、证据读取失败与禁用路由）；`Unit` `lifecycle.bun.test.ts` | `tested` |
| `NOTIFY-018` | 被选为内核事实消费者 | 读取事实、持久接收、ack 后投递 | 结构化事实由本应用格式化为审批和生命周期消息；丢 ack 恢复原事实，仅一次投递 | 撤回优先于排队交付，重复事实不复活撤回；未读完事实批次时暂停内核来源交付 | `Integration` `integration/notify-facts.bun.test.ts`（Notify renders structural runtime facts and chooses alert and activation policy locally；lost ACK across local midnight and replay of the same fact release one delivery；withdrawal on a later page wins before delivery; late approvals cannot revive its tombstone；a backlog pass is bounded and does not deliver while unread pages may contain withdrawals，断言内容、单送、suppressed、10 页不投递） | `tested` |
| `NOTIFY-019` | 消费者切换、事实读取失败或撤回与在途投递交错 | 定时恢复 | 普通应用来源继续投递，未确认内核事实暂停；在途原回执可结算，队尾普通通知不饿死 | 已在途摘要保持原内容，撤回后确定拒绝才可重组；不会以变更后内容重放 | `Unit` `nonconsumer.bun.test.ts`（an incomplete backlog cannot starve ordinary sends behind fifty gated notices；nonconsumer recovery polls known receipts but cannot redispatch a kernel call without an enqueue receipt；withdrawal during an in-flight mixed digest cannot relabel its saved body before confirmed rejection）；相关断言普通发送、原回执及撤回保留 | `tested` |
| `NOTIFY-020` | 用户查看活动 | `activity` | 最新优先、聚合事件更新、应用筛选、按时间分页，扫描上限 2000 | 空列表 before null，过滤内部事件、跨工作区和敏感细节，失败原因截断 | `Integration` `activity.bun.test.ts`（Notify presents current public record pages newest first, groups incidents and pages locally；Notify retains its 2,000-record presentation scan bound，断言可见文案、分页与上限）；`integration/activity.bun.test.ts`（audit facts exclude raw details, credentials and other workspaces；activity caps failure reasons at 120 characters） | `tested` |
| `NOTIFY-021` | 反复故障或结果未知 | 查看通知状态及运维记录 | 保留可诊断原因，遮蔽敏感细节，定位原回执 | 当前部分恢复分支仅固定错误文案，补原始结构化失败原因的验证 | `Integration` 待补日志与隐私断言；源码 `notify.ts`、`index.ts` | `planned` |
| `NOTIFY-023` | 内核输入或审批事实 | 生成接管链接 | 按运行和可选问题标识进入 Chat，按审批标识进入今天 | 无会话标识仍可定位，提醒不含问题正文 | Integration `integration/notify-facts.bun.test.ts`、`integration/notify-delivery.bun.test.ts`（本机 HTTP 接收器） | tested |
| `NOTIFY-022` | 应用曾用 key 发送通知 | `receipt-status` 按 key 和可选 id 查询 | 返回所属通知的 id、当前状态、ISO 8601 送达时间及最近错误；sending 对外显示 queued；查询不写入或发起投递 | key 不存在、id 不符、记录属于其他应用或调用方为非模块时，返回 missing 及三个 null 字段 | `Unit` / `API` `runtime.bun.test.ts`（`[NOTIFY-022]`） | `tested` |
| `NOTIFY-024` | 两个独立应用向同一 Notify 挂载自己的回调 | 注册、配置主渠道、投递及读取回调状态 | 按真实调用方和活动版本绑定；重启后保留注册，重复请求只送一次 | 拒绝冒挂与未挂载回调；暂停后回退站内，同名替换重新注册，回滚恢复旧版本的挂载 | `Integration` [builtin-notify.bun.test.ts](../integration/builtin-notify.bun.test.ts)（`[NOTIFY-024]`，实际宿主和 SDK） | `tested` |

---

## 3. 模块级不变量与状态转换

- **`NOTIFY-090`**：模块 key 独立，queued/sending 共享排队计数，sent/failed/uncertain 均退出占用，明确 failed 才支持显式 retry（`NOTIFY-003`、`NOTIFY-010`–`NOTIFY-013`）。
- **`NOTIFY-091`**：内核事实必须持久接收后 ack，再允许发送，撤回先于尚未提交的副作用（`NOTIFY-018`–`NOTIFY-019`）。
- **`NOTIFY-092`**：审批及跟进能力绑定当前渠道身份；平台 accepted 不保证用户已阅读（`NOTIFY-014`–`NOTIFY-017`）。

- **关联全局不变量**：`INV-002`、`INV-003`、`INV-010`、`INV-015`、`INV-020`、`INV-022`。

---

## 4. UI 与交互预期

本应用通过 Web 通用应用设置和通知展示提供数据。以下为集成验收目标，页面渲染归 Web，已有接口测试不代表浏览器验收。

### 4.1 必需状态覆盖

| 状态 | 预期可见表现 | 主要操作 / 下一步 | 验证用例 |
| :--- | :--- | :--- | :--- |
| **空态 (Empty)** | 无通知，默认渠道 Web 或无就绪渠道 | 查看设置 | `Browser` / `Manual` 待补 |
| **加载态 (Loading)** | 加载通知、设置和渠道时有反馈 | 等待，防重复保存 | `Browser` / `Manual` 待补 |
| **错误态 (Error)** | 显示输入错误、失败或结果未知及原因 | 修正后保存；未知结果核查，明确失败才重试 | `Browser` / `Manual` 待补 |
| **等待态 (Waiting)** | queued、等待审批授权及折叠摘要有可区分提示 | 查看审批并决定，或等待 | `Browser` / `Manual` 待补 |
| **完成态 (Done)** | 已保存偏好、sent、反馈结果 | 查看通知详情或关联应用，继续反馈 | `Browser` / `Manual` 待补 |

### 4.2 布局与文案检查
- [ ] 通用设置与通知文案遵循用户 locale，避免不必要内部术语。
- [ ] `1440×900`、`1024×768`、`390×844` 三视口主操作可见、控件对齐，手机端无横向滚动（待浏览器验收）。

---

## 5. 变更记录（仅记录行为级变更）

| 日期 | 涉及 ID | 变更说明 |
| :--- | :--- | :--- |
| `2026-12-05` | `NOTIFY-001`–`NOTIFY-021`、`NOTIFY-090`–`NOTIFY-092` | 初版建立，静态核对源码与已有测试，保留跨日预算 todo，未运行。 |
| `2026-12-08` | `NOTIFY-022` | 新增按调用模块隔离的只读投递状态查询。 |
