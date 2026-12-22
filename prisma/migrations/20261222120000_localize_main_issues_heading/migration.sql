-- Give the "main issues" heading of a subject description in the language of its city.
--
-- Until 29 October 2026 the summarize task asked for this heading in Greek for
-- every city. The task now takes the heading from the language of the city
-- (`mainIssuesHeading` in `src/lib/language.ts` of opencouncil-tasks). The
-- descriptions from before that date keep the Greek heading. This migration
-- replaces it with the same texts that the task uses now.
--
-- The model sometimes wrote the first letter as a Latin K. Only a line that holds
-- nothing but the heading changes, so a Greek phrase inside a sentence stays.

UPDATE "Subject" AS s
SET description = regexp_replace(s.description, '^[KΚ]ύρια ζητήματα(:?[ \t]*)$', h.heading || '\1', 'gn')
FROM "City" c
JOIN (VALUES
    ('fr', 'Principaux enjeux'),
    ('sr', 'Главна питања'),
    ('de', 'Kernpunkte'),
    ('nl', 'Belangrijkste punten'),
    ('it', 'Questioni principali'),
    ('pl', 'Główne kwestie'),
    ('pt', 'Principais questões'),
    ('es', 'Cuestiones principales'),
    ('fi', 'Keskeiset kysymykset'),
    ('ca', 'Qüestions principals'),
    ('sv', 'Huvudfrågor'),
    ('gl', 'Cuestións principais'),
    ('en', 'Main issues')
) AS h(language, heading) ON h.language = c.language::text
WHERE s."cityId" = c.id
  AND s.description ~ '(?n)^[KΚ]ύρια ζητήματα:?[ \t]*$';
