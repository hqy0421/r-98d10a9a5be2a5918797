import { connectFloor } from './floor.js';
import { findObject, minuteValue, showObjectEditor, showRules } from './edit.js';
import { showReport } from './report.js';
import { showFieldTools } from './field.js';
import {
  renderScenarioEditor, showScenarioReport, withScenarioPoses,
  nominalPoses, scenarioCanvasRows
} from './scenarios.js';

const query = selector => document.querySelector(selector);
const status = query('#state');
const save = query('#save');
const reset = query('#reset');
const rebase = query('#rebase');
const settings = query('#settings');
const date = query('#clock-date');
const time = query('#clock-time');
const objects = query('#objects');
const rules = query('#rules');
const report = query('#report');
const riskSummary = query('#risk-summary');
const scenarioEditor = query('#scenario-editor');
const scenarioReportEl = query('#scenario-report');
const scenarioBar = query('#scenario-view-bar');
const addScenarioButton = query('#add-scenario');
const exitScenarioButton = query('#exit-scenario-view');

const SCENARIO_LIMIT = 12;

let snapshot;
let draft;
let selected;
let doseRows = [];
let scenarioReport = null;
let scenarioView = null;
let generation = 0;
let timer;
let conflict = false;
let busy = false;
let valid = false;
let dirty = false;

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle('error', error);
}

function controls() {
  save.disabled = !draft || !dirty || !valid || conflict || busy;
  reset.disabled = !draft || busy;
  rebase.hidden = !conflict;
  rebase.disabled = busy;
}

async function api(url, method = 'GET', body) {
  const response = await fetch(url, body ? {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : { method });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error);
    error.status = response.status;
    throw error;
  }
  return data;
}

function fail(error) {
  if (error.status === 409) conflict = true;
  setStatus(error.message, true);
  controls();
}

function objectId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

function paintFloor() {
  if (!draft) return;
  if (scenarioView && scenarioReport) {
    const rows = scenarioCanvasRows(scenarioReport, scenarioView.scenarioId, selected);
    draw(scenarioView.plan, rows, selected);
  } else {
    draw(draft, doseRows, selected);
  }
}

function handleSelection(id) {
  selected = id;
  renderObject();
  paintFloor();
}

const draw = connectFloor(query('#floor'), handleSelection, moved => {
  if (scenarioView) {
    // 组合检视模式是只读对照：不允许拖动名义对象，松手后重绘以消除拖动残影。
    paintFloor();
    return;
  }
  if (busy) {
    paintFloor();
    return;
  }
  change(plan => {
    const item = plan[moved.group].find(entry => entry.id === moved.id);
    if (!item) return false;
    if (moved.handle) item[moved.handle] = moved.point;
    else Object.assign(item, moved.point);
  });
}, { readOnly: () => !!scenarioView });

function inspectScenario(workId, scenarioId) {
  if (!draft || !scenarioReport) {
    setStatus('组合核对尚未完成，请稍候再查看光路。', true);
    return;
  }
  const scenario = draft.scenarios?.find(item => item.id === scenarioId);
  if (!scenario) {
    setStatus('该组合已被删除，请重新选择。', true);
    return;
  }
  selected = workId;
  scenarioView = { scenarioId, label: scenario.label, plan: withScenarioPoses(draft, scenario) };
  renderObject();
  paintFloor();
  scenarioBar.hidden = false;
  scenarioBar.querySelector('[data-scenario-label]').textContent = scenario.label;
  scenarioBar.querySelector('[data-work-label]').textContent =
    draft.works.find(work => work.id === workId)?.label ?? workId;
  scenarioBar.querySelector('[data-clock]').textContent = date.value + ' ' + time.value;
  query('#floor-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function viewScenarioOnCanvas(scenarioId) {
  const workId = draft?.works.some(work => work.id === selected) ? selected : draft?.works[0]?.id;
  if (!workId) {
    setStatus('请先在计划中加入展品，再查看组合光路。', true);
    return;
  }
  inspectScenario(workId, scenarioId);
}

function exitScenarioView() {
  scenarioView = null;
  scenarioBar.hidden = true;
  paintFloor();
}

exitScenarioButton.onclick = exitScenarioView;

// 试算刷新后，让进行中的检视跟随同一套组合的最新录入姿态与当前试灯时刻。
function syncScenarioView(clockLabel) {
  if (!scenarioView) return;
  const scenario = draft.scenarios?.find(item => item.id === scenarioView.scenarioId);
  if (!scenario) {
    exitScenarioView();
    return;
  }
  scenarioView.label = scenario.label;
  scenarioView.plan = withScenarioPoses(draft, scenario);
  scenarioBar.querySelector('[data-scenario-label]').textContent = scenario.label;
  if (clockLabel) scenarioBar.querySelector('[data-clock]').textContent = clockLabel;
}

const scenarioActions = {
  commit(index, next) {
    change(plan => {
      if (!plan.scenarios || index >= plan.scenarios.length) return false;
      plan.scenarios[index] = next;
    });
  },
  add() {
    change(plan => {
      if (!Array.isArray(plan.scenarios)) plan.scenarios = [];
      if (plan.scenarios.length >= SCENARIO_LIMIT) {
        setStatus('整组位置组合最多 ' + SCENARIO_LIMIT + ' 套。', true);
        return false;
      }
      plan.scenarios.push({
        id: objectId(),
        label: '可能组合 ' + (plan.scenarios.length + 1),
        poses: nominalPoses(plan)
      });
    });
  },
  remove(index) {
    change(plan => {
      const removed = plan.scenarios?.[index];
      if (!removed) return false;
      plan.scenarios.splice(index, 1);
      if (scenarioView?.scenarioId === removed.id) exitScenarioView();
    });
  },
  view(scenarioId) { viewScenarioOnCanvas(scenarioId); },
  inspect(workId, scenarioId) { inspectScenario(workId, scenarioId); },
  error(message) { setStatus(message, true); }
};

addScenarioButton.onclick = () => scenarioActions.add();

function change(mutate) {
  if (!draft || busy || mutate(draft) === false) return;
  dirty = true;
  renderDraft();
  enqueue();
}

function firstObject(plan) {
  return plan.works[0]?.id ?? plan.lamps[0]?.id ?? plan.screens[0]?.id;
}

function renderObject() {
  showObjectEditor(objects, query('#object-form'), draft, selected,
    (group, item) => change(plan => {
      const index = plan[group].findIndex(entry => entry.id === item.id);
      plan[group][index] = item;
    }),
    (group, id) => change(plan => {
      plan[group] = plan[group].filter(entry => entry.id !== id);
      if (group === 'lamps') plan.rules = plan.rules.filter(rule => rule.target !== id);
      selected = firstObject(plan);
    }));
}

function renderDraft() {
  query('#plan-title').textContent = draft.title;
  query('#revision').textContent = '版本 ' + snapshot.revision;
  settings.elements.start.value = draft.period.start;
  settings.elements.end.value = draft.period.end;
  settings.elements.ambient.value = draft.ambient;
  if (!Array.isArray(draft.scenarios)) draft.scenarios = [];
  renderObject();
  renderScenarioEditor(scenarioEditor, draft, scenarioActions);
  showRules(rules, draft,
    rule => change(plan => { plan.rules[plan.rules.findIndex(entry => entry.id === rule.id)] = rule; }),
    id => change(plan => { plan.rules = plan.rules.filter(rule => rule.id !== id); }));
}

function enqueue() {
  clearTimeout(timer);
  const sequence = ++generation;
  valid = false;
  doseRows = [];
  paintFloor();
  riskSummary.textContent = '等待计算';
  report.setAttribute('aria-busy', 'true');
  report.style.opacity = '.45';
  controls();
  const clock = { date: date.value, minute: minuteValue(time.value) };
  if (!clock.date || !Number.isFinite(clock.minute)) {
    report.setAttribute('aria-busy', 'false');
    report.replaceChildren();
    riskSummary.textContent = '无法更新';
    setStatus('请填写完整的试灯日期和时刻。', true);
    return;
  }
  setStatus('正在核对草稿…');
  timer = setTimeout(async () => {
    try {
      const result = await api('/api/preview', 'POST', {
        ...clock, revision: snapshot.revision, plan: draft
      });
      if (sequence !== generation) return;
      doseRows = result.rows;
      scenarioReport = result.scenarioReport ?? null;
      valid = true;
      showScenarioReport(scenarioReportEl, scenarioReport, scenarioActions);
      syncScenarioView(date.value + ' ' + time.value);
      paintFloor();
      showReport(report, riskSummary, draft, doseRows);
      setStatus(dirty ? '草稿已试算，尚未保存。' : '已按保存版核对。');
    } catch (error) {
      if (sequence !== generation) return;
      riskSummary.textContent = '无法更新';
      report.replaceChildren();
      fail(error);
    } finally {
      if (sequence === generation) {
        report.setAttribute('aria-busy', 'false');
        report.style.opacity = '';
        controls();
      }
    }
  }, 110);
}

function useSnapshot(value) {
  snapshot = value;
  draft = structuredClone(value.plan);
  if (!Array.isArray(draft.scenarios)) draft.scenarios = [];
  selected = findObject(draft, selected)?.item.id ?? firstObject(draft);
  dirty = false;
  conflict = false;
  scenarioView = null;
  scenarioReport = null;
  scenarioBar.hidden = true;
  if (!date.value || !time.value) {
    date.value = draft.period.start;
    time.value = '12:00';
  }
  renderDraft();
  enqueue();
}

settings.onsubmit = event => {
  event.preventDefault();
  change(plan => {
    plan.period = { start: settings.elements.start.value, end: settings.elements.end.value };
    plan.ambient = settings.elements.ambient.valueAsNumber;
  });
};
objects.onchange = () => handleSelection(objects.value);
date.onchange = time.onchange = () => { if (draft && !busy) enqueue(); };

query('#add-object').onclick = event => {
  const group = event.target.dataset.group;
  if (!group) return;
  change(plan => {
    if (plan[group].length >= 40) {
      setStatus('每类平面对象最多 40 项。', true);
      return false;
    }
    const id = objectId();
    const x = plan.room.width / 2;
    const y = plan.room.height / 2;
    const template = {
      lamps: { label: '新灯位', x, y, aim: 0, angle: 80, reach: 6, lux: 80 },
      works: { label: '新展品', x, y, limit: 2000, prior: 0 },
      screens: { label: '新遮光片', a: { x, y: y - .5 }, b: { x, y: y + .5 }, transmission: .3 }
    };
    plan[group].push({ id, ...template[group] });
    selected = id;
  });
};

query('#add-rule').onclick = () => change(plan => {
  const target = findObject(plan, selected)?.group === 'lamps' ? selected : 'ambient';
  const windows = plan.rules.filter(rule => rule.target === target);
  for (let day = 1; day <= 7; day++) {
    const weekday = day % 7;
    const occupied = windows.filter(rule => rule.days.includes(weekday))
      .sort((a, b) => a.start - b.start);
    let start = 0;
    for (const window of occupied) {
      if (window.start > start) break;
      start = Math.max(start, window.end);
    }
    if (start < 1440) {
      const end = occupied.find(window => window.start > start)?.start ?? 1440;
      plan.rules.push({
        id: objectId(), target, start, end: Math.min(start + 60, end), days: [weekday], level: 1
      });
      return;
    }
  }
  setStatus('此灯路一周的时段已排满。', true);
  return false;
});

reset.onclick = () => useSnapshot(snapshot);
rebase.onclick = async () => {
  busy = true;
  controls();
  try {
    snapshot = await api('/api/project');
    conflict = false;
    renderDraft();
    enqueue();
  } catch (error) {
    fail(error);
  } finally {
    busy = false;
    controls();
  }
};
save.onclick = async () => {
  busy = true;
  controls();
  try {
    useSnapshot(await api('/api/project', 'PUT', { revision: snapshot.revision, plan: draft }));
  } catch (error) {
    fail(error);
    if (error.status === 409) riskSummary.textContent = '保存版已变更，请重新对照';
  } finally {
    busy = false;
    controls();
  }
};

controls();
try {
  useSnapshot(await api('/api/project'));
} catch (error) {
  fail(error);
}

query('#field-tools').addEventListener('click',()=>{
  if (!draft) return;
  const selection={ version:snapshot.revision, plan:structuredClone(draft), dirty,
    clock:{date:date.value,minute:minuteValue(time.value)} };
  showFieldTools(query('#field-tools-dialog'),selection);
});
