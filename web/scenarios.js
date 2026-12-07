import { element } from './edit.js';

const EPSILON = 1e-7;
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function formatDose(value) {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : format.format(value);
}

/** 客户端版的组合叠加：只覆盖灯具 x/y/aim，返回新计划，不改草稿。 */
export function withScenarioPoses(plan, scenario) {
  const poses = scenario?.poses ?? {};
  return {
    ...plan,
    lamps: plan.lamps.map(lamp => {
      const pose = poses[lamp.id];
      return pose ? { ...lamp, x: pose.x, y: pose.y, aim: pose.aim } : { ...lamp };
    })
  };
}

export function nominalPoses(plan) {
  return Object.fromEntries(plan.lamps.map(lamp => [
    lamp.id, { x: lamp.x, y: lamp.y, aim: lamp.aim }
  ]));
}

/** 从组合报告中取出某套、某件作品的画布行（结构与 /api/preview 的 rows 兼容）。 */
export function scenarioCanvasRows(report, scenarioId, workId) {
  const scenario = report?.scenarios?.find(item => item.id === scenarioId);
  const work = scenario?.works?.find(item => item.id === workId);
  if (!work) return [];
  return [{
    id: work.id,
    reallocate: work.remaining < -EPSILON,
    current: { instant: work.instant ?? [], lux: work.lux ?? 0 }
  }];
}

function poseInput(card, lamp, key, value, room, scenarioLabel) {
  const input = element('input');
  input.type = 'number';
  input.step = 'any';
  input.required = true;
  input.value = value;
  input.dataset.lamp = lamp.id;
  input.dataset.key = key;
  if (key === 'x') { input.min = '0'; input.max = String(room.width); }
  if (key === 'y') { input.min = '0'; input.max = String(room.height); }
  if (key === 'aim') { input.min = '0'; input.max = '360'; }
  input.setAttribute('aria-label', scenarioLabel + ' · ' + lamp.label + ' · ' +
    (key === 'x' ? '横坐标 m' : key === 'y' ? '纵坐标 m' : '朝向 °'));
  return input;
}

function readPoseForm(card, plan) {
  const poses = {};
  for (const lamp of plan.lamps) {
    const read = key => {
      const input = card.querySelector('input[data-lamp="' + cssEscape(lamp.id) + '"][data-key="' + key + '"]');
      return input ? input.valueAsNumber : NaN;
    };
    poses[lamp.id] = { x: read('x'), y: read('y'), aim: read('aim') };
  }
  return poses;
}

function cssEscape(value) {
  return String(value).replace(/[^a-z0-9_-]/gi, '\\$&');
}

export function renderScenarioEditor(root, plan, actions) {
  root.replaceChildren();
  if (!Array.isArray(plan.scenarios) || !plan.scenarios.length) {
    root.append(element('p',
      '还没有组合。点「＋录入一套组合」，把现场实际可能同时出现的整组灯位与朝向逐套录入；'
      + '系统只在每套完整组合内部计算，不会把两盏灯各自的最坏位置拼成一个现实中不存在的组合。',
      'empty scenario-empty'));
    return;
  }

  plan.scenarios.forEach((scenario, index) => {
    const card = element('section', undefined, 'scenario-card');
    card.dataset.scenario = scenario.id;

    const head = element('div', undefined, 'scenario-head');
    const nameLabel = element('label', '组合名称');
    const nameInput = element('input');
    nameInput.type = 'text';
    nameInput.maxLength = 60;
    nameInput.required = true;
    nameInput.value = scenario.label;
    nameInput.setAttribute('aria-label', '第 ' + (index + 1) + ' 套组合名称');
    nameLabel.append(nameInput);
    head.append(nameLabel);

    const view = element('button', '在画布查看这套', 'scenario-view-btn');
    view.type = 'button';
    view.onclick = () => actions.view(scenario.id);
    const remove = element('button', '删除这套');
    remove.type = 'button';
    remove.classList.add('scenario-remove');
    remove.onclick = () => actions.remove(index);
    head.append(view, remove);
    card.append(head);

    const form = element('form', undefined, 'scenario-form');

    const wrap = element('div', undefined, 'field-overflow scenario-pose-wrap');
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const title of ['灯具', '横坐标 x（m）', '纵坐标 y（m）', '朝向（°，向右为 0° 顺时针）']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = title;
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    for (const lamp of plan.lamps) {
      const pose = scenario.poses?.[lamp.id] ?? lamp;
      const row = document.createElement('tr');
      const nameCell = document.createElement('td');
      nameCell.textContent = lamp.label;
      nameCell.classList.add('scenario-lamp-name');
      row.append(nameCell);
      for (const key of ['x', 'y', 'aim']) {
        const cell = document.createElement('td');
        cell.append(poseInput(card, lamp, key, pose[key], plan.room, scenario.label));
        row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    wrap.append(table);
    form.append(wrap);

    const nudge = element('div', undefined, 'scenario-nudge');
    nudge.append(element('span', '按档整体微调：'));
    const nudgeInputs = {};
    for (const [key, text, step] of [['dx', 'Δx（m）', '.05'], ['dy', 'Δy（m）', '.05'], ['da', 'Δ朝向（°）', '1']]) {
      const label = element('label', text);
      const input = element('input');
      input.type = 'number';
      input.step = step;
      input.value = '0';
      input.setAttribute('aria-label', text + '，应用到本套全部灯具');
      label.append(input);
      nudge.append(label);
      nudgeInputs[key] = input;
    }
    const nudgeButton = element('button', '应用整体偏移', '');
    nudgeButton.type = 'button';
    nudgeButton.onclick = () => {
      const dx = nudgeInputs.dx.valueAsNumber || 0;
      const dy = nudgeInputs.dy.valueAsNumber || 0;
      const da = nudgeInputs.da.valueAsNumber || 0;
      const nextPoses = readPoseForm(card, plan);
      for (const lamp of plan.lamps) {
        const pose = nextPoses[lamp.id];
        pose.x = Math.min(plan.room.width, Math.max(0, pose.x + dx));
        pose.y = Math.min(plan.room.height, Math.max(0, pose.y + dy));
        pose.aim = ((pose.aim + da) % 360 + 360) % 360;
      }
      actions.commit(index, { id: scenario.id, label: nameInput.value.trim() || scenario.label, poses: nextPoses });
    };
    nudge.append(nudgeButton);
    form.append(nudge);

    const actionsRow = element('div', undefined, 'row-buttons scenario-actions');
    const apply = element('button', '应用这套组合', 'primary');
    apply.type = 'submit';
    const reset = element('button', '恢复名义灯位');
    reset.type = 'button';
    reset.onclick = () => {
      for (const lamp of plan.lamps) {
        for (const key of ['x', 'y', 'aim']) {
          const input = card.querySelector('input[data-lamp="' + cssEscape(lamp.id) + '"][data-key="' + key + '"]');
          if (input) input.value = lamp[key];
        }
      }
    };
    actionsRow.append(apply, reset);
    form.append(actionsRow);

    form.onsubmit = event => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const poses = readPoseForm(card, plan);
      if (Object.values(poses).some(pose => ![pose.x, pose.y, pose.aim].every(Number.isFinite))) {
        actions.error('请完整填写每套组合中每盏灯的位置与朝向。');
        return;
      }
      actions.commit(index, {
        id: scenario.id,
        label: nameInput.value.trim() || scenario.label,
        poses
      });
    };

    card.append(form);
    root.append(card);
  });
}

function doseCell(work, entry, actions) {
  const cell = document.createElement('td');
  const button = element('button', undefined, 'dose-cell');
  button.type = 'button';
  button.classList.toggle('over', entry.over);
  button.classList.toggle('is-max', work.max && work.max.scenarioId === entry.scenarioId);
  button.setAttribute('aria-label', '查看「' + work.label + '」在组合「' + entry.scenarioLabel + '」下的实际灯位与光路');
  const value = element('span', formatDose(entry.total));
  const remaining = element('small', '剩余 ' + formatDose(entry.remaining));
  button.append(value, remaining);
  button.onclick = () => actions.inspect(work.id, entry.scenarioId);
  cell.append(button);
  return cell;
}

export function showScenarioReport(container, report, actions) {
  container.replaceChildren();
  if (!report || !report.summary || !report.summary.scenarioCount) {
    container.append(element('p', '录入至少一套组合并应用后，这里会逐件比较各套完整展期的最低和最高剂量。', 'empty'));
    return;
  }

  const { summary } = report;
  const allSafe = summary.unsafeWorks.length === 0;
  const summaryBar = element('div', 'scenario-summary');
  const verdict = element('span',
    allSafe ? '全部 ' + summary.scenarioCount + ' 套组合 · 所有作品均不超额'
      : summary.unsafeWorks.length + ' 件作品在部分组合下超额',
    'scenario-verdict ' + (allSafe ? 'safe' : 'over'));
  summaryBar.append(verdict, element('span', '共 ' + summary.scenarioCount + ' 套整组组合 · ' + summary.workCount + ' 件作品'));

  if (summary.worst) {
    const worst = summary.worst;
    const line = element('p', '真正产生最高值的是「' + worst.workLabel + '」的「' + worst.scenarioLabel
      + '」这套完整组合，全程累计 ' + formatDose(worst.total) + ' lx·h。');
    const inspectWorst = element('button', '查看该最坏组合的灯位与光路', 'primary');
    inspectWorst.type = 'button';
    inspectWorst.onclick = () => actions.inspect(worst.workId, worst.scenarioId);
    line.append(inspectWorst);
    summaryBar.append(line);
  }
  container.append(summaryBar);

  const wrap = element('div', undefined, 'field-overflow scenario-table-wrap');
  const table = document.createElement('table');
  const headRow = document.createElement('tr');
  const columns = [
    '展品', '额度（lx·h）', '名义累计（lx·h）',
    ...report.scenarios.map(scenario => '组合：' + scenario.label),
    '最低剂量', '最高剂量 / 产生套', '安全判定', '最坏组合查看'
  ];
  for (const title of columns) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  const thead = document.createElement('thead');
  thead.append(headRow);
  const tbody = document.createElement('tbody');

  for (const work of report.works) {
    const row = document.createElement('tr');
    if (work.safe) row.classList.add('row-safe'); else row.classList.add('row-over');

    const nameCell = document.createElement('th');
    nameCell.scope = 'row';
    nameCell.textContent = work.label;
    row.append(nameCell);
    row.append(element('td', formatDose(work.limit)));

    const nominalCell = element('td');
    nominalCell.classList.toggle('over', work.nominal.remaining < -EPSILON);
    nominalCell.append(element('span', formatDose(work.nominal.total)),
      element('small', '剩余 ' + formatDose(work.nominal.remaining)));
    row.append(nominalCell);

    for (const entry of work.entries) row.append(doseCell(work, entry, actions));

    const minCell = element('td', undefined, 'extreme-cell min-cell');
    minCell.append(element('strong', formatDose(work.min?.total)),
      element('small', work.min ? work.min.label : '—'));
    row.append(minCell);

    const maxCell = element('td', undefined, 'extreme-cell max-cell');
    maxCell.append(element('strong', '▲ ' + formatDose(work.max?.total)),
      element('small', work.max ? work.max.label : '—'));
    row.append(maxCell);

    const verdictCell = element('td');
    const pill = element('span',
      work.safe ? '安全' : work.overCount + '/' + work.scenarioCount + ' 套超额',
      'status-pill ' + (work.safe ? 'safe-pill' : 'over'));
    verdictCell.append(pill);
    row.append(verdictCell);

    const actionCell = element('td');
    const inspect = element('button', '查看最坏组合', 'scenario-inspect-btn');
    inspect.type = 'button';
    inspect.setAttribute('aria-label', '查看「' + work.label + '」真正最高组合「' + (work.max?.label ?? '') + '」在试灯时刻的灯位与光路');
    inspect.onclick = () => actions.inspect(work.id, work.worstScenarioId);
    actionCell.append(inspect);
    row.append(actionCell);

    tbody.append(row);
  }
  table.append(thead, tbody);
  wrap.append(table);
  container.append(wrap);

  container.append(element('p',
    '口径：每套组合按完整展期（含展品既往用量、全部灯路时段与遮光片透射）独立计算；'
    + '最低/最高只在录入的整组组合之间比较，最高值标注到具体那一套；'
    + '只有某件作品的全部组合都不超额时才标「安全」。点击任一剂量格或「查看最坏组合」，'
    + '可在上方画布按当前试灯日期与时刻查看该套的实际灯位和光路；名义计划的保存不受影响。',
    'scenario-note'));
}
