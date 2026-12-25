-- Lists become visible to the whole group. Tell the groups that already exist, by day (10:07 in Romania), because they were promised otherwise.
ALTER TABLE outbox ADD COLUMN after INTEGER NOT NULL DEFAULT 0;
INSERT INTO events(group_id,text,at) SELECT id,'Listele de dorințe se văd acum în tot grupul, nu doar de Moșul Secret.',CAST(strftime('%s','now') AS INTEGER)*1000 FROM groups;
INSERT INTO outbox(member_id,title,body,url,after) SELECT m.id,g.name,'Listele de dorințe se văd acum în tot grupul. Uită-te peste a ta!','/?g='||g.code,CAST(strftime('%s','2026-12-26 08:07:00') AS INTEGER)*1000
  FROM members m JOIN groups g ON g.id=m.group_id WHERE m.active=1 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id);
