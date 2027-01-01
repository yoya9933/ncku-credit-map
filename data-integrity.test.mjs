import assert from "node:assert/strict";
import fs from "node:fs";
import {
  APP_CONFIG,
  COURSE_CATALOG,
  OFFICIAL_REQUIREMENT_IDS,
  REQUIREMENTS,
  REQUIREMENT_GROUPS,
  normalizeCourse,
  validateCourseCollection,
} from "./app-core.js";
import { GENERAL_SUBAREAS } from "./curriculum.js";
import { TERM_DATA_META, TERM_OFFERINGS } from "./term-data.js";

assert.ok(Array.isArray(COURSE_CATALOG) && COURSE_CATALOG.length > 0);
const validation = validateCourseCollection(COURSE_CATALOG);
assert.equal(validation.valid, true, validation.errors.join("；"));

const ids = new Set();
const codes = new Set();
const names = new Map();
for (const course of COURSE_CATALOG) {
  assert.ok(course.id && typeof course.id === "string", "course id must be a non-empty string");
  assert.ok(course.courseCode && typeof course.courseCode === "string");
  assert.ok(course.courseName && typeof course.courseName === "string");
  assert.equal(ids.has(course.id), false, `duplicate id ${course.id}`);
  assert.equal(codes.has(course.courseCode), false, `duplicate code ${course.courseCode}`);
  ids.add(course.id);
  codes.add(course.courseCode);
  names.set(course.courseCode, course.courseName);
  assert.equal(Number.isFinite(course.credits), true);
  assert.ok(course.credits >= 0);
  assert.ok(
    REQUIREMENT_GROUPS.includes(course.requirementGroup),
    `unexpected requirementGroup on ${course.courseCode}`,
  );
  assert.equal(typeof course.countsTowardGraduation, "boolean");
  if (course.requirementGroup === "general") {
    assert.ok(
      GENERAL_SUBAREAS.includes(course.generalSubarea),
      `invalid generalSubarea on ${course.courseCode}`,
    );
  }
  if (course.requirementGroup === "gate") {
    assert.ok(["pe", "english"].includes(course.gateType));
    assert.equal(course.countsTowardGraduation, false);
  }
  assert.ok(Array.isArray(course.prerequisites));
  const normalized = normalizeCourse(course);
  assert.equal(normalized.courseCode, course.courseCode);
  assert.equal(normalized.courseName, course.courseName);
  assert.equal(normalized.requirementGroup, course.requirementGroup);
  assert.equal(normalized.credits, course.credits);
  assert.deepEqual(normalizeCourse(normalized), normalized);
}

const leaves = (requirement) => {
  if (Array.isArray(requirement.anyOf)) return requirement.anyOf.flatMap(leaves);
  if (Array.isArray(requirement.allOf)) return requirement.allOf.flatMap(leaves);
  return [requirement];
};
for (const course of COURSE_CATALOG) {
  for (const requirement of course.prerequisites) {
    for (const leaf of leaves(requirement)) {
      assert.ok(leaf && typeof leaf === "object", `invalid prerequisite on ${course.courseCode}`);
      assert.ok(
        leaf.courseCode || leaf.courseName,
        `prerequisite without identity on ${course.courseCode}`,
      );
      if (leaf.courseCode) {
        assert.ok(
          codes.has(leaf.courseCode),
          `unknown prerequisite ${leaf.courseCode} on ${course.courseCode}`,
        );
      } else {
        assert.ok(
          [...names.values()].includes(leaf.courseName),
          `unknown prerequisite name ${leaf.courseName} on ${course.courseCode}`,
        );
      }
      if (leaf.minimumGrade !== undefined) {
        assert.equal(Number.isFinite(leaf.minimumGrade), true);
        assert.ok(leaf.minimumGrade >= 0 && leaf.minimumGrade <= 100);
      }
    }
  }
}

const coreCourses = COURSE_CATALOG.filter((course) =>
  OFFICIAL_REQUIREMENT_IDS.majorCore.includes(course.courseCode),
);
assert.equal(coreCourses.length, OFFICIAL_REQUIREMENT_IDS.majorCore.length);
assert.equal(
  coreCourses.reduce((sum, course) => sum + course.credits, 0),
  REQUIREMENTS.major.core,
);
assert.equal(
  COURSE_CATALOG.filter((course) =>
    OFFICIAL_REQUIREMENT_IDS.design.includes(course.courseCode),
  ).length,
  OFFICIAL_REQUIREMENT_IDS.design.length,
);
assert.ok(codes.has(OFFICIAL_REQUIREMENT_IDS.requiredElective));
assert.equal(REQUIREMENTS.requiredElective.courseCode, OFFICIAL_REQUIREMENT_IDS.requiredElective);
assert.equal(REQUIREMENTS.major.core + REQUIREMENTS.major.design.requiredCredits, REQUIREMENTS.major.total);
assert.equal(
  REQUIREMENTS.major.total +
    REQUIREMENTS.requiredElective.credits +
    REQUIREMENTS.general.total +
    REQUIREMENTS.elective.total,
  REQUIREMENTS.totalCredits,
);
assert.ok(REQUIREMENTS.general.domain.areas.includes("naturalEngineering"));
assert.ok(REQUIREMENTS.general.domain.minDistinctAreas <= REQUIREMENTS.general.domain.areas.length);
assert.ok(REQUIREMENTS.general.domain.minCredits <= REQUIREMENTS.general.domain.maxRecognizedCredits);
assert.ok(REQUIREMENTS.general.fusion.lifePracticeMaxCredits <= REQUIREMENTS.general.fusion.maxRecognizedCredits);
assert.equal(
  REQUIREMENTS.general.language.chinese + REQUIREMENTS.general.language.foreign,
  REQUIREMENTS.general.language.total,
);
assert.ok(REQUIREMENTS.major.design.minCourses >= 2);

assert.equal(TERM_DATA_META.currentTerm, APP_CONFIG.currentTerm);
assert.equal(TERM_DATA_META.nextTerm, APP_CONFIG.nextTerm);
for (const [term, offerings] of Object.entries(TERM_OFFERINGS)) {
  assert.match(term, /^\d{3}-\d$/);
  for (const [courseCode, offering] of Object.entries(offerings)) {
    assert.ok(codes.has(courseCode), `offering references unknown course ${courseCode}`);
    assert.ok(["confirmed", "estimated"].includes(offering.certainty));
    if (offering.slots !== undefined) {
      assert.ok(Array.isArray(offering.slots));
      for (const slot of offering.slots) {
        assert.ok(slot.day >= 1 && slot.day <= 7);
        assert.ok(slot.start >= 1);
        assert.ok(slot.end >= slot.start);
      }
    }
  }
}

const demo = JSON.parse(fs.readFileSync(new URL("./demo-state.json", import.meta.url), "utf8"));
assert.equal(demo.version, APP_CONFIG.backupVersion);
const demoCodes = new Set();
for (const course of demo.courses) {
  assert.ok(codes.has(course.courseCode), `demo references unknown course ${course.courseCode}`);
  assert.equal(demoCodes.has(course.courseCode), false, "demo must not duplicate a course");
  demoCodes.add(course.courseCode);
  assert.equal(course.courseName, names.get(course.courseCode));
}

console.log("curriculum data integrity tests passed");
