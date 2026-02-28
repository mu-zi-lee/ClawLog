import { FormEvent, useEffect, useMemo, useState } from "react";

import { connectTaskEvents, createTask, deleteTask, getTask, listTasks, requestSoftStop, updateStep, updateTaskTitle } from "./api";
import type { StepResponse, StreamEvent, TaskListItem, TaskResponse } from "./types";
import "./App.css";

type StreamState = "idle" | "connecting" | "live" | "error";
type PulseState = "alive" | "stale" | "offline";
type TaskFilter = "all" | "active" | "done" | "stopped";
type AutoSyncState = "idle" | "ok" | "error";

const statusTone: Record<string, string> = {
  pending: "muted",
  running: "info",
  done: "good",
  failed: "bad",
  interrupted: "warn",
};

const statusTextMap: Record<string, string> = {
  pending: "待开始",
  running: "进行中",
  done: "已完成",
  failed: "失败",
  interrupted: "已中断",
};

const pulseTextMap: Record<PulseState, string> = {
  alive: "活跃",
  stale: "稍有延迟",
  offline: "离线",
};

const streamTextMap: Record<StreamState, string> = {
  idle: "未连接",
  connecting: "连接中",
  live: "已连接",
  error: "连接异常",
};

const autoSyncTextMap: Record<AutoSyncState, string> = {
  idle: "等待首次同步",
  ok: "正常",
  error: "失败",
};

const eventTextMap: Record<string, string> = {
  task_created: "任务创建",
  heartbeat: "进度上报",
  step_updated: "步骤更新",
  interrupt_requested: "请求停止",
  interrupt_ack: "确认停止",
  task_renamed: "任务更名",
};

const CLOCK_TICK_MS = 1000;
const AUTO_SYNC_MS = 1000;

function statusText(status: string): string {
  return statusTextMap[status] ?? status;
}

function eventText(eventType: string): string {
  return eventTextMap[eventType] ?? eventType;
}

function relativeTime(isoTime: string, nowMs = Date.now()): string {
  const ms = Date.parse(isoTime);
  if (Number.isNaN(ms)) {
    return "未知";
  }

  const delta = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (delta < 60) {
    return `${delta} 秒前`;
  }

  const mins = Math.floor(delta / 60);
  if (mins < 60) {
    return `${mins} 分钟前`;
  }

  const hours = Math.floor(mins / 60);
  if (hours < 48) {
    return `${hours} 小时前`;
  }

  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function pulseState(lastHeartbeatAt: string, nowMs = Date.now()): PulseState {
  const ms = Date.parse(lastHeartbeatAt);
  if (Number.isNaN(ms)) {
    return "offline";
  }

  const ageSec = (nowMs - ms) / 1000;
  if (ageSec <= 15) {
    return "alive";
  }
  if (ageSec <= 60) {
    return "stale";
  }
  return "offline";
}

function stepSummary(step: StepResponse): string {
  if (step.summary.trim()) {
    return step.summary;
  }
  return statusText(step.status);
}

function taskGroup(status: string): Exclude<TaskFilter, "all"> {
  if (status === "done") {
    return "done";
  }
  if (status === "failed" || status === "interrupted") {
    return "stopped";
  }
  return "active";
}

export default function App() {
  const [task, setTask] = useState<TaskResponse | null>(null);
  const [recentTasks, setRecentTasks] = useState<TaskListItem[]>([]);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [streamState, setStreamState] = useState<StreamState>("idle");
  const [autoSyncState, setAutoSyncState] = useState<AutoSyncState>("idle");
  const [lastAutoSyncAt, setLastAutoSyncAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [composerOpen, setComposerOpen] = useState(true);
  const [createTitle, setCreateTitle] = useState("部署 Nginx 服务");
  const [createSteps, setCreateSteps] = useState("检查本地环境\n编写配置文件\n启动并测试");

  const [searchKeyword, setSearchKeyword] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("active");

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null);

  const currentTaskId = task?.id ?? "";
  const pulse = task ? pulseState(task.last_heartbeat_at, nowMs) : "offline";

  const filteredTasks = useMemo(() => {
    const keyword = searchKeyword.trim().toLowerCase();

    return recentTasks.filter((item) => {
      if (taskFilter !== "all" && taskGroup(item.status) !== taskFilter) {
        return false;
      }

      if (keyword && !item.title.toLowerCase().includes(keyword)) {
        return false;
      }

      return true;
    });
  }, [recentTasks, searchKeyword, taskFilter]);

  const counts = useMemo(() => {
    const result = { total: recentTasks.length, active: 0, done: 0, stopped: 0 };

    for (const item of recentTasks) {
      const group = taskGroup(item.status);
      if (group === "active") {
        result.active += 1;
      } else if (group === "done") {
        result.done += 1;
      } else {
        result.stopped += 1;
      }
    }

    return result;
  }, [recentTasks]);

  const doneCount = useMemo(() => task?.steps.filter((step) => step.status === "done").length ?? 0, [task]);
  const totalCount = task?.steps.length ?? 0;
  const progress = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const nextStep = useMemo(() => {
    if (!task) {
      return null;
    }

    return task.steps.find((step) => step.status === "running") ?? task.steps.find((step) => step.status === "pending") ?? null;
  }, [task]);

  async function loadTask(taskId: string): Promise<void> {
    const detail = await getTask(taskId);
    setTask(detail);
  }

  async function refreshTaskList(preferredTaskId?: string): Promise<void> {
    const items = await listTasks(20);
    setRecentTasks(items);

    if (items.length === 0) {
      setTask(null);
      return;
    }

    const selected = preferredTaskId ?? currentTaskId;
    if (selected && items.some((item) => item.id === selected)) {
      if (!task || task.id !== selected) {
        await loadTask(selected);
      }
      return;
    }

    await loadTask(items[0].id);
  }

  async function bootstrap(): Promise<void> {
    try {
      setError("");
      await refreshTaskList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "初始化加载失败");
    }
  }

  async function onRefreshAll(): Promise<void> {
    try {
      setError("");
      await refreshTaskList(currentTaskId || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新失败");
    }
  }

  async function onPickTask(taskId: string): Promise<void> {
    try {
      setError("");
      await loadTask(taskId);
      setEvents([]);
      setEditingTaskId(null);
      setDeleteArmedId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取任务失败");
    }
  }

  async function onCreateTask(event: FormEvent): Promise<void> {
    event.preventDefault();

    const steps = createSteps
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    if (!createTitle.trim() || steps.length === 0) {
      setError("请输入任务标题，并至少填写一个步骤");
      return;
    }

    try {
      setBusy(true);
      setError("");
      const created = await createTask(createTitle.trim(), steps);
      setTask(created);
      setEvents([]);
      await refreshTaskList(created.id);
      setComposerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建任务失败");
    } finally {
      setBusy(false);
    }
  }

  async function onSoftStop(): Promise<void> {
    if (!currentTaskId) {
      return;
    }

    try {
      setBusy(true);
      setError("");
      const updated = await requestSoftStop(currentTaskId, "来自看板的手动停止");
      setTask(updated);
      await refreshTaskList(currentTaskId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求停止失败");
    } finally {
      setBusy(false);
    }
  }

  function onStartRename(item: TaskListItem): void {
    setDeleteArmedId(null);
    setEditingTaskId(item.id);
    setRenameDraft(item.title);
  }

  function onCancelRename(): void {
    setEditingTaskId(null);
    setRenameDraft("");
  }

  async function onSubmitRename(item: TaskListItem, event: FormEvent): Promise<void> {
    event.preventDefault();

    const nextTitle = renameDraft.trim();
    if (!nextTitle || nextTitle === item.title) {
      onCancelRename();
      return;
    }

    try {
      setBusy(true);
      setError("");
      const updated = await updateTaskTitle(item.id, nextTitle);
      if (item.id === currentTaskId) {
        setTask(updated);
      }
      await refreshTaskList(item.id);
      onCancelRename();
    } catch (err) {
      setError(err instanceof Error ? err.message : "更名失败");
    } finally {
      setBusy(false);
    }
  }

  function onArmDelete(taskId: string): void {
    setEditingTaskId((prev) => (prev === taskId ? null : prev));
    setDeleteArmedId((prev) => (prev === taskId ? null : taskId));
  }

  function onCancelDelete(): void {
    setDeleteArmedId(null);
  }

  async function onDeleteTask(item: TaskListItem): Promise<void> {
    try {
      setBusy(true);
      setError("");
      await deleteTask(item.id);
      if (item.id === currentTaskId) {
        setTask(null);
        setEvents([]);
      }
      await refreshTaskList();
      setDeleteArmedId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  async function onToggleStep(step: StepResponse): Promise<void> {
    if (!currentTaskId) {
      return;
    }

    const nextStatus = step.status === "done" ? "pending" : "done";
    const nextSummary = nextStatus === "done" ? "在看板中标记为完成" : "在看板中重新打开";

    try {
      setBusy(true);
      setError("");
      const updated = await updateStep(currentTaskId, step.id, nextStatus, nextSummary);
      setTask(updated);
      await refreshTaskList(currentTaskId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新步骤失败");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, CLOCK_TICK_MS);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!currentTaskId) {
      return;
    }

    setStreamState("connecting");
    const disconnect = connectTaskEvents(currentTaskId, {
      onOpen: () => setStreamState("live"),
      onEvent: (event) => {
        setEvents((prev) => [event, ...prev].slice(0, 12));
        void loadTask(currentTaskId);
        void refreshTaskList(currentTaskId);
      },
      onError: () => setStreamState("error"),
    });

    return () => disconnect();
  }, [currentTaskId]);

  useEffect(() => {
    let cancelled = false;

    async function syncSnapshot(): Promise<void> {
      try {
        const items = await listTasks(20);
        if (cancelled) {
          return;
        }

        setRecentTasks(items);

        if (items.length === 0) {
          setTask(null);
          setEvents([]);
          return;
        }

        const selectedId = currentTaskId && items.some((item) => item.id === currentTaskId) ? currentTaskId : items[0].id;
        const detail = await getTask(selectedId);
        if (cancelled) {
          return;
        }

        setTask(detail);

        if (selectedId !== currentTaskId) {
          setEvents([]);
          setEditingTaskId(null);
          setDeleteArmedId(null);
        }
        setAutoSyncState("ok");
        setLastAutoSyncAt(Date.now());
      } catch {
        if (!cancelled) {
          setAutoSyncState("error");
        }
      }
    }

    void syncSnapshot();
    const intervalId = window.setInterval(() => {
      void syncSnapshot();
    }, AUTO_SYNC_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [currentTaskId]);

  return (
    <main className="app-shell">
      <header className="hero">
        <div>
          <h1>ClawLog</h1>
          <p>先选任务，再看下一步和进度；管理操作全部改为页面内联，无弹窗。</p>
        </div>
        <div className="hero-actions">
          <button className="secondary" type="button" onClick={() => void onRefreshAll()} disabled={busy}>
            刷新
          </button>
          <button type="button" onClick={() => setComposerOpen((prev) => !prev)}>
            {composerOpen ? "收起新建" : "新建任务"}
          </button>
        </div>
      </header>

      <section className="stats-grid">
        <article className="stat-card">
          <span>进行中</span>
          <strong>{counts.active}</strong>
        </article>
        <article className="stat-card">
          <span>已完成</span>
          <strong>{counts.done}</strong>
        </article>
        <article className="stat-card">
          <span>已停止/失败</span>
          <strong>{counts.stopped}</strong>
        </article>
        <article className="stat-card">
          <span>任务总数</span>
          <strong>{counts.total}</strong>
        </article>
      </section>

      {error ? <div className="notice error">{error}</div> : null}

      <section className="layout">
        <aside className="sidebar">
          <article className="card">
            <div className="row between">
              <h2>创建任务</h2>
              <button className="mini secondary" type="button" onClick={() => setComposerOpen((prev) => !prev)}>
                {composerOpen ? "收起" : "展开"}
              </button>
            </div>

            {composerOpen ? (
              <form className="create-form" onSubmit={onCreateTask}>
                <label>
                  标题
                  <input
                    value={createTitle}
                    onChange={(event) => setCreateTitle(event.target.value)}
                    placeholder="例如：部署 Nginx 服务"
                  />
                </label>
                <label>
                  步骤（每行一个）
                  <textarea value={createSteps} onChange={(event) => setCreateSteps(event.target.value)} rows={6} />
                </label>
                <button type="submit" disabled={busy}>
                  创建并进入
                </button>
              </form>
            ) : (
              <p className="hint">创建后会自动切换到新任务。</p>
            )}
          </article>

          <article className="card">
            <div className="row between">
              <h2>最近任务</h2>
              <span className="hint">{filteredTasks.length}/{recentTasks.length}</span>
            </div>

            <div className="task-toolbar">
              <input
                className="search-input"
                placeholder="搜索任务标题"
                value={searchKeyword}
                onChange={(event) => setSearchKeyword(event.target.value)}
              />
              <div className="filter-row">
                <button
                  className={`filter-chip ${taskFilter === "active" ? "active" : ""}`}
                  type="button"
                  onClick={() => setTaskFilter("active")}
                >
                  进行中
                </button>
                <button
                  className={`filter-chip ${taskFilter === "done" ? "active" : ""}`}
                  type="button"
                  onClick={() => setTaskFilter("done")}
                >
                  已完成
                </button>
                <button
                  className={`filter-chip ${taskFilter === "stopped" ? "active" : ""}`}
                  type="button"
                  onClick={() => setTaskFilter("stopped")}
                >
                  已停止
                </button>
                <button
                  className={`filter-chip ${taskFilter === "all" ? "active" : ""}`}
                  type="button"
                  onClick={() => setTaskFilter("all")}
                >
                  全部
                </button>
              </div>
            </div>

            <ul className="task-list">
              {filteredTasks.length === 0 ? <li className="empty">没有匹配任务</li> : null}
              {filteredTasks.map((item) => {
                const selected = item.id === currentTaskId;
                const percent = item.total_steps > 0 ? Math.round((item.done_steps / item.total_steps) * 100) : 0;

                return (
                  <li className={`task-card ${selected ? "selected" : ""}`} key={item.id}>
                    <button className="task-main" type="button" onClick={() => void onPickTask(item.id)} disabled={busy}>
                      <div className="task-top">
                        <strong className="task-title">{item.title}</strong>
                        <span className={`badge ${statusTone[item.status]}`}>{statusText(item.status)}</span>
                      </div>
                      <div className="mini-progress">
                        <div className="mini-progress-fill" style={{ width: `${percent}%` }} />
                      </div>
                      <small>
                        已完成 {item.done_steps}/{item.total_steps}（{percent}%） · {relativeTime(item.updated_at, nowMs)}
                      </small>
                    </button>

                    {editingTaskId === item.id ? (
                      <form className="inline-form" onSubmit={(event) => void onSubmitRename(item, event)}>
                        <input value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} autoFocus />
                        <div className="task-actions">
                          <button className="mini" type="submit" disabled={busy}>
                            保存
                          </button>
                          <button className="mini secondary" type="button" onClick={onCancelRename} disabled={busy}>
                            取消
                          </button>
                        </div>
                      </form>
                    ) : null}

                    {deleteArmedId === item.id ? (
                      <div className="inline-delete">
                        <span>确认删除该任务？</span>
                        <div className="task-actions">
                          <button className="mini danger-ghost" type="button" onClick={() => void onDeleteTask(item)} disabled={busy}>
                            确认删除
                          </button>
                          <button className="mini secondary" type="button" onClick={onCancelDelete} disabled={busy}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {editingTaskId !== item.id && deleteArmedId !== item.id ? (
                      <div className="task-actions">
                        <button className="mini secondary" type="button" onClick={() => onStartRename(item)} disabled={busy}>
                          更名
                        </button>
                        <button className="mini danger-ghost" type="button" onClick={() => onArmDelete(item.id)} disabled={busy}>
                          删除
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </article>
        </aside>

        <section className="main-panel">
          {!task ? (
            <article className="card empty-panel">
              <h2>请选择任务</h2>
              <p>左侧选择任务后，这里会显示当前进度、下一步和步骤清单。</p>
            </article>
          ) : (
            <>
              <article className="card">
                <div className="row between wrap gap">
                  <div>
                    <h2>{task.title}</h2>
                    <p className="hint">下一步：{nextStep ? `${nextStep.index}. ${nextStep.description}` : "全部步骤已完成"}</p>
                  </div>
                  <div className="row wrap gap">
                    <span className={`badge ${statusTone[task.status]}`}>{statusText(task.status)}</span>
                    <span className={`pill ${pulse}`}>活动状态：{pulseTextMap[pulse]}</span>
                    <span className={`pill ${streamState === "live" ? "alive" : streamState === "error" ? "bad" : "muted"}`}>
                      同步连接：{streamTextMap[streamState]}
                    </span>
                    <span className={`pill ${autoSyncState === "ok" ? "alive" : autoSyncState === "error" ? "bad" : "muted"}`}>
                      自动刷新：{autoSyncTextMap[autoSyncState]}
                    </span>
                    {task.interrupt_requested ? <span className="pill warn">已请求停止</span> : null}
                  </div>
                </div>

                <div className="progress-wrap">
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${progress}%` }} />
                  </div>
                  <strong>
                    完成 {doneCount}/{totalCount}（{progress}%）
                  </strong>
                </div>

                <p className="summary">{task.last_output_summary || "等待执行摘要..."}</p>
                <p className="meta">
                  最近上报：{relativeTime(task.last_heartbeat_at, nowMs)} | 最后更新：{relativeTime(task.updated_at, nowMs)}
                </p>
                <p className="meta">
                  自动同步时间：{lastAutoSyncAt ? relativeTime(new Date(lastAutoSyncAt).toISOString(), nowMs) : "尚未同步"}
                </p>

                <div className="action-row">
                  <button
                    className="danger"
                    type="button"
                    onClick={() => void onSoftStop()}
                    disabled={busy || !(task.status === "running" || task.status === "pending")}
                  >
                    软停止
                  </button>
                </div>
              </article>

              <article className="card">
                <h2>步骤清单</h2>
                <ul className="step-list">
                  {task.steps.map((step) => (
                    <li className={`step-item ${step.status}`} key={step.id}>
                      <button className="checkbox" type="button" onClick={() => void onToggleStep(step)} disabled={busy}>
                        {step.status === "done" ? "✓" : ""}
                      </button>
                      <div className="step-content">
                        <div className="row between wrap gap">
                          <strong>
                            {step.index}. {step.description}
                          </strong>
                          <span className={`badge ${statusTone[step.status]}`}>{statusText(step.status)}</span>
                        </div>
                        <p>{stepSummary(step)}</p>
                        <small>{relativeTime(step.updated_at, nowMs)}</small>
                      </div>
                    </li>
                  ))}
                </ul>
              </article>

              {events.length > 0 ? (
                <details className="card">
                  <summary>执行记录（{events.length}）</summary>
                  <ul className="event-list">
                    {events.slice(0, 8).map((event) => (
                      <li key={event.event_id}>
                        <span>{eventText(event.event_type)}</span>
                        <small>{relativeTime(event.created_at, nowMs)}</small>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </section>
      </section>
    </main>
  );
}
