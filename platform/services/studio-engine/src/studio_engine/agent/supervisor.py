"""Plan dependencies without reordering side effects or running concurrent writers."""
from studio_engine.modes.transitions import FILE_READ_TOOLS, PATCH_TOOLS


def supervise(calls: list[dict], max_steps: int) -> list[dict]:
    if len(calls) > max_steps:
        raise ValueError('Task exceeds the execution budget')
    jobs = []
    latest = {}
    barrier = None
    for index, call in enumerate(calls):
        name = call['tool']
        path = (call.get('arguments') or {}).get('path')
        role = ('retriever' if name in FILE_READ_TOOLS else 'coder' if name in PATCH_TOOLS else
                'tester' if name == 'run_tests' else 'debugger' if name in ('get_console_errors', 'get_build_logs') else 'verifier')
        dependencies = {barrier} if barrier is not None else set()
        if path and name in FILE_READ_TOOLS | PATCH_TOOLS:
            if path in latest:
                dependencies.add(latest[path])
            latest[path] = index
        else:
            dependencies.update(latest.values())
            latest.clear()
            barrier = index
        jobs.append({'id': index, 'role': role, 'depends_on': sorted(dependencies)})
    return jobs