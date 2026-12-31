from fastapi.testclient import TestClient
from studio_engine.api.deps import sign_service_jwt
from studio_engine.main import app

def test_context_resolve_missing_is_warning():
    project = 'context-test'; token = sign_service_jwt({'org_id':'context-org','user_id':'context-user','project_id':project}, ttl_seconds=300)
    with TestClient(app) as client:
        client.post(f'/api/v1/workspace/{project}/sync', headers={'Authorization':f'Bearer {token}'}, json={'files':{'src/a.ts':'export function login() {}'}})
        response = client.post('/api/v1/context/resolve', headers={'Authorization':f'Bearer {token}'}, json={'project_id':project,'mentions':[{'kind':'symbol','target':'login'},{'kind':'file','target':'none.ts'}]})
        assert response.status_code == 200 and len(response.json()['resolved']) == 1 and len(response.json()['warnings']) == 1