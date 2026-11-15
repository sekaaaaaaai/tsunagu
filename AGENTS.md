# Project instructions

## User-authorized Git workflow

The user requires GitHub repository management, a separate branch for every feature or change, and commits and pushes as part of completing each change.

- Work in this repository; never initialize Git in the workspace parent.
- Before editing, inspect the current branch and working tree. Preserve other work.
- For each new independent change, branch from the latest available `main`, using `feat/`, `fix/`, `docs/`, or `chore/` with a descriptive suffix. Continue the existing task branch for follow-up work on that same change.
- Do not commit directly to `main` after initial repository bootstrap.
- Run checks appropriate to the change. Report what was verified and any verification limits.
- Stage only files belonging to the current task, commit meaningful changes, then push the branch and set its upstream.
- Do not force-push, rewrite shared history, delete branches, or merge unrelated changes without specific authorization.
- Report the repository or branch URL and commit in the handoff. If pushing is blocked, report the exact blocker and retain the local commit.
- A draft pull request may be used for review. Do not merge automatically.

## Product direction

- Japanese UI, initially for individual use and a few thousand business cards.
- Prioritize responsiveness on free hosting tiers and mobile usability.
- Proposed stack: React / TypeScript / Vite, Hono on Cloudflare Workers, D1 with Drizzle, R2 for private images, Google sign-in with Better Auth (validate integration during implementation).
- The initial deliverable is a design proposal, not a production-ready app.
- Treat card text and images as personal data. Enforce ownership in every API and private storage access.
- Never commit credentials, `.env` secrets, real business cards, or production exports. Use synthetic fixtures only.
