import http from 'http';
import fs from 'fs';
import path from 'path';
import https from 'https';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const W = 1080;
const H = 1920;
const FPS = 30;
const DURATION = 49.14;
const TOTAL_FRAMES = Math.round(DURATION * FPS);
const ROOT = process.cwd();
const ASSETS_DIR = path.join(ROOT, 'assets');
const AUDIO_PATH = path.join(ROOT, 'mix_audio.wav');
const OUT_MP4 = path.join(ROOT, 'alien_explainer_threejs.mp4');

const ASSETS = [
  ['earth-blue-marble.jpg', 'https://cdn.jsdelivr.net/gh/vasturiano/three-globe@master/example/img/earth-blue-marble.jpg'],
  ['earth-topology.png', 'https://cdn.jsdelivr.net/gh/vasturiano/three-globe@master/example/img/earth-topology.png'],
  ['earth-night.jpg', 'https://cdn.jsdelivr.net/gh/vasturiano/three-globe@master/example/img/earth-night.jpg'],
  ['earth_clouds_1024.png', 'https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/textures/planets/earth_clouds_1024.png'],
  ['tyrannosaurus-rex.glb', 'https://mint.gg/free-3d-models/download/tyrannosaurus-rex.glb'],
  ['orange-tabby-cat.glb', 'https://mint.gg/free-3d-models/download/orange-tabby-cat.glb'],
  ['mug-of-hot-chocolate.glb', 'https://mint.gg/free-3d-models/download/mug-of-hot-chocolate.glb'],
  ['space-battleship.glb', 'https://mint.gg/free-3d-models/download/space-battleship.glb'],
  ['alien-spaceship.glb', 'https://mint.gg/free-3d-models/download/alien-spaceship.glb'],
];

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        return resolve(downloadFile(res.headers.location, dest));
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => { out.close(); resolve(); });
    });
    req.on('error', reject);
  });
}

async function ensureAssets() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  for (const [name, url] of ASSETS) {
    const dest = path.join(ASSETS_DIR, name);
    if (!fs.existsSync(dest) || fs.statSync(dest).size < 1024) {
      console.log(`Downloading ${name}...`);
      await downloadFile(url, dest);
      console.log(`  OK (${(fs.statSync(dest).size / 1024 / 1024).toFixed(2)} MB)`);
    }
  }
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const urlPath = cleanUrl === '/' ? '/index.html' : cleanUrl;
      const fp = path.join(ROOT, urlPath);
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp).toLowerCase();
        const types = {
          '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript',
          '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
          '.glb': 'model/gltf-binary', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
        };
        res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
        fs.createReadStream(fp).pipe(res);
      } else {
        res.writeHead(404); res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  await ensureAssets();
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Serving V4 scene at ${url}`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    ],
  });

  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (msg) => console.log(`[PAGE ${msg.type()}]`, msg.text()));
  page.on('pageerror', (err) => console.log('[UNCAUGHT]', err.message));

  await page.goto(url, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => window.__assetsReady === true, { timeout: 120000 });
  console.log('All GLB models & NASA textures ready!');

  await page.evaluate(() => {
    const btn = document.getElementById('playBtn');
    if (btn && btn.textContent.trim() === 'Pause') btn.click();
  });

  await page.addStyleTag({
    content: `
      html, body, .app { padding: 0 !important; margin: 0 !important; width: 1080px !important; height: 1920px !important; overflow: hidden !important; background: #02040a !important; }
      .controls, .tc-badge { display: none !important; }
      .stage-wrap { width: 1080px !important; height: 1920px !important; max-width: none !important; border-radius: 0 !important; box-shadow: none !important; }
      .tag-pill { font-size: 28px !important; padding: 16px 36px !important; border-width: 3px !important; }
      .tag-dot { width: 16px !important; height: 16px !important; }
      .vo-caption { font-size: 54px !important; line-height: 1.18 !important; padding: 0 44px !important; bottom: 8.5% !important; }
      .vo-caption .word { padding: 4px 10px !important; border-radius: 12px !important; }
    `,
  });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(400);

  const hasAudio = fs.existsSync(AUDIO_PATH);
  const ffArgs = ['-y', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(FPS), '-i', '-'];
  if (hasAudio) ffArgs.push('-i', AUDIO_PATH);
  ffArgs.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p');
  if (hasAudio) ffArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
  ffArgs.push('-movflags', '+faststart', OUT_MP4);

  const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
  const stage = page.locator('.stage-wrap');
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const t = f / FPS;
    await page.evaluate((sec) => window.__renderAt(sec), t);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const buf = await stage.screenshot({ type: 'jpeg', quality: 92 });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (f % 60 === 0) console.log(`Rendered frame ${f}/${TOTAL_FRAMES} (${t.toFixed(1)}s)`);
  }

  ff.stdin.end();
  await new Promise((res, rej) => ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}`)))));
  await browser.close();
  server.closeAllConnections?.();
  server.close();
  console.log(`SUCCESS! Saved ${OUT_MP4}`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
