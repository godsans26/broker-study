// Keep the original specialty storage namespace for learners upgrading the app.
const practiceSets = new Map([
  ['property-insurance', {name:'특종', key:'adjuster:specialty:v1:'}],
  ['marine', {name:'해상보험', key:'adjuster:marine:v1:'}]
]);
for (const [id, set] of practiceSets) {
  set.ox = bank.questions.filter(q => q.subject === id && q.kind === 'ox');
  set.written = bank.questions.filter(q => q.subject === id && q.kind === 'written');
  set.categories = ['기출','기출 변형','예상'].filter(c => set.written.some(q => q.category === c));
  set.records = new Map();
}

const practiceRoom = (() => {
  let items, records, key;
  const field = id => byId(id);
  let mode, list, current, position;
  const topic = field('topic'), category = field('category'), status = field('status');
  const draft = field('draft'), paper = field('on-paper'), jump = field('jump');

  function read(id) {
    try { return JSON.parse(localStorage.getItem(key + id)); }
    catch { field('save-warning').hidden = false; return null; }
  }
  function write(id, value) {
    try { localStorage.setItem(key + id, JSON.stringify(value)); }
    catch { field('save-warning').hidden = false; }
  }
  function record(q) {
    if (!records.has(q.id)) {
      const data = read(q.id);
      const checked = Array.isArray(data?.checked) ? data.checked : [];
      const revisionChanged = q.keywordRevision !== undefined && data?.keywordRevision !== q.keywordRevision;
      const value = {
        choice: ['O','X'].includes(data?.choice) ? data.choice : '',
        draft: typeof data?.draft === 'string' ? data.draft : '',
        paper: data?.paper === true, submitted: data?.submitted === true,
        checked: revisionChanged ? checked.filter(i => !(q.recheckKeywordIndices || []).includes(i)) : checked,
        flag: data?.flag === true
      };
      // Only edited criteria require rechecking; drafts, submissions, flags and all other checks remain.
      if (q.keywordRevision !== undefined) value.keywordRevision = q.keywordRevision;
      records.set(q.id, value);
      if (data && revisionChanged) write(q.id, value);
    }
    return records.get(q.id);
  }
  function save() { write(current.id, record(current)); }
  const done = q => q.kind === 'ox' ? Boolean(record(q).choice) : record(q).submitted;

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
    records = collection.records;
    key = collection.key;
    field('record-title').textContent = collection.name + ' 학습 기록';
    mode = type;
    const written = type === 'written';
    const saved = read('position-' + type);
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
    if (!list.length) return;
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
    write('position-' + mode, {id:q.id, topic:topic.value, category:category.value});
    field('question-id').textContent = q.id;
    field('question-info').textContent = [q.topic,q.category,q.points].filter(Boolean).join(' · ');
    field('flag').setAttribute('aria-pressed',String(a.flag));
    markdown(field('stem'), q.stem);
    field('choices').hidden = mode !== 'ox';
    field('writing').hidden = mode !== 'written';
    draft.value = a.draft;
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
    const update = () => {
      field('keyword-count').textContent = a.checked.length + ' / ' + q.keywords.length;
    };
    field('keywords').replaceChildren(...q.keywords.map((word,i) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = a.checked.includes(i);
      box.onchange = () => {
        a.checked = box.checked ? a.checked.concat(i) : a.checked.filter(n => n !== i);
        save();
        update();
      };
      label.append(box, textElement('span', word));
      return label;
    }));
    update();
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
    const a = record(current);
    a.flag = !a.flag;
    field('flag').setAttribute('aria-pressed',String(a.flag));
    save();
  };
  function commit() {
    save();
    feedback();
    progress();
  }
  for (const letter of ['O','X']) {
    field('choice-' + letter.toLowerCase()).onclick = () => {
      record(current).choice = letter;
      commit();
    };
  }
  draft.oninput = paper.onchange = () => {
    const a = record(current);
    a.draft = draft.value;
    a.paper = paper.checked;
    field('submit-answer').disabled = !canSubmit();
    save();
  };
  field('submit-answer').onclick = () => {
    if (!canSubmit()) return;
    record(current).submitted = true;
    commit();
    field('verdict').scrollIntoView?.({block:'nearest'});
  };
  field('retry').onclick = () => {
    const a = record(current);
    a.choice = '';
    a.submitted = false;
    a.paper = false;
    paper.checked = false;
    commit();
    if (mode === 'written') draft.focus();
  };
  return {open};
})();
