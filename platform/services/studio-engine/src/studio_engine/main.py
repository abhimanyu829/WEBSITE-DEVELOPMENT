from __future__ import annotations

from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from studio_engine.api.deps import AuthError
from studio_engine.api.routes import agent, chat, files, health, preview, templates, terminal, workspace, context
from studio_engine.config import get_settings
from studio_engine.db.session import dispose_db, get_session_factory, init_db
from studio_engine.llm.profiles import ensure_default_profiles
from studio_engine.observability.logging import configure_logging, log_event
from studio_engine.observability.tracing import set_trace_id


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(settings.log_level)
    await init_db()
    async with get_session_factory()() as session:
        await ensure_default_profiles(session)
        await session.commit()
    log_event("studio.startup", environment=settings.environment, database="ready")
    yield
    await dispose_db()


app = FastAPI(title="Studio Engine", version="1.0.0", lifespan=lifespan)
settings = get_settings()
origins = [origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type", "X-Request-Id"])


@app.middleware("http")
async def request_context_middleware(request: Request, call_next):
    trace_id = request.headers.get("x-request-id") or set_trace_id()
    response = await call_next(request)
    response.headers["x-trace-id"] = trace_id
    response.headers["x-request-id"] = trace_id
    return response


@app.exception_handler(AuthError)
async def auth_error_handler(_request: Request, exc: AuthError):
    return JSONResponse({"error": {"code": exc.code, "message": exc.message}}, status_code=exc.status_code)


@app.exception_handler(PermissionError)
async def permission_error_handler(_request: Request, exc: PermissionError):
    return JSONResponse({"error": {"code": "FORBIDDEN", "message": str(exc) or "Access denied."}}, status_code=403)


@app.exception_handler(Exception)
async def unhandled_error_handler(_request: Request, exc: Exception):
    log_event("studio.http.unhandled_error", level="error", error_type=type(exc).__name__)
    return JSONResponse({"error": {"code": "INTERNAL_ERROR", "message": "Internal engine error."}}, status_code=500)


app.include_router(health.router, prefix="/api/v1", tags=["health"])
app.include_router(chat.router, prefix="/api/v1", tags=["studio"])
app.include_router(agent.router, prefix="/api/v1", tags=["studio"])
app.include_router(context.router, prefix='/api/v1')
app.include_router(workspace.router, prefix="/api/v1", tags=["workspace"])
app.include_router(files.router, prefix="/api/v1", tags=["files"])
app.include_router(preview.router, prefix="/api/v1", tags=["preview"])
app.include_router(terminal.router, prefix="/api/v1", tags=["terminal"])
app.include_router(templates.router, prefix="/api/v1", tags=["templates"])
