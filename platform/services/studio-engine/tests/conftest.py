import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in os.sys.path:
    os.sys.path.insert(0, str(SRC))

_TMP = Path(tempfile.mkdtemp(prefix="studio-engine-tests-"))
os.environ.setdefault("STUDIO_ENGINE_ENVIRONMENT", "test")
os.environ.setdefault("STUDIO_ENGINE_DATABASE_URL", f"sqlite+aiosqlite:///{(_TMP / 'engine.db').as_posix()}")
os.environ.setdefault("STUDIO_ENGINE_STORAGE_DIR", str(_TMP / "storage"))
os.environ.setdefault("STUDIO_ENGINE_JWT_SECRET", "studio-engine-test-secret")
os.environ.setdefault("STUDIO_ENGINE_ALLOW_INSECURE_LOCAL", "false")
