#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def api_request(method: str, url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {err.code} {url}: {detail}") from err
    except urllib.error.URLError as err:
        raise RuntimeError(f"Network error {url}: {err.reason}") from err


def parse_steps(args: argparse.Namespace) -> list[str]:
    steps: list[str] = [item.strip() for item in (args.step or []) if item.strip()]

    if args.steps_file:
        data = Path(args.steps_file).read_text(encoding="utf-8")
        steps.extend(line.strip() for line in data.splitlines() if line.strip())

    unique_steps: list[str] = []
    for step in steps:
        if step not in unique_steps:
            unique_steps.append(step)

    return unique_steps


def main() -> int:
    parser = argparse.ArgumentParser(description="Create a ClawLog task and print step IDs.")
    parser.add_argument("--base-url", default="http://localhost:8000", help="ClawLog API base URL")
    parser.add_argument("--title", required=True, help="Task title")
    parser.add_argument("--step", action="append", help="Step text (repeatable)")
    parser.add_argument("--steps-file", default="", help="Optional file with one step per line")
    parser.add_argument("--pretty", action="store_true", help="Pretty print JSON output")
    args = parser.parse_args()

    steps = parse_steps(args)
    if not args.title.strip():
        parser.error("--title cannot be empty")
    if not steps:
        parser.error("Provide at least one step via --step or --steps-file")

    try:
        task = api_request(
            "POST",
            f"{args.base_url.rstrip('/')}/api/tasks",
            {"title": args.title.strip(), "steps": steps},
        )
    except RuntimeError as err:
        print(str(err), file=sys.stderr)
        return 1

    if args.pretty:
        print(json.dumps(task, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(task, ensure_ascii=False))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
