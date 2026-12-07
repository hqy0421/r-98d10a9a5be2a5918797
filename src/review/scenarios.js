import { evaluateDose } from '../dose/exposure.js';

// 与 review/compare.js 相同的临界容差：剩余剂量低于 -1e-7 才视为超额。
export const SCENARIO_EPSILON = 1e-7;

/**
 * 把一套整组位置组合叠加到名义计划上：只覆盖灯具的位置与朝向，
 * 灯的光学参数、遮光片、展品、时段规则和展期全部沿用当前计划。
 * 不修改传入的计划。
 */
export function applyScenarioPoses(plan, scenario) {
  const poses = scenario?.poses ?? {};
  return {
    ...plan,
    lamps: plan.lamps.map(lamp => {
      const pose = poses[lamp.id];
      return pose ? { ...lamp, x: pose.x, y: pose.y, aim: pose.aim } : { ...lamp };
    })
  };
}

function canvasRow(row) {
  return {
    id: row.id,
    label: row.label,
    limit: row.limit,
    prior: row.prior,
    planned: row.planned,
    total: row.total,
    remaining: row.remaining,
    lux: row.lux,
    daily: row.daily,
    sources: row.sources,
    instant: row.instant
  };
}

/**
 * 逐套计算完整展期剂量。clock 存在时同时给出该试灯时刻的即时光路，
 * 供画布查看这套组合下的实际灯位与光路。
 */
export function evaluateScenarioSets(plan, clock) {
  return plan.scenarios.map(scenario => {
    const scenarioPlan = applyScenarioPoses(plan, scenario);
    const rows = evaluateDose(scenarioPlan, clock);
    return {
      id: scenario.id,
      label: scenario.label,
      poses: scenario.poses,
      works: rows.map(canvasRow)
    };
  });
}

function extreme(entries, pick) {
  if (!entries.length) return null;
  let found = entries[0];
  for (const entry of entries.slice(1)) {
    if (pick(entry.total, found.total)) found = entry;
  }
  return { scenarioId: found.scenarioId, label: found.scenarioLabel, total: found.total };
}

/**
 * 逐件比较各套完整展期的最低/最高剂量。
 * 安全判定只针对录入的整组组合：所有组合的剩余剂量都不低于临界才安全；
 * 最高值必须落回某一套真实录入的组合，而不是拼接各灯各自最坏位置。
 */
export function buildScenarioReport(plan, clock) {
  const scenarios = evaluateScenarioSets(plan, clock);
  const nominalRows = new Map(evaluateDose(plan).map(row => [row.id, row]));

  const works = plan.works.map(work => {
    const nominalRow = nominalRows.get(work.id);
    const entries = scenarios.map(scenario => {
      const row = scenario.works.find(candidate => candidate.id === work.id);
      return {
        scenarioId: scenario.id,
        scenarioLabel: scenario.label,
        total: row.total,
        remaining: row.remaining,
        over: row.remaining < -SCENARIO_EPSILON
      };
    });
    const min = extreme(entries, (value, best) => value < best);
    const max = extreme(entries, (value, best) => value > best);
    const overCount = entries.filter(entry => entry.over).length;
    return {
      id: work.id,
      label: work.label,
      limit: work.limit,
      prior: work.prior,
      nominal: { total: nominalRow.total, remaining: nominalRow.remaining },
      entries,
      min,
      max,
      worstScenarioId: max?.scenarioId ?? null,
      overCount,
      scenarioCount: entries.length,
      safe: entries.length > 0 && overCount === 0
    };
  });

  let worstOverall = null;
  for (const work of works) {
    if (!work.max) continue;
    if (!worstOverall || work.max.total > worstOverall.total) {
      worstOverall = {
        workId: work.id,
        workLabel: work.label,
        scenarioId: work.max.scenarioId,
        scenarioLabel: work.max.label,
        total: work.max.total
      };
    }
  }

  return {
    scenarios,
    works,
    summary: {
      scenarioCount: plan.scenarios.length,
      workCount: plan.works.length,
      safeWorks: works.filter(work => work.safe).length,
      unsafeWorks: works.filter(work => work.scenarioCount > 0 && !work.safe).map(work => work.id),
      worst: worstOverall
    }
  };
}
