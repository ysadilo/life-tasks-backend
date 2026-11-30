-- Priority P1-P4 becomes high/medium/low. P1 -> high, P2 -> medium, P3 -> low, P4 -> no priority.
CREATE TYPE "Priority_new" AS ENUM ('high', 'medium', 'low');

ALTER TABLE "Task" ALTER COLUMN "priority" TYPE "Priority_new" USING (
  CASE "priority"
    WHEN 'P1' THEN 'high'
    WHEN 'P2' THEN 'medium'
    WHEN 'P3' THEN 'low'
  END
)::"Priority_new";

DROP TYPE "Priority";
ALTER TYPE "Priority_new" RENAME TO "Priority";
