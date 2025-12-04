Goal
- Provide low-latency, accurate visual verification so agents can self-validate longer-running tasks without human intervention.

Terminology and Definitions
- task: optional text describing what the agent intends to verify; provided via CLI --task flag.
- baseline: optional text describing the expected state before the anchor fires; provided via CLI --baseline flag.
- expected: optional text describing the expected outcome after the anchor fires; provided via CLI --expected flag.
- anchor: optional JS code or file that Glimpsy executes after capture starts to trigger a state change; fires 100ms after capture begins to ensure at least one pre-anchor frame.
- anchor_response: the result of executing the anchor JS, including whether it succeeded, any return value, and any error.
- capture: the process of collecting screencast frames via DevTools Page.startScreencast for a specified duration at a specified interval.
- frame_interval_ms: time between captured frames in milliseconds; converted internally to DevTools everyNthFrame parameter (assuming ~60fps base rate).
- frame_set: the ordered collection of captured frames (images + metadata) from one Glimpsy invocation.
- model_processing: invocation of a visual model (default: Gemini) over a frame_set to generate a model_report.
- model_report: structured response containing start_overview, finish_overview, changes observed, matched/unmet criteria (if task/expected provided), and confidence.

Requirements
1. Connect to an existing Chrome instance via DevTools protocol on a configurable port (default: 9222); Glimpsy does not launch Chrome.
2. On invocation, immediately start screencast capture for the specified duration at the specified frame interval.
3. If an anchor is provided (--anchor or --anchor-file), execute it 100ms after capture starts to ensure at least one pre-anchor frame is captured.
4. Capture the anchor's return value, success/failure status, and any error as anchor_response.
5. Convert frame_interval_ms to DevTools everyNthFrame parameter internally (e.g., 250ms interval at 60fps base → everyNthFrame=15).
6. Timestamp and index every frame so downstream consumers can reconstruct the sequence.
7. Store frame_set artifacts in a predictable directory layout; use UUIDs or timestamps in paths to avoid collisions across concurrent runs.
8. Run model_processing by default on every invocation; use --skip-model to disable.
9. If --task, --baseline, or --expected are provided, include them in the model prompt to enable criteria matching.
10. Generate a model_report with: start_overview, finish_overview, changes, matched_criteria, unmet_criteria, and confidence.
11. Return structured JSON output when --json is passed; otherwise print human-readable model_report to stdout.
12. Delete frame artifacts after model_report is returned unless --retain is specified.
13. Return structured errors to stderr with actionable messages so callers (AI agents) can understand failures.
14. Support pluggable model_processing providers with Gemini as the default; allow alternatives via --provider flag.
15. Log to stderr at configurable levels (--log-level); do not persist logs to files by default.

CLI Interface

```
glimpsy [OPTIONS]
```

Default Behavior (no arguments):
- Connect to Chrome DevTools on port 9222
- Capture for 5000ms at 250ms frame interval
- Run model processing (Gemini)
- Print human-readable model_report to stdout
- Delete frame artifacts after completion

Options:

Connection
  --port <number>         DevTools port (default: 9222)

Capture
  --duration <ms>         Capture duration in milliseconds (default: 5000)
  --interval <ms>         Time between frames in milliseconds (default: 250)
  --format <png|jpeg>     Image format (default: png)
  --quality <0-100>       JPEG quality; ignored for png (default: 80)
  --dir <path>            Output directory for frames (default: OS temp dir)

Anchor (optional)
  --anchor <js>           Inline JS to execute 100ms after capture starts
  --anchor-file <path>    Path to JS file to execute (mutually exclusive with --anchor)

Verification (optional; enriches model processing)
  --task <text>           What task/behavior is being verified
  --baseline <text>       Expected state before anchor fires
  --expected <text>       Expected outcome after anchor fires

Model
  --provider <name>       Model provider for processing (default: gemini)
  --model <name>          Gemini model to use (default: gemini-2.5-flash)
  --skip-model            Skip model processing; capture frames only

Output
  --json                  Output structured JSON instead of human-readable text
  --retain                Keep frame artifacts after model_report is returned
  --log-level <level>     Logging verbosity: debug|info|warn|error (default: info)

Configuration
  --config <path>         Path to glimpsy.config file (default: ./glimpsy.config)

CLI Examples

```bash
# Simplest: capture 5s, process with model, print report
glimpsy

# Custom duration and port
glimpsy --duration 10000 --port 9333

# Capture with anchor to trigger state change
glimpsy --anchor "document.querySelector('#submit').click()"

# Full verification flow
glimpsy \
  --duration 3000 \
  --anchor "document.querySelector('form').submit()" \
  --task "Verify login flow" \
  --baseline "Login form with email/password fields visible" \
  --expected "Dashboard with welcome message and user avatar"

# Capture only, no model processing, retain frames
glimpsy --duration 2000 --skip-model --retain --dir ./captures

# JSON output for programmatic consumption
glimpsy --json --anchor "window.scrollTo(0, 1000)"
```

Output Structure

JSON Output (--json):
```json
{
  "triggered_at": "2024-01-15T10:30:00.000Z",
  "duration_ms": 5000,
  "frame_interval_ms": 250,
  "anchor_response": {
    "executed": true,
    "fired_at": "2024-01-15T10:30:00.100Z",
    "result": null,
    "error": null
  },
  "frames": [
    { "index": 0, "timestamp": "2024-01-15T10:30:00.000Z", "path": "/tmp/glimpsy-abc123/frame-000000.png" },
    { "index": 1, "timestamp": "2024-01-15T10:30:00.250Z", "path": "/tmp/glimpsy-abc123/frame-000001.png" }
  ],
  "model_report": {
    "start_overview": "A login form with email and password input fields. Submit button is enabled. No error messages visible.",
    "finish_overview": "A dashboard view displaying a welcome message, user avatar in top-right corner, and navigation sidebar.",
    "changes": [
      "Form submitted",
      "Page navigated from /login to /dashboard",
      "User avatar loaded",
      "Welcome message appeared"
    ],
    "matched_criteria": [
      "Dashboard with welcome message and user avatar"
    ],
    "unmet_criteria": [],
    "confidence": 0.92
  }
}
```

Human-Readable Output (default):
```
Start: A login form with email and password input fields. Submit button is enabled.
Finish: A dashboard view displaying a welcome message, user avatar in top-right corner.

Changes:
  - Form submitted
  - Page navigated from /login to /dashboard
  - User avatar loaded
  - Welcome message appeared

Matched: Dashboard with welcome message and user avatar
Unmet: (none)
Confidence: 92%
```

When --skip-model is used:
```
Captured 20 frames over 5000ms
Frames saved to: /tmp/glimpsy-abc123/
```

Execution Flow
1. Parse CLI arguments; merge with glimpsy.config defaults (CLI wins on conflicts).
2. Connect to Chrome DevTools on specified port.
3. Generate unique run directory (UUID or timestamp) under output_dir.
4. Start Page.startScreencast with computed everyNthFrame (from frame_interval_ms).
5. Record triggered_at timestamp.
6. If anchor provided, wait 100ms then execute anchor JS; capture anchor_response.
7. Continue capturing frames until duration_ms elapses.
8. Stop screencast; persist all frames with index and timestamp metadata.
9. If --skip-model not set, invoke model_processing with frames and any task/baseline/expected context.
10. Generate model_report (or skip if --skip-model).
11. Output results: JSON to stdout if --json, else human-readable model_report.
12. If --retain not set, delete frame artifacts.
13. Exit with 0 on success, non-zero on error.

Scope
- Single-browser, single-tenant capture flows driven via DevTools.
- CLI-first interface callable by agent runtimes.
- Screencast capture with configurable frame_interval_ms and duration.
- Model processing enabled by default with optional verification context.
- Connects to existing Chrome; does not manage browser lifecycle.

Not in Scope
- Launching or managing Chrome processes (caller responsibility).
- Pre-navigation or app setup before capture (caller responsibility).
- Multi-browser orchestration or cross-device capture.
- Long-term storage/archival or PII scrubbing.
- Audio capture or network traffic recording.
- Training or fine-tuning of visual models.

Specific Types

anchor_response:
```typescript
{
  executed: boolean;      // true if anchor was provided and attempted
  fired_at?: string;      // ISO timestamp when anchor executed
  result?: unknown;       // return value from anchor JS (if any)
  error?: string;         // error message if anchor failed
}
```

frame:
```typescript
{
  index: number;          // 0-based frame index
  timestamp: string;      // ISO timestamp when frame was captured
  path: string;           // absolute path to frame image file
}
```

model_report:
```typescript
{
  start_overview: string;           // description of early frames
  finish_overview: string;          // description of later frames
  changes: string[];                // list of observed changes
  matched_criteria: string[];       // which expected outcomes were observed
  unmet_criteria: string[];         // which expected outcomes were NOT observed
  confidence: number;               // 0-1 confidence score
}
```

glimpsy_output (full JSON response):
```typescript
{
  triggered_at: string;             // ISO timestamp when glimpsy started
  duration_ms: number;              // actual capture duration
  frame_interval_ms: number;        // configured interval
  anchor_response?: anchor_response;
  frames: frame[];
  model_report?: model_report;      // absent if --skip-model
  error?: string;                   // present if top-level failure
}
```

Related Systems or Code
- Existing DevTools/Puppeteer helper CLI for screenshots and screencast recording (reference implementation).

Dependencies
- puppeteer-core: DevTools protocol connection and Page.startScreencast.
- @google/genai: Official Google GenAI SDK for Gemini API (default model_processing provider).
- commander: CLI argument parsing.

Codebase Organization
- Prioritize small, well-organized functions and modules.
- Maximum file size: 500 lines. If a file approaches this limit, split into multiple files.
- Group code by responsibility: separate modules for capture, model processing, CLI parsing, types, utilities.
- Prefer pure functions where possible; isolate side effects (I/O, network) to dedicated modules.
- Each module should have a single, clear purpose.
- Use full JSDoc format for all functions, including @param, @returns, @throws, and @example where helpful.

Security (Public Repository):
- This is a public repository. Never commit API keys, secrets, or credentials.
- Use environment variables (e.g., GEMINI_API_KEY) for sensitive configuration.
- Add .env files to .gitignore; provide .env.example with placeholder values.
- Review all commits before pushing to ensure no private data is included.
- Configuration files (glimpsy.config) should document that api_key can be set via environment variable.

Suggested structure:
```
src/
  cli.ts              # Entry point, argument parsing, orchestration
  capture/
    screencast.ts     # DevTools screencast capture logic
    connection.ts     # Browser connection helpers
  model/
    gemini.ts         # Gemini API integration
    prompt.ts         # Prompt construction
    parse.ts          # Response parsing and validation
  types/
    index.ts          # Shared type definitions
  utils/
    sleep.ts          # Utility functions
    config.ts         # Configuration loading
  output/
    json.ts           # JSON output formatting
    human.ts          # Human-readable output formatting
```

Installation Goal
- Primary goal: Users should be able to invoke `glimpsy` as a simple command, not `npx glimpsy` or `node dist/cli.js`.
- Support global installation via `npm install -g glimpsy`.
- Ensure the CLI is properly configured in package.json with `bin` field pointing to the compiled entry point.
- Consider publishing to npm for easy installation.
- Document platform-specific considerations (PATH configuration, permissions) in README.

Configuration

glimpsy.config file (JSON, optional):
```json
{
  "port": 9222,
  "output_dir": "/tmp/glimpsy",
  "retain_outputs": false,
  "model": {
    "provider": "gemini",
    "api_key": "...",
    "model": "gemini-2.5-flash",
    "temperature": 0.2
  },
  "capture": {
    "duration_ms": 5000,
    "frame_interval_ms": 250,
    "format": "png",
    "quality": 80
  },
  "logging": {
    "level": "info",
    "path": null
  }
}
```

Available Gemini models (as of late 2025):
- gemini-2.5-flash (default; fast, cost-effective)
- gemini-2.5-pro (higher quality, slower)
- gemini-2.0-flash (previous generation)

Resolution order: CLI flags > glimpsy.config > built-in defaults.

Model Processing

Image Submission:
- All captured frames are sent to Gemini as inline base64-encoded image data in a single request.
- Images are included as Part objects with mimeType (image/png or image/jpeg) and base64 data.
- Gemini supports up to 3,600 images per request; typical Glimpsy captures (20-40 frames) are well within limits.
- Images are sent in chronological order so the model can reason about the sequence.

```typescript
// Conceptual structure of the API call
const response = await ai.models.generateContent({
  model: 'gemini-2.5-flash',
  contents: [
    { text: systemPrompt },
    { inlineData: { mimeType: 'image/png', data: frame0Base64 } },
    { inlineData: { mimeType: 'image/png', data: frame1Base64 } },
    // ... all frames ...
    { text: userPrompt }
  ]
});
```

Prompt Structure:
The model receives a system prompt explaining its role, all frames as images, and a user prompt with any task/baseline/expected context.

System Prompt (draft):
```
You are a visual verification assistant. You will receive a sequence of screenshots
captured from a web browser over time. Analyze the visual changes across these frames.

Respond with a JSON object containing:
- start_overview: A 1-2 sentence description of what you see in the earliest frames
- finish_overview: A 1-2 sentence description of what you see in the latest frames
- changes: An array of specific changes you observed across the sequence
- matched_criteria: If expected outcomes were provided, list which ones you observed
- unmet_criteria: If expected outcomes were provided, list which ones you did NOT observe
- confidence: A number from 0 to 1 indicating your confidence in the assessment

Be specific and factual. Describe what you actually see, not what you assume.
```

User Prompt (constructed from CLI flags):
```
Analyze these {N} frames captured over {duration_ms}ms.

{If --task provided:}
Task being verified: {task}

{If --baseline provided:}
Expected baseline (before): {baseline}

{If --expected provided:}
Expected outcome (after): {expected}

Provide your analysis as JSON.
```

Response Parsing:
- Parse the model's response as JSON.
- If parsing fails, attempt to extract JSON from markdown code blocks.
- If still malformed, retry once with a clarifying prompt.
- If retry fails, return an error indicating model response was unparseable.

Logging
- Levels: debug (verbose DevTools/model I/O), info (run start/stop, frame counts), warn (frame drops, anchor delays), error (failures).
- Output: stderr by default; optional file sink via config logging.path.
- Structured entries include timestamp and relevant context (frame count, duration, provider).

Open Questions
- Retry semantics: What errors are retryable vs fatal? Should Glimpsy provide backoff guidance?
- Confidence calibration: The model self-reports confidence; we may need to calibrate or validate this over time.

Future Work
- Transition hints: Estimate where in the frame sequence the anchor-triggered change occurred.
- DOM-aware overlays and element-level diffs.
- Auto-deduplication to reduce redundant frames.
- Multi-viewport or mobile emulation captures.
- Policy-driven redaction for sensitive content.
- Adaptive capture that adjusts interval based on detected change rate.
- Background/no-anchor mode where Glimpsy captures without executing any trigger.
