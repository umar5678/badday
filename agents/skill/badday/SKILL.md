---
name: badday
description: Test a live HTTP backend for broken promises with the badday CLI. Use when the user asks to check a backend for duplicate charges, replayed webhooks, cross-user data leaks or crashes on bad input, or asks to set up or run badday.
---

# badday

badday sends requests to a live backend and reports the promises that the backend broke. badday does not read the code of the backend.

## Procedure

1. Run `npx badday init --agent`. Read the brief it prints. The brief holds every config field.
2. Find the routes, the authentication and two test users in the repository. Do not guess a value. If the repository does not show a value, ask the user.
3. Write `badday.config.json` in the project root.
4. Run `npx badday validate`. If it prints a problem, apply the fix it names and run the command again.
5. Start the backend, if it does not run.
6. Run `npx badday run --json`.
7. For each check with the verdict `fail`, read `summary`, `evidence` and `fixPrompt`. Fix the backend.
8. Run step 6 again, until no check has the verdict `fail`.
9. Give the user the path in the `report` field of the JSON. That file is the HTML report of the last run.
10. Tell the user which checks have the verdict `not-configured`, and what each one needs.

## Rules

- A `not-configured` check did not run. Do not report it as a pass.
- Do not change the config to make a check pass. Fix the backend.
- Do not pass `--i-own-this-server`, unless the user tells you to.
- The file `badday.config.json` can hold real tokens. Do not commit it, unless the user tells you to.
- The standards tabs of the report show a draft. Do not tell the user that the backend meets a standard.

## Exit codes

- 0: no check failed.
- 1: one check or more failed.
- 2: the config or the target is not usable. The message names the fix.
