from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any, Awaitable, Callable

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from studio_engine.agent.service import request_cancel, run_studio_task
from studio_engine.api.deps import AuthError, get_current_claims, require_project_access
from studio_engine.api.schemas import AgentTaskRequest, ChatRequest
from studio_engine.db.session import get_session_factory
from studio_engine.modes.orchestrator import orchestrate_chat, orchestrate_task

router = APIRouter()


def _format_sse(event: str, payload: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, separators=(',', ':'), default=str)}\n\n"


def sanitize_result(result: dict[str, Any]) -> dict[str, Any]:
    verification = dict(result.get("verification") or {})
    vision = verification.get("visionChecks")
    if isinstance(vision, dict):
        verification["visionChecks"] = {key: value for key, value in vision.items() if key in ("checked", "passed", "reasons", "domChecks", "pixelSamples")}
    tool_calls = []
    for call in result.get("tool_calls") or []:
        if isinstance(call, dict):
            tool_calls.append({key: call.get(key) for key in ("tool", "success", "error_code", "latency_ms")})
    plan = result.get("plan") or {}
    safe_plan = {"goal": plan.get("goal"), "mode": plan.get("mode"), "steps": plan.get("steps") or [], "expected": plan.get("expected") or {}, "tool_names": [call.get("tool") for call in plan.get("tool_calls") or [] if isinstance(call, dict)]} if isinstance(plan, dict) else {}
    payload = {key: value for key, value in result.items() if key not in ("files",)}
    payload["tool_calls"] = tool_calls
    payload["verification"] = verification
    payload["plan"] = safe_plan
    payload.pop("summary_payload", None)
    return payload


def task_sse_response(
    request: Request,
    *,
    org_id: str,
    user_id: str | None,
    task_id: str,
    runner: Callable[[Callable[[str, dict[str, Any]], Awaitable[None]]], Awaitable[dict[str, Any]]],
) -> StreamingResponse:
    async def generator():
        queue: asyncio.Queue[tuple[str, Any] | None] = asyncio.Queue()

        async def emit(event: str, payload: dict[str, Any]) -> None:
            await queue.put((event, payload))

        async def execute() -> None:
            try:
                result = await runner(emit)
                await queue.put(("result", sanitize_result(result)))
                await queue.put(("done", {"task_id": task_id, "run_id": result.get("run_id"), "status": result.get("status"), "edits_remaining": result.get("edits_remaining"), "recovered": result.get("recovered", False)}))
            except AuthError as exc:
                await queue.put(("error", {"code": exc.code, "message": exc.message, "status": exc.status_code}))
                await queue.put(("done", {"task_id": task_id, "status": "failed", "code": exc.code}))
            except Exception as exc:
                code = "SANDBOX_UNAVAILABLE" if type(exc).__name__ == "SandboxUnavailableError" else "AGENT_FAILED"
                message = str(exc) if code == "SANDBOX_UNAVAILABLE" else "The task could not be completed. Please retry."
                await queue.put(("error", {"code": code, "message": message, "status": 503 if code == "SANDBOX_UNAVAILABLE" else 500}))
                await queue.put(("done", {"task_id": task_id, "status": "failed", "code": code}))
            finally:
                await queue.put(None)

        yield _format_sse("started", {"task_id": task_id, "status": "running"})
        task = asyncio.create_task(execute())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                event, payload = item
                yield _format_sse(event, payload)
                if await request.is_disconnected():
                    request_cancel(task_id, org_id)
                    break
        finally:
            if not task.done():
                request_cancel(task_id, org_id)
            await asyncio.gather(task, return_exceptions=True)

    return StreamingResponse(generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


async def _run_chat_task(req: ChatRequest, claims: dict[str, Any], task_id: str, emit):
    async with get_session_factory()() as session:
        try:
            result = await orchestrate_chat(
                session,
                org_id=str(claims["org_id"]),
                user_id=str(claims.get("user_id")) if claims.get("user_id") else None,
                project_id=req.project_id,
                message=req.message,
                mode=req.mode or "chat",
                locked_mode=req.locked_mode,
                conversation_id=req.conversation_id,
                session_id=req.session_id,
                files=req.files,
                template_version_id=req.template_version_id,
                model_profile=req.model_profile,
                model_config_id=req.model_config_id,
                edits_remaining=req.edits_remaining,
                history=req.history,
                task_id=task_id,
                on_event=emit,
            )
            await session.commit()
            return result
        except Exception:
            await session.rollback()
            raise


@router.post("/chat")
async def chat(request: Request, req: ChatRequest, claims: dict[str, Any] = Depends(get_current_claims)):
    require_project_access(claims, req.project_id)
    task_id = req.task_id or str(uuid.uuid4())
    return task_sse_response(request, org_id=str(claims["org_id"]), user_id=str(claims.get("user_id")) if claims.get("user_id") else None, task_id=task_id, runner=lambda emit: _run_chat_task(req, claims, task_id, emit))


async def _run_agent_task(req: AgentTaskRequest, claims: dict[str, Any], task_id: str, emit):
    async with get_session_factory()() as session:
        try:
            result = await orchestrate_task(
                session,
                org_id=str(claims["org_id"]),
                user_id=str(claims.get("user_id")) if claims.get("user_id") else None,
                project_id=req.project_id,
                message=req.message,
                mode=req.mode or "auto",
                locked_mode=req.locked_mode,
                conversation_id=req.conversation_id,
                session_id=req.session_id,
                files=req.files,
                template_version_id=req.template_version_id,
                model_profile=req.model_profile,
                model_config_id=req.model_config_id,
                edits_remaining=req.edits_remaining,
                history=req.history,
                task_id=task_id,
                on_event=emit,
            )
            await session.commit()
            return result
        except Exception:
            await session.rollback()
            raise


@router.post("/agent/task")
async def agent_task(request: Request, req: AgentTaskRequest, claims: dict[str, Any] = Depends(get_current_claims)):
    require_project_access(claims, req.project_id)
    task_id = req.task_id or str(uuid.uuid4())
    return task_sse_response(request, org_id=str(claims["org_id"]), user_id=str(claims.get("user_id")) if claims.get("user_id") else None, task_id=task_id, runner=lambda emit: _run_agent_task(req, claims, task_id, emit))
