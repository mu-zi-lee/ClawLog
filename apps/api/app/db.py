from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any

from .config import settings
from .schemas import StepStatus, TaskStatus


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def get_connection() -> sqlite3.Connection:
    settings.db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(settings.db_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tasks (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              interrupt_requested INTEGER NOT NULL DEFAULT 0,
              last_output_summary TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              last_heartbeat_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS steps (
              id TEXT PRIMARY KEY,
              task_id TEXT NOT NULL,
              step_index INTEGER NOT NULL,
              description TEXT NOT NULL,
              status TEXT NOT NULL,
              summary TEXT NOT NULL DEFAULT '',
              updated_at TEXT NOT NULL,
              FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS events (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              task_id TEXT NOT NULL,
              event_type TEXT NOT NULL,
              payload TEXT NOT NULL,
              created_at TEXT NOT NULL,
              FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_steps_task ON steps(task_id, step_index);
            CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, id);
            """
        )


def _insert_event(conn: sqlite3.Connection, task_id: str, event_type: str, payload: dict[str, Any]) -> None:
    conn.execute(
        """
        INSERT INTO events(task_id, event_type, payload, created_at)
        VALUES (?, ?, ?, ?)
        """,
        (task_id, event_type, json.dumps(payload, ensure_ascii=False), now_iso()),
    )


def _row_to_step(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "index": row["step_index"],
        "description": row["description"],
        "status": row["status"],
        "summary": row["summary"],
        "updated_at": row["updated_at"],
    }


def _task_from_conn(conn: sqlite3.Connection, task_id: str) -> dict[str, Any] | None:
    task_row = conn.execute(
        """
        SELECT id, title, status, interrupt_requested, last_output_summary,
               created_at, updated_at, last_heartbeat_at
        FROM tasks
        WHERE id = ?
        """,
        (task_id,),
    ).fetchone()
    if task_row is None:
        return None

    step_rows = conn.execute(
        """
        SELECT id, task_id, step_index, description, status, summary, updated_at
        FROM steps
        WHERE task_id = ?
        ORDER BY step_index ASC
        """,
        (task_id,),
    ).fetchall()

    return {
        "id": task_row["id"],
        "title": task_row["title"],
        "status": task_row["status"],
        "interrupt_requested": bool(task_row["interrupt_requested"]),
        "last_output_summary": task_row["last_output_summary"],
        "created_at": task_row["created_at"],
        "updated_at": task_row["updated_at"],
        "last_heartbeat_at": task_row["last_heartbeat_at"],
        "steps": [_row_to_step(item) for item in step_rows],
    }


def create_task(title: str, steps: list[str]) -> dict[str, Any]:
    task_id = str(uuid.uuid4())
    created_at = now_iso()

    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO tasks(id, title, status, interrupt_requested, last_output_summary,
                              created_at, updated_at, last_heartbeat_at)
            VALUES (?, ?, ?, 0, '', ?, ?, ?)
            """,
            (task_id, title, TaskStatus.running.value, created_at, created_at, created_at),
        )

        for idx, description in enumerate(steps, start=1):
            conn.execute(
                """
                INSERT INTO steps(id, task_id, step_index, description, status, summary, updated_at)
                VALUES (?, ?, ?, ?, ?, '', ?)
                """,
                (str(uuid.uuid4()), task_id, idx, description, StepStatus.pending.value, created_at),
            )

        _insert_event(
            conn,
            task_id,
            "task_created",
            {"title": title, "step_count": len(steps)},
        )

        task = _task_from_conn(conn, task_id)

    if task is None:
        raise RuntimeError("task creation failed")
    return task


def get_task(task_id: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        return _task_from_conn(conn, task_id)


def update_task_title(task_id: str, title: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task = _task_from_conn(conn, task_id)
        if task is None:
            return None

        updated_at = now_iso()
        conn.execute(
            """
            UPDATE tasks
            SET title = ?, updated_at = ?
            WHERE id = ?
            """,
            (title, updated_at, task_id),
        )
        _insert_event(conn, task_id, "task_renamed", {"title": title})

        refreshed = _task_from_conn(conn, task_id)

    return refreshed


def delete_task(task_id: str) -> bool:
    with get_connection() as conn:
        task = conn.execute(
            "SELECT id FROM tasks WHERE id = ?",
            (task_id,),
        ).fetchone()
        if task is None:
            return False

        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    return True


def list_recent_tasks(limit: int = 20) -> list[dict[str, Any]]:
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT t.id,
                   t.title,
                   t.status,
                   t.interrupt_requested,
                   t.updated_at,
                   COALESCE(s.done_steps, 0) AS done_steps,
                   COALESCE(s.total_steps, 0) AS total_steps
            FROM tasks t
            LEFT JOIN (
                SELECT task_id,
                       SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_steps,
                       COUNT(*) AS total_steps
                FROM steps
                GROUP BY task_id
            ) s
            ON s.task_id = t.id
            ORDER BY t.updated_at DESC
            LIMIT ?
            """,
            (max(1, limit),),
        ).fetchall()

    return [
        {
            "id": row["id"],
            "title": row["title"],
            "status": row["status"],
            "interrupt_requested": bool(row["interrupt_requested"]),
            "updated_at": row["updated_at"],
            "done_steps": int(row["done_steps"]),
            "total_steps": int(row["total_steps"]),
        }
        for row in rows
    ]


def heartbeat(task_id: str, summary: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task = _task_from_conn(conn, task_id)
        if task is None:
            return None

        updated_at = now_iso()
        conn.execute(
            """
            UPDATE tasks
            SET last_heartbeat_at = ?, updated_at = ?,
                last_output_summary = CASE WHEN ? != '' THEN ? ELSE last_output_summary END
            WHERE id = ?
            """,
            (updated_at, updated_at, summary, summary, task_id),
        )
        _insert_event(conn, task_id, "heartbeat", {"summary": summary})

        refreshed = _task_from_conn(conn, task_id)

    return refreshed


def _derive_task_status(step_statuses: list[str], interrupt_requested: bool) -> str:
    if not step_statuses:
        return TaskStatus.pending.value
    if any(status == StepStatus.failed.value for status in step_statuses):
        return TaskStatus.failed.value
    if all(status == StepStatus.done.value for status in step_statuses):
        return TaskStatus.done.value

    has_running = any(status == StepStatus.running.value for status in step_statuses)
    has_pending = any(status == StepStatus.pending.value for status in step_statuses)

    if has_running:
        return TaskStatus.running.value
    if interrupt_requested and not has_running:
        return TaskStatus.interrupted.value
    if has_pending:
        return TaskStatus.running.value
    return TaskStatus.pending.value


def update_step(task_id: str, step_id: str, status: str, summary: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task_row = conn.execute(
            "SELECT id, interrupt_requested FROM tasks WHERE id = ?",
            (task_id,),
        ).fetchone()
        if task_row is None:
            return None

        step_row = conn.execute(
            "SELECT id FROM steps WHERE id = ? AND task_id = ?",
            (step_id, task_id),
        ).fetchone()
        if step_row is None:
            return None

        updated_at = now_iso()
        conn.execute(
            """
            UPDATE steps
            SET status = ?, summary = ?, updated_at = ?
            WHERE id = ? AND task_id = ?
            """,
            (status, summary, updated_at, step_id, task_id),
        )

        statuses = [
            row["status"]
            for row in conn.execute("SELECT status FROM steps WHERE task_id = ?", (task_id,)).fetchall()
        ]
        new_task_status = _derive_task_status(statuses, bool(task_row["interrupt_requested"]))

        conn.execute(
            """
            UPDATE tasks
            SET status = ?, updated_at = ?,
                last_output_summary = CASE WHEN ? != '' THEN ? ELSE last_output_summary END
            WHERE id = ?
            """,
            (new_task_status, updated_at, summary, summary, task_id),
        )

        _insert_event(
            conn,
            task_id,
            "step_updated",
            {
                "step_id": step_id,
                "status": status,
                "summary": summary,
                "task_status": new_task_status,
            },
        )

        refreshed = _task_from_conn(conn, task_id)

    return refreshed


def request_interrupt(task_id: str, reason: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task = _task_from_conn(conn, task_id)
        if task is None:
            return None

        updated_at = now_iso()
        conn.execute(
            """
            UPDATE tasks
            SET interrupt_requested = 1,
                updated_at = ?,
                status = CASE WHEN status IN ('done', 'failed', 'interrupted') THEN status ELSE 'running' END
            WHERE id = ?
            """,
            (updated_at, task_id),
        )
        _insert_event(conn, task_id, "interrupt_requested", {"mode": "soft_stop", "reason": reason})

        refreshed = _task_from_conn(conn, task_id)

    return refreshed


def ack_interrupt(task_id: str, summary: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task = _task_from_conn(conn, task_id)
        if task is None:
            return None

        updated_at = now_iso()
        conn.execute(
            """
            UPDATE tasks
            SET status = 'interrupted',
                updated_at = ?,
                last_output_summary = CASE WHEN ? != '' THEN ? ELSE last_output_summary END
            WHERE id = ?
            """,
            (updated_at, summary, summary, task_id),
        )
        _insert_event(conn, task_id, "interrupt_ack", {"summary": summary})

        refreshed = _task_from_conn(conn, task_id)

    return refreshed


def get_control_state(task_id: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        task = conn.execute(
            "SELECT id, status, interrupt_requested, updated_at FROM tasks WHERE id = ?",
            (task_id,),
        ).fetchone()

    if task is None:
        return None

    return {
        "task_id": task["id"],
        "status": task["status"],
        "interrupt_requested": bool(task["interrupt_requested"]),
        "updated_at": task["updated_at"],
    }


def read_events(task_id: str, after_event_id: int, limit: int = 100) -> list[dict[str, Any]]:
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, event_type, payload, created_at
            FROM events
            WHERE task_id = ? AND id > ?
            ORDER BY id ASC
            LIMIT ?
            """,
            (task_id, after_event_id, limit),
        ).fetchall()

    events: list[dict[str, Any]] = []
    for row in rows:
        events.append(
            {
                "id": row["id"],
                "event_type": row["event_type"],
                "created_at": row["created_at"],
                "payload": json.loads(row["payload"]),
            }
        )
    return events
