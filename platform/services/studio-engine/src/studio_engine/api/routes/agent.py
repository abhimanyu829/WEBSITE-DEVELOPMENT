from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from studio_engine.api.routes.compose import router as composer_router
from sqlalchemy import or_, select

from studio_engine.agent.service import ACTIVE_TASKS, request_cancel
from studio_engine.api.deps import AuthError, get_current_claims
from studio_engine.db.models import StudioAgentRun, StudioFeedback, utcnow
from studio_engine.db.session import get_session_factory
from studio_engine.api.schemas import FeedbackRequest

router = APIRouter()
router.include_router(composer_router)


async def _find_run(session, run_id: str, claims: dict) -> StudioAgentRun | None:
    run = (await session.execute(select(StudioAgentRun).where(StudioAgentRun.id == run_id))).scalar_one_or_none()
    if run is None:
        candidates = (await session.execute(select(StudioAgentRun).where(StudioAgentRun.session_id == run_id))).scalars().all()
        run = candidates[-1] if candidates else None
    if run is None:
        return None
    if str(run.org_id) != str(claims.get("org_id")):
        raise AuthError("FORBIDDEN", "Task belongs to another organization.", 403)
    if claims.get("project_id") and str(run.project_id) != str(claims.get("project_id")):
        raise AuthError("FORBIDDEN", "Task belongs to another project.", 403)
    return run


@router.get("/agent/task/{task_id}")
async def get_agent_task(task_id: str, claims: dict = Depends(get_current_claims)):
    async with get_session_factory()() as session:
        run = await _find_run(session, task_id, claims)
        if run is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Task not found."}}, status_code=404)
        return {
            "task_id": run.session_id or run.id,
            "run_id": run.id,
            "status": run.status,
            "mode": run.mode,
            "summary": run.summary,
            "error": run.error,
            "error_code": run.error_code,
            "stages": run.stages,
            "tool_calls": [{key: call.get(key) for key in ("tool", "success", "error_code", "latency_ms")} for call in (run.tool_calls or []) if isinstance(call, dict)],
            "verification": run.verification,
            "files_changed": (run.verification or {}).get("changedPaths", []),
            "created_at": run.created_at.isoformat() if run.created_at else None,
            "completed_at": run.completed_at.isoformat() if run.completed_at else None,
        }


@router.get("/agent/task/{task_id}/verification")
async def get_agent_task_verification(task_id: str, claims: dict = Depends(get_current_claims)):
    async with get_session_factory()() as session:
        run = await _find_run(session, task_id, claims)
        if run is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Task not found."}}, status_code=404)
        return {"task_id": run.session_id or run.id, "run_id": run.id, "status": run.status, "verification": run.verification}


@router.post("/agent/task/{task_id}/cancel")
async def cancel_agent_task(task_id: str, claims: dict = Depends(get_current_claims)):
    org_id = str(claims.get("org_id"))
    cancelled_active = False
    for active_task_id, info in list(ACTIVE_TASKS.items()):
        if active_task_id == task_id or info.get("run_id") == task_id:
            if str(info.get("org_id")) != org_id:
                raise AuthError("FORBIDDEN", "Task belongs to another organization.", 403)
            request_cancel(active_task_id, org_id)
            cancelled_active = True
    async with get_session_factory()() as session:
        run = await _find_run(session, task_id, claims)
        if run is not None:
            if run.status in ("running", "pending", "planning", "editing", "verifying"):
                run.status = "cancelled"
                run.error = "Run cancelled by user."
                run.error_code = "STUDIO_CANCELLED"
                run.completed_at = utcnow()
                run.updated_at = utcnow()
                await session.commit()
            return {"task_id": run.session_id or run.id, "run_id": run.id, "status": run.status, "cancel_requested": True, "active": cancelled_active}
    if cancelled_active:
        return {"task_id": task_id, "status": "cancelling", "cancel_requested": True, "active": True}
    return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Task not found."}}, status_code=404)


@router.post("/agent/task/{task_id}/feedback")
async def task_feedback(task_id: str, input: FeedbackRequest, claims: dict = Depends(get_current_claims)):
    async with get_session_factory()() as session:
        run = await _find_run(session, task_id, claims)
        if run is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Task not found."}}, status_code=404)
        row = StudioFeedback(agent_run_id=run.id, rating=input.rating, comment=input.comment, created_at=utcnow())
        session.add(row)
        await session.commit()
        return {"ok": True, "feedback_id": row.id, "run_id": run.id, "rating": row.rating}
