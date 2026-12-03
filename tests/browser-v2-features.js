/* ImageHunter — 真实浏览器：v1.21+ 新功能回归（模板预览 / 转码设置 / 站点分组 / 视觉去重 / 临时覆写 / 灯箱旋转） */
'use strict';

const { chromium } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./lib/localsite');

const EDGE = process.env.IH_BROWSER
  || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EXT = path.resolve(__dirname, '..');
const PROFILE = path.join(os.tmpdir(), 'ih-v2-profile-' + Date.now());
const DL = path.join(os.tmpdir(), 'ih-v2-dl-' + Date.now());

let pass = 0, fail = 0;
function check(cond, label, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + extra : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitTotal(page, n, budgetMs) {
  let waited = 0;
  while (waited < budgetMs) {
    const v = await page.evaluate(() => {
      const el = document.getElementById('statTotal');
      return el ? el.textContent : '0';
    });
    if (Number(v) >= n) return Number(v);
    await sleep(300);
    waited += 300;
  }
  return 0;
}

(async () => {
  fs.mkdirSync(path.join(PROFILE, 'Default'), { recursive: true });
  fs.mkdirSync(DL, { recursive: true });

  const site = await startServer({ cols: 3, rows: 2, imgW: 400, imgH: 300 });
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: EDGE,
    headless: false,
    locale: 'zh-CN',
    args: [
      '--headless=new',
      '--lang=zh-CN',
      '--disable-extensions-except=' + EXT,
      '--load-extension=' + EXT,
      '--no-first-run',
      '--no-default-browser-check'
    ]
  });

  try {
    let sw = ctx.serviceWorkers()[0];
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 10000 });
    const extId = new URL(sw.url()).host;

    /* === 1. 设置页：模板实时预览 & convertFormat 持久化 === */
    console.log('\n=== 1. 设置页模板预览与转码设置 ===');
    const optPage = await ctx.newPage();
    await optPage.goto('chrome-extension://' + extId + '/options/options.html', { waitUntil: 'domcontentloaded' });
    await optPage.waitForSelector('#templatePreview', { timeout: 5000 });
    await sleep(300);

    const initialPrev = await optPage.$eval('#templatePreview', (el) => el.textContent || '');
    check(initialPrev.includes('hero.jpg'), '初始模板预览包含示例文件名', initialPrev);

    await optPage.fill('[data-key="subfolder"]', '{host}');
    await optPage.dispatchEvent('[data-key="subfolder"]', 'input');
    await sleep(150);
    const subPrev = await optPage.$eval('#templatePreview', (el) => el.textContent || '');
    check(subPrev.includes('weibo.com/'), '修改子目录模板后实时预览立即更新', subPrev);

    await optPage.selectOption('[data-key="convertFormat"]', 'png');
    await sleep(300);
    await optPage.reload({ waitUntil: 'domcontentloaded' });
    await optPage.waitForSelector('[data-key="convertFormat"]', { timeout: 5000 });
    await sleep(200);
    const persistedFmt = await optPage.$eval('[data-key="convertFormat"]', (el) => el.value);
    check(persistedFmt === 'png', 'convertFormat 选中 png 后刷新仍持久化', persistedFmt);
    await optPage.selectOption('[data-key="convertFormat"]', 'keep');
    await optPage.fill('[data-key="subfolder"]', '');
    await optPage.dispatchEvent('[data-key="subfolder"]', 'change');

    // 插入常用规则模板
    const beforeRules = await optPage.locator('#customRules .rule').count();
    await optPage.selectOption('#rulePresetSel', 'strip-query');
    await sleep(250);
    const afterRules = await optPage.locator('#customRules .rule').count();
    check(afterRules === beforeRules + 1, '选择常用规则模板后自动插入一条自定义规则', beforeRules + ' -> ' + afterRules);
    const delBtn = optPage.locator('#customRules .rule').last().locator('button');
    if (await delBtn.count()) await delBtn.click();
    await sleep(200);

    // ?testUrl= 自动预填规则调试框
    await optPage.goto('chrome-extension://' + extId + '/options/options.html?testUrl=' + encodeURIComponent('https://blog.x.com/wp-content/uploads/hero-800x600.jpg'), { waitUntil: 'domcontentloaded' });
    await sleep(250);
    const prefilled = await optPage.$eval('#testUrl', (el) => el.value);
    check(prefilled.includes('hero-800x600.jpg'), '带 ?testUrl= 打开设置页时自动预填规则调试框', prefilled);
    await optPage.close();

    /* === 2. 图库：按站点分组 / 视觉去重 / 临时覆写面板 / 灯箱旋转 === */
    console.log('\n=== 2. 图库分组 / 视觉去重 / 临时覆写 / 灯箱旋转 ===');
    const webPage = await ctx.newPage();
    await webPage.goto(site.url, { waitUntil: 'load' });
    const tabId = await sw.evaluate(async (u) => {
      const tabs = await chrome.tabs.query({});
      const hit = tabs.find((t) => (t.url || '').startsWith(u));
      return hit ? hit.id : null;
    }, site.url);

    const gal = await ctx.newPage();
    await gal.goto('chrome-extension://' + extId + '/popup/popup.html?tabId=' + tabId, { waitUntil: 'domcontentloaded' });
    const total = await waitTotal(gal, 6, 12000);
    check(total === 6, '图库成功嗅探到 6 张测试图片', String(total));

    // 打开筛选面板
    await gal.click('#btnFilters');
    await sleep(200);

    // 切换按站点分组
    const groupBtn = gal.locator('#flagChips .chip', { hasText: '按站点分组' });
    await groupBtn.click();
    await sleep(250);
    const groupHdCount = await gal.locator('.grid-group-hd').count();
    check(groupHdCount >= 1, '开启按站点分组后渲染出 .grid-group-hd 分组标题', String(groupHdCount));
    await groupBtn.click();
    await sleep(200);

    // 等待缩略图加载完成以生成 dHash，再切换视觉去重
    await sleep(600);
    const dedupeBtn = gal.locator('#flagChips .chip', { hasText: '合并相似图' });
    await dedupeBtn.click();
    await sleep(250);
    const afterDedupe = await gal.locator('.card').count();
    check(afterDedupe >= 1 && afterDedupe <= 6, '合并相似图开关正常工作不崩溃', String(afterDedupe));
    await dedupeBtn.click();
    await sleep(200);

    // 切换视图模式图标（grid -> contain -> masonry -> grid）
    await gal.click('#btnViewMode');
    await sleep(150);
    const hasContainClass = await gal.evaluate(() => document.body.classList.contains('view-contain'));
    check(hasContainClass === true, '点击视图切换图标进入完整比例视图（view-contain）');
    await gal.click('#btnViewMode');
    await sleep(150);
    const hasMasonryClass = await gal.evaluate(() => document.body.classList.contains('view-masonry'));
    check(hasMasonryClass === true, '再次点击视图切换图标进入瀑布流视图（view-masonry）');
    await gal.click('#btnViewMode');
    await sleep(150);
    const backToGrid = await gal.evaluate(() => !document.body.classList.contains('view-contain') && !document.body.classList.contains('view-masonry'));
    check(backToGrid === true, '第三次点击视图切换图标回到整齐网格');

    // 临时覆写与复制按钮联动
    await gal.click('#btnSaveOpts');
    await sleep(150);
    const popVisible = await gal.$eval('#saveOptsPop', (el) => !el.hidden);
    check(popVisible, '点击「选项」展开临时覆写与复制面板');
    const copyDisabledBefore = await gal.$eval('#btnCopyUrls', (el) => el.disabled);
    check(copyDisabledBefore === true, '未勾选图片时复制直链按钮处于禁用态');

    // 快捷屏蔽/取消屏蔽当前站点
    const blockTxt1 = await gal.$eval('#btnToggleSiteBlock', (el) => el.textContent || '');
    await gal.click('#btnToggleSiteBlock');
    await sleep(250);
    const blockTxt2 = await gal.$eval('#btnToggleSiteBlock', (el) => el.textContent || '');
    check(blockTxt1 !== blockTxt2 && blockTxt2.includes('取消屏蔽'), '点击「屏蔽此站悬停」切换当前站点排除状态', blockTxt1 + ' -> ' + blockTxt2);
    await gal.click('#btnToggleSiteBlock');
    await sleep(200);

    await gal.click('#btnSelectAll');
    await sleep(150);
    const copyDisabledAfter = await gal.$eval('#btnCopyUrls', (el) => el.disabled);
    check(copyDisabledAfter === false, '全选后复制直链按钮变为可用');

    // 灯箱旋转
    await gal.locator('.card .zoom').first().click();
    await sleep(300);
    const rotBtn = await gal.evaluate(() => {
      const hosts = Array.from(document.querySelectorAll('[data-ih-host]'));
      for (const h of hosts) {
        const b = h.shadowRoot && h.shadowRoot.querySelector('[data-act="rotate"]');
        if (b) { b.click(); return true; }
      }
      return false;
    });
    check(rotBtn === true, '灯箱工具栏存在旋转按钮并可点击');
    await sleep(150);
    const transformStr = await gal.evaluate(() => {
      const hosts = Array.from(document.querySelectorAll('[data-ih-host]'));
      for (const h of hosts) {
        const img = h.shadowRoot && h.shadowRoot.querySelector('.ih-lb-img');
        if (img) return img.style.transform || '';
      }
      return '';
    });
    check(transformStr.includes('rotate(90deg)'), '点击旋转后图片应用 rotate(90deg)', transformStr);

    // 快捷键 R 再转 90° + F 水平翻转
    await gal.keyboard.press('r');
    await gal.keyboard.press('f');
    await sleep(150);
    const transformAfterRF = await gal.evaluate(() => {
      const hosts = Array.from(document.querySelectorAll('[data-ih-host]'));
      for (const h of hosts) {
        const img = h.shadowRoot && h.shadowRoot.querySelector('.ih-lb-img');
        if (img) return img.style.transform || '';
      }
      return '';
    });
    check(transformAfterRF.includes('rotate(180deg)') && transformAfterRF.includes('scaleX(-1)'),
      '灯箱快捷键 R 旋转与 F 水平翻转生效', transformAfterRF);

    await gal.close();
    await webPage.close();
  } finally {
    await ctx.close();
    site.close();
  }

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
