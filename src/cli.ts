#!/usr/bin/env ts-node

/**
 * Glimpsy - Visual verification CLI for AI agents
 *
 * Captures screencast frames from Chrome via DevTools and processes them
 * with a visual model (Gemini) to generate verification reports.
 */
import { Command } from 'commander';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

/** Utility type so TypeScript knows the async function constructor */
type AsyncFunctionCtor = new (...args: string[]) => (...fnArgs: unknown[]) => Promise<unknown>;

const DEFAULT_PORT = 9222;
const DEFAULT_DURATION_MS = 5000;
const DEFAULT_INTERVAL_MS = 250;
const ANCHOR_DELAY_MS = 100;

function browserURL(port: number): string {
  return `http://localhost:${port}`;
}

async function connectBrowser(port: number) {
  return puppeteer.connect({ browserURL: browserURL(port), defaultViewport: null });
}

async function getActivePage(port: number) {
  const browser = await connectBrowser(port);
  const pages = await browser.pages();
  const page = pages.at(-1);
  if (!page) {
    await browser.disconnect();
    throw new Error('No active tab found');
  }
  return { browser, page };
}

function sleep(durationMs: number) {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

/**
 * Convert frame_interval_ms to DevTools everyNthFrame parameter.
 * Assumes ~60fps base rate from the browser.
 */
function intervalToEveryNthFrame(intervalMs: number): number {
  const baseFrameMs = 1000 / 60; // ~16.67ms per frame at 60fps
  return Math.max(1, Math.round(intervalMs / baseFrameMs));
}

// Types matching glimpsy.md spec
interface AnchorResponse {
  executed: boolean;
  fired_at?: string;
  result?: unknown;
  error?: string;
}

interface Frame {
  index: number;
  timestamp: string;
  path: string;
}

interface ModelReport {
  start_overview: string;
  finish_overview: string;
  changes: string[];
  matched_criteria: string[];
  unmet_criteria: string[];
  confidence: number;
}

interface GlimpsyOutput {
  triggered_at: string;
  duration_ms: number;
  frame_interval_ms: number;
  anchor_response?: AnchorResponse;
  frames: Frame[];
  model_report?: ModelReport;
  error?: string;
}

const program = new Command();
program
  .name('glimpsy')
  .description('Visual verification CLI for AI agents.')
  .version('0.1.0')
  .option('--port <number>', 'DevTools port', (v) => Number.parseInt(v, 10), DEFAULT_PORT)
  .option('--duration <ms>', 'Capture duration in milliseconds', (v) => Number.parseInt(v, 10), DEFAULT_DURATION_MS)
  .option('--interval <ms>', 'Time between frames in milliseconds', (v) => Number.parseInt(v, 10), DEFAULT_INTERVAL_MS)
  .option('--format <type>', 'Image format: png or jpeg', 'png')
  .option('--quality <number>', 'JPEG quality 0-100', (v) => Number.parseInt(v, 10), 80)
  .option('--dir <path>', 'Output directory for frames', os.tmpdir())
  .option('--anchor <js>', 'Inline JS to execute 100ms after capture starts')
  .option('--anchor-file <path>', 'Path to JS file to execute')
  .option('--task <text>', 'What task/behavior is being verified')
  .option('--baseline <text>', 'Expected state before anchor fires')
  .option('--expected <text>', 'Expected outcome after anchor fires')
  .option('--provider <name>', 'Model provider for processing', 'gemini')
  .option('--model <name>', 'Gemini model to use', 'gemini-2.5-flash')
  .option('--skip-model', 'Skip model processing; capture frames only', false)
  .option('--json', 'Output structured JSON instead of human-readable text', false)
  .option('--retain', 'Keep frame artifacts after model_report is returned', false)
  .option('--log-level <level>', 'Logging verbosity: debug|info|warn|error', 'info')
  .option('--config <path>', 'Path to glimpsy.config file')
  .action(async (options) => {
    const {
      port,
      duration,
      interval,
      format,
      quality,
      dir,
      anchor,
      anchorFile,
      task,
      baseline,
      expected,
      provider,
      model,
      skipModel,
      json,
      retain,
      logLevel,
    } = options as {
      port: number;
      duration: number;
      interval: number;
      format: string;
      quality: number;
      dir: string;
      anchor?: string;
      anchorFile?: string;
      task?: string;
      baseline?: string;
      expected?: string;
      provider: string;
      model: string;
      skipModel: boolean;
      json: boolean;
      retain: boolean;
      logLevel: string;
    };

    // Validate mutually exclusive options
    if (anchor && anchorFile) {
      console.error('Provide either --anchor or --anchor-file, not both.');
      process.exit(1);
    }

    const triggeredAt = new Date().toISOString();
    const frames: Frame[] = [];
    let anchorResponse: AnchorResponse | undefined;

    // Load anchor script if file provided
    let anchorScript: string | undefined;
    if (anchorFile) {
      anchorScript = await fs.readFile(path.resolve(anchorFile), 'utf8');
    } else if (anchor) {
      anchorScript = anchor;
    }

    // Generate unique run directory
    const runId = `glimpsy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const outputDir = path.join(path.resolve(dir), runId);
    await fs.mkdir(outputDir, { recursive: true });

    // Connect to browser
    const { browser, page } = await getActivePage(port);
    const client = await page.target().createCDPSession();

    let frameCount = 0;
    let shouldStop = false;
    const everyNthFrame = intervalToEveryNthFrame(interval);

    // Frame capture handler
    client.on('Page.screencastFrame', async (payload) => {
      try {
        const timestamp = new Date().toISOString();
        const index = frameCount;
        const extension = format.toLowerCase() === 'jpeg' ? 'jpg' : 'png';
        const filePath = path.join(outputDir, `frame-${String(index).padStart(6, '0')}.${extension}`);

        if (!shouldStop) {
          await fs.writeFile(filePath, Buffer.from(payload.data, 'base64'));
          frames.push({ index, timestamp, path: filePath });
          frameCount += 1;

          if (logLevel === 'debug') {
            console.error(`[debug] Frame ${index} captured at ${timestamp}`);
          }
        }

        await client.send('Page.screencastFrameAck', { sessionId: payload.sessionId });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[error] Frame capture error: ${message}`);
        shouldStop = true;
      }
    });

    try {
      // Start screencast
      await client.send('Page.enable');
      try {
        await client.send('Page.bringToFront');
      } catch {
        // Some targets may not support bringToFront; ignore.
      }

      if (logLevel === 'info' || logLevel === 'debug') {
        console.error(`[info] Starting capture: duration=${duration}ms, interval=${interval}ms (everyNthFrame=${everyNthFrame})`);
      }

      await client.send('Page.startScreencast', {
        format: format.toLowerCase() === 'jpeg' ? 'jpeg' : 'png',
        quality: format.toLowerCase() === 'jpeg' ? quality : undefined,
        everyNthFrame,
      });

      const stopAt = Date.now() + duration;

      // Execute anchor after 100ms delay
      if (anchorScript) {
        await sleep(ANCHOR_DELAY_MS);
        const firedAt = new Date().toISOString();

        try {
          const result = await page.evaluate((body) => {
            const ASYNC_FN = Object.getPrototypeOf(async () => {}).constructor as AsyncFunctionCtor;
            const fn = new ASYNC_FN(body);
            return fn();
          }, anchorScript);

          anchorResponse = {
            executed: true,
            fired_at: firedAt,
            result: result ?? null,
            error: undefined,
          };

          if (logLevel === 'debug') {
            console.error(`[debug] Anchor executed at ${firedAt}`);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          anchorResponse = {
            executed: true,
            fired_at: firedAt,
            result: undefined,
            error: message,
          };

          if (logLevel === 'warn' || logLevel === 'info' || logLevel === 'debug') {
            console.error(`[warn] Anchor error: ${message}`);
          }
        }
      }

      // Wait for duration to elapse
      while (!shouldStop && Date.now() < stopAt) {
        await sleep(50);
      }

      // Stop screencast
      await client.send('Page.stopScreencast');
      await sleep(100); // Allow final frames to flush

      if (logLevel === 'info' || logLevel === 'debug') {
        console.error(`[info] Captured ${frames.length} frames`);
      }
    } finally {
      try {
        await client.detach();
      } catch {
        // ignore detach failures
      }
      await browser.disconnect();
    }

    // Build output
    const output: GlimpsyOutput = {
      triggered_at: triggeredAt,
      duration_ms: duration,
      frame_interval_ms: interval,
      frames,
    };

    if (anchorResponse) {
      output.anchor_response = anchorResponse;
    }

    // Model processing
    if (!skipModel) {
      // TODO: Implement model processing with @google/genai
      // For now, return a placeholder
      if (logLevel === 'info' || logLevel === 'debug') {
        console.error(`[info] Model processing with ${provider}/${model} (not yet implemented)`);
      }

      output.model_report = {
        start_overview: '(model processing not yet implemented)',
        finish_overview: '(model processing not yet implemented)',
        changes: [],
        matched_criteria: [],
        unmet_criteria: [],
        confidence: 0,
      };
    }

    // Output results
    if (json) {
      console.log(JSON.stringify(output, null, 2));
    } else if (skipModel) {
      console.log(`Captured ${frames.length} frames over ${duration}ms`);
      console.log(`Frames saved to: ${outputDir}`);
    } else if (output.model_report) {
      console.log(`Start: ${output.model_report.start_overview}`);
      console.log(`Finish: ${output.model_report.finish_overview}`);
      console.log('');
      if (output.model_report.changes.length > 0) {
        console.log('Changes:');
        output.model_report.changes.forEach((change) => {
          console.log(`  - ${change}`);
        });
        console.log('');
      }
      if (output.model_report.matched_criteria.length > 0) {
        console.log(`Matched: ${output.model_report.matched_criteria.join(', ')}`);
      }
      if (output.model_report.unmet_criteria.length > 0) {
        console.log(`Unmet: ${output.model_report.unmet_criteria.join(', ')}`);
      } else {
        console.log('Unmet: (none)');
      }
      console.log(`Confidence: ${Math.round(output.model_report.confidence * 100)}%`);
    }

    // Cleanup frames if not retaining
    if (!retain && !skipModel) {
      try {
        await fs.rm(outputDir, { recursive: true });
        if (logLevel === 'debug') {
          console.error(`[debug] Cleaned up ${outputDir}`);
        }
      } catch {
        // ignore cleanup failures
      }
    }
  });

program.parseAsync(process.argv);
