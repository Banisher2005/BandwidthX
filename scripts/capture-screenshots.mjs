import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}`;

const PAGES = [
  { id: 'network', buttonLabel: 'Network' },
  { id: 'applications', buttonLabel: 'Applications' },
  { id: 'services', buttonLabel: 'Windows Services' },
  { id: 'exclusive', buttonLabel: 'Exclusive Mode' },
  { id: 'settings', buttonLabel: 'Settings' },
];

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

async function launchBrowser() {
  for (const channel of ['msedge', undefined]) {
    try {
      return await chromium.launch({
        ...(channel ? { channel } : {}),
        headless: true,
      });
    } catch {
      // Try next browser option
    }
  }
  throw new Error('Could not launch Edge or Chromium via Playwright');
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const viteCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const server = spawn(viteCmd, ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });

  let browser;
  try {
    await waitForServer(URL);
    browser = await launchBrowser();

    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width: 1360, height: 860 },
        colorScheme: theme,
        deviceScaleFactor: 1,
      });

      const page = await context.newPage();

      // Freeze wall clock slightly & wait briefly for deterministic initial ticks on chart
      await page.goto(URL, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2200);

      for (const p of PAGES) {
        const navBtn = page.locator('aside[aria-label="Primary Navigation"] button', {
          hasText: p.buttonLabel,
        });
        await navBtn.click();
        await page.waitForTimeout(450);

        const outPath = path.join(OUT_DIR, `${p.id}-${theme}.png`);
        await page.screenshot({ path: outPath });
        console.log(`Captured ${path.relative(ROOT, outPath)}`);
      }

      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
