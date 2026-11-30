ALTER TABLE "UserPreference" ALTER COLUMN "notificationsEnabled" SET DEFAULT true;

-- Turn it on for everyone who never subscribed a device: the switch could only have been off by default.
-- Users with a device subscribed and the switch off turned it off themselves, so they stay off.
UPDATE "UserPreference" p SET "notificationsEnabled" = true
WHERE p."notificationsEnabled" = false
  AND NOT EXISTS (SELECT 1 FROM "PushSubscription" s WHERE s."userId" = p."userId");
