// Keep the original specialty storage namespace for learners upgrading the app.
const practiceSets = new Map([
  ['property-insurance', {name:'특종', key:'adjuster:specialty:v1:'}],
  ['marine', {name:'해상보험', key:'adjuster:marine:v1:'}]
]);
for (const [id, set] of practiceSets) {
  set.ox = bank.questions.filter(q => q.subject === id && q.kind === 'ox');
  set.written = bank.questions.filter(q => q.subject === id && q.kind === 'written');
  set.categories = ['기출','기출 변형','예상'].filter(c => set.written.some(q => q.category === c));
  set.byId = new Map([...set.ox, ...set.written].map(q => [q.id, q]));
  set.unsaved = new Map();
}

const practiceRoom = (() => {
  let items, mode, list, current, position, draftBaseline = '', pending = 0;
  const field = id => byId(id);
  const topic = field('topic'), category = field('category'), status = field('status');
  const draft = field('draft'), paper = field('on-paper'), jump = field('jump');
  const active = () => items && !field('specialty').hidden;
  const warn = () => { field('save-warning').hidden = false; };
  const storageLock = 'adjuster:study-records:v1';

  // Web Locks serialize changes from updated tabs, including backup/restore. On
  // browsers without Web Locks (including some file:// viewers), read/patch the
  // latest storage synchronously and advise using a single tab.
  function locked(action) {
    if (!navigator.locks?.request) return Promise.resolve().then(action);
    let started = false;
    return navigator.locks.request(storageLock, () => {
      started = true;
      return action();
    }).catch(error => {
      if (started) throw error;
      field('single-tab-note').hidden = false;
      return action();
    });
  }
  if (!navigator.locks?.request) field('single-tab-note').hidden = false;

  function readRaw(set, id) { return JSON.parse(localStorage.getItem(set.key + id)); }
  function read(set, id) {
    if (set.unsaved.has(id)) return set.unsaved.get(id);
    try { return readRaw(set,id); }
    catch { warn(); return null; }
  }
  function write(set, id, value) {
    try {
      localStorage.setItem(set.key + id, JSON.stringify(value));
      set.unsaved.delete(id);
    } catch {
      set.unsaved.set(id,value);
      warn();
    }
  }
  function normalize(q,data) {
    const checked = Array.isArray(data?.checked) ? data.checked : [];
    const revisionChanged = q.keywordRevision !== undefined && data?.keywordRevision !== q.keywordRevision;
    const value = {
      choice: ['O','X'].includes(data?.choice) ? data.choice : '',
      draft: typeof data?.draft === 'string' ? data.draft : '',
      paper: data?.paper === true, submitted: data?.submitted === true,
      checked: [...new Set(checked.filter(i => Number.isInteger(i) && i >= 0 && i < (q.keywords?.length || 0) &&
        (!revisionChanged || !(q.recheckKeywordIndices || []).includes(i))))],
      flag: data?.flag === true
    };
    if (q.keywordRevision !== undefined) value.keywordRevision = q.keywordRevision;
    return value;
  }
  function record(q) { return normalize(q,read(items,q.id)); }
  const done = q => q.kind === 'ox' ? Boolean(record(q).choice) : record(q).submitted;

  // Capture the subject and question at the moment of the action, then apply
  // only the edited field(s) to the latest record, never a cached full record.
  function mutate(change,after) {
    const set = items, q = current;
    if (!q) return;
    pending++;
    locked(() => {
      let data, corrupt = false;
      if (set.unsaved.has(q.id)) { data = set.unsaved.get(q.id);
        try { readRaw(set,q.id); } catch(error) { corrupt = error instanceof SyntaxError; }
      }
      else {
        try { data = readRaw(set,q.id); }
        catch(error) { warn(); corrupt = error instanceof SyntaxError; }
      }
      const latest = normalize(q,data);
      const result = change(latest);
      if (result !== false) {
        if (corrupt) set.unsaved.set(q.id,latest);
        else write(set,q.id,latest);
      }
      return latest;
    }).then(latest => {
      pending--;
      if (active() && items === set && current === q) {
        if (after) after(latest);
        refresh();
      } else if (active()) progress();
    }, () => { pending--; warn(); }).catch(warn);
  }
  window.addEventListener('beforeunload',event => {
    if (pending) { event.preventDefault(); event.returnValue = ''; }
  });
  window.addEventListener('storage',event => {
    if (active() && !pending && (event.key === null || event.key.startsWith(items.key)) &&
        !event.key?.startsWith(items.key + 'position-')) refresh();
  });

  // Render the source as text, including pipe tables with blank lines between rows.
  function markdown(target, source) {
    target.replaceChildren();
    const lists = [];
    const lines = source.split('\n').filter(line => line.trim());
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('|') && /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(lines[i+1])) {
        lists.length = 0;
        const table = document.createElement('table');
        const head = table.createTHead().insertRow();
        const cells = row => row.slice(1,-1).split('|').map(cell => cell.trim());
        for (const label of cells(line)) {
          const th = textElement('th', label);
          th.scope = 'col';
          head.append(th);
        }
        const body = table.createTBody();
        i++;
        while (lines[i+1]?.startsWith('|')) {
          const row = body.insertRow();
          for (const value of cells(lines[++i])) row.insertCell().textContent = value;
        }
        target.append(table);
        continue;
      }
      const bullet = line.match(/^( *)- (.*)$/);
      let node;
      if (bullet) {
        const level = Math.min(bullet[1].length / 2, lists.length);
        lists.length = Math.min(lists.length, level + 1);
        if (!lists[level]) {
          const parent = level ? lists[level - 1].lastElementChild : target;
          const ul = document.createElement('ul');
          parent.append(ul);
          lists.push(ul);
        }
        node = document.createElement('li');
        lists[level].append(node);
      } else {
        lists.length = 0;
        node = document.createElement('p');
        target.append(node);
      }
      const parts = (bullet ? bullet[2] : line).split('**');
      parts.forEach((text,i) => node.append(i % 2 ? textElement('strong',text) : text));
    }
  }

  function progress() {
    const answered = items.ox.filter(done);
    const correct = answered.filter(q => q.answer === record(q).choice).length;
    const counts = {ox:answered.length, written:items.written.filter(done).length};
    for (const type of ['ox','written']) {
      const total = items[type].length;
      field(type + '-count').textContent = counts[type] + ' / ' + total;
      const meter = field(type + '-progress');
      meter.max = total;
      meter.value = counts[type];
    }
    field('ox-score').textContent = '정답 ' + correct + '개 · 오답 ' + (answered.length - correct) + '개';
    field('compact-progress').textContent = mode === 'ox'
      ? '풀이 ' + answered.length + ' · 정답 ' + correct
      : '답안 작성 ' + counts.written + '개';
  }

  function options(select, choices) {
    select.replaceChildren(...choices.map(([value,label]) => new Option(label,value)));
  }

  function open(collection, type) {
    items = collection;
    field('record-title').textContent = collection.name + ' 학습 기록';
    mode = type;
    const written = type === 'written';
    const saved = read(items,'position-' + type);
    const topics = [...new Set(items[type].map(q => q.topic))];
    options(topic, [['','전체 주제'],...topics.map(t => [t,t])]);
    const categories = collection.categories;
    options(category, [['','전체 구분'], ...categories.map(c => [c,c + ' (' + items.written.filter(q => q.category === c).length + ')'])]);
    category.hidden = !written;
    const filters = [['','전체 문항'],['new','미풀이'],['flag','복습 표시']];
    if (!written) filters.push(['wrong','오답만']);
    options(status, filters);
    if (topics.includes(saved?.topic)) topic.value = saved.topic;
    if (written && categories.includes(saved?.category)) category.value = saved.category;
    filter(saved?.id);
    progress();
  }

  // Keep a stable list while answering, so a newly graded item stays on screen.
  function filter(restoreId) {
    list = items[mode].filter(q =>
      (!topic.value || q.topic === topic.value) &&
      (!category.value || q.category === category.value) &&
      (!status.value || (status.value === 'new' && !done(q)) ||
        (status.value === 'flag' && record(q).flag) ||
        (status.value === 'wrong' && done(q) && record(q).choice !== q.answer)));
    field('no-match').hidden = list.length > 0;
    field('exercise').hidden = !list.length;
    if (!list.length) { current = null; return; }
    options(jump, list.map((q,i) => [q.id, (i+1) + '. ' + q.id + ' · ' + q.topic.slice(2)]));
    show(Math.max(0, list.findIndex(q => q.id === restoreId)));
  }
  for (const select of [topic, category, status]) select.onchange = () => filter();
  field('reset-filters').onclick = () => {
    topic.value = category.value = status.value = '';
    filter();
  };

  function show(index, scroll = false) {
    position = index;
    current = list[index];
    const q = current, a = record(q);
    write(items,'position-' + mode, {id:q.id, topic:topic.value, category:category.value});
    field('question-id').textContent = q.id;
    field('question-info').textContent = [q.topic,q.category,q.points].filter(Boolean).join(' · ');
    field('flag').setAttribute('aria-pressed',String(a.flag));
    markdown(field('stem'), q.stem);
    field('choices').hidden = mode !== 'ox';
    field('writing').hidden = mode !== 'written';
    draft.value = draftBaseline = a.draft;
    paper.checked = a.paper;
    field('position').textContent = (index+1) + ' / ' + list.length;
    jump.value = q.id;
    field('prev').disabled = index === 0;
    field('next').disabled = index === list.length - 1;
    feedback();
    if (scroll) {
      field('stem').focus({preventScroll:true});
      field('stem').scrollIntoView?.({block:'start'});
    }
  }

  function checklist(q,a) {
    field('keywords').replaceChildren(...q.keywords.map((word,i) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = a.checked.includes(i);
      box.onchange = () => {
        const checked = box.checked;
        mutate(latest => {
          latest.checked = checked ? [...new Set([...latest.checked,i])] : latest.checked.filter(n => n !== i);
        });
      };
      label.append(box, textElement('span', word));
      return label;
    }));
    field('keyword-count').textContent = a.checked.length + ' / ' + q.keywords.length;
  }
  // Do not overwrite a focused draft, or an input whose save is queued.
  function refresh() {
    if (!active()) return;
    if (current) {
      const a = record(current);
      field('flag').setAttribute('aria-pressed',String(a.flag));
      if (!pending && document.activeElement !== draft) draft.value = draftBaseline = a.draft;
      paper.checked = a.paper;
      feedback();
    }
    progress();
  }
  function canSubmit() { return Boolean(draft.value.trim() || paper.checked); }
  function feedback() {
    const q = current, a = record(q), written = mode === 'written', revealed = done(q);
    for (const letter of ['O','X']) {
      const button = field('choice-' + letter.toLowerCase());
      button.disabled = revealed;
      button.setAttribute('aria-pressed',String(a.choice === letter));
    }
    draft.readOnly = revealed;
    paper.disabled = revealed;
    field('submit-answer').hidden = revealed;
    field('submit-answer').disabled = !canSubmit();
    field('feedback').hidden = !revealed;
    field('review-written').hidden = !written;
    for (const id of ['verdict','model-answer','keywords','keyword-count','reference','explanation','frequency']) {
      field(id).replaceChildren();
    }
    if (!revealed) return;
    const correct = a.choice === q.answer;
    field('verdict').classList.toggle('wrong', !written && !correct);
    field('verdict').textContent = written ? '모범답안' : (correct ? '정답입니다' : '오답입니다') + ' · 정답 ' + q.answer;
    field('retry').textContent = written ? '답안 수정' : '다시 풀기';
    if (written) {
      markdown(field('model-answer'),q.answer);
      checklist(q,a);
      field('frequency').textContent = '빈출 묶음 · ' + q.group;
    }
    field('frequency').hidden = !written;
    markdown(field('explanation'), q.explanation);
    field('reference').textContent = (written ? '관련 기출 · ' : '관련 문제 · ') + q.reference;
  }

  field('prev').onclick = () => show(position-1,true);
  field('next').onclick = () => show(position+1,true);
  jump.onchange = () => show(jump.selectedIndex,true);
  field('flag').onclick = () => {
    mutate(a => { a.flag = !a.flag; });
  };
  for (const letter of ['O','X']) {
    field('choice-' + letter.toLowerCase()).onclick = () => {
      mutate(a => { if (!a.choice) a.choice = letter; });
    };
  }
  draft.oninput = () => {
    const value = draft.value, expected = draftBaseline;
    draftBaseline = value;
    field('submit-answer').disabled = !canSubmit();
    mutate(a => {
      if (a.draft !== expected && a.draft !== value) {
        if (!window.confirm('다른 탭에서 이 답안이 변경되었습니다. 현재 입력한 답안으로 덮어쓸까요? 취소하면 기존에 저장된 답안을 유지합니다.')) return false;
      }
      a.draft = value;
    }, a => {
      if (draft.value === value && a.draft !== value) draft.value = draftBaseline = a.draft;
    });
  };
  draft.onblur = () => { if (!pending && current) refresh(); };
  paper.onchange = () => {
    const checked = paper.checked;
    mutate(a => { a.paper = checked; });
  };
  field('submit-answer').onclick = () => {
    if (!canSubmit()) return;
    mutate(a => { if (a.draft.trim() || a.paper) a.submitted = true; }, () => {
      field('verdict').scrollIntoView?.({block:'nearest'});
    });
  };
  field('retry').onclick = () => {
    mutate(a => { a.choice = ''; a.submitted = false; a.paper = false; }, () => {
      draft.value = draftBaseline = record(current).draft;
    });
  };

  // A local-only, versioned backup of both independent adjuster namespaces.
  const backupFormat = 'broker-study-adjuster-records';
  const backupStatus = field('backup-status'), backupInput = field('backup-file');
  const backupPreview = field('backup-preview');
  let incoming = null, restoring = false, fileGeneration = 0;
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const assert = (test,message) => { if (!test) throw new Error(message); };
  function validateRecord(q,a) {
    assert(isObject(a) && ['', 'O','X'].includes(a.choice) && typeof a.draft === 'string' &&
      ['paper','submitted','flag'].every(k => typeof a[k] === 'boolean') &&
      Array.isArray(a.checked) && a.checked.every(i => Number.isInteger(i) && i >= 0 && i < (q.keywords?.length || 0)) &&
      (a.keywordRevision === undefined || Number.isInteger(a.keywordRevision)), '기록 형식이 올바르지 않습니다.');
    assert(q.kind !== 'written' || a.choice === '', '문항 유형이 올바르지 않습니다.');
    return normalize(q,a);
  }
  function validatePosition(set,type,p) {
    const q = set.byId.get(p?.id);
    assert(isObject(p) && q?.kind === type && typeof p.topic === 'string' &&
      typeof p.category === 'string' && (!p.topic || p.topic === q.topic) &&
      (!p.category || p.category === q.category), '학습 위치가 올바르지 않습니다.');
    return {id:p.id,topic:p.topic,category:p.category};
  }
  function collectBackup() {
    const subjects = {};
    let storageAvailable = true;
    try { void localStorage.length; } catch { storageAvailable = false; warn(); }
    for (const [id,set] of practiceSets) {
      const records = {}, positions = {};
      for (const [qid,q] of set.byId) {
        const value = set.unsaved.has(qid) ? set.unsaved.get(qid) : storageAvailable ? readRaw(set,qid) : null;
        if (value !== null) records[qid] = validateRecord(q,value);
      }
      for (const type of ['ox','written']) {
        const k = 'position-' + type;
        const value = set.unsaved.has(k) ? set.unsaved.get(k) : storageAvailable ? readRaw(set,k) : null;
        if (value !== null) positions[type] = validatePosition(set,type,value);
      }
      subjects[id] = {records,positions};
    }
    return {format:backupFormat,version:1,exportedAt:new Date().toISOString(),sessionOnly:!storageAvailable,subjects};
  }
  function validateBackup(value) {
    assert(isObject(value) && value.format === backupFormat && value.version === 1 &&
      isObject(value.subjects) && Object.keys(value.subjects).length === practiceSets.size, '손사 학습 기록 백업 파일이 아닙니다.');
    const subjects = {};
    for (const [id,set] of practiceSets) {
      const entry = value.subjects[id];
      assert(isObject(entry) && isObject(entry.records) && isObject(entry.positions), '과목 백업이 올바르지 않습니다.');
      const records = {}, positions = {};
      for (const [qid,a] of Object.entries(entry.records)) {
        const q = set.byId.get(qid);
        assert(q, '알 수 없는 문항 ID가 포함되어 있습니다.');
        records[qid] = validateRecord(q,a);
      }
      for (const [type,p] of Object.entries(entry.positions)) {
        assert(type === 'ox' || type === 'written', '알 수 없는 학습 위치입니다.');
        positions[type] = validatePosition(set,type,p);
      }
      subjects[id] = {records,positions};
    }
    return subjects;
  }
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function planRestore(subjects) {
    const adds = [], conflicts = [];
    let same = 0;
    const add = (set,id,data,before,hasConflict) => {
      const change = {set,id,data,before};
      (hasConflict ? conflicts : adds).push(change);
    };
    for (const [id,set] of practiceSets) {
      assert(!set.unsaved.size,'저장되지 않은 기록이 있습니다. 먼저 백업을 내려받아 보관하세요.');
      const entry = subjects[id];
      const hasRecords = [...set.byId.keys()].some(qid => localStorage.getItem(set.key+qid) !== null);
      for (const [qid,a] of Object.entries(entry.records)) {
        const raw = localStorage.getItem(set.key+qid);
        if (raw !== null && equal(validateRecord(set.byId.get(qid),JSON.parse(raw)),a)) { same++; continue; }
        add(set,qid,a,raw,raw !== null);
      }
      for (const [type,p] of Object.entries(entry.positions)) {
        const k = 'position-' + type, raw = localStorage.getItem(set.key+k);
        if (raw !== null && equal(validatePosition(set,type,JSON.parse(raw)),p)) { same++; continue; }
        add(set,k,p,raw,hasRecords && raw !== null);
      }
    }
    return {adds,conflicts,same};
  }
  function summary(plan) {
    return '새 기록·위치 ' + plan.adds.length + '건 · 충돌 ' + plan.conflicts.length + '건 · 동일 ' + plan.same + '건';
  }
  function report(message) { backupStatus.textContent = message; }
  function dismissPreview() { incoming = null; backupPreview.hidden = true; backupInput.value = ''; }
  field('backup-export').onclick = async () => {
    try {
      const data = await locked(collectBackup);
      const blob = new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = '손해사정사-학습기록-' + new Date().toISOString().slice(0,10) + '.json';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url),30000);
      report(data.sessionOnly ? '저장소에 접근할 수 없어 현재 화면의 기록만 백업했습니다.' : '특종·해상 기록 백업을 내려받았습니다. 개인 답안이 포함된 파일이므로 안전하게 보관하세요.');
    } catch(e) { report('백업 실패: ' + e.message); }
  };
  field('backup-import').onclick = () => backupInput.click();
  backupInput.onchange = async () => {
    const generation = ++fileGeneration;
    const file = backupInput.files?.[0];
    dismissPreview();
    if (!file) return;
    try {
      assert(file.size <= 32*1024*1024,'파일이 너무 큽니다.');
      const subjects = validateBackup(JSON.parse(await file.text()));
      const plan = await locked(() => planRestore(subjects));
      if (generation !== fileGeneration) return;
      incoming = subjects;
      field('backup-counts').textContent = summary(plan);
      field('backup-replace').disabled = !plan.conflicts.length;
      backupPreview.hidden = false;
      report('백업을 확인했습니다. 기존 기록과 충돌하는 항목은 기본적으로 건너뜁니다.');
    } catch(e) { if (generation === fileGeneration) report('불러오기 실패 (변경된 기록 없음): ' + e.message); }
  };
  async function restore(replace) {
    if (!incoming || restoring) return;
    restoring = true;
    const subjects = incoming;
    const controls = ['backup-merge','backup-replace','backup-cancel','backup-import'].map(field);
    const wasDisabled = controls.map(b => b.disabled);
    controls.forEach(b => { b.disabled = true; });
    try {
      const result = await locked(() => {
        const plan = planRestore(subjects);
        if (replace && !window.confirm(summary(plan) + '\n충돌하는 현재 기록을 백업 내용으로 덮어쓸까요?')) return null;
        const changes = [...plan.adds, ...(replace ? plan.conflicts : [])], applied = [];
        // Quota errors should not leave a partially restored set.
        try {
          for (const entry of changes) {
            localStorage.setItem(entry.set.key+entry.id,JSON.stringify(entry.data));
            applied.push(entry);
          }
        } catch(error) {
          for (const entry of applied.filter(e => e.before === null)) localStorage.removeItem(entry.set.key+entry.id);
          for (const entry of applied.filter(e => e.before !== null)) localStorage.setItem(entry.set.key+entry.id,entry.before);
          throw error;
        }
        return {count:changes.length,skipped:replace ? 0 : plan.conflicts.length};
      });
      if (!result) return;
      dismissPreview();
      if (active()) open(items,mode);
      report('복원 완료: ' + result.count + '건 적용 · 충돌 ' + result.skipped + '건 건너뜀.');
    } catch(e) { report('복원 실패: ' + e.message); warn(); }
    finally {
      restoring = false;
      controls.forEach((b,i) => { b.disabled = wasDisabled[i]; });
    }
  }
  field('backup-merge').onclick = () => restore(false);
  field('backup-replace').onclick = () => restore(true);
  field('backup-cancel').onclick = () => { dismissPreview(); report('복원을 취소했습니다.'); };

  return {open};
})();
