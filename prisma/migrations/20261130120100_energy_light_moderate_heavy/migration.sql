-- Energy low/medium/high becomes light/moderate/heavy (same order, same tasks).
ALTER TYPE "Energy" RENAME VALUE 'low' TO 'light';
ALTER TYPE "Energy" RENAME VALUE 'medium' TO 'moderate';
ALTER TYPE "Energy" RENAME VALUE 'high' TO 'heavy';
