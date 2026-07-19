# screenshot-agent

Screenshot → AI intent extraction → the right Todoist project, automatically. An executive assistant for your camera roll.

## Architecture

```
iPhone screenshot
      │  (iOS Shortcuts automation — 4 dumb actions)
      ▼
POST /api/process          ← one Vercel serverless function
      │
      ├─ lib/pipeline.ts   source-agnostic orchestrator
      ├─ lib/claude.ts     Haiku 4.5 vision classification (retry ×2)
      ├─ lib/prompt.ts     the classifier prompt + few-shot corrections
      └─ lib/todoist.ts    fuzzy dedup + task creation + confidence labels
      │
      ▼
Todoist project (network / build / apply / content / tech tools)
      │
      ▼
Push notification: "✅ network: Reach out to Bao Tran"
```

**Why a backend at all?** Keys stay server-side, retries/dedup/logging become possible, the fragile Shortcuts JSON-parsing disappears, and future sources (Gmail, PDFs, bookmarks) become ~20-line adapters calling the same `processInput()` — they can't run iOS Shortcuts, so the intelligence can't live in the phone.

## Setup (~20 minutes)

### 1. Get credentials
- **Anthropic key**: console.anthropic.com → API Keys (separate billing from Claude Pro; expect $3–5/mo at ~50 screenshots/day on Haiku)
- **Todoist token**: Todoist → Settings → Integrations → Developer
- **Section IDs** (not project IDs — your 5 boards are sections inside one project):
  ```bash
  curl -H "Authorization: Bearer $TOKEN" "https://api.todoist.com/api/v1/projects"
  # note your project's id, then:
  curl -H "Authorization: Bearer $TOKEN" "https://api.todoist.com/api/v1/sections?project_id=<id>"
  # note the id for each of network/build/apply/content/tech tools
  ```
  (Todoist retired REST API v2 in favor of the unified `api/v1` — this code already targets the current endpoint.)
- **Shared secret**: `openssl rand -hex 32`

### 2. Deploy
```bash
npm i -g vercel
cd screenshot-agent
vercel                      # link/create project
# Add all 4 env vars in the Vercel dashboard (Settings → Environment Variables)
vercel --prod
```
Note your production URL: `https://screenshot-agent.vercel.app`
api endpoint: `https://screenshot-agent.vercel.app/api/process`

### 3. Build the iOS Shortcut (4 actions)

Shortcuts app → **Automation** tab → **+** → **Screenshot** trigger → **Run Immediately** (toggle off "Ask Before Running") → New Blank Automation:

| # | Action | Configuration |
|---|--------|--------------|
| 1 | **Base64 Encode** | Input: Shortcut Input (the screenshot) |
| 2 | **Get Contents of URL** | URL: your `/api/process` endpoint · Method: POST · Headers: `x-shortcut-secret: <SHARED_SECRET>` · Request Body: JSON → key `image_base64` = Base64 Encoded (variable from step 1), key `media_type` = `image/png` |
| 3 | **Get Dictionary Value** | Get value for `notification` in Contents of URL |
| 4 | **Show Notification** | Body: Dictionary Value (from step 3) |

That's the whole client. Every future behavior change happens server-side; you never edit the Shortcut again.

### 4. Test
Take a screenshot of any LinkedIn profile. Within ~5 seconds you should get "✅ network: Reach out to …" and see the task in your network project.

## Behaviors

- **0–3 tasks per screenshot** — a DM listing three repos creates three tasks; junk creates zero
- **Skip with reason** — engagement bait ("comment X for the link"), completed actions, ads, and informational posts are skipped; the notification tells you why, so nothing vanishes silently
- **Confidence flagging** — tasks under 0.7 confidence still auto-file to their project but carry a `@review` label and ⚠️ in the notification (no inbox, no dragging — delete a bad one in two taps)
- **Fuzzy dedup** — ≥70% significant-word overlap with an existing active task in the same section → skipped as duplicate (best-effort: dedup failure never blocks creation)
- **Retries** — Claude calls retry ×2 with backoff on 429/5xx; on final failure the notification says so and your screenshot is still in Photos

## Improving the classifier

When it misfiles something, open `lib/prompt.ts` and add the case to `FEW_SHOT_EXAMPLES` with the correct output, then `vercel --prod`. Two minutes, permanent fix. This is the v1 "learning from corrections" — a real feedback loop (auto-observing your task edits) is v2.

## Extending to new sources (the point of the architecture)

`lib/pipeline.ts` takes a `PipelineInput` with a `source` tag. To add Gmail:
1. New file `api/email-webhook.ts` (~20 lines): receive the email, call `processInput({ source: "email", text: ... })`
2. Add a text branch to the pipeline (classify text instead of image — same prompt, text content block)
Nothing else changes. Same pattern for bookmarks, PDFs, voice notes, business cards.

## Security notes

- API keys exist only as Vercel env vars — never in the Shortcut, never in git (`.env` is gitignored; use `.env.example` as the template)
- The endpoint rejects requests without your shared secret, so it can't be abused if the URL leaks
- Rotate the secret by changing one env var + one Shortcut field

## Cost

Haiku 4.5 at ~1.5K input tokens (image + prompt) + ~150 output per screenshot ≈ **$0.003/screenshot**. 50/day ≈ $4.50/mo. Vercel Hobby tier: free. Todoist API: free.

## Costs you're NOT paying

- No $99 Apple Developer fee (no App Store app needed)
- No server maintenance (serverless)
- No manual sorting time (the whole point)
