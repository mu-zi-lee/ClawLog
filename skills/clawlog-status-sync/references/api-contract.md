# ClawLog API Contract

Use these endpoints for status synchronization.

## Task

- `POST /api/tasks`
  - Request: `{ "title": string, "steps": string[] }`
  - Response: task object with `id` and `steps[].id`

- `GET /api/tasks/{task_id}`
  - Response: current task snapshot

## Runtime Updates

- `POST /api/tasks/{task_id}/heartbeat`
  - Request: `{ "summary": string }`

- `POST /api/tasks/{task_id}/steps/{step_id}`
  - Request: `{ "status": "pending|running|done|failed|interrupted", "summary": string }`

## Soft Stop Control

- `POST /api/tasks/{task_id}/interrupt`
  - Request: `{ "mode": "soft_stop", "reason": string }`

- `GET /api/tasks/{task_id}/control`
  - Response: `{ "task_id": string, "status": string, "interrupt_requested": boolean, "updated_at": string }`

- `POST /api/tasks/{task_id}/interrupt/ack`
  - Request: `{ "summary": string }`

## Event Stream

- `GET /api/tasks/{task_id}/events/stream`
  - Server-Sent Events stream
  - Event payload contains:
    - `event_id`
    - `task_id`
    - `event_type`
    - `created_at`
    - `payload`
