# Studio upgrade audit — initial inventory

The engine and several web integrations are untracked in this checkout. Preserve them in place. Existing platform-level documents and migrations are outside the edit boundary.

| Component | Decision |
| --- | --- |
| StudioWorkspace.tsx | Extend the existing mode selector and prompt handler; do not replace the workspace. |
| StudioChangesPanel.tsx | Inspect for review reuse before adding a separate panel. |
| app/api/studio/agent/task/route.ts | Keep the authenticated chat alias. Do not run a normal build to produce a draft. |
| api/routes/agent.py | Keep task status and cancellation. Add separate project-scoped draft operations. |
| agent/planner.py | Keep tool-call planning. Materialize proposed files in memory before review. |
| agent/tools/runtime.py | Keep visible_files filtering. Never serialize raw workspace snapshots. |
| security/path_policy.py | Reuse path validation before diff generation. |
| agent/composer.py | Add deterministic hunk selection and immutable candidate generation. |
| workspace manager | Keep canonical commit path. Require revision checks under a write lock and verification before publishing candidates. |

Open audit items: quota and persistence boundaries, database policies, graph and sandbox lifecycle, preview integration, existing test baselines and performance. No parity claims.