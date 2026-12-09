import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const require = createRequire(import.meta.url);
function loadPlaywright() {
  const candidates = [
    "@playwright/test",
    path.join(repoRoot, "apps/desktop/node_modules/@playwright/test"),
    path.join(repoRoot, "node_modules/@playwright/test"),
  ];
  for (const id of candidates) {
    try {
      return require(id);
    } catch {
      // try next candidate
    }
  }
  throw new Error("Could not resolve @playwright/test; run pnpm install first.");
}

const { chromium } = loadPlaywright();

const masterSvgPath = path.join(repoRoot, "assets/brand/icon-master.svg");
const smallSvgPath = path.join(repoRoot, "assets/brand/icon-small.svg");
const tauriDir = path.join(repoRoot, "apps/desktop/src-tauri");
const tauriIconsDir = path.join(tauriDir, "icons");
const appIconPath = path.join(tauriDir, "app-icon.png");
const publicDir = path.join(repoRoot, "apps/desktop/public");

async function renderSvgToBuffer(browser, svgMarkup, width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    const scaledSvg = svgMarkup.replace(
      /<svg\b([^>]*)>/,
      `<svg$1 style="display:block;width:${width}px;height:${height}px;">`,
    );
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">${scaledSvg}</body></html>`,
      { waitUntil: "load" },
    );
    return await page.screenshot({
      omitBackground: true,
      clip: { x: 0, y: 0, width, height },
    });
  } finally {
    await context.close();
  }
}

function buildIcoBuffer(frames) {
  const headerSize = 6;
  const entrySize = 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = headerSize + entrySize * frames.length;
  for (const { size, buffer } of frames) {
    const entry = Buffer.alloc(entrySize);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // color palette count
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...entries, ...frames.map((f) => f.buffer)]);
}

async function main() {
  const masterSvg = fs.readFileSync(masterSvgPath, "utf8");
  const smallSvg = fs.readFileSync(smallSvgPath, "utf8");

  fs.mkdirSync(tauriIconsDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    console.log("Rendering 1024x1024 master app-icon.png...");
    const masterPng = await renderSvgToBuffer(browser, masterSvg, 1024, 1024);
    fs.writeFileSync(appIconPath, masterPng);

    console.log("Generating Tauri desktop bundle icons via `tauri icon`...");
    execFileSync(
      "pnpm",
      ["--filter", "@vastitecture/desktop", "exec", "tauri", "icon", appIconPath, "-o", tauriIconsDir],
      { cwd: repoRoot, stdio: "inherit" },
    );
    fs.rmSync(path.join(tauriIconsDir, "android"), { recursive: true, force: true });
    fs.rmSync(path.join(tauriIconsDir, "ios"), { recursive: true, force: true });

    console.log("Rendering sharp small-scale optical variants (16..64px) & web favicons...");
    const smallSizes = [16, 24, 32, 48, 64];
    const icoFrames = [];
    for (const size of smallSizes) {
      const buf = await renderSvgToBuffer(browser, smallSvg, size, size);
      icoFrames.push({ size, buffer: buf });
      if (size === 32) {
        fs.writeFileSync(path.join(tauriIconsDir, "32x32.png"), buf);
        fs.writeFileSync(path.join(publicDir, "favicon-32x32.png"), buf);
      }
    }
    const png256 = await renderSvgToBuffer(browser, masterSvg, 256, 256);
    icoFrames.push({ size: 256, buffer: png256 });

    fs.writeFileSync(path.join(tauriIconsDir, "icon.ico"), buildIcoBuffer(icoFrames));

    const appleTouch = await renderSvgToBuffer(browser, masterSvg, 180, 180);
    fs.writeFileSync(path.join(publicDir, "apple-touch-icon.png"), appleTouch);
    fs.writeFileSync(path.join(publicDir, "favicon.svg"), smallSvg);

    console.log("All app icons and favicons generated successfully.");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
