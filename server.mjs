import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { handleImageRoute, readImageModels } from './image-edit.mjs';
import { createLocalOutputHandler } from './local-output.mjs';
import { createLocalLog, handleClientLog } from './local-log.mjs';

const contentTypes = { html: 'text/html', css: 'text/css', js: 'text/javascript', png: 'image/png', ico: 'image/x-icon' };
const frontend = new URL('./frontend-1.1.150/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', frontend), 'utf8'));
const directClientData = JSON.parse(await readFile(new URL('./direct-client-data.json', import.meta.url), 'utf8'));
const packagedPaths = new Set(Object.keys(manifest.files).map(file => '/' + file));
const localPaths = new Set(['/fixtures.js', '/offline.css', '/vendor/xlsx.full.min.js']);
const port = Number(process.env.SHENGTU_DEMO_PORT || 18768);
const url = 'http://127.0.0.1:' + port;
const serverRevision = createHash('sha256')
  .update(await readFile(new URL('./image-edit.mjs', import.meta.url)))
  .update(await readFile(new URL('./local-output.mjs', import.meta.url)))
  .update(await readFile(new URL('./local-log.mjs', import.meta.url)))
  .update(await readFile(new URL('./server.mjs', import.meta.url)))
  .digest('hex');
const localLog = createLocalLog();
const handleLocalOutput = createLocalOutputHandler({ writeLog: localLog.write });

function withOfflineBridge(html) {
  const setup = `
    <link rel="stylesheet" href="/offline.css">
    <script src="/model-catalog.js"></script>
    <script src="/vendor/xlsx.full.min.js"></script>
    <script src="/fixtures.js"></script>
  `;
  const controls = `
    <aside id="offline-indicator">1.1.150 · 离线演示</aside>
    <input id="demo-folder" type="file" webkitdirectory multiple hidden>
    <input id="demo-media" type="file" hidden>
  `;
  return html.replace('</head>', setup + '</head>').replace('</body>', controls + '</body>');
}

function openWindow() {
  if (!process.argv.includes('--open') || process.platform !== 'win32') return;
  const browsers = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ];
  const browser = browsers.find(existsSync);
  const fallback = () => launch('rundll32.exe', ['url.dll,FileProtocolHandler', url], error => {
    console.error('Could not open the window: ' + error.message + '. Open ' + url + ' manually.');
    process.exitCode = 1;
  });
  const profile = join(process.env.LOCALAPPDATA || tmpdir(), 'ShengTuOfflineDemo', 'Browser');
  if (browser) launch(browser, ['--user-data-dir=' + profile, '--no-first-run', '--disable-sync', '--app=' + url], fallback);
  else fallback();
}

function launch(program, args, onError) {
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  child.once('error', onError);
  child.unref();
}

async function readModelCatalog() {
  let data;
  try {
    const location = process.env.SHENGTU_DEMO_MODEL_CATALOG || new URL('./model-catalog.json', import.meta.url);
    data = JSON.parse((await readFile(location, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    return error.code === 'ENOENT' ? null : { error: '模型清单读取失败，请检查 JSON 格式。' };
  }
  const rows = Array.isArray(data) ? data : data?.shu_ju;
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.mo_xing_id !== 'string' ||
      !row.mo_xing_id.trim() || (row.ming_cheng !== undefined && typeof row.ming_cheng !== 'string'))) {
    return { error: '模型清单格式不符。请使用原版模型列表的 JSON。' };
  }
  const models = rows.map(({ mo_xing_id, ming_cheng }) => ({ mo_xing_id, ming_cheng }));
  const defaultModel = typeof data?.kehuduan_mo_xing === 'string' ? data.kehuduan_mo_xing : '';
  return { models, defaultModel };
}

async function readVideoModelCatalog() {
  try {
    const file = process.env.SHENGTU_DEMO_VIDEO_CATALOG || new URL('./video-model-catalog.json', import.meta.url);
    const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    const models = Array.isArray(data) ? data : (data?.shu_ju || data)?.lie_biao;
    if (!Array.isArray(models) || models.some(model => !model || typeof model.mo_xing_id !== 'string' ||
        typeof model.ming_cheng !== 'string' || !Array.isArray(model.shi_chang))) {
      return { error: '视频模型清单格式不符。' };
    }
    return { models };
  } catch (error) {
    return error.code === 'ENOENT' ? null : { error: '视频模型清单读取失败。' };
  }
}

async function readPromptCatalog() {
  try {
    const file = process.env.SHENGTU_DEMO_PROMPT_CATALOG || new URL('./prompt-catalog.json', import.meta.url);
    const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    const rows = Array.isArray(data) ? data : data?.shu_ju;
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' ||
        !row.id.trim() || typeof row.ming_cheng !== 'string')) {
      return { error: '话术清单格式不符，请使用图生图后台话术列表的 JSON。' };
    }
    return { prompts: rows.map(({ id, ming_cheng, jie_shao }) => ({ id, ming_cheng, jie_shao })) };
  } catch (error) {
    return error.code === 'ENOENT' ? null : { error: '话术清单读取失败，请检查 JSON 格式。' };
  }
}

const server = http.createServer(async (request, response) => {
  const pathname = (request.url || '').split('?')[0];
  if (request.method === 'GET' && pathname === '/api/local-health') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ service: 'shengtu-portable', revision: serverRevision }));
    return;
  }
  if (await handleClientLog(request, response, pathname, url, localLog.write)) return;
  if (await handleImageRoute(request, response, pathname, url, localLog)) return;
  if (await handleLocalOutput(request, response, pathname, url)) return;
  if (request.method === 'GET' && pathname === '/model-catalog.js') {
    const [catalog, videoCatalog, promptCatalog] = await Promise.all([readModelCatalog(), readVideoModelCatalog(), readPromptCatalog()]);
    const imageEdit = await readImageModels().then(config => ({
      enabled: true,
      defaultModel: config.defaultModel,
      models: config.models.map(({ id, label }) => ({ mo_xing_id: id, ming_cheng: label })),
    })).catch(error => {
      localLog.write('model.config_unavailable');
      return { enabled: false, error: error.message };
    });
    response.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    }).end('window.__offlineModelCatalog = ' + JSON.stringify(catalog) +
      '; window.__localImageEdit = ' + JSON.stringify(imageEdit) +
      '; window.__offlineVideoModelCatalog = ' + JSON.stringify(videoCatalog) +
      '; window.__offlinePromptCatalog = ' + JSON.stringify(promptCatalog) +
      '; window.__offlineDirectClientData = ' + JSON.stringify(directClientData) +
      '; window.__offlineClientVersion = ' + JSON.stringify(manifest.version) + ';');
    return;
  }
  const file = pathname === '/' ? '/index.html' : pathname;
  if (request.method !== 'GET' || (!packagedPaths.has(file) && !localPaths.has(file))) {
    response.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(packagedPaths.has(file) ? new URL('.' + file, frontend) : new URL('.' + file, import.meta.url));
    const type = contentTypes[file.split('.').pop()];
    response.writeHead(200, {
      'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8',
      'X-Shengtu-Demo-Version': manifest.version,
      'X-Shengtu-Server-Revision': serverRevision,
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    }).end(type === 'text/html' ? withOfflineBridge(data.toString('utf8')) : data);
  } catch {
    response.writeHead(404).end();
  }
});

server.on('error', async error => {
  if (error.code === 'EADDRINUSE' && process.argv.includes('--open')) {
    try {
      const page = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (page.ok && page.headers.get('X-Shengtu-Demo-Version') === manifest.version &&
          (await page.text()).includes('id="offline-indicator"')) {
        if (page.headers.get('X-Shengtu-Server-Revision') !== serverRevision) {
          console.error('检测到旧版便携服务仍在运行。关闭上次启动的命令窗口，再双击 Open-Demo.cmd。');
          process.exitCode = 1;
          return;
        }
        console.log('Opening the running demo: ' + url);
        openWindow();
        return;
      }
    } catch {
      // Do not open a different application that happens to use this port.
    }
  }
  console.error('The demo could not start at ' + url + ': ' + error.message);
  await localLog.write('server.error', { reason: error.code, port });
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  localLog.start();
  localLog.write('server.started', { port });
  console.log('Offline renderer demo: ' + url);
  openWindow();
});
