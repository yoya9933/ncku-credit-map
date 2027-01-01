import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const edgeCandidates = [
  process.env.EDGE_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/microsoft-edge",
  "/usr/bin/microsoft-edge-stable",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
].filter(Boolean);
const edgePath = edgeCandidates.find((candidate) => existsSync(candidate));
if (!edgePath) throw new Error("找不到 Microsoft Edge，無法執行無頭 E2E。");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const listen = (server, port = 0) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server.address().port));
  });

const freePort = async () => {
  const server = createNetServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const staticServer = createServer((request, response) => {
  const requestPath = decodeURIComponent((request.url || "/").split("?")[0]);
  const relative = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
  const filePath = join(root, relative);
  if (!filePath.startsWith(root) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  response.writeHead(200, {
    "content-type": mime[extname(filePath)] || "application/octet-stream",
    "cache-control": "no-store",
  });
  response.end(readFileSync(filePath));
});

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.errors = [];
  }

  async connect() {
    const Socket = globalThis.WebSocket;
    this.socket = new Socket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
        else entry.resolve(message.result);
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(
          `exception: ${message.params.exceptionDetails?.text || "unknown"} ${
            message.params.exceptionDetails?.exception?.description || ""
          }`.trim(),
        );
      }
      if (
        message.method === "Runtime.consoleAPICalled" &&
        message.params.type === "error"
      ) {
        this.errors.push(
          `console.error: ${message.params.args.map((arg) => arg.value ?? arg.description).join(" ")}`,
        );
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        this.errors.push(`log.error: ${message.params.entry.text}`);
      }
      const handlers = this.listeners.get(message.method) || [];
      handlers.forEach((handler) => handler(message.params));
    });
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), timeout);
      const handler = (params) => {
        globalThis.clearTimeout(timer);
        const list = this.listeners.get(method) || [];
        this.listeners.set(
          method,
          list.filter((item) => item !== handler),
        );
        resolve(params);
      };
      this.listeners.set(method, [...(this.listeners.get(method) || []), handler]);
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      this.errors.push("close: failed to close websocket");
    }
  }
}

async function waitFor(check, label, timeout = 8000, interval = 50) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timeout waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

const serverPort = await listen(staticServer);
const debugPort = await freePort();
const userDataDir = mkdtempSync(join(tmpdir(), "ncku-edge-profile-"));
const downloadDir = mkdtempSync(join(tmpdir(), "ncku-edge-downloads-"));
const url = `http://127.0.0.1:${serverPort}/index.html`;
const edge = spawn(
  edgePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-features=msEdgeSidebarV2",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    "--window-size=1280,900",
    "about:blank",
  ],
  { stdio: "ignore" },
);

let client;
let exitCode = 0;
try {
  const targets = await waitFor(
    async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (!response.ok) return null;
      const list = await response.json();
      const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
      return page ? [page] : null;
    },
    "Edge DevTools target",
    15000,
  );
  client = new CdpClient(targets[0].webSocketDebuggerUrl);
  await client.connect();
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  await client.send("Log.enable");
  await client.send("DOM.enable");
  await client.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadDir,
    eventsEnabled: true,
  });

  const evaluate = async (expression) => {
    const response = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        `Page evaluation failed: ${
          response.exceptionDetails.exception?.description || response.exceptionDetails.text
        }`,
      );
    }
    return response.result.value;
  };

  const overflowReport = () =>
    evaluate(`(() => {
      const doc = document.documentElement;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const offenders = [];
      for (const node of document.querySelectorAll("body *")) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (style.position === "fixed") continue;
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right > vw + 0.5 || rect.left < -0.5) {
          offenders.push({
            tag: node.tagName,
            id: node.id,
            className: String(node.className || "").slice(0, 80),
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
          });
        }
      }
      return {
        vw,
        vh,
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        offenders: offenders.slice(0, 6),
      };
    })()`);

  const assertNoOverflow = async (label) => {
    const report = await overflowReport();
    assert.ok(
      report.scrollWidth <= report.vw + 0.5 && report.bodyScrollWidth <= report.vw + 0.5,
      `${label} horizontally overflows: ${JSON.stringify(report)}`,
    );
    assert.equal(
      report.offenders.length,
      0,
      `${label} has overflowing elements: ${JSON.stringify(report.offenders)}`,
    );
    return report;
  };

  const keyCodes = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
  };
  const pressKey = async (key, { shift = false } = {}) => {
    const base = {
      key,
      code: key,
      windowsVirtualKeyCode: keyCodes[key],
      nativeVirtualKeyCode: keyCodes[key],
      modifiers: shift ? 8 : 0,
    };
    const isEnter = key === "Enter";
    await client.send("Input.dispatchKeyEvent", {
      type: isEnter ? "keyDown" : "rawKeyDown",
      ...base,
      ...(isEnter ? { text: "\r" } : {}),
    });
    await client.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };

  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const loadEvent = client.once("Page.loadEventFired");
  await client.send("Page.navigate", { url });
  await loadEvent;
  await waitFor(
    async () =>
      (await evaluate(
        `!document.querySelector("#appLoading") || document.querySelector("#appLoading").hidden`,
      )) && (await evaluate(`document.querySelectorAll("#courseBody tr").length > 0`)),
    "initial render",
  );
  await assertNoOverflow("desktop 1280px");

  const focusableListExpression = `[...document.querySelectorAll("#courseDialog button:not([disabled]), #courseDialog input:not([disabled]):not([type='hidden']), #courseDialog select:not([disabled]), #courseDialog textarea:not([disabled]), #courseDialog a[href]")].filter((node) => node.getClientRects().length > 0)`;
  await evaluate(`(() => {
    const button = document.querySelector("#addCourse");
    button.focus();
    return document.activeElement === button;
  })()`);
  await pressKey("Enter");
  await waitFor(
    async () => await evaluate(`document.querySelector("#courseDialog").open`),
    "keyboard open course dialog",
  );
  const keyboardOpen = await evaluate(`(() => {
    const dialog = document.querySelector("#courseDialog");
    const focusables = ${focusableListExpression};
    return {
      focusedInside: dialog.contains(document.activeElement),
      activeName: document.activeElement?.getAttribute("name"),
      count: focusables.length,
    };
  })()`);
  assert.equal(keyboardOpen.focusedInside, true, "focus should move into course dialog");
  assert.equal(keyboardOpen.activeName, "courseCode", "first form field should receive focus");
  assert.ok(keyboardOpen.count > 0, "course dialog should expose focusable controls");
  await evaluate(`(() => {
    const focusables = ${focusableListExpression};
    focusables[focusables.length - 1].focus();
    return true;
  })()`);
  await pressKey("Tab");
  assert.equal(
    await evaluate(
      `document.activeElement === (${focusableListExpression})[0]`,
    ),
    true,
    "Tab from last dialog control should wrap to first",
  );
  await pressKey("Tab", { shift: true });
  assert.equal(
    await evaluate(`(() => {
      const focusables = ${focusableListExpression};
      return document.activeElement === focusables[focusables.length - 1];
    })()`),
    true,
    "Shift+Tab from first dialog control should wrap to last",
  );
  await pressKey("Escape");
  await waitFor(
    async () => await evaluate(`!document.querySelector("#courseDialog").open`),
    "Escape closes course dialog",
  );
  assert.equal(
    await evaluate(`document.activeElement === document.querySelector("#addCourse")`),
    true,
    "closing course dialog should restore focus to #addCourse",
  );

  const added = await evaluate(`(() => {
    document.querySelector("#addCourse").click();
    const dialog = document.querySelector("#courseDialog");
    if (!dialog.open) throw new Error("course dialog did not open");
    const form = document.querySelector("#courseForm");
    form.elements.courseCode.value = "E2E-ADD";
    form.elements.officialCourseCode.value = "E2E000";
    form.elements.courseName.value = "E2E 新增課程";
    form.elements.credits.value = "2";
    form.elements.recognizedCredits.value = "2";
    form.elements.requirementGroup.value = "elective";
    form.elements.generalSubarea.value = "";
    form.elements.status.value = "未修";
    form.elements.grade.value = "";
    form.elements.expectedGrade.value = "80";
    form.elements.term.value = "115-1";
    form.elements.teacher.value = "E2E";
    form.elements.location.value = "E2E";
    form.elements.prerequisites.value = "";
    form.elements.departmentElective.checked = true;
    form.elements.countsTowardGraduation.checked = true;
    form.elements.gateProgress.value = "0";
    form.requestSubmit();
    if (dialog.open) throw new Error("course dialog stayed open after submit");
    const row = [...document.querySelectorAll("#courseBody tr")].find((item) =>
      item.textContent.includes("E2E 新增課程"),
    );
    if (!row) throw new Error("new course row missing");
    return { id: row.dataset.id, rowCount: document.querySelectorAll("#courseBody tr").length };
  })()`);
  assert.ok(added.id, "new course should have an id");

  const formulaCourse = await evaluate(`(() => {
    document.querySelector("#addCourse").click();
    const dialog = document.querySelector("#courseDialog");
    if (!dialog.open) throw new Error("course dialog did not open for CSV course");
    const form = document.querySelector("#courseForm");
    form.elements.courseCode.value = "E2E-CSV";
    form.elements.officialCourseCode.value = "E2E001";
    form.elements.courseName.value = "=1+1 危險公式";
    form.elements.credits.value = "1";
    form.elements.recognizedCredits.value = "1";
    form.elements.requirementGroup.value = "elective";
    form.elements.generalSubarea.value = "";
    form.elements.status.value = "未修";
    form.elements.grade.value = "";
    form.elements.expectedGrade.value = "";
    form.elements.term.value = "115-1";
    form.elements.teacher.value = "E2E";
    form.elements.location.value = "E2E";
    form.elements.prerequisites.value = "";
    form.elements.departmentElective.checked = true;
    form.elements.countsTowardGraduation.checked = true;
    form.elements.gateProgress.value = "0";
    form.requestSubmit();
    if (dialog.open) throw new Error("course dialog stayed open after CSV course submit");
    const row = [...document.querySelectorAll("#courseBody tr")].find((item) =>
      item.textContent.includes("=1+1 危險公式"),
    );
    if (!row) throw new Error("CSV formula course row missing");
    return { id: row.dataset.id };
  })()`);
  assert.ok(formulaCourse.id, "CSV formula course should have an id");

  await evaluate(`(() => {
    const row = document.querySelector('#courseBody tr[data-id="' + ${JSON.stringify(added.id)} + '"]');
    const select = row.querySelector('select[data-field="status"]');
    select.value = "已修";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    async () =>
      await evaluate(
        `(() => {
          const raw = localStorage.getItem("nckuCreditMapStateV2");
          if (!raw) return false;
          const state = JSON.parse(raw);
          const course = state.courses.find((item) => item.id === ${JSON.stringify(added.id)});
          return Boolean(course && course.status === "已修" && course.expectedGrade === "80");
        })()`,
      ),
    "mark course completed",
  );

  await evaluate(`(() => {
    document.querySelector("#autoMinCredits").value = "9";
    document.querySelector("#autoTargetCredits").value = "11";
    document.querySelector("#autoMaxCredits").value = "12";
    document.querySelector("#autoMaxRisk").value = "3.5";
    document.querySelector("#autoHighRisk").value = "2";
    document.querySelector("#runAutoPlanner").click();
    return true;
  })()`);
  const plannerResult = await waitFor(
    async () =>
      await evaluate(`(() => {
        const cards = [...document.querySelectorAll("#autoPlanResults article")];
        return cards.length
          ? {
              count: cards.length,
              status: document.querySelector("#autoPlanStatus").textContent,
              first: cards[0].textContent,
            }
          : null;
      })()`),
    "auto planner result",
  );
  assert.ok(plannerResult.count >= 1, "auto planner should render at least one plan");
  assert.match(plannerResult.status, /找到/);
  assert.match(plannerResult.first, /平均風險/);

  await evaluate(`document.querySelector("#exportJson").click()`);
  const exportPath = join(downloadDir, "ncku-credit-map-v2.json");
  await waitFor(
    async () => {
      if (!existsSync(exportPath)) return false;
      return statSync(exportPath).size > 50;
    },
    "JSON export download",
  );
  const exported = JSON.parse(readFileSync(exportPath, "utf8"));
  assert.equal(exported.version, 2);
  const exportedCourse = exported.courses.find((course) => course.courseCode === "E2E-ADD");
  assert.ok(exportedCourse, "exported JSON should include the added course");
  assert.equal(exportedCourse.status, "已修");
  assert.equal(exportedCourse.recognizedCredits, 2);

  await evaluate(`document.querySelector("#exportCsv").click()`);
  const csvPath = join(downloadDir, "ncku-credit-map-v2.csv");
  await waitFor(
    async () => existsSync(csvPath) && statSync(csvPath).size > 50,
    "CSV export download",
  );
  const csvBytes = readFileSync(csvPath);
  assert.deepEqual(
    [...csvBytes.subarray(0, 3)],
    [0xef, 0xbb, 0xbf],
    "CSV export must start with UTF-8 BOM",
  );
  const csvText = csvBytes.toString("utf8");
  assert.ok(csvText.startsWith("\uFEFF"), "CSV text should include BOM character");
  assert.equal(
    csvText.slice(1).split("\n")[0],
    "id,courseCode,officialCourseCode,courseName,credits,recognizedCredits,requirementGroup,generalSubarea,status,semester,grade,expectedGrade,countsTowardGraduation,departmentElective,decision,gpaRisk",
    "CSV header should be stable",
  );
  assert.ok(csvText.includes('"E2E-ADD"'), "CSV export should include added course");
  assert.ok(
    csvText.includes('"\'=1+1 危險公式"'),
    "CSV formula injection value should be prefixed with an apostrophe",
  );

  await evaluate(`document.querySelector("#resetDemo").focus()`);
  await pressKey("Enter");
  await waitFor(
    async () => await evaluate(`document.querySelector("#confirmDialog").open`),
    "keyboard open confirm dialog",
  );
  const confirmKeyboard = await evaluate(`(() => {
    const dialog = document.querySelector("#confirmDialog");
    return { focusedInside: dialog.contains(document.activeElement), activeId: document.activeElement.id };
  })()`);
  assert.equal(confirmKeyboard.focusedInside, true, "confirm dialog should take focus");
  assert.equal(confirmKeyboard.activeId, "confirmCancel", "safe cancel action should be focused");
  await pressKey("Tab", { shift: true });
  assert.equal(
    await evaluate(`document.activeElement.id`),
    "confirmAccept",
    "Shift+Tab should wrap to confirm accept",
  );
  await pressKey("Tab");
  assert.equal(
    await evaluate(`document.activeElement.id`),
    "confirmCancel",
    "Tab should wrap back to confirm cancel",
  );
  await pressKey("Escape");
  await waitFor(
    async () => await evaluate(`!document.querySelector("#confirmDialog").open`),
    "Escape closes confirm dialog",
  );
  assert.equal(
    await evaluate(`document.activeElement === document.querySelector("#resetDemo")`),
    true,
    "closing confirm dialog should restore focus to reset trigger",
  );
  assert.equal(
    await evaluate(`(() => {
      const state = JSON.parse(localStorage.getItem("nckuCreditMapStateV2"));
      return state.courses.some((course) => course.courseCode === "E2E-ADD");
    })()`),
    true,
    "Escape on confirm dialog must not reset state",
  );

  await evaluate(`document.querySelector("#resetDemo").click()`);
  const dialogInfo = await waitFor(
    async () =>
      await evaluate(`(() => {
        const dialog = document.querySelector("#confirmDialog");
        if (!dialog || !dialog.open) return null;
        const rect = dialog.getBoundingClientRect();
        const style = getComputedStyle(dialog);
        return {
          open: dialog.open,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          centerX: rect.left + rect.width / 2,
          centerY: rect.top + rect.height / 2,
          vw: document.documentElement.clientWidth,
          vh: document.documentElement.clientHeight,
          marginLeft: style.marginLeft,
          marginRight: style.marginRight,
          position: style.position,
          insetInlineStart: style.insetInlineStart,
          insetInlineEnd: style.insetInlineEnd,
        };
      })()`),
    "reset confirm dialog",
  );
  assert.ok(
    Math.abs(dialogInfo.centerX - dialogInfo.vw / 2) <= 2,
    `confirm dialog horizontally centered: ${JSON.stringify(dialogInfo)}`,
  );
  assert.ok(
    Math.abs(dialogInfo.centerY - dialogInfo.vh / 2) <= 2,
    `confirm dialog vertically centered: ${JSON.stringify(dialogInfo)}`,
  );
  assert.ok(dialogInfo.left >= 0 && dialogInfo.top >= 0);
  assert.ok(dialogInfo.right <= dialogInfo.vw && dialogInfo.bottom <= dialogInfo.vh);
  await evaluate(`document.querySelector("#confirmAccept").click()`);
  await waitFor(
    async () =>
      await evaluate(`(() => {
        const raw = localStorage.getItem("nckuCreditMapStateV2");
        if (!raw) return false;
        const state = JSON.parse(raw);
        const dialog = document.querySelector("#confirmDialog");
        return !dialog.open && !state.courses.some((course) => course.courseCode === "E2E-ADD");
      })()`),
    "reset confirmation applied",
  );

  const fileNode = await client.send("Runtime.evaluate", {
    expression: `document.querySelector("#importJson")`,
  });
  await client.send("DOM.setFileInputFiles", {
    files: [exportPath],
    objectId: fileNode.result.objectId,
  });
  await waitFor(
    async () =>
      await evaluate(`(() => {
        const raw = localStorage.getItem("nckuCreditMapStateV2");
        if (!raw) return false;
        const state = JSON.parse(raw);
        const course = state.courses.find((item) => item.courseCode === "E2E-ADD");
        return Boolean(course && course.status === "已修") &&
          document.querySelector("#status").textContent.includes("已匯入");
      })()`),
    "JSON import restore",
  );
  const restored = await evaluate(`(() => {
    const state = JSON.parse(localStorage.getItem("nckuCreditMapStateV2"));
    const course = state.courses.find((item) => item.courseCode === "E2E-ADD");
    return {
      count: state.courses.length,
      course: { id: course.id, status: course.status, credits: course.credits, recognizedCredits: course.recognizedCredits },
      rowPresent: [...document.querySelectorAll("#courseBody tr")].some((row) => row.textContent.includes("E2E 新增課程")),
    };
  })()`);
  assert.equal(restored.count, exported.courses.length, "import should restore exact course count");
  assert.deepEqual(restored.course, {
    id: exportedCourse.id,
    status: "已修",
    credits: 2,
    recognizedCredits: 2,
  });
  assert.equal(restored.rowPresent, true);

  const badJsonPath = join(downloadDir, "invalid-import.json");
  writeFileSync(
    badJsonPath,
    '{"version":2,"__proto__":{"polluted":true},"courses":[{"id":"dup","courseCode":"DUP-A","courseName":"甲","credits":1},{"id":"dup","courseCode":"DUP-B","courseName":"乙","credits":1}]}',
    "utf8",
  );
  const beforeBadImport = await evaluate(`(() => ({
    stateRaw: localStorage.getItem("nckuCreditMapStateV2"),
    snapshotsRaw: localStorage.getItem("nckuCreditMapSnapshotsV2"),
    rowCount: document.querySelectorAll("#courseBody tr").length,
  }))()`);
  const badFileNode = await client.send("Runtime.evaluate", {
    expression: `document.querySelector("#importJson")`,
  });
  await client.send("DOM.setFileInputFiles", {
    files: [badJsonPath],
    objectId: badFileNode.result.objectId,
  });
  await waitFor(
    async () =>
      await evaluate(`(() => {
        const status = document.querySelector("#status");
        return status.classList.contains("error") && status.textContent.includes("重複 id");
      })()`),
    "invalid JSON import error",
  );
  const afterBadImport = await evaluate(`(() => ({
    stateRaw: localStorage.getItem("nckuCreditMapStateV2"),
    snapshotsRaw: localStorage.getItem("nckuCreditMapSnapshotsV2"),
    rowCount: document.querySelectorAll("#courseBody tr").length,
    polluted: ({}).polluted,
    dialogOpen: document.querySelector("#confirmDialog").open || document.querySelector("#courseDialog").open,
    addedPresent: JSON.parse(localStorage.getItem("nckuCreditMapStateV2")).courses.some((course) => course.courseCode === "E2E-ADD"),
    formulaPresent: JSON.parse(localStorage.getItem("nckuCreditMapStateV2")).courses.some((course) => course.courseCode === "E2E-CSV"),
  }))()`);
  assert.equal(afterBadImport.stateRaw, beforeBadImport.stateRaw, "failed import must not alter stored state");
  assert.equal(afterBadImport.snapshotsRaw, beforeBadImport.snapshotsRaw, "failed import must not add snapshots");
  assert.equal(afterBadImport.rowCount, beforeBadImport.rowCount, "failed import must not alter rendered rows");
  assert.equal(afterBadImport.addedPresent, true);
  assert.equal(afterBadImport.formulaPresent, true);
  assert.equal(afterBadImport.polluted, undefined);
  assert.equal(afterBadImport.dialogOpen, false);

  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(100);
  const mobileReport = await assertNoOverflow("mobile 390px");

  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(100);
  const desktopFinalReport = await assertNoOverflow("desktop 1280px final");

  assert.deepEqual(client.errors, [], `console/page errors: ${client.errors.join(" | ")}`);
  console.log(
    `headless Edge E2E passed: desktop=${desktopFinalReport.vw}px scrollWidth=${desktopFinalReport.scrollWidth}, mobile=${mobileReport.vw}px scrollWidth=${mobileReport.scrollWidth}, plannerPlans=${plannerResult.count}, exportedCourses=${exported.courses.length}, consoleErrors=${client.errors.length}`,
  );
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (client?.errors?.length) console.error("captured browser errors:", client.errors);
} finally {
  try {
    client?.close();
  } catch {
    exitCode = 1;
  }
  try {
    edge.kill();
  } catch {
    // ignore cleanup errors
  }
  await new Promise((resolve) => staticServer.close(resolve));
  await sleep(200);
  for (const dir of [userDataDir, downloadDir]) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}
process.exit(exitCode);
