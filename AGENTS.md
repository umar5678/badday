# AGENTS.md

badday is a CLI that tests a live HTTP backend for broken promises. This file tells an agent how to use badday and how to change badday.

## Use badday on a backend

1. Run `npx badday init --agent`. The command prints the full brief.
2. Write `badday.config.json` in the project root of the backend.
3. Run `npx badday validate`. If it prints a problem, correct the config and run the command again.
4. Start the backend.
5. Run `npx badday run --json`.
6. Give the person the path in the `report` field of the JSON. That file is the HTML report of the run.
7. Show the person each check with the verdict `fail`. Ask the person which failures to fix. Do not change the backend before the person answers.
8. For each failure that the person picks, read its `fixPrompt` and its `facts`. Fix the backend. Run step 5 again.

Exit code 0 means that no check failed. Exit code 1 means that a check failed. Exit code 2 means that the config or the target is not usable.

Do not run badday against a host that is not local, unless the person tells you to.

## Change badday

Commands:

| Command | Use |
|---|---|
| `pnpm status` | Print each check and its proof on both fixtures |
| `pnpm test` | Run every check on both fixtures |
| `pnpm test --only <name> --repeat 20` | Run one check 20 times |
| `pnpm typecheck` | Check the types |
| `pnpm build` | Bundle the CLI to `dist/cli.js` |

Rules:

1. A check must fail on `fixtures/shop-broken` and pass on `fixtures/shop-fixed`. If a check does not do both, do not commit it.
2. If `shop-broken` passes a check, read the evidence first. The fixture or the HTTP client can be wrong.
3. A check returns a verdict and its evidence. A check never prints. A check must not call HTTP directly. All HTTP goes through `src/engine/client.ts`.
4. Each check creates its own records. A check must not read the records of a different check.
5. A check that did not run must report `not-configured` or `warning`. Such a check must never report `pass`.
6. Write each message a user sees as a consequence in plain words. Put the technical detail in the evidence.
7. Add no runtime dependency.
8. Put each check in its own file in `src/checks/<pack>/`. Add the name of the check to `src/checks/planned.ts` and `src/checks/index.ts`.
9. When `pnpm test` runs, do not change `src` or `fixtures`. The test script ties the proof to a hash of both folders.

Layout:

| Path | Holds |
|---|---|
| `src/engine` | Config schema, HTTP client, runner, helpers for resources, webhooks and access |
| `src/checks` | One file for each check, in one folder for each pack |
| `src/report` | Terminal and HTML writers |
| `src/cli` | Commands, the wizard and the agent brief |
| `fixtures/shop` | The shop server with its named defects |
| `agents/skill` | A Claude Code skill for the use of badday |
