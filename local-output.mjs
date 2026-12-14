import { access, copyFile, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { crc32 } from 'node:zlib';
import { imageMimes } from './image-edit.mjs';

const exec = promisify(execFile);
const outputRoot = fileURLToPath(new URL('./generated-images/', import.meta.url));
const virtualRoot = '/demo/results';
const pickedRoot = '/local-output/';
const generatedRoot = '/generated-images';
const originalOutput = /^\/demo\/source\/\d+\/[^/]+_已生成(?:\/|$)/;
const invalidName = /[<>:"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

async function pickWindowsDirectory() {
  if (process.platform !== 'win32') throw new Error('文件夹选择器需要 Windows。');
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
$dialog.Description = 'Choose the ShengTu output folder'
$owner = [System.Windows.Forms.Form]::new()
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
try {
  $owner.Show()
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($dialog.SelectedPath)))
  }
} finally { $dialog.Dispose(); $owner.Dispose() }
`;
  const systemShell = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await exec(systemShell, ['-NoLogo', '-NoProfile', '-Sta', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { windowsHide: true });
  return Buffer.from(stdout.trim(), 'base64').toString('utf8');
}

async function openWindowsDirectory(path) {
  if (process.platform !== 'win32') throw new Error('资源管理器需要 Windows。');
  const explorer = join(process.env.SystemRoot || 'C:/Windows', 'explorer.exe');
  const child = spawn(explorer, [path], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

function inside(root, path) {
  const name = relative(root, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

function imageZip(files) {
  const contents = [];
  const directory = [];
  let offset = 0;
  const now = new Date();
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  for (const { name, bytes } of files) {
    const filename = Buffer.from(name, 'utf8');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 filenames, stored bytes.
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    contents.push(header, filename, bytes);
    directory.push(entry, filename);
    offset += header.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.reduce((size, part) => size + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

export function createLocalOutputHandler({
  pickDirectory = pickWindowsDirectory, openDirectory = openWindowsDirectory, writeLog = () => {},
} = {}) {
  const directories = new Map();
  const deliveryCopies = new Map();
  let pickerOpen = false;

  function locate(value) {
    if (typeof value !== 'string') throw new Error('无效的本地输出路径。');
    const path = value.replaceAll('\\', '/');
    const original = originalOutput.exec(path);
    let root;
    let tail;
    if (path === generatedRoot || path.startsWith(generatedRoot + '/')) {
      root = outputRoot;
      tail = path.slice(generatedRoot.length + 1);
    } else if (original) {
      root = outputRoot;
      tail = path.slice(original[0].length);
    } else if (path === virtualRoot || path.startsWith(virtualRoot + '/')) {
      root = outputRoot;
      tail = path.slice(virtualRoot.length + 1);
    } else if (path.startsWith(pickedRoot)) {
      const [id, ...parts] = path.slice(pickedRoot.length).split('/');
      root = directories.get(id);
      tail = parts.join('/');
    }
    const parts = tail ? tail.split('/') : [];
    if (!root || parts.some(name => !name || name === '.' || name === '..' || invalidName.test(name))) {
      throw new Error('请使用便携版输出目录或通过目录选择器授权的文件夹。');
    }
    return { root, parts, path: resolve(root, ...parts) };
  }

  async function ensureDirectory(location) {
    await mkdir(location.root, { recursive: true });
    const root = await realpath(location.root);
    let folder = root;
    for (const part of location.parts) {
      const next = join(folder, part);
      await mkdir(next).catch(error => { if (error.code !== 'EEXIST') throw error; });
      folder = await realpath(next);
      if (!inside(root, folder) || !(await stat(folder)).isDirectory()) throw new Error('输出目录不可用。');
    }
    return folder;
  }

  async function existingFile(value) {
    const location = locate(value);
    const path = await realpath(location.path);
    if (!inside(await realpath(location.root), path)) throw new Error('文件不在已授权目录内。');
    const info = await stat(path);
    if (!info.isFile()) throw new Error('本地文件不存在。');
    return { path, size: info.size, info };
  }

  async function newFile(value, create) {
    const location = locate(value);
    const name = location.parts.pop();
    if (!name) throw new Error('缺少输出文件名。');
    const folder = await ensureDirectory(location);
    const target = join(folder, name);
    try {
      await create(target);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error('输出目录已有同名文件，现有文件已保留。');
    }
    return target;
  }

  async function dispatch(input) {
    const { action, path } = input;
    if (action === 'pick') {
      if (pickerOpen) return { path: null };
      pickerOpen = true;
      try {
        const selected = await pickDirectory();
        if (!selected) return { path: null };
        const folder = await realpath(selected);
        if (!(await stat(folder)).isDirectory()) throw new Error('所选位置不是文件夹。');
        const existing = [...directories].find(([, value]) => value === folder);
        const id = existing?.[0] || randomUUID();
        directories.set(id, folder);
        return { path: pickedRoot + id, label: folder };
      } finally {
        pickerOpen = false;
      }
    }
    if (action === 'open' || action === 'check') {
      const folder = await ensureDirectory(locate(path));
      if (action === 'open') await openDirectory(folder);
      else await access(folder, constants.W_OK);
      return { ok: true };
    }
    if (action === 'copy' || action === 'group') {
      const source = await existingFile(input.source);
      if (!/\.(?:png|jpe?g|webp)$/i.test(source.path) || !/\.(?:png|jpe?g|webp)$/i.test(path)) {
        throw new Error('只支持复制任务结果图。');
      }
      const target = await newFile(path, target => copyFile(source.path, target, constants.COPYFILE_EXCL));
      deliveryCopies.set(target, await stat(target));
      // Keep the canonical generation file available for export and retries.
      const previous = deliveryCopies.get(source.path);
      if (action === 'group' && previous) {
        const current = await stat(source.path).catch(() => null);
        if (current && ['ino', 'dev', 'size', 'mtimeMs'].every(field =>
          previous[field] === source.info[field] && previous[field] === current[field])) {
          await unlink(source.path).then(() => deliveryCopies.delete(source.path), () => {});
        }
      }
      return { ok: true, path };
    }
    if (action === 'inventory') {
      if (!Array.isArray(input.paths) || input.paths.length > 4000) throw new Error('本次盘点文件数量超出范围。');
      const entries = await Promise.all(input.paths.map(async path => {
        try { return [path, (await existingFile(path)).size]; }
        catch { return [path, 0]; }
      }));
      return { sizes: Object.fromEntries(entries) };
    }
    if (action === 'deliver') {
      if (typeof path !== 'string' || !path.endsWith('.zip') ||
          !Array.isArray(input.files) || !input.files.length || input.files.length > 2000 ||
          typeof input.manifest !== 'string') {
        throw new Error('无效的交付包清单。');
      }
      const contents = [{ name: '清单.csv', bytes: Buffer.from(input.manifest, 'utf8') }];
      const names = new Set(['清单.csv']);
      let size = contents[0].bytes.length;
      for (const { name, source } of input.files) {
        if (typeof name !== 'string' || !/^(?:合格|不合格|未审核)\/[^/\\]+\.(?:png|jpe?g|webp)$/i.test(name) ||
            invalidName.test(name.split('/')[1]) || names.has(name) || typeof source !== 'string' ||
            !/^\/generated-images\/[0-9a-f-]{36}\.(?:png|jpeg|webp)$/.test(source)) {
          throw new Error('交付包有无效或重复的图片文件名。');
        }
        const file = await existingFile(source);
        if (size + file.size > 128 * 1024 * 1024) throw new Error('交付包超过 128 MiB，请分批导出。');
        const bytes = await readFile(file.path);
        size += bytes.length;
        if (size > 128 * 1024 * 1024) throw new Error('交付包超过 128 MiB，请分批导出。');
        names.add(name);
        contents.push({ name, bytes });
      }
      await newFile(path, target => writeFile(target, imageZip(contents), { flag: 'wx' }));
      return { ok: true, path };
    }
    throw new Error('未知的本地输出操作。');
  }

  return async (request, response, pathname, origin) => {
    const isManagedResult = pathname.startsWith(pickedRoot) || pathname.startsWith(generatedRoot + '/') ||
      pathname.startsWith(virtualRoot + '/') || pathname.startsWith('/demo/source/');
    if (isManagedResult && ['GET', 'HEAD'].includes(request.method)) {
      try {
        const file = await existingFile(decodeURIComponent(pathname));
        const extension = /\.([a-z]+)$/i.exec(file.path)?.[1].toLowerCase();
        const type = imageMimes[extension === 'jpg' ? 'jpeg' : extension];
        if (!type) throw new Error('不是结果图。');
        const body = request.method === 'GET' ? await readFile(file.path) : undefined;
        response.writeHead(200, { 'Content-Type': type, 'Content-Length': body?.length ?? file.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(body);
      } catch {
        response.writeHead(404).end();
      }
      return true;
    }
    if (pathname !== '/api/local-output' || request.method !== 'POST') return false;
    const started = Date.now();
    let action = 'unknown';
    function reply(status, data) {
      if (action !== 'inventory' || status !== 200) {
        writeLog('output.request_finished', { action, status, durationMs: Date.now() - started });
      }
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
    }
    if (request.headers.origin !== origin || request.headers.host !== new URL(origin).host ||
        request.headers['content-type'] !== 'application/json') {
      reply(403, { error: '此接口只接受便携版页面的本地请求。' });
      return true;
    }
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) {
          reply(413, { error: '本次导出超过本地大小上限。' });
          return true;
        }
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (['pick', 'open', 'check', 'copy', 'group', 'inventory', 'deliver'].includes(input?.action)) action = input.action;
      reply(200, await dispatch(input));
    } catch (error) {
      reply(422, { error: error.message });
    }
    return true;
  };
}
