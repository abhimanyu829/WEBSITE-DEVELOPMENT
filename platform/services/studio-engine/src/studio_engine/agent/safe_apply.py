"""Stage untrusted edits outside the live workspace. Publish only verified bytes."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from html.parser import HTMLParser
from pathlib import Path

from studio_engine.config import get_settings
from studio_engine.security.path_policy import assert_safe_write, resolve_workspace_path
from studio_engine.security.secret_redactor import redact_secrets


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def hashes(files):
    return {p: sha(text.encode()) for p, text in files.items()}


def contains_secret(text: str) -> bool:
    # A Zod field declaration is not a password assignment. Only mask the
    # complete generated numeric validator, never a quoted value or default.
    checked = re.sub(r'(?m)^[ \t]*password: z\.string\(\)\.min\(\d+\)\.max\(\d+\),\r?$',
                     'validator', text)
    checked = re.sub(r'(?m)^([ \t]*const (?:token|secret) = )(request\.cookies\.get|signSession|crypto\.randomBytes)\(',
                     r'\1(\2(', checked)
    return redact_secrets(checked) != checked


def safe(path: str):
    if (assert_safe_write(path) != path or ':' in path or any(
            part.endswith((' ', '.')) or part.lower() in {'.git', '.data', 'node_modules', '.next'}
            or part.lower().startswith('.env') for part in path.split('/'))):
        raise ValueError('Unsafe project path')


def atomic(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def backup(root, original, paths, run_id, workspace_id):
    folder = get_settings().storage_path / 'backups' / run_id / str(time.time_ns())
    folder.mkdir(parents=True, mode=0o700)
    manifest = {'workspace_id': workspace_id, 'files': paths, 'checksums': {}}
    for index, path in enumerate(paths):
        safe(path)
        target = resolve_workspace_path(root, path)
        if path not in original:
            if target.exists():
                raise ValueError('Unexpected file')
            manifest['checksums'][path] = None
            continue
        raw = target.read_bytes()
        if raw not in (original[path].encode(), original[path].replace('\n', os.linesep).encode()):
            raise ValueError('Workspace changed on disk')
        atomic(folder / str(index), raw)
        manifest['checksums'][path] = sha(raw)
    atomic(folder / 'manifest.json', json.dumps(manifest).encode())
    return folder


def restore(root, folder):
    manifest = json.loads((folder / 'manifest.json').read_bytes())
    for index, path in enumerate(manifest['files']):
        safe(path)
        target = resolve_workspace_path(root, path)
        expected = manifest['checksums'][path]
        if expected is None:
            target.unlink(missing_ok=True)
        else:
            data = (folder / str(index)).read_bytes()
            if sha(data) != expected:
                raise OSError('Backup checksum mismatch')
            atomic(target, data)
            if sha(target.read_bytes()) != expected:
                raise OSError('Restore checksum mismatch')


def retain(folder, workspace_id):
    (folder / 'applied').touch()
    successes = []
    for marker in folder.parent.parent.glob('*/*/applied'):
        manifest = json.loads((marker.parent / 'manifest.json').read_bytes())
        if manifest['workspace_id'] == workspace_id:
            successes.append(marker.parent)
    for old in sorted(successes, key=lambda p: p.name, reverse=True)[5:]:
        shutil.rmtree(old)


def command(stage, check):
    # Only a trusted, locally provisioned image may execute project scripts.
    docker = shutil.which('docker')
    if not docker:
        raise OSError('Runner unavailable')
    args = {'typescript': ['tsc', '--noEmit'], 'build': ['npm', 'run', 'build'],
            'tests': ['npm', 'test']}[check]
    name = 'studio-' + stage.name.lower()
    argv = [docker, 'run', '--pull=never', '--rm', '--name', name, '--network=none',
            '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=1g', '--pids-limit=128',
            '--volume', f'{stage}:/workspace', '--workdir', '/workspace',
            'studio-verifier:local', *args]
    try:
        return subprocess.run(argv, shell=False, timeout=90, capture_output=True, check=False)
    except subprocess.TimeoutExpired:
        subprocess.run([docker, 'rm', '-f', name], shell=False, timeout=10, capture_output=True)
        raise


def verify(files):
    checks = {key: {'status': 'skipped', 'reason': 'Earlier check failed'}
              for key in ('syntax', 'typescript', 'build', 'tests')}
    key = 'syntax'
    path = None
    try:
        with tempfile.TemporaryDirectory(prefix='composer-') as temp:
            stage = Path(temp)
            for path, text in files.items():
                safe(path)
                if contains_secret(text):
                    raise ValueError('Sensitive file')
                atomic(resolve_workspace_path(stage, path), text.encode())
                if path.endswith('.json'):
                    json.loads(text)
                if path.endswith(('.html', '.htm')):
                    parser = HTMLParser()
                    parser.feed(text)
                    parser.close()
                    if re.search(r'<html\b', text, re.I) and '</html>' not in text.lower():
                        raise ValueError('Unclosed HTML document')
            path = 'package.json'
            scripts = json.loads(files.get(path, '{}')).get('scripts', {})
            if not isinstance(scripts, dict):
                raise ValueError('Invalid scripts')
            checks[key] = {'status': 'pass'}
            for key, needed in [('typescript', 'tsconfig.json' in files), ('build', 'build' in scripts), ('tests', 'test' in scripts)]:
                if not needed:
                    checks[key] = {'status': 'skipped', 'reason': 'No tsconfig.json' if key == 'typescript' else 'No matching package script'}
                    continue
                result = command(stage, key)
                if result.returncode:
                    error = {'message': 'Verifier unavailable' if result.returncode == 125 else f'{key} exited {result.returncode}'}
                    output = (result.stdout + b'\n' + result.stderr).decode(errors='replace')[-32000:]
                    output = re.sub(r'\x1b\[[0-9;]*m', '', output).replace('\\', '/')
                    for match in re.finditer(r'(?m)^\s*(?:\./|/workspace/)?([^\r\n():]+?)(?:\(|:)(\d+)[,:](\d+)\)?(?::\s*(?:error )?(TS\d+))?', output):
                        if match[1] in files:
                            error.update(file=match[1], line=int(match[2]), col=int(match[3]), code=match[4] or f'{key.upper()}_FAILED')
                            break
                    checks[key] = {'status': 'fail', 'errors': [error]}
                    break
                checks[key] = {'status': 'pass', 'exit_code': 0}
    except (ValueError, OSError, AttributeError, AssertionError, subprocess.SubprocessError) as exc:
        error = {'message': 'Invalid or excluded source' if key == 'syntax' else 'Verification unavailable or timed out'}
        if key == 'syntax' and path:
            error.update(file=path, line=getattr(exc, 'lineno', None))
        checks[key] = {'status': 'fail', 'errors': [error]}
    return checks