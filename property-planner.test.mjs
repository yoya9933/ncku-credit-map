import assert from "node:assert/strict";
import {
  APP_CONFIG,
  OFFICIAL_REQUIREMENT_IDS,
  REQUIREMENTS,
  calculateGeneralEducation,
  calculateGraduation,
  checkEligibility,
  createPrerequisiteLookup,
  isCompleted,
  isRetakeCandidate,
  normalizeCourse,
  parseBackupPayload,
  serializeBackup,
  slotsConflict,
} from "./app-core.js";
import { generateAutoPlans } from "./auto-planner.js";

const CASES = Number(process.env.PROPERTY_CASES || 520);

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20270101);
const int = (min, max) => Math.floor(rand() * (max - min + 1)) + min;
const pick = (items) => items[int(0, items.length - 1)];

const groups = [
  "major-core",
  "major-design",
  "major-required-elective",
  "general",
  "elective",
  "cross-domain",
  "other",
  "gate",
];
const subareas = [
  "languageChinese",
  "languageForeign",
  "tainan",
  "humanities",
  "socialSciences",
  "naturalEngineering",
  "lifeHealth",
  "interdisciplinary",
  "fusion",
  "fusionLifePractice",
  "unclassified",
];
const creditChoices = [0, 0.5, 1, 2, 3, 4, 6, 9, 12];
const statuses = ["未修", "未修", "未修", "候選", "已修", "已修", "已抵免", "已認列", "重修"];

const checkFiniteNonNegative = (value, label, results) => {
  results.push(value);
  assert.equal(Number.isFinite(value), true, `${label} must be finite, got ${value}`);
  assert.ok(value >= 0, `${label} must be non-negative, got ${value}`);
};

let totalCases = 0;
let totalPlans = 0;
let totalNoSolution = 0;
let totalRandomCourses = 0;
const reasonCounts = new Map();

for (let caseIndex = 0; caseIndex < CASES; caseIndex += 1) {
  const term = caseIndex % 2 === 0 ? APP_CONFIG.currentTerm : APP_CONFIG.nextTerm;
  const otherTerm = term === APP_CONFIG.currentTerm ? APP_CONFIG.nextTerm : APP_CONFIG.currentTerm;
  const count = int(8, 11);
  const courses = [];
  const codes = [];
  const buildCourse = (index) => {
    const code = `PROP-${caseIndex}-${index}`;
    const credits = pick(creditChoices);
    const requirementGroup = pick(groups);
    const status = pick(statuses);
    const completed = ["已修", "已抵免", "已認列"].includes(status);
    let grade = "";
    if (completed) {
      grade = pick(["", "42", "55", "58", "60", "72", "88", "95", "abc"]);
    } else if (status === "重修") {
      grade = pick(["", "35", "48"]);
    }
    const slots = Array.from({ length: int(0, 2) }, () => {
      const start = int(1, 8);
      return { day: int(1, 5), start, end: start + int(0, 3) };
    });
    const prerequisites = [];
    if (index > 0 && rand() < 0.4) {
      const target = pick(codes.slice(0, index));
      if (rand() < 0.2) {
        prerequisites.push({
          anyOf: [
            { courseCode: target, minimumGrade: pick([45, 50, 60]) },
            { courseCode: pick(codes.slice(0, index)), minimumGrade: 50 },
          ],
        });
      } else {
        prerequisites.push({
          courseCode: target,
          ...(rand() < 0.7 ? { minimumGrade: pick([45, 50, 60]) } : {}),
        });
      }
    }
    if (index === count - 1 && rand() < 0.08 && codes.length >= 2) {
      prerequisites.push({ courseCode: code });
    }
    if (index === count - 2 && rand() < 0.08 && codes.length >= 1) {
      prerequisites.push({ courseCode: `PROP-${caseIndex}-${index + 1}` });
    }
    const course = {
      id: code,
      courseCode: code,
      courseName: `隨機課程 ${caseIndex}-${index}`,
      credits,
      recognizedCredits: pick([
        credits,
        credits,
        credits,
        "",
        null,
        Math.max(0, credits - 1),
        credits + 2,
        -1,
      ]),
      requirementGroup,
      generalSubarea: requirementGroup === "general" ? pick(subareas) : "",
      status,
      semester: pick(["待排", "114-1", "114-2", "115-1"]),
      grade,
      expectedGrade: pick(["", "", "70", "85", "101"]),
      term: pick([term, term, term, otherTerm, otherTerm, ""]),
      gpaRisk: pick(["低", "中", "高"]),
      necessityScore: pick([-2, 0, 1, 3, 4, 5, "abc", null]),
      riskScore: pick([-1, 1, 2, 3, 4, 5, 99, "bad"]),
      decision: pick(["none", "priority", "backup", "next", "later", "ask", "bogus"]),
      departmentElective: rand() < 0.35,
      countsTowardGraduation: requirementGroup === "gate" ? false : rand() < 0.9 ? true : false,
      gateType: requirementGroup === "gate" ? pick(["pe", "english", ""]) : "",
      gateProgress: rand() < 0.3 ? int(0, 4) : 0,
      slots,
      prerequisites,
    };
    codes.push(code);
    return course;
  };
  for (let index = 0; index < count; index += 1) courses.push(buildCourse(index));
  totalRandomCourses += courses.length;

  const normalized = courses.map(normalizeCourse);
  const graduation = calculateGraduation(courses);
  const general = calculateGeneralEducation(courses);
  const numbers = [];
  checkFiniteNonNegative(graduation.total.recognized, "total.recognized", numbers);
  checkFiniteNonNegative(graduation.total.remaining, "total.remaining", numbers);
  checkFiniteNonNegative(graduation.major.recognized, "major.recognized", numbers);
  checkFiniteNonNegative(graduation.major.core, "major.core", numbers);
  checkFiniteNonNegative(graduation.major.design, "major.design", numbers);
  checkFiniteNonNegative(graduation.general.recognized, "general.recognized", numbers);
  checkFiniteNonNegative(graduation.elective.recognized, "elective.recognized", numbers);
  checkFiniteNonNegative(
    graduation.elective.departmentRecognized,
    "elective.departmentRecognized",
    numbers,
  );
  assert.ok(numbers.every((value) => !Number.isNaN(value)));
  assert.ok(graduation.total.recognized <= REQUIREMENTS.totalCredits);
  assert.ok(graduation.major.recognized <= REQUIREMENTS.major.total);
  assert.ok(graduation.general.recognized <= REQUIREMENTS.general.total);
  assert.ok(graduation.elective.recognized <= REQUIREMENTS.elective.total);
  assert.ok(graduation.elective.departmentRecognized <= REQUIREMENTS.elective.departmentMinimum);
  assert.ok(graduation.major.core <= REQUIREMENTS.major.core);
  assert.ok(graduation.major.design <= REQUIREMENTS.major.design.maxRecognizedCredits);
  assert.equal(
    graduation.total.remaining,
    Math.max(REQUIREMENTS.totalCredits - graduation.total.recognized, 0),
  );
  const introContribution = Math.min(
    graduation.requiredElective.recognized,
    REQUIREMENTS.requiredElective.credits,
  );
  assert.equal(
    graduation.total.recognized,
    Math.min(
      graduation.major.recognized +
        graduation.general.recognized +
        graduation.elective.recognized +
        Math.max(0, introContribution),
      REQUIREMENTS.totalCredits,
    ),
    "total credits must equal the capped sum of category credits",
  );
  const rules = general.rules;
  assert.equal(
    general.recognized,
    Math.min(
      rules.language.recognized +
        rules.tainan.recognized +
        rules.domain.recognized +
        rules.fusion.recognized,
      REQUIREMENTS.general.total,
    ),
    "general total must equal the sum of general subrules",
  );
  assert.ok(rules.language.recognized <= REQUIREMENTS.general.language.total);
  assert.ok(rules.domain.recognized <= REQUIREMENTS.general.domain.maxRecognizedCredits);
  assert.ok(rules.fusion.recognized <= REQUIREMENTS.general.fusion.maxRecognizedCredits);
  assert.ok(
    rules.domain.distinctAreas <= REQUIREMENTS.general.domain.areas.length,
    "distinct area count cannot exceed configured areas",
  );

  for (const value of Object.values(rules.domain.areaCredits)) {
    assert.ok(Number.isFinite(value) && value >= 0);
  }
  assert.ok(rules.domain.areaCredits.naturalEngineering <= 12);

  const serialized = serializeBackup(normalized, APP_CONFIG);
  const firstImport = parseBackupPayload(serialized);
  assert.equal(firstImport.version, APP_CONFIG.backupVersion);
  assert.deepEqual(firstImport.courses, normalized, "JSON export must restore normalized courses");
  assert.equal(firstImport.config.currentTerm, APP_CONFIG.currentTerm);
  assert.equal(firstImport.config.nextTerm, APP_CONFIG.nextTerm);
  const secondImport = parseBackupPayload(serializeBackup(firstImport.courses, firstImport.config));
  assert.deepEqual(secondImport.courses, firstImport.courses, "JSON round-trip must be idempotent");
  assert.deepEqual(secondImport.config, firstImport.config);

  const minCredits = pick([0, 3, 6, 9, 12]);
  const targetCredits = minCredits + pick([0, 3, 6]);
  const maxCredits = targetCredits + pick([0, 3, 6]);
  const options = {
    term,
    minCredits,
    targetCredits,
    maxCredits,
    maxAverageRisk: pick([2, 2.5, 3, 3.5, 4, 5]),
    maxHighRisk: pick([0, 1, 2, 3]),
    limit: pick([1, 2, 3]),
  };
  totalCases += 1;
  const result = generateAutoPlans(courses, options);
  assert.ok(result.diagnostics, "planner must return diagnostics");
  assert.equal(typeof result.message, "string");
  assert.ok(result.message.length > 0);
  assert.ok(result.plans.length <= options.limit);
  if (result.plans.length) {
    assert.equal(result.diagnostics.reason, "ok");
  } else {
    assert.notEqual(result.diagnostics.reason, "ok");
    totalNoSolution += 1;
  }
  reasonCounts.set(
    result.diagnostics.reason,
    (reasonCounts.get(result.diagnostics.reason) || 0) + 1,
  );
  const lookup = createPrerequisiteLookup(normalized);
  result.plans.forEach((plan) => {
    totalPlans += 1;
    assert.ok(plan.courses.length > 0);
    assert.equal(Number.isFinite(plan.totalCredits), true);
    assert.equal(Number.isFinite(plan.score), true);
    assert.ok(plan.totalCredits >= options.minCredits);
    assert.ok(plan.totalCredits <= options.maxCredits);
    const sum = plan.courses.reduce((total, course) => total + course.credits, 0);
    assert.equal(plan.totalCredits, sum, "plan total must equal selected course credits");
    const selectedCodes = new Set();
    plan.courses.forEach((course) => {
      assert.equal(course.term, term, "plan course must belong to selected term");
      const code = course.courseCode || course.id;
      assert.equal(selectedCodes.has(code), false, "plan must not duplicate a course");
      selectedCodes.add(code);
      assert.equal(
        checkEligibility(course, lookup).eligible,
        true,
        `planned course ${code} must satisfy prerequisites`,
      );
      assert.ok(
        !isCompleted(course) || isRetakeCandidate(course),
        "planned course must be incomplete or a retake",
      );
      assert.notEqual(
        OFFICIAL_REQUIREMENT_IDS.majorCore.includes(code) && isCompleted(course) && !isRetakeCandidate(course),
        true,
      );
    });
    for (let i = 0; i < plan.courses.length; i += 1) {
      for (let j = i + 1; j < plan.courses.length; j += 1) {
        for (const a of plan.courses[i].slots) {
          for (const b of plan.courses[j].slots) {
            assert.equal(
              slotsConflict(a, b),
              false,
              `plan courses ${plan.courses[i].courseCode} and ${plan.courses[j].courseCode} conflict`,
            );
          }
        }
      }
    }
    const riskSum = plan.courses.reduce((total, course) => total + course.riskScore, 0);
    const average = riskSum / plan.courses.length;
    assert.ok(average <= options.maxAverageRisk + 1e-9, "average risk must respect limit");
    assert.equal(plan.averageRisk, Math.round(average * 10) / 10);
    const highRisk = plan.courses.filter((course) => course.riskScore >= 4).length;
    assert.equal(plan.highRisk, highRisk);
    assert.ok(highRisk <= options.maxHighRisk, "high risk count must respect limit");
    assert.ok(Array.isArray(plan.reasons) && plan.reasons.length >= 2);
  });
}

assert.ok(CASES >= 500, "property suite must run at least 500 cases");
assert.ok(totalPlans > 0, "property suite should produce at least some auto-planner plans");
console.log(
  `property-based planner tests passed (${totalCases} random states, ${totalRandomCourses} courses, ${totalPlans} plans validated, ${totalNoSolution} no-solution diagnostics, reasons: ${[...reasonCounts.entries()].map(([key, value]) => `${key}=${value}`).join(", ")})`,
);
