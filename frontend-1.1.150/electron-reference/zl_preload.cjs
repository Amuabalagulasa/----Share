// preload：渲染层与主进程之间唯一的桥。只暴露白名单方法，不暴露 ipcRenderer 本体。
const { contextBridge, ipcRenderer, webUtils } = require('electron')
const jiao = (c, ...a) => ipcRenderer.invoke(c, ...a)

contextBridge.exposeInMainWorld('desktop', {
  // 模式切换（回业务模式；当前窗口由业务主进程统一隐藏）
  qieHuanMoshi: () => ipcRenderer.invoke('moshi:qie-huan', 'ye_wu'),
  // 应用 / 窗口
  xinXi: () => jiao('zl:app:xin-xi'),
  sheZhiZhengZaiPao: (v) => jiao('zl:app:zheng-zai-pao', v),
  zuiXiaoHua: () => jiao('zl:app:zui-xiao-hua'),
  zuiDaHua: () => jiao('zl:app:zui-da-hua'),
  guanBi: () => jiao('zl:app:guan-bi'),
  zhiLianMoRen: () => jiao('zl:app:zhi-lian-mo-ren'),
  fuWuMoRen: () => jiao('zl:app:fu-wu-mo-ren'),

  // 设置 / Key
  duPeiZhi: () => jiao('zl:peizhi:du'),
  xiePeiZhi: (patch) => jiao('zl:peizhi:xie', patch),
  miYaoZhuangTai: () => jiao('zl:miyao:zhuang-tai'),
  xieMiYao: (patch) => jiao('zl:miyao:xie', patch),

  // 登录
  dengLuZhuangTai: () => jiao('zl:auth:zhuang-tai'),
  dengLu: (yonghuMing, miMa) => jiao('zl:auth:denglu', { yonghuMing, miMa }),
  jiaoYanDengLu: () => jiao('zl:auth:jiao-yan'),
  tuiChu: () => jiao('zl:auth:tuichu'),
  // 统一登录：业务模式写入/清除 token 后，主进程会发这个事件让直连重新核对登录态。
  jianTingDengLu: (cb) => {
    const fn = () => cb()
    ipcRenderer.on('zl:auth:bian-hua', fn)
    return () => ipcRenderer.removeListener('zl:auth:bian-hua', fn)
  },

  // 内置话术
  huaShuLieBiao: () => jiao('zl:huashu:lie-biao'),
  yiShengDuo: () => jiao('zl:huashu:yi-sheng-duo'),
  // 自定义话术（只存本机；内置正文永远不返回）
  ziHuaShuLie: () => jiao('zl:huashu:zi-lie'),
  ziHuaShuCun: (h) => jiao('zl:huashu:zi-cun', h),
  ziHuaShuShan: (id) => jiao('zl:huashu:zi-shan', id),
  fangXiangChi: () => jiao('zl:neizhi:fang-xiang-chi'),
  mingShenMoRen: () => jiao('zl:neizhi:ming-shen-mo-ren'),
  xiTongZiYuan: () => jiao('zl:xitong:zi-yuan'),

  // 文件
  xuanZeMuLu: () => jiao('zl:wen-jian:xuan-ze-mu-lu'),
  // ★2026-11-06 多图图生图：一次多选图片
  xuanZeTuPian: () => jiao('zl:wen-jian:xuan-ze-tu-pian'),
  jianChaDuoTuMuLu: (lu) => jiao('zl:duo-tu:jian-cha-mu-lu', { lu }),
  beiYongDuoTuMuLu: () => jiao('zl:duo-tu:bei-yong-mu-lu'),
  // ★2026-11-06 多图图生图提示词库（两模式共用同一份文件）
  duoTuTiShiCiLie: () => jiao('zl:duo-tu:ti-shi-ci-lie'),
  duoTuTiShiCiCun: (wen) => jiao('zl:duo-tu:ti-shi-ci-cun', { wen }),
  duoTuTiShiCiShan: (id) => jiao('zl:duo-tu:ti-shi-ci-shan', { id }),
  xuanZeWenJian: (guoLu) => jiao('zl:wen-jian:xuan-ze-wen-jian', { guoLu }),
  saoMiao: (lu, baoHanZiMuLu) => jiao('zl:wen-jian:sao-miao', { lu, baoHanZiMuLu }),
  // Electron 32+ 删了 File.path：拖拽进来的文件/文件夹必须用 webUtils 取真实路径。
  wenJianLu: (f) => {
    try { return webUtils.getPathForFile(f) || (f && f.path) || '' } catch { return (f && f.path) || '' }
  },
  duTiShiCi: (lu) => jiao('zl:wen-jian:du-ti-shi-ci', lu),
  daKaiLuLu: (lu) => jiao('zl:wen-jian:da-kai', lu),

  // 出图 / 下载 / 落盘
  chuTu: (can) => jiao('zl:tu:chu-tu', can),
  xiaZaiTu: (can) => jiao('zl:tu:xia-zai', can),
  // 压缩真正完成时由主进程推送（界面“压缩进度”按张推进）
  jianTingYaSuo: (cb) => {
    const fn = (_e, x) => cb(x)
    ipcRenderer.on('zl:tu:ya-suo-wan', fn)
    return () => ipcRenderer.removeListener('zl:tu:ya-suo-wan', fn)
  },
  luoPan: (tempLu, muLu, wenJianMing) => jiao('zl:tu:luo-pan', { tempLu, muLu, wenJianMing }),
  fuZhiWenJian: (yuanLu, muLu, wenJianMing) => jiao('zl:wen-jian:fu-zhi', { yuanLu, muLu, wenJianMing }),
  gaiMingWenJian: (yuanLu, xinLu) => jiao('zl:wen-jian:gai-ming', { yuanLu, xinLu }),

  // 文本
  mingMing: (can) => jiao('zl:wen:ming-ming', can),
  heMing: (can) => jiao('zl:wen:he-ming', can),
  shenHe: (can) => jiao('zl:wen:shen-he', can),
  shengChengTiShiCi: (can) => jiao('zl:wen:sheng-cheng-ti-shi-ci', can),

  // 任务
  quHao: () => jiao('zl:renwu:qu-hao'),
  lieRenWu: () => jiao('zl:renwu:lie-biao'),
  baoCunRenWu: (renwu) => jiao('zl:renwu:bao-cun', renwu),
  shanChuRenWu: (id) => jiao('zl:renwu:shan-chu', id),

  // 日志
  xieRiZhi: (x) => jiao('zl:rizhi:xie', x),
  daoChuRiZhi: (x) => jiao('zl:rizhi:dao-chu', x),
})
