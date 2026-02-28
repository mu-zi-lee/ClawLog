# Attempt 策略与状态机设计草案

## 1. 目标

本设计用于支持“步骤可重试、失败可追踪、成功可确认”的执行模式，满足以下要求：

1. 失败后支持两种策略：`自动创建下一次 Attempt` 与 `人工点击重试`。
2. 成功后支持两种策略：`自动完成 Step` 与 `人工确认后完成 Step`。
3. 同一任务内支持混合策略：任务级默认 + 步骤级覆盖。

## 2. 核心实体

1. `Task`
2. `Step`
3. `Attempt`
4. `AttemptEvent`（可选，但建议保留）

## 3. 配置字段与优先级

### 3.1 Task 级默认配置

1. `task.retry_mode`: `manual | auto`
2. `task.success_mode`: `auto_done | manual_confirm`
3. `task.max_attempts`: `int`，仅 `auto` 生效，默认 `3`
4. `task.retry_backoff_seconds`: `int`，默认 `0`（MVP 可不延迟）

### 3.2 Step 级覆盖配置

1. `step.retry_mode?`: `manual | auto`
2. `step.success_mode?`: `auto_done | manual_confirm`
3. `step.max_attempts?`: `int`
4. `step.retry_backoff_seconds?`: `int`

### 3.3 生效优先级

1. `Step 覆盖值`
2. `Task 默认值`
3. `系统默认值`

## 4. 状态定义

### 4.1 Step 状态

1. `pending`: 未开始
2. `running`: 有 Attempt 正在执行
3. `awaiting_confirmation`: 有 Attempt 成功，等待人工确认
4. `done`: 已完成
5. `failed`: 已失败且不再自动重试
6. `interrupted`: 被外部中断（soft stop/hard stop）

### 4.2 Attempt 状态

1. `queued`: 已创建，等待执行
2. `running`: 执行中
3. `failed`: 本次尝试失败
4. `succeeded`: 本次尝试成功
5. `cancelled`: 被取消

## 5. 状态机规则

## 5.1 Step 状态转移

1. `pending -> running`
触发：Attempt #1 启动

2. `running -> awaiting_confirmation`
触发：任一 Attempt `succeeded` 且 `success_mode=manual_confirm`

3. `running -> done`
触发：任一 Attempt `succeeded` 且 `success_mode=auto_done`

4. `running -> running`
触发：当前 Attempt `failed` 且 `retry_mode=auto` 且 `attempt_count < max_attempts`，系统自动 append 新 Attempt

5. `running -> failed`
触发：当前 Attempt `failed` 且
- `retry_mode=manual`，或
- `retry_mode=auto` 但达到 `max_attempts`

6. `awaiting_confirmation -> done`
触发：人工确认完成

7. `awaiting_confirmation -> running`
触发：人工拒绝本次结果并发起新 Attempt

8. `running|pending|awaiting_confirmation -> interrupted`
触发：任务中断且该步骤尚未最终完成

## 5.2 Attempt 状态转移

1. `queued -> running`
触发：调度器启动本次尝试

2. `running -> failed`
触发：执行失败，记录失败原因与失败点

3. `running -> succeeded`
触发：执行成功，记录成功摘要

4. `queued|running -> cancelled`
触发：任务中断或人工取消

## 6. 失败记录规范

每次 `Attempt.failed` 建议最小记录字段：

1. `failure_reason`: 一句话失败原因
2. `where_failed`: 失败位置（命令、模块、子步骤点）
3. `next_strategy`: 下一次尝试策略
4. `evidence`: 关键日志片段或日志路径（可选）

## 7. API 草案

### 7.1 Step 与 Attempt

1. `POST /api/tasks/{task_id}/steps/{step_id}/attempts`
创建新 Attempt（手动重试入口）

2. `POST /api/tasks/{task_id}/steps/{step_id}/attempts/{attempt_id}/start`
标记 Attempt 开始

3. `POST /api/tasks/{task_id}/steps/{step_id}/attempts/{attempt_id}/fail`
标记 Attempt 失败并提交失败记录

4. `POST /api/tasks/{task_id}/steps/{step_id}/attempts/{attempt_id}/success`
标记 Attempt 成功

5. `POST /api/tasks/{task_id}/steps/{step_id}/confirm`
手工确认完成（`awaiting_confirmation -> done`）

### 7.2 配置修改

1. `PATCH /api/tasks/{task_id}`
支持更新 task 默认策略字段

2. `PATCH /api/tasks/{task_id}/steps/{step_id}`
支持更新 step 覆盖策略字段

## 8. SSE 事件草案

1. `attempt_created`
2. `attempt_started`
3. `attempt_failed`
4. `attempt_succeeded`
5. `step_status_changed`
6. `step_confirmation_required`
7. `step_confirmed`

事件 payload 建议统一包含：

1. `task_id`
2. `step_id`
3. `attempt_id`（若事件与 attempt 相关）
4. `status_before`
5. `status_after`
6. `summary`
7. `timestamp`

## 9. 前端交互规范（无弹窗）

1. Step 卡片默认显示“当前 Attempt 状态 + 最近结果”。
2. 点击“重试”直接在卡片内 append 一条新的 Attempt 行。
3. 失败记录通过内联表单录入，不使用浏览器弹窗。
4. 若 `awaiting_confirmation`，卡片内显示按钮：`确认完成`、`继续重试`。
5. Attempt 历史采用折叠时间线，默认只展开最近一次。

## 10. MVP 实施约束

1. 每个 Step 仅允许一个 `running` Attempt。
2. 自动重试只串行，不并行。
3. `max_attempts` 为硬上限，达到后强制进入 `failed`。
4. 任务 `soft_stop` 时，不创建新 Attempt，只允许当前 Attempt 安全退出。
5. 现有 `Step.status` 仍保留，Attempt 为附加模型，保证向后兼容。

## 11. 示例（混合策略）

步骤 A：`retry_mode=auto`, `success_mode=auto_done`

1. Attempt#1 失败 -> 自动创建 Attempt#2
2. Attempt#2 成功 -> Step A 直接 `done`

步骤 B：`retry_mode=manual`, `success_mode=manual_confirm`

1. Attempt#1 成功 -> Step B 进入 `awaiting_confirmation`
2. 人工点“确认完成” -> Step B `done`

