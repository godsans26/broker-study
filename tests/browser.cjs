/* Runs in CI on an isolated Chromium profile, with a mocked Supabase transport. */
const {chromium, webkit} = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), {spawn} = require('node:child_process');
const M = require('../app/sync-core.js');
const base = 'http://127.0.0.1:4174/broker-study/';
const server = spawn(process.execPath, ['tools/serve.cjs','dist/web','4174'], {stdio:['ignore','pipe','pipe']});
const ready = new Promise((resolve,reject) => {server.stdout.once('data',resolve);server.once('error',reject);});
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('broker-quiz-v1')));
const errors = [];
let checks = 0;
function check(v,m) {assert.ok(v,m);checks++;}
const records = new Map();
function identity(email) {const id = email === 'other@example.com' ? '22222222-2222-4222-8222-222222222222' : '11111111-1111-4111-8111-111111111111';return {id,email,aud:'authenticated',role:'authenticated',app_metadata:{provider:'email'},user_metadata:{},created_at:new Date().toISOString()};}
function token(user) {return Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:user.id,email:user.email,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test';}
async function mock(context) {
  await context.addInitScript(() => {localStorage.setItem('broker-study:/broker-study/:cloud',JSON.stringify({url:'https://study-test.supabase.co',publishableKey:'sb_publishable_test'}));});
  await context.route('https://study-test.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url());
    let response = {};
    if (url.pathname.endsWith('/token')) {const user=identity(req.postDataJSON().email||'learner@example.com');response={access_token:token(user),refresh_token:'test-refresh',token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user};}
    else if (url.pathname.endsWith('/user')) {const payload=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url'));response=identity(payload.email);}
    else if (url.pathname.endsWith('/merge_study_progress')) {
      const jwt=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url'));
      const body=req.postDataJSON(), key=jwt.sub+':'+body.p_document;
      response=M.merge(records.get(key)||M.empty(),body.p_payload); records.set(key,response);
    }
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(response)});
  });
}
async function openMenu(page) { if (await page.locator('#study-menu').isHidden()) await page.locator('#study-menu-toggle').click(); }
async function login(page,email='learner@example.com') {
  await openMenu(page);await page.locator('#study-account-open').click();
  await page.locator('#study-email').fill(email);await page.locator('#study-password').fill('test-password-123');
  await page.locator('#study-login button[type=submit]').click();
  await page.locator('#study-signed-in').waitFor({state:'visible'});
  await page.locator('#study-account-close').click();
  await page.waitForFunction(()=>document.getElementById('study-account-open').textContent==='동기화 완료');
}
async function sync(page) {
  await openMenu(page);await page.locator('#study-account-open').click();await page.locator('#study-sync-now').click();
  await page.waitForFunction(()=>document.getElementById('study-account-open').textContent==='동기화 완료');
  await page.locator('#study-account-close').click();
}

async function adjusterBackup(browser,base) {
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',acceptDownloads:true});
  const target=base+'adjuster.html#marine/written';
  const a=await context.newPage(), b=await context.newPage();
  for(const p of [a,b]) p.on('pageerror',e=>errors.push(e.message));
  await a.goto(target); await b.goto(target);
  const id=await a.locator('#question-id').textContent(), key='adjuster:marine:v1:'+id;
  check(id===await b.locator('#question-id').textContent(),'two tabs open same marine question');
  // Force the stale-draft case: B focuses before A saves; B changes only flag.
  await b.locator('#draft').focus();
  await a.locator('#draft').fill('가상 해상 답안');
  await a.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.draft==='가상 해상 답안',key);
  await b.locator('#flag').click();
  await b.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.flag===true,key);
  check(await b.evaluate(key=>JSON.parse(localStorage.getItem(key)).draft,key)==='가상 해상 답안','stale tab flag preserves Korean draft');
  await b.reload();
  check(await b.locator('#draft').inputValue()==='가상 해상 답안' && await b.locator('#flag').getAttribute('aria-pressed')==='true','both changes survive reload');
  // Different fields written concurrently must both survive, including paper.
  await Promise.all([a.locator('#draft').fill('새 해상 답안'), b.locator('#on-paper').check()]);
  await a.waitForFunction(key=>{const r=JSON.parse(localStorage.getItem(key));return r.draft==='새 해상 답안'&&r.paper&&r.flag;},key);
  check(true,'concurrent draft and paper change merge');
  // Explicit same-field conflict: cancel keeps the saved version.
  await a.reload(); await b.reload(); await b.locator('#draft').focus();
  await a.locator('#draft').fill('탭 A 답안');
  await a.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).draft==='탭 A 답안',key);
  let dialogSeen=false;
  b.once('dialog',async d=>{dialogSeen=true;await d.dismiss();});
  await b.locator('#draft').fill('탭 B 충돌 답안');
  await b.waitForFunction(()=>document.getElementById('draft').value==='탭 A 답안');
  check(dialogSeen && await b.evaluate(key=>JSON.parse(localStorage.getItem(key)).draft,key)==='탭 A 답안','same-field conflict cancellation keeps saved text');
  await b.close();
  await a.locator('#submit-answer').click(); await a.locator('#feedback').waitFor({state:'visible'});
  await a.locator('#keywords input').first().check();
  await a.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).checked.includes(0),key);
  await a.locator('#next').click();
  const marinePosition=await a.locator('#question-id').textContent();
  await a.goto(base+'adjuster.html#property-insurance/ox');
  const oxId=await a.locator('#question-id').textContent(), oxKey='adjuster:specialty:v1:'+oxId;
  await a.locator('#choice-x').click(); await a.locator('#feedback').waitFor({state:'visible'});
  await a.locator('#flag').click();
  await a.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).flag===true,oxKey);
  await a.locator('#next').click();
  const oxPosition=await a.locator('#question-id').textContent();
  await a.locator('#record-backup summary').click();
  const downloadPromise=a.waitForEvent('download');
  await a.locator('#backup-export').click();
  const download=await downloadPromise, backup=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
  check(backup.version===1 && backup.subjects.marine.records[id].draft==='탭 A 답안' &&
    backup.subjects.marine.records[id].submitted && backup.subjects.marine.records[id].paper &&
    backup.subjects.marine.records[id].flag && backup.subjects.marine.records[id].checked.includes(0) &&
    backup.subjects['property-insurance'].records[oxId].choice==='X' &&
    backup.subjects.marine.positions.written.id===marinePosition &&
    backup.subjects['property-insurance'].positions.ox.id===oxPosition,'backup contains both independent records and positions');
  const fresh=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const p=await fresh.newPage(); p.on('pageerror',e=>errors.push(e.message));
  await p.goto(target);
  await p.locator('#record-backup summary').click();
  const putFile=async value=>p.locator('#backup-file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
  const original=await p.evaluate(()=>JSON.stringify(localStorage));
  await putFile({...backup,version:999});
  await p.waitForFunction(()=>document.getElementById('backup-status').textContent.includes('불러오기 실패'));
  check(await p.evaluate(()=>JSON.stringify(localStorage))===original,'invalid backup imports no records');
  const unknown=structuredClone(backup); unknown.subjects.marine.records['UNKNOWN']=unknown.subjects.marine.records[id];
  await putFile(unknown);
  await p.waitForFunction(()=>document.getElementById('backup-status').textContent.includes('알 수 없는 문항'));
  check(await p.evaluate(()=>JSON.stringify(localStorage))===original,'unknown question rejected without writes');
  await putFile(backup); await p.locator('#backup-preview').waitFor({state:'visible'});
  check(await p.evaluate(()=>JSON.stringify(localStorage))===original,'preview does not write');
  await p.locator('#backup-merge').click();
  await p.waitForFunction(()=>document.getElementById('backup-status').textContent.startsWith('복원 완료'));
  check(await p.locator('#question-id').textContent()===marinePosition,'marine position restored into fresh profile');
  await p.locator('#jump').selectOption(id);
  check(await p.locator('#draft').inputValue()==='탭 A 답안' && await p.locator('#on-paper').isChecked() &&
    await p.locator('#feedback').isVisible() && await p.locator('#keywords input').first().isChecked(),'restored submitted draft, paper, checked criteria');
  await p.goto(base+'adjuster.html#property-insurance/ox');
  check(await p.locator('#question-id').textContent()===oxPosition,'specialty position restored');
  await p.locator('#jump').selectOption(oxId);
  check(await p.locator('#choice-x').getAttribute('aria-pressed')==='true','restored specialty OX');
  // A locally modified answer must survive a default restore. Overwrite needs a
  // second, explicit confirmation. Broker progress is never in the backup.
  await p.locator('#retry').click(); await p.locator('#feedback').waitFor({state:'hidden'});
  await p.locator('#choice-o').click(); await p.locator('#feedback').waitFor({state:'visible'});
  await p.evaluate(()=>localStorage.setItem('broker-quiz-v1','synthetic-broker-record'));
  if (!await p.locator('#record-backup').evaluate(e=>e.open)) await p.locator('#record-backup summary').click();
  await putFile(backup); await p.locator('#backup-preview').waitFor({state:'visible'});
  await p.locator('#backup-merge').click();
  await p.waitForFunction(()=>document.getElementById('backup-status').textContent.startsWith('복원 완료'));
  check(await p.evaluate(key=>JSON.parse(localStorage.getItem(key)).choice==='O'&&localStorage.getItem('broker-quiz-v1')==='synthetic-broker-record',oxKey),'safe restore skips conflicts and preserves broker data');
  await putFile(backup); await p.locator('#backup-preview').waitFor({state:'visible'});
  const dismissed=new Promise(resolve=>p.once('dialog',async d=>{await d.dismiss();resolve();}));
  await p.locator('#backup-replace').click(); await dismissed;
  await p.waitForFunction(()=>!document.getElementById('backup-replace').disabled);
  check(await p.evaluate(key=>JSON.parse(localStorage.getItem(key)).choice==='O',oxKey),'cancelled overwrite preserves local answer');
  const accepted=new Promise(resolve=>p.once('dialog',async d=>{await d.accept();resolve();}));
  await p.locator('#backup-replace').click(); await accepted;
  await p.waitForFunction(()=>document.getElementById('backup-status').textContent.startsWith('복원 완료'));
  check(await p.evaluate(key=>JSON.parse(localStorage.getItem(key)).choice==='X',oxKey),'explicit overwrite restores backup answer');
  check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'backup controls fit mobile');
  await fresh.close(); await context.close();
}
(async()=>{
  await ready;
  const browser=await chromium.launch({headless:true});
  try {
    const smoke=await browser.newContext({viewport:{width:390,height:844}});
    await smoke.addInitScript(()=>localStorage.setItem('broker-study:/broker-study/:cloud',JSON.stringify({url:'',publishableKey:''})));
    const page=await smoke.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base); await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await page.locator('.study-card').first().waitFor({state:'visible'});
    check(await page.locator('.study-card').count()===4,'four banks');
    check(await page.locator('#study-menu').isHidden(),'secondary controls initially hidden');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile home fits');
    await page.locator('a[href="practice.html"]').click();
    check(await page.locator('#study-menu').isHidden(),'quiz starts with closed menu');
    await page.locator('.option').nth(0).click();
    check(Object.keys((await state(page)).answers).length===1,'answer stored locally');
    const before=await state(page);await page.reload();check(M.same(before,await state(page)),'reload preserves answer');
    const liabilityId=await page.evaluate(()=>StudyAdapter.id);
    await smoke.setOffline(true);await page.goto(base);
    // Open the separate adjuster catalogue for the first time without a network.
    await page.locator('.exam-switch a[href="adjuster.html"]').click();
    check((await page.locator('h1').innerText()).trim()==='손해사정사 학습실','adjuster opens offline');
    check((await page.locator('#subject-title').textContent()).includes('책임·화재·기술보험'),'specialty insurance selected initially');
    const bank = JSON.parse(fs.readFileSync('data/adjuster.json','utf8'));
    const specialty = JSON.parse(fs.readFileSync('data/specialty.json','utf8'));
    const marine = JSON.parse(fs.readFileSync('data/marine.json','utf8'));
    bank.questions.push(...specialty,...marine);
    check(await page.evaluate(()=>!window.StudyAdapter && !window.StudySync),'independent adjuster catalogue');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(document.getElementById('adjuster-bank').textContent)),bank);
    const ox=specialty.filter(q=>q.kind==='ox'), written=specialty.filter(q=>q.kind==='written');
    check(ox.length===258 && written.length===147 && new Set(specialty.map(q=>q.id)).size===405,'405 distinct specialty questions');
    const oxTab=page.locator('#kinds button[data-id="ox"]'), writtenTab=page.locator('#kinds button[data-id="written"]');
    check((await oxTab.textContent()).includes('258') && (await writtenTab.textContent()).includes('147'),'specialty tab counts');
    const stem=page.locator('#stem'), feedback=page.locator('#feedback');
    check((await stem.textContent()).includes(ox[0].stem) && await feedback.isHidden(),'OX starts without revealing the answer');
    await page.locator('#choice-o').click();
    await feedback.waitFor({state:'visible'});
    check(await feedback.isVisible() && (await page.locator('#explanation').innerText()).includes(ox[0].explanation),'OX explanation after choosing');
    check((await page.locator('#reference').innerText()).includes(ox[0].reference),'OX reference after choosing');
    await page.locator('#next').click();
    check((await stem.textContent()).includes(ox[1].stem) && await feedback.isHidden(),'next OX question hides feedback');
    await writtenTab.click();
    const submitAnswer=page.locator('#submit-answer'), keywords=page.locator('#keywords input[type="checkbox"]');
    check(await feedback.isHidden() && await submitAnswer.isDisabled(),'no model answer before writing');
    await page.locator('#draft').fill('동일한 피보험이익 및 동일한 사고');
    await submitAnswer.click();
    await feedback.waitFor({state:'visible'});
    check(await feedback.isVisible() && await page.locator('#model-answer').isVisible() && await page.locator('#explanation').isVisible(),'written model answer and explanation after submission');
    check(await keywords.count()===written[0].keywords.length,'self-assessment checklist');
    await keywords.first().check();
    await page.waitForFunction(()=>document.getElementById('keyword-count').textContent.startsWith('1 /'));
    await page.reload();
    check(await keywords.first().isChecked(),'self-assessment survives offline reload');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile written feedback fits');
    // Switching subjects keeps the selected mode, but answers and positions are independent.
    const marineOx=marine.filter(q=>q.kind==='ox'), marineWritten=marine.filter(q=>q.kind==='written');
    check(marineOx.length===254 && marineWritten.length===128 && new Set(bank.questions.map(q=>q.id)).size===bank.questions.length,'382 marine questions with distinct IDs across subjects');
    const selectMarine=page.locator('#subjects button[data-id="marine"]'), selectSpecialty=page.locator('#subjects button[data-id="property-insurance"]');
    // Simulate existing progress created before the marine erratum.
    const legacyKey = 'adjuster:marine:v1:HS-WR-F-01';
    const legacyRecord = {choice:'',draft:'기존 작성 답안',paper:true,submitted:true,checked:[0,6,7],flag:true};
    await page.evaluate(([key,record])=>localStorage.setItem(key,JSON.stringify(record)),[legacyKey,legacyRecord]);
    await selectMarine.click();
    check((await oxTab.textContent()).includes('254') && (await writtenTab.textContent()).includes('128'),'marine tab counts');
    check(await page.locator('#topic option').count()===11,'all topics plus ten marine topics');
    check(await page.locator('#category option[value="기출 변형"]').count()===0,'no modified exam category for marine');
    for (const [category,count] of [['예상',53],['기출',75]]) {
      await page.locator('#category').selectOption(category);
      check(await page.locator('#jump option').count()===count,'marine written count for '+category);
    }
    check(await page.locator('#question-id').textContent()==='HS-WR-A-01' && await feedback.isHidden() && await submitAnswer.isDisabled(),'marine starts with blank written answer');
    await page.locator('#draft').fill('공동의 안전을 위한 피난항 입항비용');
    await submitAnswer.click();
    await feedback.waitFor({state:'visible'});
    check(await page.locator('#model-answer').isVisible() && await keywords.count()===marineWritten[0].keywords.length && !await keywords.first().isChecked(),'marine has its own self-assessment');
    await page.locator('#jump').selectOption('HS-WR-E-02');
    check(await page.locator('#stem th').count()===2 && await page.locator('#stem td').count()===2,'marine collision table retains both ships');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile marine table fits');
    await page.locator('#jump').selectOption('HS-WR-F-01');
    check(await feedback.isVisible() && await page.locator('#draft').inputValue()===legacyRecord.draft && await page.locator('#on-paper').isChecked(),'erratum preserves submitted draft and paper answer');
    check(await page.locator('#flag').getAttribute('aria-pressed')==='true','erratum preserves flag');
    check(await keywords.nth(0).isChecked() && await keywords.nth(6).isChecked() && !(await keywords.nth(7).isChecked()),'only corrected criterion requires recheck');
    const erratumText=await page.locator('#model-answer').innerText();
    check(erratumText.includes('무조건 보험금에 가산하지 않는다') && !(await page.locator('#explanation').innerText()).includes('(3)은 2점'),'corrected PA explanation');
    await keywords.nth(7).check();
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).checked.includes(7),legacyKey);
    await page.reload();
    check(await page.locator('#question-id').textContent()==='HS-WR-F-01' && await keywords.nth(7).isChecked(),'new criterion remains checked after reload');
    check((await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),legacyKey)).keywordRevision===1,'erratum migration recorded');
    await oxTab.click();
    check(await page.locator('#question-id').textContent()==='HS-OX-A-01' && await feedback.isHidden(),'marine OX starts independently');
    await page.locator('#choice-x').click();
    await feedback.waitFor({state:'visible'});
    check((await page.locator('#verdict').textContent()).startsWith('정답입니다') && (await page.locator('#explanation').innerText()).includes(marineOx[0].explanation),'marine X answer and explanation');
    await selectSpecialty.click();
    check(await page.locator('#question-id').textContent()===ox[1].id && await feedback.isHidden(),'specialty OX position preserved');
    await writtenTab.click();
    check(await keywords.first().isChecked() && await page.locator('#draft').inputValue()==='동일한 피보험이익 및 동일한 사고','specialty answer and keywords preserved');
    const tracks=page.locator('#tracks button'), subjects=page.locator('#subjects button');
    check(await tracks.count()===4,'four adjuster exam tracks');
    for (const [i,count] of [3,3,2,4].entries()) {
      await tracks.nth(i).click();
      check(await subjects.count()===count,'adjuster subject count for track '+i);
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile adjuster track fits '+i);
    }
    await subjects.last().click();
    check(await subjects.last().getAttribute('aria-pressed')==='true','adjuster subject selection');
    for (const [i,label] of ['기출문제','예상문제'].entries()) {
      await page.locator('#kinds button').nth(i).click();
      const kind=['past','practice'][i], subject=await subjects.last().getAttribute('data-id');
      const count=bank.questions.filter(q=>q.subject===subject && q.kind===kind).length;
      check(await page.locator('#questions > details').count()===count,'adjuster question count for '+label);
      check(await page.locator('#empty').isVisible()===(count===0),'adjuster empty state for '+label);
      if (!count) check((await page.locator('#empty-message').innerText()).includes(label),'adjuster message for '+label);
    }
    await page.locator('.exam-switch a[href="index.html"]').click();
    check(M.same(before,await state(page)),'adjuster leaves broker progress unchanged');
    await page.locator('a[href="finance.html"]').click();
    check(await page.evaluate(()=>questions.length===50 && new Set(questions.map(q=>q.id)).size===50),'50 unique finance questions available offline');
    check(await page.evaluate(()=>Object.keys(state.answers).length===0),'finance starts independently');
    check(await page.evaluate(()=>StudyAdapter.id)!==liabilityId,'finance cloud bucket is separate');
    check(await page.locator('#feedback').isHidden(),'finance answer hidden before answering');
    await page.locator('#uncertain').check();
    check(await page.locator('#feedback').isHidden(),'uncertain marker does not reveal finance answer');
    for(let i=0;i<50;i++) {
      const q=await page.evaluate(()=>byId.get(state.order[state.position]));
      check(JSON.stringify(await page.locator('.choice-text').allTextContents())===JSON.stringify(q.options),'finance option order '+q.id);
      await page.locator('.option').nth(q.answer).click();
      check(await page.locator('#verdict').textContent()==='정답입니다.','finance grading '+q.id);
      check(await page.locator('#explanation').textContent()===q.explanation,'finance explanation '+q.id);
      if(i<49) await page.locator('#next').click();
    }
    check(await page.locator('#summary').isVisible(),'finance all 50 completed');
    await page.reload();
    check(await page.evaluate(()=>Object.keys(state.answers).length===50 && state.uncertain.length===1),'finance progress survives offline reload');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile finance fits');
    await page.screenshot({path:'test-results/finance-mobile.png',fullPage:true});
    const financeId=await page.evaluate(()=>StudyAdapter.id);
    const financeBefore=await page.evaluate(()=>JSON.stringify(state));
    await page.goto(base);
    await page.locator('a[href="risk.html"]').click();
    check(await page.evaluate(()=>questions.length===50 && new Set(questions.map(q=>q.id)).size===50),'50 unique risk questions available offline');
    check(await page.evaluate(()=>Object.keys(state.answers).length===0),'risk starts independently');
    check(await page.evaluate(()=>StudyAdapter.id)!==liabilityId,'risk cloud bucket is separate');
    check(await page.locator('#feedback').isHidden(),'risk answer hidden before answering');
    await page.locator('#uncertain').check();
    check(await page.locator('#feedback').isHidden(),'uncertain marker does not reveal risk answer');
    for(let i=0;i<50;i++) {
      const q=await page.evaluate(()=>byId.get(state.order[state.position]));
      check(JSON.stringify(await page.locator('.choice-text').allTextContents())===JSON.stringify(q.options),'risk option order '+q.id);
      await page.locator('.option').nth(q.answer).click();
      check(await page.locator('#verdict').textContent()==='정답입니다.','risk grading '+q.id);
      check(await page.locator('#explanation').textContent()===q.explanation,'risk explanation '+q.id);
      if(i<49) await page.locator('#next').click();
    }
    check(await page.locator('#summary').isVisible(),'risk all 50 completed');
    await page.reload();
    check(await page.evaluate(()=>Object.keys(state.answers).length===50 && state.uncertain.length===1),'risk progress survives offline reload');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile risk fits');
    await page.screenshot({path:'test-results/risk-mobile.png',fullPage:true});
    check(await page.evaluate(()=>StudyAdapter.id)!==financeId,'risk and finance cloud buckets separate');
    await page.goto(base+'finance.html');
    check(await page.evaluate(()=>JSON.stringify(state))===financeBefore,'risk preserves finance progress');
    await page.goto(base+'practice.html');
    check(M.same(before,await state(page)),'finance does not modify existing liability progress');
    await page.goto(base+'past/index.html');
    check(await page.locator('.option').count()===4,'uncached navigation uses precached past bank offline');
    await page.locator('.option').nth(0).click();check(await page.locator('#feedback').isVisible(),'past grading offline');
    await page.reload();check(await page.locator('#feedback').isVisible(),'offline past reload');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile past fits');
    await smoke.setOffline(false);
    // Exam periods follow source volumes: common / non-life I / non-life II.
    for (const session of ['1','2','3']) {
      const result=await page.evaluate(session=>{
        writeForm({...defaults,session});apply();
        return {count:state.order.length,parts:[...new Set(state.order.map(id=>byId.get(id).part))],subjects:[...$('part').options].map(o=>o.value)};
      },session);
      check(result.count===360 && result.parts.join()===String(Number(session)-1),'correct questions for period '+session);
      check(result.subjects.join()===['all',String(Number(session)-1)].join(),'dependent subject filter '+session);
      check(await page.locator('#session-badge').textContent()===session+'교시','period badge '+session);
    }
    const migrated=await page.evaluate(()=>{
      const old={...fresh(),filters:{...defaults,session:'2',part:'2'},order:['2025-2-19'],position:0,answers:{original:{'2025-2-19':3},current:{}},flags:['2025-2-19']};
      const local=compatibleState(old),cloud=StudyAdapter.materialize(StudyAdapter.flatten(old));
      return [local,cloud].every(s=>valid(s)&&s.filters.session==='3'&&s.order[0]==='2025-2-19'&&s.answers.original['2025-2-19']===3&&s.flags[0]==='2025-2-19');
    });
    check(migrated,'old local and cloud period filters migrate without losing progress');
    // Verify the supplied 35-question supplement and historical grading boundary.
    const supplement = await page.evaluate(() => ({count:questions.filter(q=>q.supplementReview).length,pending:questions.filter(q=>q.law.status==='pending').length,historical:questions.filter(q=>q.law.status==='historical').map(q=>q.id),historicalModern:modern(byId.get('2021-2-36'))}));
    check(supplement.count===35 && supplement.pending===0,'35 questions supplemented');
    check(supplement.historical.join()==='2021-2-36' && !supplement.historicalModern,'historical premise excluded from current mode');
    for(const [id,choice] of [['2017-2-39',1],['2017-2-39',3],['2022-2-04',1],['2022-2-04',3],['2024-0-11',1],['2021-2-36',1]]) {
      await page.evaluate(({id,choice})=>{state.filters={...defaults};state.order=[id];state.position=0;delete state.answers.original[id];writeForm(state.filters);render();choose(choice);},{id,choice});
      check(await page.locator('#verdict').textContent()==='정답입니다.','official answer accepted '+id+' '+choice);
      check(await page.locator('#law-note').isVisible(),'supplement note visible '+id);
    }
    check(await page.locator('#mode-badge').textContent()==='출제 당시 기준','historical question labelled');
    await page.reload();check(await page.locator('#feedback').isVisible(),'supplemented answer persists');
    await page.evaluate(()=>$('coverage-open').click());
    check((await page.locator('#coverage-summary').textContent()).includes('확인 미완료 0문항'),'coverage separates historical from pending');
    await page.locator('[data-close="coverage-dialog"]').click();

    await openMenu(page);const badConfig=page.locator('#study-account-open');await badConfig.click();
    await page.locator('#study-cloud-url').fill('https://study-test.supabase.co');await page.locator('#study-cloud-key').fill('sb_secret_should_never_be_used');
    await page.locator('#study-config-form button').click();check((await page.locator('#study-account-message').textContent()).includes('공개용'),'secret rejected');await page.locator('#study-account-close').click();
    await page.screenshot({path:'test-results/mobile.png',fullPage:true});await smoke.close();
    const a=await browser.newContext({serviceWorkers:'block'}), b=await browser.newContext({serviceWorkers:'block'});
    await mock(a);await mock(b);const pa=await a.newPage(),pb=await b.newPage();
    for(const p of [pa,pb]) p.on('pageerror',e=>errors.push(e.message));
    await pa.goto(base+'practice.html');await pb.goto(base+'practice.html');await login(pa);await login(pb);await sync(pa);
    await pa.locator('.option').nth(0).click();await sync(pa);await sync(pb);
    check(Object.keys((await state(pb)).answers).length===1,'second device receives answer');
    await a.setOffline(true);await pa.locator('#next').click();await pa.locator('.option').nth(1).click();
    await pb.locator('#next').click();await pb.locator('#next').click();await pb.locator('.option').nth(2).click();await sync(pb);
    await a.setOffline(false);await sync(pa);await sync(pb);
    check(Object.keys((await state(pa)).answers).length===3 && Object.keys((await state(pb)).answers).length===3,'offline edits merge without loss');
    pa.once('dialog',d=>d.accept());await pa.locator('#restart').click();await sync(pa);await sync(pb);
    check(Object.keys((await state(pb)).answers).length===0,'reset propagates tombstones');
    await pa.locator('.option').nth(3).click();await sync(pa);
    await openMenu(pa);await pa.locator('#study-account-open').click();pa.once('dialog',d=>d.accept());await pa.locator('#study-sign-out').click();
    await pa.locator('#study-login').waitFor({state:'visible'});await pa.locator('#study-account-close').click();
    check(Object.keys((await state(pa)).answers).length===0,'logout restores guest instead of leaking account');
    await login(pa,'other@example.com');check(Object.keys((await state(pa)).answers).length===0,'other account isolated');
    await a.close();await b.close();
    await adjusterBackup(browser,base);
    const portable=await browser.newContext(), pp=await portable.newPage();pp.on('pageerror',e=>errors.push(e.message));
    await pp.goto(require('node:url').pathToFileURL(path.resolve('dist/portable/index.html')).href);
    await pp.locator('.exam-switch a[href="adjuster.html"]').click();
    check(await pp.locator('#subject-title').isVisible(),'portable adjuster loads without server');
    await pp.locator('#record-backup summary').click();
    check(await pp.locator('#backup-export').isVisible(),'portable adjuster backup available');
    await pp.locator('#kinds button[data-id="written"]').click();
    await pp.locator('#draft').fill('포터블 테스트 답안');
    const portableKey='adjuster:specialty:v1:'+await pp.locator('#question-id').textContent();
    await pp.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.draft==='포터블 테스트 답안',portableKey);
    const portableDownload=pp.waitForEvent('download');
    await pp.locator('#backup-export').click();
    const portableBackup=JSON.parse(fs.readFileSync(await (await portableDownload).path(),'utf8'));
    check(Object.values(portableBackup.subjects['property-insurance'].records).some(r=>r.draft==='포터블 테스트 답안'),'portable backup includes written answer');
    await pp.locator('.exam-switch a[href="index.html"]').click();
    await pp.locator('a[href="past/index.html"]').click();await pp.locator('.option').nth(0).click();
    check(await pp.locator('#feedback').isVisible(),'portable file:// grades without server');await portable.close();
    check(errors.length===0,'no runtime errors: '+errors.join('; '));
    console.log(JSON.stringify({chromiumChecks:checks,errors}));
  } finally {await browser.close();}
  // WebKit is an engine compatibility check, not a physical iPhone installation test.
  const safari=await webkit.launch({headless:true});
  try {
    const context=await safari.newContext({viewport:{width:390,height:844},isMobile:true,acceptDownloads:true});
    const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));
    await p.goto(require('node:url').pathToFileURL(path.resolve('dist/portable/past/index.html')).href);
    await p.locator('.option').nth(1).click();check(await p.locator('#feedback').isVisible(),'WebKit portable grading');
    await p.goto(base+'adjuster.html#marine/written');
    await p.locator('#draft').fill('WebKit 테스트 답안');
    await p.locator('#flag').click();
    const key='adjuster:marine:v1:'+await p.locator('#question-id').textContent();
    await p.waitForFunction(key=>{const r=JSON.parse(localStorage.getItem(key));return r?.draft==='WebKit 테스트 답안'&&r.flag;},key);
    await p.locator('#record-backup summary').click();
    const event=p.waitForEvent('download');
    await p.locator('#backup-export').click();
    const down=await event, data=JSON.parse(fs.readFileSync(await down.path(),'utf8'));
    check(Object.values(data.subjects.marine.records).some(r=>r.draft==='WebKit 테스트 답안'&&r.flag),'WebKit adjuster export');
    await p.reload();
    check(await p.locator('#draft').inputValue()==='WebKit 테스트 답안','WebKit adjuster draft reload');
    check(errors.length===0,'no runtime errors: '+errors.join('; '));
    await context.close();
  } finally {await safari.close();server.kill();}
  console.log(JSON.stringify({checks,errors}));
})().catch(error=>{console.error(error);server.kill();process.exitCode=1;});
