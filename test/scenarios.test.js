import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { normalizePlan, SCENARIO_LIMIT } from '../src/plan/plan.js';
import { buildScenarioReport, applyScenarioPoses } from '../src/review/scenarios.js';
import { createProjectServer } from '../src/server.js';
import { withScenarioPoses, scenarioCanvasRows, nominalPoses } from '../web/scenarios.js';

const seed = JSON.parse(await readFile(new URL('../fixtures/river-room.json', import.meta.url), 'utf8'));
const clock = { date: '2026-12-07', minute: 720 };
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-6, value + ' ≠ ' + expected);

function planWith(scenarios) {
  return normalizePlan({ ...structuredClone(seed), scenarios });
}

test('fixture ships three coherent whole-group sets and normalization keeps full poses', () => {
  const plan = normalizePlan(seed);
  assert.equal(plan.scenarios.length, 3);
  const first = plan.scenarios[0];
  assert.deepEqual(first.poses['wash-east'], { x: 4.5, y: 3, aim: 0 });
  assert.deepEqual(first.poses['wash-south'], { x: 7, y: 7, aim: 270 });
  // 缺少 scenarios 字段的旧计划按空组合处理，名义计划不受影响。
  const legacy = structuredClone(seed);
  delete legacy.scenarios;
  assert.deepEqual(normalizePlan(legacy).scenarios, []);
});

test('scenario validation rejects bad ids, duplicates, unknown lamps and out-of-range poses', () => {
  const base = structuredClone(seed).scenarios;
  assert.throws(() => planWith([{ id: 'Bad Id', label: 'x', poses: {} }]), /编号/);
  assert.throws(() => planWith([base[0], base[0]]), /编号/);
  assert.throws(() => planWith([{ id: 'wash-east', label: '与灯具同号', poses: {} }]), /编号/);
  assert.throws(() => planWith([{ id: 's1', label: '引用不存在的灯', poses: { 'nope': { x: 1, y: 1, aim: 0 } } }]),
    /不存在的灯具/);
  assert.throws(() => planWith([{ id: 's1', label: 'x', poses: { 'wash-east': { x: 99, y: 3, aim: 0 } } }]),
    /横坐标/);
  assert.throws(() => planWith([{ id: 's1', label: 'x', poses: { 'wash-east': { x: 2, y: 3, aim: 400 } } }]),
    /朝向/);
  const tooMany = Array.from({ length: SCENARIO_LIMIT + 1 }, (_, i) => ({
    id: 's' + i, label: '套' + i, poses: {}
  }));
  assert.throws(() => planWith(tooMany), /最多/);
  // aim=360 合法并归一为 0；缺少某盏灯的 pose 时回退名义灯位。
  const plan = planWith([{ id: 's-edge', label: '边界', poses: { 'wash-east': { x: 0, y: 0, aim: 360 } } }]);
  assert.equal(plan.scenarios[0].poses['wash-east'].aim, 0);
  const applied = applyScenarioPoses(plan, plan.scenarios[0]);
  assert.deepEqual(applied.lamps[0], { ...plan.lamps[0], x: 0, y: 0, aim: 0 });
  assert.deepEqual(applied.lamps[1], plan.lamps[1]);
  // 叠加不修改原计划的灯对象。
  assert.equal(plan.lamps[0].x, 2);
});

test('report compares every full-period set per work and names the real highest set', () => {
  const plan = normalizePlan(seed);
  const report = buildScenarioReport(plan, clock);
  assert.equal(report.summary.scenarioCount, 3);

  const paper = report.works.find(work => work.id === 'paper');
  assert.equal(paper.scenarioCount, 3);
  assert.equal(paper.safe, false);
  assert.equal(paper.overCount, 1);
  const byId = Object.fromEntries(paper.entries.map(entry => [entry.scenarioId, entry]));
  near(byId['scn-west-past-screen'].total, 3133.844718719117);
  assert.ok(byId['scn-west-past-screen'].over);
  near(byId['scn-south-near-paper'].total, 1460);
  near(byId['scn-common-notch'].total, 1301.4506889053143);

  near(paper.min.total, 1301.4506889053143);
  assert.equal(paper.min.scenarioId, 'scn-common-notch');
  near(paper.max.total, 3133.844718719117);
  assert.equal(paper.max.scenarioId, 'scn-west-past-screen');
  assert.equal(paper.worstScenarioId, 'scn-west-past-screen');

  // 两盏灯各自最坏位置拼接出的 3290 并不存在于任何录入套中，报告不得采用它。
  assert.ok(!paper.entries.some(entry => Math.abs(entry.total - 3290) < 1));
  assert.equal(report.summary.worst.workId, 'paper');
  assert.equal(report.summary.worst.scenarioId, 'scn-west-past-screen');
  near(report.summary.worst.total, 3133.844718719117);
  assert.deepEqual(report.summary.unsafeWorks, ['paper']);
  assert.equal(report.summary.safeWorks, 2);

  // 不带试灯时刻时仍给出完整展期比较，只是没有即时光路。
  const withoutClock = buildScenarioReport(plan);
  const paper2 = withoutClock.works.find(work => work.id === 'paper');
  assert.equal(paper2.max.scenarioId, 'scn-west-past-screen');
  assert.deepEqual(withoutClock.scenarios[0].works.find(w => w.id === 'paper').instant, []);
});

test('all-coherent-mild sets make every work safe; empty set list is not judged safe', () => {
  const mild = [{
    id: 'only-mild', label: '常规偏档',
    poses: {
      'wash-east': { x: 2, y: 3.4, aim: 0 },
      'wash-south': { x: 7, y: 7, aim: 262 }
    }
  }];
  const report = buildScenarioReport(planWith(mild), clock);
  assert.deepEqual(report.summary.unsafeWorks, []);
  assert.equal(report.summary.safeWorks, 3);
  for (const work of report.works) assert.equal(work.safe, true, work.id);

  const empty = buildScenarioReport(planWith([]), clock);
  assert.equal(empty.summary.scenarioCount, 0);
  assert.equal(empty.summary.worst, null);
  assert.ok(empty.works.every(work => work.safe === false && work.worstScenarioId === null));
});

test('scenario instant paths at the clock use the shifted lamp poses and schedule levels', () => {
  const report = buildScenarioReport(normalizePlan(seed), clock);
  const scenarioA = report.scenarios.find(item => item.id === 'scn-west-past-screen');
  const paper = scenarioA.works.find(work => work.id === 'paper');
  const east = paper.instant.find(path => path.id === 'wash-east');
  // 灯移到 (4.5,3) 后距手稿 1.5m，且 x=4 遮光片不再位于光路：rawLux=85、无透射衰减。
  near(east.fullLux, 85);
  near(east.lux, 85);
  assert.deepEqual(east.screens, []);
  const south = paper.instant.find(path => path.id === 'wash-south');
  near(south.lux, (70 - 10 * Math.sqrt(17)) * 0.5);
  near(paper.lux, 8 + 85 + (70 - 10 * Math.sqrt(17)) * 0.5);

  // 前端画布取数行与 floor.js 需要的 current.instant 结构兼容。
  const rows = scenarioCanvasRows(report, 'scn-west-past-screen', 'paper');
  assert.equal(rows[0].id, 'paper');
  assert.equal(rows[0].reallocate, true);
  assert.equal(rows[0].current.instant.length, 3);
  assert.deepEqual(withScenarioPoses(normalizePlan(seed), normalizePlan(seed).scenarios[0]).lamps[0],
    { id: 'wash-east', label: '西墙洗墙灯', x: 4.5, y: 3, aim: 0, angle: 100, reach: 10, lux: 100 });
  const poses = nominalPoses(normalizePlan(seed));
  assert.deepEqual(poses['wash-south'], { x: 7, y: 7, aim: 270 });
});

async function startServer(file) {
  const server = await createProjectServer(file);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  return {
    url: root,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    async api(route, method = 'GET', body) {
      const response = await fetch(root + '/api/' + route, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      return { code: response.status, data: await response.json() };
    }
  };
}

test('HTTP preview and dedicated scenario endpoint report sets; scenarios persist with the nominal save', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lightdose-scenarios-'));
  const file = join(dir, 'project.json');
  let service;
  try {
    service = await startServer(file);
    const project = (await service.api('project')).data;
    assert.equal(project.revision, 0);
    assert.equal(project.plan.scenarios.length, 3);

    const preview = await service.api('preview', 'POST', {
      revision: 0, date: '2026-12-07', minute: 720, plan: project.plan
    });
    assert.equal(preview.code, 200);
    assert.equal(preview.data.scenarioReport.summary.worst.scenarioId, 'scn-west-past-screen');
    // 名义核对行仍是名义计划的 1303.84，组合分析不改变既有曝光核对。
    const paperRow = preview.data.rows.find(row => row.id === 'paper');
    near(paperRow.current.total, 1303.844718719117);

    const only = await service.api('scenarios/preview', 'POST', {
      revision: 0, date: '2026-12-07', minute: 720, plan: project.plan
    });
    assert.equal(only.code, 200);
    assert.equal(only.data.scenarioReport.summary.scenarioCount, 3);
    assert.equal(only.data.rows, undefined);

    // 顶层 scenarios 可覆盖计划内组合，供独立评估接口使用。
    const mildBody = {
      revision: 0, date: '2026-12-07', minute: 720,
      plan: { ...project.plan, scenarios: [] },
      scenarios: [{
        id: 'top-mild', label: '顶层传入的单套',
        poses: { 'wash-east': { x: 2, y: 3.4, aim: 0 }, 'wash-south': { x: 7, y: 7, aim: 262 } }
      }]
    };
    const overridden = await service.api('scenarios/preview', 'POST', mildBody);
    assert.equal(overridden.code, 200);
    assert.equal(overridden.data.scenarioReport.summary.scenarioCount, 1);
    assert.deepEqual(overridden.data.scenarioReport.summary.unsafeWorks, []);

    const bad = await service.api('preview', 'POST', {
      revision: 0, date: '2026-12-07', minute: 720,
      plan: { ...project.plan, scenarios: [{ id: 'bad', label: '坏套', poses: { ghost: { x: 1, y: 1, aim: 0 } } }] }
    });
    assert.equal(bad.code, 400);

    // 名义计划照常通过 PUT 保存，组合随计划文档一起往返。
    const saved = structuredClone(project);
    saved.plan.scenarios.push({
      id: 'scn-user-added', label: '现场补录的第四套',
      poses: { 'wash-east': { x: 2.2, y: 3, aim: 0 }, 'wash-south': { x: 7, y: 7, aim: 270 } }
    });
    const put = await service.api('project', 'PUT', saved);
    assert.equal(put.code, 200);
    assert.equal(put.data.revision, 1);
    assert.equal(put.data.plan.scenarios.length, 4);
    await service.close();
    service = null;

    service = await startServer(file);
    const reopened = (await service.api('project')).data;
    assert.equal(reopened.revision, 1);
    assert.equal(reopened.plan.scenarios.length, 4);
    assert.equal(reopened.plan.scenarios.at(-1).id, 'scn-user-added');
  } finally {
    if (service) await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});
