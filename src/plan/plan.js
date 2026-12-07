import { AMBIENT, normalizeRules, programDates } from '../calendar/week.js';

function number(value, low, high, name) {
  if (!Number.isFinite(value) || value < low || value > high) {
    throw new RangeError(name + '须在 ' + low + ' 至 ' + high + ' 之间');
  }
  return value;
}

function label(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 60) {
    throw new RangeError(name + '须为 1–60 个字符');
  }
  return value.trim();
}

export const SCENARIO_LIMIT = 12;

function normalizeScenarios(plan, ids, width, height, lampIds) {
  if (plan.scenarios === undefined || plan.scenarios === null) return [];
  const list = plan.scenarios;
  if (!Array.isArray(list) || list.length > SCENARIO_LIMIT) {
    throw new RangeError('整组位置组合最多 ' + SCENARIO_LIMIT + ' 套');
  }
  const scenarioIds = new Set();
  return list.map(item => {
    if (!item || typeof item.id !== 'string' || !/^[a-z0-9-]{1,30}$/.test(item.id)
        || ids.has(item.id) || scenarioIds.has(item.id)) {
      throw new RangeError('组合方案编号不合法或重复');
    }
    scenarioIds.add(item.id);
    ids.add(item.id);
    const scenario = { id: item.id, label: label(item.label, '组合方案名称'), poses: {} };
    if (item.poses !== undefined && item.poses !== null) {
      if (typeof item.poses !== 'object' || Array.isArray(item.poses)) {
        throw new RangeError('组合方案的灯位表无效');
      }
      for (const [lampId, pose] of Object.entries(item.poses)) {
        if (!lampIds.has(lampId)) throw new RangeError('组合方案引用了不存在的灯具');
        if (!pose || typeof pose !== 'object') throw new RangeError('组合方案灯位无效');
        scenario.poses[lampId] = {
          x: number(pose.x, 0, width, '组合灯位横坐标'),
          y: number(pose.y, 0, height, '组合灯位纵坐标'),
          aim: number(pose.aim, 0, 360, '组合灯朝向') % 360
        };
      }
    }
    return scenario;
  });
}

function entityList(list, category, ids, parse) {
  if (!Array.isArray(list) || list.length > 40) {
    throw new RangeError('每类平面对象最多 40 项');
  }
  return list.map(item => {
    if (!item || typeof item.id !== 'string' || !/^[a-z0-9-]{1,30}$/.test(item.id) || ids.has(item.id)) {
      throw new RangeError('平面对象编号不合法或重复');
    }
    ids.add(item.id);
    return { id: item.id, label: label(item.label, category + '名称'), ...parse(item) };
  });
}

export function normalizePlan(plan) {
  const width = number(plan?.room?.width, 3, 60, '展厅宽度');
  const height = number(plan.room.height, 3, 60, '展厅高度');
  const point = value => ({
    x: number(value?.x, 0, width, '横坐标'),
    y: number(value?.y, 0, height, '纵坐标')
  });
  programDates(plan.period);
  const ids = new Set([AMBIENT]);
  const lamps = entityList(plan.lamps, '灯具', ids, item => ({
    ...point(item),
    aim: number(item.aim, 0, 360, '灯具朝向') % 360,
    angle: number(item.angle, 5, 180, '灯束宽角'),
    reach: number(item.reach, 0.1, 100, '照射距离'),
    lux: number(item.lux, 0, 10000, '满亮源端照度')
  }));
  const works = entityList(plan.works, '展品', ids, item => ({
    ...point(item),
    limit: number(item.limit, 0, 100000000, '曝光额度'),
    prior: number(item.prior, 0, 100000000, '已用额度')
  }));
  const screens = entityList(plan.screens, '遮光片', ids, item => {
    const a = point(item.a);
    const b = point(item.b);
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.05) {
      throw new RangeError('遮光片长度至少 0.05 米');
    }
    return { a, b, transmission: number(item.transmission, 0, 1, '透射率') };
  });
  const targets = new Set([AMBIENT, ...lamps.map(item => item.id)]);
  const rules = normalizeRules(plan.rules, targets);
  const scenarios = normalizeScenarios(plan, ids, width, height, new Set(lamps.map(item => item.id)));
  return {
    title: label(plan.title, '计划名'),
    room: { width, height },
    period: { start: plan.period.start, end: plan.period.end },
    ambient: number(plan.ambient, 0, 10000, '环境光满亮照度'),
    lamps, works, screens,
    rules,
    scenarios
  };
}
