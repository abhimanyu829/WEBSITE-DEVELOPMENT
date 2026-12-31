from __future__ import annotations

import json
import re
from pathlib import PurePosixPath


def detect_frameworks(files: dict[str, str]) -> tuple[list[str], dict]:
    frameworks: set[str] = set()
    manifests: dict = {}
    package_raw = files.get("package.json")
    if package_raw:
        try:
            package = json.loads(package_raw)
        except json.JSONDecodeError:
            package = {}
        manifests["package.json"] = package
        deps = {**(package.get("dependencies") or {}), **(package.get("devDependencies") or {})}
        joined = " ".join(deps.keys()).lower()
        if "next" in deps:
            frameworks.add("nextjs")
        if "react" in deps:
            frameworks.add("react")
        if "vue" in deps:
            frameworks.add("vue")
        if "@angular/core" in deps:
            frameworks.add("angular")
        if "svelte" in deps:
            frameworks.add("svelte")
        if "astro" in deps:
            frameworks.add("astro")
        if "@remix-run/react" in deps or "@remix-run/node" in deps:
            frameworks.add("remix")
        if "express" in deps:
            frameworks.add("express")
        if "fastify" in deps:
            frameworks.add("fastify")
        if "@nestjs/core" in deps:
            frameworks.add("nestjs")
        if "tailwindcss" in deps:
            frameworks.add("tailwind")
        if "vite" in deps:
            frameworks.add("vite")
        if "vitest" in deps:
            frameworks.add("vitest")
        if "jest" in deps:
            frameworks.add("jest")
        if "@playwright/test" in deps:
            frameworks.add("playwright")
        if "prisma" in deps or "@prisma/client" in deps:
            frameworks.add("prisma")
        if "drizzle-orm" in deps:
            frameworks.add("drizzle")
        if "styled-components" in deps:
            frameworks.add("styled-components")
        if "sass" in joined:
            frameworks.add("sass")
    for path in files:
        name = PurePosixPath(path).name
        if name.startswith("next.config."):
            frameworks.add("nextjs")
        if name.startswith("vite.config."):
            frameworks.add("vite")
        if name.startswith("tailwind.config."):
            frameworks.add("tailwind")
        if name.startswith("tsconfig.json"):
            frameworks.add("typescript")
    pyproject = files.get("pyproject.toml") or files.get("requirements.txt") or ""
    if pyproject:
        manifests["python"] = pyproject[:4000]
        lowered = pyproject.lower()
        for key, label in (("fastapi", "fastapi"), ("django", "django"), ("flask", "flask"), ("sqlalchemy", "sqlalchemy"), ("alembic", "alembic"), ("pytest", "pytest")):
            if key in lowered:
                frameworks.add(label)
    if files.get("manage.py") and "django" in " ".join(frameworks):
        frameworks.add("django")
    if "app" in {PurePosixPath(path).parts[0] for path in files if PurePosixPath(path).parts} and "nextjs" in frameworks:
        frameworks.add("app-router")
    if "tailwind" in frameworks and "globs" not in manifests:
        manifests["css"] = "tailwind"
    archived = files.get("src/app/page.tsx") or files.get("pages/index.tsx") or files.get("src/pages/index.tsx")
    if archived and "nextjs" not in frameworks:
        frameworks.add("nextjs")
    if any(path.endswith((".ts", ".tsx")) for path in files) and "typescript" not in frameworks:
        frameworks.add("typescript")
    return sorted(frameworks), manifests


def package_manager_for(files: dict[str, str]) -> str:
    if "pnpm-lock.yaml" in files:
        return "pnpm"
    if "yarn.lock" in files:
        return "yarn"
    if "bun.lockb" in files or "bun.lock" in files:
        return "bun"
    if "package-lock.json" in files or "package.json" in files:
        return "npm"
    if "uv.lock" in files:
        return "uv"
    if "poetry.lock" in files:
        return "poetry"
    if "requirements.txt" in files:
        return "pip"
    return "unknown"


def is_frontend_route(path: str) -> bool:
    return bool(re.search(r"(^|/)(page|route|layout)\.(t|j)sx?$", path))
