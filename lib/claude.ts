import { CLASSIFIER_SYSTEM_PROMPT, DM_DRAFT_SYSTEM_PROMPT } from "./prompt";

export interface ExtractedTask {
  title: string;
  category: "network" | "build" | "apply" | "content" | "tech tools";
  description: string;
  confidence: number;
}

export interface ClassificationResult {
  tasks: ExtractedTask[];
  skip_reason: string | null;
}

const MODEL = "claude-haiku-4-5-20251001";
const MAX_RETRIES = 2;
const VALID_CATEGORIES = new Set(["network", "build", "apply", "content", "tech tools"]);

export async function classifyScreenshot(
  imageBase64: string,
  mediaType: string
): Promise<ClassificationResult> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY!,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 600,
          system: CLASSIFIER_SYSTEM_PROMPT,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: { type: "base64", media_type: mediaType, data: imageBase64 },
                },
                { type: "text", text: "Classify this screenshot." },
              ],
            },
          ],
        }),
      });

      // Retry on rate limit / server errors; fail fast on auth/bad request
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Claude API ${response.status}`);
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Claude API ${response.status}: ${body.slice(0, 200)}`);
      }

      const data = await response.json();
      const text: string = (data.content ?? [])
        .filter((b: { type: string }) => b.type === "text")
        .map((b: { text: string }) => b.text)
        .join("");

      return parseAndValidate(text);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < MAX_RETRIES) await sleep(1000 * (attempt + 1));
    }
  }
  throw lastError ?? new Error("Classification failed");
}

function parseAndValidate(raw: string): ClassificationResult {
  // Strip accidental markdown fences, isolate the JSON object
  const cleaned = raw.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error(`No JSON in response: ${raw.slice(0, 120)}`);

  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  const tasks: ExtractedTask[] = (Array.isArray(parsed.tasks) ? parsed.tasks : [])
    .slice(0, 3)
    .filter(
      (t: ExtractedTask) =>
        typeof t.title === "string" && t.title.length > 0 && VALID_CATEGORIES.has(t.category)
    )
    .map((t: ExtractedTask) => ({
      title: t.title.slice(0, 120),
      category: t.category,
      description: typeof t.description === "string" ? t.description.slice(0, 300) : "",
      confidence: typeof t.confidence === "number" ? Math.min(1, Math.max(0, t.confidence)) : 0.5,
    }));

  return { tasks, skip_reason: parsed.skip_reason ?? null };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DMDraft {
  platform: "instagram" | "linkedin";
  message: string;
}

/** Second-stage call, fired only for network-category tasks: drafts an
 *  outreach DM in the user's voice, reading any markup annotation on the
 *  screenshot as the stated reason for reaching out. Best-effort — returns
 *  null on any failure so a drafting hiccup never blocks task creation. */
export async function draftOutreachDM(
  imageBase64: string,
  mediaType: string,
  taskTitle: string
): Promise<DMDraft | null> {
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY!,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 400,
        system: DM_DRAFT_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: mediaType, data: imageBase64 },
              },
              { type: "text", text: `Task: ${taskTitle}\nDraft the DM.` },
            ],
          },
        ],
      }),
    });
    if (!response.ok) return null;

    const data = await response.json();
    const text: string = (data.content ?? [])
      .filter((b: { type: string }) => b.type === "text")
      .map((b: { text: string }) => b.text)
      .join("");

    const cleaned = text.replace(/```json|```/g, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end === -1) return null;

    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (typeof parsed.message !== "string" || parsed.message.length === 0) return null;
    return {
      platform: parsed.platform === "linkedin" ? "linkedin" : "instagram",
      message: parsed.message.slice(0, 1000),
    };
  } catch {
    return null;
  }
}
