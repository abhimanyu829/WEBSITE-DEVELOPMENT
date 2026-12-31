from fastapi.testclient import TestClient

from studio_engine.api.deps import sign_service_jwt
from studio_engine.main import app


def test_review_does_not_publish():
    project = 'composer-review'
    claims = dict(org_id='review-org', project_id=project, user_id='reviewer', session_id='review')
    headers = {'Authorization': 'Bearer ' + sign_service_jwt(claims, ttl_seconds=300)}
    files = {'index.html': '<h1>Forma</h1>', 'about.html': '<p>Forma</p>'}
    with TestClient(app) as client:
        sync = client.post(f'/api/v1/workspace/{project}/sync', headers=headers, json={'files': files})
        assert sync.status_code == 200
        url = f'/api/v1/files/{project}'
        before = client.get(url, headers=headers)
        assert before.status_code == 200
        response = client.post('/api/v1/agent/compose', headers=headers,
                               json={'project_id': project, 'prompt': 'Rename Forma to Atlas'})
        assert response.status_code == 200
        drafts = response.json()['files']
        assert {item['path'] for item in drafts} == set(files)
        assert all('Atlas' in item['diff'] for item in drafts)
        assert client.get(url, headers=headers).json() == before.json()