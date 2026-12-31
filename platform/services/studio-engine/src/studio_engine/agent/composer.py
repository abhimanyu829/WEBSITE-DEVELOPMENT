"""Server-side review primitives. Never accept a FileDraft from a client."""

from dataclasses import dataclass
from difflib import SequenceMatcher, unified_diff

from studio_engine.security.path_policy import validate_project_path


@dataclass(frozen=True)
class Hunk:
    start: int
    stop: int
    replacement: str


@dataclass(frozen=True)
class FileDraft:
    path: str
    original: str | None
    delete: bool
    diff: str
    hunks: tuple[Hunk, ...]


def propose(files: dict[str, str], changes: dict[str, str | None]) -> dict[str, FileDraft]:
    """Changes are explicit: absent keys are untouched and None means delete."""
    drafts = {}
    for path, target in changes.items():
        if validate_project_path(path) != path or ':' in path:
            raise ValueError('Noncanonical file path')
        original = files.get(path)
        if original == target:
            continue
        before = (original or '').splitlines(keepends=True)
        after = (target or '').splitlines(keepends=True)
        groups = SequenceMatcher(None, before, after).get_grouped_opcodes(3)
        hunks = []
        for group in groups:
            edits = [op for op in group if op[0] != 'equal']
            _, start, _, first, _ = edits[0]
            _, _, stop, _, last = edits[-1]
            hunks.append(Hunk(start, stop, ''.join(after[first:last])))
        lines = unified_diff(before, after, '/dev/null' if original is None else f'a/{path}',
                             '/dev/null' if target is None else f'b/{path}')
        diff = ''.join(line if line.endswith('\n') else line + '\n\\ No newline at end of file\n'
                       for line in lines)
        drafts[path] = FileDraft(path, original, target is None, diff,
                                 tuple(hunks) or (Hunk(0, 0, ''),))
    return drafts


def candidate(files: dict[str, str], drafts: dict[str, FileDraft],
              selections: dict[str, dict[int, str | None]]) -> dict[str, str]:
    """None accepts the proposed replacement; a string replaces the editable span."""
    result = files.copy()
    for path, selected in selections.items():
        if not selected:
            continue
        draft = drafts.get(path)
        if not draft or draft.path != path or files.get(path) != draft.original:
            raise ValueError('Unknown or stale draft')
        lines = (draft.original or '').splitlines(keepends=True)
        for index in selected:
            if type(index) is not int or not 0 <= index < len(draft.hunks):
                raise ValueError('Invalid hunk index')
        for index in sorted(selected, reverse=True):
            hunk = draft.hunks[index]
            edit = selected[index]
            if edit is not None and (draft.delete or not isinstance(edit, str)):
                raise ValueError('Invalid replacement')
            lines[hunk.start:hunk.stop] = [hunk.replacement if edit is None else edit]
        if draft.delete:
            del result[path]
        else:
            result[path] = ''.join(lines)
    return result