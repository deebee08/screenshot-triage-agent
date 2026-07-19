import type { VercelRequest, VercelResponse } from "@vercel/node";
import { processInput } from "../lib/pipeline";

/**
 * POST /api/process
 * Headers: x-shortcut-secret: <SHARED_SECRET>
 * Body: { "image_base64": "...", "media_type": "image/png" }
 * Returns: { "notification": "✅ network: Reach out to ..." }
 *
 * The Shortcut shows `notification` verbatim — all message composition
 * happens server-side so the Shortcut never needs editing again.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ notification: "❌ Method not allowed" });
  }

  // Auth: shared secret so only your Shortcut can hit this endpoint
  if (req.headers["x-shortcut-secret"] !== process.env.SHARED_SECRET) {
    return res.status(401).json({ notification: "❌ Unauthorized" });
  }

  const { image_base64, media_type } = req.body ?? {};
  if (!image_base64 || typeof image_base64 !== "string") {
    return res.status(400).json({ notification: "❌ Missing image" });
  }

  try {
    const result = await processInput({
      source: "screenshot",
      imageBase64: image_base64,
      mediaType: media_type ?? "image/png",
    });
    return res.status(200).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error(JSON.stringify({ event: "error", msg }));
    // Screenshot is still safe in Photos — tell the user honestly
    return res.status(500).json({
      notification: `❌ Failed (${msg.slice(0, 60)}). Screenshot kept in Photos.`,
    });
  }
}

export const config = {
  api: { bodyParser: { sizeLimit: "8mb" } }, // screenshots as base64 run 1-5MB
};
