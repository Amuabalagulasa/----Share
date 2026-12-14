(() => {
  'use strict';
  const name = '离线预览';
  const output = '/demo/results';
  const clientVersion = window.__offlineClientVersion;
  const directClientData = window.__offlineDirectClientData;
  const directMode = location.pathname === '/zl_index.html';
  // Re-enable after the backend supports image naming, review, and their status polling.
  const enableBackendImagePostProcessing = false;
  let sequence = 0;
  const settingKey = 'shengtu-demo.business-settings';
  const promptKey = 'shengtu-demo.business-prompts';
  const multiPromptKey = 'shengtu-demo.multi-prompts';
  let configuration = { size_li_shi: stored('shengtu-demo.size_li_shi', []), ...stored(settingKey, {}) };
  let customPrompts = stored(promptKey, []);
  let multiPrompts = stored(multiPromptKey, []);
  const tasks = new Map();
  const deletedLocalTasks = new Set();
  const folders = new Map();
  const localImages = new Map();
  const downloadedImages = new Map();
  const outputFolderLabels = new Map();
  const generatedImagePath = /^\/generated-images\/[0-9a-f-]{36}\.(?:png|jpeg|webp)$/;
  const managedOutputPath = /^\/(?:generated-images\/|local-output\/|demo\/results(?:\/|$)|demo\/source\/\d+\/[^/]+_已生成(?:\/|$))/;
  const filesByPath = new Map();
  const taskLogs = new Map();
  const chatEvents = new Map();
  const missingCalls = new Set();
  const bridgeCalls = [];
  const unavailableCalls = new Map();
  const fieldNotices = new Map();
  const importedCatalog = window.__offlineModelCatalog;
  const imageEdit = window.__localImageEdit || {};
  const imageEditEnabled = !directMode && imageEdit.enabled;
  const videoCatalog = window.__offlineVideoModelCatalog;
  const promptCatalog = window.__offlinePromptCatalog;
  const useImportedModels = Array.isArray(importedCatalog?.models);
  const useImportedPrompts = Array.isArray(promptCatalog?.prompts);
  const imageModelOptions = () => imageEditEnabled ? imageEdit.models : useImportedModels ? importedCatalog.models : [];
  const imageInputs = new Map();
  const imageJobs = new Map();
  const imageRequests = new Map();
  const localPromptAssignments = new Map();
  const pendingLocalRetries = new Set();
  const jobsByRequest = new Map();
  let imageQueue = Promise.resolve();
  let selectOutputFolder = false;
  let stopGrouping = false;
  let videoTasks = [];
  let workflowArchive = [];

  function stored(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function save(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
    return value;
  }

  function missingBackend(feature) {
    return () => { throw new Error(feature + '需要原版后台，离线未连接。'); };
  }

  function nativeOnly(feature) {
    return () => { throw new Error(feature + '需要原版桌面客户端。'); };
  }

  function reportUnavailable(method, message) {
    if (unavailableCalls.get(method) !== message) sendLocalLog([{ event: 'unavailable', method }]);
    unavailableCalls.set(method, message);
    const indicator = document.getElementById('offline-indicator');
    if (indicator) indicator.textContent = clientVersion + ' · ' + message;
  }

  function sendLocalLog(entries) {
    if (!entries.length) return;
    void fetch('/api/local-log', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entries), keepalive: true,
    }).catch(() => {});
  }

  function nativeWindowControl(method, action) {
    return () => {
      const message = action + '需要原版桌面客户端。';
      reportUnavailable(method, message);
      return { ok: false, cuo_wu: message };
    };
  }

  function chooseFolder() {
    const input = document.getElementById('demo-folder');
    return new Promise(resolve => {
      function cleanup() {
        input.removeEventListener('change', choose);
        input.removeEventListener('cancel', cancel);
      }
      function cancel() {
        cleanup();
        resolve(null);
      }
      function choose() {
        cleanup();
        const files = Array.from(input.files);
        if (!files.length) { resolve(null); return; }
        const relativeName = files[0].webkitRelativePath.split('/')[0] || '本地素材';
        const root = '/demo/source/' + (++sequence) + '/' + relativeName;
        const images = [];
        for (const file of files) {
          if (!/\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name)) continue;
          const relative = file.webkitRelativePath.split('/').slice(1).join('/') || file.name;
          const path = root + '/' + relative;
          filesByPath.set(path, file);
          images.push(path);
        }
        folders.set(root, { sourceFolder: root, folderName: relativeName, imageCount: images.length, images });
        resolve(root);
      }
      input.value = '';
      input.addEventListener('change', choose);
      input.addEventListener('cancel', cancel);
      input.click();
    });
  }

  function folderInfo(path) {
    const info = folders.get(path);
    if (!info) throw new Error('请在离线页面重新选择这个目录。');
    return info;
  }

  function registerMedia(file) {
    if (!(file instanceof File) || !file.name) return '';
    const path = '/demo/media/' + (++sequence) + '/' + file.name;
    filesByPath.set(path, file);
    return path;
  }

  function pickMedia(kind) {
    const types = {
      tu: 'image/*',
      shi_pin: 'video/*',
      yin_pin: 'audio/*',
    };
    return pickFiles(types[kind] || types.tu);
  }

  function pickFiles(accept, multiple = true) {
    const input = document.getElementById('demo-media');
    input.accept = accept;
    input.multiple = multiple;
    input.value = '';
    return new Promise(resolve => {
      function finish() {
        input.removeEventListener('change', finish);
        input.removeEventListener('cancel', finish);
        resolve(Array.from(input.files, registerMedia).filter(Boolean));
      }
      input.addEventListener('change', finish);
      input.addEventListener('cancel', finish);
      input.click();
    });
  }

  function localImageSource(url, path) {
    if (managedOutputPath.test(path || '')) return localMediaUrl(path);
    if (localImages.has(path)) return localImages.get(path);
    if (filesByPath.has(path)) {
      const source = URL.createObjectURL(filesByPath.get(path));
      localImages.set(path, source);
      return source;
    }
    if (url?.startsWith('blob:') && [...localImages.values()].includes(url)) return url;
    return null;
  }

  function localMediaUrl(path) {
    return path.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/');
  }

  async function localOutput(action, options = {}) {
    const response = await fetch('/api/local-output', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...options }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || '本地输出服务未启动，请重开便携版。');
    return result;
  }

  async function localFileSize(path) {
    if (!managedOutputPath.test(path || '')) {
      return downloadedImages.get(path) ?? filesByPath.get(path)?.size;
    }
    const address = localMediaUrl(path);
    const response = await fetch(address, { method: 'HEAD', cache: 'no-store' });
    if (response.ok) return Number(response.headers.get('Content-Length'));
    if (response.status === 404) {
      // Older running portable servers only handle GET for result images.
      const image = await fetch(address, { cache: 'no-store' });
      if (image.ok) return (await image.blob()).size;
      if (image.status === 404) return undefined;
    }
    throw new Error('无法检查本地结果图。');
  }

  function browserDownload(source, filename) {
    const link = document.createElement('a');
    link.href = source;
    link.download = filename;
    link.click();
  }

  async function imageSize(path) {
    return readImageDimensions(localImageSource(null, path));
  }

  async function readImageDimensions(url) {
    if (!url) return null;
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      return { w: image.naturalWidth, h: image.naturalHeight };
    } catch {
      return null;
    }
  }

  function fileDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function resolveLocalImagePrompt(input, task, reference) {
    const submitted = input.yi_sheng_duo_huashu ?? task?.yi_sheng_duo_huashu;
    if (submitted == null) return String(input.prompt || '').trim();

    let prompts;
    try {
      prompts = typeof submitted === 'string' ? JSON.parse(submitted) : submitted;
    } catch {
      throw new Error('无法读取本地「一生多」话术，请重新选择话术。');
    }
    if (!Array.isArray(prompts) || prompts.length < 2 ||
        prompts.some(prompt => typeof prompt !== 'string' || !prompt.trim())) {
      throw new Error('本地「一生多」需要至少两条完整的自定义话术。');
    }

    const count = Number(input.mei_zhang_ci_shu ?? task?.sheng_cheng_ci_shu);
    const itemIndex = Number(input.zi_bian_hao);
    // The original renderer uses taskId|sourceFilename|U<number> as its item key.
    const itemNumber = /\|U(\d+)$/.exec(input.mi_deng_hao || '');
    const outputIndex = Number(itemNumber?.[1] ?? task?.xiang_men?.[itemIndex - 1]?.xu_hao ??
      (((itemIndex - 1) % count) + 1));
    if (!Number.isSafeInteger(count) || count < 1 ||
        !Number.isSafeInteger(outputIndex) || outputIndex < 1 || outputIndex > count) {
      throw new Error('无法确定图内序号，请重新创建图生图任务。');
    }

    if (count >= prompts.length) return prompts[(outputIndex - 1) % prompts.length].trim();

    // Save a sample per task and reference so later batches and retries use the same selections.
    const key = JSON.stringify([reference.taskId, input.imageUrl, count, prompts]);
    if (!localPromptAssignments.has(key)) {
      const shuffled = [...prompts];
      for (let index = 0; index < count; index++) {
        const target = index + Math.floor(Math.random() * (shuffled.length - index));
        [shuffled[index], shuffled[target]] = [shuffled[target], shuffled[index]];
      }
      localPromptAssignments.set(key, shuffled.slice(0, count));
    }
    return localPromptAssignments.get(key)[outputIndex - 1].trim();
  }

  function queueImageEdit(input) {
    const reference = imageInputs.get(input.imageUrl);
    if (!reference) throw new Error('没有找到本地参考图，请重新选择原图文件夹。');
    const task = tasks.get(reference.taskId);
    if (task?.tou_ming) throw new Error('本地接入暂不支持图生透明图，请创建普通图生图任务。');
    if (task?.chang_jing_tao_tu || input.tao_tu_lei_xing) {
      throw new Error('本地接入暂不支持套图任务，请创建普通图生图任务。');
    }
    if (task?.tu_wen_tu || input.tu_wen_tu) {
      throw new Error('本地接入暂不支持图生文再生图，请创建普通图生图任务。');
    }
    if (input.huashu_id || input.yi_sheng_duo || input.deng_xian_shi) {
      throw new Error('后台话术和闲时调度未连接，请使用手填 Prompt 或本地自定义话术。');
    }
    const prompt = resolveLocalImagePrompt(input, task, reference);
    if (!prompt) throw new Error('图生图需要有效提示词。');
    const change = String(input.bian_hua_cheng_du || '');
    const resolvedPrompt = /^\d{1,3}$/.test(change)
      ? prompt.replace(/变化程度约\s*\d+%/g, '变化程度约' + change + '%') : prompt;
    const requestKey = input.mi_deng_hao || (input.ren_wu_bian_hao && input.zi_bian_hao
      ? input.ren_wu_bian_hao + ':' + input.zi_bian_hao : '');
    const existing = requestKey && jobsByRequest.get(requestKey);
    if (existing) return existing;
    const taskId = crypto.randomUUID();
    const job = { taskId };
    imageJobs.set(taskId, job);
    const receipt = { taskId, ren_wu_bian_hao: input.ren_wu_bian_hao };
    if (requestKey) jobsByRequest.set(requestKey, receipt);
    imageRequests.set(taskId, { input, prompt: resolvedPrompt, file: reference.file });
    runImageJob(job, imageRequests.get(taskId));
    return receipt;
  }

  function runImageJob(job, { input, prompt, file }) {
    Object.assign(job, { status: 'PENDING', imageUrls: [], error: undefined });
    imageQueue = imageQueue.then(async () => {
      job.status = 'RUNNING';
      try {
        const image = await fileDataUrl(file);
        let response;
        try {
          response = await fetch('/api/local-image-edit', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestId: job.taskId, model: input.model, prompt, size: input.size, image }),
          });
        } catch {
          const health = await fetch('/api/local-health', { signal: AbortSignal.timeout(2500), cache: 'no-store' })
            .then(result => result.json()).catch(() => null);
          if (health?.service === 'shengtu-portable') {
            sendLocalLog([{ event: 'unavailable', method: 'imageUploadConnection' }]);
            throw new Error('图片提交到本机服务时连接中断。请按任务时间查看 log，确认有无发送记录后再重试。');
          }
          throw new Error('浏览器无法连接本机便携服务。请重新双击 Open-Demo.cmd，并保持启动窗口打开。');
        }
        const result = await response.json().catch(() => null);
        if (!result) throw new Error('本机服务返回了异常内容（HTTP ' + response.status + '）。请检查启动窗口和 log。');
        if (!response.ok) throw new Error(result.error || '图生图失败。');
        Object.assign(job, { status: 'SUCCESS', imageUrls: [result.url], wan_cheng_shi_jian: new Date().toISOString() });
      } catch (error) {
        Object.assign(job, { status: 'FAILURE', error: error.message });
      }
    });
  }

  async function exportLocalTask(number, directory) {
    const task = [...tasks.values()].find(item => item.ren_wu_bian_hao === number);
    const items = (task?.xiang_men || []).filter(item => generatedImagePath.test(item.url || ''));
    if (!items.length) throw new Error('这个任务还没有已保存的结果图。');
    const files = [];
    const rows = [['原图', '序号', '文件', '审核状态']];
    const quote = value => {
      const text = String(value ?? '');
      return '"' + (/^[=+@\-\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""') + '"';
    };
    for (const item of items) {
      const state = ['合格', '不合格'].includes(item.he_ming_jie_guo) ? item.he_ming_jie_guo : '未审核';
      const name = String(item.yuan_ming || 'image').replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100);
      const file = state + '/' + String(rows.length).padStart(4, '0') + '_' + name + '_' +
        Number(item.xu_hao || 1) + '.' + item.url.split('.').pop();
      files.push({ name: file, source: item.url });
      rows.push([item.yuan_ming, item.xu_hao, file, state]);
    }
    const manifest = '\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n');
    const name = String(task.ming_cheng || '交付').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 75);
    const filename = name + '-交付-' + new Date().toISOString().replace(/[:.]/g, '-') + '.zip';
    await localOutput('deliver', { path: directory + '/' + filename, files, manifest });
    const label = outputFolderLabels.get(directory);
    return { lu: label ? label.replace(/[\\/]+$/, '') + '\\' + filename : filename };
  }

  function readDelimited(text, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const source = text.replace(/^\uFEFF/, '');
    for (let index = 0; index < source.length; index++) {
      const character = source[index];
      if (character === '"') {
        if (quoted && source[index + 1] === '"') { field += '"'; index++; }
        else quoted = !quoted;
      } else if (quoted) field += character;
      else if (character === delimiter) { row.push(field.trim()); field = ''; }
      else if (character === '\n') { rows.push([...row, field.trim()]); row = []; field = ''; }
      else if (character !== '\r') field += character;
    }
    rows.push([...row, field.trim()]);
    return rows.filter(cells => cells.some(Boolean));
  }

  async function readWorkbook(path) {
    const lu = path || (await pickFiles('.xlsx,.xls,.csv,.tsv', false))[0];
    if (!lu) return null;
    const file = filesByPath.get(lu);
    if (!file) throw new Error('请重新选择本地表格文件。');
    let rows = [];
    let sheetName = '';
    try {
      if (/\.(csv|tsv)$/i.test(file.name)) {
        rows = readDelimited(await file.text(), /\.tsv$/i.test(file.name) ? '\t' : ',');
      } else {
        const workbook = XLSX.read(await file.arrayBuffer());
        for (const name of workbook.SheetNames) {
          rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '', raw: false, blankrows: false })
            .map(cells => cells.map(cell => String(cell ?? '').trim())).filter(cells => cells.some(Boolean));
          if (rows.length) { sheetName = name; break; }
        }
      }
    } catch {
      throw new Error(`表格文件读取失败（${file.name}），请确认文件格式。`);
    }
    if (!rows.length) throw new Error('这个表格里没有任何内容。');
    return { lu, ming: file.name, hang: rows.slice(0, 5000).map(row => row.slice(0, 12)), gongZuoBiao: sheetName, jieDuan: rows.length > 5000 };
  }

  function matchesRequestedAspectRatio(actual, requested) {
    if (!actual || !requested) return true;
    const dimensions = String(requested).match(/(\d+)\s*[xX×*]\s*(\d+)/);
    if (!dimensions) return true;
    const width = Number(dimensions[1]);
    const height = Number(dimensions[2]);
    if (!width || !height) return true;
    const requestedRatio = width / height;
    const actualRatio = actual.w / actual.h;
    return Math.abs(requestedRatio - actualRatio) / requestedRatio <= 0.20;
  }

  function storeTask(task) {
    if (task?.id) {
      const snapshot = structuredClone(task);
      if (!enableBackendImagePostProcessing && snapshot.ye_wu === 'tu_sheng_tu' &&
          !snapshot.tou_ming && !snapshot.chang_jing_tao_tu && !snapshot.tu_wen_tu) {
        snapshot.ming_ming_kai = false;
        snapshot.shen_he_kai = false;
        snapshot.zi_dong_chu_li = false;
      }
      for (const item of snapshot.xiang_men || []) {
        if (!pendingLocalRetries.has(item.ren_wu_hao)) continue;
        const job = imageJobs.get(item.ren_wu_hao);
        if ((job?.status === 'FAILURE' && item.zhuang_tai === 'FAILURE') ||
            (job?.status === 'SUCCESS' && item.url === job.imageUrls[0])) {
          pendingLocalRetries.delete(item.ren_wu_hao);
        }
      }
      tasks.set(task.id, snapshot);
    }
    return { ok: true };
  }

  function subscribe(method, callback) {
    const listeners = chatEvents.get(method) || new Set();
    listeners.add(callback);
    chatEvents.set(method, listeners);
    return () => listeners.delete(callback);
  }

  const methods = {
    getSession: () => ({ yi_deng_lu: true, yonghu_ming: name }),
    yongHuXinXi: () => ({ yonghu_ming: name }),
    getPeiZhi: () => ({
      kehuduan_ban_ben: clientVersion,
      kehuduan_mo_xing: imageEditEnabled ? imageEdit.defaultModel : useImportedModels ? importedCatalog.defaultModel : '',
      ...(imageEditEnabled ? { kehuduan_lun_xun_jian_ge: 2 } : {}),
    }),
    duMoshi: () => 'ye_wu',
    qieHuanMoshi: mode => {
      const target = mode === 'zhi_lian' ? '/zl_index.html' : '/';
      if (location.pathname !== target) location.assign(target);
      return { ok: true };
    },
    zlZhengZaiPao: () => false,
    duBenDiPeiZhi: () => configuration,
    xieBenDiPeiZhi: patch => (configuration = save(settingKey, { ...configuration, ...patch })),
    taskLoadAll: () => [...tasks.values()],
    taskLoadOne: id => tasks.get(id) || null,
    taskSave: storeTask,
    taskSaveBatch: messages => (messages.forEach(storeTask), { ok: true }),
    taskDelete: id => {
      if (tasks.delete(id)) deletedLocalTasks.add(id);
      return { ok: true };
    },
    yiShanChuIds: () => [...deletedLocalTasks],
    rizhiTian: (id, entries) => {
      const events = Array.isArray(entries) ? entries : [entries];
      const next = [...(taskLogs.get(id) || []), ...events];
      taskLogs.set(id, next.slice(-200));
      const stages = events.flatMap(entry => typeof entry?.lei === 'string'
        ? [{ event: 'task', taskId: id, stage: entry.lei }] : []);
      for (let index = 0; index < stages.length; index += 50) sendLocalLog(stages.slice(index, index + 50));
      return { ok: true };
    },
    rizhiDu: id => taskLogs.get(id) || [],
    jianMuLu: () => ({ ok: true }),
    pickTaskFolder: async () => {
      if (!selectOutputFolder) return chooseFolder();
      selectOutputFolder = false;
      try {
        const selected = await localOutput('pick');
        if (selected.path) outputFolderLabels.set(selected.path, selected.label);
        return selected.path;
      } catch (error) {
        reportUnavailable('pickTaskFolder', error.message);
        window.alert(error.message);
        return null;
      }
    },
    inspectFolder: folderInfo,
    isNetworkPath: () => false,
    xuanZeTuPian: () => pickMedia('tu'),
    wenJianCunZaiMen: paths => Promise.all((paths || []).map(async path =>
      managedOutputPath.test(path || '') ? (await localFileSize(path)) !== undefined :
        filesByPath.has(path) || localImages.has(path))),
    jieXiBiaoGe: readWorkbook,
    duTuDataUrl: async ({ lu } = {}) => {
      const file = filesByPath.get(lu);
      return file ? { ok: true, dataUrl: await fileDataUrl(file) } : { ok: false, cuo_wu: '请重新选择本地图片。' };
    },
    fenTuSao: async path => {
      if (managedOutputPath.test(path || '')) {
        const seen = new Set();
        const images = [];
        for (const task of tasks.values()) {
          if (task.cun_chu_mu_lu !== path) continue;
          for (const item of task.xiang_men || []) {
            if (!item.bao_cun_lu_jing || seen.has(item.bao_cun_lu_jing)) continue;
            seen.add(item.bao_cun_lu_jing);
            images.push(item.bao_cun_lu_jing);
          }
        }
        const { sizes } = await localOutput('inventory', { paths: images });
        return { ok: true, gen: path, wenJian: images.filter(file => sizes[file] > 0).map(lu => ({
          lu, xiangDui: lu.replace(/^\/(?:generated-images\/|local-output\/[^/]+\/|demo\/results\/|demo\/source\/\d+\/[^/]+_已生成\/)/, ''),
        })) };
      }
      if (!folders.has(path)) return { ok: false, cuo_wu: '请重新选择要扫描的本地文件夹。' };
      const files = folderInfo(path).images.map(lu => ({ lu, parts: lu.slice(path.length + 1).split('/') }));
      return { ok: true, gen: path, wenJian: files.filter(({ parts }) => parts.length <= 7 && parts.every(part => !part.startsWith('.')))
        .map(({ lu, parts }) => ({ lu, xiangDui: parts.join('\\') })) };
    },
    fenTuZhiXing: async items => {
      stopGrouping = false;
      const chengGongJiu = [];
      const cuo = [];
      for (const { jiu, xin } of items) {
        if (stopGrouping) break;
        try {
          await localOutput('group', { source: jiu, path: xin });
          chengGongJiu.push(jiu);
        } catch (error) {
          cuo.push({ lu: jiu, cuo_wu: error.message });
        }
        for (const report of chatEvents.get('onFenTuJinDu') || []) {
          report({ yi: chengGongJiu.length + cuo.length, zong: items.length });
        }
      }
      return { ok: true, chengGongJiu, cuo, cheng: chengGongJiu.length,
        tiao: items.length - chengGongJiu.length, ting: stopGrouping };
    },
    fenTuTing: () => { stopGrouping = true; return { ok: true }; },
    pandianWenJian: async paths => ({
      jie: Object.fromEntries((await Promise.all((paths || []).map(async path => {
        const size = await localFileSize(path);
        return size === undefined ? [] : [[path, size]];
      }))).flat()),
    }),
    shangChuanZhongShu: () => 0,
    chiCunJiaoDui: nativeOnly('批量调整尺寸并写入文件夹'),
    chiCunTing: () => ({ ok: true }),
    xieTuData: nativeOnly('写入批量文案图片'),
    jiaWenAnTing: () => ({ ok: true }),
    daiLiZhuangTai: nativeOnly('读取客户端代理状态'),
    minimize: nativeWindowControl('minimize', '最小化窗口'),
    toggleMaximize: nativeWindowControl('toggleMaximize', '最大化窗口'),
    close: nativeWindowControl('close', '关闭客户端窗口'),
    wenJianChongMing: nativeOnly('修改磁盘上的文件名'),
    deleteFile: nativeOnly('删除磁盘上的文件'),
    revealPath: path => localOutput('open', { path: path || output }),
    jianChaMuLu: async path => {
      try {
        await localOutput('check', { path });
        return { ke_yong: true };
      } catch (error) {
        return { ke_yong: false, cuo_wu: error.message };
      }
    },
    gengXinXiaZai: nativeOnly('下载客户端更新'),
    anzhuangGengXin: nativeOnly('安装客户端更新'),
    gaiMiMa: missingBackend('修改账号密码'),
    zhuce: missingBackend('注册原版账号'),
    duJiaSu: missingBackend('图片加速配置'),
    xieJiaSu: missingBackend('应用图片加速配置'),
    taoTuMoRenMuLu: () => output,
    taoTuChaJianLie: () => ({ lie_biao: [] }),
    taoTuChaJianTiShiCi: missingBackend('套图话术'),
    taoTuChaJianRenWuXinJian: missingBackend('创建套图任务'),
    taoTuChaJianRenWuCha: missingBackend('查询套图任务'),
    taoTuChaJianRenWuPiLiang: missingBackend('查询套图任务'),
    taoTuChaJianRenWuQuXiao: missingBackend('取消套图任务'),
    renWuDanJia: () => null,
    renWuJiaoYan: missingBackend('任务对账'),
    renWuPaiDui: missingBackend('任务排队状态'),
    tuPianMoXingLiebiao: imageModelOptions,
    shipinRenWuDu: () => videoTasks,
    shipinRenWuXie: items => (videoTasks = items, { ok: true }),
    shipinMuLu: () => output + '/video',
    shipinMoXingLieBiao: () => Array.isArray(videoCatalog?.models) ? videoCatalog.models : [],
    shipinPickImage: pickMedia,
    shipinTuChiCun: imageSize,
    shipinShangChuanTu: missingBackend('上传视频素材'),
    shipinShangChuanYaTu: missingBackend('上传视频参考图'),
    shipinTiShiCi: missingBackend('AI 生成视频提示词'),
    shipinTiJiao: missingBackend('提交视频任务'),
    dianshangZongLan: missingBackend('获取电商工作流配置'),
    dianshangMoBan: () => ({ lie_biao: [] }),
    dianshangRenWuLieBiao: () => ({ lie_biao: [] }),
    dianshangDangAnDu: () => workflowArchive,
    dianshangDangAnXie: items => (workflowArchive = items, { ok: true }),
    huaShuLiebiao: workflow => workflow === 'tu_sheng_tu' && useImportedPrompts ? promptCatalog.prompts : [],
    huaShuYiShengDuo: () => null,
    zidingyiHuaShuList: () => customPrompts,
    zidingyiHuaShuSave: prompt => {
      const result = { ...prompt, id: prompt.id || crypto.randomUUID(), lai_yuan: 'zidingyi' };
      const next = [...customPrompts];
      const index = next.findIndex(item => item.id === result.id);
      if (index < 0) next.push(result);
      else next[index] = result;
      customPrompts = save(promptKey, next);
      return result;
    },
    zidingyiHuaShuDelete: id => {
      customPrompts = save(promptKey, customPrompts.filter(item => item.id !== id));
      return { ok: true };
    },
    duoTuTiShiCiLie: () => multiPrompts,
    duoTuTiShiCiCun: text => {
      const wen = String(text || '').trim();
      if (wen && !multiPrompts.some(prompt => prompt.wen === wen)) {
        const entry = { id: 'k_' + crypto.randomUUID(), wen, shi_jian: Date.now() };
        multiPrompts = save(multiPromptKey, [entry, ...multiPrompts].slice(0, 100));
      }
      return multiPrompts;
    },
    duoTuTiShiCiShan: id => (multiPrompts = save(multiPromptKey, multiPrompts.filter(prompt => prompt.id !== id))),
    tuWenPeiZhi: () => ({ kai_guan: 1, ai_ke_yong: false }),
    tuWenShiTu: missingBackend('AI 识图'),
    tuWenMingMing: missingBackend('AI 命名'),
    tishiAiPeiZhi: missingBackend('AI 提示词配置'),
    tishiAiShengCheng: missingBackend('AI 生成提示词'),
    huashuAiPeiZhi: missingBackend('AI 话术配置与额度'),
    hsaiJinZhiFuZhi: () => ({ ok: true }),
    huashuAiShengCheng: missingBackend('AI 生成话术'),
    duiHuaPeiZhi: () => ({ wen_ben_mo_xing: [], tu_pian_mo_xing: [] }),
    duiHuaJiLu: () => [],
    duiHuaTupian: missingBackend('上传或生成对话图片'),
    duiHuaCunTu: ({ url } = {}) => {
      const source = localImageSource(url);
      if (!source) return { ok: false };
      const path = output + '/chat-' + (++sequence) + '.png';
      localImages.set(path, source);
      return { ok: true, lu_jing: path };
    },
    duiHuaBaoCunTu: ({ url, luJing } = {}) => {
      const source = localImageSource(url, luJing);
      if (!source) return { ok: false, cuo_wu: '离线预览仅能保存已选的本地图片。' };
      const filename = filesByPath.get(luJing)?.name || '本地图片.png';
      browserDownload(source, filename);
      return { ok: true, lu_jing: '浏览器下载目录 / ' + filename };
    },
    duiHuaLiuShi: missingBackend('发送 AI 对话'),
    duiHuaTingZhi: missingBackend('停止 AI 对话'),
    taoTuChangJingLie: () => [],
    taoTuTiShiDu: () => ({ nei_zhi: [], wo_de: [] }),
    chuangJianRenWu: imageEditEnabled ? queueImageEdit : missingBackend('提交生图任务'),
    renWuQuHao: imageEditEnabled ? ({ miDengHao }) => ({
      ren_wu_bian_hao: 'LOCAL-' + miDengHao,
    }) : missingBackend('申请服务端任务编号'),
    piLiangChuangJian: imageEditEnabled ? ({ items, ...batch }) => ({
      ren_wu_bian_hao: batch.ren_wu_bian_hao,
      items: items.map(item => {
        try {
          return { zi_bian_hao: item.zi_bian_hao, ok: true, ...queueImageEdit({ ...batch, ...item,
            prompt: item.prompt || batch.prompt, size: item.size || batch.size, huashu_id: item.huashu_id || batch.huashu_id }) };
        } catch (error) {
          return { zi_bian_hao: item.zi_bian_hao, ok: false, cuo_wu: error.message };
        }
      }),
    }) : missingBackend('批量提交生图任务'),
    batchChaXun: imageEditEnabled ? ids => ids.map(id => imageJobs.get(id)).filter(Boolean) : missingBackend('查询生图结果'),
    yuanTuCunZai: imageEditEnabled ? url => ({ cun_zai: imageInputs.has(url) }) : missingBackend('查询图床素材'),
    renWuHuiShouZhan: () => [],
    huiShouZhan: missingBackend('读取后台回收站'),
    shanChuBackendRenWu: missingBackend('删除原版后台任务'),
    huiFuRenWu: missingBackend('恢复原版后台任务'),
    shangChuanBingFa: () => 1,
    uploadYuanTu: imageEditEnabled ? (path, taskId) => {
      const file = filesByPath.get(path);
      if (!file) throw new Error('请重新选择参考图。');
      if (!/^(image\/(png|jpeg|webp))$/.test(file.type) || file.size > 15 * 1024 * 1024 - 100) {
        throw new Error('参考图须为 PNG、JPEG 或 WebP，且小于 15 MiB。');
      }
      const url = localImageSource(null, path);
      imageInputs.set(url, { file, taskId });
      return { url, ya_suo_lu: path };
    } : missingBackend('上传原图'),
    imageLocalUrl: path => localImageSource(null, path),
    downloadImage: async (url, path, requestedSize) => {
      const saved = generatedImagePath.test(url || '');
      const source = saved ? url : localImageSource(url);
      if (!source) return missingBackend('下载真实出图')();
      try {
        const response = await fetch(source);
        if (!response.ok) return { ok: false, error: '读取结果图失败（HTTP ' + response.status + '）。' };
        const blob = await response.blob();
        const previewUrl = URL.createObjectURL(blob);
        let actual;
        try {
          actual = await readImageDimensions(previewUrl);
        } finally {
          URL.revokeObjectURL(previewUrl);
        }
        if (!actual) return { ok: false, error: '结果图无法解码。' };
        if (!saved) {
          localImages.set(path, source);
          downloadedImages.set(path, blob.size);
        }
        let savePath = saved ? source : path;
        if (saved && path?.startsWith('/local-output/') && path !== source) {
          savePath = path.replace(/\.[^.\\/]+$/, '') + '.' + source.split('.').pop();
          if ((await localFileSize(savePath)) === undefined) {
            await localOutput('copy', { source, path: savePath });
          } else {
            const suffix = source.slice('/generated-images/'.length, '/generated-images/'.length + 8);
            savePath = savePath.replace(/\.([^.]+)$/, '-' + suffix + '.$1');
            if ((await localFileSize(savePath)) === undefined) await localOutput('copy', { source, path: savePath });
          }
        }
        return { ok: true, savePath, shi_ji: actual, qi_wang: requestedSize,
          chi_cun_dui: matchesRequestedAspectRatio(actual, requestedSize),
          chuli: !saved ? '本地预览，未写入磁盘' :
            savePath === source ? '已保存到程序目录 generated-images' : '已保存到所选输出目录' };
      } catch (error) {
        return { ok: false, error: error.message || '读取本地结果图失败。' };
      }
    },
    // The original remote export calls are disabled for the portable image workflow.
    // daoChuKaiShi: missingBackend('创建后台导出任务'),
    // daoChuZhuangTai: missingBackend('查询后台导出状态'),
    // daoChuXiaZai: missingBackend('下载后台导出文件'),
    daoChuKaiShi: () => ({ zhuang_tai: 2 }),
    daoChuZhuangTai: () => ({ zhuang_tai: 2 }),
    daoChuXiaZai: exportLocalTask,
    chongShiRenWu: (ids, automatic = false) => {
      // The offline bridge does not submit a paid retry without a button action.
      if (automatic) return { chong_shi: 0, tiao_guo: ids.length };
      let count = 0;
      for (const id of ids) {
        const job = imageJobs.get(id);
        if (!job || !['SUCCESS', 'FAILURE'].includes(job.status)) continue;
        pendingLocalRetries.add(id);
        runImageJob(job, imageRequests.get(id));
        count += 1;
      }
      return { chong_shi: count, tiao_guo: ids.length - count };
    },
    getPathForFile: registerMedia,
    denglu: missingBackend('登录原版账号'),
    qingToken: () => ({ ok: true }),
    tuiChu: () => ({ ok: true }),
  };

  // Keep the original renderer's calls intact and report the boundary at the bridge.
  const backendDependencies = {
    buZuoShenMing: '补做审核和命名',
    chongShiRenWu: '重试生图任务',
    msChongShi: '重试审核和命名',
    renWuJiXu: '继续后台任务',
    renWuLiJiXing: '立即执行后台任务',
    taskSyncServer: '同步后台任务',
    dianshangRenWuJian: '创建电商工作流',
    dianshangRenWuGai: '修改电商工作流',
    dianshangRenWuShan: '删除电商工作流',
    dianshangRenWuXiangQing: '查询电商工作流',
    dianshangRenWuZhiYin: '生成电商工作流指引',
    dianshangShangPinGai: '修改工作流商品',
    dianshangShangPinShan: '删除工作流商品',
    dianshangShangPinTianJia: '添加工作流商品',
    dianshangPaoDuan: '执行电商工作流步骤',
    dianshangChenDian: '提交电商工作流结果',
    dianshangXiaZai: '下载电商工作流结果',
    shipinXiaZai: '下载真实生成视频',
    taoTuChaJianRenWuBuPao: '补跑套图任务',
    taoTuChaJianRenWuChongQi: '重启套图任务',
    taoTuChaJianRenWuChongShiBuZhou: '重试套图步骤',
    taoTuChaJianRenWuDaoChu: '导出真实套图结果',
    taoTuChaJianTiShiCiCun: '保存套图后台话术',
    taoTuChaJianTiShiCiShan: '删除套图后台话术',
    taoTuChaJianShangChuanBiaoTi: '上传套图标题数据',
    taoTuChangJingAi: '生成套图场景',
    taoTuPeiZhi: '获取套图配置',
  };
  const nativeDependencies = {
    daKaiLuLu: '打开磁盘路径',
    dianshangChanWuXie: '写入工作流产物',
    dianshangJianRenWuMu: '创建工作流目录',
    dianshangMingWenXie: '写入工作流命名文件',
    duoTuBeiYongMuLu: '获取可写的备用目录',
    duoTuDaKaiMuLu: '打开输出目录',
    duoTuJianChaMuLu: '检查输出目录的写入权限',
    duoTuWenJianMing: '检查磁盘文件名',
    fuZhiWenJian: '复制到磁盘目录',
    gaiMingWenJian: '修改磁盘文件名',
    jiaWenAnFuZhi: '把文案图片复制到磁盘目录',
    jianChaDuoTuMuLu: '检查直连输出目录的写入权限',
    jianChaMuLu: '检查磁盘目录',
    luoPan: '写入直连出图文件',
    shanCanLiu: '清理磁盘上的残留图片',
    shanChuYaSuoTu: '清理磁盘上的压缩图',
    shipinDaKai: '用桌面播放器打开文件',
    shipinDaKaiMuLu: '打开视频所在目录',
    taoTuDaoChuBiaoGe: '导出套图表格',
    taoTuDaoChuShouTiDai: '导出手提袋套图',
    taoTuDaoChuXlsx: '导出套图交付包',
    taoTuShengChanChuLi: '处理磁盘上的生产图',
    xiTongZiYuan: '读取主机实时资源',
    xiaZaiTu: '下载直连 API 的图片',
    yasuoTu: '生成磁盘上的压缩图',
    zhengLiTuPian: '整理磁盘上的输出图片',
  };
  for (const [method, feature] of Object.entries(backendDependencies)) methods[method] ??= missingBackend(feature);
  for (const [method, feature] of Object.entries(nativeDependencies)) methods[method] ??= nativeOnly(feature);

  if (directMode) {
    const directSettingKey = 'shengtu-demo.direct-settings';
    const directPromptKey = 'shengtu-demo.direct-prompts';
    let settings = { ...directClientData.configuration, ...stored(directSettingKey, {}) };
    let directPrompts = stored(directPromptKey, []);
    const session = { deng_lu: true, yonghu_ming: name };
    const offlineService = () => { throw new Error('此操作需要原版直连 API，离线未连接。'); };
    Object.assign(methods, {
      xinXi: () => ({ ban_ben: clientVersion, ping_tai: 'win32' }),
      dengLuZhuangTai: () => session,
      jiaoYanDengLu: () => session,
      jianTingDengLu: callback => subscribe('demoDirectSession', callback),
      jianTingYaSuo: callback => subscribe('demoDirectCompression', callback),
      tuiChu: () => methods.qieHuanMoshi('ye_wu'),
      duPeiZhi: () => settings,
      xiePeiZhi: patch => (settings = save(directSettingKey, { ...settings, ...patch })),
      miYaoZhuangTai: () => ({ tu_pian: false, wen_ben: false }),
      xieMiYao: offlineService,
      huaShuLieBiao: () => directClientData.prompts,
      yiShengDuo: () => directClientData.variantPrompt,
      fangXiangChi: () => directClientData.directionOptions,
      mingShenMoRen: () => directClientData.namingDefaults,
      ziHuaShuLie: () => directPrompts,
      ziHuaShuCun: prompt => {
        const title = String(prompt?.ming || '').trim().slice(0, 60);
        const content = String(prompt?.zheng_wen ?? prompt?.zhengWen ?? '').trim().slice(0, 20000);
        if (!title) throw new Error('话术名称必填');
        if (!content) throw new Error('话术内容必填');
        const id = /^zi_[a-zA-Z0-9_-]+$/.test(prompt?.id) ? prompt.id : 'zi_' + crypto.randomUUID();
        const entry = { id, ming: title, zheng_wen: content, jie_shao: String(prompt?.jie_shao || '').trim().slice(0, 120), zi_ding_yi: true };
        const next = [...directPrompts];
        const index = next.findIndex(item => item.id === id);
        if (index < 0) next.push(entry);
        else next[index] = entry;
        directPrompts = save(directPromptKey, next);
        return methods.ziHuaShuLie();
      },
      ziHuaShuShan: id => {
        directPrompts = save(directPromptKey, directPrompts.filter(entry => entry.id !== id));
        return methods.ziHuaShuLie();
      },
      xuanZeMuLu: async () => await chooseFolder() || '',
      xuanZeTuPian: () => pickMedia('tu'),
      xuanZeWenJian: async () => (await pickFiles('.txt,.csv,.xlsx,.xls', false))[0] || '',
      wenJianLu: registerMedia,
      duTiShiCi: async path => {
        const file = filesByPath.get(path);
        if (!file) throw new Error('请重新选择本地提示词文件。');
        if (/\.(csv|xlsx|xls)$/i.test(file.name)) return (await readWorkbook(path)).hang.map(row => row[0]).filter(Boolean);
        return (await file.text()).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      },
      saoMiao: (path, recursive) => {
        const prefix = String(path).replace(/\/$/, '') + '/';
        return [...filesByPath].filter(([path, file]) => path.startsWith(prefix) &&
          (recursive || !path.slice(prefix.length).includes('/')) && /\.(png|jpe?g|webp|gif)$/i.test(file.name))
          .map(([path, file]) => ({ lu: path, ming: file.name, da_xiao: file.size }))
          .sort((left, right) => left.ming.localeCompare(right.ming, 'zh-CN'));
      },
      beiYongDuoTuMuLu: () => output,
      quHao: () => ({ bian_hao: 'DEMO-ZL-' + (++sequence) }),
      lieRenWu: methods.taskLoadAll,
      baoCunRenWu: methods.taskSave,
      shanChuRenWu: methods.taskDelete,
      sheZhiZhengZaiPao: () => ({ ok: true }),
      zuiXiaoHua: nativeWindowControl('zuiXiaoHua', '最小化窗口'),
      zuiDaHua: nativeWindowControl('zuiDaHua', '最大化窗口'),
      guanBi: nativeWindowControl('guanBi', '关闭客户端窗口'),
      xieRiZhi: entry => methods.rizhiTian(entry?.bian_hao || '', entry),
      daoChuRiZhi: task => {
        const lines = methods.rizhiDu(task?.bian_hao || '').map(entry => JSON.stringify(entry));
        const filename = String(task?.ming || '直连任务').replace(/[<>:"/\\|?*]/g, '_') + '-离线日志.log';
        const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
        browserDownload(url, filename);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return { ok: true, lu: '浏览器下载目录 / ' + filename };
      },
      chuTu: offlineService,
      mingMing: offlineService,
      heMing: offlineService,
      shenHe: offlineService,
      shengChengTiShiCi: offlineService,
    });
  }

  window.desktop = new Proxy(Object.create(null), {
    get(_target, method) {
      if (typeof method !== 'string') return undefined;
      if (method.startsWith('on')) return callback => subscribe(method, callback);
      if (['getPathForFile', 'wenJianLu', 'jianTingDengLu', 'jianTingYaSuo'].includes(method)) return methods[method];
      if (!(method in methods)) {
        missingCalls.add(method);
        return undefined;
      }
      return async (...args) => {
        bridgeCalls.push(method);
        try { return structuredClone(await methods[method](...args)); }
        catch (error) {
          if (String(error?.message || '').includes('需要原版')) {
            reportUnavailable(method, error.message);
          }
          throw error;
        }
      };
    },
  });
  // All bridge calls terminate here, in browser memory. No production credentials are involved.
  window.__demoCalls = bridgeCalls;
  window.__demoMissingCalls = missingCalls;
  window.__demoUnavailableCalls = unavailableCalls;

  function annotateBackendFields() {
    if (directMode) return;
    if (!enableBackendImagePostProcessing) {
      for (const checkbox of document.querySelectorAll('.modal-overlay.active .chuangjian-mingshen .mingshen-col-title input:checked')) {
        // Use the renderer's own change handler rather than merely changing the DOM value.
        checkbox.click();
      }
      for (const button of document.querySelectorAll('button.nexus-btn:not(.offline-unknown-data)')) {
        if (/^(命名\+审核|重试命名|自动处理 ·)/.test(button.textContent.trim())) {
          button.classList.add('offline-unknown-data');
        }
      }
    }
    const active = new Set();
    function addNotice(anchor, className, message, replace = false) {
      if (!anchor) return;
      active.add(anchor);
      const old = fieldNotices.get(anchor);
      if (old?.isConnected && anchor.nextElementSibling === old && old.textContent === message) return;
      old?.remove();
      const notice = document.createElement('div');
      notice.className = 'offline-data-note ' + className;
      notice.setAttribute('role', 'status');
      notice.textContent = message;
      if (replace) anchor.classList.add('offline-unknown-data');
      anchor.after(notice);
      fieldNotices.set(anchor, notice);
    }
    for (const select of document.querySelectorAll('.modal-overlay.active select.mo-xing-select')) {
      const message = imageEditEnabled ? '普通图生图使用本机配置，参考图会发送给所选模型的服务商并产生用量。'
        : imageEdit.error || importedCatalog?.error || (useImportedModels
        ? '模型列表来自本地导入，后台实时状态和价格未连接。'
        : '生图模型列表、默认模型和价格由后台提供，离线未取得。');
      addNotice(select.parentElement, 'offline-model-note', message);
    }
    if (!useImportedPrompts) {
      for (const empty of document.querySelectorAll('.modal-overlay.active .huashu-empty')) {
        if (!empty.textContent.includes('后台')) continue;
        addNotice(empty, 'offline-prompt-note', promptCatalog?.error || '原版后台话术未取得。可使用「手填 Prompt」或在「我的自定义」勾选多条话术启用本地「一生多」。', true);
      }
    }
    const videoModelLabel = document.querySelector('.shipin-submit-row');
    if (!Array.isArray(videoCatalog?.models)) {
      addNotice(videoModelLabel, 'offline-video-note', videoCatalog?.error || '视频模型、能力与价格由后台提供，离线未取得。');
    }
    for (const balance of document.querySelectorAll('.user-chip, .modal-overlay.active .xj-foot-tip')) {
      if (/^(当前)?余额\s/.test(balance.textContent.trim())) {
        addNotice(balance, 'offline-balance-note', '余额未连接', true);
      }
    }
    const reloadPlugin = [...document.querySelectorAll('.modal-overlay.active button')].find(button => button.textContent.trim() === '刷新配置');
    if (reloadPlugin) addNotice(reloadPlugin, 'offline-plugin-note', '套图插件列表需由后台下发，离线未取得。');
    if (unavailableCalls.has('renWuQuHao') || unavailableCalls.has('uploadYuanTu') || unavailableCalls.has('piLiangChuangJian')) {
      addNotice(document.querySelector('.workspace-heading'), 'offline-task-note', '任务保存在当前离线页面。原图未上传，服务端未接单。');
    }
    for (const [anchor, notice] of fieldNotices) {
      if (active.has(anchor)) continue;
      anchor.classList.remove('offline-unknown-data');
      notice.remove();
      fieldNotices.delete(anchor);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!directMode && !enableBackendImagePostProcessing) {
      document.documentElement.classList.add('offline-image-postprocessing-paused');
    }
    const indicator = document.getElementById('offline-indicator');
    if (!indicator) return;
    const mode = directMode ? '直连界面' : '业务界面';
    indicator.textContent = clientVersion + (imageEditEnabled ? ' · 本地图生图已配置' : ' · 离线预览 · ' + mode +
      (directMode ? ' · 原版后台未连接' : ' · ' + (imageEdit.error || '图生图配置未加载')));
    new MutationObserver(annotateBackendFields).observe(document.getElementById('root'), { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    annotateBackendFields();
  });
  window.open = () => null;
  const originalConfirm = window.confirm.bind(window);
  window.confirm = message => originalConfirm(!directMode && imageEditEnabled && typeof message === 'string'
    ? message.replace('将删除当前图片，在原任务内重新生成（成功后按单次计费）。',
      '将在原任务内重新生成并保留旧图（新图按次计费）。')
    : message);
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button');
    if (button?.textContent.trim() === '继续生成' && pendingLocalRetries.size) {
      const taskHeading = document.querySelector('.workspace-heading')?.textContent || '';
      const retrying = [...pendingLocalRetries].some(id => {
        const number = imageRequests.get(id)?.input.ren_wu_bian_hao;
        return number && taskHeading.includes(number);
      });
      if (retrying) {
        event.preventDefault();
        event.stopImmediatePropagation();
        reportUnavailable('继续生成', '重试任务正在处理，结果会自动更新。');
        return;
      }
    }
    if (!directMode && ['改下载路径', '导出交付包'].includes(button?.textContent.trim())) {
      selectOutputFolder = true;
      queueMicrotask(() => { selectOutputFolder = false; });
    }
    if (button?.textContent.trim() === '检查新版本') {
      event.preventDefault();
      event.stopImmediatePropagation();
      reportUnavailable('checkUpdate', '检查新版本需要原版更新服务，离线未连接。');
      return;
    }
    const link = event.target.closest?.('a[href]');
    if (link && /^https?:/.test(link.href) && new URL(link.href).origin !== location.origin) {
      event.preventDefault();
    }
  }, true);
})();
