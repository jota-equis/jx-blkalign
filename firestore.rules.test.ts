/**
 * Phase 0 Security TDD Specification — Dirty Dozen Payloads
 * Documents the 12 adversarial test cases verified against firestore.rules.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  actorUid: string | null;
  emailVerified: boolean;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read on User PII',
    operation: 'get',
    path: '/users/alice',
    actorUid: null,
    emailVerified: false,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User PII Snooping',
    operation: 'get',
    path: '/users/alice',
    actorUid: 'bob',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write',
    operation: 'create',
    path: '/users/alice',
    actorUid: 'alice',
    emailVerified: false,
    payload: { uid: 'alice', displayName: 'Alice', email: 'alice@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Field Injection (isAdmin)',
    operation: 'create',
    path: '/users/alice',
    actorUid: 'alice',
    emailVerified: true,
    payload: { uid: 'alice', displayName: 'Alice', email: 'alice@example.com', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Identity Spoofing in Optimization ownerId',
    operation: 'create',
    path: '/users/alice/optimizations/opt_1',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'bob', modelName: 'Samsung 990 PRO 2TB', lbaSize: 4096 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Orphan Subcollection Write (Missing Parent Profile)',
    operation: 'create',
    path: '/users/ghost_uid/optimizations/opt_1',
    actorUid: 'ghost_uid',
    emailVerified: true,
    payload: { ownerId: 'ghost_uid', modelName: 'WD SN850X 1TB', lbaSize: 4096 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Path ID Poisoning',
    operation: 'create',
    path: '/users/alice/optimizations/invalid$id!chars',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'alice', modelName: 'Kioxia Exceria Pro 1TB' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Client Timestamp Forgery on Benchmark',
    operation: 'create',
    path: '/users/alice/benchmarks/bench_1',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'alice', tool: 'fio', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable Field Tampering on Update',
    operation: 'update',
    path: '/users/alice/optimizations/opt_1',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'eve', modelName: 'Tampered' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Chat Message Oversize / Invalid Role Poisoning',
    operation: 'create',
    path: '/users/alice/chatMessages/msg_1',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'alice', role: 'system', text: 'x'.repeat(9000) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Invalid Enum Values (lbaSize / filesystem)',
    operation: 'create',
    path: '/users/alice/optimizations/opt_2',
    actorUid: 'alice',
    emailVerified: true,
    payload: { ownerId: 'alice', lbaSize: 2048, filesystem: 'ntfs' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-User List Scraping',
    operation: 'list',
    path: '/users/alice/optimizations',
    actorUid: 'bob',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
];
