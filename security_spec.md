# Security Specification — Ludo Link Firestore Rules

## 1. Data Invariants
1. **Profile Isolation**: `/users/{userId}` documents can only be read, created, or updated by the verified authenticated owner (`request.auth.uid == userId`).
2. **Room Keying & No Scraping**: `/rooms/{roomCode}` requires a valid 6-character uppercase alphanumeric `roomCode` (`^[A-Z0-9]{6}$`). Blanket `allow list` on `/rooms` is restricted to rooms where `request.auth.uid in resource.data.memberUids`.
3. **Bounded Room Membership**: `memberUids` is strictly bounded to 1–4 verified UIDs. Only the host (`hostUid`) can start, rematch, kick other players, or close a room.
4. **Master Gate & Atomicity**: Joining `/rooms/{roomCode}/members/{memberUid}` enforces `request.auth.uid in getAfter(/databases/$(database)/documents/rooms/$(roomCode)).data.memberUids`, guaranteeing atomic membership.
5. **Terminal Lock**: Once `status == 'closed'`, no subsequent writes to that room are permitted.
6. **Server Timestamps**: All `createdAt`, `updatedAt`, and `joinedAt` timestamps must equal `request.time`.

## 2. Dirty Dozen Adversarial Payloads
1. **Unauthenticated Room Create**: `auth = null` creating `/rooms/ABC123` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: `email_verified = false` updating `/users/u1` -> `PERMISSION_DENIED`.
3. **Cross-User Profile Read/Write**: `uid = u2` reading or writing `/users/u1` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection**: Creating `/rooms/ABC123` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
5. **ID Poisoning**: Creating `/rooms/../../../evil` or 500-char document ID -> `PERMISSION_DENIED`.
6. **Host Spoofing**: Creating `/rooms/ABC123` with `hostUid = 'victim_uid'` when `auth.uid = 'attacker'` -> `PERMISSION_DENIED`.
7. **Timestamp Forgery**: Creating a room or reaction with client-supplied past/future `createdAt != request.time` -> `PERMISSION_DENIED`.
8. **Over-Capacity Room Join**: Joining a room where `memberUids.size() == 4` -> `PERMISSION_DENIED`.
9. **Non-Host Kick Attempt**: Non-host member trying to remove another player's UID from `memberUids` -> `PERMISSION_DENIED`.
10. **Outsider Turn Injection**: Non-member (`!(uid in memberUids)`) trying to update `tokens` or `diceValue` -> `PERMISSION_DENIED`.
11. **Terminal Room Mutation**: Attempting any update on a room with `status == 'closed'` -> `PERMISSION_DENIED`.
12. **Blanket Room List Scrape**: Querying `/rooms` without filtering to `memberUids array-contains auth.uid` -> `PERMISSION_DENIED`.
