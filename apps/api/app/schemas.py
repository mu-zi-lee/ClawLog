from __future__ import annotations

from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field


class StepStatus(str, Enum):
    pending = "pending"
    running = "running"
    done = "done"
    failed = "failed"
    interrupted = "interrupted"


class TaskStatus(str, Enum):
    pending = "pending"
    running = "running"
    done = "done"
    failed = "failed"
    interrupted = "interrupted"


class CreateTaskRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    steps: list[str] = Field(min_length=1)


class StepResponse(BaseModel):
    id: str
    index: int
    description: str
    status: StepStatus
    summary: str
    updated_at: str


class TaskResponse(BaseModel):
    id: str
    title: str
    status: TaskStatus
    interrupt_requested: bool
    last_output_summary: str
    created_at: str
    updated_at: str
    last_heartbeat_at: str
    steps: list[StepResponse]


class TaskListItemResponse(BaseModel):
    id: str
    title: str
    status: TaskStatus
    interrupt_requested: bool
    updated_at: str
    done_steps: int
    total_steps: int


class UpdateTaskRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class HeartbeatRequest(BaseModel):
    summary: str = Field(default="", max_length=500)


class UpdateStepRequest(BaseModel):
    status: StepStatus
    summary: str = Field(default="", max_length=500)


class InterruptRequest(BaseModel):
    mode: Literal["soft_stop"] = "soft_stop"
    reason: str = Field(default="", max_length=200)


class InterruptAckRequest(BaseModel):
    summary: str = Field(default="", max_length=500)


class ControlStateResponse(BaseModel):
    task_id: str
    status: TaskStatus
    interrupt_requested: bool
    updated_at: str


class DeleteTaskResponse(BaseModel):
    ok: bool
