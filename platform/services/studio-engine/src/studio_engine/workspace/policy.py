from pathlib import Path
from uuid import UUID

from studio_engine.config import get_settings


def policy_path(workspace_id: str) -> Path:
    return get_settings().storage_path / 'workspaces' / str(UUID(str(workspace_id))) / 'autonomy'


def autonomy(workspace_id: str) -> int:
    try:
        value = int(policy_path(workspace_id).read_text(encoding='ascii'))
        return value if 1 <= value <= 5 else 1
    except FileNotFoundError:
        return 3
    except (OSError, ValueError):
        return 1