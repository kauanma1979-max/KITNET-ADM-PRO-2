# Security Summary

**Reviewed Files**: 28
**Issues Resolved**: 7

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Brute-Force Protection | `server/app.ts` | 42 | Authentication, CPF reveal, and regression confirmation endpoints had no per-IP failure throttling. | High | Fixed | Added a sliding-window per-IP rate limiter (`createAuthRateLimiter`, 10 failures per 15 minutes returning HTTP 429 with `Retry-After`) across `/api/auth/setup`, `/api/auth/login`, `/api/residents/:id/reveal-cpf`, and `confirmRegression` checks on `/api/backup/restore`. |
| Missing HTTP Hardening Headers | `server/app.ts` | 98 | API and static responses exposed framework header metadata and lacked MIME-sniffing, referrer, and API cache restrictions. | Medium | Fixed | Disabled `x-powered-by`, added `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`, and enforced `Cache-Control: no-store` across `/api/*`. |
| Unchecked Backup Signature Stripping | `server/store.ts` | 1758 | An official backup file (`app === 'KITNET_ADM_PRO'`) with its `hash` property removed bypassed SHA-256 verification on restore. | High | Fixed | Enforced mandatory 64-character hexadecimal SHA-256 `hash` validation whenever `rawObj.app === 'KITNET_ADM_PRO'`, along with structural entity checks and duplicate ID rejection (lines 1708–1762). |
| Unsafe URL & Orphan Unit References | `server/store.ts` | 1178 | `createResident` and `updateResident` allowed non-HTTPS `pastaGoogleDrive` values and persisted unknown `idUnidade` references without failing. | Medium | Fixed | Added strict `https://` validation for `pastaGoogleDrive` URLs, non-empty name checks, and referential checks rejecting nonexistent `idUnidade` links. |
| Missing Date, Amount & Referential Validation | `server/store.ts` | 813 | Unit and financial transaction handlers accepted invalid calendar dates (e.g. `2026-02-31`), negative or non-finite rent/amounts, and orphan unit/resident IDs. | Medium | Fixed | Added `isValidIsoDate` calendar verification, positive rent and integer due-day (1–31) guards, contract end-after-start validation, duplicate unit label checks on edit, and transaction entity link verification. |
| Inconsistent Idempotency Header/Body Handling | `server/app.ts` | 215 | `PATCH` and `DELETE` mutation routes handled body-supplied idempotency metadata inconsistently compared to `POST` routes. | Low | Fixed | Unified extraction of `idempotencyKey`, `changeId`, and `baseHash` across `PATCH` and `DELETE` endpoints for reliable Outbox replay protection. |
| Dependency Audit | `package.json` | — | Verified all installed runtime and development packages against security advisories. | Info | Fixed | Executed `bun audit` across 355 packages: **0 vulnerabilities found**. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| CPF Masking & Private Access | `server/app.ts`, `server/store.ts` | Public `GET /api/data` and Outbox projections omit raw `cpf` and return masked values (`***.XXX.XXX-**`); unmasked reveal requires password verification + rate limiting via `POST /api/residents/:id/reveal-cpf`. |
| Admin Authentication Separation | `server/auth.ts`, `server/app.ts` | All write, snapshot, export, and restore routes enforce `requireAuth` HMAC-SHA256 bearer sessions separate from Google Drive OAuth; password verification uses `scrypt` / `timingSafeEqual`. |
| Google Drive OAuth & Token Handling | `src/lib/googleDriveAuth.ts` | Uses Firebase `inMemoryPersistence` with least-privilege `drive.file` scope; OAuth access tokens exist only in JS memory and are never persisted to `localStorage`, `sessionStorage`, IndexedDB, or JSON. |
| Internal Directory Protection | `server/app.ts` | Requests to `/server` and `/assets/aistudio` are explicitly blocked with HTTP 403. |
| Error & Outbox Sanitization | `server/app.ts`, `src/lib/outbox.ts` | Server error responses and Outbox inspection summaries automatically redact bearer tokens, passwords, and raw CPF digits. |
| Production Bundle Hygiene | `dist/` | Inspected built assets after `npm run build` confirming zero hardcoded passcodes, API secrets, or raw baseline CPFs. |

---

## PoC Verification

### 1. Brute-Force Protection on Administrative Login and CPF Reveal
| Field | Value |
|---|---|
| Issue Type | Missing rate limiting on sensitive password-verified endpoints |
| Impact | High |
| Affected File | `server/app.ts:42-88`, `server/app.ts:156-180`, `server/app.ts:289-313` |
| Test Scenario | 10 consecutive failed `POST /api/auth/login` attempts with invalid password from IP `10.99.99.1`, followed by an 11th request carrying the valid passcode. |

#### How It Was Fixed
Added an in-memory per-IP sliding-window rate limiter (`createAuthRateLimiter`, 10 failures per 15-minute window) in `server/app.ts` before credential verification on login, setup, CPF reveal, and exceptional regression confirmation.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Requests 1–10 arrive at `POST /api/auth/login` (`server/app.ts:156`) with wrong password | `verifyAdminPassword` fails -> `authLimiter.recordFailure(clientKey)` records timestamp -> HTTP 401 |
| 2 | Request 11 arrives at `authLimiter.check(clientKey)` (`server/app.ts:158`) | Failure count reaches `maxAttempts` (`10`) -> returns `{ allowed: false, retryAfterSec }` |
| 3 | Handler sets `Retry-After` header and responds (`server/app.ts:160-164`) | HTTP **429** returned immediately without checking password |

#### Conclusion
**Fix Verified** — Verified in isolated HTTP integration tests (`10` failures -> `11th` blocked with HTTP `429` and `Retry-After`, while unaffected client IP `10.99.99.2` authenticates with HTTP `200`).

---

### 2. Official Backup Stripped-Hash Bypass Prevention
| Field | Value |
|---|---|
| Issue Type | Missing mandatory signature check on official backup schema |
| Impact | High |
| Affected File | `server/store.ts:1758-1762` |
| Test Scenario | Submitting an official `KITNET_ADM_PRO` backup JSON via `POST /api/backup/restore` after modifying a record and deleting the top-level `hash` property. |

#### How It Was Fixed
`restoreFromJsonBackup` now enforces that any payload with `rawObj.app === 'KITNET_ADM_PRO'` must include a valid 64-character hexadecimal `hash`, followed by canonical `computeCanonicalHash` verification across all units, residents, and transactions.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Stripped backup reaches `POST /api/backup/restore` (`server/app.ts:473`) with valid admin token | Enters `restoreFromJsonBackup` |
| 2 | Structural validators check unit, resident, and transaction IDs (`server/store.ts:1708-1756`) | Arrays structurally checked |
| 3 | Guard at `server/store.ts:1758` inspects `rawObj.app === 'KITNET_ADM_PRO'` and `expectedHash` | Missing/invalid 64-hex hash -> throws `'Integridade comprometida: backup oficial sem assinatura SHA-256 válida.'` -> HTTP **400** |

#### Conclusion
**Fix Verified** — Verified in isolated backup integration tests: both tampered-content backups and stripped-hash official backups are rejected with HTTP `400` without altering the active store.

---

### 3. Input Validation & Referential Integrity on Residents, Units & Transactions
| Field | Value |
|---|---|---|
| Issue Type | Missing referential checks and unsafe link / date validation |
| Impact | Medium |
| Affected File | `server/store.ts:813-860`, `server/store.ts:1178-1193`, `server/store.ts:1280-1312` |
| Test Scenario | Sending `PATCH /api/residents/MOR-0001` with `{"pastaGoogleDrive": "javascript:alert(1)"}` or `{"idUnidade": "UNI-NONEXISTENT"}`, and `POST /api/units` with `"inicioContrato": "2026-02-31"`. |

#### How It Was Fixed
Added strict calendar verification (`isValidIsoDate`), `https://` protocol enforcement for Drive folder URLs, and existence checks against `priv.units` and `priv.residents` before mutating state.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `javascript:alert(1)` enters `updateResident` (`server/store.ts:1181`) | Fails `trimmedDrive.startsWith('https://')` -> HTTP **400** |
| 2 | `UNI-NONEXISTENT` enters `updateResident` (`server/store.ts:1188-1192`) | `priv.units.find` returns `undefined` -> throws `'Unidade vinculada não encontrada.'` -> HTTP **400** |
| 3 | `2026-02-31` enters `createUnit` (`server/store.ts:849`) | `isValidIsoDate` detects UTC rollover mismatch -> HTTP **400** |

#### Conclusion
**Fix Verified** — All malformed dates, non-HTTPS URLs, and dangling foreign-key payloads were rejected with HTTP `400` in isolated API testing while preserving valid records cleanly.
