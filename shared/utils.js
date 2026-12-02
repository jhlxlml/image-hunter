/* ==========================================================================
 * ImageHunter — shared/utils.js
 * 纯函数工具集：URL 处理、srcset 解析、文件名生成、格式化、并发控制
 * ========================================================================== */
(function () {
  'use strict';

  const IH = (globalThis.IH = globalThis.IH || {});
  if (IH.U) return;

  const C = IH.C;
  const IMAGE_EXT = C.IMAGE_EXT;

  /* ------------------------------------------------------------------ *
   * URL
   * ------------------------------------------------------------------ */

  /** 把相对地址补全为绝对地址；失败返回 null */
  function absUrl(raw, base) {
    if (!raw) return null;
    const s = String(raw).trim().replace(/^['"]|['"]$/g, '');
    if (!s) return null;
    if (/^(data|blob|filesystem):/i.test(s)) return s;
    if (/^(https?|ftp):/i.test(s)) return s;
    if (s.startsWith('//')) return 'https:' + s;
    try {
      return new URL(s, base || (typeof location !== 'undefined' ? location.href : undefined)).href;
    } catch (e) {
      return null;
    }
  }

  /**
   * URL 规范化，用于去重：
   * 去掉 fragment、排序查询参数、统一协议大小写；data/blob URL 原样返回
   */
  function normalizeUrl(url) {
    if (!url) return '';
    if (/^(data|blob):/i.test(url)) return url;
    try {
      const u = new URL(url);
      u.hash = '';
      const keys = Array.from(u.searchParams.keys()).sort();
      const params = new URLSearchParams();
      for (const k of keys) {
        const vals = u.searchParams.getAll(k).slice().sort();
        for (const v of vals) params.append(k, v);
      }
      u.search = params.toString();
      let out = u.href;
      // 末尾斜杠统一
      if (out.endsWith('/') && u.pathname !== '/') out = out.slice(0, -1);
      return out;
    } catch (e) {
      return url;
    }
  }

  function isDataUrl(u) { return /^data:/i.test(u || ''); }
  function isBlobUrl(u) { return /^blob:/i.test(u || ''); }
  function isHttpUrl(u) { return /^https?:\/\//i.test(String(u || '').trim()); }
  function isOpenableUrl(u) { return isHttpUrl(u) || isBlobUrl(String(u || '').trim()); }

  /** 从 URL 推断扩展名（小写，不含点）；无法推断返回 '' */
  function extFromUrl(url) {
    if (!url) return '';
    if (isDataUrl(url)) {
      const m = url.match(/^data:image\/([a-z0-9.+-]+)/i);
      if (!m) return '';
      const sub = m[1].toLowerCase();
      if (sub === 'svg+xml') return 'svg';
      if (sub === 'jpeg') return 'jpg';
      if (sub === 'x-icon' || sub === 'vnd.microsoft.icon') return 'ico';
      return sub;
    }
    try {
      const pathname = new URL(url).pathname;
      const last = pathname.split('/').filter(Boolean).pop() || '';
      const dot = last.lastIndexOf('.');
      if (dot <= 0 || dot === last.length - 1) return '';
      const ext = last.slice(dot + 1).toLowerCase();
      return IMAGE_EXT.indexOf(ext) >= 0 ? ext : '';
    } catch (e) {
      return '';
    }
  }

  /** 粗略判断一个 URL 是否指向图片（看扩展名 / data url / 已知图床关键字） */
  function isProbablyImageUrl(url) {
    if (!url) return false;
    if (isDataUrl(url)) return /^data:image\//i.test(url);
    if (isBlobUrl(url)) return true;
    if (extFromUrl(url)) return true;
    // 无扩展名的 CDN 图片：常见关键字
    return /(?:^|[/_.-])(?:image|img|photo|pic|picture|thumb|avatar|cover|banner)(?:[/_.-]|\d)/i.test(url);
  }

  /* ------------------------------------------------------------------ *
   * srcset
   * ------------------------------------------------------------------ */

  /**
   * 解析 srcset 字符串
   * @returns {Array<{url:string, w:number, x:number}>}
   */
  function parseSrcset(srcset) {
    if (!srcset || typeof srcset !== 'string') return [];
    const out = [];
    // 按逗号切分，但要避免切到 URL 里的逗号（data: URL 内）
    const parts = srcset.split(/,(?![^(]*\))/);
    for (let part of parts) {
      part = part.trim();
      if (!part) continue;
      const segs = part.split(/\s+/);
      const url = segs[0];
      if (!url) continue;
      let w = 0, x = 0;
      for (let i = 1; i < segs.length; i++) {
        const d = segs[i];
        if (/^\d+(\.\d+)?w$/i.test(d)) w = parseFloat(d);
        else if (/^\d+(\.\d+)?x$/i.test(d)) x = parseFloat(d);
      }
      out.push({ url, w, x });
    }
    return out;
  }

  /** 取 srcset 里最大的那个 URL（优先按 w，其次按 x，再退回最后一个） */
  function pickLargestFromSrcset(srcset) {
    const list = parseSrcset(srcset);
    if (!list.length) return '';
    let best = list[0];
    let bestScore = -1;
    for (const item of list) {
      const score = item.w ? item.w * 1000 : (item.x ? item.x * 100 : 0);
      if (score >= bestScore) { bestScore = score; best = item; }
    }
    return best.url || '';
  }

  /* ------------------------------------------------------------------ *
   * CSS background-image 解析
   * ------------------------------------------------------------------ */

  /** 从 computed style 的 background-image / content 中抽出所有 url(...) 与 image-set(...) */
  function extractCssUrls(backgroundImage) {
    if (!backgroundImage || backgroundImage === 'none') return [];
    const out = [];
    const seen = new Set();
    const pushRaw = (raw) => {
      const s = (raw || '').trim();
      if (!s || /^data:image\/(?:gif|png);base64,R0lGOD/i.test(s)) return;
      if (!seen.has(s)) { seen.add(s); out.push(s); }
    };

    const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
    let m;
    while ((m = re.exec(backgroundImage)) !== null) {
      pushRaw(m[1] || m[2] || m[3] || '');
    }

    // 兼容 image-set("a.jpg" 1x, "b.jpg" 2x) 这类不带 url() 的简写形式
    const setRe = /(?:^|[^a-z-])(?:-webkit-)?image-set\(([^)]+)\)/gi;
    while ((m = setRe.exec(backgroundImage)) !== null) {
      const inner = m[1];
      const qRe = /(?:"([^"]+)"|'([^']+)')/g;
      let qm;
      while ((qm = qRe.exec(inner)) !== null) {
        pushRaw(qm[1] || qm[2] || '');
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 文件名
   * ------------------------------------------------------------------ */

  function sanitizeFilename(name) {
    let out = String(name || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+/, '')
      .replace(/[.\s]+$/, '');
    if (!out) out = 'image';
    if (out.length > 120) out = out.slice(0, 120);
    // Windows 保留名
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = '_' + out;
    return out;
  }

  function pad(n, len) {
    let s = String(n);
    while (s.length < (len || 3)) s = '0' + s;
    return s;
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2);
  }

  /**
   * 清洗**单层目录名**。
   *
   * 和 sanitizeFilename 的区别：非法/空白时返回 `''`（由调用方丢弃这一层），
   * 而不是兜底成 `image` —— 否则用户写个 `..` 或纯空格会凭空多出一个 `image/` 目录。
   */
  function sanitizeSegment(s) {
    let out = String(s == null ? '' : s)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+/, '')
      .replace(/[.\s]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = '_' + out;
    if (out.length > 80) out = out.slice(0, 80);
    return out;
  }

  /**
   * 把一段「子目录模板」渲染成安全的相对目录。
   *
   * 安全边界（chrome.downloads 会拒绝越界路径，这里先拦掉，避免下载直接失败）：
   *   - 反斜杠统一成 `/`，去掉开头的 `/`（绝对路径）
   *   - 丢掉空层、`.` 与 `..`（**不允许往上跳**）
   *   - 每层单独清洗，非法字符换成 `_`，盘符里的 `:` 因此也会被换掉
   *   - 最多 3 层，避免模板写飞了在下载目录里挖出深井
   *
   * @param {string} tpl 模板，支持 {host} {date} {index}
   * @param {object} cand {url, width, height}
   * @param {number} index 批量序号
   * @returns {string} 形如 `example.com/20260929`；无有效内容时返回 ''
   */
  function buildSubfolder(tpl, cand, index) {
    const raw = String(tpl == null ? '' : tpl);
    if (!raw.trim()) return '';
    const rendered = raw
      .replace(/\{host\}/g, rawHost(cand && cand.url) || '')
      .replace(/\{date\}/g, today())
      .replace(/\{index\}/g, index ? pad(index, 3) : '');
    return rendered
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .split('/')
      .map((s) => sanitizeSegment(s))
      .filter(Boolean)
      .slice(0, 3)
      .join('/');
  }

  /**
   * 根据 URL / 模板生成下载路径（相对下载目录，可能含子目录）
   * @param {object} cand  {url, width, height}
   * @param {object} settings
   * @param {number} index 批量序号（从 1 开始）
   */
  function buildFilename(cand, settings, index) {
    const url = cand.url || '';
    let base = '';
    let ext = extFromUrl(url);
    let host = '';

    if (isDataUrl(url)) {
      base = 'image';
      if (!ext) ext = 'png';
    } else {
      try {
        const u = new URL(url);
        host = u.hostname.replace(/^www\./, '');
        const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
        const dot = last.lastIndexOf('.');
        if (dot > 0) base = last.slice(0, dot);
        else base = last || host || 'image';
      } catch (e) {
        base = 'image';
      }
    }

    base = sanitizeFilename(base);
    if (!ext) ext = 'jpg';

    let name = (settings && settings.filenameTemplate) || '{name}.{ext}';
    name = name
      .replace(/\{name\}/g, base)
      .replace(/\{ext\}/g, ext)
      .replace(/\{index\}/g, index ? pad(index, 3) : '')
      .replace(/\{host\}/g, sanitizeFilename(host || 'image'))
      .replace(/\{w\}/g, cand.width ? String(cand.width) : '')
      .replace(/\{h\}/g, cand.height ? String(cand.height) : '')
      .replace(/\{date\}/g, today());

    // 保证有扩展名
    if (name.indexOf('.') < 0) name = name + '.' + ext;
    // 模板没带 {ext} 时，若结尾扩展名不是图片扩展名，补上
    const tailExt = (name.split('.').pop() || '').toLowerCase();
    if (IMAGE_EXT.indexOf(tailExt) < 0) name = name + '.' + ext;

    name = name.split('/').map((s) => sanitizeFilename(s)).join('/');
    const segments = name.split('/');
    segments[segments.length - 1] = sanitizeFilename(segments[segments.length - 1]);
    name = segments.join('/');

    // 批量下载时加序号前缀，保持下载顺序
    if (settings && settings.batchPrefix && index) {
      const segs = name.split('/');
      const last = segs[segs.length - 1];
      if (!new RegExp('^' + pad(index, 3) + '_').test(last)) {
        segs[segs.length - 1] = pad(index, 3) + '_' + last;
        name = segs.join('/');
      }
    }

    /* 保存到子目录（设置页的 subfolder）。放在最后拼，这样上面的序号前缀
       加的是**文件名**而不是目录名 —— 否则会变成 `001_站点名/照片.jpg`。 */
    const sub = buildSubfolder(settings && settings.subfolder, cand, index);
    if (sub) name = sub + '/' + name;

    return name;
  }

  /* ------------------------------------------------------------------ *
   * 格式化
   * ------------------------------------------------------------------ */

  function formatBytes(bytes) {
    if (bytes == null || isNaN(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return bytes + ' B';
    const units = ['KB', 'MB', 'GB'];
    let v = bytes / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ' + units[i];
  }

  function formatDim(w, h) {
    if (!w || !h) return '尺寸未知';
    return w + ' × ' + h;
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const p = (n) => pad(n, 2);
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function prettyHost(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }

  /** 取 URL 的原始主机名（**不**去掉 www.）—— 站点排除列表要按真实域名匹配 */
  function rawHost(url) {
    try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------------ *
   * 站点排除列表
   *
   * 一条记录 = 一个域名，匹配「它自己」+「它的所有子域名」：
   *   example.com   → example.com / www.example.com / img.example.com
   *   *.example.com → 同上（前导 `*.` 可写可不写，只为照顾习惯）
   * 也允许直接粘贴完整 URL（`https://example.com/a/b`），会自动取出域名。
   *
   * 刻意**不做**路径级 / 正则级匹配：域名是最小惊讶的选择，
   * 而且用户输入什么都一眼能看懂自己排除了什么。
   * ------------------------------------------------------------------ */

  /** 把用户输入（域名或完整 URL）规范化成可比较的域名；无法识别返回 '' */
  function normalizeHostPattern(input) {
    let p = String(input == null ? '' : input).trim().toLowerCase();
    if (!p) return '';
    // 允许直接粘贴地址
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(p)) {
      try { p = new URL(p).hostname; } catch (e) { return ''; }
    }
    // 允许 `example.com/foo` 这种没带协议的粘贴
    if (p.indexOf('/') >= 0) p = p.split('/')[0];
    if (p.indexOf('@') >= 0) p = p.split('@').pop();   // user@host
    if (p.indexOf(':') >= 0) p = p.split(':')[0];      // 带端口
    p = p.replace(/^\*\./, '').replace(/^\.+/, '').replace(/\.+$/, '');
    if (!p) return '';
    // 只接受形如 a.b 或 a.b.c 的域名；单段（如 localhost）也放行。
    // 「既没有点、也没有字母」的（例如用户手滑敲的 `42`）挡掉 ——
    // 这种输入只会变成一条谁也匹配不上的规则，不如当场不认。
    if (!/[a-z]/.test(p) && p.indexOf('.') < 0) return '';
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(p)) return '';
    return p;
  }

  /** 主机名是否命中某一条排除记录 */
  function hostMatches(host, pattern) {
    const h = String(host || '').toLowerCase().replace(/\.$/, '');
    const p = normalizeHostPattern(pattern);
    if (!h || !p) return false;
    return h === p || h.endsWith('.' + p);
  }

  /** 这个地址所在的站点是否被排除 */
  function isHostBlocked(url, list) {
    if (!Array.isArray(list) || !list.length) return false;
    const h = rawHost(url);
    if (!h) return false;
    for (const p of list) {
      if (hostMatches(h, p)) return true;
    }
    return false;
  }

  /** 清洗外部导入的排除列表：规范化、去重、限长 */
  function sanitizeBlockedHosts(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      const p = normalizeHostPattern(item);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
      if (out.length >= 200) break;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 设置导入
   * ------------------------------------------------------------------ */

  /**
   * 校验外部导入的自定义还原规则。
   * 正则不在这里编译（编译失败由 scanner 静默跳过），但结构必须先卡住，
   * 免得把脏数据写进设置、让设置页渲染出一堆空行。
   * @param {any} raw
   * @returns {Array<{pattern:string,flags:string,replace:string}>}
   */
  /* ------------------------------------------------------------------ *
   * 自定义正则的安全闸门（ReDoS）
   *
   * 为什么需要：`customRules` 里的 pattern 是**用户写的**，而它要匹配的字符串
   * （图片地址）是**网页给的**。网页可以塞一个几百字符的恶意 src，配上一个
   * `(a+)+$` 这样的正则，一次 `replace` 就能把 content script 卡死 ——
   * 那一帧的扩展彻底失联，用户只看到页面变卡、按钮没反应。
   *
   * JS 里**没法**给正则设执行时间上限（没有 timeout 参数，而且不可中断），
   * 所以只能在入口静态拒绝那几类会指数回溯的结构：
   *   1. 量词套量词：`(a+)+` `(a*)*` `(.+){2,}` —— 回溯量是乘出来的
   *   2. 量词套在「本身就能匹配空」的分组上：`(a?)+`
   *   3. 超大计数：`a{1,100000}`
   *   4. 反向引用配量词：`(\w+)\1+`
   *
   * 这是**启发式**，不是形式化证明（真判定要做正则 AST 分析）。
   * 配套的兜底是：调用点对**被匹配的字符串**长度设上限。
   * 两层一起才够 —— 任何一层单独都不该被当成保证。
   * ------------------------------------------------------------------ */

  /** 分组里已经带 * 或 +，分组外面又套一层量词 */
  const RE_NESTED_QUANT = /\((?:[^()\\]|\\.)*[*+](?:[^()\\]|\\.)*\)\s*(?:[*+]|\{\d+,\d*\})/;
  /** 分组里带 ? / *（可以匹配空），外面又套 * 或 + */
  const RE_EMPTY_ABLE = /\((?:[^()\\]|\\.)*(?:[?*]|\{\d*,\d*\})(?:[^()\\]|\\.)*\)\s*(?:[*+]|\{\d+,\d*\})/;
  const RE_BIG_COUNT = /\{\s*\d+\s*,\s*(\d+)\s*\}/;
  /** 「被量词修饰的、含 | 的分组」—— 用来检查分支是否互相重叠 */
  const RE_QUANT_GROUP = /\(([^()]*\|[^()]*)\)\s*(?:[*+]|\{\d+,\d*\})/g;

  /**
   * 被量词修饰的分支里，有没有「一条是另一条的前缀」。
   *
   * `(a|aa)+` 这种结构在匹配失败时会尝试 2^n 种切分方式 —— 它不含
   * 「量词套量词」，前面几条启发式都抓不到，但一样能把线程拖死。
   * 这里只比较**字面分支**的前缀关系（`(foo|bar)+` 是安全的，放行）；
   * 带元字符的分支按去转义后的字面比较，宁可漏放也不误杀常见写法。
   */
  function hasOverlappingAlternation(pattern) {
    RE_QUANT_GROUP.lastIndex = 0;
    let m;
    while ((m = RE_QUANT_GROUP.exec(pattern))) {
      const branches = m[1].split('|').map((s) => s.replace(/\\/g, ''));
      for (let i = 0; i < branches.length; i++) {
        for (let j = 0; j < branches.length; j++) {
          if (i === j) continue;
          if (branches[i] && branches[j] && branches[j].indexOf(branches[i]) === 0) return true;
        }
      }
    }
    return false;
  }

  /**
   * 这个正则看起来会不会把线程卡死。
   * @returns {boolean} true = 可以安全使用
   */
  function isSafePattern(pattern) {
    if (typeof pattern !== 'string') return false;
    if (!pattern.trim()) return false;
    // 太长的模式本身就难读，也更容易藏着坏结构
    if (pattern.length > 300) return false;
    if (RE_NESTED_QUANT.test(pattern)) return false;
    if (RE_EMPTY_ABLE.test(pattern)) return false;
    if (hasOverlappingAlternation(pattern)) return false;
    const big = RE_BIG_COUNT.exec(pattern);
    if (big && parseInt(big[1], 10) > 1000) return false;
    if (/\\[1-9]/.test(pattern) && /[*+]/.test(pattern)) return false;
    return true;
  }

  /**
   * 匹配自定义正则时，最多看这么长的地址。
   * 正常的图片地址远小于它；超长的多半是网页在灌数据。
   * 截断之后即使闸门漏了，回溯的规模也是有界的。
   */
  const PATTERN_INPUT_LIMIT = 2048;

  function clampForPattern(str) {
    const s = String(str == null ? '' : str);
    return s.length > PATTERN_INPUT_LIMIT ? s.slice(0, PATTERN_INPUT_LIMIT) : s;
  }

  function sanitizeCustomRules(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r) => r && typeof r === 'object' && typeof r.pattern === 'string' && r.pattern.trim())
      /* 危险的模式直接丢掉 —— 留着它等于给网页一个「让扩展卡死」的按钮。
         注意：这里丢的是**规则**，不是用户的数据文件；
         设置页在保存时也会用 isSafePattern 拦一次并给出提示。 */
      .filter((r) => isSafePattern(String(r.pattern).slice(0, 500)))
      .slice(0, 50)
      .map((r) => ({
        pattern: String(r.pattern).slice(0, 500),
        flags: typeof r.flags === 'string' && r.flags.trim() ? r.flags.trim().slice(0, 10) : 'i',
        replace: r.replace == null ? '' : String(r.replace).slice(0, 500)
      }));
  }

  /**
   * 把导入文件里的设置合并成一份「只含已知字段」的干净补丁。
   *
   * 这里单独处理 customRules / blockedHosts 有三个原因：
   *  1. 它们必须走各自的校验（正则结构 / 域名规范化），不能原样拷贝；
   *  2. 历史上 customRules 根本不在白名单里（当时 DEFAULT_SETTINGS 没有这个键），
   *     于是「导出 → 导入」一轮之后用户写的规则会全部静默消失；
   *  3. 两者都是数组，需要独立副本，不能和 DEFAULT_SETTINGS 共享引用。
   *
   * @param {any} incoming 导入文件里的 settings 对象
   * @param {object} defaults C.DEFAULT_SETTINGS
   * @returns {object} 可直接交给 Store.updateSettings 的补丁
   */
  function mergeImportedSettings(incoming, defaults) {
    const clean = {};
    if (!incoming || typeof incoming !== 'object') return clean;

    const special = { customRules: sanitizeCustomRules, blockedHosts: sanitizeBlockedHosts };

    for (const k of Object.keys(defaults || {})) {
      if (Object.prototype.hasOwnProperty.call(special, k)) continue;  // 单独校验，见下
      if (Object.prototype.hasOwnProperty.call(incoming, k)) clean[k] = incoming[k];
    }

    // 文件里没带这个字段时保持现状，不要顺手清空用户已有的内容
    for (const k of Object.keys(special)) {
      if (Object.prototype.hasOwnProperty.call(incoming, k)) clean[k] = special[k](incoming[k]);
    }
    return clean;
  }

  /* ------------------------------------------------------------------ *
   * 函数工具
   * ------------------------------------------------------------------ */

  function debounce(fn, wait) {
    let t = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), wait);
    };
  }

  function rafThrottle(fn) {
    let scheduled = false, lastArgs = null, lastSelf = null;
    return function () {
      lastArgs = arguments; lastSelf = this;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        fn.apply(lastSelf, lastArgs);
      });
    };
  }

  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

  function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  /** 轻量同步哈希（FNV-1a 32bit，转 16 进制）—— 用于无法用 SubtleCrypto 的场景 */
  function quickHash(str) {
    let h = 0x811c9dc5;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  /** SHA-256（需要安全上下文，请在扩展页 / Service Worker 中调用） */
  async function sha256hex(str) {
    if (globalThis.crypto && globalThis.crypto.subtle) {
      const buf = new TextEncoder().encode(str);
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return quickHash(str) + quickHash(str + '#salt');
  }

  /* ------------------------------------------------------------------ *
   * 并发控制器
   * ------------------------------------------------------------------ */

  /**
   * 创建一个并发受限的执行器
   * @param {number} max 最大并发
   * @returns {(task: () => Promise<any>) => Promise<any>}
   */
  function createLimiter(max) {
    const limit = Math.max(1, max | 0);
    let active = 0;
    const queue = [];

    function next() {
      if (active >= limit || !queue.length) return;
      const job = queue.shift();
      active++;
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject)
        .then(() => { active--; next(); });
    }

    return function run(task) {
      return new Promise((resolve, reject) => {
        queue.push({ task, resolve, reject });
        next();
      });
    };
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  /* ------------------------------------------------------------------ *
   * DOM / 其他
   * ------------------------------------------------------------------ */

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 带超时的 fetch */
  async function fetchWithTimeout(url, options, timeout) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout || 8000);
    try {
      return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
    } finally {
      clearTimeout(t);
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  /* ------------------------------------------------------------------ *
   * 有上限地读响应体
   *
   * 为什么不能直接 `await res.blob()`：
   *
   * 1. **它会先把整个响应体读完再交给你**。也就是说「检查大小」这一步
   *    永远发生在**内存已经吃掉之后** —— 遇到一个 2GB 的响应，
   *    检查代码还没跑到，标签页/Service Worker 已经先被撑爆了。
   *    必须先读 `content-length`，再边读边计数，超了就当场掐掉。
   *
   * 2. **它没有时间上限**。`fetchWithTimeout` 的 setTimeout 在 `fetch()`
   *    resolve 时（也就是**响应头到了**）就 clearTimeout 了，
   *    之后慢慢吐 body 的服务器可以无限期挂着 —— 连接不释放、
   *    Promise 永远不 settle。所以这里要一个**整体读取截止时间**。
   *
   * 3. **它不看 MIME**。图床在出错时经常回一个 200 + text/html 的错误页，
   *    直接存下来就是一张「打不开的 .jpg」。按白名单拦一道。
   *
   * 失败时抛的 Error 带 `code`（too-big / bad-mime / read-timeout），
   * 调用方据此给用户一句人话，而不是把 'AbortError' 原样甩到气泡上。
   * ------------------------------------------------------------------ */

  /** 读响应体，带上限、截止时间与 MIME 白名单 */
  async function readBodyLimited(res, opts) {
    opts = opts || {};
    const maxBytes = opts.maxBytes || 16 * 1024 * 1024;
    const timeoutMs = opts.timeoutMs || 20000;
    const allowMime = opts.allowMime || null;

    const header = (name) => {
      try { return (res.headers && res.headers.get(name)) || ''; } catch (e) { return ''; }
    };
    const mime = header('content-type');
    const fail = (code, extra) => {
      const e = new Error(code + (extra ? ': ' + extra : ''));
      e.code = code;
      return e;
    };

    if (allowMime && !allowMime(mime)) throw fail('bad-mime', mime);

    /* 先看声明的大小。这一步能在**一个字节都不读**的情况下挡掉绝大多数超大响应。 */
    const declared = parseInt(header('content-length'), 10);
    if (isFinite(declared) && declared > maxBytes) throw fail('too-big', declared + ' > ' + maxBytes);

    // 没有流式 body 可读（老环境 / 测试桩）→ 退回 blob()，但大小照样要查
    if (!res.body || typeof res.body.getReader !== 'function') {
      const blob = await res.blob();
      if (blob.size > maxBytes) throw fail('too-big', blob.size + ' > ' + maxBytes);
      return { blob, bytes: blob.size, mime: mime || blob.type || '' };
    }

    const reader = res.body.getReader();
    const deadline = Date.now() + timeoutMs;
    const chunks = [];
    let total = 0;

    try {
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) throw fail('read-timeout', timeoutMs + 'ms');
        const step = await readOnce(reader, left, fail);
        if (step.done) break;
        const chunk = step.value;
        total += chunk && chunk.byteLength ? chunk.byteLength : 0;
        if (total > maxBytes) throw fail('too-big', total + ' > ' + maxBytes);
        chunks.push(chunk);
      }
    } catch (e) {
      /* 无论因为什么放弃，都要**主动取消**读取 —— 否则浏览器会继续把
         响应体收完（白白占带宽），连接也不释放。这是 Range 探测那条
         路径上尤其容易漏掉的一步。 */
      try { await reader.cancel(); } catch (e2) { /* ignore */ }
      throw e;
    }

    return { blob: new Blob(chunks, { type: mime || '' }), bytes: total, mime };
  }

  /** 读一块，超时就 reject（reader.read() 本身没有超时参数） */
  function readOnce(reader, ms, fail) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(fail('read-timeout', ms + 'ms'));
      }, ms);
      reader.read().then(
        (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); },
        (e) => { if (settled) return; settled = true; clearTimeout(timer); reject(e); }
      );
    });
  }

  /** 这个 MIME 能不能当图片收下。空值放行（很多 CDN 干脆不给）。 */
  function isImageMime(type) {
    const t = String(type || '').split(';')[0].trim().toLowerCase();
    if (!t) return true;
    if (t.indexOf('image/') === 0) return true;
    // 有些图床/对象存储就发这个，内容确实是图；大小上限仍然兜着
    return t === 'application/octet-stream';
  }

  /** 下载一份数据为文件（在扩展页中使用） */
  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* ------------------------------------------------------------------ *
   * 与 Service Worker 通信
   * ------------------------------------------------------------------ */

  /** 向 background 发消息，永不 reject，统一返回 { ok, ... } */
  function sendToBg(message) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: '扩展上下文不可用' });
        return;
      }
      try {
        chrome.runtime.sendMessage(message, (res) => {
          const err = chrome.runtime.lastError;
          if (err) { resolve({ ok: false, error: err.message || String(err) }); return; }
          resolve(res === undefined ? { ok: false, error: '无响应' } : res);
        });
      } catch (e) {
        resolve({ ok: false, error: String((e && e.message) || e) });
      }
    });
  }

  /** 把扩展内的资源转成可访问 URL */
  function extUrl(path) {
    try { return chrome.runtime.getURL(path); } catch (e) { return path; }
  }

  /**
   * 创建一个带 Shadow DOM 的宿主元素，并注入扩展的页内 UI 样式。
   * 这样页内 UI 与宿主页面样式完全隔离，互不污染。
   *
   * 注入**两张**样式表，顺序不能反：
   *   1. shared/theme.css  —— 里面那段 `:host, .ih-root { --ih-*: var(--共享token) }`
   *      的映射必须先进来，overlay.css 里 var(--ih-*) 才取得到值。
   *      （--primary 这些 token 本身写在 :root 上，会**继承**穿过 shadow 边界，
   *      所以不需要把整份 :root 再抄一遍；但 --ih-* 这一层是 shadow 内的别名，
   *      必须显式注入。）
   *   2. content/overlay.css —— 组件样式
   * 反过来的话页面 UI 会整块失去颜色（变量拿到空值 → 回退到浏览器默认），
   * 而「明明注入成功了」会让人往别处找原因。
   */
  function createShadowHost(hostStyle) {
    const host = document.createElement('div');
    host.setAttribute('data-ih-host', '1');
    if (hostStyle) host.style.cssText = hostStyle;
    const root = host.attachShadow({ mode: 'open' });
    for (const href of ['shared/theme.css', 'content/overlay.css']) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = extUrl(href);
      root.appendChild(link);
    }
    /* 主题写在 host 元素上（不是宿主页面的 <html> —— 那是别人的页面）。
       变量从这里继承进 shadow 树，既拿到了当前主题，也不污染页面。
       utils 不认识 settings，所以只做「有 IH.Theme 就用」的可选调用：
       utils.js 是共享层里加载最早的一个，不该反过来依赖 theme.js。 */
    try {
      if (IH.Theme && IH.Theme.applyToHost && IH.Store && IH.Store.getSettings) {
        IH.Theme.applyToHost(host, IH.Store.getSettings());
      }
    } catch (e) { /* 主题不可用时退回 theme.css 的浅色默认值 */ }
    return { host, root };
  }

  /** 取一个图标（Lucide）。
   *
   * 为什么要包一层，而不是让调用点直接 `IH.Lucide.svg(name)`：
   *   `content/hover.js` 与 `content/lightbox.js` 是在**模块顶层**取图标的
   *   （`const ICON_X = ...` 写在 IIFE 顶部），这样每帧重绘时不用重新拼字符串。
   *   代价是「只要 `shared/lucide.js` 没执行，整个模块在顶层就抛」——
   *   而它在页面上的表现是**悬停按钮、灯箱全都消失**，用户只会觉得「扩展坏了」，
   *   根本看不出是缺了一个文件。真实发生过：扩展重新加载后，已经打开的页面里
   *   跑的还是旧的内容脚本组合，于是 `IH.Lucide` 是 undefined，
   *   报错 `Cannot read properties of undefined (reading 'svg')`。
   *
   *   包一层之后，最坏情况退化成「按钮还在、只是没有图标」，
   *   功能仍然可用，console 里留一条能看懂的警告。**降级不等于掩盖**：
   *   警告写清了缺的是哪个文件，开发期一眼能查到。
   *
   * 注意这里**不缓存**结果：`IH.Lucide` 是延迟绑定的（本文件比 lucide.js 先加载），
   * 缓存会让「先调用、后加载」的场景永久拿到空串。 */
  function icon(name) {
    if (IH.Lucide && typeof IH.Lucide.svg === 'function') return IH.Lucide.svg(name);
    if (typeof console !== 'undefined') {
      console.warn('[ImageHunter] shared/lucide.js 没有加载，图标缺失：' + name);
    }
    return '';
  }

  /** 复制文本到剪贴板（带 execCommand 回退） */
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 回退 */ }

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  /** 把任意图片 blob 转成 PNG blob（剪贴板写入需要） */
  function toPngBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = img.naturalWidth || 1;
          cv.height = img.naturalHeight || 1;
          cv.getContext('2d').drawImage(img, 0, 0);
          cv.toBlob((b) => {
            URL.revokeObjectURL(url);
            if (b) resolve(b); else reject(new Error('图片转换失败'));
          }, 'image/png');
        } catch (e) {
          URL.revokeObjectURL(url);
          reject(e);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  /** 替换文件名（可带路径）的扩展名 */
  function replaceExt(filename, newExt) {
    const cleanExt = String(newExt || '').replace(/^\.+/, '').toLowerCase();
    if (!cleanExt) return filename;
    const s = String(filename || 'image');
    const slash = s.lastIndexOf('/');
    const dir = slash >= 0 ? s.slice(0, slash + 1) : '';
    const base = slash >= 0 ? s.slice(slash + 1) : s;
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    return dir + stem + '.' + cleanExt;
  }

  /**
   * 在支持 OffscreenCanvas + createImageBitmap 的环境中，
   * 将 WebP / AVIF 图片 Blob 转码为 PNG 或 JPG。
   */
  async function convertWebpAvifBlob(blob, targetFmt) {
    const fmt = targetFmt === 'png' ? 'png' : (targetFmt === 'jpg' ? 'jpg' : 'keep');
    if (fmt === 'keep' || !blob) return { blob, converted: false, ext: '' };
    const mime = String(blob.type || '').toLowerCase();
    if (mime !== 'image/webp' && mime !== 'image/avif') {
      return { blob, converted: false, ext: '' };
    }
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
      return { blob, converted: false, ext: '' };
    }
    try {
      const bmp = await createImageBitmap(blob);
      const w = Math.max(1, bmp.width || 1);
      const h = Math.max(1, bmp.height || 1);
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (fmt === 'jpg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(bmp, 0, 0);
      if (typeof bmp.close === 'function') bmp.close();
      const outMime = fmt === 'png' ? 'image/png' : 'image/jpeg';
      const outBlob = await canvas.convertToBlob(fmt === 'jpg' ? { type: outMime, quality: 0.92 } : { type: outMime });
      if (!outBlob || !outBlob.size) return { blob, converted: false, ext: '' };
      return { blob: outBlob, converted: true, ext: fmt };
    } catch (e) {
      return { blob, converted: false, ext: '' };
    }
  }

  /**
   * 计算已加载图片（或 CanvasImageSource）的 64 位 dHash（9×8 灰度差异哈希），
   * 返回 16 位十六进制字符串；跨域污染或环境不支持时返回 null。
   */
  function computeDHashFromImage(img) {
    try {
      if (!img || typeof document === 'undefined') return null;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w < 8 || h < 8) return null;
      const canvas = document.createElement('canvas');
      canvas.width = 9;
      canvas.height = 8;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 9, 8);
      const data = ctx.getImageData(0, 0, 9, 8).data;
      let hex = '';
      let nibble = 0;
      let bitCount = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const i1 = (y * 9 + x) * 4;
          const i2 = (y * 9 + x + 1) * 4;
          const g1 = data[i1] * 0.299 + data[i1 + 1] * 0.587 + data[i1 + 2] * 0.114;
          const g2 = data[i2] * 0.299 + data[i2 + 1] * 0.587 + data[i2 + 2] * 0.114;
          nibble = (nibble << 1) | (g1 > g2 ? 1 : 0);
          bitCount++;
          if (bitCount === 4) {
            hex += nibble.toString(16);
            nibble = 0;
            bitCount = 0;
          }
        }
      }
      return hex;
    } catch (e) {
      return null;
    }
  }

  /** 计算两个 16 进制哈希字符串的汉明距离 */
  function hammingDistHex(a, b) {
    if (!a || !b || a.length !== b.length) return 999;
    let dist = 0;
    for (let i = 0; i < a.length; i++) {
      let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
      if (Number.isNaN(x)) return 999;
      while (x) {
        dist += x & 1;
        x >>= 1;
      }
    }
    return dist;
  }

  IH.U = {
    absUrl,
    normalizeUrl,
    isDataUrl,
    isBlobUrl,
    isHttpUrl,
    isOpenableUrl,
    extFromUrl,
    isProbablyImageUrl,
    parseSrcset,
    pickLargestFromSrcset,
    extractCssUrls,
    sanitizeFilename,
    sanitizeSegment,
    buildFilename,
    buildSubfolder,
    sanitizeCustomRules,
    isSafePattern,
    clampForPattern,
    mergeImportedSettings,
    formatBytes,
    formatDim,
    formatTime,
    prettyHost,
    rawHost,
    normalizeHostPattern,
    hostMatches,
    isHostBlocked,
    sanitizeBlockedHosts,
    debounce,
    rafThrottle,
    clamp,
    uid,
    quickHash,
    sha256hex,
    createLimiter,
    sleep,
    escapeHtml,
    fetchWithTimeout,
    readBodyLimited,
    isImageMime,
    blobToDataUrl,
    downloadText,
    sendToBg,
    extUrl,
    createShadowHost,
    icon,
    copyText,
    toPngBlob,
    replaceExt,
    convertWebpAvifBlob,
    computeDHashFromImage,
    hammingDistHex
  };
})();
