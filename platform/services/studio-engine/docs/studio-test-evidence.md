# Composer apply evidence

## Latest editor extension run

After adding supervisor dependencies, workspace policy, confirmation, replay, terminal diagnostics and mapped JSX: engine pytest 65 passed in 57.16 seconds, exit 0. Targeted web suite 8 passed, exit 0. Chrome signed preview 916 ms; TS2322 preserved five hashes and refunded the failed edit. TypeScript exited 0. Terminal diagnostic and repair tests substitute a fixture command result and model. Mapped JSX test asserts a scoped draft, not a rendered Next.js page.

## Earlier baseline

Engine: `python -m pytest -q --tb=short` returned 60 passed in 46.82 s, exit 0. Targeted web: enable STUDIO_BROWSER_QA=1 and run Vitest with `studio-composer-browser studio-engine-bff studio-undo`. Eight tests passed, exit 0. Chrome measured 908 ms for one signed preview update. The fixture captured the selected heading message, accepted a local completion with Tab, displayed TS2322 explanation, and checked quota refund and unchanged hashes. Visual application was exercised independently at the engine API. No complete-page visual or production model assertion.

Run-local retrieval benchmark: 500 synthetic one-function files, one cold lookup 1555.02 ms, ten warm lookups 160.12–254.27 ms, then a renamed-symbol check. The cold run exceeded 800 ms. This is not a 500k-line benchmark or a seven-day latency sample.

`python -m pytest tests/test_safe_apply.py -q --tb=short`: 3 passed in 13.16s, exit 0. HTTP requests use FastAPI TestClient and temporary workspace storage.

Selected file `about.html`, unselected `index.html`:

```diff
-<html>Forma</html>
+<html>Atlas</html>
```

Both initially had SHA-256 `703bde022408b84b368fdef32a287bc7ce30ab86d5717e18990e29bbb72588fa`. Only `about.html` changed, to `2a0e67392e8ab40bf1575630f73c52473168298156b85a57699c34d9dc40d56e`. Replaying the plan returned 404. Abort restored both original hashes.

TypeScript fixture: the test runner substitutes a direct invocation of the repository TypeScript compiler for Docker on controlled fixture files. Changing `const label: Brand = "Forma";` to `const label: Brand = "Atlas";` without changing the separate Brand declaration produced TS2322 at a.ts:1:7, exit 2. All four disk hashes matched before and after:

```text
a.ts          eaf48afb967035d9668ed2a3992f4e0997f346ded4a966797e5295b40c19bfad
index.html    703bde022408b84b368fdef32a287bc7ce30ab86d5717e18990e29bbb72588fa
tsconfig.json 6a7037eae95ecd483cf3caba6bf99908fc7f1ec35327690c7d3d86b40f2b8213
types.ts      3392429a463ab17c17d65ba83e91dc455a4fd1efc33fbbd2f4f45eeee5ccacee
```

A separate injected disk error on the second file confirmed the first file had been changed and was subsequently restored. This is engine integration evidence, not browser, CRUD or production container evidence.

## Follow-up: browser and CRUD integration

Engine suite: `python -m pytest -q --tb=short` reported 52 passed in 48.40s, exit 0. Web TypeScript `tsc --noEmit --incremental false --pretty false` exited 0. Targeted web BFF run: 5 passed, 1 opt-in browser test skipped. Separately, `$env:STUDIO_BROWSER_QA='1'; .\node_modules\.bin\vitest.cmd run studio-composer-browser` passed with exit 0.

- Selection and preview: Chrome rendered ComposerReview with a test parent and signed preview iframe. Playwright routed requests to actual web handlers with a test identity and temporary store, backed by local FastAPI. Two diffs appeared. Applying only index.html changed Forma to Atlas, incremented its version to 2, preserved nav.html at version 1, matched both files on disk and charged one edit. Click to visible heading: 418 ms in the combined run. This is not a full StudioWorkspace page timing or a percentile.
- Rollback: a second Apply changed Atlas to Beacon without its type declaration. The test-local runner invoked real tsc, which returned TS2322. Chrome displayed the failure. Five SHA-256 hashes and web contents were unchanged, the preview still showed Atlas, and usage remained at one edit. No three-round repair loop or production Docker run was tested.
- CRUD: Composer changed `todo` to `pending` in the generated database and Zod modules. The generated route handlers ran with a fixture session and temporary JSON database. Observed invalid input 400, create 201 with pending persisted, list 1, obsolete status 400, update 200 with done persisted, delete 200 and list 0. This was not a deployed Next.js server or an authentication test.

```text
src/lib/db.ts
before 36d071f56d98c563ab940ebbdb4bfb5ddd4521efcbf25cb8c9513d00846f8abb
after  4c7575804d34796ee5caa2ab0568dd8d7debfae6e13bb9a3d64f15877c6844c1
src/lib/validation.ts
before 7bdfb10e777728ff941ff691ca30f1863b4c843a9bbc4be6380963a0881284ae
after  9cab48cbfed0fdf7989e4b0306e243e03d3f1c09f72b86b059e4e331b562eba7
```