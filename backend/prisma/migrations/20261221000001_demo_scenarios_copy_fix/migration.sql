-- Public demo-call copy fixes (launch review OS-3): the "Real-Time Actions During Calls" example was
-- broken ("“ Then try: …"), its description had a double space and UK spelling, and the rental
-- description said "enquiry".
--
-- The backend writes its starting scenarios only into an empty table, so a database that already
-- has them keeps the old text until it is changed here. Each UPDATE only touches a row that still
-- holds the exact old text: a row someone has edited since is left alone. No schema change.
UPDATE "demo_scenarios"
   SET "example" = '“Text me a summary of what I’m looking for.” Then try: “Please stop calling me.”',
       "updated_at" = now()
 WHERE "slug" = 'live-actions'
   AND "example" = '“ Then try: “Please stop calling me.”';

UPDATE "demo_scenarios"
   SET "description" = 'Watch RealtyVA work in the background while you talk: it texts you what you ask for, and honors a do-not-contact request on the spot.',
       "updated_at" = now()
 WHERE "slug" = 'live-actions'
   AND "description" = 'Watch RealtyVA work in the background while you talk:  texts you what you ask for, and honours a do-not-contact request on the spot.';

UPDATE "demo_scenarios"
   SET "summary" = 'Sends texts and honors opt-outs live',
       "updated_at" = now()
 WHERE "slug" = 'live-actions'
   AND "summary" = 'Sends texts and honours opt-outs live';

UPDATE "demo_scenarios"
   SET "description" = 'The AI calls a rental inquiry, checks move-in date, budget, income, occupants and pets, and books a viewing.',
       "updated_at" = now()
 WHERE "slug" = 'rental-qualification'
   AND "description" = 'The AI calls a rental enquiry, checks move-in date, budget, income, occupants and pets, and books a viewing.';
