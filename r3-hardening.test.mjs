import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  APP_CONFIG,
  CSV_BOM,
  MAX_IMPORT_COURSES,
  MAX_TEXT_LENGTH,
  createCleanDefaultState,
  exportCoursesToCsv,
  getEligibility,
  importBackupPayload,
  importCoursesFromCsv,
  mergeCsvIntoState,
  migrateState,
  normalizeCourse,
  parseBackupPayload,
  parseCsv,
  sanitizePlainData,
  serializeBackup,
  upsertCourse,
} from "./app-core.js";

const legacyPayload = {
  courses: [
    {
      id: "legacy-r3",
      courseCode: "LEGACY-R3",
      courseName: "舊版課程",
      decisionStatus: "115-1 優先",
      schedule: "[2]3~4",
      category: "水利必修",
      unknownLegacyField: "should-drop",
    },
  ],
  unknownTopLevel: { keep: false },
};
const migrated = parseBackupPayload(legacyPayload);
assert.equal(migrated.version, APP_CONFIG.backupVersion);
assert.equal(migrated.courses.length, 1);
const legacyCourse = migrated.courses[0];
assert.equal(legacyCourse.decision, "priority");
assert.equal(legacyCourse.requirementGroup, "major-core");
assert.deepEqual(legacyCourse.slots, [{ day: 2, start: 3, end: 4 }]);
assert.equal(Object.prototype.hasOwnProperty.call(legacyCourse, "unknownLegacyField"), false);
assert.equal(Object.prototype.hasOwnProperty.call(migrated, "unknownTopLevel"), false);
assert.throws(
  () => parseBackupPayload({ version: 1, courses: [{ courseCode: "NO-NAME" }] }),
  /缺少課程名稱/,
);
assert.equal(migrateState({ version: 1, courses: [] }).version, APP_CONFIG.backupVersion);

const extraMigrated = parseBackupPayload({
  version: 2,
  extra: "drop-me",
  config: { currentTerm: "115-1", nextTerm: "115-2", hacked: true },
  courses: [
    {
      id: "extra-1",
      courseCode: "EXTRA-1",
      courseName: "額外欄位課程",
      credits: 2,
      recognizedCredits: 2,
      teacher: "王",
      maybeInjected: "<img src=x>",
      roomHack: "X",
    },
  ],
});
assert.equal(extraMigrated.config.currentTerm, "115-1");
assert.equal(Object.prototype.hasOwnProperty.call(extraMigrated.config, "hacked"), false);
assert.equal(
  Object.prototype.hasOwnProperty.call(extraMigrated.courses[0], "maybeInjected"),
  false,
);
assert.equal(Object.prototype.hasOwnProperty.call(extraMigrated.courses[0], "roomHack"), false);
assert.equal(extraMigrated.courses[0].teacher, "王");

const longParsed = parseBackupPayload({
  version: 2,
  courses: [
    {
      id: "LONG".repeat(1000),
      courseCode: "LONG-CODE-".repeat(500),
      courseName: "長".repeat(5000),
      credits: 2,
      teacher: "師".repeat(2000),
      prerequisites: [{ courseName: "先".repeat(5000) }],
      slots: Array.from({ length: 250 }, () => ({ day: 1, start: 1, end: 2 })),
    },
  ],
});
const longCourse = longParsed.courses[0];
for (const field of ["id", "courseCode", "courseName", "teacher"]) {
  assert.ok(
    longCourse[field].length <= MAX_TEXT_LENGTH,
    `${field} should be truncated to ${MAX_TEXT_LENGTH}`,
  );
}
assert.ok(longCourse.prerequisites[0].courseName.length <= MAX_TEXT_LENGTH);
assert.ok(longCourse.slots.length <= 100);

const polluted = parseBackupPayload(
  `{"version":2,"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"pollutedCtor":"yes"}},"prototype":{"pollutedProto":"yes"},"config":{"__proto__":{"configPolluted":true},"currentTerm":"115-1","nextTerm":"115-2"},"courses":[{"id":"proto-1","courseCode":"PROTO-1","courseName":"原型測試","credits":2,"__proto__":{"x":1},"constructor":{"prototype":{"y":2}},"prototype":{"z":3}}]}`,
);
assert.equal({}.polluted, undefined);
assert.equal({}.pollutedCtor, undefined);
assert.equal({}.pollutedProto, undefined);
assert.equal({}.configPolluted, undefined);
assert.equal({}.x, undefined);
assert.equal({}.y, undefined);
assert.equal(Object.prototype.hasOwnProperty.call(polluted, "__proto__"), false);
assert.equal(Object.getPrototypeOf(polluted), Object.prototype);
assert.equal(Object.getPrototypeOf(polluted.courses[0]), Object.prototype);
for (const key of ["__proto__", "constructor", "prototype"]) {
  assert.equal(Object.prototype.hasOwnProperty.call(polluted.courses[0], key), false);
}
assert.equal(polluted.courses[0].courseName, "原型測試");

const sanitized = sanitizePlainData(JSON.parse('{"a":1,"__proto__":{"polluted":"x"}}'));
assert.equal(Object.getPrototypeOf(sanitized), Object.prototype);
assert.equal(Object.prototype.hasOwnProperty.call(sanitized, "__proto__"), false);
assert.equal({}.polluted, undefined);

const directPolluted = normalizeCourse(
  JSON.parse(
    '{"id":"p2","courseCode":"P2","courseName":"直接呼叫","__proto__":{"pollutedDirect":true},"constructor":{"prototype":{"pollutedDirect2":true}}}',
  ),
);
assert.equal({}.pollutedDirect, undefined);
assert.equal({}.pollutedDirect2, undefined);
assert.equal(directPolluted.courseName, "直接呼叫");

const csvPolluted = importCoursesFromCsv(
  "__proto__,constructor,prototype,courseName,credits\nx,y,z,CSV 原型,2\n",
);
assert.equal(csvPolluted[0].courseName, "CSV 原型");
for (const key of ["__proto__", "constructor", "prototype"]) {
  assert.equal(Object.prototype.hasOwnProperty.call(csvPolluted[0], key), false);
}

const tooManyCourses = Array.from({ length: MAX_IMPORT_COURSES + 1 }, (_, index) => ({
  id: `overflow-${index}`,
  courseCode: `OVERFLOW-${index}`,
  courseName: `超量課程 ${index}`,
  credits: 1,
}));
assert.throws(
  () => parseBackupPayload({ version: 2, courses: tooManyCourses }),
  /超過上限/,
);

const codePriorityPrerequisite = normalizeCourse({
  id: "CODE-PRIORITY",
  courseCode: "CODE-PRIORITY",
  courseName: "課號優先測試",
  credits: 2,
  requirementGroup: "elective",
  prerequisites: [{ courseCode: "PREREQ-CODE", courseName: "同名先修", minimumGrade: 60 }],
});
const sameNameWrongCode = normalizeCourse({
  id: "SAME-NAME-WRONG-CODE",
  courseCode: "WRONG-CODE",
  courseName: "同名先修",
  credits: 2,
  status: "已修",
  grade: "85",
  countsTowardGraduation: true,
});
assert.equal(
  getEligibility(codePriorityPrerequisite, [sameNameWrongCode, codePriorityPrerequisite]).eligible,
  false,
  "same-name course with a different courseCode must not satisfy the prerequisite",
);
const matchingCodeOtherName = normalizeCourse({
  id: "MATCHING-CODE",
  courseCode: "PREREQ-CODE",
  courseName: "不同名稱",
  credits: 2,
  status: "已修",
  grade: "85",
  countsTowardGraduation: true,
});
assert.equal(
  getEligibility(codePriorityPrerequisite, [matchingCodeOtherName, codePriorityPrerequisite])
    .eligible,
  true,
  "courseCode should take priority even when the completed course name differs",
);

const currentState = createCleanDefaultState();
const currentSnapshot = JSON.stringify(currentState);
const originalCourses = currentState.courses;

const brokenImport = importBackupPayload(currentState, "{not valid json");
assert.equal(brokenImport.ok, false);
assert.equal(brokenImport.state, currentState);
assert.match(brokenImport.error, /JSON 無法解析/);
assert.equal(JSON.stringify(currentState), currentSnapshot);

const futureImport = importBackupPayload(
  currentState,
  JSON.stringify({ version: 999, courses: [] }),
);
assert.equal(futureImport.ok, false);
assert.equal(futureImport.state, currentState);
assert.match(futureImport.error, /高於目前支援版本/);

const duplicateImport = importBackupPayload(
  currentState,
  JSON.stringify({
    version: 2,
    courses: [
      { id: "dup", courseCode: "DUP-A", courseName: "甲", credits: 1 },
      { id: "dup", courseCode: "DUP-B", courseName: "乙", credits: 1 },
    ],
  }),
);
assert.equal(duplicateImport.ok, false);
assert.equal(duplicateImport.state, currentState);
assert.match(duplicateImport.error, /重複 id/);
assert.equal(JSON.stringify(currentState), currentSnapshot);
assert.equal(currentState.courses, originalCourses);

const validBackup = serializeBackup([
  normalizeCourse({
    id: "ok-r3",
    courseCode: "OK-R3",
    courseName: "新匯入課程",
    credits: 2,
    requirementGroup: "elective",
  }),
]);
const validImport = importBackupPayload(currentState, validBackup);
assert.equal(validImport.ok, true);
assert.equal(validImport.state.courses.length, 1);
assert.equal(validImport.state.courses[0].courseCode, "OK-R3");
assert.notEqual(validImport.state, currentState);
assert.equal(JSON.stringify(currentState), currentSnapshot);

const baseCourses = currentState.courses;
const baseCoursesSnapshot = JSON.stringify(baseCourses);
assert.throws(
  () => mergeCsvIntoState(baseCourses, "courseCode,courseName,credits\nBAD-R3,壞資料,-1\n"),
  /非負數字/,
);
assert.equal(JSON.stringify(baseCourses), baseCoursesSnapshot);
const mergedCourses = mergeCsvIntoState(
  baseCourses,
  "courseCode,courseName,credits\nNEW-R3,合併新課,2\n",
);
assert.equal(mergedCourses.length, baseCourses.length + 1);
assert.ok(mergedCourses.some((course) => course.courseCode === "NEW-R3"));
assert.equal(JSON.stringify(baseCourses), baseCoursesSnapshot);

const fullCourses = Array.from({ length: MAX_IMPORT_COURSES }, (_, index) =>
  normalizeCourse({
    id: `full-${index}`,
    courseCode: `FULL-${index}`,
    courseName: `滿載課程 ${index}`,
    credits: 1,
    requirementGroup: "elective",
  }),
);
const fullCoursesSnapshot = JSON.stringify(fullCourses);
const updatedAtCap = upsertCourse(fullCourses, {
  id: "full-0",
  courseCode: "FULL-0",
  courseName: "更新滿載課程",
  credits: 2,
  requirementGroup: "elective",
});
assert.equal(updatedAtCap.length, MAX_IMPORT_COURSES);
assert.equal(updatedAtCap.find((course) => course.id === "full-0").courseName, "更新滿載課程");
assert.equal(JSON.stringify(fullCourses), fullCoursesSnapshot);
assert.throws(
  () =>
    upsertCourse(fullCourses, {
      id: "full-overflow",
      courseCode: "FULL-OVERFLOW",
      courseName: "超量新增課程",
      credits: 1,
      requirementGroup: "elective",
    }),
  /課程數量已達上限 2000 門/,
);
assert.equal(JSON.stringify(fullCourses), fullCoursesSnapshot);
const almostFull = fullCourses.slice(0, MAX_IMPORT_COURSES - 1);
const filledCourses = upsertCourse(almostFull, {
  id: "full-last",
  courseCode: "FULL-LAST",
  courseName: "補滿課程",
  credits: 1,
  requirementGroup: "elective",
});
assert.equal(filledCourses.length, MAX_IMPORT_COURSES);
assert.throws(
  () =>
    mergeCsvIntoState(
      fullCourses,
      "courseCode,courseName,credits\nFULL-OVERFLOW,超量合併課程,1\n",
    ),
  /合併後課程數量超過上限 2000 筆/,
);
assert.equal(JSON.stringify(fullCourses), fullCoursesSnapshot);

const bomCsv = exportCoursesToCsv([
  normalizeCourse({
    id: "bom-1",
    courseCode: "BOM-1",
    courseName: "BOM 測試",
    credits: 2,
    requirementGroup: "elective",
  }),
]);
assert.equal(bomCsv.charCodeAt(0), 0xfeff);
assert.equal(bomCsv.startsWith(CSV_BOM), true);
const headerColumns = bomCsv.slice(1).split("\n")[0].split(",");
for (const column of [
  "id",
  "courseCode",
  "officialCourseCode",
  "courseName",
  "credits",
  "recognizedCredits",
  "requirementGroup",
  "generalSubarea",
  "status",
  "semester",
  "grade",
  "expectedGrade",
  "countsTowardGraduation",
  "departmentElective",
  "decision",
  "gpaRisk",
]) {
  assert.ok(headerColumns.includes(column), `CSV header should include ${column}`);
}
assert.equal(exportCoursesToCsv([]), `${CSV_BOM}${headerColumns.join(",")}`);

for (const dangerous of ["=1+1", "+SUM(A1)", "-2+3", "@CMD()", "\t=CMD()", "\r=CMD()"]) {
  const course = normalizeCourse({
    id: "danger-r3",
    courseCode: "DANGER-R3",
    courseName: dangerous,
    credits: 1,
    requirementGroup: "elective",
  });
  const csv = exportCoursesToCsv([course]);
  assert.ok(
    csv.includes(`"'${dangerous.trim()}"`),
    `formula guard failed for ${JSON.stringify(dangerous)}: ${csv}`,
  );
}

const trickyName = '=HYPERLINK("x","y")\n第二行';
const trickyCourse = normalizeCourse({
  id: "tricky-r3",
  courseCode: "TRICKY-R3",
  courseName: trickyName,
  credits: 2,
  requirementGroup: "elective",
});
const trickyCsv = exportCoursesToCsv([trickyCourse]);
assert.ok(trickyCsv.includes(`"'=HYPERLINK(""x"",""y"")`));
const trickyRows = parseCsv(trickyCsv);
assert.equal(trickyRows.length, 2);
assert.equal(trickyRows[1][3], `'${trickyName}`);

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
const css = await readFile(new URL("./style.css", import.meta.url), "utf8");
const appUi = await readFile(new URL("./app-ui.js", import.meta.url), "utf8");
assert.match(
  html,
  /id="status"[^>]+role="status"[^>]+aria-live="polite"[^>]+aria-atomic="true"/,
);
assert.match(html, /id="confirmDialog"[^>]+aria-modal="true"/);
assert.match(html, /id="courseDialog"[^>]+aria-modal="true"/);
assert.match(appUi, /dialogOpeners/);
assert.match(appUi, /focusableWithin/);
assert.match(appUi, /event\.key !== "Tab"/);
assert.match(appUi, /event\.key === "Escape"/);
assert.match(appUi, /restoreDialogFocus/);
assert.match(appUi, /importBackupPayload/);
assert.match(appUi, /mergeCsvIntoState/);
assert.match(appUi, /MAX_IMPORT_COURSES/);
assert.match(appUi, /課程數量已達上限/);
assert.match(css, /@media print/);
assert.match(css, /@page\{margin:14mm/);
assert.match(css, /thead\{display:table-header-group\}/);
assert.match(css, /tr\{break-inside:avoid\}/);
assert.match(css, /dialog:focus-visible/);
assert.match(css, /\.file-label:focus-within/);
assert.match(css, /#snapshotStatus\{display:none!important\}/);

console.log("R3 migration, export, print and accessibility hardening tests passed");
