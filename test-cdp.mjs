// 用无头 Edge / Chrome 对 index.html 做端到端检查。
// 用法：node test-cdp.mjs
// 依赖：Node.js 22+（内置 fetch / WebSocket）以及本机安装的 Edge 或 Chrome。
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PAGE_URL = pathToFileURL(join(ROOT, "index.html")).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowser() {
  const candidates = [
    process.env.MBTI_BROWSER,
    process.env.MSEDGE_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForTarget(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await response.json();
      const page = list.find((target) => target.type === "page");
      if (page) return page;
    } catch (error) {
      // 浏览器还在启动，继续等。
    }
    await sleep(160);
  }
  throw new Error("没有等到浏览器调试端口：" + port);
}

const browserPath = findBrowser();
if (!browserPath) {
  console.error("没有找到 Edge 或 Chrome。请设置 MBTI_BROWSER 指向浏览器可执行文件。");
  process.exit(1);
}

const port = Number(process.env.MBTI_CDP_PORT || await freePort());
const profileDir = join(tmpdir(), `mbti-cdp-${process.pid}-${Date.now()}`);
const browserProcess = spawn(browserPath, [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  "--remote-allow-origins=*",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--hide-scrollbars",
  "--force-device-scale-factor=1",
  "--window-size=1440,1000",
  `--user-data-dir=${profileDir}`,
  "about:blank"
], { stdio: "ignore", windowsHide: true });

let ws;
let target;
let requestBrowserClose = null;
let failures = 0;
let passes = 0;
const checks = [];
const exceptions = [];
const consoleErrors = [];
const logErrors = [];
const requests = [];

function check(name, condition, extra = "") {
  const ok = Boolean(condition);
  checks.push({ name, ok, extra: String(extra) });
  if (ok) passes += 1;
  else failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  [" + extra + "]" : ""}`);
}

async function teardown() {
  try {
    if (ws && ws.readyState === 1 && requestBrowserClose) {
      await Promise.race([requestBrowserClose().catch(() => {}), sleep(800)]);
      ws.close();
    }
  } catch (error) {
    // 忽略关闭浏览器时的错误。
  }
  await sleep(300);
  try {
    if (!browserProcess.killed) browserProcess.kill();
  } catch (error) {
    // 进程可能已经退出。
  }
  await sleep(200);
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  } catch (error) {
    // 临时目录偶尔会被浏览器短暂占用，不影响测试结论。
  }
}

try {
  target = await waitForTarget(port);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let messageId = 0;
  const pending = new Map();
  const eventWaiters = new Map();

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);

    if (message.id && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
      return;
    }

    if (message.method) {
      if (message.method === "Runtime.exceptionThrown") {
        const detail = message.params.exceptionDetails;
        exceptions.push(detail.exception?.description || detail.text || "未知异常");
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        logErrors.push(message.params.entry.text);
      }
      if (message.method === "Network.requestWillBeSent") {
        requests.push(message.params.request.url);
      }
      const waiters = eventWaiters.get(message.method);
      if (waiters && waiters.length) {
        const resolve = waiters.shift();
        resolve(message.params);
      }
    }
  };

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++messageId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  requestBrowserClose = () => send("Browser.close");

  function waitEvent(method, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const waiters = eventWaiters.get(method) || [];
      const timer = setTimeout(() => reject(new Error("等待事件超时：" + method)), timeout);
      waiters.push((params) => {
        clearTimeout(timer);
        resolve(params);
      });
      eventWaiters.set(method, waiters);
    });
  }

  async function ev(expression) {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (response.exceptionDetails) {
      const detail = response.exceptionDetails;
      throw new Error("页面内执行出错：" + (detail.exception?.description || detail.text));
    }
    return response.result.value;
  }

  async function click(selector) {
    await ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await sleep(25);
  }

  async function waitForReady() {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        const ready = await ev(`document.readyState === "complete" && typeof startTest === "function" && !document.getElementById("introScreen").hidden`);
        if (ready) return;
      } catch (error) {
        // 页面正在刷新。
      }
      await sleep(100);
    }
    throw new Error("页面没有进入就绪状态");
  }

  async function reloadPage() {
    const loaded = waitEvent("Page.loadEventFired");
    await send("Page.reload", { ignoreCache: true });
    await loaded;
    await sleep(160);
    await waitForReady();
  }

  async function setViewport(width, height, mobile) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile
    });
    await sleep(120);
  }

  async function overflowInfo() {
    return ev(`({
      innerWidth: window.innerWidth,
      docWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth
    })`);
  }

  async function screenshot(fileName, fullPage) {
    const params = { format: "png", fromSurface: true };
    if (fullPage) {
      const metrics = await send("Page.getLayoutMetrics");
      const size = metrics.cssContentSize;
      params.clip = {
        x: 0,
        y: 0,
        width: Math.ceil(size.width),
        height: Math.ceil(size.height),
        scale: 1
      };
      params.captureBeyondViewport = true;
    }
    const shot = await send("Page.captureScreenshot", params);
    writeFileSync(join(ROOT, fileName), Buffer.from(shot.data, "base64"));
    console.log("SHOT  " + fileName);
  }

  async function readQuiz() {
    return ev(`({
      screen: document.body.dataset.screen || "",
      quizHidden: quizScreen.hidden,
      introHidden: introScreen.hidden,
      resultHidden: resultScreen.hidden,
      index: state.index,
      questionText: questionText.textContent,
      expectedText: QUESTIONS[state.index] ? QUESTIONS[state.index].text : "",
      labels: Array.from(document.querySelectorAll("#options .option-label")).map((el) => el.textContent),
      values: Array.from(document.querySelectorAll("#options input")).map((el) => Number(el.value)),
      checkedCount: Array.from(document.querySelectorAll("#options input")).filter((el) => el.checked).length,
      checkedIndex: Array.from(document.querySelectorAll("#options input")).findIndex((el) => el.checked),
      prevDisabled: prevBtn.disabled,
      nextDisabled: nextBtn.disabled,
      nextText: nextBtn.textContent.replace(/\s*→\s*$/, "").trim(),
      progressNow: progressBar.getAttribute("aria-valuenow"),
      progressText: progressBar.getAttribute("aria-valuetext"),
      progressWidth: progressFill.style.width,
      questionNumber: questionNumber.textContent,
      answeredText: answeredCount.textContent,
      hint: answerHint.textContent,
      hintReady: answerHint.classList.contains("is-ready"),
      answers: state.answers.slice(),
      stored: (() => { try { return localStorage.length; } catch (error) { return -1; } })()
    })`);
  }

  async function readResult() {
    return ev(`({
      screen: document.body.dataset.screen || "",
      resultHidden: resultScreen.hidden,
      quizHidden: quizScreen.hidden,
      letters: resultLetters.textContent,
      name: resultName.textContent,
      description: resultDesc.textContent,
      codeLine: resultCode.textContent,
      focused: document.activeElement && document.activeElement.id,
      nearAlertHidden: tieAlert.hidden,
      nearTitle: tieTitle.textContent,
      nearText: tieText.textContent,
      dims: Array.from(document.querySelectorAll(".dim-result")).map((row) => ({
        label: row.querySelector("h3") ? row.querySelector("h3").textContent : "",
        badge: row.querySelector(".dim-badge") ? row.querySelector(".dim-badge").textContent.trim() : "",
        pcts: Array.from(row.querySelectorAll(".dim-end strong")).map((el) => el.textContent.trim()),
        leads: Array.from(row.querySelectorAll(".dim-end")).map((el) => el.classList.contains("is-lead")),
        tieClass: row.classList.contains("is-tie"),
        ariaLabels: Array.from(row.querySelectorAll(".dim-track")).map((el) => el.getAttribute("aria-label"))
      })),
      badgeCount: document.querySelectorAll(".dim-badge").length,
      dimCount: document.querySelectorAll(".dim-result").length,
      methodOpen: methodDetails.open
    })`);
  }

  async function restartViaUI() {
    await click("#restartBtn");
    await sleep(80);
    return readQuiz();
  }

  // ---------- 启动 CDP ----------
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Log.enable");
  await setViewport(1440, 1000, false);
  const initialLoad = waitEvent("Page.loadEventFired");
  await send("Page.navigate", { url: PAGE_URL });
  await initialLoad;
  await sleep(550);
  await waitForReady();

  // ---------- 初始界面与静态数据 ----------
  console.log("\n== 初始界面与数据 ==");
  const initial = await ev(`({
    title: document.title,
    introVisible: !introScreen.hidden,
    quizHidden: quizScreen.hidden,
    resultHidden: resultScreen.hidden,
    startDisabled: startBtn.disabled,
    footerText: document.querySelector(".site-footer").textContent,
    introNote: document.querySelector(".intro-note").textContent,
    headerNote: document.querySelector(".header-note").textContent,
    externalNodes: document.querySelectorAll('script[src], link[href]:not([href^="data:"]), img[src], iframe[src], video[src], audio[src], object[data], embed[src]').length,
    resourceEntries: performance.getEntriesByType("resource").map((entry) => entry.name)
  })`);
  check("首页默认可见，答题与结果隐藏", initial.introVisible && initial.quizHidden && initial.resultHidden);
  check("标题正确", initial.title === "四维 · MBTI 趣味自测", initial.title);
  check("开始按钮可用", initial.startDisabled === false);
  check("页面注明“不是官方 MBTI”", initial.introNote.includes("不是官方 MBTI"));
  check("页面注明“不是心理诊断”", initial.footerText.includes("不是心理诊断"));
  check("页脚说明本地计算与不保存", initial.footerText.includes("本地完成") && initial.footerText.includes("不保存"));
  check("标注完全免费、无广告、无需登录", initial.headerNote.includes("完全免费") && initial.headerNote.includes("无广告") && initial.headerNote.includes("无需登录"), initial.headerNote);
  check("没有外链脚本、样式、图片或媒体节点", initial.externalNodes === 0, String(initial.externalNodes));
  check("没有额外资源请求", initial.resourceEntries.length === 0, initial.resourceEntries.join(", "));
  check("启动阶段没有未捕获异常", exceptions.length === 0, exceptions.join("; "));

  const data = await ev(`(() => {
    const dims = Object.fromEntries(DIMENSIONS.map((dim) => {
      const items = QUESTIONS.filter((q) => q.dim === dim.key);
      return [dim.key, {
        label: dim.label,
        a: dim.a,
        aName: dim.aName,
        b: dim.b,
        bName: dim.bName,
        count: items.length,
        aCount: items.filter((q) => q.pole === dim.a).length,
        bCount: items.filter((q) => q.pole === dim.b).length
      }];
    }));
    const allCodes = [];
    for (let mask = 0; mask < 16; mask += 1) {
      allCodes.push(DIMENSIONS.map((dim, index) => ((mask >> index) & 1 ? dim.b : dim.a)).join(""));
    }
    return {
      total: TOTAL,
      count: QUESTIONS.length,
      dims,
      uniqueTexts: new Set(QUESTIONS.map((q) => q.text)).size,
      texts: QUESTIONS.map((q) => q.text),
      optionLabels: OPTIONS.map((option) => option.label),
      optionValues: OPTIONS.map((option) => option.value),
      totalA: QUESTIONS.filter((q) => q.pole === DIMENSION_BY_KEY[q.dim].a).length,
      totalB: QUESTIONS.filter((q) => q.pole === DIMENSION_BY_KEY[q.dim].b).length,
      badFields: QUESTIONS.filter((q) => !q.text || !DIMENSION_BY_KEY[q.dim] || ![DIMENSION_BY_KEY[q.dim].a, DIMENSION_BY_KEY[q.dim].b].includes(q.pole)).length,
      maxScore: MAX_DIM_SCORE,
      nearLimit: NEAR_TIE_LIMIT,
      allCodes,
      profiles: Object.fromEntries(Object.entries(TYPE_PROFILES).map(([code, profile]) => [code, { name: profile.name, description: profile.description }])),
      missingProfiles: allCodes.filter((code) => !TYPE_PROFILES[code]),
      profileNameCount: new Set(Object.values(TYPE_PROFILES).map((profile) => profile.name)).size,
      profileDescCount: new Set(Object.values(TYPE_PROFILES).map((profile) => profile.description)).size,
      minDescLength: Math.min(...Object.values(TYPE_PROFILES).map((profile) => profile.description.length))
    };
  })()`);

  check("题目总数为 28", data.count === 28 && data.total === 28, String(data.count));
  const dimCountsOk = ["EI", "SN", "TF", "JP"].every((key) => data.dims[key] && data.dims[key].count === 7);
  check("四个维度各有 7 题", dimCountsOk, JSON.stringify(Object.fromEntries(Object.entries(data.dims).map(([key, dim]) => [key, dim.count]))));
  const dimBalanceOk = Object.values(data.dims).every((dim) => (dim.aCount === 4 && dim.bCount === 3) || (dim.aCount === 3 && dim.bCount === 4));
  check("每个维度正反方向按 4/3 或 3/4 平衡", dimBalanceOk, JSON.stringify(Object.fromEntries(Object.entries(data.dims).map(([key, dim]) => [key, dim.a + ":" + dim.aCount + "/" + dim.b + ":" + dim.bCount]))));
  check("正向与反向题总量为 14 / 14", data.totalA === 14 && data.totalB === 14, data.totalA + " / " + data.totalB);
  check("28 道题文本互不重复", data.uniqueTexts === 28, String(data.uniqueTexts));
  check("题目数据字段完整", data.badFields === 0, String(data.badFields));
  check("五个选项及分值正确", JSON.stringify(data.optionLabels) === JSON.stringify(["很不同意", "不太同意", "不确定", "比较同意", "很同意"]) && JSON.stringify(data.optionValues) === JSON.stringify([-2, -1, 0, 1, 2]));
  check("16 型说明全部存在", data.missingProfiles.length === 0 && data.profileNameCount === 16 && data.profileDescCount === 16, data.missingProfiles.join(","));
  check("16 型说明均有足够内容", data.minDescLength >= 35, String(data.minDescLength));

  // ---------- 首页截图 ----------
  await screenshot("preview-intro-desktop.png", false);

  // ---------- 开始测试、未作答限制、翻页 ----------
  console.log("\n== 答题交互 ==");
  await click("#startBtn");
  await sleep(360);
  let quiz = await readQuiz();
  check("点击开始进入第 1 题", quiz.quizHidden === false && quiz.introHidden === true && quiz.index === 0 && quiz.questionText === data.texts[0] && quiz.screen === "quiz");
  check("开始后焦点位于题目", await ev(`document.activeElement === questionText`));
  check("每题显示五个选项", JSON.stringify(quiz.labels) === JSON.stringify(data.optionLabels) && JSON.stringify(quiz.values) === JSON.stringify(data.optionValues));
  check("第 1 题初始未选中且不能进入下一题", quiz.checkedCount === 0 && quiz.nextDisabled === true);
  check("第 1 题“上一题”禁用", quiz.prevDisabled === true);
  check("进度条初始为 0 / 28", quiz.progressNow === "0" && quiz.progressText.includes("0 / 28") && quiz.progressWidth === "0%", quiz.progressWidth);
  check("未答提示显示", quiz.hint.includes("请选择一个选项后继续") && quiz.hintReady === false);
  await screenshot("preview-quiz-desktop.png", false);

  await click("#nextBtn");
  quiz = await readQuiz();
  check("未作答时点击下一题不会前进", quiz.index === 0 && !quiz.quizHidden);
  await click("#options .option:nth-child(3)");
  quiz = await readQuiz();
  check("可以选中中性选项并解锁下一题", quiz.answers[0] === 0 && quiz.checkedCount === 1 && quiz.checkedIndex === 2 && quiz.nextDisabled === false);
  check("答题后进度与提示更新", quiz.progressNow === "1" && quiz.answeredText === "已完成 1 / 28" && quiz.hint.includes("不确定") && quiz.hintReady === true, quiz.answeredText);
  check("第 1 题仍禁用上一题", quiz.prevDisabled === true);
  await click("#nextBtn");
  quiz = await readQuiz();
  check("进入第 2 题", quiz.index === 1 && quiz.questionNumber === "02" && quiz.questionText === data.texts[1]);
  check("未作答的新题不能前进", quiz.nextDisabled === true && quiz.checkedCount === 0);
  check("第 2 题“上一题”可用", quiz.prevDisabled === false);
  await click("#prevBtn");
  quiz = await readQuiz();
  check("返回第 1 题时保留已选答案", quiz.index === 0 && quiz.answers[0] === 0 && quiz.checkedIndex === 2 && quiz.nextDisabled === false);
  await click("#options .option:nth-child(4)");
  quiz = await readQuiz();
  check("返回后可以改选答案", quiz.answers[0] === 1 && quiz.checkedIndex === 3 && quiz.nextDisabled === false);
  await click("#nextBtn");
  quiz = await readQuiz();
  check("再次进入第 2 题且未选答案不被带入", quiz.index === 1 && quiz.checkedCount === 0 && quiz.nextDisabled === true);
  await click("#options .option:nth-child(5)");
  quiz = await readQuiz();
  check("第 2 题可以正常作答", quiz.answers[1] === 2 && quiz.nextDisabled === false);

  // ---------- 计分函数的所有 16 型与边界 ----------
  console.log("\n== 计分逻辑 ==");
  const scoring = await ev(`(() => {
    function buildAnswers(scorePlan) {
      const answers = Array(TOTAL).fill(0);
      DIMENSIONS.forEach((dim) => {
        const indices = QUESTIONS.map((q, i) => (q.dim === dim.key ? i : -1)).filter((i) => i >= 0);
        let remaining = scorePlan[dim.key] || 0;
        if (remaining < -MAX_DIM_SCORE || remaining > MAX_DIM_SCORE) throw new Error("分数超出范围");
        for (const index of indices) {
          const contribution = Math.max(-2, Math.min(2, remaining));
          remaining -= contribution;
          const q = QUESTIONS[index];
          answers[index] = q.pole === dim.a ? contribution : -contribution;
        }
        if (remaining !== 0) throw new Error("无法分配到题目");
      });
      return answers;
    }

    function extremeAnswers(code) {
      return QUESTIONS.map((q) => {
        const dim = DIMENSION_BY_KEY[q.dim];
        const target = code[DIMENSIONS.indexOf(dim)];
        return q.pole === target ? 2 : -2;
      });
    }

    const extremeErrors = [];
    const allResults = {};
    const codes = [];
    for (let mask = 0; mask < 16; mask += 1) {
      const code = DIMENSIONS.map((dim, index) => ((mask >> index) & 1 ? dim.b : dim.a)).join("");
      codes.push(code);
      const result = calculateResult(extremeAnswers(code));
      if (result.code !== code) extremeErrors.push(code + " -> " + result.code);
      if (result.nearDimensions.length !== 0) extremeErrors.push(code + " 不应有接近维度");
      if (result.tieDimensions.length !== 0) extremeErrors.push(code + " 不应有持平维度");
      if (result.dimensions.some((dim) => !((dim.pctA === 100 && dim.pctB === 0) || (dim.pctA === 0 && dim.pctB === 100)))) {
        extremeErrors.push(code + " 百分比不为极值");
      }
      if (!result.profile || !result.profile.name || !result.profile.description) extremeErrors.push(code + " 缺少类型说明");
      allResults[code] = {
        letters: result.code,
        name: result.profile ? result.profile.name : "",
        pcts: result.dimensions.map((dim) => [dim.pctA, dim.pctB])
      };
    }

    const neutral = calculateResult(Array(TOTAL).fill(0));
    const moderate = calculateResult(buildAnswers({ EI: 2, SN: -2, TF: 0, JP: 7 }));
    const boundary = calculateResult(buildAnswers({ EI: 3, SN: 3, TF: 3, JP: 3 }));

    let lengthError = "没有抛错";
    try { calculateResult(Array(13).fill(0)); } catch (error) { lengthError = error.message; }
    let nullError = "没有抛错";
    try { calculateResult(Array(TOTAL).fill(null)); } catch (error) { nullError = error.message; }

    function summary(result) {
      return {
        code: result.code,
        near: result.nearDimensions.map((dim) => dim.key),
        ties: result.tieDimensions.map((dim) => dim.key),
        dims: result.dimensions.map((dim) => ({
          key: dim.key,
          pcts: [dim.pctA, dim.pctB],
          lead: dim.lead,
          score: dim.score,
          tie: dim.tie,
          near: dim.near
        }))
      };
    }

    return {
      extremeErrors,
      allResults,
      codes,
      neutral: summary(neutral),
      moderate: summary(moderate),
      moderateProfile: { name: moderate.profile.name, description: moderate.profile.description },
      boundary: summary(boundary),
      lengthError,
      nullError
    };
  })()`);

  check("16 型都能由四个维度的选择得到", scoring.extremeErrors.length === 0, scoring.extremeErrors.join("; "));
  check("16 型结果与类型说明一一对应", Object.keys(scoring.allResults).length === 16 && Object.values(scoring.allResults).every((r) => r.name && r.letters.length === 4));
  check("全极端作答得到 100% / 0%", Object.values(scoring.allResults).every((r) => r.pcts.every((pair) => (pair[0] === 100 && pair[1] === 0) || (pair[0] === 0 && pair[1] === 100))));
  check("全部选中性选项时为四个维度持平，默认取后一个字母", scoring.neutral.code === "INFP" && scoring.neutral.ties.length === 4 && scoring.neutral.near.length === 4 && scoring.neutral.dims.every((dim) => dim.pcts[0] === 50 && dim.pcts[1] === 50), scoring.neutral.code);
  check("中等分数百分比换算正确（57/43、43/57、75/25）", JSON.stringify(scoring.moderate.dims.map((dim) => dim.pcts)) === JSON.stringify([[57, 43], [43, 57], [50, 50], [75, 25]]), JSON.stringify(scoring.moderate.dims.map((dim) => dim.pcts)));
  check("接近平衡阈值正确：2 分以内提示，3 分不提示", JSON.stringify(scoring.moderate.near) === JSON.stringify(["EI", "SN", "TF"]) && scoring.boundary.near.length === 0, JSON.stringify(scoring.moderate.near) + " / " + JSON.stringify(scoring.boundary.near));
  check("恰好 50/50 时安全回退到后一个字母", scoring.moderate.code === "ENFJ" && scoring.moderate.ties.length === 1 && scoring.moderate.ties[0] === "TF", scoring.moderate.code);
  check("3 分边界百分比为 61/39", scoring.boundary.dims.every((dim) => dim.pcts[0] === 61 && dim.pcts[1] === 39), JSON.stringify(scoring.boundary.dims.map((dim) => dim.pcts)));
  check("答案数量不够或存在空答案时会拒绝计分", scoring.lengthError !== "没有抛错" && scoring.nullError !== "没有抛错", scoring.lengthError + " / " + scoring.nullError);

  // ---------- 极端作答：完整走完 28 题并得到 INTJ ----------
  console.log("\n== 完整答题流程（INTJ） ==");
  await reloadPage();
  await click("#startBtn");
  await sleep(80);

  const targetCode = "INTJ";
  const flowIssues = [];
  const afterIssues = [];
  for (let i = 0; i < 28; i += 1) {
    const info = await ev(`(() => {
      const q = QUESTIONS[state.index];
      const dimIndex = DIMENSIONS.findIndex((dim) => dim.key === q.dim);
      const dim = DIMENSIONS[dimIndex];
      const target = ${JSON.stringify(targetCode)}[dimIndex];
      const agree = q.pole === target;
      const clickedIndex = agree ? 4 : 0;
      Array.from(document.querySelectorAll("#options .option"))[clickedIndex].click();
      return {
        index: state.index,
        qText: q.text,
        shownText: questionText.textContent,
        clickedIndex: clickedIndex,
        checkedIndex: Array.from(document.querySelectorAll("#options input")).findIndex((el) => el.checked),
        answer: state.answers[state.index],
        nextDisabled: nextBtn.disabled,
        nextText: nextBtn.textContent.replace(/\s*→\s*$/, "").trim(),
        count: questionNumber.textContent,
        progressNow: progressBar.getAttribute("aria-valuenow"),
        answeredText: answeredCount.textContent
      };
    })()`);

    if (info.qText !== data.texts[i]) flowIssues.push("第 " + (i + 1) + " 题文本顺序异常");
    if (info.shownText !== info.qText) flowIssues.push("第 " + (i + 1) + " 题显示文本异常");
    if (info.checkedIndex !== info.clickedIndex) flowIssues.push("第 " + (i + 1) + " 题选中状态异常");
    if (info.answer !== info.clickedIndex - 2) flowIssues.push("第 " + (i + 1) + " 题答案值异常");
    if (info.nextDisabled) flowIssues.push("第 " + (i + 1) + " 题作答后下一题仍禁用");
    if (info.count !== String(i + 1).padStart(2, "0")) flowIssues.push("第 " + (i + 1) + " 题题号显示异常");
    if (info.progressNow !== String(i + 1)) flowIssues.push("第 " + (i + 1) + " 题进度值异常：" + info.progressNow);
    if (info.nextText !== (i === 27 ? "查看结果" : "下一题")) flowIssues.push("第 " + (i + 1) + " 题按钮文字异常：" + info.nextText);

    await click("#nextBtn");
    await sleep(20);

    if (i < 27) {
      const after = await ev(`({
        index: state.index,
        quizHidden: quizScreen.hidden,
        nextDisabled: nextBtn.disabled,
        prevDisabled: prevBtn.disabled,
        anyChecked: Array.from(document.querySelectorAll("#options input")).some((el) => el.checked),
        textMatches: questionText.textContent === QUESTIONS[state.index].text,
        focused: document.activeElement === questionText
      })`);
      if (after.index !== i + 1) afterIssues.push("第 " + (i + 2) + " 题没有前进");
      if (after.quizHidden) afterIssues.push("第 " + (i + 2) + " 题答题区被隐藏");
      if (!after.nextDisabled) afterIssues.push("第 " + (i + 2) + " 题未作答却可前进");
      if (after.anyChecked) afterIssues.push("第 " + (i + 2) + " 题带入了旧选项");
      if (!after.textMatches) afterIssues.push("第 " + (i + 2) + " 题文本未刷新");
      if (after.prevDisabled) afterIssues.push("第 " + (i + 2) + " 题上一题被禁用");
      if (!after.focused) afterIssues.push("第 " + (i + 2) + " 题焦点未落在题目上");
    }
  }
  await sleep(180);

  check("28 题按顺序显示，作答后按钮、题号、进度全部正确", flowIssues.length === 0, flowIssues.join("; "));
  check("每次下一题都清空选中状态、禁用继续并聚焦新题", afterIssues.length === 0, afterIssues.join("; "));

  let result = await readResult();
  check("完成第 28 题后进入结果页", result.screen === "result" && !result.resultHidden && result.quizHidden);
  check("INTJ 四字母与类型名称正确", result.letters === "INTJ" && result.name === data.profiles.INTJ.name, result.letters + " " + result.name);
  check("INTJ 类型说明正确", result.description === data.profiles.INTJ.description);
  check("结果页显示四个维度", result.dimCount === 4 && result.dims.every((dim) => dim.pcts.length === 2));
  check("各维度 100% / 0% 时没有接近提示", result.nearAlertHidden === true && result.badgeCount === 0);
  check("结果页焦点位于结果标题", result.focused === "resultTitle", result.focused);
  check("结果页详细算法默认收起", result.methodOpen === false);

  // ---------- 重新测试按钮 ----------
  console.log("\n== 重新测试 ==");
  quiz = await restartViaUI();
  check("点击重新测试回到第 1 题", !quiz.quizHidden && quiz.index === 0 && quiz.questionText === data.texts[0]);
  check("重新测试清空全部答案", quiz.answers.every((answer) => answer === null) && quiz.checkedCount === 0);
  check("重新测试重置进度、按钮与提示", quiz.prevDisabled && quiz.nextDisabled && quiz.progressNow === "0" && quiz.progressWidth === "0%" && quiz.hintReady === false);
  check("重新测试后旧结果被隐藏", quiz.resultHidden === true);

  // ---------- 全部中性作答：持平、回退与提示 ----------
  console.log("\n== 全中性作答（持平与提示） ==");
  const neutralFlowIssues = [];
  for (let i = 0; i < 28; i += 1) {
    const info = await ev(`(() => {
      Array.from(document.querySelectorAll("#options .option"))[2].click();
      return { index: state.index, answer: state.answers[state.index], nextDisabled: nextBtn.disabled, progressNow: progressBar.getAttribute("aria-valuenow") };
    })()`);
    if (info.index !== i || info.answer !== 0 || info.nextDisabled || info.progressNow !== String(i + 1)) {
      neutralFlowIssues.push("第 " + (i + 1) + " 题中性作答异常");
    }
    await click("#nextBtn");
    await sleep(18);
  }
  await sleep(150);
  result = await readResult();
  check("全中性作答得到 INFP（默认后一个字母）", result.letters === "INFP" && result.name === data.profiles.INFP.name, result.letters);
  check("全中性时 4 个维度都是 50% / 50%", result.dims.length === 4 && result.dims.every((dim) => JSON.stringify(dim.pcts) === JSON.stringify(["50%", "50%"]) && dim.tieClass === true));
  check("全中性时显示接近平衡提示与 4 个持平徽标", result.nearAlertHidden === false && result.nearTitle === "4 个维度比较接近" && result.badgeCount === 4);
  check("持平提示包含后一个字母说明", ["暂取 I", "暂取 N", "暂取 F", "暂取 P"].every((piece) => result.nearText.includes(piece)), result.nearText);
  check("各维度徽标说明完全持平", result.dims.every((dim, index) => dim.badge === "完全持平 · 暂取 " + ["I", "N", "F", "P"][index]), JSON.stringify(result.dims.map((dim) => dim.badge)));
  check("持平维度的两端都标记为已选", result.dims.every((dim) => JSON.stringify(dim.leads) === JSON.stringify([true, true])));
  check("中性全程翻页正常", neutralFlowIssues.length === 0, neutralFlowIssues.join("; "));

  // ---------- 接近平衡：3 个维度提示，1 个维度清晰 ----------
  console.log("\n== 接近平衡与正常维度 ==");
  quiz = await restartViaUI();
  check("再次重新测试后答案为空", quiz.answers.every((answer) => answer === null) && quiz.nextDisabled && quiz.prevDisabled);
  const plan = {
    EI: [1, 1, 0, 0, 0, 0, 0],
    SN: [-1, -1, 0, 0, 0, 0, 0],
    TF: [0, 0, 0, 0, 0, 0, 0],
    JP: [1, 1, 1, 1, 1, 1, 1]
  };
  const moderateFlowIssues = [];
  for (let i = 0; i < 28; i += 1) {
    const info = await ev(`(() => {
      const q = QUESTIONS[state.index];
      const dim = DIMENSION_BY_KEY[q.dim];
      const ordinal = QUESTIONS.slice(0, state.index).filter((item) => item.dim === q.dim).length;
      const contribution = ${JSON.stringify(plan)}[q.dim][ordinal];
      const value = q.pole === dim.a ? contribution : -contribution;
      Array.from(document.querySelectorAll("#options .option"))[value + 2].click();
      return {
        index: state.index,
        answer: state.answers[state.index],
        expected: value,
        nextDisabled: nextBtn.disabled,
        progressNow: progressBar.getAttribute("aria-valuenow")
      };
    })()`);
    if (info.index !== i || info.answer !== info.expected || info.nextDisabled || info.progressNow !== String(i + 1)) {
      moderateFlowIssues.push("第 " + (i + 1) + " 题异常：" + JSON.stringify(info));
    }
    await click("#nextBtn");
    await sleep(18);
  }
  await sleep(400);
  result = await readResult();
  check("中等分数流程没有交互异常", moderateFlowIssues.length === 0, moderateFlowIssues.join("; "));
  check("结果为 ENFJ 且类型说明对应", result.letters === "ENFJ" && result.name === data.profiles.ENFJ.name && result.description === data.profiles.ENFJ.description, result.letters);
  check("四字母含义行正确", result.codeLine === "E 外向 · N 直觉 · F 情感 · J 计划", result.codeLine);
  check("三个维度显示接近徽标，一个清晰维度不显示", result.badgeCount === 3 && result.dims[0].badge === "接近平衡" && result.dims[1].badge === "接近平衡" && result.dims[2].badge === "完全持平 · 暂取 F" && result.dims[3].badge === "", JSON.stringify(result.dims.map((dim) => dim.badge)));
  check("接近提示标题显示 3 个维度", result.nearAlertHidden === false && result.nearTitle === "3 个维度比较接近", result.nearTitle);
  check("接近提示列出维度与百分比", ["能量来源（E 57% / I 43%）", "信息获取（S 43% / N 57%）", "决策方式（T 50% / F 50%，完全持平，按规则暂取 F）"].every((piece) => result.nearText.includes(piece)), result.nearText);
  check("接近提示不包含清晰的 JP 维度", !result.nearText.includes("生活方式"));
  check("不同维度的百分比和领先端正确", JSON.stringify(result.dims.map((dim) => dim.pcts)) === JSON.stringify([["57%", "43%"], ["43%", "57%"], ["50%", "50%"], ["75%", "25%"]]), JSON.stringify(result.dims.map((dim) => dim.pcts)));
  check("清晰维度只高亮领先端", JSON.stringify(result.dims[3].leads) === JSON.stringify([true, false]) && result.dims[3].tieClass === false);
  check("接近维度只高亮领先的一侧", JSON.stringify(result.dims[0].leads) === JSON.stringify([true, false]) && JSON.stringify(result.dims[1].leads) === JSON.stringify([false, true]));
  await screenshot("preview-result-desktop.png", true);

  // ---------- 响应式与溢出 ----------
  console.log("\n== 响应式 ==");
  await setViewport(390, 844, true);
  let overflow = await overflowInfo();
  check("390px 结果页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
  await screenshot("preview-result-mobile.png", true);

  await setViewport(320, 568, true);
  overflow = await overflowInfo();
  check("320px 结果页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
  await reloadPage();
  overflow = await overflowInfo();
  check("320px 首页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
  await click("#startBtn");
  await sleep(80);
  overflow = await overflowInfo();
  const narrowQuiz = await ev(`({
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    labelWidths: Array.from(document.querySelectorAll(".option-label")).map((el) => el.getBoundingClientRect().width),
    optionWidths: Array.from(document.querySelectorAll(".option")).map((el) => el.getBoundingClientRect().width),
    viewport: window.innerWidth
  })`);
  check("320px 答题页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify({ ...overflow, labels: narrowQuiz.labelWidths, options: narrowQuiz.optionWidths }));
  check("320px 选项标签不超出各自按钮", narrowQuiz.labelWidths.every((width, index) => width <= narrowQuiz.optionWidths[index] + 0.5), JSON.stringify(narrowQuiz));

  await setViewport(390, 844, true);
  await reloadPage();
  await screenshot("preview-intro-mobile.png", false);
  await click("#startBtn");
  await sleep(420);
  await screenshot("preview-quiz-mobile.png", false);

  await setViewport(768, 1024, false);
  await reloadPage();
  overflow = await overflowInfo();
  check("768px 首页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
  await click("#startBtn");
  await sleep(80);
  overflow = await overflowInfo();
  check("768px 答题页无横向溢出", overflow.docWidth <= overflow.innerWidth + 1 && overflow.bodyWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));

  // ---------- 资源与隐私 ----------
  console.log("\n== 资源与错误 ==");
  const externalRequests = requests.filter((url) => /^https?:/i.test(url));
  check("全程没有外部 HTTP(S) 请求", externalRequests.length === 0, externalRequests.slice(0, 5).join(", "));
  const storage = await ev(`(() => { try { return { local: localStorage.length, session: sessionStorage.length, cookie: document.cookie }; } catch (error) { return { blocked: true }; } })()`);
  check("没有写入 localStorage / sessionStorage / Cookie", storage.local === 0 && storage.session === 0 && storage.cookie === "", JSON.stringify(storage));
  check("没有未捕获异常", exceptions.length === 0, exceptions.join("; "));
  check("没有 console.error", consoleErrors.length === 0, consoleErrors.join("; "));
  check("没有浏览器错误日志", logErrors.length === 0, logErrors.join("; "));

} catch (error) {
  failures += 1;
  console.error("\n测试脚本运行失败：" + (error && error.stack ? error.stack : error));
} finally {
  await teardown();
}

console.log(`\n${passes}/${passes + failures} 项检查通过`);
if (failures > 0) {
  console.log("失败项：" + checks.filter((item) => !item.ok).map((item) => item.name).join(" | "));
  process.exitCode = 1;
}
