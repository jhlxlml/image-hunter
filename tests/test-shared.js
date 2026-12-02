const fs = require('fs');
const path = require('path');
const base = require('path').resolve(__dirname, '..');
const vm = require('vm');

const ctx = { console, URL, URLSearchParams, TextEncoder, setTimeout, clearTimeout, Math, Date, JSON };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(base, 'shared/constants.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(base, 'shared/utils.js'), 'utf8'), ctx);

const { U, C } = ctx.IH;

let pass = 0, fail = 0;
function eq(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; } else { fail++; console.log('FAIL', label, '\n  got     :', JSON.stringify(actual), '\n  expected:', JSON.stringify(expected)); }
}

// --- srcset ---
eq(U.pickLargestFromSrcset('a.jpg 300w, b.jpg 800w, c.jpg 1600w'), 'c.jpg', 'srcset w');
eq(U.pickLargestFromSrcset('a.jpg 1x, b.jpg 2x'), 'b.jpg', 'srcset x');
eq(U.pickLargestFromSrcset(''), '', 'srcset empty');
eq(U.parseSrcset('a.jpg 300w, b.jpg 800w').length, 2, 'parse count');

// --- extFromUrl ---
eq(U.extFromUrl('https://x.com/a/b.JPG?x=1'), 'jpg', 'ext upper+query');
eq(U.extFromUrl('https://x.com/a/b'), '', 'ext none');
eq(U.extFromUrl('data:image/svg+xml;base64,AAA'), 'svg', 'ext data svg');
eq(U.extFromUrl('data:image/jpeg;base64,AAA'), 'jpg', 'ext data jpeg');

// --- normalizeUrl ---
eq(U.normalizeUrl('https://x.com/a.jpg?b=2&a=1#frag'), 'https://x.com/a.jpg?a=1&b=2', 'normalize');

// --- filename ---
eq(U.buildFilename({ url: 'https://cdn.x.com/pic/photo-300x200.jpg', width: 1920, height: 1080 }, { filenameTemplate: '{name}.{ext}' }, 0),
   'photo-300x200.jpg', 'filename basic');
eq(U.buildFilename({ url: 'https://cdn.x.com/a%20b/cat.png' }, { filenameTemplate: '{name}.{ext}' }, 0),
   'cat.png', 'filename decode+space');
eq(U.buildFilename({ url: 'https://x.com/' }, { filenameTemplate: '{name}.{ext}' }, 0), 'x.com.jpg', 'filename root fallback');
eq(U.buildFilename({ url: 'https://x.com/a/b', width: 800 }, { filenameTemplate: '{index}_{w}_{name}.{ext}' }, 7),
   '007_800_b.jpg', 'filename template');

// --- restore rules ---
function applyRules(url) {
  const out = [];
  for (const r of C.BUILTIN_RESTORE_RULES) {
    let v = null;
    try { v = r.apply(url); } catch (e) { v = 'ERR:' + e.message; }
    if (v) out.push([r.id, v]);
  }
  return out;
}
console.log('\n--- restore rules ---');
[
  'https://blog.x.com/wp-content/uploads/2024/05/hero-1024x768.jpg',
  'https://cdn.x.com/upload/w_400,h_300,c_fill/v1234/sample/photo.jpg',
  'https://img.x.com/photo.jpg?imageView2/2/w/300/h/200',
  'https://oss.x.com/pic.jpg?x-oss-process=image/resize,w_300',
  'https://up.x.com/pic.jpg!small',
  'https://gw.alicdn.com/img/abc.jpg_300x300q75.jpg',
  'https://images.unsplash.com/photo-123?auto=format&fit=crop&w=400&q=80',
  'https://x.com/thumbs/photo.jpg',
  'https://x.com/2024/05/photo.jpg'
].forEach((u) => {
  console.log(u);
  const r = applyRules(u);
  if (!r.length) console.log('   (无匹配)');
  r.forEach(([id, v]) => console.log('   ->', id, '=>', v));
});

// --- 回归：bce-process 还原规则（IT之家 / 百度云加速） ---
// 背景：ithome 的图片带 ?x-bce-process=image/auto-orient,o_1/format,f_avif，
// CDN 会返回 AVIF 转码版（52KB）而不是原始 JPEG（746KB），
// 且 Chrome 会按真实 MIME 把落盘文件名从 .jpg 改成 .avif。
console.log('\n--- bce-process（回归）---');
const BCE_IN = 'https://img.ithome.com/newsuploadfiles/2026/9/f667889f-687e-4167-bb6b-2bc55b101b7d.jpg'
  + '?x-bce-process=image/auto-orient,o_1/format,f_avif';
const bceOut = applyRules(BCE_IN);
eq(bceOut.some(([id, v]) => id === 'bce-process'
  && v === 'https://img.ithome.com/newsuploadfiles/2026/9/f667889f-687e-4167-bb6b-2bc55b101b7d.jpg'),
  true, 'bce-process 去掉 x-bce-process 参数，还原为原图地址');
eq(bceOut.some(([id, v]) => id === 'bce-process' && /\?/.test(v)), false,
  'bce-process 的结果不含任何查询串');
eq(applyRules('https://img.ithome.com/x/abc.jpg').some(([id]) => id === 'bce-process'), false,
  'bce-process 对无参数 URL 不返回结果');
eq(applyRules('https://x.com/a.jpg?x-bce-process=image/resize,w_300&keep=1')
  .some(([id, v]) => id === 'bce-process' && v === 'https://x.com/a.jpg?keep=1'),
  true, 'bce-process 只删自己那个参数，其余查询参数保留');

// --- 回归：设置导出 → 导入必须是完整往返 ---
// 背景：importSettings 原来用 Object.keys(DEFAULT_SETTINGS) 做白名单，
// 而 customRules 当时不在 DEFAULT_SETTINGS 里，于是导出文件里明明有规则，
// 导入后却全部消失（静默数据丢失）。
console.log('\n--- 设置导入往返（回归）---');
eq(Object.prototype.hasOwnProperty.call(C.DEFAULT_SETTINGS, 'customRules'), true,
  'customRules 是 DEFAULT_SETTINGS 的已知字段');

const myRules = [
  { pattern: '-\\d{2,4}x\\d{2,4}(?=\\.jpg)', flags: 'i', replace: '' },
  { pattern: '\\?w=\\d+', flags: 'gi', replace: '' }
];
const exported = Object.assign({}, C.DEFAULT_SETTINGS, { customRules: myRules, theme: 'dark' });
const imported = U.mergeImportedSettings(JSON.parse(JSON.stringify(exported)), C.DEFAULT_SETTINGS);
eq(imported.customRules.length, 2, '导入后 2 条自定义规则都在（修复前是 0 条）');
eq(imported.customRules[0].pattern, '-\\d{2,4}x\\d{2,4}(?=\\.jpg)', '规则内容原样保留');
eq(imported.theme, 'dark', '普通字段照常导入');

// 文件里没带 customRules → 不要顺手清空
const noRules = U.mergeImportedSettings({ theme: 'light' }, C.DEFAULT_SETTINGS);
eq(Object.prototype.hasOwnProperty.call(noRules, 'customRules'), false,
  '文件里没有 customRules 时不覆盖现有规则');

// 脏数据要被挡掉
const dirty = U.mergeImportedSettings({ customRules: [
  { pattern: 'ok' },
  null,
  'nope',
  { pattern: '   ' },
  { pattern: 'x', flags: 'i', replace: null }
] }, C.DEFAULT_SETTINGS);
eq(dirty.customRules.length, 2, '脏数据被过滤，只留 2 条合法规则');
eq(dirty.customRules[1].replace, '', 'replace 为 null 时归一成空串');
eq(U.sanitizeCustomRules('not-an-array'), [], '非数组输入返回空数组');
eq(U.mergeImportedSettings(null, C.DEFAULT_SETTINGS), {}, 'null 输入返回空补丁');

// --- 候选生成：必须住在 shared 里（图库页和内容脚本用同一套规则） ---
// 背景：原来 buildRestoreCandidates 只在 content/scanner.js 里，图库页拿不到。
// 而图库要靠它判断「这张卡片值不值得显示『还原』按钮」—— 两边如果各写一份，
// 迟早出现「按钮显示得出来、点了却一个候选都没有」的错位。
console.log('\n--- buildRestoreCandidates（shared）---');
eq(typeof C.buildRestoreCandidates, 'function',
  'IH.C.buildRestoreCandidates 存在（图库页要用它）');

const cand = (url, settings) => C.buildRestoreCandidates(url, settings || {});

// 缩略图目录 → 去掉 /thumb/，命中 path-dim
const thumbCand = cand('https://x.com/thumb/img/0.png');
eq(thumbCand.length >= 1, true, '缩略图地址能生成候选');
eq(thumbCand[0].url, 'https://x.com/img/0.png', '候选是去掉 /thumb/ 的原图地址');
eq(thumbCand[0].ruleId, 'path-dim', '并且如实带上命中的规则 id');

// 本来就是原图 → 一个候选都没有（图库据此不给「还原」按钮）
eq(cand('https://x.com/img/0.png'), [], '本来就是原图的地址生成不出候选');
eq(cand('http://127.0.0.1:8080/img/0.png'), [], '本地原图地址同样生成不出候选');
eq(cand('https://x.com/a/b/c.png'), [], '普通无参数地址生成不出候选');

// data: / blob: 直接跳过
eq(cand('data:image/png;base64,AAAA'), [], 'data: URL 不生成候选');
eq(cand('blob:https://x.com/abc'), [], 'blob: URL 不生成候选');
eq(cand(''), [], '空地址返回空数组');

// 自定义规则也要算进来（否则图库会漏掉用户自己写的规则）。
// 注意用一个**内置规则都不会命中**的地址（?zzz= 不在 query-size 的键表里），
// 否则内置规则会先占住同一个候选地址，ruleId 就不是 'custom' 了。
eq(cand('https://x.com/pic.png?zzz=1', {
  customRules: [{ pattern: '\\?zzz=\\d+', flags: 'g', replace: '' }]
}).some((c) => c.ruleId === 'custom' && c.url === 'https://x.com/pic.png'),
  true, '用户自定义规则命中的候选也在列表里');
eq(cand('https://x.com/pic.png?zzz=1', { customRules: [{ pattern: '(' }] }).length, 0,
  '非法自定义正则应被静默跳过，不能把整个函数炸掉');

// 同一个候选只出现一次，且总数有上限
const many = cand('https://cdn.x.com/upload/w_400,h_300/v1/thumb/photo-800x600.jpg?w=100&x-oss-process=image/resize');
const urls = many.map((c) => c.url);
eq(urls.length === new Set(urls).size, true, '候选去重（同一地址只出现一次）');
eq(many.length <= 6, true, '候选数量有上限（≤ 6），避免一次重试打出一堆请求');

// --- 站点排除列表 ---
// 语义：一条记录 = 一个域名，匹配「它自己」+「它的所有子域名」。
// 刻意不做路径级 / 正则级匹配 —— 用户输入什么，一眼就能看懂自己排除了什么。
console.log('\n--- 站点排除列表 ---');
eq(typeof U.isHostBlocked, 'function', 'IH.U.isHostBlocked 存在');
eq(typeof U.normalizeHostPattern, 'function', 'IH.U.normalizeHostPattern 存在');

// 规范化：允许粘贴完整 URL / 带路径 / 带端口 / 带 user@ / 前导 *.
eq(U.normalizeHostPattern('Example.COM'), 'example.com', '大小写归一');
eq(U.normalizeHostPattern('  example.com  '), 'example.com', '去空白');
eq(U.normalizeHostPattern('https://example.com/a/b?c=1'), 'example.com', '完整 URL 取出域名');
eq(U.normalizeHostPattern('example.com/path'), 'example.com', '没带协议的粘贴也认');
eq(U.normalizeHostPattern('example.com:8443'), 'example.com', '去掉端口');
eq(U.normalizeHostPattern('user@example.com'), 'example.com', '去掉 user@');
eq(U.normalizeHostPattern('*.example.com'), 'example.com', '前导 *. 只是习惯写法');
eq(U.normalizeHostPattern('.example.com.'), 'example.com', '前后多余的点');
eq(U.normalizeHostPattern('localhost'), 'localhost', '单段域名放行');
eq(U.normalizeHostPattern('127.0.0.1'), '127.0.0.1', 'IP 放行');
eq(U.normalizeHostPattern(''), '', '空串返回空');
eq(U.normalizeHostPattern('   '), '', '纯空白返回空');
eq(U.normalizeHostPattern('not a host'), '', '含空格的不认');
eq(U.normalizeHostPattern('http://'), '', '只有协议的不认');
eq(U.normalizeHostPattern(null), '', 'null 返回空');

// 匹配：域名本身 + 所有子域名
eq(U.hostMatches('example.com', 'example.com'), true, '域名本身命中');
eq(U.hostMatches('www.example.com', 'example.com'), true, '子域名命中');
eq(U.hostMatches('img.cdn.example.com', 'example.com'), true, '多级子域名命中');
eq(U.hostMatches('example.com.evil.com', 'example.com'), false,
  '后缀伪装不命中（example.com.evil.com 不是 example.com 的子域）');
eq(U.hostMatches('notexample.com', 'example.com'), false, '部分前缀不命中');
eq(U.hostMatches('example.org', 'example.com'), false, '不同域名不命中');
eq(U.hostMatches('EXAMPLE.COM', 'example.com'), true, '匹配时大小写不敏感');

// 整个 URL 入口
const BLOCK = ['example.com', 'bank.example.cn'];
eq(U.isHostBlocked('https://www.example.com/a/b.jpg', BLOCK), true, 'URL 命中排除列表');
eq(U.isHostBlocked('https://img.cdn.example.com/x.png', BLOCK), true, 'CDN 子域也命中');
eq(U.isHostBlocked('https://other.com/x.png', BLOCK), false, '别的站点不受影响');
eq(U.isHostBlocked('https://example.com/x.png', []), false, '空列表谁都不拦');
eq(U.isHostBlocked('https://example.com/x.png', null), false, 'null 列表不拦（不能炸）');
eq(U.isHostBlocked('', BLOCK), false, '空地址不拦');

// 清洗：规范化 + 去重 + 丢掉无效行
eq(U.sanitizeBlockedHosts(['Example.com', 'https://example.com/x', 'example.com']),
  ['example.com'], '规范化后去重（同一个域名三种写法只留一条）');
eq(U.sanitizeBlockedHosts(['ok.com', '', '   ', 'not a host', null, 42, 'two.com']),
  ['ok.com', 'two.com'], '无效行被丢掉');
eq(U.sanitizeBlockedHosts('not-an-array'), [], '非数组输入返回空数组');
eq(U.sanitizeBlockedHosts(new Array(500).fill('').map((_, i) => 'h' + i + '.com')).length, 200,
  '有上限（≤ 200），避免一个导入文件把设置撑爆');

// 导入往返：blockedHosts 必须和 customRules 一样被单独校验
const importedBlock = U.mergeImportedSettings(
  { blockedHosts: ['Example.com', 'https://www.foo.cn/a'], theme: 'dark' },
  C.DEFAULT_SETTINGS
);
eq(importedBlock.blockedHosts, ['example.com', 'www.foo.cn'], '导入的排除列表被规范化');
eq(U.mergeImportedSettings({ theme: 'light' }, C.DEFAULT_SETTINGS).blockedHosts, undefined,
  '文件里没有 blockedHosts 时不覆盖现有列表');
eq(Object.prototype.hasOwnProperty.call(C.DEFAULT_SETTINGS, 'blockedHosts'), true,
  'blockedHosts 是 DEFAULT_SETTINGS 的已知字段（否则导出→导入会静默丢失）');
eq(C.DEFAULT_SETTINGS.blockedHosts.length, 0, '默认不排除任何站点');

// --- 保存到子目录 ---
console.log('\n--- 保存到子目录 ---');
eq(typeof U.buildSubfolder, 'function', 'IH.U.buildSubfolder 存在');
eq(Object.prototype.hasOwnProperty.call(C.DEFAULT_SETTINGS, 'subfolder'), true,
  'subfolder 是 DEFAULT_SETTINGS 的已知字段');
eq(C.DEFAULT_SETTINGS.subfolder, '', '默认不分子目录');

// 留空 → 不加目录（老行为完全不变）
eq(U.buildFilename({ url: 'https://cdn.x.com/a/photo.jpg' }, { filenameTemplate: '{name}.{ext}' }, 0),
  'photo.jpg', 'subfolder 留空时文件名不含目录');
eq(U.buildFilename({ url: 'https://cdn.x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: '   ' }, 0),
  'photo.jpg', 'subfolder 只有空白时同样不分子目录');

// {host} / {date} 变量
eq(U.buildFilename({ url: 'https://cdn.x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: '{host}' }, 0),
  'cdn.x.com/photo.jpg', '{host} 用真实主机名（不去 www.）');
eq(U.buildFilename({ url: 'https://www.x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: '{host}' }, 0),
  'www.x.com/photo.jpg', '{host} 保留 www. —— 目录名要和地址对得上');
eq(U.buildFilename({ url: 'https://x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: '{date}/{host}' }, 0),
  U.buildSubfolder('{date}', { url: 'https://x.com/a/photo.jpg' }, 0) + '/x.com/photo.jpg',
  '多级子目录（{date}/{host}）');
eq(U.buildFilename({ url: 'https://x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: 'shots/{index}' }, 7),
  'shots/007/photo.jpg', '{index} 在子目录里补零到 3 位');
eq(U.buildFilename({ url: 'https://x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: 'a\\b' }, 0),
  'a/b/photo.jpg', '反斜杠统一成斜杠');

// 路径安全：不能往上跳、不能是绝对路径、不能带盘符
eq(U.buildSubfolder('../../etc', { url: 'https://x.com/a.jpg' }, 0), 'etc',
  '.. 被丢掉（不允许往上跳）');
eq(U.buildSubfolder('..', { url: 'https://x.com/a.jpg' }, 0), '', '纯 .. 什么都不剩');
eq(U.buildSubfolder('/abs/path', { url: 'https://x.com/a.jpg' }, 0), 'abs/path',
  '开头的 / 被去掉（不能是绝对路径）');
eq(U.buildSubfolder('C:\\Windows', { url: 'https://x.com/a.jpg' }, 0), 'C_/Windows',
  '盘符里的 : 被换掉');
eq(U.buildSubfolder('a/b/c/d/e', { url: 'https://x.com/a.jpg' }, 0), 'a/b/c',
  '最多 3 层，模板写飞了也不会挖出深井');
eq(U.buildSubfolder('  /  /  ', { url: 'https://x.com/a.jpg' }, 0), '', '全是分隔符时返回空');
eq(U.buildSubfolder('...', { url: 'https://x.com/a.jpg' }, 0), '',
  '纯点号不留下一层名叫 image 的兜底目录');
eq(U.buildSubfolder('a*b?c', { url: 'https://x.com/a.jpg' }, 0), 'a_b_c',
  'Windows 非法字符换成 _');
eq(U.buildSubfolder('{host}', { url: 'data:image/png;base64,AAA' }, 0), '',
  'data: 地址取不到主机名 → 不生成目录（而不是生成一个字面量 {host}）');

// 序号前缀加的是**文件名**，不是目录名
eq(U.buildFilename({ url: 'https://x.com/a/photo.jpg' },
  { filenameTemplate: '{name}.{ext}', subfolder: '{host}', batchPrefix: true }, 3),
  'x.com/003_photo.jpg', 'batchPrefix 与 subfolder 同时开启时前缀加在文件名上');

// 模板里写 / 也能分子目录（老行为，这里锁住防止回归）
eq(U.buildFilename({ url: 'https://x.com/a/photo.jpg' },
  { filenameTemplate: '{host}/{name}.{ext}' }, 0),
  'x.com/photo.jpg', '文件名模板里写 / 也当子目录');

/* --- U.icon：shared/lucide.js 缺席时必须降级，不能抛 -------------------------
 * 背景：hover.js / lightbox.js 在**模块顶层**取图标（每帧重绘不用重拼字符串），
 * 于是「lucide.js 没执行」会让整个模块在顶层就抛 —— 页面上表现为
 * 悬停按钮和灯箱全部消失，用户只看到「扩展坏了」。
 * 真实事故：扩展重新加载后，已打开的页面里跑的还是旧的内容脚本组合，
 * `IH.Lucide` 是 undefined，报 Cannot read properties of undefined (reading 'svg')。
 *
 * 这一节模拟「没有 lucide.js」的上下文：U.icon 必须返回空串、不抛，
 * 并且往 console 留一条能查到缺哪个文件的警告。 */
{
  const warns = [];
  const warnCtx = { console: { warn: (m) => warns.push(m), log: console.log, error: console.error },
    URL, URLSearchParams, TextEncoder, setTimeout, clearTimeout, Math, Date, JSON };
  warnCtx.globalThis = warnCtx;
  vm.createContext(warnCtx);
  vm.runInContext(fs.readFileSync(path.join(base, 'shared/constants.js'), 'utf8'), warnCtx);
  vm.runInContext(fs.readFileSync(path.join(base, 'shared/utils.js'), 'utf8'), warnCtx);

  let threw = false;
  let got = null;
  try { got = warnCtx.IH.U.icon('download'); } catch (e) { threw = true; }
  eq(threw, false, 'U.icon：没有 lucide.js 时不抛异常');
  eq(got, '', 'U.icon：没有 lucide.js 时返回空串（按钮还在，只是没图标）');
  eq(warns.length, 1, 'U.icon：缺 lucide.js 时留一条警告');
  eq(/shared\/lucide\.js/.test(warns[0] || ''), true, 'U.icon：警告里点名了缺哪个文件');

  /* 有 lucide.js 时正常出图标 —— 证明上面测的是「降级」，不是「永远返回空」 */
  vm.runInContext(fs.readFileSync(path.join(base, 'shared/lucide.js'), 'utf8'), warnCtx);
  const svg = warnCtx.IH.U.icon('download');
  eq(/^<svg class="ic"/.test(svg), true, 'U.icon：加载 lucide.js 后返回真的 svg');
  eq(svg.indexOf('m7 10 5 5 5-5') >= 0, true, 'U.icon：返回的是 download 那个形状');
}

/* ================================================================== *
 * 自定义正则的安全闸门（ReDoS）
 *
 * pattern 是**用户写的**，被匹配的字符串是**网页给的**。`(a+)+$` 配上
 * 一个几百字符的恶意 src，一次 replace 就能把 content script 卡死 ——
 * 而 JS 没法给正则设执行时间上限，只能在入口静态拒绝。
 * ================================================================== */
console.log('\n--- 正则安全闸门（ReDoS）---');
{
  const unsafe = [
    '(a+)+$',
    '(a*)*b',
    '(.+)+x',
    '(\\d+)*\\.jpg',
    '(a|aa)+$',
    '(a?)+$',
    'x{1,100000}',
    '(\\w+)\\1+'
  ];
  unsafe.forEach((p) => {
    eq(U.isSafePattern(p), false, '拒绝危险模式：' + p);
  });

  const safe = [
    '-\\d{2,4}x\\d{2,4}(?=\\.jpg)',
    '\\?imageView2/2/w/\\d+',
    '(?:small|thumb)/',
    '^https?://',
    '!(?:small|thumb)$',
    '(-\\d{2,4}x\\d{2,4})(?=\\.jpg)'
  ];
  safe.forEach((p) => {
    eq(U.isSafePattern(p), true, '放行正常模式：' + p);
  });

  eq(U.isSafePattern(''), false, '空模式不安全（会被上游先过滤掉）');
  eq(U.isSafePattern(null), false, 'null 不是安全模式');
  eq(U.isSafePattern('a'.repeat(400)), false, '超长模式直接拒绝');

  // sanitizeCustomRules 必须把危险的丢掉、把安全的留下
  const cleaned = U.sanitizeCustomRules([
    { pattern: '(a+)+$', flags: 'i', replace: '' },
    { pattern: '-\\d+x\\d+(?=\\.jpg)', flags: 'i', replace: '' }
  ]);
  eq(cleaned.length, 1, 'sanitizeCustomRules 丢掉了危险模式、留下安全的');
  eq(cleaned[0] && cleaned[0].pattern, '-\\d+x\\d+(?=\\.jpg)', '留下的是那条安全的');

  /* 真正重要的一条：**危险规则直接塞给 buildRestoreCandidates 也不能卡住**。
     这里不经过 Store（模拟「有人绕过 withDefaults」），闸门必须在这一层也生效。 */
  const evil = 'https://x.com/' + 'a'.repeat(300) + '.jpg';
  const t0 = Date.now();
  const cands = C.buildRestoreCandidates(evil, {
    customRules: [{ pattern: '(a+)+$', flags: 'i', replace: '' }]
  });
  const took = Date.now() - t0;
  eq(cands.length, 0, '危险正则没有产出任何候选');
  eq(took < 200, true, '而且没有卡住（耗时 ' + took + 'ms，未拦截时这里会挂几分钟）');

  // 对照：同一条安全规则照常生效，证明上面不是「整个功能被关掉了」。
  // 用一个内置规则不会碰的地址，否则候选会先被内置规则占掉（ruleId 就不是 custom 了）。
  const okCands = C.buildRestoreCandidates(
    'https://cdn.x.com/pic.jpg?sz=800',
    { customRules: [{ pattern: '\\?sz=\\d+', flags: 'i', replace: '' }] }
  );
  eq(okCands.some((c) => c.ruleId === 'custom' && c.url === 'https://cdn.x.com/pic.jpg'),
    true, '安全的自定义规则照常产出候选', JSON.stringify(okCands));
}

/* ================================================================== *
 * srcset 解析的边界（真实网页里什么都见得到）
 * ================================================================== */
console.log('\n--- srcset 边界 ---');
{
  eq(U.pickLargestFromSrcset('a.jpg 100w,b.jpg 900w'), 'b.jpg', 'srcset 逗号后无空格');
  eq(U.pickLargestFromSrcset('  a.jpg 1x ,  b.jpg 2x  '), 'b.jpg', 'srcset 多余空白');
  eq(U.pickLargestFromSrcset('a.jpg 300w, b.jpg'), 'a.jpg', 'srcset 里有一条没写描述符');
  eq(U.pickLargestFromSrcset('a.jpg'), 'a.jpg', 'srcset 只有一个裸地址');
  eq(U.pickLargestFromSrcset('a.jpg 1x, b.jpg 1x'), 'b.jpg',
    '描述符相同时取后出现的（当前实现；两者分辨率一样，取哪个都不影响画质）');
  eq(U.pickLargestFromSrcset('a.jpg 0.5x, b.jpg 3x'), 'b.jpg', '小数描述符也能比大小');
  // data URI 里自带逗号 —— 不能被当成两条候选
  const dataSrcset = 'data:image/png;base64,AAAA 1x, b.jpg 2x';
  eq(U.pickLargestFromSrcset(dataSrcset), 'b.jpg', 'data URI 里的逗号不会把一条拆成两条');
  // 带逗号的查询串
  eq(U.pickLargestFromSrcset('https://x.com/a.jpg?w=1,2 1x, b.jpg 2x'), 'b.jpg',
    '查询串里的逗号也不会拆错');
  eq(U.parseSrcset('').length, 0, 'parseSrcset 空串 → 0 条');
  eq(U.parseSrcset('   ').length, 0, 'parseSrcset 全空白 → 0 条');
}

/* ================================================================== *
 * 原图还原的语义
 * ================================================================== */
console.log('\n--- 还原语义 ---');
{
  // data: / blob: 不参与还原（没有「更大版本」这回事）
  eq(C.buildRestoreCandidates('data:image/png;base64,AAA', {}).length, 0, 'data: 不参与还原');
  eq(C.buildRestoreCandidates('blob:https://x.com/uuid', {}).length, 0, 'blob: 不参与还原');
  eq(C.buildRestoreCandidates('', {}).length, 0, '空地址不参与还原');

  // 候选上限 6：内置规则命中再多也不能无限膨胀
  const many = C.buildRestoreCandidates(
    'https://blog.x.com/wp-content/uploads/2024/05/hero-1024x768.jpg',
    {}
  );
  eq(many.length <= 6, true, '候选数量有上限（≤ 6）', many.length);

  // 还原不出东西时必须返回空数组，而不是把原地址当候选
  const none = C.buildRestoreCandidates('https://x.com/plain.jpg', {});
  eq(none.some((c) => c.url === 'https://x.com/plain.jpg'), false,
    '不会把原地址自己当成还原候选');

  // ruleId 必须能追到具体规则（诊断包里要靠它判断「是哪条规则干的」）
  eq(many.every((c) => typeof c.ruleId === 'string' && c.ruleId.length > 0), true,
    '每个候选都带着 ruleId');

  // 重复候选只留第一次命中的那条规则
  const dup = C.buildRestoreCandidates(
    'https://blog.x.com/wp-content/uploads/2024/05/hero-1024x768.jpg', {});
  const urls = dup.map((c) => c.url);
  eq(urls.length === new Set(urls).size, true, '候选里没有重复地址');
}

console.log('\n--- 协议白名单（isHttpUrl / isOpenableUrl）---');
{
  eq(U.isHttpUrl('https://example.com/a.jpg'), true, 'https 允许探测');
  eq(U.isHttpUrl('http://example.com/a.jpg'), true, 'http 允许探测');
  eq(U.isHttpUrl('data:image/png;base64,AA=='), false, 'data URL 拒绝探测');
  eq(U.isHttpUrl('blob:https://example.com/123'), false, 'blob URL 拒绝探测');
  eq(U.isHttpUrl('file:///etc/passwd'), false, 'file URL 拒绝探测');
  eq(U.isHttpUrl('javascript:alert(1)'), false, 'javascript URL 拒绝探测');
  eq(U.isOpenableUrl('https://example.com/a.jpg'), true, 'https 允许新标签页打开');
  eq(U.isOpenableUrl('blob:https://example.com/123'), true, 'blob 允许新标签页打开');
  eq(U.isOpenableUrl('data:image/png;base64,AA=='), false, 'data URL 拒绝新标签页打开');
  eq(U.isOpenableUrl('javascript:alert(1)'), false, 'javascript URL 拒绝新标签页打开');
  eq(U.isOpenableUrl('file:///etc/passwd'), false, 'file URL 拒绝新标签页打开');
}

console.log('\n--- 现代 CDN 还原规则（Next.js / Cloudflare / Twitter / 微博）---');
{
  const nx1 = C.buildRestoreCandidates('https://site.example.com/_next/image?url=%2Fphotos%2Fhero.jpg&w=640&q=75', {});
  eq(nx1.some((c) => c.ruleId === 'nextjs-image' && c.url === 'https://site.example.com/photos/hero.jpg'), true,
    'Next.js 相对路径还原');

  const nx2 = C.buildRestoreCandidates('https://site.example.com/_next/image?url=https%3A%2F%2Fcdn.example.com%2Fa.png&w=1080&q=80', {});
  eq(nx2.some((c) => c.ruleId === 'nextjs-image' && c.url === 'https://cdn.example.com/a.png'), true,
    'Next.js 绝对路径还原');

  const cf1 = C.buildRestoreCandidates('https://site.example.com/cdn-cgi/image/width=400,quality=80/uploads/pic.jpg', {});
  eq(cf1.some((c) => c.ruleId === 'cf-image' && c.url === 'https://site.example.com/uploads/pic.jpg'), true,
    'Cloudflare Image Resizing 相对路径还原');

  const cf2 = C.buildRestoreCandidates('https://site.example.com/cdn-cgi/image/w=300/https://origin.example.com/raw.webp', {});
  eq(cf2.some((c) => c.ruleId === 'cf-image' && c.url === 'https://origin.example.com/raw.webp'), true,
    'Cloudflare Image Resizing 嵌套原站还原');

  const tw = C.buildRestoreCandidates('https://pbs.twimg.com/media/AbCdEf?format=jpg&name=small', {});
  eq(tw.some((c) => c.ruleId === 'twitter-orig' && c.url === 'https://pbs.twimg.com/media/AbCdEf?format=jpg&name=orig'), true,
    'Twitter/X name=orig 还原');

  const twOrig = C.buildRestoreCandidates('https://pbs.twimg.com/media/AbCdEf?format=jpg&name=orig', {});
  eq(twOrig.some((c) => c.ruleId === 'twitter-orig'), false, '已是 name=orig 不重复生成候选');

  const wb = C.buildRestoreCandidates('https://wx2.sinaimg.cn/mw690/001abcdegy1.jpg', {});
  eq(wb.some((c) => c.ruleId === 'sina-large' && c.url === 'https://wx2.sinaimg.cn/large/001abcdegy1.jpg'), true,
    '微博 mw690 → large 还原');

  const css1 = U.extractCssUrls('image-set("https://cdn.example.com/1x.jpg" 1x, "https://cdn.example.com/2x.jpg" 2x)');
  eq(css1.length === 2 && css1[1] === 'https://cdn.example.com/2x.jpg', true, 'extractCssUrls 支持无 url() 的 image-set 写法');

  const sh = C.buildRestoreCandidates('https://cdn.shopify.com/s/files/1/shirt_800x800.jpg?v=123', {});
  eq(sh.some((c) => c.ruleId === 'shopify-size' && c.url === 'https://cdn.shopify.com/s/files/1/shirt.jpg?v=123'), true, 'Shopify 尺寸后缀还原');

  const rd = C.buildRestoreCandidates('https://preview.redd.it/abc123.jpg?width=640&format=pjpg', {});
  eq(rd.some((c) => c.ruleId === 'reddit-orig' && c.url === 'https://i.redd.it/abc123.jpg'), true, 'Reddit 原图还原');

  const dc = C.buildRestoreCandidates('https://media.discordapp.net/attachments/1/2/pic.png?width=400&height=300', {});
  eq(dc.some((c) => c.ruleId === 'discord-orig' && c.url === 'https://cdn.discordapp.com/attachments/1/2/pic.png'), true, 'Discord 原图还原');

  const bl = C.buildRestoreCandidates('https://i0.hdslb.com/bfs/archive/abc.jpg@640w_400h_1c.webp', {});
  eq(bl.some((c) => c.ruleId === 'bilibili-orig' && c.url === 'https://i0.hdslb.com/bfs/archive/abc.jpg'), true, 'B站 @后缀原图还原');

  require(path.resolve(__dirname, '../shared/zip.js'));
  const zipBytes = globalThis.IH.Zip.build([
    { name: 'hello.txt', data: new TextEncoder().encode('world') }
  ]);
  eq(zipBytes[0] === 0x50 && zipBytes[1] === 0x4b && zipBytes[2] === 0x03 && zipBytes[3] === 0x04, true, 'Zip.build 生成合法 PK 本地文件头');
  eq(zipBytes.includes(0x06) && zipBytes[zipBytes.length - 22] === 0x50 && zipBytes[zipBytes.length - 21] === 0x4b, true, 'Zip.build 生成合法 EOCD 尾记录');

  eq(U.replaceExt('photo.webp', 'png'), 'photo.png', 'replaceExt 替换扩展名');
  eq(U.replaceExt('folder/pic', 'jpg'), 'folder/pic.jpg', 'replaceExt 无扩展名时追加');
  const dummyBlob = { type: 'image/webp' };
  eq(typeof U.convertWebpAvifBlob, 'function', 'convertWebpAvifBlob 已导出');
  eq(typeof U.convertWebpAvifBlob(dummyBlob, 'keep').then, 'function', 'convertWebpAvifBlob 返回 Promise');

  const pin = C.buildRestoreCandidates('https://i.pinimg.com/236x/ab/cd/ef.jpg', {});
  eq(pin.some((c) => c.ruleId === 'pinterest-orig' && c.url === 'https://i.pinimg.com/originals/ab/cd/ef.jpg'), true, 'Pinterest 原图还原');

  const px = C.buildRestoreCandidates('https://i.pximg.net/c/600x600/img-master/img/2024/01/01/123_p0_master1200.jpg', {});
  eq(px.some((c) => c.ruleId === 'pixiv-orig' && c.url === 'https://i.pximg.net/img-original/img/2024/01/01/123_p0.jpg'), true, 'Pixiv 原图还原');

  const zh = C.buildRestoreCandidates('https://pic1.zhimg.com/v2-abc_720w.jpg?source=1', {});
  eq(zh.some((c) => c.ruleId === 'zhihu-orig' && c.url === 'https://pic1.zhimg.com/v2-abc_r.jpg?source=1'), true, '知乎原图还原');

  const gh = C.buildRestoreCandidates('https://avatars.githubusercontent.com/u/12345?s=64&v=4', {});
  eq(gh.some((c) => c.ruleId === 'github-avatar' && c.url === 'https://avatars.githubusercontent.com/u/12345?v=4'), true, 'GitHub 头像原图还原');

  eq(U.hammingDistHex('0000000000000000', '000000000000000f'), 4, 'hammingDistHex 汉明距离计算');
  eq(U.hammingDistHex('ffff000000000000', 'ffff000000000000'), 0, 'hammingDistHex 相同哈希距离为 0');
}

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
