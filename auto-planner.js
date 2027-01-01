import {
  APP_CONFIG,
  OFFICIAL_REQUIREMENT_IDS,
  REQUIREMENTS,
  buildDependencyGraph,
  calculateGraduation,
  checkEligibility,
  createPrerequisiteLookup,
  isCompleted,
  isRetakeCandidate,
  normalizeCourse,
  slotsConflict,
} from "./app-core.js";

const round1 = (value) => Math.round(value * 10) / 10;
const decisionBonus = (decision) =>
  ({ priority: 5, backup: 3, ask: 1, next: -3, later: -4, none: 0 })[decision] ?? 0;
const MAX_SEARCH_NODES = 120000;
const coreCodes = new Set(OFFICIAL_REQUIREMENT_IDS.majorCore);
const designCodes = new Set(OFFICIAL_REQUIREMENT_IDS.design);
const domainAreas = REQUIREMENTS.general.domain.areas;

export function unlockCounts(courses, graph = buildDependencyGraph(courses)) {
  const counts = new Map(graph.nodes.map((node) => [node.courseCode, 0]));
  const seen = new Set();
  graph.edges.forEach((edge) => {
    if (!edge.from || !edge.to || edge.from === edge.to) return;
    const key = `${edge.from}>${edge.to}`;
    if (seen.has(key)) return;
    seen.add(key);
    counts.set(edge.from, (counts.get(edge.from) || 0) + 1);
  });
  return counts;
}

function buildGapContext(courses) {
  const completed = courses.filter(isCompleted);
  const baseline = calculateGraduation(completed, REQUIREMENTS);
  const completedCoreCodes = new Set(
    completed
      .filter(
        (course) =>
          course.countsTowardGraduation &&
          course.recognizedCredits > 0 &&
          coreCodes.has(course.courseCode),
      )
      .map((course) => course.courseCode),
  );
  const completedDesignCodes = new Set(
    completed
      .filter(
        (course) =>
          course.countsTowardGraduation &&
          course.recognizedCredits > 0 &&
          designCodes.has(course.courseCode),
      )
      .map((course) => course.courseCode),
  );
  const naturalCompleted = new Set(
    completed
      .filter(
        (course) =>
          course.requirementGroup === "general" &&
          course.generalSubarea === "naturalEngineering" &&
          course.countsTowardGraduation &&
          course.recognizedCredits > 0,
      )
      .map((course) => course.courseCode || course.id || course.courseName),
  );
  return {
    baseline,
    completedCoreCodes,
    missingCoreCodes: new Set(
      OFFICIAL_REQUIREMENT_IDS.majorCore.filter((code) => !completedCoreCodes.has(code)),
    ),
    completedDesignCodes,
    naturalCompletedCount: naturalCompleted.size,
  };
}

function evaluateGaps(selected, ctx) {
  let coreGain = 0;
  let designGain = 0;
  let hasIntro = false;
  let chineseGain = 0;
  let foreignGain = 0;
  let tainanGain = 0;
  let fusionRegularGain = 0;
  let fusionLifeGain = 0;
  let deptGain = 0;
  let electiveGain = 0;
  let retakeCount = 0;
  const coreGainCodes = new Set();
  const newDesignCodes = new Set();
  const naturalCodes = new Set();
  const domainGainByArea = {};

  selected.forEach((course) => {
    const rec = Math.max(0, course.recognizedCredits || 0);
    if (
      coreCodes.has(course.courseCode) &&
      ctx.missingCoreCodes.has(course.courseCode) &&
      course.countsTowardGraduation &&
      !coreGainCodes.has(course.courseCode)
    ) {
      coreGainCodes.add(course.courseCode);
      coreGain += rec;
    }
    if (
      designCodes.has(course.courseCode) &&
      !ctx.completedDesignCodes.has(course.courseCode) &&
      course.countsTowardGraduation &&
      !newDesignCodes.has(course.courseCode)
    ) {
      newDesignCodes.add(course.courseCode);
      designGain += rec;
    }
    if (
      course.courseCode === REQUIREMENTS.requiredElective.courseCode &&
      !ctx.baseline.requiredElective.recordSatisfied
    ) {
      hasIntro = true;
    }
    if (course.requirementGroup === "general" && course.countsTowardGraduation) {
      if (course.generalSubarea === "languageChinese") chineseGain += rec;
      else if (course.generalSubarea === "languageForeign") foreignGain += rec;
      else if (course.generalSubarea === "tainan") tainanGain += rec;
      else if (course.generalSubarea === "fusion") fusionRegularGain += rec;
      else if (course.generalSubarea === "fusionLifePractice") fusionLifeGain += rec;
      else if (course.generalSubarea === "naturalEngineering") {
        if (
          ctx.naturalCompletedCount + naturalCodes.size <
          REQUIREMENTS.general.domain.naturalEngineeringMaxCourses
        ) {
          naturalCodes.add(course.courseCode || course.id || course.courseName);
          domainGainByArea.naturalEngineering =
            (domainGainByArea.naturalEngineering || 0) + rec;
        }
      } else if (domainAreas.includes(course.generalSubarea)) {
        domainGainByArea[course.generalSubarea] =
          (domainGainByArea[course.generalSubarea] || 0) + rec;
      }
    }
    if (
      ["elective", "cross-domain", "other"].includes(course.requirementGroup) &&
      course.countsTowardGraduation
    ) {
      electiveGain += rec;
      if (course.departmentElective && course.requirementGroup === "elective") deptGain += rec;
    }
    if (isRetakeCandidate(course)) retakeCount += 1;
  });

  let bonus = 0;
  const tags = [];
  const baseline = ctx.baseline;

  const coreDeficit = Math.max(0, REQUIREMENTS.major.core - baseline.major.core);
  const coreUse = Math.min(coreGain, coreDeficit);
  if (coreUse > 0) {
    bonus += coreUse * 4;
    tags.push(`補足專業必修 ${coreUse} 學分`);
  }

  const designCreditGap = Math.max(
    0,
    REQUIREMENTS.major.design.requiredCredits - baseline.major.design,
  );
  const designCourseGap = Math.max(
    0,
    REQUIREMENTS.major.design.minCourses - ctx.completedDesignCodes.size,
  );
  if (designCreditGap > 0 || designCourseGap > 0) {
    const designCap = Math.max(
      designCreditGap,
      REQUIREMENTS.major.design.maxRecognizedCredits - baseline.major.design,
    );
    const designUse = Math.min(designGain, designCap);
    const newCourses = Math.min(newDesignCodes.size, designCourseGap);
    if (designUse > 0 || newCourses > 0) {
      bonus += designUse * 3 + newCourses * 3;
      tags.push("補足設計必修");
    }
  }

  if (hasIntro) {
    bonus += 6;
    tags.push("完成水利概論修課紀錄");
  }

  const languageRules = baseline.general.rules.language;
  const chineseUse = Math.min(
    chineseGain,
    Math.max(0, REQUIREMENTS.general.language.chinese - languageRules.chinese),
  );
  const foreignUse = Math.min(
    foreignGain,
    Math.max(0, REQUIREMENTS.general.language.foreign - languageRules.foreign),
  );
  if (chineseUse > 0 || foreignUse > 0) {
    bonus += (chineseUse + foreignUse) * 2;
    tags.push("補足語文通識");
  }

  const tainanUse = Math.min(
    tainanGain,
    Math.max(0, REQUIREMENTS.general.tainan - baseline.general.rules.tainan.recognized),
  );
  if (tainanUse > 0) {
    bonus += tainanUse * 4;
    tags.push("補足踏溯台南");
  }

  const domainRules = baseline.general.rules.domain;
  const domainCap = Math.max(
    0,
    REQUIREMENTS.general.domain.maxRecognizedCredits - domainRules.recognized,
  );
  const domainGainTotal = Object.values(domainGainByArea).reduce((sum, value) => sum + value, 0);
  const domainUse = Math.min(domainGainTotal, domainCap);
  let newAreaCount = 0;
  Object.entries(domainGainByArea).forEach(([area, credits]) => {
    if (credits > 0 && !((domainRules.areaCredits[area] || 0) > 0)) newAreaCount += 1;
  });
  const areaGap = Math.max(
    0,
    REQUIREMENTS.general.domain.minDistinctAreas - domainRules.distinctAreas,
  );
  const usefulNewAreas = Math.min(newAreaCount, areaGap);
  if (domainUse > 0 || usefulNewAreas > 0) {
    bonus += domainUse * 2 + usefulNewAreas * 4;
    if (usefulNewAreas > 0) tags.push(`補足通識領域 ${usefulNewAreas} 個`);
    else tags.push("補足領域通識");
  }

  const fusionRules = baseline.general.rules.fusion;
  const lifePracticeRoom = Math.max(
    0,
    REQUIREMENTS.general.fusion.lifePracticeMaxCredits - fusionRules.lifePracticeRaw,
  );
  const fusionGain = fusionRegularGain + Math.min(fusionLifeGain, lifePracticeRoom);
  const fusionUse = Math.min(
    fusionGain,
    Math.max(
      0,
      Math.min(
        REQUIREMENTS.general.fusion.minCredits - fusionRules.recognized,
        REQUIREMENTS.general.fusion.maxRecognizedCredits - fusionRules.recognized,
      ),
    ),
  );
  if (fusionUse > 0) {
    bonus += fusionUse * 5;
    tags.push("補足融合通識");
  }

  const deptUse = Math.min(
    deptGain,
    Math.max(0, REQUIREMENTS.elective.departmentMinimum - baseline.elective.departmentRecognized),
  );
  if (deptUse > 0) {
    bonus += deptUse * 3;
    tags.push(`補足本系選修 ${deptUse} 學分`);
  }
  const electiveUse = Math.min(
    electiveGain,
    Math.max(0, REQUIREMENTS.elective.total - baseline.elective.recognized),
  );
  if (electiveUse > 0) {
    bonus += electiveUse * 1.5;
    tags.push("補足選修學分");
  }

  if (retakeCount > 0) {
    bonus += retakeCount * 4;
    tags.push(`安排 ${retakeCount} 門重修`);
  }

  return { bonus, tags };
}

export function explainPlan(
  selected,
  allCourses,
  targetCredits,
  unlocks = unlockCounts(allCourses),
  ctx = buildGapContext(allCourses.map(normalizeCourse)),
) {
  const totalCredits = selected.reduce((sum, course) => sum + course.credits, 0);
  const highNeed = selected.filter((course) => course.necessityScore >= 4).length;
  const highRisk = selected.filter((course) => course.riskScore >= 4).length;
  const unlockTotal = selected.reduce((sum, course) => sum + (unlocks.get(course.courseCode) || 0), 0);
  const gaps = evaluateGaps(selected.map(normalizeCourse), ctx);
  const reasons = [];
  if (Math.abs(totalCredits - targetCredits) <= 1) reasons.push(`學分接近目標 ${targetCredits}`);
  else reasons.push(`總學分 ${totalCredits}`);
  if (highNeed) reasons.push(`${highNeed} 門高必要課`);
  if (unlockTotal) reasons.push(`可直接解鎖 ${unlockTotal} 個後續先修關係`);
  gaps.tags.slice(0, 3).forEach((tag) => reasons.push(tag));
  reasons.push(highRisk ? `${highRisk} 門高風險課` : "無高風險課");
  return reasons;
}

function scorePlan(selected, options, unlocks, gapBonus) {
  const credits = selected.reduce((sum, course) => sum + course.credits, 0);
  const averageRisk = selected.length
    ? selected.reduce((sum, course) => sum + course.riskScore, 0) / selected.length
    : 0;
  const highRisk = selected.filter((course) => course.riskScore >= 4).length;
  const necessity = selected.reduce((sum, course) => sum + course.necessityScore, 0);
  const decision = selected.reduce((sum, course) => sum + decisionBonus(course.decision), 0);
  const unlock = selected.reduce((sum, course) => sum + (unlocks.get(course.courseCode) || 0), 0);
  const targetPenalty = Math.abs(credits - options.targetCredits) * 3;
  const riskPenalty = averageRisk * 2 + highRisk * 2;
  return necessity * 3 + decision + unlock * 2 + gapBonus - targetPenalty - riskPenalty;
}

const fillsRequirement = (course) =>
  coreCodes.has(course.courseCode) ||
  designCodes.has(course.courseCode) ||
  course.courseCode === REQUIREMENTS.requiredElective.courseCode;

export function generateAutoPlans(inputCourses, options = {}) {
  const settings = {
    term: options.term || APP_CONFIG.currentTerm,
    minCredits: Number(options.minCredits ?? 12),
    targetCredits: Number(options.targetCredits ?? 15),
    maxCredits: Number(options.maxCredits ?? 18),
    maxAverageRisk: Number(options.maxAverageRisk ?? 3.5),
    maxHighRisk: Number(options.maxHighRisk ?? 2),
    limit: Math.max(1, Math.floor(Number(options.limit ?? 3))),
  };
  const numeric = [
    settings.minCredits,
    settings.targetCredits,
    settings.maxCredits,
    settings.maxAverageRisk,
    settings.maxHighRisk,
    settings.limit,
  ];
  if (
    !numeric.every((value) => Number.isFinite(value)) ||
    settings.minCredits < 0 ||
    settings.maxCredits < settings.minCredits ||
    settings.targetCredits < settings.minCredits ||
    settings.targetCredits > settings.maxCredits ||
    settings.maxAverageRisk < 0 ||
    settings.maxHighRisk < 0
  ) {
    throw new Error("自動排課的學分範圍設定不合法。");
  }

  const courses = inputCourses.map(normalizeCourse);
  const graph = buildDependencyGraph(courses);
  const unlocks = unlockCounts(courses, graph);
  const ctx = buildGapContext(courses);
  const lookup = createPrerequisiteLookup(courses);
  const cycles = graph.cycles || [];

  const passedCodes = new Set(
    courses
      .filter((course) => isCompleted(course) && !isRetakeCandidate(course))
      .map((course) => course.courseCode || course.id),
  );
  const termCandidates = courses
    .filter((course) => course.term === settings.term && course.credits > 0)
    .filter((course) => {
      if (isRetakeCandidate(course)) {
        return !passedCodes.has(course.courseCode || course.id);
      }
      return !isCompleted(course);
    });

  const blocked = [];
  const eligible = [];
  termCandidates.forEach((course) => {
    const eligibility = checkEligibility(course, lookup);
    if (eligibility.eligible) eligible.push(course);
    else blocked.push({ course, missing: eligibility.missing });
  });

  const priority = (course) => {
    const gaps = evaluateGaps([course], ctx);
    return (
      course.necessityScore * 3 +
      decisionBonus(course.decision) +
      (unlocks.get(course.courseCode) || 0) * 2 +
      gaps.bonus +
      (isRetakeCandidate(course) ? 3 : 0) +
      (fillsRequirement(course) ? 2 : 0) -
      course.riskScore * 2
    );
  };
  eligible.sort(
    (a, b) =>
      priority(b) - priority(a) ||
      (a.courseCode || a.id).localeCompare(b.courseCode || b.id) ||
      a.id.localeCompare(b.id),
  );

  const pool = [];
  const poolCodes = new Set();
  eligible.forEach((course) => {
    const key = course.courseCode || course.id;
    if (poolCodes.has(key)) return;
    poolCodes.add(key);
    pool.push(course);
  });

  const eligibleCredits = pool.reduce((sum, course) => sum + course.credits, 0);
  const suffix = Array(pool.length + 1).fill(0);
  for (let i = pool.length - 1; i >= 0; i -= 1) {
    suffix[i] = suffix[i + 1] + pool[i].credits;
  }

  const best = [];
  let resultsCount = 0;
  let nodesVisited = 0;
  let truncated = false;
  let conflictRejected = false;
  let riskRejected = false;
  let bestFeasibleCredits = 0;
  const selected = [];

  const isBetter = (a, b) => {
    if (!b) return true;
    if (a.score !== b.score) return a.score > b.score;
    const da = Math.abs(a.totalCredits - settings.targetCredits);
    const db = Math.abs(b.totalCredits - settings.targetCredits);
    if (da !== db) return da < db;
    if (a.averageRisk !== b.averageRisk) return a.averageRisk < b.averageRisk;
    return a.key < b.key;
  };

  const recordPlan = (credits, riskSum, highRisk) => {
    const averageRisk = riskSum / selected.length;
    const picked = selected.map((course) => ({ ...course }));
    const key = picked
      .map((course) => course.courseCode || course.id)
      .sort()
      .join("|");
    const gaps = evaluateGaps(picked, ctx);
    const plan = {
      key,
      courses: picked,
      totalCredits: credits,
      averageRisk: round1(averageRisk),
      highRisk,
      score: round1(scorePlan(picked, settings, unlocks, gaps.bonus)),
      reasons: explainPlan(picked, courses, settings.targetCredits, unlocks, ctx),
    };
    resultsCount += 1;
    const existingIndex = best.findIndex((candidate) => candidate.key === plan.key);
    if (existingIndex >= 0) {
      if (!isBetter(plan, best[existingIndex])) return;
      best.splice(existingIndex, 1);
    }
    if (best.length >= settings.limit && !isBetter(plan, best[best.length - 1])) return;
    let index = 0;
    while (index < best.length && isBetter(best[index], plan)) index += 1;
    best.splice(index, 0, plan);
    if (best.length > settings.limit) best.length = settings.limit;
  };

  const conflictsWithSelection = (course) => {
    if (!course.slots.length) return false;
    for (const other of selected) {
      if (!other.slots.length) continue;
      for (const a of course.slots) {
        for (const b of other.slots) {
          if (slotsConflict(a, b)) return true;
        }
      }
    }
    return false;
  };

  const visit = (index, credits, riskSum, highRisk) => {
    if (truncated) return;
    nodesVisited += 1;
    if (nodesVisited > MAX_SEARCH_NODES) {
      truncated = true;
      return;
    }
    if (credits + suffix[index] < settings.minCredits) return;
    if (selected.length && credits > bestFeasibleCredits) {
      const average = riskSum / selected.length;
      if (average <= settings.maxAverageRisk && highRisk <= settings.maxHighRisk) {
        bestFeasibleCredits = credits;
      }
    }
    if (selected.length && credits >= settings.minCredits) {
      const average = riskSum / selected.length;
      if (average <= settings.maxAverageRisk && highRisk <= settings.maxHighRisk) {
        recordPlan(credits, riskSum, highRisk);
      } else {
        riskRejected = true;
      }
    }
    if (highRisk > settings.maxHighRisk) {
      if (selected.length && credits + suffix[index] >= settings.minCredits) riskRejected = true;
      return;
    }
    if (index >= pool.length || credits >= settings.maxCredits) return;
    const course = pool[index];
    const nextCredits = credits + course.credits;
    if (nextCredits <= settings.maxCredits) {
      if (!conflictsWithSelection(course)) {
        selected.push(course);
        visit(
          index + 1,
          nextCredits,
          riskSum + course.riskScore,
          highRisk + (course.riskScore >= 4 ? 1 : 0),
        );
        selected.pop();
      } else {
        conflictRejected = true;
      }
    }
    visit(index + 1, credits, riskSum, highRisk);
  };

  visit(0, 0, 0, 0);

  const planKeySet = new Set();
  const unique = [];
  best.forEach((plan) => {
    if (planKeySet.has(plan.key)) return;
    planKeySet.add(plan.key);
    const { key: _key, ...rest } = plan;
    unique.push(rest);
  });

  const cycleLabels = cycles.map((cycle) => cycle.join(" → "));
  let reason = "ok";
  let message = unique.length
    ? `從 ${pool.length} 門可修課中找到 ${unique.length} 個方案。`
    : "";

  if (!unique.length) {
    if (!pool.length) {
      if (!termCandidates.length) {
        reason = "no_courses";
        message = `目前 ${settings.term} 沒有可排的未修課程。`;
      } else if (cycles.length) {
        reason = "prerequisite_cycle";
        message = `本學期課程先修條件形成循環（${cycleLabels.join("；")}）或尚未滿足，無可排課程。`;
      } else {
        reason = "prerequisites_unmet";
        const labels = blocked
          .slice(0, 3)
          .map(
            (item) =>
              `${item.course.courseName}（需 ${item.missing
                .map((entry) => entry.label || entry.courseCode || entry.courseName)
                .join("、")}）`,
          )
          .join("；");
        message = `本學期 ${blocked.length} 門課程先修條件尚未滿足：${labels}${blocked.length > 3 ? "…" : ""}`;
      }
    } else if (eligibleCredits < settings.minCredits) {
      reason = "insufficient_credits";
      message = `本學期可修課程共 ${eligibleCredits} 學分，低於最低學分 ${settings.minCredits}。`;
    } else if (truncated) {
      reason = "search_limit";
      message = `已達搜尋上限（${MAX_SEARCH_NODES} 節點）仍未找到符合限制的方案，請放寬限制或縮小課程範圍。`;
    } else if (pool.every((course) => course.credits > settings.maxCredits)) {
      reason = "credit_over_max";
      message = `可修課程學分均超過最高學分 ${settings.maxCredits}。`;
    } else if (riskRejected && conflictRejected) {
      reason = "constraint_limit";
      message = `受時段衝堂與風險限制影響，無法排出至少 ${settings.minCredits} 學分且符合風險上限的方案。`;
    } else if (riskRejected) {
      reason = "risk_limit";
      message = `可排組合皆超過風險上限（平均風險 ${settings.maxAverageRisk}、高風險課 ${settings.maxHighRisk} 門）。`;
    } else if (conflictRejected) {
      reason = "conflict_limit";
      message = `受時段衝堂限制，無法排出至少 ${settings.minCredits} 學分的無衝突組合。`;
    } else if (bestFeasibleCredits < settings.minCredits) {
      reason = "no_feasible_credits";
      message = `受限制影響，本學期最多僅能排出 ${bestFeasibleCredits} 學分，低於最低學分 ${settings.minCredits}。`;
    } else {
      reason = "no_solution";
      message = "目前可修課程無法組成符合所有限制的方案。";
    }
  }

  return {
    settings,
    candidateCount: pool.length,
    plans: unique,
    diagnostics: {
      reason,
      message,
      eligibleCount: pool.length,
      blockedCount: blocked.length,
      eligibleCredits,
      minCredits: settings.minCredits,
      maxCredits: settings.maxCredits,
      bestFeasibleCredits,
      feasiblePlanCount: resultsCount,
      conflictRejected,
      riskRejected,
      truncated,
      nodesVisited,
      cycles: cycles.map((cycle) => cycle.slice()),
      cycleLabels,
      blocked: blocked.slice(0, 10).map((item) => ({
        courseCode: item.course.courseCode,
        courseName: item.course.courseName,
        missing: item.missing,
      })),
    },
    message,
  };
}
