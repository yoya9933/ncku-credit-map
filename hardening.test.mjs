import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  APP_CONFIG,
  COURSE_CATALOG,
  OFFICIAL_REQUIREMENT_IDS,
  calculateGpaProjection,
  calculateGraduation,
  createCleanDefaultState,
  exportCoursesToCsv,
  getEligibility,
  importCoursesFromCsv,
  migrateState,
  normalizeCourse,
  parseBackupPayload,
  parseCsv,
  validateCourseCollection,
} from "./app-core.js";

const complete = (course, extra = {}) =>
  normalizeCourse({ ...course, status: "已修", grade: "80", ...extra });

const general = (id, credits, subarea) =>
  complete({
    id,
    courseCode: id,
    courseName: id,
    credits,
    recognizedCredits: credits,
    requirementGroup: "general",
    generalSubarea: subarea,
    countsTowardGraduation: true,
  });

const elective = (id, credits, extra = {}) =>
  complete({
    id,
    courseCode: id,
    courseName: id,
    credits,
    recognizedCredits: credits,
    requirementGroup: "elective",
    countsTowardGraduation: true,
    ...extra,
  });

const normalizedNull = normalizeCourse(null);
assert.equal(normalizedNull.id, "");
assert.equal(normalizedNull.courseName, "");
assert.equal(normalizedNull.credits, 0);
assert.equal(normalizeCourse(42).courseName, "");
assert.equal(normalizeCourse([1, 2]).courseName, "");

const corruptCourse = normalizeCourse({
  id: "corrupt",
  courseCode: "PHYS-1",
  courseName: "普通物理學（一）",
  credits: "",
  slots: [null, "bad", { day: 99, start: 9, end: 10 }, { day: 2, start: 5, end: 3 }],
  prerequisites: [
    null,
    { courseCode: "PHYS-1", minimumGrade: "abc" },
    { anyOf: [null, { courseName: "微積分（一）" }] },
  ],
});
assert.equal(corruptCourse.credits, 3, "blank credits should fall back to catalog credits");
assert.deepEqual(corruptCourse.slots, [{ day: 2, start: 5, end: 5 }]);
assert.deepEqual(corruptCourse.prerequisites, [
  { courseCode: "PHYS-1" },
  { anyOf: [{ courseName: "微積分（一）" }] },
]);

assert.equal(validateCourseCollection(null).valid, false);
assert.equal(validateCourseCollection({}).valid, false);
const nullEntryValidation = validateCourseCollection([null, {}]);
assert.equal(nullEntryValidation.valid, false);
assert.ok(nullEntryValidation.errors.some((error) => error.includes("缺少 id")));
assert.throws(() => migrateState({ courses: [null] }), /課程資料完整性錯誤/);

const migratedConfig = migrateState({
  version: 1,
  config: { currentTerm: 12345, nextTerm: { bad: true } },
  courses: [],
});
assert.equal(migratedConfig.config.currentTerm, APP_CONFIG.currentTerm);
assert.equal(migratedConfig.config.nextTerm, APP_CONFIG.nextTerm);

assert.throws(() => parseBackupPayload("{not json"), /JSON 無法解析/);
assert.throws(() => parseBackupPayload([]), /缺少 courses 陣列/);
assert.throws(() => parseBackupPayload({ version: "abc", courses: [] }), /版本欄位不合法/);
assert.throws(() => parseBackupPayload({ version: 0, courses: [] }), /版本欄位不合法/);
assert.throws(() => parseBackupPayload({ version: 1.5, courses: [] }), /版本欄位不合法/);
assert.equal(parseBackupPayload({ version: 1, courses: [] }).version, APP_CONFIG.backupVersion);

const duplicatePhysics = [
  complete({ id: "p1", courseCode: "PHYS-1", courseName: "普通物理學（一）", credits: 3 }),
  complete({ id: "p2", courseCode: "PHYS-1", courseName: "普通物理學（一）", credits: 3 }),
];
const duplicatePhysicsResult = calculateGraduation(duplicatePhysics);
assert.equal(duplicatePhysicsResult.major.core, 3);
assert.equal(duplicatePhysicsResult.major.coreCompletedCount, 1);

const duplicateDesign = [
  complete({
    id: "d1",
    courseCode: "DESIGN-FLOOD",
    courseName: "防洪排水工程設計",
    credits: 2,
  }),
  complete({
    id: "d2",
    courseCode: "DESIGN-FLOOD",
    courseName: "防洪排水工程設計",
    credits: 2,
  }),
];
const duplicateDesignResult = calculateGraduation(duplicateDesign);
assert.equal(duplicateDesignResult.major.designRaw, 2);
assert.equal(duplicateDesignResult.major.designOverflow, 0);
assert.equal(duplicateDesignResult.major.designSatisfied, false);

const singleHeavyDesign = calculateGraduation([
  complete({
    id: "heavy-design",
    courseCode: "DESIGN-FLOOD",
    courseName: "防洪排水工程設計",
    credits: 4,
    recognizedCredits: 4,
  }),
]);
assert.equal(singleHeavyDesign.major.design, 4);
assert.equal(
  singleHeavyDesign.major.designSatisfied,
  false,
  "design requirement needs two distinct design courses",
);

const twoDesign = calculateGraduation([
  complete({
    id: "DESIGN-FLOOD",
    courseCode: "DESIGN-FLOOD",
    courseName: "防洪排水工程設計",
    credits: 2,
  }),
  complete({
    id: "DESIGN-OCEAN",
    courseCode: "DESIGN-OCEAN",
    courseName: "海洋工程設計",
    credits: 2,
  }),
]);
assert.equal(twoDesign.major.design, 4);
assert.equal(twoDesign.major.designSatisfied, true);

const allCoreButUncounted = COURSE_CATALOG.filter((course) =>
  OFFICIAL_REQUIREMENT_IDS.majorCore.includes(course.courseCode),
).map((course, index) =>
  complete(course, index === 0 ? { countsTowardGraduation: false } : {}),
);
const uncountedCoreResult = calculateGraduation(allCoreButUncounted);
assert.equal(uncountedCoreResult.major.coreCompletedCount, 29);
assert.equal(uncountedCoreResult.major.coreAllSatisfied, false);
assert.equal(uncountedCoreResult.major.satisfied, false);

const cappedElectives = Array.from({ length: 14 }, (_, index) =>
  elective(`CAP-E-${index}`, 3),
);
const cappedResult = calculateGraduation(cappedElectives);
assert.equal(cappedResult.elective.rawRecognized, 42);
assert.equal(cappedResult.elective.recognized, 31);
assert.equal(cappedResult.total.recognized, 31, "excess electives must not inflate total credits");

const general28 = [
  general("CAP-CH", 4, "languageChinese"),
  general("CAP-EN", 4, "languageForeign"),
  general("CAP-TA", 1, "tainan"),
  general("CAP-HUM", 6, "humanities"),
  general("CAP-SOC", 6, "socialSciences"),
  general("CAP-LIFE", 6, "lifeHealth"),
  general("CAP-FU", 1, "fusion"),
];
const generalPlusElectives = calculateGraduation(
  [...general28, ...cappedElectives],
);
assert.equal(generalPlusElectives.general.satisfied, true);
assert.equal(generalPlusElectives.total.recognized, 59);

const crossCourse = complete({
  id: "cross-1",
  courseCode: "cross-1",
  courseName: "跨域課程",
  credits: 3,
  recognizedCredits: 3,
  requirementGroup: "cross-domain",
  countsTowardGraduation: true,
});
const crossDomain = calculateGraduation([crossCourse]);
assert.equal(crossDomain.elective.recognized, 3);
assert.equal(crossDomain.total.recognized, 3);
assert.equal(crossDomain.total.crossDomainRecognized, 3);
const crossWithFullElectives = calculateGraduation([...cappedElectives, crossCourse]);
assert.equal(crossWithFullElectives.elective.recognized, 31);
assert.equal(crossWithFullElectives.total.recognized, 31);

const duplicateGeneral = calculateGraduation([
  general("DUP-LANG", 4, "languageChinese"),
  complete(general("DUP-LANG", 4, "languageChinese")),
]);
assert.equal(duplicateGeneral.general.rules.language.chinese, 4);
assert.equal(duplicateGeneral.general.rules.language.recognized, 4);

const otherCounted = calculateGraduation([
  complete({
    id: "other-1",
    courseCode: "other-1",
    courseName: "外系承認課程",
    credits: 2,
    recognizedCredits: 2,
    requirementGroup: "other",
    countsTowardGraduation: true,
  }),
]);
assert.equal(otherCounted.elective.recognized, 2);
assert.equal(otherCounted.total.recognized, 2);

const introFailed = normalizeCourse({
  id: "intro-fail",
  courseCode: "HOE-INTRO",
  courseName: "水利及海洋工程概論",
  credits: 1,
  status: "重修",
  grade: "45",
  semester: "115-1",
});
const introPassed = complete(
  { id: "intro-pass", courseCode: "HOE-INTRO", courseName: "水利及海洋工程概論", credits: 1 },
  { grade: "75" },
);
const introResult = calculateGraduation([introFailed, introPassed]);
assert.equal(introResult.requiredElective.recognized, 1);
assert.equal(introResult.requiredElective.creditEarned, true);
assert.equal(introResult.requiredElective.recordSatisfied, true);

const introUncountedFirst = calculateGraduation([
  complete(
    { id: "intro-uncounted", courseCode: "HOE-INTRO", courseName: "水利及海洋工程概論", credits: 1 },
    { countsTowardGraduation: false },
  ),
  introPassed,
]);
assert.equal(introUncountedFirst.requiredElective.recognized, 1);

const gateResult = calculateGraduation([
  normalizeCourse({
    id: "pe-low",
    courseCode: "GATE-PE",
    courseName: "體育（必修四學期）",
    requirementGroup: "gate",
    gateType: "pe",
    gateProgress: 2,
  }),
  normalizeCourse({
    id: "pe-high",
    courseCode: "GATE-PE-2",
    courseName: "體育（必修四學期）",
    requirementGroup: "gate",
    gateType: "pe",
    gateProgress: 4,
  }),
  normalizeCourse({
    id: "en-todo",
    courseCode: "GATE-ENGLISH",
    courseName: "英語畢業門檻",
    requirementGroup: "gate",
    gateType: "english",
    status: "未修",
  }),
  normalizeCourse({
    id: "en-done",
    courseCode: "GATE-ENGLISH-2",
    courseName: "英語畢業門檻",
    requirementGroup: "gate",
    gateType: "english",
    status: "已修",
  }),
]);
assert.equal(gateResult.gates.pe.completed, 4);
assert.equal(gateResult.gates.pe.satisfied, true);
assert.equal(gateResult.gates.english.satisfied, true);

const physicsFail = complete(
  { id: "P", courseCode: "PHYS-1", courseName: "普通物理學（一）", credits: 3 },
  { grade: "40" },
);
const nameOnlyPrereq = normalizeCourse({
  id: "NAME-ONLY",
  courseCode: "NAME-ONLY",
  courseName: "名稱先修課",
  credits: 2,
  requirementGroup: "elective",
  prerequisites: [{ courseName: "普通物理學（一）" }],
});
assert.equal(getEligibility(nameOnlyPrereq, [physicsFail, nameOnlyPrereq]).eligible, true);

const physicsPassedRetake = complete(
  { id: "P2", courseCode: "PHYS-1", courseName: "普通物理學（一）", credits: 3 },
  { grade: "55" },
);
const fluidAfterRetake = normalizeCourse({
  id: "FLUID-AFTER-RETAKE",
  courseCode: "FLUID-AFTER-RETAKE",
  courseName: "流體力學重考後",
  credits: 3,
  requirementGroup: "elective",
  prerequisites: [{ courseCode: "PHYS-1", minimumGrade: 50 }],
});
assert.equal(
  getEligibility(fluidAfterRetake, [physicsFail, physicsPassedRetake, fluidAfterRetake]).eligible,
  true,
  "a later passing attempt should satisfy the prerequisite",
);

const blankCsv = "courseCode,courseName,credits\nPHYS-1,普通物理學（一）,\n";
const blankImported = importCoursesFromCsv(blankCsv);
assert.equal(blankImported[0].credits, 3);
assert.equal(blankImported[0].status, "未修");

const spacedImported = importCoursesFromCsv(
  "courseCode,courseName,credits,departmentElective\n PHYS-1 , 普通物理學（一） , , TRUE \n",
);
assert.equal(spacedImported[0].courseCode, "PHYS-1");
assert.equal(spacedImported[0].credits, 3);
assert.equal(spacedImported[0].departmentElective, true);

assert.throws(
  () => importCoursesFromCsv("courseCode,courseName,credits\nX,X,abc\n"),
  /非負數字/,
);
assert.throws(
  () => importCoursesFromCsv("courseCode,courseName,credits\nX,X,-3\n"),
  /非負數字/,
);
assert.throws(() => importCoursesFromCsv("courseCode,courseName\n"), /沒有資料列|有效資料列/);
assert.throws(() => importCoursesFromCsv("courseCode,credits\nX,3\n"), /courseName/);

const trickyName = 'CSV, "測試"\n第二行\r\n符號';
const trickyExported = exportCoursesToCsv([
  normalizeCourse({
    id: "tricky",
    courseCode: "TRICKY",
    courseName: trickyName,
    credits: 2,
    requirementGroup: "elective",
  }),
]);
const trickyImported = importCoursesFromCsv(trickyExported);
assert.equal(trickyImported[0].courseName, trickyName);
assert.equal(parseCsv("a,b\n1,2").length, 2);

for (const dangerous of ['\t=CMD()', "+1+1", "-2", "@SUM(A1)"]) {
  const exported = exportCoursesToCsv([
    normalizeCourse({
      id: "danger",
      courseCode: "danger",
      courseName: dangerous,
      credits: 1,
      requirementGroup: "elective",
    }),
  ]);
  assert.match(exported, /"'[=+\-@\t]/);
}

const duplicateCsv = "id,courseCode,courseName\nsame,A,甲\nsame,B,乙\n";
assert.throws(() => importCoursesFromCsv(duplicateCsv), /重複 id/);

const gpa = calculateGpaProjection({
  currentGpa: "not-a-number",
  currentCredits: -10,
  courses: [
    normalizeCourse({
      id: "gpa-x",
      courseCode: "gpa-x",
      courseName: "GPA",
      credits: 3,
      requirementGroup: "elective",
      term: APP_CONFIG.currentTerm,
      expectedGrade: "101",
    }),
  ],
});
assert.equal(gpa.semesterGpa, 4.3);
assert.equal(gpa.projectedGpa, 4.3);

const defaultState = createCleanDefaultState();
assert.equal(defaultState.courses.length, COURSE_CATALOG.length);

const uiFiles = ["app-ui.js", "auto-planner-ui.js", "quality-ui.js"];
for (const file of uiFiles) {
  const source = await readFile(new URL(`./${file}`, import.meta.url), "utf8");
  assert.doesNotMatch(
    source,
    /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\s*\(/,
    `${file} must not use HTML injection sinks`,
  );
}
const appUi = await readFile(new URL("./app-ui.js", import.meta.url), "utf8");
assert.match(appUi, /node\.textContent\s*=\s*text/);
assert.doesNotMatch(appUi, /\sonclick=/i);

console.log("hardening regression tests passed");
