# Running the browser tests

Specs live in `e2e/` and `tests/e2e/`; `playwright.config.ts` runs both.

Use a **throwaway database**. The run resets the shared admin's password and
creates and deletes records.

1. Create an empty database, set its time zone, and point `DATABASE_URL` at it:

   ```
   createdb cwp_e2e
   psql -d cwp_e2e -c "ALTER DATABASE cwp_e2e SET timezone TO 'UTC'"
   ```

   Timestamps are read back as UTC. On a database that uses local time, "5
   minutes ago" shows as hours ago and a few tests fail.

2. Create the tables: `npx drizzle-kit push --force`

3. Start the app with `NODE_ENV=test`, `PORT=5000`, and these set to `true`:
   `MARKETING_OS_ENABLED`, `VITE_MARKETING_OS_ENABLED`, `EMAIL_OAUTH_ENABLED`,
   `VITE_EMAIL_OAUTH_ENABLED`, `MARKETING_EMAIL_TRACKING_ENABLED`,
   `E2E_SEED_ENABLED`. Set `EMAIL_CAPTURE_DIR` to a folder. That catches most
   mail, but **not marketing mail**, so also point `SMTP_HOST` and `SMTP_PORT`
   at a local mail catcher.

4. In a second terminal, with the same variables: `npx playwright test`. The
   run opens every page once first, so slow first loads do not fail a test.

To finish sooner, run several copies side by side, each with its own port,
database and `--shard=1/4`, `2/4` and so on. Two runs must never share a
database.

## Tests that skip themselves

Each skip prints its reason. These need something a local set-up usually lacks:

| Needs | Variable |
| --- | --- |
| Stripe webhooks | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; made-up values will do |
| Stripe, for sign-up | a real Stripe **test** key in `STRIPE_SECRET_KEY` |
| Object storage, for uploaded logos | `PUBLIC_OBJECT_SEARCH_PATHS` |
| Real rate limits (`NODE_ENV=test` raises them) | run the app without `NODE_ENV=test` |

## Writing a spec

- Use the `isolatedOrg` fixture: each test gets its own firm and admin.
- For the shared admin, import `ADMIN_EMAIL` and `ADMIN_PASS` from
  `tests/helpers/po/auth.ts`. A few wrong passwords lock that account for every
  later test.
- Never hard-code a date. Use `dayFromNow()` from `tests/e2e/_helpers.ts`.
- Start `waitForResponse` before the `goto` or click that causes it.
- After signing in, wait for the address to leave `/login`. Going to another
  page sooner cancels the sign-in. "Network idle" is not enough.
- If a test shows a bug in the app, keep the check and mark it `test.fixme`
  with the bug as the reason.
