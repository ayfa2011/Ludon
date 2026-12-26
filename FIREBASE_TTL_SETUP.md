# Firebase TTL & Data Cleanup Configuration (Ludo Link)

## Why TTL Policies Are Required
Ludo Link stamps an `expiresAt` (`Timestamp`) field on ephemeral room, member, presence, and reaction documents so inactive rooms and stale subcollection records are automatically purged without manual deletion cron jobs.

**CRITICAL FIRESTORE SUBCOLLECTION BEHAVIOR:**
Enabling TTL on the top-level `rooms` collection **does NOT automatically delete subcollections** (`members`, `presence`, `reactions`) beneath a deleted `rooms/{roomCode}` document. Firestore TTL evaluates each document independently by collection group. You **must** configure a TTL policy for each collection group listed below.

## Expiration Strategy (Matches Safe Active-Room Preservation)
- `rooms/{roomCode}`: `expiresAt` is initialized to **now + 24 hours** on room creation and refreshed (+24h) whenever a match starts, rematches, or returns to the lobby so active long sessions are never evicted mid-match.
- When a host explicitly closes a room (`status = 'closed'`), `expiresAt` is shortened to **now + 2 hours** so abandoned rooms clear quickly while preserving post-game podium state briefly.
- `rooms/{roomCode}/members/{memberUid}`: `expiresAt` is set to **now + 24 hours** on join/create/profile sync.
- `rooms/{roomCode}/presence/{memberUid}`: `expiresAt` is set to **now + 24 hours** on heartbeat updates.
- `rooms/{roomCode}/reactions/{reactionId}`: `expiresAt` is set to **now + 24 hours** on send.
- `users/{uid}`: **Do NOT attach a TTL policy** — user profiles are persistent.

> **Important:** Firestore TTL deletion typically runs asynchronously within 24–72 hours after `expiresAt` passes. Client and rule checks still inspect `status == 'closed'` immediately on closed rooms.

## Step-by-Step Firebase Console Setup (Named Database)
Target Database ID: `ai-studio-dinachari-d8d06c78-427c-41b3-a5e0-bb3c435fb676`

1. Open **Firebase Console** -> **Firestore Database**.
2. Select database **`ai-studio-dinachari-d8d06c78-427c-41b3-a5e0-bb3c435fb676`** in the database switcher.
3. Open the **Time-to-live (TTL)** tab.
4. Click **Create policy** and create all four collection-group policies:
   - Collection group: `rooms` | Timestamp field: `expiresAt`
   - Collection group: `members` | Timestamp field: `expiresAt`
   - Collection group: `presence` | Timestamp field: `expiresAt`
   - Collection group: `reactions` | Timestamp field: `expiresAt`

### Equivalent `gcloud` CLI Commands
```bash
DATABASE_ID="ai-studio-dinachari-d8d06c78-427c-41b3-a5e0-bb3c435fb676"
PROJECT_ID="probable-media-g53bd"

for GROUP in rooms members presence reactions; do
  gcloud firestore fields ttls update expiresAt \
    --collection-group="$GROUP" \
    --database="$DATABASE_ID" \
    --project="$PROJECT_ID" \
    --enable-ttl
done
```
