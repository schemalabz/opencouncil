-- Notis learns the kind of the authority (#994): a municipality or a region.
-- The agent reads it in the reader's preferences and in a meeting event, so
-- that its text does not call a region «δήμος».
--
-- Both views grow one column at the end, so CREATE OR REPLACE keeps the
-- columns, the order and the grant to notis_reader. Idempotent: the
-- integration suite replays the views twice. The SELECT lists above the new
-- column are the ones of 20261120120000_notification_preference_bodies.
--
-- notis_fanout_targets: `authorityType` of the city of the preference.
CREATE OR REPLACE VIEW "notis_fanout_targets" AS
SELECT
  np."userId",
  u.name                            AS "userName",
  u.phone,
  u."notifyByPhone",
  np."cityId",
  c.name                            AS "cityName",
  c.name_en                         AS "cityNameEn",
  c.realm::text                     AS realm,
  c.language::text                  AS language,
  c.timezone,
  COALESCE(t.topics, '[]'::jsonb)   AS topics,
  COALESCE(l.locations, '[]'::jsonb) AS locations,
  np."updatedAt",
  COALESCE(b.bodies, '[]'::jsonb)   AS bodies,
  c."authorityType"::text           AS "authorityType"
FROM "NotificationPreference" np
JOIN "User" u ON u.id = np."userId"
JOIN "City" c ON c.id = np."cityId"
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('id', tp.id, 'name', tp.name, 'name_en', tp.name_en) ORDER BY tp.name) AS topics
  FROM "_NotificationTopic" nt
  JOIN "Topic" tp ON tp.id = nt."B"
  WHERE nt."A" = np.id
) t ON true
LEFT JOIN LATERAL (
  -- Centroid, not ST_X/ST_Y directly: locations can be lines or polygons.
  SELECT jsonb_agg(jsonb_build_object(
    'text', loc.text,
    'type', loc.type::text,
    'lng', ST_X(ST_Centroid(loc.coordinates)),
    'lat', ST_Y(ST_Centroid(loc.coordinates))
  ) ORDER BY loc.text) AS locations
  FROM "_NotificationLocation" nl
  JOIN "Location" loc ON loc.id = nl."A"
  WHERE nl."B" = np.id
) l ON true
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('id', ab.id, 'name', ab.name, 'name_en', ab.name_en) ORDER BY ab.name) AS bodies
  FROM "_NotificationBody" nb
  JOIN "AdministrativeBody" ab ON ab.id = nb."A"
  WHERE nb."B" = np.id
) b ON true;

-- notis_meeting_events: `authorityType` of the city of the meeting.
CREATE OR REPLACE VIEW "notis_meeting_events" AS
SELECT
  ts.id              AS "taskId",
  ts.type,
  ts."updatedAt"     AS "completedAt",
  ts."cityId",
  ts."councilMeetingId" AS "meetingId",
  cm.name            AS "meetingName",
  cm."dateTime"      AS "meetingDate",
  cm.released,
  ab.name            AS "adminBodyName",
  c.realm::text      AS realm,
  c.language::text   AS language,
  c.timezone,
  cm.kind::text      AS "meetingKind",
  cm."sessionNumber",
  cm.urgent          AS "urgent",
  ab.id              AS "adminBodyId",
  (ab.id IS NOT NULL AND ab.tier = 'secondary') AS "followersOnly",
  c."authorityType"::text AS "authorityType"
FROM "TaskStatus" ts
JOIN "CouncilMeeting" cm ON cm."cityId" = ts."cityId" AND cm.id = ts."councilMeetingId"
JOIN "City" c ON c.id = ts."cityId"
LEFT JOIN "AdministrativeBody" ab ON ab.id = cm."administrativeBodyId"
WHERE ts.type IN ('processAgenda', 'summarize')
  AND ts.status = 'succeeded'
  AND (ab.id IS NULL OR ab."notificationBehavior" <> 'NOTIFICATIONS_DISABLED')
  AND ((ab.id IS NOT NULL AND ab.tier = 'secondary') OR c."supportsNotifications");
