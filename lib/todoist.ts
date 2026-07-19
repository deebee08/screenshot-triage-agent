import type { ExtractedTask } from "./claude";

// Todoist retired REST API v2 in favor of the unified API v1 — using rest/v2
// now 404s outright. api/v1 keeps the same REST-style task/section endpoints
// but list responses are cursor-paginated (wrapped in {results, next_cursor}
// instead of a bare array), which isDuplicate() below accounts for.
const TODOIST_API = "https://api.todoist.com/api/v1";
const CONFIDENCE_THRESHOLD = 0.7; // below this → @review label + ⚠️ in notification

/** category → Todoist SECTION ID, loaded from env as JSON:
 *  TODOIST_SECTION_MAP={"network":"123","build":"456","apply":"789","content":"012","tech tools":"345"}
 *
 *  Your 5 boards are sections inside one project, not separate projects —
 *  so routing and dedup both key off section_id. The Todoist API accepts
 *  section_id alone on task creation (it infers the parent project), and
 *  GET /tasks?section_id=X scopes the dedup check the same way. */
function sectionMap(): Record<string, string> {
  return JSON.parse(process.env.TODOIST_SECTION_MAP!);
}

function headers() {
  return {
    Authorization: `Bearer ${process.env.TODOIST_API_TOKEN!}`,
    "Content-Type": "application/json",
  };
}

/** Fuzzy dedup: skip creation if an active task in the target project
 *  shares ≥70% of its significant words with the new title. */
export async function isDuplicate(task: ExtractedTask): Promise<boolean> {
  const sectionId = sectionMap()[task.category];
  if (!sectionId) return false;

  try {
    const res = await fetch(`${TODOIST_API}/tasks?section_id=${sectionId}`, { headers: headers() });
    if (!res.ok) return false; // dedup is best-effort; never block creation on its failure
    const body = await res.json();
    // api/v1 list endpoints return {results: [...], next_cursor}; older
    // client examples show a bare array — handle both defensively.
    const existing: { content: string }[] = Array.isArray(body) ? body : (body.results ?? []);

    const newWords = significantWords(task.title);
    if (newWords.size === 0) return false;

    return existing.some((t) => {
      const existingWords = significantWords(t.content);
      const overlap = [...newWords].filter((w) => existingWords.has(w)).length;
      return overlap / newWords.size >= 0.7;
    });
  } catch {
    return false;
  }
}

export async function createTask(
  task: ExtractedTask,
  opts?: { descriptionOverride?: string; dueString?: string }
): Promise<{ id: string; flagged: boolean }> {
  const sectionId = sectionMap()[task.category];
  if (!sectionId) throw new Error(`No section ID configured for category "${task.category}"`);

  const flagged = task.confidence < CONFIDENCE_THRESHOLD;
  const res = await fetch(`${TODOIST_API}/tasks`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      content: task.title,
      description: opts?.descriptionOverride ?? (task.description || undefined),
      section_id: sectionId, // section_id alone is sufficient — Todoist infers the parent project
      labels: flagged ? ["review"] : [],
      due_string: opts?.dueString, // e.g. "tomorrow" — surfaces the task in Today view so it can't rot
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Todoist ${res.status}: ${body.slice(0, 200)}`);
  }
  const created = await res.json();
  return { id: created.id, flagged };
}

/** Counts tasks due today/overdue in the network section with an actual
 *  draft attached (description starts with the 📝 marker pipeline.ts writes).
 *  Used by the morning reminder — best-effort, returns 0 on any failure so
 *  a query hiccup never sends a broken/alarming notification. */
export async function countPendingOutreach(): Promise<number> {
  const sectionId = sectionMap()["network"];
  if (!sectionId) return 0;

  try {
    const res = await fetch(`${TODOIST_API}/tasks?section_id=${sectionId}`, { headers: headers() });
    if (!res.ok) return 0;
    const body = await res.json();
    const tasks: { description?: string; due?: { date?: string } }[] = Array.isArray(body)
      ? body
      : (body.results ?? []);

    const today = new Date().toISOString().slice(0, 10);
    return tasks.filter(
      (t) => (t.description ?? "").startsWith("📝 Draft") && (!t.due?.date || t.due.date <= today)
    ).length;
  } catch {
    return 0;
  }
}

const STOPWORDS = new Set([
  "a", "an", "the", "to", "for", "of", "on", "in", "with", "and", "or",
  "check", "out", "try", "reach", "look", "at", "up", "my", "your",
]);

function significantWords(s: string): Set<string> {
  return new Set(
    s.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );
}
