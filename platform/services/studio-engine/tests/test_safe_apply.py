import hashlib
import os
import shutil
import subprocess
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from studio_engine.agent import safe_apply
from studio_engine.agent.tools.scaffold_tools import build_fullstack_nextjs_files
from studio_engine.api.deps import sign_service_jwt
from studio_engine.main import app
from studio_engine.workspace.git_store import GitWorkspaceStore


def setup_project(client, files, prompt='Rename Forma to Atlas', project=None):
    project = project or str(uuid4())
    claims = dict(org_id=str(uuid4()), project_id=project, user_id=str(uuid4()), session_id='review')
    client.headers['Authorization'] = 'Bearer ' + sign_service_jwt(claims, ttl_seconds=300)
    url = '/api/v1/workspace/' + project
    assert client.post(url + '/sync', json={'files': files}).status_code == 200
    root = GitWorkspaceStore(client.get(url).json()['workspace']['workspace_id']).repo_dir
    response = client.post('/api/v1/agent/compose', json={'project_id': project, 'prompt': prompt})
    assert response.status_code == 200
    draft = response.json()
    return root, '/api/v1/agent/compose/' + draft['plan_id'] + '/apply', draft


def test_applied_crud_persists(tmp_path):
    generated = build_fullstack_nextjs_files('Review')
    selected = ['src/lib/db.ts', 'src/lib/validation.ts']
    files = {p: generated[p] for p in [*selected, 'src/lib/security.ts',
             'src/app/api/items/route.ts', 'src/app/api/items/[id]/route.ts']}
    with TestClient(app) as client:
        root, url, draft = setup_project(client, files, 'Rename todo to pending')
        before = snapshot(root)
        result = client.post(url, json={'selected_files': selected}).json()
        assert result['status'] == 'applied'
        after = snapshot(root)
        assert {p for p in files if before[p] != after[p]} == set(selected)
        for path, source in files.items():
            assert (root / path).read_text(encoding='utf8') == (source.replace('todo', 'pending') if path in selected else source)
        runner = Path(__file__).with_name('composer_crud.cjs')
        process = subprocess.run([shutil.which('node'), str(runner), str(root)], cwd=tmp_path,
                                 env={'APP_DATA_DIR': '.data', 'SystemRoot': os.getenv('SystemRoot', ''),
                                      'USERPROFILE': os.getenv('USERPROFILE', ''), 'PATH': os.getenv('PATH', '')},
                                 shell=False, capture_output=True, timeout=45, text=True)
        assert process.returncode == 0, process.stderr[-1000:]
        print(process.stdout, {p: (before[p], after[p]) for p in selected})


def test_schema_exclusion_does_not_hide_assignments():
    field = '  password: z.string().min(8).max(128),'
    assert not safe_apply.contains_secret(field)
    assert safe_apply.contains_secret(field + '\npassword: "test-fixture-only"')
    assert safe_apply.contains_secret('password: "z.string().min(8).max(128)"')


def snapshot(root):
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob('*') if p.is_file() and '.git' not in p.parts}


def test_selected_apply():
    files = {'index.html': '<html>Forma</html>', 'about.html': '<html>Forma</html>'}
    with TestClient(app) as client:
        root, url, draft = setup_project(client, files)
        assert len(draft['files']) == 2
        before = snapshot(root)
        selection = {'selected_files': ['about.html']}
        result = client.post(url, json=selection)
        assert result.json()['status'] == 'applied'
        after = snapshot(root)
        assert after == {**before, 'about.html': hashlib.sha256(b'<html>Atlas</html>').hexdigest()}
        print('selected', before, after, draft['files'])
        assert client.post(url, json=selection).status_code == 404
        assert client.post(url.replace('/apply', '/abort')).status_code == 200
        assert snapshot(root) == before


def test_multi_template_followups_and_scope():
    files = {'index.html': '<html><h1>Forma</h1><button>Buy</button></html>',
             'src/Home.tsx': 'export const Home = () => <main><h1>Forma</h1><button>Go</button></main>'}
    with TestClient(app) as client:
        prompt = '1. @file:src/Home.tsx Set heading to "Start and build today", then change button text to "Try now"'
        root, url, draft = setup_project(client, files, prompt)
        assert [d['path'] for d in draft['files']] == ['src/Home.tsx']
        result = client.post(url, json={'selected_files': ['src/Home.tsx']}).json()
        assert result['status'] == 'applied'
        assert (root / 'index.html').read_text() == files['index.html']
        assert '<h1>Start and build today</h1><button>Try now</button>' in (root / 'src/Home.tsx').read_text()


def test_missing_name_never_rebrands_unrelated_template():
    with TestClient(app) as client:
        root, _, draft = setup_project(client, {'index.html': '<html>Forma</html>'}, 'Rename MissingWidget to Atlas')
        assert draft['files'] == []
        assert 'Forma' in (root / 'index.html').read_text()


def test_plain_language_app_and_history():
    from studio_engine.agent.edit_intent import history_context
    history = [{'role': 'user', 'content': 'Use Tailwind. Avoid Redux.'}] + [{'role': 'assistant', 'content': 'Done'}] * 48
    compact = history_context(history)
    assert compact['prior_preferences'] == ['Use Tailwind', 'Avoid Redux']
    assert len(compact['recent']) == 6
    with TestClient(app) as client:
        _, _, draft = setup_project(client, {'index.html': '<html>Forma</html>'}, 'Build a todo app with auth and dashboard')
        paths = {d['path'] for d in draft['files']}
        assert {'src/app/api/items/route.ts', 'src/app/dashboard/page.tsx', 'public/template/index.html'} <= paths
        assert 'SAMEORIGIN' in next(d['diff'] for d in draft['files'] if d['path'] == 'next.config.ts')


def test_unsafe_change_blocked_before_publish():
    with TestClient(app) as client:
        root, url, _ = setup_project(client, {'index.html': '<html>Forma</html>', 'a.js': 'forma(value)'}, 'rename forma to eval')
        before = snapshot(root)
        result = client.post(url, json={'selected_files': ['a.js']}).json()
        assert result['status'] == 'rolled_back'
        assert result['error']['code'] == 'SECURITY_CRITICAL'
        assert snapshot(root) == before


def test_high_severity_interrupt_is_bound_to_selection():
    files = {'a.js': 'console.log(forma)', 'b.js': 'console.log(forma)'}
    with TestClient(app) as client:
        root, url, _ = setup_project(client, files, 'rename forma to token')
        before = snapshot(root)
        result = client.post(url, json={'selected_files': ['a.js']}).json()
        assert result['status'] == 'interrupt'
        changed = client.post(url, json={'selected_files': list(files), 'confirmation': result['confirmation']}).json()
        assert changed['status'] == 'interrupt'
        assert snapshot(root) == before
        confirmed = client.post(url, json={'selected_files': ['a.js'], 'confirmation': result['confirmation']}).json()
        assert confirmed['status'] == 'applied'


def test_suggest_only_cannot_publish():
    project = str(uuid4())
    with TestClient(app) as client:
        root, _, _ = setup_project(client, {'index.html': '<html>Forma</html>'}, project=project)
        before = snapshot(root)
        draft = client.post('/api/v1/agent/compose', json={'project_id': project, 'prompt': 'Rename Forma to Atlas', 'autonomy_level': 1}).json()
        assert draft['files']
        assert client.post('/api/v1/agent/compose/' + draft['plan_id'] + '/apply', json={'selected_files': ['index.html']}).status_code == 404
        assert snapshot(root) == before


def test_workspace_limit_revokes_pending_apply():
    project = str(uuid4())
    with TestClient(app) as client:
        root, url, _ = setup_project(client, {'index.html': '<html>Forma</html>'}, project=project)
        original = snapshot(root)
        policy = '/api/v1/workspace/autonomy'
        assert client.post(policy, json={'project_id': project, 'level': 1}).json()['level'] == 1
        assert client.post(policy, json={'project_id': project}).json()['level'] == 1
        assert client.post(url, json={'selected_files': ['index.html']}).status_code == 409
        assert snapshot(root) == original


def test_template_scaffold_review():
    files = {'index.html': '<html><h1>Store</h1></html>', 'styles/site.css': 'body{color:red}'}
    with TestClient(app) as client:
        root, _, draft = setup_project(client, files, 'Build a full-stack Next.js app with auth and dashboard')
        paths = {f['path'] for f in draft['files']}
        assert {'public/template/index.html', 'public/template/styles/site.css', 'src/app/page.tsx',
                'src/app/api/items/route.ts', 'src/app/api/auth/login/route.ts'} <= paths
        assert not paths.intersection(files)
        assert not any('.env' in p for p in paths)
        assert set(snapshot(root)) == set(files)


def test_multi_request_and_inline():
    files = {'index.html': '<html>Forma</html>', 'nav.html': '<html>Forma</html>',
             'src/app.js': 'const first = 1;\nfunction load() {}\nconst last = 2;'}
    with TestClient(app) as client:
        project = str(uuid4())
        root, url, draft = setup_project(client, files, '@file:index.html Rename Forma to Atlas; @file:nav.html Rename Forma to Beacon', project)
        assert len(draft['files']) == 2
        assert client.post(url, json={'selected_files': ['index.html', 'nav.html']}).json()['status'] == 'applied'
        assert (root / 'nav.html').read_text() == '<html>Beacon</html>'
        assert (root / 'index.html').read_text() == '<html>Atlas</html>'
        body = dict(project_id=project, prompt='make async', file_path='src/app.js', line_start=2, line_end=2,
                    current_content='function load() {}')
        endpoint = '/api/v1/agent/inline-edit'
        assert client.post(endpoint, json={**body, 'current_content': 'old'}).status_code == 409
        edit = client.post(endpoint, json=body).json()
        assert len(edit['files']) == 1
        response = client.post('/api/v1/agent/compose/' + edit['plan_id'] + '/apply', json={'selected_files': ['src/app.js']})
        assert response.json()['status'] == 'applied'
        assert (root / 'src/app.js').read_text() == files['src/app.js'].replace('function', 'async function')


def test_mid_publish_failure_restores_first_file(monkeypatch):
    files = {'index.html': '<html>Forma</html>', 'about.html': '<html>Forma</html>'}
    with TestClient(app, raise_server_exceptions=False) as client:
        root, url, _ = setup_project(client, files)
        before = snapshot(root)
        write = safe_apply.atomic
        observed = []

        def fail_second(path, data):
            if path == root / 'about.html' and b'Atlas' in data:
                observed.append((root / 'index.html').read_bytes())
                raise OSError('Simulated disk failure')
            write(path, data)

        monkeypatch.setattr(safe_apply, 'atomic', fail_second)
        assert client.post(url, json={'selected_files': list(files)}).status_code == 500
        assert observed == [b'<html>Atlas</html>']
        assert snapshot(root) == before


def test_real_type_error_discards_stage(monkeypatch):
    compiler = Path(__file__).resolve().parents[3] / 'apps/web/node_modules/typescript/bin/tsc'
    def run(stage, check):
        assert check == 'typescript'
        return subprocess.run([shutil.which('node'), str(compiler), '--noEmit', '--pretty', 'false'],
                              cwd=stage, shell=False, capture_output=True, timeout=45)
    monkeypatch.setattr(safe_apply, 'command', run)
    files = {'index.html': '<html>Forma</html>', 'tsconfig.json': '{"compilerOptions":{"types":[]}}',
             'a.ts': 'const label: Brand = "Forma";', 'types.ts': 'type Brand = "Forma";'}
    with TestClient(app) as client:
        project = str(uuid4())
        root, url, draft = setup_project(client, files, project=project)
        before = snapshot(root)
        # The unselected type declaration still requires the original literal.
        assert 'a.ts' in {item['path'] for item in draft['files']}
        result = client.post(url, json={'selected_files': ['index.html', 'a.ts']}).json()
        assert result['status'] == 'rolled_back'
        assert result['error']['code'] in ('TS2322', 'TS2345')
        assert before == snapshot(root)
        print('rollback', before, snapshot(root), result['error'], draft['files'])
        diagnostic = {'project_id': project, 'error_id': result['error_id']}
        assert 'type' in client.post('/api/v1/agent/explain-error', json=diagnostic).json()['explanation']
        from studio_engine.llm.gateway import LlmGateway
        from types import SimpleNamespace
        async def fix(*args, **kwargs):
            return SimpleNamespace(text='{"search":"label: Brand", "replace":"label: string"}')
        monkeypatch.setattr(LlmGateway, 'generate', fix)
        repaired = client.post('/api/v1/agent/fix-error', json=diagnostic).json()
        assert snapshot(root) == before
        applied = client.post('/api/v1/agent/compose/' + repaired['plan_id'] + '/apply', json={'selected_files': ['index.html', 'a.ts']}).json()
        assert applied['verification']['typescript']['exit_code'] == 0
        assert 'Atlas' in (root / 'a.ts').read_text()


def test_visual_and_completion():
    project = str(uuid4())
    with TestClient(app) as client:
        root, _, _ = setup_project(client, {'index.html': '<html><button>Forma</button></html>',
                                          'a.js': 'function fetchUser(id) {'}, project=project)
        result = client.post('/api/v1/agent/complete', json={'project_id': project, 'file_path': 'a.js', 'prefix': 'function fetch'}).json()
        assert result['completion'] == 'User(id) {'
        draft = client.post('/api/v1/agent/visual-edit', json={'project_id': project, 'tag': 'button', 'text': 'Forma', 'prompt': 'make it green'}).json()
        response = client.post('/api/v1/agent/compose/' + draft['plan_id'] + '/apply', json={'selected_files': ['index.html']})
        assert response.json()['status'] == 'applied'
        assert 'background-color:green' in (root / 'index.html').read_text()


def test_mapped_jsx_and_ambiguous_label():
    project = str(uuid4())
    files = {'index.html': '<html>Forma</html>', 'src/Header.tsx': 'export const Header = () => <button>Buy</button>',
             'src/Nav.tsx': 'export const Nav = () => <button>Buy</button>'}
    with TestClient(app) as client:
        root, _, _ = setup_project(client, files, project=project)
        body = {'project_id': project, 'tag': 'button', 'text': 'Buy', 'prompt': 'make it green'}
        endpoint = '/api/v1/agent/visual-edit'
        assert client.post(endpoint, json=body).status_code == 422
        draft = client.post(endpoint, json={**body, 'source_ref': 'src/Nav.tsx:1'}).json()
        assert [f['path'] for f in draft['files']] == ['src/Nav.tsx']
        assert 'backgroundColor' in draft['files'][0]['diff']
        assert (root / 'src/Header.tsx').read_text() == files['src/Header.tsx']


def test_terminal_diagnostic_and_fix(monkeypatch):
    from types import SimpleNamespace
    from studio_engine.llm.gateway import LlmGateway
    from studio_engine.sandbox.binding_manager import SandboxBindingManager
    project = str(uuid4())

    async def run(self, **kwargs):
        result = SimpleNamespace(exit_code=2, stdout='a.ts(1,7): error TS2322: incompatible type', stderr='')
        return result, SimpleNamespace(status='ready'), False

    async def repair(*args, **kwargs):
        return SimpleNamespace(text='{"search":"label: number", "replace":"label: string"}')

    monkeypatch.setattr(SandboxBindingManager, 'with_recovery', run)
    monkeypatch.setattr(LlmGateway, 'generate', repair)
    with TestClient(app) as client:
        files = {'a.ts': 'const label: number = "Forma";'}
        root, _, _ = setup_project(client, files, project=project)
        result = client.post(f'/api/v1/terminal/{project}/run', json={'command': ['tsc', '--noEmit']}).json()
        assert result['error']['code'] == 'TS2322'
        body = {'project_id': project, 'error_id': result['error_id']}
        assert 'declared type' in client.post('/api/v1/agent/explain-error', json=body).json()['explanation']
        draft = client.post('/api/v1/agent/fix-error', json=body).json()
        assert 'label: string' in draft['files'][0]['diff']
        assert (root / 'a.ts').read_text() == files['a.ts']