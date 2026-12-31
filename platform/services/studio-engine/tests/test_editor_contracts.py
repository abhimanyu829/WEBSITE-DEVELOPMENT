from studio_engine.editor_contracts import parse_mentions, parse_tool_error, security_findings, sse_event


def test_supervisor_serializes_writes_and_gates_tests():
    from studio_engine.agent.supervisor import supervise
    jobs = supervise([{'tool': name, 'arguments': {'path': path}} for name, path in [
        ('read_file', 'a'), ('write_file', 'a'), ('create_file', 'b'), ('run_tests', None), ('read_file', 'c')]], 5)
    assert jobs[1]['depends_on'] == [0] and not jobs[2]['depends_on']
    assert jobs[3] == {'id': 3, 'role': 'tester', 'depends_on': [1, 2]}
    assert jobs[4]['depends_on'] == [3]


def test_contracts():
    assert [m['kind'] for m in parse_mentions('@file:src/a.ts @symbol:login @preview')] == ['file', 'symbol', 'preview']
    assert parse_tool_error('src/a.ts(4,2): error TS2322: bad')[0].code == 'BUILD_TS_ERROR'
    assert security_findings({'a.ts': 'eval(input)\nconst x = 1'})[0].severity == 'critical'
    assert 'task.stage' in sse_event('task.stage', 'run', {'progress': 10})


def test_run_index_refresh_and_latency():
    from time import perf_counter
    from studio_engine.retrieval.hybrid import RunIndex
    index = RunIndex()
    files = {f'src/f{i}.ts': f'export function feature{i}() {{ return {i}; }}' for i in range(500)}
    times = []
    for _ in range(11):
        start = perf_counter()
        result = index.retrieve('feature411', files, top_k=5)
        times.append(round((perf_counter() - start) * 1000, 2))
        assert any(chunk.file_path == 'src/f411.ts' for chunk in result.chunks)
    print('500-file cold ms', times[0], 'warm ms', times[1:])
    files['src/f411.ts'] = 'export function renamedFeature() {}'
    assert any('renamedFeature' in chunk.content for chunk in index.retrieve('renamedFeature', files).chunks)