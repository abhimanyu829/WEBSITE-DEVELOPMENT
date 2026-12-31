from __future__ import annotations

READ_ONLY_MODES = frozenset({"chat", "explain", "review"})
EDIT_MODES = frozenset({"build", "debug"})
TEST_MODES = frozenset({"test"})
TERMINAL_MODES = frozenset({"terminal"})

FILE_READ_TOOLS = frozenset({"list_files", "read_file", "read_many", "file_outline", "grep", "search_symbols", "find_files"})
SEARCH_TOOLS = frozenset({"grep", "search_symbols", "find_files"})
PATCH_TOOLS = frozenset({"write_patch", "write_file", "create_file", "delete_file", "scaffold_fullstack_nextjs"})
TERMINAL_TOOLS = frozenset({"run_terminal"})
BUILD_TOOLS = frozenset({"build_project"})
TEST_TOOLS = frozenset({"run_tests"})
VISION_TOOLS = frozenset({"screenshot_preview", "inspect_dom", "pixel_sample", "preview_goto", "click_element", "get_console_errors", "get_build_logs"})

MODE_TOOL_ALLOWLIST = {
    "chat": frozenset(),
    "explain": FILE_READ_TOOLS,
    "review": FILE_READ_TOOLS,
    "build": FILE_READ_TOOLS | SEARCH_TOOLS | PATCH_TOOLS | TERMINAL_TOOLS | BUILD_TOOLS | TEST_TOOLS | VISION_TOOLS,
    "debug": FILE_READ_TOOLS | SEARCH_TOOLS | PATCH_TOOLS | TERMINAL_TOOLS | BUILD_TOOLS | TEST_TOOLS | VISION_TOOLS,
    "test": FILE_READ_TOOLS | SEARCH_TOOLS | TEST_TOOLS | BUILD_TOOLS | VISION_TOOLS,
    "terminal": FILE_READ_TOOLS | TERMINAL_TOOLS,
}


def is_read_only_mode(mode: str) -> bool:
    return mode in READ_ONLY_MODES


def can_edit_mode(mode: str) -> bool:
    return mode in EDIT_MODES


def allowed_tools_for_mode(mode: str) -> set[str]:
    return set(MODE_TOOL_ALLOWLIST.get(mode, frozenset()))


def tool_allowed_in_mode(mode: str, tool_name: str) -> bool:
    return tool_name in allowed_tools_for_mode(mode)


def mode_requires_verification(mode: str) -> bool:
    return mode in EDIT_MODES
