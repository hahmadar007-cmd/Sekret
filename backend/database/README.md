# SEKRET • PostgreSQL Database Setup & Schema Guide

Sprint 2 persistent storage for users, rooms, memberships, and message history (owned by Hadi Inam).

## Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ members : joins
    rooms ||--o{ members : contains
    users ||--o{ messages : sends
    rooms ||--o{ messages : stores

    users {
        bigint id PK
        varchar_32 username UK
        text password_hash
        timestamptz created_at
    }

    rooms {
        bigint id PK
        varchar_32 name UK
        timestamptz created_at
    }

    members {
        bigint user_id PK, FK
        bigint room_id PK, FK
        timestamptz joined_at
    }

    messages {
        bigint id PK
        bigint room_id FK
        bigint user_id FK
        text body
        numeric_20_0 sequence
        timestamptz created_at
    }
```

## Table Relationships, Keys & Constraints

| Table | Primary Key | Foreign Keys | Delete Rule | Key Constraints |
|---|---|---|---|---|
| `users` | `id` (`BIGINT IDENTITY`) | — | — | `username` `UNIQUE NOT NULL`, regex `^[A-Za-z0-9_-]{1,32}$`; `password_hash` non-empty `TEXT` |
| `rooms` | `id` (`BIGINT IDENTITY`) | — | — | `name` `UNIQUE NOT NULL`, regex `^[A-Za-z0-9_-]{1,32}$` |
| `members` | `(user_id, room_id)` | `user_id → users(id)`, `room_id → rooms(id)` | `ON DELETE CASCADE` | Composite PK prevents duplicate memberships |
| `messages` | `id` (`BIGINT IDENTITY`) | `room_id → rooms(id)`, `user_id → users(id)` | `ON DELETE RESTRICT` | `octet_length(body)` 1–512 UTF-8 bytes, non-blank, no CR/LF; `sequence` `NUMERIC(20,0)` in `1..18446744073709551615` |

### Why `sequence` Is Not Unique
The C chat server generates `uint64_t` sequence numbers that **reset after a daemon restart**. Therefore `messages.sequence` has **no** global uniqueness constraint and **no** `(room_id, sequence)` uniqueness constraint. Always use `messages.id` as the permanent identifier and pagination cursor.

### Deletion Rules
`messages` references `users(id)` and `rooms(id)` with `ON DELETE RESTRICT`, preventing accidental deletion of accounts or rooms that already have chat history. `members` uses `ON DELETE CASCADE` so membership links can be removed cleanly when deleting a user or room that has no messages.

### Indexes
- `idx_messages_room_id_id_desc` on `messages (room_id, id DESC)` — room message retrieval, latest messages, and cursor pagination.
- `idx_messages_created_at_desc` on `messages (created_at DESC)` — retrieving recent messages by timestamp.
- `idx_members_room_id` on `members (room_id, user_id)` — listing members belonging to a room.

No redundant indexes are added for `users(id)`, `users(username)`, `rooms(id)`, `rooms(name)`, `members(user_id, room_id)` (rooms belonging to a user), or `messages(id)`, as PostgreSQL automatically backs primary keys and unique constraints with indexes.

## 1. Install PostgreSQL on Ubuntu WSL

```sh
sudo apt update
sudo apt install -y postgresql postgresql-contrib
sudo service postgresql start
sudo service postgresql status
```

## 2. Create Database and Role

```sh
sudo -u postgres psql
```

Inside `psql`:

```sql
CREATE ROLE sekret_app WITH LOGIN PASSWORD 'change-me-locally';
CREATE DATABASE sekret OWNER sekret_app;
CREATE DATABASE sekret_test OWNER sekret_app;
\q
```

Replace `'change-me-locally'` with a strong local-only password and never commit it.

## 3. Environment Configuration

From `backend/`:

```sh
cp .env.example .env
```

Set `DATABASE_URL` in `.env`:

```env
DATABASE_URL=postgresql://sekret_app:change-me-locally@127.0.0.1:5432/sekret
PORT=3000
C_HOST=127.0.0.1
C_PORT=5555
C_TIMEOUT_MS=3000
DEMO_USER=alice
DEMO_TOKEN=<generated-32+-char-random-hex>
```

Keep `.env` out of Git (already ignored by `backend/.gitignore`).

## 4. Apply Schema

From the repository root:

```sh
psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=1 -f backend/database/schema.sql
```

`schema.sql` uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`. It contains no `DROP DATABASE`, `DROP TABLE`, or `TRUNCATE` statements.

## 5. Run Repeatable Seed Data

### Option A — SQL only (schema/history/dev testing without login)

```sh
psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=1 -f backend/database/seed.sql
```

Seeded accounts receive a non-authenticating placeholder hash (`!DISABLED-SEED-ACCOUNT-RUN-SEED-JS!`) so no real password or reusable hash is ever committed.

### Option B — Node.js seed script with `bcryptjs` (cost factor 12)

Install `bcryptjs` in `backend/` (if not already installed by the auth PR):

```sh
cd backend
npm install bcryptjs
```

Provide development passwords via environment variables (do **not** commit real passwords):

```sh
DATABASE_URL=postgresql://sekret_app:change-me-locally@127.0.0.1:5432/sekret \
SEED_PASSWORD_ALICE='local-alice-pass' \
SEED_PASSWORD_BOB='local-bob-pass' \
SEED_PASSWORD_CHARLIE='local-charlie-pass' \
SEED_PASSWORD_QASIM='local-qasim-pass' \
node database/seed.js
```

To use one shared local development password for all four accounts, set `SEED_DEV_PASSWORD` instead. To overwrite existing non-placeholder hashes, add `SEED_UPDATE_PASSWORDS=true`.

### Seeded Entities
- **Users**: `alice`, `bob`, `charlie`, `qasim`
- **Rooms**: `os`, `general`, `programming`
- **Memberships**:
  - `alice` → `os`, `general`
  - `bob` → `os`, `programming`
  - `charlie` → `general`, `programming`
  - `qasim` → `os`, `general`, `programming`
- **Messages**: 7 sample messages across `os`, `general`, and `programming` inserted with `WHERE NOT EXISTS` so re-running never duplicates rows.

## 6. Sample `SELECT` Queries

List rooms a user belongs to (uses `members` PK):

```sql
SELECT r.name, m.joined_at
FROM members m
JOIN users u ON u.id = m.user_id
JOIN rooms r ON r.id = m.room_id
WHERE u.username = 'alice'
ORDER BY r.name;
```

List members in a room (uses `idx_members_room_id`):

```sql
SELECT u.username, m.joined_at
FROM members m
JOIN rooms r ON r.id = m.room_id
JOIN users u ON u.id = m.user_id
WHERE r.name = 'os'
ORDER BY u.username;
```

Fetch the latest 20 messages in `os` and return them oldest-first (uses `idx_messages_room_id_id_desc`):

```sql
SELECT id, room, username, text, sequence, created_at
FROM (
    SELECT msg.id::text AS id,
           r.name AS room,
           u.username,
           msg.body AS text,
           msg.sequence::text AS sequence,
           msg.created_at
    FROM messages msg
    JOIN rooms r ON r.id = msg.room_id
    JOIN users u ON u.id = msg.user_id
    WHERE r.name = 'os'
    ORDER BY msg.id DESC
    LIMIT 20
) AS page
ORDER BY id::bigint ASC;
```

## 7. Message History API Usage

See [history-api.md](../docs/history-api.md) for full request/response documentation.

```sh
curl -H "Authorization: Bearer $DEMO_TOKEN" \
  "http://127.0.0.1:3000/api/rooms/os/messages?limit=20"
```

## 8. Run Tests

Unit and HTTP route tests (no PostgreSQL required):

```sh
cd backend
npm test
```

Full PostgreSQL integration tests run inside a **disposable random schema** (`test_sekret_<hex>`) and drop only that schema in cleanup—shared tables are never modified:

```sh
cd backend
TEST_DATABASE_URL="postgresql://sekret_app:change-me-locally@127.0.0.1:5432/sekret_test" npm test
```
