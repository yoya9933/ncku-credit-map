import assert from "node:assert/strict";
import { APP_CONFIG, buildDependencyGraph, normalizeCourse } from "./app-core.js";
import { explainPlan, generateAutoPlans } from "./auto-planner.js";

const course = (id, credits, extra = {}) => normalizeCourse({
  id,
  courseCode: id,
  courseName: id,
  credits,
  recognizedCredits: credits,
  requirementGroup: "elective",
  term: APP_CONFIG.currentTerm,
  necessityScore: 4,
  riskScore: 2,
  decision: "priority",
  ...extra,
});

const courses = [
  course("A", 3, { slots: [{ day: 1, start: 1, end: 2 }] }),
  course("B", 3, { slots: [{ day: 2, start: 1, end: 2 }] }),
  course("C", 3, { slots: [{ day: 3, start: 1, end: 2 }] }),
  course("D", 3, { slots: [{ day: 4, start: 1, end: 2 }] }),
  course("E", 3, { slots: [{ day: 5, start: 1, end: 2 }], riskScore: 4, necessityScore: 5 }),
  course("F", 3, { slots: [{ day: 1, start: 2, end: 3 }] }),
];

const generated = generateAutoPlans(courses, { minCredits: 12, targetCredits: 15, maxCredits: 15, maxAverageRisk: 3.5, maxHighRisk: 1, limit: 3 });
assert.ok(generated.plans.length > 0);
assert.equal(generated.plans[0].totalCredits, 15);
assert.ok(generated.plans.every((plan) => plan.totalCredits >= 12 && plan.totalCredits <= 15));
assert.ok(generated.plans.every((plan) => plan.highRisk <= 1));
assert.ok(generated.plans.every((plan) => !(plan.courses.some((c) => c.courseCode === "A") && plan.courses.some((c) => c.courseCode === "F"))));
assert.ok(explainPlan(generated.plans[0].courses, courses, 15).length >= 2);

const duplicateSubsetCourses = [
  course("DUP-A", 3),
  course("DUP-B", 3),
  course("DUP-C", 3),
];
const distinctPlans = generateAutoPlans(duplicateSubsetCourses, {
  minCredits: 3,
  targetCredits: 3,
  maxCredits: 3,
  limit: 3,
});
assert.equal(distinctPlans.plans.length, 3);
assert.deepEqual(
  distinctPlans.plans.map((plan) => plan.courses[0].courseCode).sort(),
  ["DUP-A", "DUP-B", "DUP-C"],
);

const blocked = course("BLOCKED", 3, { prerequisites: [{ courseCode: "MISSING" }] });
const onlyBlocked = generateAutoPlans([blocked], { minCredits: 3, targetCredits: 3, maxCredits: 3 });
assert.equal(onlyBlocked.candidateCount, 0);
assert.equal(onlyBlocked.plans.length, 0);
assert.equal(onlyBlocked.diagnostics.reason, "prerequisites_unmet");
assert.match(onlyBlocked.diagnostics.message, /先修/);

const cyclic = [
  course("CYCLE-A", 3, { slots: [{ day: 1, start: 1, end: 1 }], prerequisites: [{ courseCode: "CYCLE-B" }] }),
  course("CYCLE-B", 3, { slots: [{ day: 2, start: 1, end: 1 }], prerequisites: [{ courseCode: "CYCLE-A" }] }),
];
const graph = buildDependencyGraph(cyclic);
assert.equal(graph.cycles.length, 1);
assert.deepEqual(graph.cycles[0], ["CYCLE-A", "CYCLE-B", "CYCLE-A"]);
assert.ok(graph.nodes.every((node) => node.inCycle));
const cycleResult = generateAutoPlans(cyclic, { minCredits: 3, targetCredits: 3, maxCredits: 3 });
assert.equal(cycleResult.plans.length, 0);
assert.equal(cycleResult.diagnostics.reason, "prerequisite_cycle");
assert.equal(cycleResult.diagnostics.cycles.length, 1);
assert.match(cycleResult.diagnostics.message, /循環/);

const selfCycle = buildDependencyGraph([course("SELF", 3, { prerequisites: [{ courseCode: "SELF" }] })]);
assert.equal(selfCycle.cycles.length, 1);
assert.deepEqual(selfCycle.cycles[0], ["SELF", "SELF"]);

const tiny = generateAutoPlans([course("TINY", 2)], {
  minCredits: 6,
  targetCredits: 6,
  maxCredits: 6,
});
assert.equal(tiny.plans.length, 0);
assert.equal(tiny.diagnostics.reason, "insufficient_credits");

const conflicting = [
  course("CONFLICT-A", 3, { slots: [{ day: 1, start: 1, end: 2 }] }),
  course("CONFLICT-B", 3, { slots: [{ day: 1, start: 2, end: 3 }] }),
];
const conflictResult = generateAutoPlans(conflicting, {
  minCredits: 6,
  targetCredits: 6,
  maxCredits: 6,
});
assert.equal(conflictResult.plans.length, 0);
assert.equal(conflictResult.diagnostics.reason, "conflict_limit");

const risky = [course("RISKY", 3, { riskScore: 5, necessityScore: 5 })];
const riskResult = generateAutoPlans(risky, {
  minCredits: 3,
  targetCredits: 3,
  maxCredits: 3,
  maxAverageRisk: 3.5,
});
assert.equal(riskResult.plans.length, 0);
assert.equal(riskResult.diagnostics.reason, "risk_limit");

const emptyTerm = generateAutoPlans(courses, {
  term: "999-9",
  minCredits: 3,
  targetCredits: 3,
  maxCredits: 3,
});
assert.equal(emptyTerm.plans.length, 0);
assert.equal(emptyTerm.diagnostics.reason, "no_courses");

const failedCourse = course("FAILED", 3, {
  status: "已修",
  grade: "42",
  slots: [{ day: 1, start: 1, end: 2 }],
});
const passedRetake = course("PASSED", 3, {
  status: "已修",
  grade: "75",
  slots: [{ day: 2, start: 1, end: 2 }],
});
const retakePlan = generateAutoPlans([failedCourse, passedRetake], {
  minCredits: 3,
  targetCredits: 3,
  maxCredits: 3,
});
assert.equal(retakePlan.plans.length, 1);
assert.equal(retakePlan.plans[0].courses[0].courseCode, "FAILED");
assert.ok(retakePlan.plans[0].reasons.some((reason) => reason.includes("重修")));

const passedOnly = generateAutoPlans([passedRetake], {
  minCredits: 3,
  targetCredits: 3,
  maxCredits: 3,
});
assert.equal(passedOnly.candidateCount, 0);
assert.equal(passedOnly.diagnostics.reason, "no_courses");

const sameCodePassed = generateAutoPlans(
  [
    failedCourse,
    course("FAILED-PASS", 3, { courseCode: "FAILED", status: "已修", grade: "70" }),
  ],
  { minCredits: 3, targetCredits: 3, maxCredits: 3 },
);
assert.equal(sameCodePassed.candidateCount, 0);

const areaChoice = [
  course("PLAIN-ELECTIVE", 2, { slots: [{ day: 1, start: 1, end: 1 }] }),
  course("HUMANITIES", 2, {
    requirementGroup: "general",
    generalSubarea: "humanities",
    slots: [{ day: 2, start: 1, end: 1 }],
  }),
];
const areaPlan = generateAutoPlans(areaChoice, {
  minCredits: 2,
  targetCredits: 2,
  maxCredits: 2,
  limit: 1,
});
assert.equal(areaPlan.plans[0].courses[0].courseCode, "HUMANITIES");
assert.ok(areaPlan.plans[0].reasons.some((reason) => reason.includes("通識領域")));

const departmentChoice = [
  course("GENERAL-ELECTIVE", 2, { slots: [{ day: 1, start: 1, end: 1 }] }),
  course("DEPT-ELECTIVE", 2, {
    departmentElective: true,
    slots: [{ day: 2, start: 1, end: 1 }],
  }),
];
const departmentPlan = generateAutoPlans(departmentChoice, {
  minCredits: 2,
  targetCredits: 2,
  maxCredits: 2,
  limit: 1,
});
assert.equal(departmentPlan.plans[0].courses[0].courseCode, "DEPT-ELECTIVE");
assert.ok(departmentPlan.plans[0].reasons.some((reason) => reason.includes("本系選修")));

assert.throws(() => generateAutoPlans(courses, { minCredits: 18, targetCredits: 15, maxCredits: 12 }), /不合法/);
assert.throws(
  () => generateAutoPlans(courses, { minCredits: 0, targetCredits: 3, maxCredits: 3, maxAverageRisk: NaN }),
  /不合法/,
);
assert.throws(
  () => generateAutoPlans(courses, { minCredits: 0, targetCredits: 3, maxCredits: Infinity }),
  /不合法/,
);

console.log("auto planner regression tests passed");
