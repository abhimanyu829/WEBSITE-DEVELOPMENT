import pytest

from studio_engine.agent.composer import candidate, propose


def test_file_selection_and_rejection():
    files = {'a': 'old', 'b': 'remove'}
    drafts = propose(files, {'a': 'new', 'b': None, 'c': '', 'd': 'text', 'e': 'extra'})
    assert len(drafts) == 5
    assert candidate(files, drafts, {}) == files
    assert candidate(files, drafts, {k: {0: None} for k in 'bcd'}) == {'a': 'old', 'c': '', 'd': 'text'}
    assert files == {'a': 'old', 'b': 'remove'}


def test_hunk_edits_preserve_offsets():
    middle = ''.join(f'{i}\r\n' for i in range(10))
    files = {'a': 'first\r\n' + middle + 'last'}
    drafts = propose(files, {'a': 'start\r\n' + middle + 'end'})
    assert drafts['a'].diff.count('@@ -') == 2
    assert candidate(files, drafts, {'a': {1: None}})['a'] == 'first\r\n' + middle + 'end'
    assert candidate(files, drafts, {'a': {0: '', 1: 'edited'}})['a'] == middle + 'edited'


def test_refuse_stale_or_invalid_selection():
    drafts = propose({}, {'a': 'new'})
    with pytest.raises(ValueError):
        candidate({'a': 'concurrent'}, drafts, {'a': {0: None}})
    for index in (-1, 1, False):
        with pytest.raises(ValueError):
            candidate({}, drafts, {'a': {index: None}})
    with pytest.raises(ValueError):
        propose({}, {'.env': 'blocked'})