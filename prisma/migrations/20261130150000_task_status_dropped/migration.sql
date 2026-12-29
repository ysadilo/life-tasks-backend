-- Triage "Drop" keeps the task as dropped (on its Today day) instead of deleting it.
ALTER TYPE "TaskStatus" ADD VALUE 'dropped';
