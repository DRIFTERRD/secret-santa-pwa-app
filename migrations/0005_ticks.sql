-- What the Santa has ticked off as bought: {wish id: its title then}. "alt" is something that is not on the list. Lives and dies with the pair.
ALTER TABLE assignments ADD COLUMN ticks TEXT NOT NULL DEFAULT '{}';
UPDATE assignments SET ticks='{"alt":""}' WHERE gift_status IN ('bought','wrapped');
UPDATE assignments SET gift_status=CASE WHEN ticks='{}' THEN 'none' ELSE 'bought' END;
