// preload.cjs 业务中转生图客户端 —— 渲染进程桥（全部走主进程，渲染层零 fetch）
const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  // 双模式：业务模式 ↔ API 直连模式（窗口由主进程切换）
  qieHuanMoshi: (muBiao) => ipcRenderer.invoke('moshi:qie-huan', muBiao),
  // 上次关闭时所在的界面（业务模式 / API 直连模式）
  duMoshi: () => ipcRenderer.invoke('qidong:du-moshi'),
  xieMoshi: (m) => ipcRenderer.invoke('qidong:xie-moshi', m),
  // 会话 / 后端
  getPeiZhi: () => ipcRenderer.invoke('api:get-peizhi'),
  // ★2026-10-07：上传/压缩并发 —— 按物理核自适应（最低 6、最高 16）；渲染层 `lib/task.ts` 用它当上传并发
  shangChuanBingFa: () => ipcRenderer.invoke('system:shangchuan-bingfa'),
  getSession: () => ipcRenderer.invoke('auth:session'),
  denglu: (yonghuMing, miMa) => ipcRenderer.invoke('auth:denglu', { yonghuMing, miMa }),
  // 自助注册（2026-09-22）：can = { yonghuMing, shouJiHao, miMa, queRenMiMa, yaoQingShouJi }
  zhuce: (can) => ipcRenderer.invoke('auth:zhuce', can),
  yongHuXinXi: () => ipcRenderer.invoke('api:yonghu-xinxi'),
  huaShuLiebiao: (yeWu) => ipcRenderer.invoke('api:huashu-liebiao', { yeWu }),
  // ★2026-10-13「一生多专用」板块文案（内置选项的名称/简介从后台取；老服务端会抛错，调用方回退）
  huaShuYiShengDuo: () => ipcRenderer.invoke('api:huashu-yishengduo'),
  xiaoFei: (ye, meiYe) => ipcRenderer.invoke('api:xiao-fei', { ye, meiYe }),
  // ★2026-09-30 上传对账：整批传完后问服务端"这个任务编号收到了几张原图"（只读；拿不到不报错）
  renWuJiaoYan: (bianHao) => ipcRenderer.invoke('api:renwu-jiaoyan', { bianHao }),
  // ★2026-11-14 排队概况：全站待执行/进行中条数（详情页「生成」进度条下的小字用；拿不到不报错）
  renWuPaiDui: (bianHao) => ipcRenderer.invoke('api:renwu-pai-dui', { bianHao }),
  // ★2026-10-10 客户端显示价格（生图单价 + 审核命名单价/展示价）。model 不传 = 用后台默认模型。
  // ★2026-10-17：文生图与图生图合并（同一批渠道、同一套价）→ 不需要再区分业务。
  renWuDanJia: (model) => ipcRenderer.invoke('api:renwu-danjia', { model }),
  // ★2026-11-20 首页「图片模型」下拉：后台「模型管理」里启用、且有启用图片渠道在供的模型。
  // 只回 [{mo_xing_id, ming_cheng}]；老服务端没这接口 → 返回空数组（界面只剩「默认」）。
  tuPianMoXingLiebiao: () => ipcRenderer.invoke('api:tupian-mo-xing-liebiao'),
  tuiChu: () => ipcRenderer.invoke('auth:tuichu'),
  // ★2026-10-01 补：被动掉线（401 兜底）时**只清 token、保留密钥与凭据文件**。
  // ⚠️ 之前这层漏了，渲染层 App.tsx 调 `window.desktop.qingToken()` 时它是 undefined
  //    → 抛 TypeError 被 `.catch` 悄悄吞掉 → **掉线后清不掉 token**，反复 401 / 半登录状态。
  //    （主进程 auth:qing-token 与 electron.d.ts 的声明一直都在，唯独中间这层缺了。）
  qingToken: () => ipcRenderer.invoke('auth:qing-token'),
  // ★2026-11-04 统一退出：直连模式点退出后，主进程通知业务窗口回登录页
  onBeiTuiChu: (cb) => {
    const fn = () => cb()
    ipcRenderer.on('auth:bei-tui-chu', fn)
    return () => ipcRenderer.removeListener('auth:bei-tui-chu', fn)
  },
  gaiMiMa: (xinMiMa) => ipcRenderer.invoke('api:gai-mima', { jiuMiMa: '', xinMiMa }),

  // 图床与生成
  // uploadYuanTu：生成前上传原图（会把原图压缩落盘到「压缩图\<任务id>\原图\」，返回 ya_suo_lu 供预览复用）
  uploadYuanTu: (inputPath, taskId, jiaMing, buZhuanPng) => ipcRenderer.invoke('tu:tuchuang-shangchuan', { inputPath, taskId, jiaMing, buZhuanPng }),
  // ★2026-10-18：核"记录里那张图床 URL 指的对象还在不在桶里"（复用前先查，防生命周期把对象删成死链）
  yuanTuCunZai: (url) => ipcRenderer.invoke('tu:tuchuang-cunzai', { url }),
  chuangJianRenWu: (payload) => ipcRenderer.invoke('tu:chuangjian-renwu', payload),
  // ★2026-09-28「立即生图」：把这一组还没开跑的闲时任务改成"现在就跑"
  //（服务端只翻那个 0/1 标记，不重建任务、不动状态、不碰余额）
  renWuLiJiXing: (renWuBianHao) => ipcRenderer.invoke('tu:renwu-lijixing', { renWuBianHao }),
  // ★2026-10-01 取号：上传之前先把任务编号定下来（幂等键 = 本地任务 id）。见主进程同名 handler 的注释。
  renWuQuHao: (can) => ipcRenderer.invoke('tu:renwu-quhao', can),
  // ★2026-10-01 批量建任务（二期）：一次请求建 N 条（服务端公共预检只算一次）。
  // 老服务端没这接口 → 抛错 → 调用方自动退回逐条（见 lib/task.ts）。
  piLiangChuangJian: (p) => ipcRenderer.invoke('tu:piliang-chuangjian', p),
  batchChaXun: (taskIds) => ipcRenderer.invoke('tu:batch-chaxun', { taskIds }),
  chongShiRenWu: (ids, zhiShiBai) => ipcRenderer.invoke('tu:chongshi-renwu', { ids, zhiShiBai }),

  // 视频生成（2026-09-23 新增）
  // ⚠️ 跟图片是**两条独立通道**：mp4 不走图片那套（解析图片头/转码/缩略图/归档），
  //    走这里这一套（只提交、只下载、只预览）。
  shipinMuLu: () => ipcRenderer.invoke('shipin:mu-lu'),
  shipinPickImage: (zhongLei) => ipcRenderer.invoke('shipin:pick-image', { zhongLei }),
  shipinRenWuDu: () => ipcRenderer.invoke('shipin:renwu-du'),
  shipinRenWuXie: (men) => ipcRenderer.invoke('shipin:renwu-xie', { men }),
  // 本地参考图 → 图床公网 URL（上游只认 http/https，所以必须先换 URL）
  shipinShangChuanTu: (inputPath) => ipcRenderer.invoke('shipin:shang-chuan-tu', { inputPath }),
  // ★ 2026-09-26 视频AI提示词用：**先按客户端设置的阈值压缩**再传图床（识图按 token 计费）
  shipinShangChuanYaTu: (inputPath) => ipcRenderer.invoke('shipin:shang-chuan-ya-tu', { inputPath }),
  // ★ 2026-09-26 视频AI提示词：服务端拿（压缩过的）参考图 + 后台话术去问模型，返回提示词原文
  shipinTiShiCi: (can) => ipcRenderer.invoke('shipin:ti-shi-ci', can),
  // ★ 2026-09-27：视频模型清单（模型下拉 + 能力驱动界面的数据源）；拿不到返回空数组
  shipinMoXingLieBiao: () => ipcRenderer.invoke('shipin:mo-xing-liebiao'),
  // ★ 2026-09-27：读本地图片宽高（首尾帧 + adaptive 比例的提交前校验用）
  shipinTuChiCun: (lu) => ipcRenderer.invoke('shipin:tu-chi-cun', { lu }),
  // payload: { moShi:'wen'|'shou_wei'|'duo_tu', moXing, shiChang, biLi, tiShiCi, huashuId,
  //            shouZhen, weiZhen, canKaoTu[], canKaoShiPin[], canKaoYinPin[] }
  shipinTiJiao: (payload) => ipcRenderer.invoke('shipin:ti-jiao', payload),
  shipinXiaZai: (url, wenJianMing) => ipcRenderer.invoke('shipin:xia-zai', { url, wenJianMing }),
  shipinDaKai: (lu) => ipcRenderer.invoke('shipin:da-kai', { lu }),
  shipinDaKaiMuLu: (lu) => ipcRenderer.invoke('shipin:da-kai-mu-lu', { lu }),
  shipinShanWenJian: (lu) => ipcRenderer.invoke('shipin:shan-wen-jian', { lu }),

  // ==================== ★ 电商视频自动化工作流（2026-09-27）====================
  // ⚠️ 要话术的段（⓪①②④ + 沉淀模板）**只在服务端跑**，客户端只发"跑第几段 + 输入"、只收产物；
  //    ③逐张出图走 chuangJianRenWu、⑤出视频走 shipinTiJiao（都是现有通道，客户端直连、内置计费）。
  // ⚠️ 产物落盘一律走 dianshangChanWuXie（白名单 + 加密）——渲染层不要自己写文件。
  dianshangZongLan: () => ipcRenderer.invoke('dianshang:zong-lan'),
  dianshangMoBan: () => ipcRenderer.invoke('dianshang:mo-ban'),
  dianshangRenWuJian: (can) => ipcRenderer.invoke('dianshang:renwu-jian', can),
  dianshangRenWuLieBiao: () => ipcRenderer.invoke('dianshang:renwu-liebiao'),
  dianshangRenWuXiangQing: (id) => ipcRenderer.invoke('dianshang:renwu-xiangqing', { id }),
  dianshangRenWuGai: (can) => ipcRenderer.invoke('dianshang:renwu-gai', can),
  dianshangRenWuZhiYin: (can) => ipcRenderer.invoke('dianshang:renwu-zhiyin', can),
  dianshangRenWuShan: (id) => ipcRenderer.invoke('dianshang:renwu-shan', { id }),
  dianshangShangPinTianJia: (can) => ipcRenderer.invoke('dianshang:shangpin-tianjia', can),
  dianshangShangPinGai: (can) => ipcRenderer.invoke('dianshang:shangpin-gai', can),
  dianshangShangPinShan: (shangPinId) => ipcRenderer.invoke('dianshang:shangpin-shan', { shangPinId }),
  dianshangPaoDuan: (can) => ipcRenderer.invoke('dianshang:pao-duan', can),
  dianshangChenDian: (can) => ipcRenderer.invoke('dianshang:chendian', can),
  dianshangGenMuLu: () => ipcRenderer.invoke('dianshang:gen-mu-lu'),
  dianshangJianRenWuMu: (can) => ipcRenderer.invoke('dianshang:jian-renwu-mu', can),
  dianshangDangAnDu: () => ipcRenderer.invoke('dianshang:dangan-du'),
  dianshangDangAnXie: (men) => ipcRenderer.invoke('dianshang:dangan-xie', { men }),
  dianshangChanWuXie: (can) => ipcRenderer.invoke('dianshang:chanwu-xie', can),
  dianshangChanWuDu: (can) => ipcRenderer.invoke('dianshang:chanwu-du', can),
  dianshangMingWenXie: (can) => ipcRenderer.invoke('dianshang:mingwen-xie', can),
  // 下载任意文件到**指定完整路径**（成片/分镜图）——不走图片那套校验
  dianshangXiaZai: (url, lu) => ipcRenderer.invoke('dianshang:xia-zai', { url, lu }),

  // 导出交付包（★2026-11-10）：起任务 / 轮询状态 / 下载 zip 到用户选的目录
  // ★2026-11-13 套图：xiangMu = { json, csv }（可选）→ 服务端原样写进 zip
  daoChuKaiShi: (bianHao, xiangMu) => ipcRenderer.invoke('daochu:kaishi', { bianHao, xiangMu }),
  daoChuZhuangTai: (bianHao) => ipcRenderer.invoke('daochu:zhuangtai', { bianHao }),
  daoChuXiaZai: (bianHao, muLu) => ipcRenderer.invoke('daochu:xiazai', { bianHao, muLu }),
  onDaoChuJinDu: (cb) => {
    const h = (_e, d) => cb(d)
    ipcRenderer.on('daochu:jindu', h)
    return () => ipcRenderer.removeListener('daochu:jindu', h)
  },

  // 本地文件
  pickTaskFolder: () => ipcRenderer.invoke('wei:pick'),
  // ★2026-11-18 套图插件任务自动下载的默认根目录（图片/业务中转套图）
  taoTuMoRenMuLu: () => ipcRenderer.invoke('tao-tu:mo-ren-mu-lu'),
  // ★2026-11-06 多图图生图：一次多选图片 / 提示词库（与 API 直连模式共用一份）
  xuanZeTuPian: () => ipcRenderer.invoke('wei:xuan-ze-tu-pian'),
  duoTuWenJianMing: (muLu, jiMing) => ipcRenderer.invoke('duo:wen-jian-ming', { muLu, jiMing }),
  duoTuJianChaMuLu: (lu) => ipcRenderer.invoke('duo:jian-cha-mu-lu', { lu }),
  duoTuBeiYongMuLu: () => ipcRenderer.invoke('duo:bei-yong-mu-lu'),
  duoTuDaKaiMuLu: (lu) => ipcRenderer.invoke('duo:da-kai-mu-lu', { lu }),
  duoTuTiShiCiLie: () => ipcRenderer.invoke('duo-tu:ti-shi-ci-lie'),
  duoTuTiShiCiCun: (wen) => ipcRenderer.invoke('duo-tu:ti-shi-ci-cun', { wen }),
  duoTuTiShiCiShan: (id) => ipcRenderer.invoke('duo-tu:ti-shi-ci-shan', { id }),
  // ★2026-11-20 图生文再生图：配置 / 识图 / 单独命名（服务端扣费）
  tuWenPeiZhi: () => ipcRenderer.invoke('tuwen:peizhi'),
  tuWenShiTu: (p) => ipcRenderer.invoke('tuwen:shi-tu', p),
  tuWenMingMing: (p) => ipcRenderer.invoke('tuwen:ming-ming', p),
  // ★2026-11-13 场景图生产套图：提示词预设（按板块三份）+ 导出项目表格
  // ★2026-11-16：按品类提示词后缀 key 分文件（tiShiCiKey；空 = 默认品类）
  taoTuTiShiDu: (banKuai, tiShiCiKey) => ipcRenderer.invoke('tao-tu:ti-shi-ci-lie', { banKuai, tiShiCiKey }),
  taoTuTiShiCun: (banKuai, wen, biaoTi, tiShiCiKey) => ipcRenderer.invoke('tao-tu:ti-shi-ci-cun', { banKuai, wen, biaoTi, tiShiCiKey }),
  taoTuTiShiShan: (banKuai, id, tiShiCiKey) => ipcRenderer.invoke('tao-tu:ti-shi-ci-shan', { banKuai, id, tiShiCiKey }),
  // ★2026-11-13【场景图提示词库】后台那批（只回 id + 名称，内容不下发）+ AI 生成一条场景图提示词
  // ★2026-11-16：按品类（pinLei）取；AI 生成也按品类
  taoTuChangJingLie: (pinLei) => ipcRenderer.invoke('tao-tu:chang-jing-lie', { pinLei }),
  taoTuChangJingAi: (can) => ipcRenderer.invoke('tao-tu:ai-sheng-cheng', can),
  // ★2026-11-16 套图「导出模式 × 品类」配置（主进程拉服务端 + 本地缓存）
  taoTuPeiZhi: (qiangZhi) => ipcRenderer.invoke('tao-tu:pei-zhi', { qiangZhi }),
  // ★2026-11-16 套图「插件化」：只返回绑定给当前用户的插件；提示词正文永不下发。
  taoTuChaJianLie: (qiangZhi) => ipcRenderer.invoke('tao-tu-cha-jian:lie-biao', { qiangZhi }),
  taoTuChaJianTiShiCi: (key) => ipcRenderer.invoke('tao-tu-cha-jian:ti-shi-ci-lie', { key }),
  taoTuChaJianTiShiCiCun: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ti-shi-ci-cun', can),
  taoTuChaJianTiShiCiShan: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ti-shi-ci-shan', can),
  taoTuChaJianRenWuXinJian: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-xin-jian', can),
  taoTuChaJianRenWuCha: (renWuHao) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-cha', { renWuHao }),
  taoTuChaJianRenWuPiLiang: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-pi-liang', can),
  taoTuChaJianRenWuChongQi: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-chong-qi', can),
  // ★2026-11-22 单图补跑（服务端联动下游）
  taoTuChaJianRenWuBuPao: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-bu-pao', can),
  // ★2026-11-22 失败步骤单独重跑
  taoTuChaJianRenWuChongShiBuZhou: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-chong-shi-bu-zhou', can),
  // ★2026-11-22 客户上传标题 txt（永久替换插件标题池）
  taoTuChaJianShangChuanBiaoTi: (can) => ipcRenderer.invoke('tao-tu-cha-jian:shang-chuan-biao-ti', can),
  taoTuChaJianRenWuQuXiao: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-qu-xiao', can),
  taoTuChaJianRenWuChongShiMing: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-chong-shi-ming', can),
  taoTuChaJianRenWuDaoChu: (can) => ipcRenderer.invoke('tao-tu-cha-jian:ren-wu-daochu', can),
  taoTuDaoChuBiaoGe: (can) => ipcRenderer.invoke('tao-tu:dao-chu-biao-ge', can),
  taoTuDaoChuXlsx: (can) => ipcRenderer.invoke('tao-tu:dao-chu-xlsx', can),
  // ★2026-11-15 套图「手提袋」：图片平铺复制 + xlsx（渲染层生成文件名/表格内容）
  taoTuDaoChuShouTiDai: (can) => ipcRenderer.invoke('tao-tu:dao-chu-shou-ti-dai', can),
  // ★2026-10-17【文生图】选/解析表格文件（xlsx/xls/csv/tsv）→ { lu, ming, hang: 二维数组 }。
  //   传 lu = 直接解析那个路径（表格被拖进来时用）；不传 = 弹选择框。取消返回 null。
  jieXiBiaoGe: (lu) => ipcRenderer.invoke('biaoGe:jieXi', { lu }),
  isNetworkPath: (targetPath) => ipcRenderer.invoke('wei:is-network-path', { targetPath }),
  inspectFolder: (sourceFolder) => ipcRenderer.invoke('wei:inspect', { sourceFolder }),
  // ★2026-10-17 P9 自动补传：批量判断这些路径还在不在盘上（只读）；返回**同序布尔数组**。
  wenJianCunZaiMen: (luMen) => ipcRenderer.invoke('wei:wenjian-cunzai', { luMen }),
  downloadImage: (url, savePath, qiWangSize, qiangZhi, qiangZhiPng, touMing) => ipcRenderer.invoke('tu:xiazai', { url, savePath, qiWangSize, qiangZhi, qiangZhiPng, touMing }),
  // ★2026-11-22 套图生产图后处理：原地去白底（quBaiDi）+ 生成镜像图（jingXiangLu，宽×2）。
  taoTuShengChanChuLi: (can) => ipcRenderer.invoke('taotu:shengchan-chuli', can),
  // yanTou：需要额外校验"文件头是不是真图片"的路径子集（C3 用；只传"还没标记已下载"的那些，省 IO）
  // keKuoZhan（★2026-10-09）：允许"换扩展名再找一遍"的路径子集。不传 = 老行为（全都试）。
  //   没下过盘的图不可能以别的扩展名躺在盘上，无脑试 7 种扩展名会把 stat 次数乘以 8 —— 网络盘上就是"一键下载一直转圈"。
  // qiangZhi（★2026-10-17）：手动「一键下载/重新下载」时传 true —— 主进程会清掉盘点会话缓存，
  //   以磁盘当前真实情况为准（自动轮询则命中缓存，省掉每 10 秒几千次重复 stat）。
  pandianWenJian: (paths, yanTou, keKuoZhan, qiangZhi) => ipcRenderer.invoke('tu:pandian-wenjian', { paths, yanTou, keKuoZhan, qiangZhi }),
  deleteFile: (filePath) => ipcRenderer.invoke('tu:shanChu-wenJian', { filePath }),
  // 清理「已知的多余残留」（方案 A）：只删文件、跳过 baoLiu、走回收站
  shanCanLiu: (luMen, baoLiu) => ipcRenderer.invoke('tu:shan-canliu', { luMen, baoLiu }),
  // 压缩一张图并落盘到「压缩图\<任务id>\原图|结果\」：上传图床与界面预览都复用这一份
  yasuoTu: (can) => ipcRenderer.invoke('tu:yasuo-tu', can),
  // 删任务时清掉它的压缩图目录
  shanChuYaSuoTu: (taskId) => ipcRenderer.invoke('tu:shanchu-yasuotu', { taskId }),
  shanChuBackendRenWu: (taskIds, bianHao) => ipcRenderer.invoke('tu:shanchu-houduan-renwu', { taskIds, bianHao }),
  // 回收站：列出最近 N 天（默认 3 天）删掉的任务 / 把删掉的任务还原回来
  huiShouZhan: (days) => ipcRenderer.invoke('tu:huishouzhan', { days }),
  huiFuRenWu: (bianHaoMen) => ipcRenderer.invoke('tu:huifu-renwu', { bianHaoMen }),
  // ★2026-09-29：回收站还原后被停住的任务，用户点「开始任务」→ 解除服务端暂停位
  renWuJiXu: (bianhao) => ipcRenderer.invoke('tu:renwu-jixu', { bianhao }),
  imageDataUrl: (filePath) => ipcRenderer.invoke('image:data-url', filePath),
  // ⚠️ 预览用本地 file:// 路径而非 base64：让 Chromium 自己做磁盘缓存，避免几千张 base64 常驻渲染进程内存（低内存机器越下越慢）
  imageLocalUrl: (filePath) => ipcRenderer.invoke('image:local-url', filePath),
  // 命名 / 审核：服务端判失败的重试（leiXing 'he_ming' = 服务器统一审核命名那套）
  msChongShi: (shu) => ipcRenderer.invoke('api:ms-chongshi', shu),
  // ★ 事后补做 / 重做「审核 + 命名」（2026-09-17 新增，给保留的「命名+审核」入口用）：
  //   taskIds 传生图任务号（一次最多 100 个），提示词两段至少传一个；
  //   客户端不上传图片，服务端自己从库里取结果图去排队做（不再走"传图床 + 提交 + 轮询"那条老链）。
  buZuoShenMing: (can) => ipcRenderer.invoke('tu:buzuo-shenming', can),
  // 重命名本地结果图（命名后回写记录用）
  wenJianChongMing: (can) => ipcRenderer.invoke('wenjian:chongming', can),
  // 审核后归档：把图挪进目标文件夹（低风险/高风险 或 合格/不合格），文件名保持不变
  zhengLiTuPian: (can) => ipcRenderer.invoke('tu:zhengli-tupian', can),
  // 建目录（纯建目录、不碰文件）：建项目时先建好「合格」「不合格」两个子文件夹
  jianMuLu: (can) => ipcRenderer.invoke('wenjian:jian-mulu', can),
  revealPath: (targetPath) => ipcRenderer.invoke('system:reveal', targetPath),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // 本地持久化
  taskLoadAll: () => ipcRenderer.invoke('mem:task-load-all'),
  // ★2026-10-01：只读一个任务（跑图工具刷进度用，别为一条任务把全部任务文件读一遍）
  taskLoadOne: (id) => ipcRenderer.invoke('mem:task-load-one', { id }),
  taskSyncServer: () => ipcRenderer.invoke('mem:task-sync-server'),
  // 检查目录能不能写（换电脑后任务里存的下载目录多半已失效 → 提前问用户要新目录）
  jianChaMuLu: (lu) => ipcRenderer.invoke('mem:jiancha-mulu', { lu }),
  taskSave: (task) => ipcRenderer.invoke('mem:task-save', { task }),
  // 批量落盘（R3）：一次合并写 N 个任务，替代 N 次单个 taskSave（每次都是一次整份文件的读+写）
  taskSaveBatch: (tasks) => ipcRenderer.invoke('mem:task-save-batch', { tasks }),
  taskDelete: (id) => ipcRenderer.invoke('mem:task-delete', { id }),
  // ★2026-10-01 补：读回"本机删过哪些任务"（磁盘墓碑 → 内存集合）。
  // ⚠️ 之前这层漏了，渲染层 App.tsx 调 `window.desktop.yiShanChuIds()` 得 undefined → 抛错被 `.catch` 吞掉
  //    → 重登 / 切账号 / 重启后墓碑集合装不回来 → 晚到的轮询回包会把已删任务重新写回（"幽灵卡"回归）。
  yiShanChuIds: () => ipcRenderer.invoke('mem:yishanchu-ids'),
  // 运行台账：追加事件 / 读回（排查"这张图请求了几次、用过哪些 URL、何时重试过"）
  rizhiTian: (renWuId, shiJian) => ipcRenderer.invoke('rizhi:tian', { renWuId, shiJian }),
  rizhiDu: (renWuId, zuiHou) => ipcRenderer.invoke('rizhi:du', { renWuId, zuiHou }),
  // 本地配置（config/peizhi.json）：**整份原样透传**——新增配置项不用改这两行，
  // 传什么键就落什么键（例：2026-09-17 新增的 yao_ming_ming / yao_shen_he ——「命名 / 审核」两个勾选的记忆）
  duBenDiPeiZhi: () => ipcRenderer.invoke('wei:pei-du'),
  xieBenDiPeiZhi: (shu) => ipcRenderer.invoke('wei:pei-xie', { shu }),
  zidingyiHuaShuList: () => ipcRenderer.invoke('huashu:zidingyi-list'),
  zidingyiHuaShuSave: (h) => ipcRenderer.invoke('huashu:zidingyi-save', { h }),
  zidingyiHuaShuDelete: (localId) => ipcRenderer.invoke('huashu:zidingyi-delete', { localId }),
  // ★2026-10-02「AI 生成话术」：走我们服务器（不是卡密直连）—— 要扣得到费。
  // ⚠️ 内置参考话术**不下发客户端**（老板拍板），所以没有"取内置话术"这个口子。
  huashuAiPeiZhi: () => ipcRenderer.invoke('huashu:ai-peizhi'),
  huashuAiShengCheng: (can) => ipcRenderer.invoke('huashu:ai-sheng-cheng', can),
  // 禁止复制开关（那个弹窗里任何文字都不许复制）：拦 Ctrl+C 在主进程做，见 main.cjs 的 jinZhiFuZhi
  hsaiJinZhiFuZhi: (can) => ipcRenderer.invoke('hsai:jinzhi-fuzhi', can),
  // ★2026-10-20「AI 生成印花提示词」（文生图前置 · 可选）：同样走我们服务器（要扣费）。
  // ⚠️ 服务端不下发任何提示词模板相关内容，界面上也不许出现相关字样。
  tishiAiPeiZhi: () => ipcRenderer.invoke('tishi:ai-peizhi'),
  tishiAiShengCheng: (can) => ipcRenderer.invoke('tishi:ai-sheng-cheng', can),

  // ==================== ★ AI 对话（2026-11-21）====================
  // 文本流式 + 画图 + 记录。流式事件：duihua:delta / duihua:done / duihua:error。
  duiHuaPeiZhi: () => ipcRenderer.invoke('duihua:peizhi'),
  duiHuaJiLu: () => ipcRenderer.invoke('duihua:jilu'),
  duiHuaTupian: (can) => ipcRenderer.invoke('duihua:tupian', can),
  duiHuaCunTu: (can) => ipcRenderer.invoke('duihua:cun-tu', can),
  duiHuaBaoCunTu: (can) => ipcRenderer.invoke('duihua:baocun-tu', can),
  duiHuaLiuShi: (can) => ipcRenderer.invoke('duihua:liushi', can),
  duiHuaTingZhi: (id) => ipcRenderer.invoke('duihua:tingzhi', id),
  onDuiHuaDelta: (cb) => {
    const f = (_e, d) => cb(d)
    ipcRenderer.on('duihua:delta', f)
    return () => ipcRenderer.removeListener('duihua:delta', f)
  },
  onDuiHuaDone: (cb) => {
    const f = (_e, d) => cb(d)
    ipcRenderer.on('duihua:done', f)
    return () => ipcRenderer.removeListener('duihua:done', f)
  },
  onDuiHuaError: (cb) => {
    const f = (_e, d) => cb(d)
    ipcRenderer.on('duihua:error', f)
    return () => ipcRenderer.removeListener('duihua:error', f)
  },

  // 窗口
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  // ★2026-11-21 无边框窗口的边缘缩放：渲染层拖四条边/四个角 → 这里改真实窗口大小
  getWindowBounds: () => ipcRenderer.invoke('window:get-bounds'),
  setWindowBounds: (b) => ipcRenderer.invoke('window:set-bounds', b),

  // 在线更新：下载安装包 + 自动安装
  // ★2026-11-08：下载与安装拆成两步 —— 下载完先返回，渲染层等"上传全部完成"后再调 anzhuangGengXin。
  gengXinXiaZai: (url, banBen) => ipcRenderer.invoke('update:xiazai', { url, banBen }),
  anzhuangGengXin: () => ipcRenderer.invoke('update:anzhuang'),
  shangChuanZhongShu: () => ipcRenderer.invoke('upload:huo'),
  zlZhengZaiPao: () => ipcRenderer.invoke('system:zl-zheng-zai-pao'),
  onGengXinJinDu: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('update:progress', h)
    return () => ipcRenderer.removeListener('update:progress', h)
  },

  // 下载速度实时推送
  onXiaZaiSudu: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('xiazai:sudu', h)
    return () => ipcRenderer.removeListener('xiazai:sudu', h)
  },

  // ★2026-10-17 主页「压缩进度」：主进程每压完一张原图推一笔（带 taskId 归属），渲染层自己按任务计数。
  // 为什么单独有这条：渲染层原来只看得见"整张原图传完"，拆不出"压缩到哪了"。
  onTuchuangYaSuoWan: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('tuchuang:ya-suo-wan', h)
    return () => ipcRenderer.removeListener('tuchuang:ya-suo-wan', h)
  },

  // ★ 系统工具 · 自动分图（2026-09-27）：扫目录出清单 → 渲染层算计划 → 回传计划执行
  fenTuSao: (gen) => ipcRenderer.invoke('gongju:fen-tu-sao', { gen }),
  fenTuZhiXing: (xiangMu) => ipcRenderer.invoke('gongju:fen-tu-zhi-xing', { xiangMu }),
  fenTuTing: () => ipcRenderer.invoke('gongju:fen-tu-ting'),
  onFenTuJinDu: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('fentu:jindu', h)
    return () => ipcRenderer.removeListener('fentu:jindu', h)
  },

  // ★ 系统工具 · 图片尺寸校对（2026-11-09）：渲染层给"文件夹 + 目标宽高"，主进程负责缩放/裁剪/写盘
  chiCunJiaoDui: (can) => ipcRenderer.invoke('gongju:chi-cun-jiao-dui', can),
  chiCunTing: () => ipcRenderer.invoke('gongju:chi-cun-ting'),
  onChiCunJinDu: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('chicun:jindu', h)
    return () => ipcRenderer.removeListener('chicun:jindu', h)
  },

  // ★2026-11-22 系统工具 · 批量加文案（复制任务目录，在副本上贴左上/右上文字）
  jiaWenAn: (can) => ipcRenderer.invoke('gongju:jia-wen-an', can),
  jiaWenAnTing: () => ipcRenderer.invoke('gongju:jia-wen-an-ting'),
  onJiaWenAnJinDu: (cb) => {
    const h = (_e, data) => cb(data)
    ipcRenderer.on('wenan:jindu', h)
    return () => ipcRenderer.removeListener('wenan:jindu', h)
  },
  jiaWenAnFuZhi: (can) => ipcRenderer.invoke('gongju:jia-wen-an-fu-zhi', can),
  duTuDataUrl: (can) => ipcRenderer.invoke('gongju:du-tu-data', can),
  xieTuData: (can) => ipcRenderer.invoke('gongju:xie-tu-data', can),

  // 代理配置
  duDaiLi: () => ipcRenderer.invoke('daili:du'),
  daiLiZhuangTai: () => ipcRenderer.invoke('daili:zhuangtai'),
  daiLiSaoMiao: () => ipcRenderer.invoke('daili:sao-miao'),
  xieDaiLi: (daiLi) => ipcRenderer.invoke('daili:xie', { daiLi }),
  // ★2026-10-26：下载是否走系统代理（默认关 = 上传/下载一律直连）
  duXiTongDaiLi: () => ipcRenderer.invoke('daili:xi-tong-du'),
  xieXiTongDaiLi: (kai) => ipcRenderer.invoke('daili:xi-tong-xie', { kai }),

  // ★2026-11-07 图片加速设置（本地覆盖服务端下发的加速域名/端口/开关）
  duJiaSu: () => ipcRenderer.invoke('jiasu:du'),
  xieJiaSu: (can) => ipcRenderer.invoke('jiasu:xie', can),
})