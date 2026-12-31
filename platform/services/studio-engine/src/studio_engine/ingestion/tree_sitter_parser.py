from __future__ import annotations

import ast
import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from studio_engine.ingestion.language_detector import detect_language


@dataclass
class ParsedSymbol:
    name: str
    symbol_type: str
    signature: str | None
    start_line: int
    end_line: int
    is_exported: bool = False


@dataclass
class ParsedDependency:
    from_path: str
    to_path: str
    edge_type: str
    metadata: dict = field(default_factory=dict)


@dataclass
class ParsedFile:
    path: str
    language: str
    symbols: list[ParsedSymbol] = field(default_factory=list)
    imports: list[str] = field(default_factory=list)
    dependencies: list[ParsedDependency] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    parser_used: str = "fallback"


def _load_ts_language(language: str):
    try:
        from tree_sitter import Language, Parser
    except Exception:
        return None
    module_name = None
    fn_name = "language"
    if language == "python":
        module_name = "tree_sitter_python"
    elif language == "javascript":
        module_name = "tree_sitter_javascript"
    elif language == "typescript":
        module_name = "tree_sitter_typescript"
        fn_name = "language_typescript"
    elif language == "html":
        module_name = "tree_sitter_html"
    elif language == "css":
        module_name = "tree_sitter_css"
    if not module_name:
        return None
    try:
        module = __import__(module_name)
        language_obj = getattr(module, fn_name)() if hasattr(module, fn_name) else module.language()
        return Parser(Language(language_obj))
    except Exception:
        return None


def _node_text(node, source: bytes) -> str:
    return source[node.start_byte:node.end_byte].decode("utf-8", errors="replace")


def _walk(node):
    stack = [node]
    while stack:
        current = stack.pop()
        yield current
        children = list(getattr(current, "children", []) or [])
        for child in reversed(children):
            stack.append(child)


def _slice_lines(lines: list[str], start_line: int, end_line: int) -> str:
    return "\n".join(lines[max(0, start_line - 1): max(start_line, end_line)])[:2000]


def parse_python_with_ast(path: str, content: str) -> ParsedFile:
    result = ParsedFile(path=path, language="python", parser_used="python_ast")
    lines = content.splitlines()
    try:
        tree = ast.parse(content)
    except SyntaxError as exc:
        result.errors.append(f"python syntax error at line {exc.lineno}: {exc.msg}")
        return parse_with_regex(path, content, "python")
    exported: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets):
            try:
                exported = {str(item) for item in ast.literal_eval(node.value)}  # type: ignore[arg-type]
            except Exception:
                exported = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            start = getattr(node, "lineno", 1)
            end = getattr(node, "end_lineno", start)
            signature = f"{'async ' if isinstance(node, ast.AsyncFunctionDef) else ''}def {node.name}({', '.join(arg.arg for arg in node.args.args)})"
            result.symbols.append(ParsedSymbol(name=node.name, symbol_type="method" if any(node is getattr(cls, "name", None) for cls in []) else "function", signature=signature, start_line=start, end_line=end, is_exported=not node.name.startswith("_") or node.name in exported))
        elif isinstance(node, ast.ClassDef):
            start = getattr(node, "lineno", 1)
            end = getattr(node, "end_lineno", start)
            result.symbols.append(ParsedSymbol(name=node.name, symbol_type="class", signature=f"class {node.name}", start_line=start, end_line=end, is_exported=not node.name.startswith("_") or node.name in exported))
            for child in node.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    cstart = getattr(child, "lineno", 1)
                    cend = getattr(child, "end_lineno", cstart)
                    result.symbols.append(ParsedSymbol(name=f"{node.name}.{child.name}", symbol_type="method", signature=f"def {child.name}(...)", start_line=cstart, end_line=cend, is_exported=False))
        elif isinstance(node, ast.Import):
            for alias in node.names:
                result.imports.append(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                result.imports.append(node.module)
                for alias in node.names:
                    result.imports.append(f"{node.module}.{alias.name}")
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id.isupper():
                    start = getattr(node, "lineno", 1)
                    end = getattr(node, "end_lineno", start)
                    result.symbols.append(ParsedSymbol(name=target.id, symbol_type="variable", signature=f"{target.id} = ...", start_line=start, end_line=end, is_exported=target.id in exported))
    dedup: dict[tuple[str, int, int], ParsedSymbol] = {}
    for symbol in result.symbols:
        dedup[(symbol.name, symbol.start_line, symbol.end_line)] = symbol
    result.symbols = list(dedup.values())
    return result


_JS_SYMBOL_PATTERNS = (
    (re.compile(r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)"), "function", True),
    (re.compile(r"^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)"), "function", False),
    (re.compile(r"^\s*export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+\w+)?\s*\{?"), "class", True),
    (re.compile(r"^\s*class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+\w+)?\s*\{?"), "class", False),
    (re.compile(r"^\s*export\s+(?:default\s+)?(?:async\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>"), "component", True),
    (re.compile(r"^\s*(?:async\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>"), "function", False),
    (re.compile(r"^\s*export\s+(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)"), "variable", True),
    (re.compile(r"^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*="), "variable", False),
    (re.compile(r"^\s*export\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)"), "interface", True),
    (re.compile(r"^\s*(?:interface|type)\s+([A-Za-z_$][\w$]*)"), "interface", False),
    (re.compile(r"^\s*export\s+enum\s+([A-Za-z_$][\w$]*)"), "type", True),
    (re.compile(r"^\s*(?:export\s+)?(?:app|router)\.(get|post|put|patch|delete)\(\s*['\"]([^'\"]+)['\"]"), "route", True),
)
_IMPORT_FROM = re.compile(r"(?:import|export)\s+(?:[^'\"]*?\s+from\s+)?['\"]([^'\"]+)['\"]|require\(\s*['\"]([^'\"]+)['\"]\s*\)")


def _brace_block_end(lines: list[str], start_index: int) -> int:
    depth = 0
    saw_open = False
    for index in range(start_index, min(len(lines), start_index + 800)):
        line = lines[index]
        depth += line.count("{")
        if line.count("{"):
            saw_open = True
        depth -= line.count("}")
        if saw_open and depth <= 0:
            return index + 1
    return start_index + 1


def _match_js_symbols(content: str, path: str, language: str) -> list[ParsedSymbol]:
    lines = content.splitlines()
    symbols: list[ParsedSymbol] = []
    in_comment = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("/*"):
            in_comment = True
        if in_comment:
            if "*/" in stripped:
                in_comment = False
            continue
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        matched = False
        for pattern, symbol_type, exported in _JS_SYMBOL_PATTERNS:
            match = pattern.match(line)
            if not match:
                continue
            if symbol_type == "route":
                name = matched_name = f"{match.group(1).upper()} {match.group(2)}"
                symbol_type = "route"
            else:
                matched_name = match.group(1)
                name = matched_name
            start = index + 1
            end = _brace_block_end(lines, index) if "{" in line or line.rstrip().endswith("=>") or (index + 1 < len(lines) and "{" in lines[index + 1]) else start
            if symbol_type == "component" and not (name[:1].isupper()):
                symbol_type = "function"
            if language == "javascript" and symbol_type == "interface":
                symbol_type = "type"
            signature = stripped[:240]
            symbols.append(ParsedSymbol(name=name, symbol_type=symbol_type, signature=signature, start_line=start, end_line=end, is_exported=exported))
            matched = True
            break
        if matched:
            continue
        method_match = re.match(r"^\s{2,}(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{", line)
        if method_match and method_match.group(1) not in ("if", "for", "while", "switch", "catch", "function"):
            start = index + 1
            end = _brace_block_end(lines, index)
            symbols.append(ParsedSymbol(name=method_match.group(1), symbol_type="method", signature=line.strip()[:200], start_line=start, end_line=end, is_exported=False))
    return symbols


def _match_html_symbols(content: str, path: str) -> list[ParsedSymbol]:
    lines = content.splitlines()
    symbols: list[ParsedSymbol] = []
    for index, line in enumerate(lines):
        id_match = re.search(r"<([a-zA-Z0-9-]+)[^>]*\bid=[\"']([^\"']+)[\"']", line)
        if id_match:
            symbols.append(ParsedSymbol(name=f"#{id_match.group(2)}", symbol_type="component", signature=f"<{id_match.group(1)} id={id_match.group(2)}>", start_line=index + 1, end_line=index + 1))
        class_match = re.search(r"class=[\"']([^\"']+)[\"']", line)
        if class_match and id_match is None:
            first = class_match.group(1).split()[0]
            symbols.append(ParsedSymbol(name=f".{first}", symbol_type="component", signature=line.strip()[:200], start_line=index + 1, end_line=index + 1))
    heading = re.search(r"<h1[^>]*>([\s\S]*?)</h1>", content, re.IGNORECASE)
    if heading:
        text = re.sub(r"<[^>]+>", "", heading.group(1)).strip()[:80]
        symbols.insert(0, ParsedSymbol(name="heading:h1", symbol_type="component", signature=text, start_line=1, end_line=1, is_exported=True))
    return symbols[:120]


def _match_css_symbols(content: str) -> list[ParsedSymbol]:
    lines = content.splitlines()
    symbols: list[ParsedSymbol] = []
    selector_start = 1
    buffer: list[str] = []
    for index, line in enumerate(lines):
        buffer.append(line)
        if "{" in line:
            selector = " ".join(part.strip() for part in buffer).split("{", 1)[0].strip()[:120]
            if selector:
                depth = 0
                end = index + 1
                for j in range(index, len(lines)):
                    depth += lines[j].count("{") - lines[j].count("}")
                    if depth <= 0:
                        end = j + 1
                        break
                symbols.append(ParsedSymbol(name=selector, symbol_type="style", signature=selector, start_line=selector_start, end_line=end))
            buffer = []
            selector_start = index + 2
    for index, line in enumerate(lines):
        var = re.match(r"^\s*(--[A-Za-z0-9_-]+)\s*:", line)
        if var:
            symbols.append(ParsedSymbol(name=var.group(1), symbol_type="variable", signature=line.strip()[:160], start_line=index + 1, end_line=index + 1))
    return symbols


def parse_with_regex(path: str, content: str, language: str) -> ParsedFile:
    language = language or detect_language(path, content)
    result = ParsedFile(path=path, language=language, parser_used="regex")
    if language in ("typescript", "javascript", "vue", "svelte", "astro"):
        result.symbols = _match_js_symbols(content, path, language)
    elif language == "html":
        result.symbols = _match_html_symbols(content, path)
    elif language in ("css", "scss", "sass", "less"):
        result.symbols = _match_css_symbols(content)
    elif language == "python":
        parsed = parse_python_with_ast(path, content)
        return parsed
    else:
        result.symbols = [ParsedSymbol(name=PurePosixPath(path).stem, symbol_type="module", signature=path, start_line=1, end_line=max(1, len(content.splitlines())))]
    for match in _IMPORT_FROM.finditer(content):
        target = match.group(1) or match.group(2)
        if target and target not in result.imports:
            result.imports.append(target)
    if language == "html":
        for match in re.finditer(r"(?:src|href)=[\"']([^\"'#][^\"']*)[\"']", content):
            target = match.group(1)
            if not re.match(r"^(?:https?:|mailto:|tel:|data:|javascript:)", target):
                if target not in result.imports:
                    result.imports.append(target)
    if language in ("css", "scss", "sass", "less"):
        for match in re.finditer(r"@import\s+[\"']([^\"']+)[\"']", content):
            if match.group(1) not in result.imports:
                result.imports.append(match.group(1))
    result.symbols = [symbol for symbol in result.symbols if symbol.start_line >= 1 and symbol.end_line >= symbol.start_line]
    return result


def parse_file(path: str, content: str) -> ParsedFile:
    language = detect_language(path, content)
    if language == "python":
        parsed = parse_python_with_ast(path, content)
        if not parsed.errors:
            return parsed
        return parse_with_regex(path, content, "python")
    if language in ("typescript", "javascript", "html", "css"):
        parser = _load_ts_language(language)
        if parser is not None:
            try:
                source = content.encode("utf-8", errors="replace")
                tree = parser.parse(source)
                root = tree.root_node
                symbols: list[ParsedSymbol] = []
                imports: list[str] = []
                # Use tree-sitter for validation/symbol discovery and regex enrichment for signatures/routes.
                regex_parsed = parse_with_regex(path, content, language)
                for node in _walk(root):
                    kind = node.type
                    if language == "python":
                        continue
                    if kind in ("function_declaration", "function_definition", "method_definition", "class_declaration", "class_definition", "interface_declaration", "type_alias_declaration", "arrow_function"):
                        name_node = node.child_by_field_name("name") or node.child_by_field_name("declarator")
                        name = _node_text(name_node, source).strip() if name_node is not None else ""
                        if not name and kind == "arrow_function":
                            parent = node.parent
                            name = _node_text(parent.child_by_field_name("declarator"), source).strip() if parent is not None and parent.child_by_field_name("declarator") is not None else ""
                        name = name[:120]
                        if name and re.match(r"^[A-Za-z_$][\w$]*$", name):
                            symbol_type = "class" if kind.startswith("class") else "interface" if kind in ("interface_declaration", "type_alias_declaration") else "function"
                            symbols.append(ParsedSymbol(name=name, symbol_type=symbol_type, signature=name, start_line=node.start_point[0] + 1, end_line=node.end_point[0] + 1, is_exported=bool(re.search(r"\bexport\b", _node_text(node.parent, source)[:80] if node.parent else ""))))
                    if kind in ("import_statement", "import_from_statement", "call_expression"):
                        text = _node_text(node, source)
                        for match in _IMPORT_FROM.finditer(text):
                            target = match.group(1) or match.group(2)
                            if target and target not in imports:
                                imports.append(target)
                merged: dict[tuple[str, int], ParsedSymbol] = {}
                for symbol in regex_parsed.symbols + symbols:
                    merged.setdefault((symbol.name, symbol.start_line), symbol)
                regex_parsed.symbols = sorted(merged.values(), key=lambda item: (item.start_line, item.name))
                for item in imports:
                    if item not in regex_parsed.imports:
                        regex_parsed.imports.append(item)
                regex_parsed.parser_used = "tree_sitter"
                return regex_parsed
            except Exception as exc:
                fallback = parse_with_regex(path, content, language)
                fallback.errors.append(f"tree-sitter fallback: {exc}")
                return fallback
    return parse_with_regex(path, content, language)


def extract_symbols(path: str, content: str) -> list[ParsedSymbol]:
    return parse_file(path, content).symbols


def file_outline_symbols(path: str, content: str) -> list[dict]:
    return [
        {"name": symbol.name, "type": symbol.symbol_type, "line": symbol.start_line, "end_line": symbol.end_line, "exported": symbol.is_exported}
        for symbol in parse_file(path, content).symbols
    ]
