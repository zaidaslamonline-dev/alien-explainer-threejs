import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const W = 1080;
const H = 1920;
const FPS = 30;
const DURATION = 49.14;
const TOTAL_FRAMES = Math.round(DURATION * FPS); // 1474
const ROOT = process.cwd();
const AUDIO_PATH = path.join(ROOT, 'mix_audio.wav');
const OUT_MP4 = path.join(ROOT, 'alien_explainer_threejs.mp4');

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = req.url === '/' ? '/index.html' : req.url;
      const fp = path.join(ROOT, urlPath);
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp);
        const types = { '.html': 'text/html', '.js': 'application/javascript', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
        res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
        fs.createReadStream(fp).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Serving scene at ${url}`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  });

  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[PAGE ERROR]', msg.text());
  });
  page.on('pageerror', (err) => console.log('[UNCAUGHT]', err.message));

  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });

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
      .vo-caption { font-size: 30px !important; padding: 18px 30px !important; }
    `,
  });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(400);

  const hasAudio = fs.existsSync(AUDIO_PATH);
  const ffArgs = [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', String(FPS),
    '-i', '-',
  ];
  if (hasAudio) ffArgs.push('-i', AUDIO_PATH);
  ffArgs.push(
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '19',
    '-pix_fmt', 'yuv420p',
  );
  if (hasAudio) ffArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
  ffArgs.push('-movflags', '+faststart', OUT_MP4);

  const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });

  const stage = page.locator('.stage-wrap');
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const t = f / FPS;
    await page.evaluate((sec) => {
      if (window.__renderAt) {
        window.__renderAt(sec);
      } else {
        const scrub = document.getElementById('scrub');
        scrub.value = String(sec);
        scrub.dispatchEvent(new Event('input'));
      }
    }, t);

    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const buf = await stage.screenshot({ type: 'jpeg', quality: 92 });
    const ok = ff.stdin.write(buf);
    if (!ok) await new Promise((r) => ff.stdin.once('drain', r));

    if (f % 60 === 0) console.log(`Rendered frame ${f}/${TOTAL_FRAMES} (${t.toFixed(1)}s)`);
  }

  ff.stdin.end();
  await new Promise((res, rej) => ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}`)))));
  await browser.close();
  server.close();
  console.log(`SUCCESS! Saved ${OUT_MP4}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});