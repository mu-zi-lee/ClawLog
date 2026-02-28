#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from typing import Any

STEP_STATUSES = {"pending", "running", "done", "failed", "interrupted"}


def api_request(method: str, url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    request = urllib.request.Request(url, data=data, headers=headers, method=method)

    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            body = response.read().decode("utf-8")
            return json.loads(body)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {err.code} {url}: {detail}") from err
    except urllib.error.URLError as err:
        raise RuntimeError(f"Network error {url}: {err.reason}") from err


def main() -> int:
    parser = argparse.ArgumentParser(description="Update ClawLog task status from agent scripts.")
    parser.add_argument("--base-url", default="http://localhost:8000", help="ClawLog API base URL")
    parser.add_argument("--task-id", required=True, help="Task UUID")

    parser.add_argument("--check-interrupt", action="store_true", help="Read interrupt control state")

    parser.add_argument("--heartbeat", action="store_true", help="Send heartbeat")
    parser.add_argument("--heartbeat-summary", default="", help="Heartbeat summary")

    parser.add_argument("--step-id", default="", help="Step UUID")
    parser.add_argument("--step-status", default="", help="Step status")
    parser.add_argument("--step-summary", default="", help="Step summary")

    parser.add_argument("--request-soft-stop", action="store_true", help="Request soft stop")
    parser.add_argument("--interrupt-reason", default="", help="Reason for soft stop")

    parser.add_argument("--ack-interrupt", action="store_true", help="Acknowledge soft stop")
    parser.add_argument("--ack-summary", default="", help="Summary for interrupt ack")

    args = parser.parse_args()

    base = args.base_url.rstrip("/")
    task_id = args.task_id

    action_count = sum(
        [
            1 if args.check_interrupt else 0,
            1 if args.heartbeat else 0,
            1 if args.step_status else 0,
            1 if args.request_soft_stop else 0,
            1 if args.ack_interrupt else 0,
        ]
    )

    if action_count == 0:
        parser.error("No action selected. Use at least one action flag.")

    try:
        if args.check_interrupt:
            state = api_request("GET", f"{base}/api/tasks/{task_id}/control")
            print(json.dumps(state, ensure_ascii=False))
            if state.get("interrupt_requested"):
                return 20

        if args.heartbeat:
            updated = api_request(
                "POST",
                f"{base}/api/tasks/{task_id}/heartbeat",
                {"summary": args.heartbeat_summary},
            )
            print(json.dumps(updated, ensure_ascii=False))

        if args.step_status:
            if args.step_status not in STEP_STATUSES:
                parser.error(f"Invalid --step-status. Expected one of: {', '.join(sorted(STEP_STATUSES))}")
            if not args.step_id:
                parser.error("--step-id is required when --step-status is set")

            updated = api_request(
                "POST",
                f"{base}/api/tasks/{task_id}/steps/{args.step_id}",
                {
                    "status": args.step_status,
                    "summary": args.step_summary,
                },
            )
            print(json.dumps(updated, ensure_ascii=False))

        if args.request_soft_stop:
            updated = api_request(
                "POST",
                f"{base}/api/tasks/{task_id}/interrupt",
                {"mode": "soft_stop", "reason": args.interrupt_reason},
            )
            print(json.dumps(updated, ensure_ascii=False))

        if args.ack_interrupt:
            updated = api_request(
                "POST",
                f"{base}/api/tasks/{task_id}/interrupt/ack",
                {"summary": args.ack_summary},
            )
            print(json.dumps(updated, ensure_ascii=False))

        return 0
    except RuntimeError as err:
        print(str(err), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
