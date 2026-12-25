"""NDJSON streams that can hand localhost hops to the browser's Forge local helper (`relay` events) while they run."""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Any

from fastapi.responses import StreamingResponse

from app.services.local_relay import RelayContext

HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}


def ndjson(events: AsyncIterator[dict[str, Any]]) -> StreamingResponse:
    async def stream():
        try:
            async for event in events:
                yield json.dumps(event, default=str) + "\n"
        except Exception as exc:  # the status line is already sent: report the failure as a final event
            yield json.dumps({"type": "error", "message": str(exc) or "The run failed unexpectedly."}) + "\n"
    return StreamingResponse(stream(), media_type="application/x-ndjson", headers=HEADERS)


def with_relay(user_id, make_events: Callable[[RelayContext | None], AsyncIterator[dict[str, Any]]], use_helper: bool) -> StreamingResponse:
    """Without the helper this is a plain stream. With it, relay jobs and the run's own events share one stream."""
    if not use_helper:
        return ndjson(make_events(None))
    queue: asyncio.Queue = asyncio.Queue()
    relay = RelayContext(user_id, queue.put)

    async def produce() -> None:
        try:
            async for event in make_events(relay):
                await queue.put(event)
        except Exception as exc:  # noqa: BLE001
            await queue.put({"type": "error", "message": str(exc) or "The run failed unexpectedly."})
        finally:
            await queue.put(None)

    async def events():
        task = asyncio.create_task(produce())
        try:
            while (event := await queue.get()) is not None:
                yield event
        finally:
            if not task.done():
                task.cancel()

    return ndjson(events())
