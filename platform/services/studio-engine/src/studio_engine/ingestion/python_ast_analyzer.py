from __future__ import annotations

import ast

from studio_engine.ingestion.tree_sitter_parser import ParsedFile, parse_python_with_ast


def analyze_python(path: str, content: str) -> ParsedFile:
    return parse_python_with_ast(path, content)


def summarize_python_ast(content: str) -> dict:
    try:
        tree = ast.parse(content)
    except SyntaxError as exc:
        return {"ok": False, "error": str(exc), "imports": [], "functions": [], "classes": [], "routes": []}
    imports: list[str] = []
    functions: list[str] = []
    classes: list[str] = []
    routes: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imports.append(node.module)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions.append(node.name)
            for decorator in node.decorator_list:
                text = ast.unparse(decorator) if hasattr(ast, "unparse") else ""
                if "route" in text or "get" in text or "post" in text:
                    routes.append(f"{node.name}:{text[:120]}")
        elif isinstance(node, ast.ClassDef):
            classes.append(node.name)
    return {"ok": True, "error": None, "imports": sorted(set(imports)), "functions": functions, "classes": classes, "routes": routes}
