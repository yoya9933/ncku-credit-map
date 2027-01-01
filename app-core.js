import {
  APP_CONFIG,
  COURSE_CATALOG,
  OFFICIAL_REQUIREMENT_IDS,
  PLAN_CONFIG,
  REQUIREMENTS,
} from "./curriculum.js";
import { getDefaultOffering } from "./term-data.js";

export { APP_CONFIG, COURSE_CATALOG, OFFICIAL_REQUIREMENT_IDS, PLAN_CONFIG, REQUIREMENTS };
export const COMPLETED_STATUSES = new Set(["已修", "已抵免", "已認列"]);
export const COURSE_STATUSES = ["未修", "候選", "已修", "已抵免", "已認列", "重修"];
export const DECISIONS = ["none", "priority", "backup", "next", "later", "ask"];
export const REQUIREMENT_GROUPS = [
  "major-core",
  "major-design",
  "major-required-elective",
  "general",
  "elective",
  "cross-domain",
  "gate",
  "other",
];
export const MAX_TEXT_LENGTH = 240;
export const MAX_IMPORT_COURSES = 2000;
export const CSV_BOM = "\uFEFF";
const MAX_SANITIZE_DEPTH = 24;
const MAX_ARRAY_ITEMS = 5000;
const MAX_SLOTS = 100;
const MAX_PREREQUISITES = 100;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const byCode = new Map(COURSE_CATALOG.map((course) => [course.courseCode, course]));
const byName = new Map(COURSE_CATALOG.map((course) => [course.courseName, course]));
const officialMajorCore = new Set(OFFICIAL_REQUIREMENT_IDS.majorCore);
const officialDesign = new Set(OFFICIAL_REQUIREMENT_IDS.design);
const num = (value, fallback = 0) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const bool = (value, fallback = false) => {
  if (value == null) return fallback;
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  if (normalized === "") return fallback;
  return [true, "true", "on", 1, "1", "yes", "是"].includes(normalized);
};
const clean = (value, maxLength = MAX_TEXT_LENGTH) => {
  const text = String(value ?? "").trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
};
const asObject = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

export function sanitizePlainData(value, depth = 0) {
  if (depth > MAX_SANITIZE_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizePlainData(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (value == null || typeof value !== "object") return value;
  const output = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const next = sanitizePlainData(value[key], depth + 1);
    if (next === undefined) continue;
    Object.defineProperty(output, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return output;
}

function normalizePrerequisite(requirement, depth = 0) {
  if (depth > MAX_SANITIZE_DEPTH) return null;
  if (!requirement || typeof requirement !== "object" || Array.isArray(requirement)) return null;
  if (Array.isArray(requirement.anyOf)) {
    const alternatives = requirement.anyOf
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => normalizePrerequisite(item, depth + 1))
      .filter(Boolean);
    return alternatives.length ? { anyOf: alternatives } : null;
  }
  if (Array.isArray(requirement.allOf)) {
    const items = requirement.allOf
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => normalizePrerequisite(item, depth + 1))
      .filter(Boolean);
    return items.length ? { allOf: items } : null;
  }
  const courseCode = clean(requirement.courseCode);
  const courseName = clean(requirement.courseName);
  if (!courseCode && !courseName) return null;
  const rawMinimum =
    requirement.minimumGrade == null || requirement.minimumGrade === ""
      ? null
      : Number(requirement.minimumGrade);
  const minimumGrade = rawMinimum != null && Number.isFinite(rawMinimum) ? rawMinimum : undefined;
  return {
    ...(courseCode ? { courseCode } : {}),
    ...(courseName ? { courseName } : {}),
    ...(minimumGrade !== undefined ? { minimumGrade } : {}),
  };
}

const normalizePrerequisites = (value) =>
  (Array.isArray(value) ? value.slice(0, MAX_PREREQUISITES) : [])
    .map((item) => normalizePrerequisite(item))
    .filter(Boolean);

const normalizeSlots = (value) =>
  (Array.isArray(value) ? value.slice(0, MAX_SLOTS) : [])
    .filter((slot) => slot && typeof slot === "object" && !Array.isArray(slot))
    .map((slot) => {
      const start = num(slot.start);
      const end = Math.max(start, num(slot.end, start));
      return { day: num(slot.day), start, end };
    })
    .filter((slot) => slot.day >= 1 && slot.day <= 7 && slot.start >= 1);

export const isCompleted = (course) => COMPLETED_STATUSES.has(course.status);

const courseKey = (course) => course.courseCode || course.id || course.courseName;

function dedupeCompleted(courses) {
  const unique = new Map();
  for (const course of courses) {
    if (!isCompleted(course) || !course.countsTowardGraduation) continue;
    const key = courseKey(course);
    const existing = unique.get(key);
    if (!existing || course.recognizedCredits > existing.recognizedCredits) {
      unique.set(key, course);
    }
  }
  return [...unique.values()];
}

export function decisionLabel(decision, config = APP_CONFIG) {
  return (
    {
      none: "未設定",
      priority: `${config.currentTerm} 優先`,
      backup: `${config.currentTerm} 備選`,
      next: `${config.nextTerm} 預備`,
      later: "畢業前處理",
      ask: "待問系辦",
    }[decision] || "未設定"
  );
}

function legacyDecision(source = {}) {
  const text = clean(source.decisionStatus);
  if (text.includes("優先")) return "priority";
  if (text.includes("備選")) return "backup";
  if (text.includes("預備")) return "next";
  if (text.includes("畢業前")) return "later";
  if (text.includes("待問")) return "ask";
  return null;
}

function inferRequirementGroup(source, catalog) {
  if (catalog?.requirementGroup) return catalog.requirementGroup;
  if (source.requirementGroup) return source.requirementGroup;
  const name = clean(source.courseName);
  if (["防洪排水工程設計", "水資源工程設計", "海洋工程設計", "海岸工程設計"].includes(name)) {
    return "major-design";
  }
  if (name === "水利及海洋工程概論") return "major-required-elective";
  if (name.includes("英語畢業門檻") || name.includes("體育（必修四學期）")) return "gate";
  if (source.category === "水利必修") return "major-core";
  if (source.category === "通識") return "general";
  if (source.category === "自由選修") return "elective";
  if (source.category === "跨域") return "cross-domain";
  return "other";
}

export function parseLegacySlots(schedule) {
  const slots = [];
  for (const match of clean(schedule).matchAll(/\[(\d)\](\d+)(?:~(\d+))?/g)) {
    slots.push({
      day: Number(match[1]),
      start: Number(match[2]),
      end: Number(match[3] || match[2]),
    });
  }
  return slots;
}

export function normalizeCourse(input) {
  const source = asObject(input);
  const catalog =
    byCode.get(clean(source.courseCode)) || byName.get(clean(source.courseName)) || null;
  const base = { ...(catalog || {}), ...source };
  const requirementGroup = inferRequirementGroup(source, catalog);
  const offering = getDefaultOffering(
    clean(base.courseCode || catalog?.courseCode),
    APP_CONFIG.currentTerm,
    APP_CONFIG.nextTerm,
  );
  const rawCredits =
    base.credits == null || base.credits === "" ? catalog?.credits : base.credits;
  const credits = Math.max(0, num(rawCredits));
  const defaultCounts = credits > 0 && !["gate", "other"].includes(requirementGroup);
  const recognizedCredits =
    base.recognizedCredits == null || base.recognizedCredits === ""
      ? credits
      : clamp(num(base.recognizedCredits), 0, credits);
  const migratedDecision = legacyDecision(source);
  const decision =
    migratedDecision ||
    (DECISIONS.includes(source.decision)
      ? source.decision
      : DECISIONS.includes(catalog?.decision)
        ? catalog.decision
        : "none");
  const term = clean(source.term || offering?.term || "");
  const rawSlots = Array.isArray(source.slots) && source.slots.length
    ? source.slots
    : offering?.slots || parseLegacySlots(source.schedule);
  const rawPrerequisites = Array.isArray(source.prerequisites)
    ? source.prerequisites
    : catalog?.prerequisites || [];
  const slots = normalizeSlots(rawSlots);

  return {
    id: clean(base.id || base.courseCode),
    courseCode: clean(base.courseCode || catalog?.courseCode),
    officialCourseCode: clean(base.officialCourseCode || catalog?.officialCourseCode),
    courseName: clean(base.courseName),
    credits,
    recognizedCredits,
    requirementGroup,
    category: clean(base.category || catalog?.category || "其他"),
    countsTowardGraduation: bool(base.countsTowardGraduation, defaultCounts),
    status: COURSE_STATUSES.includes(base.status) ? base.status : "未修",
    semester: clean(base.semester || "待排"),
    grade: clean(base.grade),
    expectedGrade: clean(base.expectedGrade),
    gpaRisk: ["低", "中", "高"].includes(base.gpaRisk) ? base.gpaRisk : "中",
    necessityScore: clamp(Math.round(num(base.necessityScore, 3)), 1, 5),
    riskScore: clamp(Math.round(num(base.riskScore, 3)), 1, 5),
    decision,
    planA: bool(base.planA),
    planB: bool(base.planB),
    planC: bool(base.planC),
    decisionNote: clean(base.decisionNote),
    term,
    teacher: clean(source.teacher || offering?.teacher),
    location: clean(source.location || offering?.location),
    offeringCertainty: clean(source.offeringCertainty || offering?.certainty),
    slots,
    prerequisites: normalizePrerequisites(rawPrerequisites),
    departmentElective: bool(base.departmentElective),
    generalSubarea: clean(base.generalSubarea || catalog?.generalSubarea),
    gateType: clean(base.gateType || catalog?.gateType),
    gateProgress: Math.max(0, num(base.gateProgress)),
    source: clean(base.source || "user"),
    verifiedAt: clean(base.verifiedAt),
  };
}

export function validateCourseCollection(inputCourses) {
  if (!Array.isArray(inputCourses)) {
    return {
      valid: false,
      errors: ["課程資料必須是陣列。"],
      courses: [],
    };
  }
  const courses = inputCourses.map(normalizeCourse);
  const errors = [];
  const ids = new Set();
  const codes = new Set();
  courses.forEach((course, index) => {
    if (!course.id) errors.push(`第 ${index + 1} 筆缺少 id`);
    else if (ids.has(course.id)) errors.push(`重複 id：${course.id}`);
    else ids.add(course.id);
    if (!course.courseName) errors.push(`第 ${index + 1} 筆缺少課程名稱`);
    if (course.courseCode) {
      if (codes.has(course.courseCode)) errors.push(`重複內部課程代碼：${course.courseCode}`);
      codes.add(course.courseCode);
    }
  });
  return { valid: errors.length === 0, errors, courses };
}

function applyUpsertCourse(inputCourses, inputCourse, enforceLimit) {
  const course = normalizeCourse(inputCourse);
  if (!course.id || !course.courseName) throw new Error("課程需要 id 與課程名稱。");
  const normalizedInput = inputCourses.map(normalizeCourse);
  const exists = normalizedInput.some((item) => item.id === course.id);
  if (!exists && enforceLimit && normalizedInput.length >= MAX_IMPORT_COURSES) {
    throw new Error(`課程數量已達上限 ${MAX_IMPORT_COURSES} 門，無法新增。`);
  }
  const next = exists
    ? normalizedInput.map((item) => (item.id === course.id ? course : item))
    : [...normalizedInput, course];
  const check = validateCourseCollection(next);
  if (!check.valid) throw new Error(check.errors.join("；"));
  return check.courses;
}

export function upsertCourse(inputCourses, inputCourse) {
  return applyUpsertCourse(inputCourses, inputCourse, true);
}

export function deleteCourse(inputCourses, id) {
  return inputCourses.map(normalizeCourse).filter((course) => course.id !== id);
}

export function migrateState(payload) {
  const source = asObject(sanitizePlainData(payload));
  if (Array.isArray(source.courses) && source.courses.length > MAX_IMPORT_COURSES) {
    throw new Error(`課程數量超過上限 ${MAX_IMPORT_COURSES} 筆。`);
  }
  const courses = Array.isArray(source.courses)
    ? source.courses.map(normalizeCourse)
    : COURSE_CATALOG.map(normalizeCourse);
  const validation = validateCourseCollection(courses);
  if (!validation.valid) {
    throw new Error(`課程資料完整性錯誤：${validation.errors.join("；")}`);
  }
  const config = asObject(source.config);
  const term = (value, fallback) => {
    const text = clean(value);
    return /^\d{3}-\d$/.test(text) ? text : fallback;
  };
  return {
    version: APP_CONFIG.backupVersion,
    config: {
      currentTerm: term(config.currentTerm, APP_CONFIG.currentTerm),
      nextTerm: term(config.nextTerm, APP_CONFIG.nextTerm),
    },
    courses: validation.courses,
  };
}

const recognized = (course) =>
  isCompleted(course) && course.countsTowardGraduation ? course.recognizedCredits : 0;

function sumRecognized(courses) {
  return courses.reduce((sum, course) => sum + recognized(course), 0);
}

function officialCourses(courses, allowedCodes) {
  return courses.filter((course) => allowedCodes.has(course.courseCode));
}

function completedGeneral(completedCourses, subarea) {
  return completedCourses.filter(
    (course) =>
      course.requirementGroup === "general" && course.generalSubarea === subarea,
  );
}

function hasCourseRecord(course) {
  if (!course) return false;
  return (
    isCompleted(course) ||
    course.status === "重修" ||
    course.grade !== "" ||
    (course.semester !== "" && course.semester !== "待排")
  );
}

export function calculateGeneralEducation(inputCourses, requirements = REQUIREMENTS.general) {
  const courses = Array.isArray(inputCourses) ? inputCourses.map(normalizeCourse) : [];
  const completedGeneralCourses = dedupeCompleted(courses);
  const languageChinese = sumRecognized(
    completedGeneral(completedGeneralCourses, "languageChinese"),
  );
  const languageForeign = sumRecognized(
    completedGeneral(completedGeneralCourses, "languageForeign"),
  );
  const language = Math.min(languageChinese + languageForeign, requirements.language.total);
  const tainan = Math.min(
    sumRecognized(completedGeneral(completedGeneralCourses, "tainan")),
    requirements.tainan,
  );

  const domainAreaCredits = Object.fromEntries(
    requirements.domain.areas.map((area) => [
      area,
      sumRecognized(completedGeneral(completedGeneralCourses, area)),
    ]),
  );
  const naturalCourses = completedGeneral(completedGeneralCourses, "naturalEngineering").sort(
    (a, b) => b.recognizedCredits - a.recognizedCredits,
  );
  const naturalRecognized = naturalCourses
    .slice(0, requirements.domain.naturalEngineeringMaxCourses)
    .reduce((sum, course) => sum + course.recognizedCredits, 0);
  domainAreaCredits.naturalEngineering = naturalRecognized;
  const domainRaw = Object.values(domainAreaCredits).reduce((sum, credits) => sum + credits, 0);
  const domain = Math.min(domainRaw, requirements.domain.maxRecognizedCredits);
  const domainDistinctAreas = Object.values(domainAreaCredits).filter((credits) => credits > 0).length;

  const fusionRegular = sumRecognized(completedGeneral(completedGeneralCourses, "fusion"));
  const fusionLifePracticeRaw = sumRecognized(
    completedGeneral(completedGeneralCourses, "fusionLifePractice"),
  );
  const fusionLifePractice = Math.min(
    fusionLifePracticeRaw,
    requirements.fusion.lifePracticeMaxCredits,
  );
  const fusionRaw = fusionRegular + fusionLifePractice;
  const fusion = Math.min(fusionRaw, requirements.fusion.maxRecognizedCredits);

  const recognizedCredits = Math.min(language + tainan + domain + fusion, requirements.total);
  const rules = {
    language: {
      recognized: language,
      required: requirements.language.total,
      chinese: languageChinese,
      chineseRequired: requirements.language.chinese,
      foreign: languageForeign,
      foreignRequired: requirements.language.foreign,
      satisfied:
        languageChinese >= requirements.language.chinese &&
        languageForeign >= requirements.language.foreign,
    },
    tainan: {
      recognized: tainan,
      required: requirements.tainan,
      satisfied: tainan >= requirements.tainan,
    },
    domain: {
      recognized: domain,
      minimum: requirements.domain.minCredits,
      maximum: requirements.domain.maxRecognizedCredits,
      distinctAreas: domainDistinctAreas,
      requiredDistinctAreas: requirements.domain.minDistinctAreas,
      areaCredits: domainAreaCredits,
      naturalEngineeringRawCourses: naturalCourses.length,
      naturalEngineeringRecognizedCourses: Math.min(
        naturalCourses.length,
        requirements.domain.naturalEngineeringMaxCourses,
      ),
      satisfied:
        domain >= requirements.domain.minCredits &&
        domainDistinctAreas >= requirements.domain.minDistinctAreas,
    },
    fusion: {
      recognized: fusion,
      minimum: requirements.fusion.minCredits,
      maximum: requirements.fusion.maxRecognizedCredits,
      lifePracticeRaw: fusionLifePracticeRaw,
      lifePracticeRecognized: fusionLifePractice,
      satisfied: fusion >= requirements.fusion.minCredits,
    },
  };
  const satisfied =
    recognizedCredits >= requirements.total &&
    rules.language.satisfied &&
    rules.tainan.satisfied &&
    rules.domain.satisfied &&
    rules.fusion.satisfied;

  return {
    recognized: recognizedCredits,
    required: requirements.total,
    remaining: Math.max(requirements.total - recognizedCredits, 0),
    satisfied,
    rules,
  };
}

export function calculateGraduation(inputCourses, requirements = REQUIREMENTS) {
  const courses = Array.isArray(inputCourses) ? inputCourses.map(normalizeCourse) : [];
  const completed = dedupeCompleted(courses);

  const coreCourses = officialCourses(courses, officialMajorCore);
  const coreCompleted = dedupeCompleted(coreCourses).filter(
    (course) => course.recognizedCredits > 0,
  );
  const core = Math.min(sumRecognized(coreCompleted), requirements.major.core);
  const coreCompletedCodes = new Set(coreCompleted.map((course) => course.courseCode));
  const coreCompletedCount = coreCompletedCodes.size;
  const coreAllSatisfied = OFFICIAL_REQUIREMENT_IDS.majorCore.every((code) =>
    coreCompletedCodes.has(code),
  );

  const designCourses = officialCourses(courses, officialDesign);
  const designCompleted = dedupeCompleted(designCourses).filter(
    (course) => course.recognizedCredits > 0,
  );
  const designRaw = sumRecognized(designCompleted);
  const design = Math.min(designRaw, requirements.major.design.maxRecognizedCredits);
  const designOverflow = Math.max(designRaw - design, 0);
  const designMinCourses = requirements.major.design.minCourses ?? 2;
  const designSatisfied =
    design >= requirements.major.design.requiredCredits &&
    designCompleted.length >= designMinCourses;
  const major = Math.min(core + design, requirements.major.total);
  const majorSatisfied =
    coreAllSatisfied &&
    core >= requirements.major.core &&
    designSatisfied &&
    major >= requirements.major.total;

  const requiredElectiveCode =
    requirements.requiredElective?.courseCode || OFFICIAL_REQUIREMENT_IDS.requiredElective;
  const requiredCandidates = courses.filter((course) => course.courseCode === requiredElectiveCode);
  const requiredElectiveCourse =
    requiredCandidates.find(
      (course) => isCompleted(course) && course.countsTowardGraduation,
    ) ||
    requiredCandidates.find(isCompleted) ||
    requiredCandidates.find(hasCourseRecord) ||
    requiredCandidates[0];
  const requiredElectiveEarned = requiredElectiveCourse ? recognized(requiredElectiveCourse) : 0;
  const requiredElectiveRecordSatisfied = hasCourseRecord(requiredElectiveCourse);

  const general = calculateGeneralEducation(courses, requirements.general);

  const electiveCompleted = completed.filter((course) => course.requirementGroup === "elective");
  const crossDomainCompleted = completed.filter(
    (course) => course.requirementGroup === "cross-domain" || course.requirementGroup === "other",
  );
  const crossDomainEarned = sumRecognized(crossDomainCompleted);
  const electiveRaw = sumRecognized(electiveCompleted) + crossDomainEarned + designOverflow;
  const elective = Math.min(electiveRaw, requirements.elective.total);
  const departmentRaw =
    sumRecognized(electiveCompleted.filter((course) => course.departmentElective)) + designOverflow;
  const department = Math.min(departmentRaw, requirements.elective.departmentMinimum);
  const electiveSatisfied =
    elective >= requirements.elective.total && department >= requirements.elective.departmentMinimum;

  const introContribution = Math.min(
    requiredElectiveEarned,
    requirements.requiredElective?.credits ?? 0,
  );
  const totalRecognized = Math.min(
    major + general.recognized + elective + Math.max(0, introContribution),
    requirements.totalCredits,
  );
  const peCourses = courses.filter((course) => course.gateType === "pe");
  const peProgress = peCourses.reduce(
    (max, course) => Math.max(max, course.gateProgress),
    0,
  );
  const englishCourses = courses.filter((course) => course.gateType === "english");
  const gates = {
    pe: {
      required: requirements.gates.peTerms,
      completed: peProgress,
      satisfied: peProgress >= requirements.gates.peTerms,
    },
    english: {
      required: requirements.gates.englishThreshold,
      satisfied: englishCourses.some(isCompleted),
    },
  };

  return {
    total: {
      recognized: totalRecognized,
      crossDomainRecognized: crossDomainEarned,
      required: requirements.totalCredits,
      remaining: Math.max(requirements.totalCredits - totalRecognized, 0),
    },
    major: {
      recognized: major,
      required: requirements.major.total,
      remaining: Math.max(requirements.major.total - major, 0),
      core,
      coreRequired: requirements.major.core,
      coreCompletedCount,
      coreRequiredCount: OFFICIAL_REQUIREMENT_IDS.majorCore.length,
      coreAllSatisfied,
      design,
      designRaw,
      designOverflow,
      designSatisfied,
      satisfied: majorSatisfied,
    },
    requiredElective: {
      recognized: requiredElectiveEarned,
      required: requirements.requiredElective.credits,
      courseCode: requirements.requiredElective.courseCode,
      recordSatisfied: requiredElectiveRecordSatisfied,
      creditEarned: requiredElectiveEarned >= requirements.requiredElective.credits,
      satisfied: requiredElectiveRecordSatisfied,
    },
    general,
    elective: {
      recognized: elective,
      rawRecognized: electiveRaw,
      required: requirements.elective.total,
      remaining: Math.max(requirements.elective.total - elective, 0),
      departmentRecognized: department,
      departmentRawRecognized: departmentRaw,
      departmentRequired: requirements.elective.departmentMinimum,
      departmentRemaining: Math.max(requirements.elective.departmentMinimum - department, 0),
      designOverflow,
      satisfied: electiveSatisfied,
    },
    gates,
    manualChecks: requirements.manualChecks,
    graduationReady:
      totalRecognized >= requirements.totalCredits &&
      majorSatisfied &&
      requiredElectiveRecordSatisfied &&
      general.satisfied &&
      electiveSatisfied &&
      gates.pe.satisfied &&
      gates.english.satisfied,
  };
}

function gradeMeets(course, minimumGrade) {
  if (!isCompleted(course)) return false;
  if (!minimumGrade || ["已抵免", "已認列"].includes(course.status)) return true;
  if (course.grade === "") return false;
  const grade = Number(course.grade);
  return Number.isFinite(grade) && grade >= minimumGrade;
}

function requirementSatisfied(requirement, lookup) {
  if (Array.isArray(requirement?.anyOf)) {
    return requirement.anyOf.some((alternative) => requirementSatisfied(alternative, lookup));
  }
  if (Array.isArray(requirement?.allOf)) {
    return requirement.allOf.every((item) => requirementSatisfied(item, lookup));
  }
  const courseCode = requirement?.courseCode;
  const courseName = requirement?.courseName;
  if (courseCode) {
    return (lookup.get(courseCode) || []).some(
      (prerequisite) =>
        prerequisite.courseCode === courseCode &&
        gradeMeets(prerequisite, requirement?.minimumGrade),
    );
  }
  if (courseName) {
    return (lookup.get(courseName) || []).some(
      (prerequisite) =>
        prerequisite.courseName === courseName &&
        gradeMeets(prerequisite, requirement?.minimumGrade),
    );
  }
  return false;
}

function requirementLabel(requirement) {
  if (Array.isArray(requirement?.anyOf)) {
    return `任一：${requirement.anyOf.map(requirementLabel).join(" / ")}`;
  }
  if (Array.isArray(requirement?.allOf)) {
    return requirement.allOf.map(requirementLabel).join(" + ");
  }
  const name = requirement?.courseCode || requirement?.courseName || "未知先修";
  return `${name}${requirement?.minimumGrade ? `:${requirement.minimumGrade}` : ""}`;
}

export function createPrerequisiteLookup(inputCourses) {
  const courses = Array.isArray(inputCourses) ? inputCourses.map(normalizeCourse) : [];
  const lookup = new Map();
  const remember = (key, item) => {
    if (!key) return;
    const records = lookup.get(key);
    if (records) records.push(item);
    else lookup.set(key, [item]);
  };
  courses.forEach((item) => {
    remember(item.courseCode, item);
    remember(item.courseName, item);
  });
  return lookup;
}

export function checkEligibility(course, lookup) {
  const missing = course.prerequisites
    .filter((requirement) => !requirementSatisfied(requirement, lookup))
    .map((requirement) => ({ ...requirement, label: requirementLabel(requirement) }));
  return { eligible: missing.length === 0, missing };
}

export function getEligibility(inputCourse, inputCourses) {
  const course = normalizeCourse(inputCourse);
  const lookup = createPrerequisiteLookup(inputCourses);
  return checkEligibility(course, lookup);
}

const failedAttempt = (course) => {
  if (!isCompleted(course) || course.grade === "") return false;
  if (["已抵免", "已認列"].includes(course.status)) return false;
  const grade = Number(course.grade);
  return Number.isFinite(grade) && grade < 60;
};

export const isRetakeCandidate = (course) =>
  course?.status === "重修" || failedAttempt(course);

export const slotsConflict = (a, b) =>
  a.day === b.day && Math.max(a.start, b.start) <= Math.min(a.end, b.end);

export function calculateConflicts(inputCourses, currentTerm = APP_CONFIG.currentTerm) {
  const courses = inputCourses
    .map(normalizeCourse)
    .filter(
      (course) => !isCompleted(course) && course.term === currentTerm && course.slots.length,
    );
  const out = [];
  for (let i = 0; i < courses.length; i += 1) {
    for (let j = i + 1; j < courses.length; j += 1) {
      const overlaps = [];
      courses[i].slots.forEach((a) =>
        courses[j].slots.forEach((b) => {
          if (slotsConflict(a, b)) overlaps.push({ a, b });
        }),
      );
      if (overlaps.length) out.push({ courseA: courses[i], courseB: courses[j], overlaps });
    }
  }
  return out;
}

function flattenPrerequisiteLeaves(requirement) {
  if (Array.isArray(requirement?.anyOf)) return requirement.anyOf.flatMap(flattenPrerequisiteLeaves);
  if (Array.isArray(requirement?.allOf)) return requirement.allOf.flatMap(flattenPrerequisiteLeaves);
  return requirement?.courseCode || requirement?.courseName ? [requirement] : [];
}

export function buildDependencyGraph(inputCourses) {
  const courses = Array.isArray(inputCourses) ? inputCourses.map(normalizeCourse) : [];
  const lookup = new Map();
  courses.forEach((course) => {
    if (course.courseCode) lookup.set(course.courseCode, course);
    if (course.courseName) lookup.set(course.courseName, course);
  });
  const edges = [];
  courses.forEach((course) =>
    course.prerequisites.forEach((requirement) =>
      flattenPrerequisiteLeaves(requirement).forEach((prerequisite) => {
        const from = lookup.get(prerequisite.courseCode || prerequisite.courseName);
        if (from) {
          edges.push({
            from: from.courseCode,
            fromName: from.courseName,
            to: course.courseCode,
            toName: course.courseName,
            minimumGrade: prerequisite.minimumGrade || null,
          });
        }
      }),
    ),
  );
  const downstream = new Map(courses.map((course) => [course.courseCode, []]));
  edges.forEach((edge) => downstream.get(edge.from)?.push(edge));

  const adjacency = new Map(courses.map((course) => [course.courseCode, new Set()]));
  edges.forEach((edge) => {
    if (adjacency.has(edge.from) && adjacency.has(edge.to)) adjacency.get(edge.from).add(edge.to);
  });
  const colors = new Map();
  const stack = [];
  const cycles = [];
  const cycleKeys = new Set();
  const canonicalCycleKey = (cycle) => {
    const body = cycle.slice(0, -1);
    if (!body.length) return "";
    let best = null;
    for (let offset = 0; offset < body.length; offset += 1) {
      const rotated = [...body.slice(offset), ...body.slice(0, offset)].join(">");
      if (best === null || rotated < best) best = rotated;
    }
    return best;
  };
  const visit = (code) => {
    colors.set(code, 1);
    stack.push(code);
    for (const next of adjacency.get(code) || []) {
      const color = colors.get(next);
      if (!color) visit(next);
      else if (color === 1) {
        const start = stack.indexOf(next);
        if (start >= 0) {
          const cycle = [...stack.slice(start), next];
          const key = canonicalCycleKey(cycle);
          if (key && !cycleKeys.has(key)) {
            cycleKeys.add(key);
            cycles.push(cycle);
          }
        }
      }
    }
    stack.pop();
    colors.set(code, 2);
  };
  courses.forEach((course) => {
    if (course.courseCode && !colors.has(course.courseCode)) visit(course.courseCode);
  });
  cycles.sort((a, b) => canonicalCycleKey(a).localeCompare(canonicalCycleKey(b)));
  const cycleNodes = new Set(cycles.flatMap((cycle) => cycle.slice(0, -1)));

  return {
    nodes: courses.map((course) => ({
      courseCode: course.courseCode,
      courseName: course.courseName,
      completed: isCompleted(course),
      downstreamCount: downstream.get(course.courseCode)?.length || 0,
      inCycle: cycleNodes.has(course.courseCode),
    })),
    edges,
    cycles,
  };
}

export function getQuadrant(course) {
  const normalized = normalizeCourse(course);
  if (normalized.necessityScore >= 4 && normalized.riskScore >= 4) return "高必要高風險";
  if (normalized.necessityScore >= 4) return "高必要低/中風險";
  if (normalized.riskScore >= 4) return "低必要高風險";
  return "低必要低/中風險";
}

export function planStats(inputCourses, plan) {
  const courses = inputCourses.map(normalizeCourse);
  const selected = courses.filter((course) => course[plan.key]);
  const totalCredits = selected.reduce((sum, course) => sum + course.credits, 0);
  const averageRisk = selected.length
    ? selected.reduce((sum, course) => sum + course.riskScore, 0) / selected.length
    : 0;
  const highNeedHighRisk = selected.filter(
    (course) => getQuadrant(course) === "高必要高風險",
  ).length;
  const prerequisiteMissing = selected.filter(
    (course) => !getEligibility(course, courses).eligible,
  ).length;
  const terms = new Set(selected.map((course) => course.term));
  let conflicts = 0;
  terms.forEach((term) => {
    conflicts += calculateConflicts(selected, term).length;
  });
  const creditValid = totalCredits >= plan.minCredits && totalCredits <= plan.maxCredits;
  return {
    totalCredits,
    averageRisk: Math.round(averageRisk * 10) / 10,
    highNeedHighRisk,
    prerequisiteMissing,
    conflicts,
    creditValid,
    valid:
      creditValid &&
      averageRisk <= plan.maxAverageRisk &&
      highNeedHighRisk <= plan.maxHighNeedHighRisk &&
      prerequisiteMissing === 0 &&
      conflicts === 0,
    selected,
  };
}

export function calculateRiskSummary(inputCourses) {
  const courses = inputCourses.map(normalizeCourse);
  return {
    highRisk: courses.filter((course) => !isCompleted(course) && course.gpaRisk === "高"),
    blocking: courses.filter(
      (course) =>
        !isCompleted(course) &&
        course.countsTowardGraduation &&
        ["major-core", "major-design", "major-required-elective", "general", "elective"].includes(
          course.requirementGroup,
        ),
    ),
  };
}

export function candidateCourses(inputCourses, currentTerm = APP_CONFIG.currentTerm) {
  const courses = inputCourses.map(normalizeCourse);
  return courses
    .filter(
      (course) =>
        !isCompleted(course) &&
        course.term === currentTerm &&
        ["priority", "backup", "ask"].includes(course.decision),
    )
    .map((course) => ({ ...course, eligibility: getEligibility(course, courses) }));
}

export function gradeToPoint(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) return null;
  if (score >= 90) return 4.3;
  if (score >= 85) return 4.0;
  if (score >= 80) return 3.7;
  if (score >= 77) return 3.3;
  if (score >= 73) return 3.0;
  if (score >= 70) return 2.7;
  if (score >= 67) return 2.3;
  if (score >= 63) return 2.0;
  if (score >= 60) return 1.7;
  return 0;
}

export function calculateGpaProjection({
  currentGpa = 0,
  currentCredits = 0,
  courses = [],
  term = APP_CONFIG.currentTerm,
} = {}) {
  const planned = courses
    .map(normalizeCourse)
    .filter(
      (course) =>
        !isCompleted(course) &&
        course.term === term &&
        course.credits > 0 &&
        course.expectedGrade !== "" &&
        gradeToPoint(course.expectedGrade) != null,
    );
  const semesterCredits = planned.reduce((sum, course) => sum + course.credits, 0);
  const semesterPoints = planned.reduce(
    (sum, course) => sum + course.credits * gradeToPoint(course.expectedGrade),
    0,
  );
  const semesterGpa = semesterCredits ? semesterPoints / semesterCredits : 0;
  const oldCredits = Math.max(0, num(currentCredits));
  const oldGpa = clamp(num(currentGpa), 0, 4.3);
  const cumulativeCredits = oldCredits + semesterCredits;
  const projectedGpa = cumulativeCredits
    ? (oldGpa * oldCredits + semesterPoints) / cumulativeCredits
    : oldGpa;
  return {
    semesterCredits,
    semesterGpa: Math.round(semesterGpa * 100) / 100,
    projectedGpa: Math.round(projectedGpa * 100) / 100,
    courses: planned,
  };
}

export function serializeBackup(courses, config = APP_CONFIG) {
  return JSON.stringify(
    {
      version: APP_CONFIG.backupVersion,
      exportedAt: new Date().toISOString(),
      config: { currentTerm: config.currentTerm, nextTerm: config.nextTerm },
      courses: courses.map(normalizeCourse),
    },
    null,
    2,
  );
}

export function parseBackupPayload(payload) {
  let parsed = payload;
  if (typeof payload === "string") {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error("備份格式錯誤：JSON 無法解析。");
    }
  }
  const sanitized = sanitizePlainData(parsed);
  if (
    !sanitized ||
    typeof sanitized !== "object" ||
    Array.isArray(sanitized) ||
    !Array.isArray(sanitized.courses)
  ) {
    throw new Error("備份格式錯誤：缺少 courses 陣列。");
  }
  const rawVersion =
    sanitized.version == null || sanitized.version === "" ? 1 : Number(sanitized.version);
  if (!Number.isInteger(rawVersion) || rawVersion < 1) {
    throw new Error("備份格式錯誤：版本欄位不合法。");
  }
  if (rawVersion > APP_CONFIG.backupVersion) {
    throw new Error(`備份版本 ${rawVersion} 高於目前支援版本 ${APP_CONFIG.backupVersion}。`);
  }
  return migrateState(sanitized);
}

export function importBackupPayload(currentState, payload) {
  try {
    return { ok: true, state: parseBackupPayload(payload), error: null };
  } catch (error) {
    return { ok: false, state: currentState, error: error.message };
  }
}

export function mergeCsvIntoState(currentCourses, text) {
  const merged = importCoursesFromCsv(text).reduce(
    (courses, course) => applyUpsertCourse(courses, course, false),
    currentCourses,
  );
  if (merged.length > MAX_IMPORT_COURSES) {
    throw new Error(`合併後課程數量超過上限 ${MAX_IMPORT_COURSES} 筆。`);
  }
  return merged;
}

const csvSafe = (value) => {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function exportCoursesToCsv(inputCourses) {
  const columns = [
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
  ];
  return `${CSV_BOM}${[
    columns.join(","),
    ...inputCourses
      .map(normalizeCourse)
      .map((course) => columns.map((key) => csvSafe(course[key])).join(",")),
  ].join("\n")}`;
}

export function parseCsv(text) {
  const input = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell.replace(/\r$/, ""));
  if (row.some((value) => value !== "")) rows.push(row);
  return rows;
}

export function importCoursesFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("CSV 沒有資料列。");
  const headers = rows[0].map((header) => clean(header));
  if (!headers.includes("courseName")) throw new Error("CSV 必須包含 courseName 欄位。");
  const dataRows = rows
    .slice(1)
    .filter((row) => row.some((value) => clean(value)));
  if (dataRows.length > MAX_IMPORT_COURSES) {
    throw new Error(`CSV 課程數量超過上限 ${MAX_IMPORT_COURSES} 筆。`);
  }
  const courses = dataRows.map((row, index) => {
    const raw = {};
    headers.forEach((header, i) => {
      if (!header || DANGEROUS_KEYS.has(header) || !clean(row[i])) return;
      Object.defineProperty(raw, header, {
        value: row[i],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    });
    raw.id = clean(raw.id) || clean(raw.courseCode) || `import-${index + 1}`;
    ["credits", "recognizedCredits"].forEach((key) => {
      if (raw[key] === undefined) return;
      const value = Number(raw[key]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`CSV 第 ${index + 2} 列的 ${key} 必須是非負數字。`);
      }
      raw[key] = value;
    });
    ["countsTowardGraduation", "departmentElective"].forEach((key) => {
      if (raw[key] !== undefined) raw[key] = bool(raw[key]);
    });
    return normalizeCourse(raw);
  });
  if (!courses.length) throw new Error("CSV 沒有有效資料列。");
  const validation = validateCourseCollection(courses);
  if (!validation.valid) throw new Error(validation.errors.join("；"));
  return validation.courses;
}

export const createCleanDefaultState = () =>
  migrateState({ version: APP_CONFIG.backupVersion, courses: COURSE_CATALOG });
