export type StepStatus = "pending" | "running" | "done" | "failed" | "interrupted";
export type TaskStatus = "pending" | "running" | "done" | "failed" | "interrupted";

export interface StepResponse {
  id: string;
  index: number;
  description: string;
  status: StepStatus;
  summary: string;
  updated_at: string;
}

export interface TaskResponse {
  id: string;
  title: string;
  status: TaskStatus;
  interrupt_requested: boolean;
  last_output_summary: string;
  created_at: string;
  updated_at: string;
  last_heartbeat_at: string;
  steps: StepResponse[];
}

export interface TaskListItem {
  id: string;
  title: string;
  status: TaskStatus;
  interrupt_requested: boolean;
  updated_at: string;
  done_steps: number;
  total_steps: number;
}

export interface StreamEvent {
  event_id: number;
  task_id: string;
  event_type: string;
  created_at: string;
  payload: Record<string, unknown>;
}
