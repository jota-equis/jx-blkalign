# Security Specification — NVMe Alignment & Geometry Optimizer

## 1. Data Invariants
1. **Strict Owner Isolation (PII & Subcollections)**: Every document under `/users/{userId}` and its subcollections (`optimizations`, `benchmarks`, `chatMessages`) is strictly owned by `userId == request.auth.uid`. Cross-user reads, list queries, creates, updates, or deletes are prohibited.
2. **Master Gate Parent Existence**: No optimization, benchmark run, or chat message may be created in a subcollection unless the parent `/users/{userId}` profile document exists.
3. **Verified Identity**: All writes require an authenticated user with `request.auth.token.email_verified == true`.
4. **Strict Schema & No Shadow Fields**: Every create and update enforces exact allowed keys (`hasAll` + `hasOnly` on create; `affectedKeys().hasOnly(...)` on update), strict primitive types, enum membership, and `.size()` caps matching `firebase-blueprint.json`.
5. **Immutable Audit & Temporal Integrity**: `uid`, `ownerId`, and `createdAt` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on update.
6. **ID Poisoning Prevention**: All single-document operations validate path IDs with `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)
1. **Unauthenticated Read on PII**: `get /users/alice` with `auth = null`.
2. **Cross-User PII Snooping**: `get /users/alice` authenticated as `bob`.
3. **Unverified Email Write**: `create /users/alice` with `email_verified = false`.
4. **Shadow Field Injection on User**: `create /users/alice` including ghost key `isAdmin: true`.
5. **Identity Spoofing on Subcollection**: `create /users/alice/optimizations/opt1` as `alice` with `ownerId: "bob"`.
6. **Orphan Subcollection Write (Master Gate Bypass)**: `create /users/ghost/optimizations/opt1` when `/users/ghost` does not exist.
7. **ID Poisoning**: `create /users/alice/optimizations/bad..id$with!junk` (invalid characters or > 128 chars).
8. **Client Timestamp Forgery**: `create /users/alice/benchmarks/b1` with backdated `createdAt` instead of `request.time`.
9. **Immutable Field Tampering**: `update /users/alice/optimizations/opt1` attempting to alter `ownerId` or `createdAt`.
10. **Value Poisoning / Size Overflow**: `create /users/alice/chatMessages/m1` with `text` > 8000 characters or invalid `role: "system"`.
11. **Invalid Enum Injection**: `create /users/alice/optimizations/opt2` with `lbaSize: 2048` or `filesystem: "ntfs"`.
12. **Blanket List Query Scraping**: `list /users` or `list /users/alice/optimizations` as `bob`.
13. **Shared Catalog Shadow Field / PII Injection**: `create /ssdCatalog/samsung-990-pro-2tb` including ghost key `email: "a@b.com"` or `visibility: "private"`.
14. **Shared Catalog Contributor Spoofing & Unauthorized Delete**: `create /ssdCatalog/wd-sn850x` as `alice` with `contributedByUid: "bob"`, or `delete /ssdCatalog/wd-sn850x` by any user.
15. **Shared Catalog Cross-User Overwrite**: `update /ssdCatalog/wd-sn850x` as `bob` modifying spec fields (`tbw`, `controller`) when `contributedByUid == "alice"`.
16. **Anonymous Counter Inflation / Tampering**: `update /ssdCatalog/wd-sn850x` attempting to jump `analysisCount` by +1000 or set negative/zero values instead of strictly `+1` (`existing().analysisCount + 1`).

