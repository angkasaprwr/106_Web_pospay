-- SQL-only batch consolidation script for ChatSession duplicates
-- Usage (psql):
--   PGPASSWORD=... psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/scripts/consolidate-chat-sessions.sql
-- This script runs in a single transaction and:
--  - For each userId with >1 ChatSession: choose the most recent session (by updatedAt) as primary
--  - Move all ChatMessage rows from duplicate sessions to the primary session
--  - Delete the duplicate ChatSession rows
--  - Touch the primary session's updatedAt

BEGIN;

DO $$
DECLARE
  rec RECORD;
  primary_id uuid;
  dup_ids uuid[];
  moved_count int := 0;
  deleted_count int := 0;
BEGIN
  FOR rec IN
    SELECT "userId"
    FROM "ChatSession"
    WHERE "userId" IS NOT NULL
    GROUP BY "userId"
    HAVING COUNT(*) > 1
  LOOP
    -- pick the most recently-updated session as primary
    SELECT id INTO primary_id
    FROM "ChatSession"
    WHERE "userId" = rec."userId"
    ORDER BY "updatedAt" DESC
    LIMIT 1;

    -- collect duplicates (all other sessions for the same user)
    SELECT array_agg(id) INTO dup_ids
    FROM "ChatSession"
    WHERE "userId" = rec."userId" AND id <> primary_id;

    IF dup_ids IS NULL THEN
      CONTINUE;
    END IF;

    -- move messages
    UPDATE "ChatMessage"
    SET "sessionId" = primary_id
    WHERE "sessionId" = ANY(dup_ids);
    GET DIAGNOSTICS moved_count = ROW_COUNT;

    -- delete duplicate sessions
    DELETE FROM "ChatSession" WHERE id = ANY(dup_ids);
    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    -- touch primary session
    UPDATE "ChatSession" SET "updatedAt" = now() WHERE id = primary_id;

    RAISE NOTICE 'userId=% moved=% deleted=% kept=%', rec."userId", moved_count, deleted_count, primary_id;
  END LOOP;
END$$;

COMMIT;
