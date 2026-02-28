import type { StepStatus, StreamEvent, TaskListItem, TaskResponse } from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "http://localhost:8000";

interface JsonError {
  detail?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `Request failed: ${response.status}`;
    try {
      const err = (await response.json()) as JsonError;
      if (err.detail) {
        message = err.detail;
      }
    } catch {
      // Ignore JSON parse errors and keep default message.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export function createTask(title: string, steps: string[]): Promise<TaskResponse> {
  return request<TaskResponse>("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ title, steps }),
  });
}

export function getTask(taskId: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}`);
}

export function updateTaskTitle(taskId: string, title: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export function deleteTask(taskId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/tasks/${taskId}`, {
    method: "DELETE",
  });
}

export function listTasks(limit = 20): Promise<TaskListItem[]> {
  return request<TaskListItem[]>(`/api/tasks?limit=${limit}`);
}

export function sendHeartbeat(taskId: string, summary: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}/heartbeat`, {
    method: "POST",
    body: JSON.stringify({ summary }),
  });
}

export function updateStep(taskId: string, stepId: string, status: StepStatus, summary: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}/steps/${stepId}`, {
    method: "POST",
    body: JSON.stringify({ status, summary }),
  });
}

export function requestSoftStop(taskId: string, reason: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}/interrupt`, {
    method: "POST",
    body: JSON.stringify({ mode: "soft_stop", reason }),
  });
}

export function ackInterrupt(taskId: string, summary: string): Promise<TaskResponse> {
  return request<TaskResponse>(`/api/tasks/${taskId}/interrupt/ack`, {
    method: "POST",
    body: JSON.stringify({ summary }),
  });
}

export function connectTaskEvents(
  taskId: string,
  callbacks: {
    onOpen?: () => void;
    onEvent: (event: StreamEvent) => void;
    onError?: (error: unknown) => void;
  },
): () => void {
  const source = new EventSource(`${API_BASE}/api/tasks/${taskId}/events/stream`);

  source.onopen = () => callbacks.onOpen?.();
  source.onerror = (error) => callbacks.onError?.(error);
  source.onmessage = (event) => {
    try {
      const parsed = JSON.parse(event.data) as StreamEvent;
      callbacks.onEvent(parsed);
    } catch (error) {
      callbacks.onError?.(error);
    }
  };

  return () => source.close();
}
