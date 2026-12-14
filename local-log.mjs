import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const hourMs = 60 * 60 * 1000;
const retentionMs = 24 * hourMs;
const logName = /^shengtu-(\d{10})-[0-9a-f]{8}\.jsonl$/;
const identifiers = /^(?:LOCAL-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const taskStages = new Set([
  'ti_jiao_kai_shi', 'ti_jiao_wan', 'jie_guo_url', 'xia_zai', 'chong_shi',
  'gai_xia_zai_mu_lu', 'fen_tu', 'jian_mu_lu', 'sheng_cheng_qian_she_zhi',
  'he_ming_zhuang_tai', 'bu_zuo', 'zi_dong_bu_zuo', 'liu_shui_kai_guan',
]);

function safeFields(fields) {
  const safe = {};
  for (const key of ['status', 'upstreamStatus', 'durationMs', 'port', 'count']) {
    if (Number.isSafeInteger(fields[key]) && fields[key] >= 0) safe[key] = fields[key];
  }
  for (const key of ['requestId', 'taskId']) {
    if (typeof fields[key] === 'string' && identifiers.test(fields[key])) safe[key] = fields[key];
  }
  for (const key of ['action', 'stage', 'method', 'model', 'reason']) {
    const value = fields[key];
    if (typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,90}$/i.test(value) &&
        !/^(?:sk-|bearer|api[-_]?key)/i.test(value)) safe[key] = value;
  }
  if (typeof fields.size === 'string' && /^[1-9]\d{0,3}x[1-9]\d{0,3}$/.test(fields.size)) safe.size = fields.size;
  if (typeof fields.result === 'string' && /^[a-f0-9-]{36}\.(?:png|jpeg|webp)$/.test(fields.result)) safe.result = fields.result;
  return safe;
}

export function createLocalLog({
  directory = fileURLToPath(new URL('./log/', import.meta.url)),
  now = Date.now,
} = {}) {
  const session = randomUUID().slice(0, 8);
  let pending = Promise.resolve();
  let cleanupTimer;

  function schedule(operation, required = false) {
    const result = pending.then(operation);
    pending = result.catch(error => {
      if (error.code !== 'ENOENT') console.error('本地日志写入或清理失败：' + (error.code || error.name));
    });
    return required ? result : pending;
  }

  function writeEntry(event, fields, requestText) {
    const time = now();
    const entry = JSON.stringify({ time: new Date(time).toISOString(), event, ...safeFields(fields), requestText }) + '\n';
    const hour = String(Math.floor(time / hourMs)).padStart(10, '0');
    return schedule(async () => {
      await mkdir(directory, { recursive: true });
      await appendFile(join(directory, `shengtu-${hour}-${session}.jsonl`), entry, 'utf8');
    }, requestText !== undefined);
  }

  function write(event, fields = {}) {
    return writeEntry(event, fields);
  }

  function writeImageRequest(fields, requestText) {
    return writeEntry('image.upstream_request', fields, requestText);
  }

  function cleanup() {
    const cutoff = now() - retentionMs;
    return schedule(async () => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of entries) {
        const match = entry.isFile() && logName.exec(entry.name);
        if (!match) continue;
        const start = Number(match[1]) * hourMs;
        if (start >= cutoff) continue;
        const path = join(directory, entry.name);
        try {
          if (start + hourMs <= cutoff) {
            await unlink(path);
            continue;
          }
          const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean);
          const kept = lines.filter(line => {
            try { return Date.parse(JSON.parse(line).time) > cutoff; }
            catch { return false; }
          });
          if (kept.length === lines.length) continue;
          if (kept.length === 0) {
            await unlink(path);
            continue;
          }
          const temporary = path + '.' + session + '.tmp';
          try {
            await writeFile(temporary, kept.join('\n') + '\n', { flag: 'wx' });
            await rename(temporary, path);
          } finally {
            await unlink(temporary).catch(() => {});
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    });
  }

  function start() {
    if (!cleanupTimer) {
      cleanup();
      cleanupTimer = setInterval(cleanup, 60_000);
      cleanupTimer.unref();
    }
  }

  return { write, writeImageRequest, cleanup, start };
}

export async function handleClientLog(req, res, pathname, origin, write) {
  if (req.method !== 'POST' || pathname !== '/api/local-log') return false;
  if (req.headers.origin !== origin || req.headers.host !== new URL(origin).host ||
      req.headers['content-type'] !== 'application/json') {
    res.writeHead(403).end();
    return true;
  }
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16 * 1024) {
        res.writeHead(413).end();
        return true;
      }
      chunks.push(chunk);
    }
    const entries = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!Array.isArray(entries) || entries.length > 50) throw new Error('invalid log entries');
    for (const entry of entries) {
      if ((entry?.event === 'task' && taskStages.has(entry.stage)) || entry?.event === 'unavailable') {
        write('client.' + entry.event, { taskId: entry.taskId, stage: entry.stage, method: entry.method });
      }
    }
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end();
  }
  return true;
}
