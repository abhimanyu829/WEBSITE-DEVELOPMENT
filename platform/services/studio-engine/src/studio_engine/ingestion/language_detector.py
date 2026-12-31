from __future__ import annotations

from pathlib import PurePosixPath

EXTENSION_LANGUAGES = {
    ".ts": "typescript", ".tsx": "typescript", ".mts": "typescript", ".cts": "typescript",
    ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".py": "python", ".pyi": "python",
    ".go": "go", ".java": "java", ".cs": "csharp", ".cpp": "cpp", ".cc": "cpp", ".cxx": "cpp", ".h": "c", ".c": "c",
    ".rb": "ruby", ".php": "php", ".rs": "rust",
    ".html": "html", ".htm": "html", ".vue": "vue", ".svelte": "svelte", ".astro": "astro",
    ".css": "css", ".scss": "scss", ".sass": "sass", ".less": "less",
    ".json": "json", ".jsonc": "json", ".yaml": "yaml", ".yml": "yaml", ".toml": "toml",
    ".md": "markdown", ".mdx": "markdown", ".txt": "text", ".xml": "xml", ".sql": "sql", ".sh": "shell",
}


def detect_language(path: str, content: str | None = None) -> str:
    suffix = PurePosixPath(path).suffix.lower()
    if suffix in EXTENSION_LANGUAGES:
        return EXTENSION_LANGUAGES[suffix]
    if PurePosixPath(path).name.lower() in ("dockerfile", "makefile"):
        return "other"
    if content and content.lstrip().startswith("<!doctype html") or content and content.lstrip().startswith("<html"):
        return "html"
    return "other"


def detect_languages(files: dict[str, str | None]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for path, content in files.items():
        language = detect_language(path, content)
        counts[language] = counts.get(language, 0) + 1
    return dict(sorted(counts.items(), key=lambda item: (-item[1], item[0])))
