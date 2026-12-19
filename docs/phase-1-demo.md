# Phase 1 demo script

About 10 minutes. Start from a freshly seeded stack (`pnpm stack:up`, or `pnpm dev` after setup) and have an authenticator app on your phone.

## 1. Forced 2FA for an admin (acceptance: login with 2FA)

1. Open http://localhost:3000. You land on **Sign in**.
2. Sign in as `ops.admin@leadpilot.local` with the demo password.
3. The Admin role requires 2FA, so you're sent to **Set up two-step verification**. Scan the QR code, enter the code.
4. Ten **recovery codes** are shown once. Download them, then **Continue** → Dashboard.
5. **Sign out**, then sign in again: you're asked for the 6-digit code. Enter a wrong one (rejected), then the right one.
6. Optional: sign out and use a recovery code instead (*Lost your device?*). That code won't work twice.

## 2. Role-gated pages (acceptance: role-gated pages)

1. In a private window, sign in as `sales.textile@leadpilot.local`.
2. The sidebar shows only Dashboard, Leads, Conversations, Qualified leads and My account. No Users, Roles or Audit.
3. Type http://localhost:3000/users into the address bar: **You don't have access to this page**.
4. Show the API agrees: in Swagger (http://localhost:4000/docs) `GET /api/v1/users` with that user's token returns 403.
5. Back as the admin: **Roles & permissions**. Tick `users:read` for Sales Staff, **Save**. Reload the sales window: **Users** appears and loads. Untick and save again: it's gone.
6. Sign in as `viewer@leadpilot.local`: the matrix is visible but read-only.

## 3. User lifecycle

1. As the admin: **Users → New user**, role Viewer, a temporary password. Note the policy errors for a weak password.
2. Sign in as the new user: you're forced to **Change your password** before anything else.
3. As the admin: **⋯ → Disable** the user. Their open session stops working immediately.
4. Try signing in 5 times with a wrong password as another demo user: **account locked**.

## 4. Sessions

1. **My sessions** lists each device. Sign out the other browser from here.
2. **All sessions** (security:read) shows everyone's sessions.

## 5. Audit (acceptance: audit rows are written)

1. **Audit log**: logins, failed logins, `account_locked`, `2fa_enabled`, the user create/update, `permissions_set` with before/after lists.
2. Open **Details** on a User row: `email`, `passwordHash` and other secrets show as `[redacted]`.
3. Show it's tamper-proof: in `psql`, `DELETE FROM audit_logs WHERE id = 1;` fails with *audit_logs is append-only*.
4. Show PII is encrypted: `SELECT email FROM users LIMIT 3;` returns `enc:v1:…`.

## 6. CI (acceptance: CI is green)

Show the GitHub Actions run: lint, typecheck, unit tests, API e2e, Playwright e2e, Python checks, dependency/secret scanning, image builds.
