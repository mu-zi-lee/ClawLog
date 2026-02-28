from __future__ import annotations

import asyncio
import json
import time

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ...config import settings
from ...db import (
    ack_interrupt,
    create_task,
    delete_task,
    get_control_state,
    get_task,
    heartbeat,
    list_recent_tasks,
    read_events,
    request_interrupt,
    update_task_title,
    update_step,
)
from ...schemas import (
    ControlStateResponse,
    CreateTaskRequest,
    DeleteTaskResponse,
    TaskListItemResponse,
    HeartbeatRequest,
    InterruptAckRequest,
    InterruptRequest,
    TaskResponse,
    UpdateTaskRequest,
    UpdateStepRequest,
)

router = APIRouter(prefix="/api", tags=["tasks"])


@router.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@router.post("/tasks", response_model=TaskResponse)
def create_task_route(payload: CreateTaskRequest) -> TaskResponse:
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="title is required")

    sanitized_steps = [item.strip() for item in payload.steps if item.strip()]
    if not sanitized_steps:
        raise HTTPException(status_code=400, detail="at least one non-empty step is required")
    task = create_task(title, sanitized_steps)
    return TaskResponse.model_validate(task)


@router.get("/tasks", response_model=list[TaskListItemResponse])
def list_tasks_route(limit: int = Query(default=20, ge=1, le=100)) -> list[TaskListItemResponse]:
    tasks = list_recent_tasks(limit=limit)
    return [TaskListItemResponse.model_validate(item) for item in tasks]


@router.get("/tasks/{task_id}", response_model=TaskResponse)
def get_task_route(task_id: str) -> TaskResponse:
    task = get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return TaskResponse.model_validate(task)


@router.patch("/tasks/{task_id}", response_model=TaskResponse)
def update_task_route(task_id: str, payload: UpdateTaskRequest) -> TaskResponse:
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="title is required")

    task = update_task_title(task_id, title)
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return TaskResponse.model_validate(task)


@router.delete("/tasks/{task_id}", response_model=DeleteTaskResponse)
def delete_task_route(task_id: str) -> DeleteTaskResponse:
    deleted = delete_task(task_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="task not found")
    return DeleteTaskResponse(ok=True)


@router.post("/tasks/{task_id}/heartbeat", response_model=TaskResponse)
def heartbeat_route(task_id: str, payload: HeartbeatRequest) -> TaskResponse:
    task = heartbeat(task_id, payload.summary.strip())
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return TaskResponse.model_validate(task)


@router.post("/tasks/{task_id}/steps/{step_id}", response_model=TaskResponse)
def update_step_route(task_id: str, step_id: str, payload: UpdateStepRequest) -> TaskResponse:
    task = update_step(task_id, step_id, payload.status.value, payload.summary.strip())
    if task is None:
        raise HTTPException(status_code=404, detail="task or step not found")
    return TaskResponse.model_validate(task)


@router.post("/tasks/{task_id}/interrupt", response_model=TaskResponse)
def request_interrupt_route(task_id: str, payload: InterruptRequest) -> TaskResponse:
    task = request_interrupt(task_id, payload.reason.strip())
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return TaskResponse.model_validate(task)


@router.post("/tasks/{task_id}/interrupt/ack", response_model=TaskResponse)
def ack_interrupt_route(task_id: str, payload: InterruptAckRequest) -> TaskResponse:
    task = ack_interrupt(task_id, payload.summary.strip())
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    return TaskResponse.model_validate(task)


@router.get("/tasks/{task_id}/control", response_model=ControlStateResponse)
def control_state_route(task_id: str) -> ControlStateResponse:
    state = get_control_state(task_id)
    if state is None:
        raise HTTPException(status_code=404, detail="task not found")
    return ControlStateResponse.model_validate(state)


@router.get("/tasks/{task_id}/events/stream")
async def stream_events_route(
    request: Request,
    task_id: str,
    since: int = Query(default=0, ge=0),
) -> StreamingResponse:
    if get_task(task_id) is None:
        raise HTTPException(status_code=404, detail="task not found")

    last_seen = since
    header_last_id = request.headers.get("last-event-id")
    if header_last_id and header_last_id.isdigit():
        last_seen = max(last_seen, int(header_last_id))

    async def event_generator():
        nonlocal last_seen
        keepalive_deadline = time.monotonic() + 15

        while True:
            if await request.is_disconnected():
                break

            events = read_events(task_id, after_event_id=last_seen, limit=100)
            if events:
                for event in events:
                    last_seen = max(last_seen, int(event["id"]))
                    payload = {
                        "event_id": event["id"],
                        "task_id": task_id,
                        "event_type": event["event_type"],
                        "created_at": event["created_at"],
                        "payload": event["payload"],
                    }
                    yield (
                        f"id: {event['id']}\n"
                        f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
                    )
                keepalive_deadline = time.monotonic() + 15
            elif time.monotonic() >= keepalive_deadline:
                yield ": keepalive\n\n"
                keepalive_deadline = time.monotonic() + 15

            await asyncio.sleep(settings.sse_poll_seconds)

    headers = {
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
    }
    return StreamingResponse(event_generator(), media_type="text/event-stream", headers=headers)
