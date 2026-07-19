import type { VercelRequest, VercelResponse } from "@vercel/node";
import { countPendingOutreach } from "../lib/todoist";

/**
 * GET /api/reminder
 * Headers: x-shortcut-secret: <SHARED_SECRET>
 * Returns: { "notification": "📬 3 DMs ready to send" }
 *
 * Called by a separate morning Time of Day automation — no image, no Claude
 * call, just a Todoist count. Deliberately cheap (~free) since it runs daily
 * forever regardless of whether you took any screenshots.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.headers["x-shortcut-secret"] !== process.env.SHARED_SECRET) {
    return res.status(401).json({ notification: "❌ Unauthorized" });
  }

  const count = await countPendingOutreach();
  const notification =
    count === 0
      ? "✅ Inbox zero — no DMs waiting"
      : `📬 ${count} DM${count === 1 ? "" : "s"} ready to send — check your network board`;

  return res.status(200).json({ notification });
}
