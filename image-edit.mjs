import { readFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const configFile = new URL('./image-models.json', import.meta.url);
const outputDirectory = new URL('./generated-images/', import.meta.url);
export const imageMimes = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const resultPattern = /^\/generated-images\/([0-9a-f-]{36}\.(png|jpeg|webp))$/;
const maxInput = 20 * 1024 * 1024;
const imageDataPattern = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const workflowParameters = ['model', 'prompt', 'images', 'image', 'size', 'n', 'response_format', 'async'];
const arkImageEndpoint = 'https://ark.cn-beijing.volces.com/api/v3/images/generations';
const arkWorkflowParameters = ['stream', 'sequential_image_generation', 'layer_decomposition'];
const networkErrorHints = {
  ENOTFOUND: 'DNS 无法解析 API 域名',
  EAI_AGAIN: 'DNS 暂时无法解析 API 域名',
  ECONNREFUSED: 'API 连接被拒绝',
  ECONNRESET: 'API 连接被重置',
  ETIMEDOUT: '连接 API 超时',
  UND_ERR_CONNECT_TIMEOUT: '连接 API 超时',
  CERT_HAS_EXPIRED: 'API 的 HTTPS 证书过期',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: '无法验证 API 的 HTTPS 证书',
  SELF_SIGNED_CERT_IN_CHAIN: 'API 的 HTTPS 连接经过了不受信任的证书',
};
const bailianImageModels = ['qwen-image-2.1-turbo', 'qwen-image-2.1-pro', 'qwen-image-3.0', 'qwen-image-3.0-pro'];

export async function readImageModels() {
  let config;
  try {
    config = JSON.parse((await readFile(configFile, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('无法读取 image-models.json，请检查文件和 JSON 格式。');
  }
  if (!Array.isArray(config?.models) || !config.models.length) throw new Error('缺少模型配置。');
  if (config.apiProtocol !== undefined && !['gateway', 'bailian'].includes(config.apiProtocol)) {
    throw new Error('apiProtocol 必须填写 gateway 或 bailian。');
  }
  const ids = new Set();
  for (const row of config.models) {
    const { id, label, model, size, timeoutSeconds, provider, parameters = {} } = row || {};
    const isArk = provider === 'ark';
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id) ||
        typeof label !== 'string' || !label.trim() || typeof model !== 'string' || !model.trim() ||
        (provider !== undefined && !isArk) ||
        !(isArk ? validArkSize(size, true) : validSize(size, true)) ||
        !Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 900 ||
        !parameters || typeof parameters !== 'object' || Array.isArray(parameters) ||
        workflowParameters.some(field => Object.hasOwn(parameters, field)) ||
        (isArk && arkWorkflowParameters.some(field => Object.hasOwn(parameters, field)))) {
      throw new Error('模型配置无效，请检查 image-models.json 中的模型 ID、名称、尺寸、超时和附加参数。');
    }
    ids.add(id);
  }
  if (!ids.has(config.defaultModel)) throw new Error('defaultModel 必须填写表中的配置 ID。');
  return config;
}

function validSize(value, allowTask = false) {
  if (value === 'auto' || (allowTask && value === 'task')) return true;
  const match = typeof value === 'string' && /^(\d{1,4})x(\d{1,4})$/.exec(value);
  if (!match) return false;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 && width % 16 === 0 && height % 16 === 0 &&
    Math.max(width, height) <= 3840 && width * height <= 3840 * 2160 &&
    Math.max(width, height) <= Math.min(width, height) * 3;
}

function validArkSize(value, allowTask = false) {
  if (['1K', '1.5K', '2K'].includes(value) || (allowTask && value === 'task')) return true;
  const dimensions = typeof value === 'string' && /^(\d{1,5})x(\d{1,5})$/.exec(value);
  if (!dimensions) return false;
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  const pixels = width * height;
  return pixels >= 921600 && pixels <= 4624220 && Math.max(width, height) <= 16 * Math.min(width, height);
}

function imageEditEndpoint(config, isBailian) {
  if (typeof config.apiBaseUrl !== 'string' || !config.apiBaseUrl.trim()) {
    throw new Error('请在 image-models.json 的 apiBaseUrl 填写 apiKey 签发平台的 API 地址。');
  }
  const base = URL.parse(config.apiBaseUrl.trim());
  if (!base || base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('apiBaseUrl 必须是服务商提供的 HTTPS API 地址。');
  }
  const path = base.pathname.replace(/\/+$/, '');
  if (isBailian && !path.endsWith('/compatible-mode/v1')) {
    throw new Error('百炼 API 地址应以 /compatible-mode/v1 结尾。');
  }
  const versionPath = path.endsWith('/v1') ? path : path + '/v1';
  base.pathname = versionPath + (isBailian ? '/images/generations' : '/images/edits');
  return base.href;
}

export async function editImage(input, config, request = fetch, log = {}) {
  const row = config.models.find(model => model.id === (input.model || config.defaultModel));
  if (!row) throw new Error('所选模型配置不存在，请刷新并重新选择。');
  const isArk = row.provider === 'ark';
  const isBailian = !isArk && config.apiProtocol === 'bailian';
  if (isBailian && !bailianImageModels.includes(row.model)) {
    throw new Error(`百炼图生图接口未列出 ${row.model}，请在模型下拉框中选择 Qwen Image 2.1 Turbo。`);
  }
  const size = row.size === 'task' ? input.size : row.size;
  if (isArk && !validArkSize(size)) {
    throw new Error('Seedream 5.0 Flash 的输出尺寸须在 921600 至 4624220 像素之间，宽高比须在 1:16 至 16:1 内。请换成 1024×1024 或其他支持的尺寸。');
  }
  if (!isArk && !validSize(size)) throw new Error('输出尺寸不符合配置要求。');
  if (isBailian && size !== 'auto') {
    const [width, height] = size.split('x').map(Number);
    if (width * height < 512 * 512 || width * height > 2048 * 2048) {
      throw new Error('该尺寸超出百炼图生图支持的像素面积范围（512×512 至 2048×2048）。');
    }
  }
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 32000) {
    throw new Error('请输入有效的图生图提示词（最多 32000 字符）。');
  }
  const inputImage = typeof input.image === 'string' && input.image.length <= maxInput &&
    imageDataPattern.exec(input.image);
  if (!inputImage) {
    throw new Error('请选择 PNG、JPEG 或 WebP 图片，编码后的大小不得超过 20 MiB。');
  }
  if (isBailian && Buffer.byteLength(inputImage[2], 'base64') > 10_000_000) {
    throw new Error('百炼图生图的参考图片不得超过 10 MB。');
  }

  const endpoint = isArk ? arkImageEndpoint : imageEditEndpoint(config, isBailian);
  const configuredKey = isArk ? (config.arkApiKey || process.env.ARK_API_KEY) : config.apiKey;
  if (typeof configuredKey !== 'string' || !configuredKey.trim() || /\s/.test(configuredKey.trim())) {
    throw new Error(isArk ? '请在 image-models.json 的 arkApiKey 填写火山方舟 Key。' :
      '请在 image-models.json 的 apiKey 填写一行有效的服务商 Key。');
  }
  const apiKey = configuredKey.trim();
  const requestText = {
    ...row.parameters,
    model: row.model,
    prompt: input.prompt,
    size,
    ...(isArk ? { stream: false } : { n: 1 }),
    response_format: 'b64_json',
  };
  const body = {
    ...requestText,
    ...(isArk || isBailian ? { image: input.image } : { images: [{ b64_json: inputImage[2] }] }),
  };
  const logContext = { requestId: input.requestId, model: row.model, size };
  try {
    await log.writeImageRequest?.(logContext, requestText);
  } catch {
    throw new Error('无法写入 log 目录，请检查写入权限和磁盘空间。本次生图请求尚未发送。');
  }
  const upstreamStarted = Date.now();
  let response;
  try {
    response = await request(endpoint, {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(row.timeoutSeconds * 1000), redirect: 'error',
    });
  } catch (error) {
    const reason = error.cause?.code || error.code || error.name;
    log.write?.('image.upstream_transport_error', { ...logContext, reason, durationMs: Date.now() - upstreamStarted });
    if (error.name === 'TimeoutError') throw error;
    const hint = Object.hasOwn(networkErrorHints, reason) ? networkErrorHints[reason] + '（' + reason + '）'
      : '没有收到 API 的 HTTP 响应';
    throw new Error('本机服务连接生图 API 失败：' + hint + '。请检查网络，并在重试前核对用量。');
  }
  log.write?.('image.upstream_response', { ...logContext, upstreamStatus: response.status, durationMs: Date.now() - upstreamStarted });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.error || result?.cuo_wu) {
    const error = result?.error || result?.cuo_wu;
    const message = String((typeof error === 'string' ? error : error?.message || error?.msg) ||
      result?.message || result?.msg || '').split(apiKey).join('[已隐藏]').slice(0, 400);
    throw new Error(`生图服务请求失败（HTTP ${response.status}）${message ? '：' + message : ''}`);
  }

  const item = (Array.isArray(result?.data) ? result.data : result?.data?.data)?.[0];
  const image = item?.b64_json || item?.b64;
  const dataUrl = typeof image === 'string' && imageDataPattern.exec(image);
  const base64 = dataUrl ? dataUrl[2] : image;
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error('服务未返回 Base64 图片，请确认该模型支持同步返回 b64_json。');
  }
  const bytes = Buffer.from(base64, 'base64');
  let extension;
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) extension = 'png';
  else if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) extension = 'jpeg';
  else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') extension = 'webp';
  else throw new Error('服务返回的图片格式无法预览。');

  const filename = randomUUID() + '.' + extension;
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(new URL(filename, outputDirectory), bytes, { flag: 'wx' });
  return { url: '/generated-images/' + filename };
}



export async function handleImageRoute(req, res, pathname, origin, log = {}) {
  const result = resultPattern.exec(pathname);
  if ((req.method === 'GET' || req.method === 'HEAD') && result) {
    try {
      const file = new URL(result[1], outputDirectory);
      const headers = { 'Content-Type': imageMimes[result[2]], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
      if (req.method === 'HEAD') {
        const info = await stat(file);
        if (!info.isFile()) res.writeHead(404).end();
        else res.writeHead(200, { ...headers, 'Content-Length': info.size }).end();
      } else {
        const bytes = await readFile(file);
        res.writeHead(200, { ...headers, 'Content-Length': bytes.length }).end(bytes);
      }
    } catch (error) {
      res.writeHead(['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500).end();
    }
    return true;
  }
  if (pathname !== '/api/local-image-edit' || req.method !== 'POST') return false;
  const started = Date.now();
  let requestId;
  function reply(status, body) {
    const result = typeof body.url === 'string' ? body.url.split('/').pop() : undefined;
    log.write?.('image.request_finished', { requestId, status, result, durationMs: Date.now() - started });
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
  }
  if (req.headers.origin !== origin || req.headers.host !== new URL(origin).host ||
      req.headers['content-type'] !== 'application/json') {
    reply(403, { error: '此接口只接受本机体验版页面的请求。' });
    return true;
  }
  try {
    const chunks = [];
    let length = 0;
    const maxBody = maxInput + 256 * 1024;
    for await (const chunk of req) {
      length += chunk.length;
      // Read the request to completion so the browser receives the error instead of a reset.
      if (length <= maxBody) chunks.push(chunk);
    }
    if (length > maxBody) {
      reply(413, { error: '参考图片超过本地上传大小限制。' });
      return true;
    }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requestId = input?.requestId;
    reply(200, await editImage(input, await readImageModels(), fetch, log));
  } catch (error) {
    log.write?.('image.error', { requestId, reason: error.name });
    reply(422, { error: error.name === 'TimeoutError' ? '生图请求超时，请先核对用量再决定是否重试。' : error.message });
  }
  return true;
}
