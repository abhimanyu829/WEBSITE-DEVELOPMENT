from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from studio_engine.api.deps import get_current_claims, require_project_access
from studio_engine.db.session import get_session_factory
from studio_engine.security.path_policy import validate_project_path
from studio_engine.workspace.manager import get_workspace_by_project, read_canonical_files
from studio_engine.agent.safe_apply import contains_secret, safe

router = APIRouter()

class ContextRequest(BaseModel):
    project_id: str = Field(min_length=1, max_length=160)
    mentions: list[dict] = Field(max_length=20)

@router.post('/context/resolve')
async def resolve_context(body: ContextRequest, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, body.project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=body.project_id, org_id=str(claims['org_id']))
        files = await read_canonical_files(session, workspace.id) if workspace else {}
    visible = {}
    for path, text in files.items():
        try:
            safe(path)
        except ValueError:
            continue
        if not contains_secret(path) and not contains_secret(text):
            visible[path] = text
    files = visible
    budget = 40000
    resolved, warnings = [], []
    for mention in body.mentions:
        kind, target = str(mention.get('kind', '')), str(mention.get('target', ''))
        if not target.strip() or len(target) > 400 or contains_secret(target) or not budget:
            warnings.append({'warning': 'Context unavailable or budget exhausted'})
            continue
        mention = {'kind': kind, 'target': target}
        matches = []
        if kind == 'file':
            try: target = validate_project_path(target); matches = [target] if target in files else []
            except Exception: matches = []
        elif kind == 'folder': matches = [p for p in files if p.startswith(target.rstrip('/') + '/')][:80]
        elif kind == 'symbol': matches = [p for p, text in files.items() if target in text][:40]
        elif kind == 'codebase': matches = [p for p, text in files.items() if target.lower() in text.lower()][:40]
        if not matches: warnings.append({'mention': mention, 'warning': 'Target not found'}); continue
        content = ('\n'.join(f'{p} ({len(files[p])} chars)' for p in matches) if kind == 'folder'
                   else '\n\n'.join(f'// {p}\n{files[p][:12000]}' for p in matches))[:budget]
        budget -= len(content)
        resolved.append({'mention': mention, 'content': content, 'tokens': (len(content) + 3) // 4})
    return {'resolved': resolved, 'warnings': warnings}