import { FormEvent, useEffect, useMemo, useState } from "react";

import { connectTaskEvents, createTask, deleteTask, getTask, listTasks, requestSoftStop, updateStep, updateTaskTitle } from "./api";
import type { StepResponse, StreamEvent, TaskListItem, TaskResponse } from "./types";
import "./App.css";

type StreamState = "idle" | "connecting" | "live" | "error";

type PulseState = "alive" | "stale" | "offline";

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
  alive: "在线",
  stale: "延迟",
  offline: "离线",
};

const streamTextMap: Record<StreamState, string> = {
  idle: "未连接",
  connecting: "连接中",
  live: "实时",
  error: "异常",
};

const eventTextMap: Record<string, string> = {
  task_created: "任务创建",
  heartbeat: "状态上报",
  step_updated: "步骤更新",
  interrupt_requested: "请求停止",
  interrupt_ack: "确认停止",
  task_renamed: "任务更名",
};

function statusText(status: string): string {
  return statusTextMap[status] ?? status;
}

function eventText(eventType: string): string {
  return eventTextMap[eventType] ?? eventType;
}

function relativeTime(isoTime: string): string {
  const ms = Date.parse(isoTime);
  if (Number.isNaN(ms)) {
    return "未知";
  }
  const delta = Math.max(0, Math.floor((Date.now() - ms) / 1000));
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

function pulseState(lastHeartbeatAt: string): PulseState {
  const ms = Date.parse(lastHeartbeatAt);
  if (Number.isNaN(ms)) {
    return "offline";
  }
  const ageSec = (Date.now() - ms) / 1000;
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

export default function App() {
  const [task, setTask] = useState<TaskResponse | null>(null);
  const [recentTasks, setRecentTasks] = useState<TaskListItem[]>([]);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [streamState, setStreamState] = useState<StreamState>("idle");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("部署 Nginx 服务");
  const [createSteps, setCreateSteps] = useState("检查本地环境\n编写配置文件\n启动并测试");

  const currentTaskId = task?.id ?? "";
  const pulse = task ? pulseState(task.last_heartbeat_at) : "offline";

  const doneCount = useMemo(() => task?.steps.filter((step) => step.status === "done").length ?? 0, [task]);
  const totalCount = task?.steps.length ?? 0;
  const progress = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  async function loadTask(taskId: string): Promise<void> {
    const detail = await getTask(taskId);
    setTask(detail);
  }

  async function refreshTaskList(preferTaskId?: string): Promise<void> {
    const items = await listTasks(20);
    setRecentTasks(items);

    const selected = preferTaskId ?? currentTaskId;
    if (!selected && items.length > 0) {
      await loadTask(items[0].id);
      return;
    }

    if (selected && items.length > 0 && !items.some((item) => item.id === selected)) {
      await loadTask(items[0].id);
    }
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
      if (currentTaskId) {
        await loadTask(currentTaskId);
      }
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
      setComposerOpen(false);
      await refreshTaskList(created.id);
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

  async function onRenameTask(item: TaskListItem): Promise<void> {
    const value = window.prompt("请输入新的任务名称", item.title);
    const nextTitle = value?.trim() ?? "";
    if (!nextTitle || nextTitle === item.title) {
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "更名失败");
    } finally {
      setBusy(false);
    }
  }

  async function onDeleteTask(item: TaskListItem): Promise<void> {
    const confirmed = window.confirm(`确认删除任务「${item.title}」？`);
    if (!confirmed) {
      return;
    }

    try {
      setBusy(true);
      setError("");
      await deleteTask(item.id);
      if (item.id === currentTaskId) {
        setTask(null);
        setEvents([]);
      }
      await refreshTaskList();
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

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>ClawLog</h1>
          <p>简洁任务看板：看进度、改任务、勾步骤、随时软停止。</p>
        </div>
        <div className="top-actions">
          <button className="secondary" onClick={() => void onRefreshAll()} type="button" disabled={busy}>
            刷新
          </button>
          <button onClick={() => setComposerOpen((prev) => !prev)} type="button">
            {composerOpen ? "收起新建" : "新建任务"}
          </button>
        </div>
      </header>

      {error ? <div className="notice error">{error}</div> : null}

      <section className="layout">
        <aside className="sidebar">
          <article className="card">
            <div className="row between">
              <h2>最近任务</h2>
              <span className="hint">{recentTasks.length} 条</span>
            </div>
            <ul className="task-list">
              {recentTasks.length === 0 ? <li className="empty">暂无任务</li> : null}
              {recentTasks.map((item) => {
                const selected = item.id === currentTaskId;
                const pct = item.total_steps > 0 ? Math.round((item.done_steps / item.total_steps) * 100) : 0;
                return (
                  <li key={item.id} className="task-entry">
                    <button
                      className={`task-item ${selected ? "selected" : ""}`}
                      onClick={() => void onPickTask(item.id)}
                      disabled={busy}
                    >
                      <div className="row between">
                        <strong className="task-title">{item.title}</strong>
                        <span className={`badge ${statusTone[item.status]}`}>{statusText(item.status)}</span>
                      </div>
                      <small>
                        {item.done_steps}/{item.total_steps} • {pct}% • {relativeTime(item.updated_at)}
                      </small>
                    </button>
                    <div className="task-entry-actions">
                      <button className="mini secondary" type="button" onClick={() => void onRenameTask(item)} disabled={busy}>
                        更名
                      </button>
                      <button
                        className="mini danger-ghost"
                        type="button"
                        onClick={() => void onDeleteTask(item)}
                        disabled={busy}
                      >
                        删除
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </article>

          {composerOpen ? (
            <form className="card" onSubmit={onCreateTask}>
              <h2>新建任务</h2>
              <label>
                标题
                <input
                  value={createTitle}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  placeholder="例如：部署 Nginx 服务"
                />
              </label>
              <label>
                步骤（每行一个）
                <textarea value={createSteps} onChange={(e) => setCreateSteps(e.target.value)} rows={6} />
              </label>
              <button type="submit" disabled={busy}>
                创建
              </button>
            </form>
          ) : null}
        </aside>

        <section className="main-panel">
          {!task ? (
            <article className="card empty-panel">
              <h2>请选择任务</h2>
              <p>左侧点击一个任务，或先新建任务。</p>
            </article>
          ) : (
            <>
              <article className="card">
                <div className="row wrap between gap">
                  <h2>{task.title}</h2>
                  <div className="row wrap gap">
                    <span className={`badge ${statusTone[task.status]}`}>{statusText(task.status)}</span>
                    <span className={`pill ${pulse}`}>活跃：{pulseTextMap[pulse]}</span>
                    <span className={`pill ${streamState === "live" ? "alive" : streamState === "error" ? "bad" : "muted"}`}>
                      SSE：{streamTextMap[streamState]}
                    </span>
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
                  最近活动：{relativeTime(task.last_heartbeat_at)} | 更新时间：{relativeTime(task.updated_at)}
                </p>

                <div className="row">
                  <button className="danger" onClick={() => void onSoftStop()} type="button" disabled={busy}>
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
                        <small>{relativeTime(step.updated_at)}</small>
                      </div>
                    </li>
                  ))}
                </ul>
              </article>

              {events.length > 0 ? (
                <article className="card">
                  <h2>最近事件</h2>
                  <ul className="event-list">
                    {events.slice(0, 8).map((event) => (
                      <li key={event.event_id}>
                        <span>{eventText(event.event_type)}</span>
                        <small>{relativeTime(event.created_at)}</small>
                      </li>
                    ))}
                  </ul>
                </article>
              ) : null}
            </>
          )}
        </section>
      </section>
    </main>
  );
}
