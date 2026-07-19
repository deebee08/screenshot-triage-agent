/**
 * Source-agnostic processing pipeline.
 *
 * The iOS Shortcut is just one adapter. A future Gmail webhook, bookmark
 * extension, or PDF uploader calls processInput() with a different source
 * tag and everything downstream (classify → dedup → create → notify)
 * is reused untouched. This is what makes new sources a ~20-line adapter
 * instead of a refactor.
 */
import { classifyScreenshot, draftOutreachDM, type ClassificationResult } from "./claude";
import { createTask, isDuplicate } from "./todoist";

export interface PipelineInput {
  source: "screenshot" | "email" | "bookmark" | "pdf" | "voice"; // extend freely
  imageBase64?: string;
  mediaType?: string;
  // future: text?: string; url?: string;
}

export interface PipelineResult {
  notification: string; // the Shortcut displays this string verbatim
  created: number;
  skipped: number;
  detail: ClassificationResult;
}

export async function processInput(input: PipelineInput): Promise<PipelineResult> {
  if (input.source !== "screenshot" || !input.imageBase64) {
    throw new Error(`Source "${input.source}" not yet implemented`);
  }

  const result = await classifyScreenshot(
    input.imageBase64,
    input.mediaType ?? "image/png"
  );

  // Skip path
  if (result.tasks.length === 0) {
    const reason = result.skip_reason ?? "not actionable";
    console.log(JSON.stringify({ event: "skip", reason }));
    return {
      notification: `⏭ Skipped: ${reason}`,
      created: 0,
      skipped: 1,
      detail: result,
    };
  }

  // Create path
  const lines: string[] = [];
  let created = 0;
  for (const task of result.tasks) {
    if (await isDuplicate(task)) {
      console.log(JSON.stringify({ event: "duplicate", title: task.title }));
      lines.push(`♻️ Already exists: ${task.title}`);
      continue;
    }

    // Network tasks get a drafted outreach DM in the description + a due
    // date of tomorrow (surfaces in Today view = can't rot on the board).
    let opts: { descriptionOverride?: string; dueString?: string } | undefined;
    if (task.category === "network") {
      const draft = await draftOutreachDM(input.imageBase64, input.mediaType ?? "image/png", task.title);
      opts = {
        dueString: "tomorrow",
        descriptionOverride: draft
          ? `📝 Draft (${draft.platform}):\n\n${draft.message}${task.description ? `\n\n---\n${task.description}` : ""}`
          : undefined,
      };
    }

    const { flagged } = await createTask(task, opts);
    created++;
    console.log(
      JSON.stringify({ event: "created", title: task.title, category: task.category, confidence: task.confidence, drafted: !!opts?.descriptionOverride })
    );
    lines.push(`${flagged ? "⚠️ " : "✅ "}${task.category}: ${task.title}${opts?.descriptionOverride ? " ✍️" : ""}`);
  }

  return {
    notification: lines.join("\n"),
    created,
    skipped: 0,
    detail: result,
  };
}
