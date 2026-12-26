-- When the current round began (Romanian date). Lists close on 1 December only if the round began before that day.
ALTER TABLE groups ADD COLUMN started TEXT NOT NULL DEFAULT '';
UPDATE groups SET started=date(created_at/1000,'unixepoch','+2 hours');
