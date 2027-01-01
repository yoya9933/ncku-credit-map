import {
  APP_CONFIG,
  COURSE_STATUSES,
  DECISIONS,
  MAX_IMPORT_COURSES,
  PLAN_CONFIG,
  REQUIREMENT_GROUPS,
  REQUIREMENTS,
  buildDependencyGraph,
  calculateConflicts,
  calculateGpaProjection,
  calculateGraduation,
  calculateRiskSummary,
  candidateCourses,
  createCleanDefaultState,
  decisionLabel,
  deleteCourse,
  exportCoursesToCsv,
  importBackupPayload,
  mergeCsvIntoState,
  normalizeCourse,
  parseBackupPayload,
  planStats,
  serializeBackup,
  upsertCourse,
} from "./app-core.js";

const storage = (() => {
  try {
    return localStorage;
  } catch {
    return null;
  }
})();
let state = createCleanDefaultState();
let searchText = "";
const $ = (selector) => document.querySelector(selector);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function setStatus(text, error = false) {
  const node = $("#status");
  if (!node) return;
  node.textContent = text;
  node.className = error ? "status error" : "status";
}

function save() {
  if (!storage) return;
  try {
    storage.setItem(APP_CONFIG.storageKey, JSON.stringify(state));
  } catch (error) {
    setStatus(`儲存失敗：${error.message}`, true);
  }
}

function readSnapshots() {
  if (!storage) return [];
  try {
    const value = JSON.parse(storage.getItem(APP_CONFIG.snapshotKey) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeSnapshots(items) {
  if (!storage) return;
  try {
    storage.setItem(APP_CONFIG.snapshotKey, JSON.stringify(items.slice(-APP_CONFIG.maxSnapshots)));
  } catch (error) {
    setStatus(`快照儲存失敗：${error.message}`, true);
  }
}

function snapshot(reason, snapshotState = state) {
  const items = readSnapshots();
  items.push({ at: new Date().toISOString(), reason, state: snapshotState });
  writeSnapshots(items);
  renderSnapshotStatus();
}

function undo() {
  const items = readSnapshots();
  const last = items.pop();
  if (!last) {
    setStatus("目前沒有可復原的快照。", true);
    return;
  }
  try {
    const restored = parseBackupPayload(last.state);
    writeSnapshots(items);
    state = restored;
    save();
    render();
    setStatus(`已復原：${last.reason}`);
  } catch (error) {
    writeSnapshots(items);
    renderSnapshotStatus();
    setStatus(`快照已損毀，無法復原：${error.message}`, true);
  }
}

function safeStore(key, value) {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRead(key) {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function load() {
  if (!storage) return;
  const current = safeRead(APP_CONFIG.storageKey);
  if (current) {
    try {
      state = parseBackupPayload(current);
      return;
    } catch {
      safeStore(`${APP_CONFIG.storageKey}-corrupt-${Date.now()}`, current);
      setStatus("目前資料格式異常，原始內容已保留為 recovery 備份。", true);
    }
  }
  const legacy = safeRead(APP_CONFIG.legacyStorageKey);
  if (!legacy) return;
  try {
    state = parseBackupPayload(legacy);
    safeStore(`${APP_CONFIG.legacyStorageKey}-pre-v2-backup`, legacy);
    save();
    setStatus("已從 V1 遷移到 V2；舊資料已保留備份。");
  } catch {
    safeStore(`${APP_CONFIG.legacyStorageKey}-corrupt-${Date.now()}`, legacy);
    setStatus("舊資料格式異常，已保留原始備份。", true);
  }
}

function yesNo(value) {
  return value ? "完成" : "未完成";
}

function renderDashboard() {
  const g = calculateGraduation(state.courses);
  const risk = calculateRiskSummary(state.courses);
  const cards = [
    ["畢業認列", `${g.total.recognized} / ${g.total.required}`],
    ["專業＋設計必修", `${g.major.recognized} / ${g.major.required}`],
    ["通識", `${g.general.recognized} / ${g.general.required}`],
    ["開放選修", `${g.elective.recognized} / ${g.elective.required}`],
    ["本系選修", `${g.elective.departmentRecognized} / ${g.elective.departmentRequired}`],
    ["未完成高風險", String(risk.highRisk.length)],
  ];
  $("#dashboard").replaceChildren(
    ...cards.map(([label, value]) => {
      const node = el("div", null, "metric");
      node.append(el("strong", label), el("span", value));
      return node;
    }),
  );

  const generalRules = g.general.rules;
  const rules = [
    `正式專業必修 ${g.major.core}/${REQUIREMENTS.major.core} 學分（${g.major.coreCompletedCount}/${g.major.coreRequiredCount} 門）`,
    `設計必修 ${g.major.design}/${REQUIREMENTS.major.design.requiredCredits} 學分${g.major.designOverflow ? `；另有 ${g.major.designOverflow} 學分移入選修` : ""}`,
    `水利及海洋工程概論修課紀錄：${yesNo(g.requiredElective.recordSatisfied)}；取得學分 ${g.requiredElective.recognized}/${g.requiredElective.required}`,
    `語文通識 ${generalRules.language.recognized}/${generalRules.language.required}（中文 ${generalRules.language.chinese}/${generalRules.language.chineseRequired}、外文 ${generalRules.language.foreign}/${generalRules.language.foreignRequired}）`,
    `踏溯台南 ${generalRules.tainan.recognized}/${generalRules.tainan.required} 學分`,
    `領域通識 ${generalRules.domain.recognized} 學分；涵蓋 ${generalRules.domain.distinctAreas}/${generalRules.domain.requiredDistinctAreas} 領域；自然與工程科學認列 ${generalRules.domain.naturalEngineeringRecognizedCourses}/${generalRules.domain.naturalEngineeringRawCourses} 門`,
    `融合通識 ${generalRules.fusion.recognized}/${generalRules.fusion.minimum} 學分`,
    `體育 ${g.gates.pe.completed}/${g.gates.pe.required} 學期`,
    `英語畢業門檻（B2 或補強英文）：${yesNo(g.gates.english.satisfied)}`,
    `自動畢業檢核：${g.graduationReady ? "全部自動規則已滿足" : "仍有自動規則未滿足"}`,
    ...g.manualChecks.map((text) => `人工確認：${text}`),
  ];
  $("#ruleSummary").replaceChildren(...rules.map((text) => el("li", text)));
}

function renderCandidates() {
  const rows = candidateCourses(state.courses);
  const tbody = $("#candidateBody");
  tbody.replaceChildren();
  rows.forEach((course) => {
    const tr = document.createElement("tr");
    const missing = course.eligibility.missing.map(
      (requirement) => requirement.label || requirement.courseCode || requirement.courseName,
    );
    const values = [
      course.courseName,
      `${course.credits}`,
      decisionLabel(course.decision),
      course.eligibility.eligible ? "可修" : `先修未滿：${missing.join("、")}`,
    ];
    ["課程", "學分", "決策", "資格"].forEach((label, index) => {
      const td = el("td", values[index]);
      td.dataset.label = label;
      tr.append(td);
    });
    tbody.append(tr);
  });
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = el("td", "目前沒有候選課");
    td.colSpan = 4;
    tr.append(td);
    tbody.append(tr);
  }
}

function renderConflicts() {
  const eligible = candidateCourses(state.courses).filter((course) => course.eligibility.eligible);
  const conflicts = calculateConflicts(eligible);
  const list = $("#conflictList");
  list.replaceChildren(
    ...conflicts.map((item) => el("li", `${item.courseA.courseName} ↔ ${item.courseB.courseName}`)),
  );
  if (!conflicts.length) list.append(el("li", "目前候選課沒有自動偵測到衝堂。"));
}

function renderPlans() {
  $("#plans").replaceChildren(
    ...PLAN_CONFIG.map((plan) => {
      const stats = planStats(state.courses, plan);
      const card = el(
        "div",
        null,
        `decision-plan-card ${stats.valid ? "" : "warning"}`.trim(),
      );
      card.append(
        el("h3", plan.label),
        el(
          "p",
          `${stats.totalCredits} 學分｜平均風險 ${stats.averageRisk}｜先修缺口 ${stats.prerequisiteMissing}｜衝堂 ${stats.conflicts}`,
        ),
        el(
          "p",
          stats.valid
            ? "符合方案限制"
            : `目標 ${plan.minCredits}-${plan.maxCredits} 學分，並需通過風險、先修、衝堂檢查`,
          "decision-plan-guidance",
        ),
      );
      return card;
    }),
  );
}

function fieldSelect(values, current, field) {
  const select = document.createElement("select");
  select.dataset.field = field;
  values.forEach((value) => {
    const option = el("option", field === "decision" ? decisionLabel(value) : value);
    option.value = value;
    option.selected = current === value;
    select.append(option);
  });
  return select;
}

function renderCourses() {
  const tbody = $("#courseBody");
  tbody.replaceChildren();
  const courses = state.courses
    .map(normalizeCourse)
    .filter(
      (course) =>
        !searchText ||
        `${course.courseName} ${course.courseCode} ${course.officialCourseCode}`
          .toLowerCase()
          .includes(searchText),
    );
  courses.forEach((course) => {
    const tr = document.createElement("tr");
    tr.dataset.id = course.id;
    const groupLabel = course.generalSubarea
      ? `${course.requirementGroup}\n${course.generalSubarea}`
      : course.requirementGroup;
    const staticCells = [
      ["課程", `${course.courseName}${course.officialCourseCode ? `\n${course.officialCourseCode}` : ""}`],
      ["認列/學分", `${course.recognizedCredits}/${course.credits}`],
      ["群組", groupLabel],
    ];
    staticCells.forEach(([label, value]) => {
      const td = el("td", value);
      td.dataset.label = label;
      tr.append(td);
    });
    const statusTd = document.createElement("td");
    statusTd.dataset.label = "狀態";
    const statusSelect = fieldSelect(COURSE_STATUSES, course.status, "status");
    statusSelect.setAttribute("aria-label", `${course.courseName} 狀態`);
    statusTd.append(statusSelect);
    tr.append(statusTd);
    const gradeTd = document.createElement("td");
    gradeTd.dataset.label = "成績";
    const grade = document.createElement("input");
    grade.value = course.grade;
    grade.placeholder = "實際";
    grade.dataset.field = "grade";
    grade.setAttribute("aria-label", `${course.courseName} 實際成績`);
    gradeTd.append(grade);
    tr.append(gradeTd);
    const expectedTd = document.createElement("td");
    expectedTd.dataset.label = "預估";
    const expected = document.createElement("input");
    expected.value = course.expectedGrade;
    expected.placeholder = "預估";
    expected.dataset.field = "expectedGrade";
    expected.setAttribute("aria-label", `${course.courseName} 預估成績`);
    expectedTd.append(expected);
    tr.append(expectedTd);
    const decisionTd = document.createElement("td");
    decisionTd.dataset.label = "決策";
    const decisionSelect = fieldSelect(DECISIONS, course.decision, "decision");
    decisionSelect.setAttribute("aria-label", `${course.courseName} 決策`);
    decisionTd.append(decisionSelect);
    tr.append(decisionTd);
    ["planA", "planB", "planC"].forEach((field) => {
      const td = document.createElement("td");
      td.dataset.label = field.toUpperCase();
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = course[field];
      input.dataset.field = field;
      input.setAttribute("aria-label", `${course.courseName} ${field.toUpperCase()} 方案`);
      td.append(input);
      tr.append(td);
    });
    const actions = document.createElement("td");
    actions.dataset.label = "操作";
    actions.className = "row-actions";
    const edit = el("button", "編輯", "secondary");
    edit.type = "button";
    edit.dataset.action = "edit";
    const remove = el("button", "刪除", "delete");
    remove.type = "button";
    remove.dataset.action = "delete";
    actions.append(edit, remove);
    tr.append(actions);
    tbody.append(tr);
  });
  if (!courses.length) {
    const tr = document.createElement("tr");
    const td = el("td", "找不到符合的課程");
    td.colSpan = 11;
    tr.append(td);
    tbody.append(tr);
  }
}

function renderDependencies() {
  const graph = buildDependencyGraph(state.courses);
  const list = $("#dependencyList");
  const important = graph.nodes
    .filter((node) => node.downstreamCount > 0)
    .sort((a, b) => b.downstreamCount - a.downstreamCount);
  list.replaceChildren(
    ...important.map((node) => {
      const outgoing = graph.edges
        .filter((edge) => edge.from === node.courseCode)
        .map((edge) => `${edge.toName}${edge.minimumGrade ? ` (${edge.minimumGrade}+)` : ""}`);
      return el("li", `${node.completed ? "✓ " : ""}${node.courseName} → ${outgoing.join("、")}`);
    }),
  );
  if (!important.length) list.append(el("li", "目前沒有結構化先修鏈。"));
}

function renderGpa() {
  const result = calculateGpaProjection({
    currentGpa: $("#currentGpa")?.value,
    currentCredits: $("#currentGpaCredits")?.value,
    courses: state.courses,
    term: state.config.currentTerm,
  });
  $("#gpaResult").textContent = result.semesterCredits
    ? `預估本學期 GPA ${result.semesterGpa}；累積 GPA 約 ${result.projectedGpa}（${result.semesterCredits} 學分納入模擬）`
    : "在本學期未完成課程的「預估」欄填入百分制成績後即可模擬。";
}

function renderSnapshotStatus() {
  const count = readSnapshots().length;
  const button = $("#undoButton");
  if (button) button.disabled = count === 0;
  const node = $("#snapshotStatus");
  if (node) node.textContent = `可復原快照：${count}/${APP_CONFIG.maxSnapshots}`;
}

function render() {
  renderDashboard();
  renderCandidates();
  renderConflicts();
  renderPlans();
  renderCourses();
  renderDependencies();
  renderGpa();
  renderSnapshotStatus();
}

function cloneState(value) {
  return JSON.parse(JSON.stringify(value));
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");
const dialogOpeners = new WeakMap();

function focusableWithin(dialog) {
  return [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
    (node) => !node.hidden && node.getClientRects().length > 0,
  );
}

function restoreDialogFocus(dialog) {
  const opener = dialogOpeners.get(dialog);
  dialogOpeners.delete(dialog);
  if (opener && opener.isConnected && typeof opener.focus === "function") {
    opener.focus();
    return;
  }
  if (dialog.id === "courseDialog") {
    const addButton = $("#addCourse");
    if (addButton) {
      addButton.focus();
      return;
    }
  }
  const main = $("#main-content");
  if (main) main.focus({ preventScroll: true });
}

function prepareDialog(dialog) {
  if (!dialog || dialog.dataset.keyboardBound === "true") return;
  dialog.dataset.keyboardBound = "true";
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (dialog.open) dialog.close("cancel");
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusableWithin(dialog);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  });
  dialog.addEventListener("close", () => restoreDialogFocus(dialog));
}

function openDialog(dialog) {
  const opener = document.activeElement;
  if (opener && opener !== document.body && !dialog.contains(opener)) {
    dialogOpeners.set(dialog, opener);
  }
  prepareDialog(dialog);
  if (!dialog.open) dialog.showModal();
}

function askConfirm(message) {
  const dialog = $("#confirmDialog");
  if (!dialog || typeof dialog.showModal !== "function") {
    return Promise.resolve(window.confirm(message));
  }
  const text = $("#confirmMessage");
  if (text) text.textContent = message;
  dialog.returnValue = "";
  openDialog(dialog);
  const cancel = $("#confirmCancel");
  if (cancel) cancel.focus();
  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      resolve(dialog.returnValue === "confirm");
    };
    dialog.addEventListener("close", onClose);
  });
}

function persistState() {
  if (!storage) return;
  storage.setItem(APP_CONFIG.storageKey, JSON.stringify(state));
}

function commitState(nextState, { snapshotReason, successMessage } = {}) {
  const previous = cloneState(state);
  const previousStored = safeRead(APP_CONFIG.storageKey);
  try {
    state = nextState;
    persistState();
    render();
  } catch (error) {
    state = previous;
    if (storage) {
      try {
        if (previousStored == null) storage.removeItem(APP_CONFIG.storageKey);
        else safeStore(APP_CONFIG.storageKey, previousStored);
      } catch {
        // ignore storage restore errors
      }
    }
    render();
    setStatus(`匯入失敗，已還原原課表：${error.message}`, true);
    return false;
  }
  if (snapshotReason) snapshot(snapshotReason, previous);
  if (successMessage) setStatus(successMessage);
  return true;
}

function mutate(reason, operation) {
  const previous = cloneState(state);
  try {
    operation();
  } catch (error) {
    state = previous;
    setStatus(error.message, true);
    return false;
  }
  snapshot(reason, previous);
  save();
  render();
  return true;
}

function updateCourse(id, field, target) {
  const value = target.type === "checkbox" ? target.checked : target.value;
  mutate(`修改課程 ${id}`, () => {
    const course = state.courses.map(normalizeCourse).find((item) => item.id === id);
    if (!course) throw new Error("找不到要修改的課程。");
    state.courses = upsertCourse(state.courses, { ...course, [field]: value });
  });
}

function parsePrerequisiteLeaf(text) {
  const [courseCode, grade] = text.split(":").map((value) => value.trim());
  return { courseCode, ...(grade ? { minimumGrade: Number(grade) } : {}) };
}

function parsePrerequisites(text) {
  return String(text || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const alternatives = part
        .split("|")
        .map((value) => value.trim())
        .filter(Boolean);
      return alternatives.length > 1
        ? { anyOf: alternatives.map(parsePrerequisiteLeaf) }
        : parsePrerequisiteLeaf(alternatives[0]);
    });
}

function formatPrerequisite(requirement) {
  if (Array.isArray(requirement?.anyOf)) {
    return requirement.anyOf.map(formatPrerequisite).join(" | ");
  }
  if (Array.isArray(requirement?.allOf)) {
    return requirement.allOf.map(formatPrerequisite).join(" + ");
  }
  return `${requirement?.courseCode || ""}${requirement?.minimumGrade ? `:${requirement.minimumGrade}` : ""}`;
}

function openEditor(course = null) {
  const c = course ? normalizeCourse(course) : null;
  const form = $("#courseForm");
  form.reset();
  form.elements.id.value = c?.id || `custom-${Date.now()}`;
  form.elements.courseCode.value = c?.courseCode || "";
  form.elements.officialCourseCode.value = c?.officialCourseCode || "";
  form.elements.courseName.value = c?.courseName || "";
  form.elements.credits.value = c?.credits ?? 0;
  form.elements.recognizedCredits.value = c?.recognizedCredits ?? 0;
  form.elements.requirementGroup.value = c?.requirementGroup || "elective";
  form.elements.generalSubarea.value = c?.generalSubarea || "";
  form.elements.status.value = c?.status || "未修";
  form.elements.grade.value = c?.grade || "";
  form.elements.expectedGrade.value = c?.expectedGrade || "";
  form.elements.term.value = c?.term || "";
  form.elements.teacher.value = c?.teacher || "";
  form.elements.location.value = c?.location || "";
  form.elements.prerequisites.value = (c?.prerequisites || []).map(formatPrerequisite).join(", ");
  form.elements.departmentElective.checked = Boolean(c?.departmentElective);
  form.elements.countsTowardGraduation.checked = c ? c.countsTowardGraduation : true;
  form.elements.gateProgress.value = c?.gateProgress || 0;
  $("#courseDialogTitle").textContent = c ? "編輯課程" : "新增課程";
  const dialog = $("#courseDialog");
  openDialog(dialog);
  const firstField = form.elements.courseCode;
  if (firstField) firstField.focus();
}

function submitEditor(event) {
  event.preventDefault();
  const f = event.currentTarget.elements;
  const existing = state.courses.map(normalizeCourse).find((course) => course.id === f.id.value);
  const draft = {
    ...(existing || {}),
    id: f.id.value.trim(),
    courseCode: f.courseCode.value.trim() || f.id.value.trim(),
    officialCourseCode: f.officialCourseCode.value.trim(),
    courseName: f.courseName.value.trim(),
    credits: Number(f.credits.value),
    recognizedCredits: Number(f.recognizedCredits.value),
    requirementGroup: f.requirementGroup.value,
    generalSubarea: f.generalSubarea.value,
    status: f.status.value,
    grade: f.grade.value.trim(),
    expectedGrade: f.expectedGrade.value.trim(),
    term: f.term.value.trim(),
    teacher: f.teacher.value.trim(),
    location: f.location.value.trim(),
    prerequisites: parsePrerequisites(f.prerequisites.value),
    departmentElective: f.departmentElective.checked,
    countsTowardGraduation: f.countsTowardGraduation.checked,
    gateProgress: Number(f.gateProgress.value || 0),
    source: existing?.source || "user",
    verifiedAt: existing?.verifiedAt || "",
  };
  if (!existing && state.courses.length >= MAX_IMPORT_COURSES) {
    setStatus(
      `課程數量已達上限 ${MAX_IMPORT_COURSES} 門，請先刪除部分課程後再新增。`,
      true,
    );
    return;
  }
  const saved = mutate(`${existing ? "編輯" : "新增"} ${draft.courseName}`, () => {
    state.courses = upsertCourse(state.courses, draft);
  });
  if (!saved) return;
  $("#courseDialog").close("confirm");
  setStatus(`已${existing ? "更新" : "新增"} ${draft.courseName}。`);
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function readFile(file, onLoad) {
  const reader = new FileReader();
  reader.onload = () => onLoad(reader.result);
  reader.onerror = () => setStatus("讀取檔案失敗，請確認檔案可存取。", true);
  reader.readAsText(file, "utf-8");
}

function bind() {
  $("#courseBody").addEventListener("change", (event) => {
    const field = event.target.dataset.field;
    const row = event.target.closest("tr");
    if (field && row) updateCourse(row.dataset.id, field, event.target);
  });
  $("#courseBody").addEventListener("click", async (event) => {
    const action = event.target.dataset.action;
    const row = event.target.closest("tr");
    if (!action || !row) return;
    const course = state.courses.map(normalizeCourse).find((item) => item.id === row.dataset.id);
    if (!course) return;
    if (action === "edit") openEditor(course);
    if (action === "delete" && (await askConfirm(`刪除「${course.courseName}」？可用復原按鈕救回。`))) {
      mutate(`刪除 ${course.courseName}`, () => {
        state.courses = deleteCourse(state.courses, course.id);
      });
    }
  });
  $("#addCourse").addEventListener("click", () => openEditor());
  $("#courseForm").addEventListener("submit", submitEditor);
  $("#cancelCourseEdit").addEventListener("click", () =>
    $("#courseDialog").close("cancel"),
  );
  $("#courseSearch").addEventListener("input", (event) => {
    searchText = event.target.value.trim().toLowerCase();
    renderCourses();
  });
  $("#undoButton").addEventListener("click", undo);
  ["#currentGpa", "#currentGpaCredits"].forEach((selector) =>
    $(selector).addEventListener("input", renderGpa),
  );
  $("#exportJson").addEventListener("click", () =>
    download("ncku-credit-map-v2.json", serializeBackup(state.courses), "application/json;charset=utf-8"),
  );
  $("#exportCsv").addEventListener("click", () =>
    download("ncku-credit-map-v2.csv", exportCoursesToCsv(state.courses), "text/csv;charset=utf-8"),
  );
  $("#importJson").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    readFile(file, (text) => {
      const result = importBackupPayload(state, text);
      if (result.ok) {
        commitState(result.state, {
          snapshotReason: "匯入 JSON 前",
          successMessage: `已匯入 ${result.state.courses.length} 門課。`,
        });
      } else {
        setStatus(result.error, true);
      }
      event.target.value = "";
    });
  });
  $("#importCsv").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    readFile(file, (text) => {
      try {
        const merged = mergeCsvIntoState(state.courses, text);
        commitState(
          { ...state, courses: merged },
          {
            snapshotReason: "匯入 CSV 前",
            successMessage: `CSV 已合併，目前共 ${merged.length} 門課。`,
          },
        );
      } catch (error) {
        setStatus(error.message, true);
      }
      event.target.value = "";
    });
  });
  $("#resetDemo").addEventListener("click", async () => {
    if (!(await askConfirm("重置為公開課程資料？可用復原按鈕救回目前狀態。"))) return;
    mutate("重置前", () => {
      state = createCleanDefaultState();
    });
    setStatus("已重置為去識別化預設資料。");
  });
}

document.addEventListener("DOMContentLoaded", () => {
  load();
  bind();
  render();
});
