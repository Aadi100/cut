// Finds a Chrome or Edge on this computer and opens it with puppeteer-core (a dev-only dependency).
// Tests that need a real browser (layout) call launch(); they skip when there is none.
import { existsSync } from 'node:fs';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export const browserPath = () => CANDIDATES.find((p) => existsSync(p)) || null;

export async function launch() {
  const exe = browserPath();
  if (!exe) return null;
  let puppeteer;
  try { puppeteer = (await import('puppeteer-core')).default; } catch { return null; }
  return puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
}
