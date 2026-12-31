from __future__ import annotations

import ipaddress
import re
import shlex

ALLOWED_EXECUTABLES = frozenset({
    "npm", "pnpm", "yarn", "node", "python", "python3", "pip", "uv", "pytest", "vitest", "jest",
    "next", "vite", "tsc", "eslint", "prettier", "git", "ls", "cat", "head", "tail", "grep", "find", "curl", "docker",
})
READ_ONLY_GIT_SUBCOMMANDS = frozenset({"status", "log", "diff", "show", "rev-parse", "branch", "ls-files"})
FORBIDDEN_SHELL_TOKENS = ("&&", "||", ";", "|", ">", "<", "`", "$(", "\n", "\r")
FORBIDDEN_PATTERNS = (
    re.compile(r"\brm\s+-rf\b", re.IGNORECASE),
    re.compile(r"\b(?:nc|ncat|netcat|ssh|telnet|wget)\b", re.IGNORECASE),
    re.compile(r"\bbase64\s+-d\b", re.IGNORECASE),
    re.compile(r"\b(?:eval|exec)\s*\(", re.IGNORECASE),
    re.compile(r"\bpython3?\s+-c\b", re.IGNORECASE),
    re.compile(r"\bnode\s+(?:-e|--eval)\b", re.IGNORECASE),
    re.compile(r"\bchmod\s+[+0-7]", re.IGNORECASE),
    re.compile(r"/etc/passwd|/proc/self|169\.254\.169\.254", re.IGNORECASE),
)
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}
_PRIVATE_NETS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
)


class CommandPolicyError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def validate_command_argv(argv: list[str], *, mode: str = "terminal") -> list[str]:
    if not argv or not isinstance(argv, list):
        raise CommandPolicyError("EMPTY_COMMAND", "Command is required.")
    if any(not isinstance(arg, str) for arg in argv):
        raise CommandPolicyError("INVALID_ARGUMENT", "Command arguments must be strings.")
    joined = " ".join(argv)
    if any(token in arg for arg in argv for token in FORBIDDEN_SHELL_TOKENS):
        raise CommandPolicyError("SHELL_CHAINING_DENIED", "Shell chaining and redirection are not allowed.")
    if any(pattern.search(joined) for pattern in FORBIDDEN_PATTERNS):
        raise CommandPolicyError("PROHIBITED_OPERATION", "This command is not allowed.")
    command = argv[0].lower()
    if command not in ALLOWED_EXECUTABLES:
        raise CommandPolicyError("EXECUTABLE_NOT_ALLOWED", f"Executable '{argv[0]}' is not allowlisted.")
    if command == "docker" and any(arg in ("run", "exec", "system", "prune") for arg in argv[1:]):
        raise CommandPolicyError("EXECUTABLE_NOT_ALLOWED", "Docker execution is restricted.")
    if command == "git":
        sub = next((arg for arg in argv[1:] if not arg.startswith("-")), None)
        if not sub or sub not in READ_ONLY_GIT_SUBCOMMANDS:
            raise CommandPolicyError("EXECUTABLE_NOT_ALLOWED", "Only read-only git commands are allowed.")
    if command == "curl":
        hosts = _extract_curl_hosts(argv)
        if not hosts:
            raise CommandPolicyError("EGRESS_DENIED", "curl requires an explicit loopback URL.")
        for host in hosts:
            if not is_loopback_host(host):
                raise CommandPolicyError("EGRESS_DENIED", "curl is allowed only against loopback preview routes.")
    if command in ("npm", "pnpm", "yarn") and any(arg in ("publish", "login", "logout", "adduser", "config") for arg in argv[1:]):
        raise CommandPolicyError("PROHIBITED_OPERATION", "Package publishing/config commands are not allowed.")
    return list(argv)


def parse_command_string(command: str) -> list[str]:
    if not command or any(token in command for token in FORBIDDEN_SHELL_TOKENS):
        raise CommandPolicyError("SHELL_CHAINING_DENIED", "Shell chaining and redirection are not allowed.")
    try:
        argv = shlex.split(command, posix=True)
    except ValueError as exc:
        raise CommandPolicyError("INVALID_ARGUMENT", "Command could not be parsed.") from exc
    return argv


def _extract_curl_hosts(argv: list[str]) -> list[str]:
    hosts: list[str] = []
    for arg in argv[1:]:
        if arg.startswith("http://") or arg.startswith("https://"):
            host = re.sub(r"^https?://", "", arg).split("/", 1)[0].split(":", 1)[0].lower()
            hosts.append(host)
    return hosts


def is_loopback_host(host: str) -> bool:
    cleaned = host.strip().lower().strip("[]")
    if cleaned in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        return ipaddress.ip_address(cleaned).is_loopback
    except ValueError:
        return False


def is_private_or_metadata_address(host: str) -> bool:
    cleaned = host.strip().lower().strip("[]")
    if cleaned in ("localhost",):
        return False
    try:
        address = ipaddress.ip_address(cleaned)
    except ValueError:
        return cleaned in ("metadata.google.internal", "metadata", "instance-data")
    return any(address in network for network in _PRIVATE_NETS) or address.is_link_local
