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
- Implemented stack: React / TypeScript / Vite, Hono on Cloudflare Workers, D1 (Drizzle schema/migrations; bound prepared statements at runtime), and R2 for private images.
- Hosted identity is Sites-managed ChatGPT sign-in using trusted dispatch headers. Do not add Google OAuth, custom sessions, local-development identities, or bypass authentication to the production Worker.
- `.openai/hosting.json` retains the existing Site identity. Root is the application; `preview/` and `docs/mockups/` are historical mock artifacts.
- Sites owns the hosted auth/access boundary. Keep the Site owner-private. App APIs must also check identity, ownership, Origin, and version for writes.
- Build and run the API integration suite before deployment. Browser QA is currently unavailable; report that limit honestly.
- The user has explicitly authorized sub-agent work. Delegate bounded tasks with separate file ownership; the main agent integrates changes and owns native Sites publication.
- Treat card text and images as personal data. Enforce ownership in every API and private storage access.
- Never commit credentials, `.env` secrets, real business cards, or production exports. Use synthetic fixtures only.
