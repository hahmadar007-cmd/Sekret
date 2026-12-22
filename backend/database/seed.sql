-- SEKRET Sprint 2 Repeatable Development Seed Data
-- Safe to execute multiple times without duplicating data or truncating tables.
-- Note: User rows created here use a non-loginable placeholder hash until
-- backend/database/seed.js sets development bcryptjs (cost 12) hashes from env vars.

BEGIN;

INSERT INTO users (username, password_hash)
VALUES
    ('alice', '$2b$12$DISABLED.DEV.SEED.HASH.RUN.SEED.JS.TO.SET.PASSWORD000'),
    ('bob', '$2b$12$DISABLED.DEV.SEED.HASH.RUN.SEED.JS.TO.SET.PASSWORD000'),
    ('charlie', '$2b$12$DISABLED.DEV.SEED.HASH.RUN.SEED.JS.TO.SET.PASSWORD000'),
    ('qasim', '$2b$12$DISABLED.DEV.SEED.HASH.RUN.SEED.JS.TO.SET.PASSWORD000')
ON CONFLICT (username) DO NOTHING;

INSERT INTO rooms (name)
VALUES
    ('os'),
    ('general'),
    ('programming')
ON CONFLICT (name) DO NOTHING;

INSERT INTO members (user_id, room_id)
SELECT u.id, r.id
FROM (
    VALUES
        ('alice', 'os'),
        ('alice', 'general'),
        ('bob', 'os'),
        ('bob', 'programming'),
        ('charlie', 'general'),
        ('charlie', 'programming'),
        ('qasim', 'os'),
        ('qasim', 'general'),
        ('qasim', 'programming')
) AS seed_members(username, room_name)
JOIN users u ON u.username = seed_members.username
JOIN rooms r ON r.name = seed_members.room_name
ON CONFLICT (user_id, room_id) DO NOTHING;

INSERT INTO messages (room_id, user_id, body, sequence, created_at)
SELECT r.id, u.id, seed_msgs.body, seed_msgs.sequence, seed_msgs.created_at
FROM (
    VALUES
        ('os', 'alice', 'Welcome to the os room!', 1::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:00:00.000Z'),
        ('os', 'bob', 'C server epoll loop and room state look good.', 2::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:01:00.000Z'),
        ('os', 'qasim', 'PostgreSQL persistence and HTTP API are ready.', 3::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:02:00.000Z'),
        ('general', 'alice', 'Hello everyone in general.', 1::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:03:00.000Z'),
        ('general', 'charlie', 'Good luck with Sprint 2 testing!', 2::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:04:00.000Z'),
        ('programming', 'bob', 'Remember to keep C payloads within 512 UTF-8 bytes.', 1::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:05:00.000Z'),
        ('programming', 'qasim', 'Use parameterized SQL queries across all endpoints.', 2::numeric(20, 0), TIMESTAMPTZ '2026-12-15T12:06:00.000Z')
) AS seed_msgs(room_name, username, body, sequence, created_at)
JOIN rooms r ON r.name = seed_msgs.room_name
JOIN users u ON u.username = seed_msgs.username
WHERE NOT EXISTS (
    SELECT 1
    FROM messages m
    WHERE m.room_id = r.id
      AND m.user_id = u.id
      AND m.sequence = seed_msgs.sequence
      AND m.body = seed_msgs.body
);

COMMIT;
