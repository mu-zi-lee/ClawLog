#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import subprocess
import time
import urllib.error
import urllib.request


def read_control(base_url: str, task_id: str) -> dict:
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/api/tasks/{task_id}/control",
        headers={"Accept": "application/json"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=15) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Poll ClawLog control state and react to soft-stop requests.")
    parser.add_argument("--base-url", default="http://localhost:8000")
    parser.add_argument("--task-id", required=True)
    parser.add_argument("--interval", type=float, default=2.0)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--on-interrupt-cmd", default="", help="Optional shell command to run once interrupted")
    args = parser.parse_args()

    base_url = args.base_url.rstrip("/")
    interval = max(0.3, args.interval)

    while True:
        try:
            state = read_control(base_url, args.task_id)
        except urllib.error.HTTPError as err:
            print(f"HTTP {err.code}: {err.read().decode('utf-8', errors='replace')}")
            return 1
        except urllib.error.URLError as err:
            print(f"Network error: {err.reason}")
            return 1

        print(json.dumps(state, ensure_ascii=False))

        if state.get("interrupt_requested"):
            if args.on_interrupt_cmd:
                subprocess.run(args.on_interrupt_cmd, shell=True, check=False)
            return 20

        if args.once:
            return 0

        time.sleep(interval)


if __name__ == "__main__":
    raise SystemExit(main())
