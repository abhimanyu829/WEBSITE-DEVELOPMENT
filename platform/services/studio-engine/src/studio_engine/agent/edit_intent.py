"""Small local edits and compact history, without a model round trip."""
import html
import re

from studio_engine.security.secret_redactor import redact_secrets


def history_context(messages):
    decisions, recent = {}, []
    for item in (messages or [])[-100:]:
        if item.get('role') not in ('user', 'assistant'):
            continue
        text = redact_secrets(str(item.get('content', ''))[:1200])
        if item['role'] == 'user':
            for match in re.finditer(r'(?i)\b(?:use|keep|prefer|avoid|never use|no|do not use)\s+[^\n.;]{2,100}', text):
                decision = match[0].strip()
                decisions[decision.lower()] = decision
        recent.append({'role': item['role'], 'content': text[:450]})
    return {'prior_preferences': list(decisions.values())[-8:], 'recent': recent[-6:]}


def split_steps(prompt):
    # Consume quoted copy intact, including delimiters such as "Buy and save".
    separator = re.compile(r'''"[^"\n]*"|(?<!\w)'[^'\n]*'|(?P<sep>(?:;|\n|,\s*|\s+and\s+|\s+then\s+)\s*(?:(?:and|then)\s+)*(?:[-*]|\d+[.)])?\s*(?=@|(?:rename|change|replace|make|set|update|add|build|create|generate)\b))''', re.I)
    steps, start = [], 0
    for match in separator.finditer(prompt):
        if match.lastgroup == 'sep':
            steps.append(prompt[start:match.start()])
            start = match.end()
    steps.append(prompt[start:])
    return [re.sub(r'^(?:[-*]|\d+[.)])\s+', '', s.strip()) for s in steps if s.strip()]


def copy_edit(step, files):
    match = re.fullmatch(r'''(?:set|update|change)\s+(?:the\s+)?(headline|heading|h1|button|cta|title)(?:\s+(?:text|label))?\s+(?:to|into)\s+(.+?)''', step, re.I)
    if not match:
        return None
    tag = {'headline': 'h1', 'heading': 'h1', 'cta': 'button'}.get(match[1].lower(), match[1].lower())
    label = match[2].strip()
    if label[:1] in ('"', "'") and label[-1:] == label[:1]:
        label = label[1:-1]
    if not label or len(label) > 300:
        return {}
    pattern = re.compile(fr'(<{tag}\b[^<>]*>)([^<>{{}}]*)(</{tag}>)', re.I)
    hits = []
    for path, content in files.items():
        if path.endswith(('.html', '.htm', '.jsx', '.tsx')):
            hits.extend((path, m) for m in pattern.finditer(content))
    if len(hits) != 1:
        return {}
    path, found = hits[0]
    value = html.escape(label, quote=False)
    if path.endswith(('.jsx', '.tsx')):
        value = value.replace('{', '&#123;').replace('}', '&#125;')
    return {path: files[path][:found.start(2)] + value + files[path][found.end(2):]}