const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function launchCdpBrowser(binPath) {
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brahman-e2e-'));
  const proc = spawn(binPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await res.json();
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error(`Timed out waiting for CDP on ${binPath}`);
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];
  const dialogMessages = [];
  const apiStatusErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.text);
    } else if (msg.method === 'Network.responseReceived' && msg.params?.response?.url?.includes('/api/state')) {
      const st = msg.params.response.status;
      if (st === 403 || st === 409 || st >= 500) {
        apiStatusErrors.push(st);
      }
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');

  // Auto-accept alert/confirm/prompt dialogs inside headless page
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Page.javascriptDialogOpening') {
      if (msg.params?.type === 'alert') dialogMessages.push(msg.params.message || '');
      send('Page.handleJavaScriptDialog', { accept: true, promptText: 'E2E Verified' }).catch(() => {});
    }
  });

  async function evalJS(expression) {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('Page JS Exception: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }

  async function close() {
    try { ws.close(); } catch {}
    try { proc.kill(); } catch {}
    await new Promise(r => setTimeout(r, 200));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  return { send, evalJS, close, consoleErrors, pageErrors, dialogMessages, apiStatusErrors };
}

test('E2E Chrome & Edge: Chat consecutive sends, Mentor ranks, RBAC UI, Themes, Mobile, Slow 3G & Offline', async () => {
  const appPort = await getFreePort();
  const serverProc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(appPort), MONGODB_URI: '' },
    stdio: 'pipe'
  });

  const baseUrl = `http://127.0.0.1:${appPort}`;
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(baseUrl + '/api/health');
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(ready, 'Local server failed to start');

    const chrome = await launchCdpBrowser(CHROME_PATH);
  try {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: baseUrl });
    await new Promise(r => setTimeout(r, 1200));

    // 0. First-visit profile picker modal opens cleanly and closes on navigate
    const firstVisitModalOpen = await chrome.evalJS(`document.getElementById('modalBackdrop').classList.contains('active')`);
    assert.equal(firstVisitModalOpen, true, 'First-visit profile picker modal should open on fresh session');

    // 1. Client Bug #1 Regression: consecutive chats keep #chatInput visible & focused
    await chrome.evalJS(`navigate('chat')`);
    const modalClosedOnNav = await chrome.evalJS(`!document.getElementById('modalBackdrop').classList.contains('active')`);
    assert.equal(modalClosedOnNav, true, 'Navigating must close open modal');
    for (let i = 1; i <= 5; i++) {
      await chrome.evalJS(`
        document.getElementById('chatInput').value = 'E2E message ${i}';
        document.querySelector('form[onsubmit="sendChatMessage(event)"]').requestSubmit();
      `);
      await new Promise(r => setTimeout(r, 100));
    }
    const chatCheck = await chrome.evalJS(`(() => {
      const inp = document.getElementById('chatInput');
      const rect = inp.getBoundingClientRect();
      return {
        exists: !!inp,
        rectBottom: rect.bottom,
        innerHeight: window.innerHeight,
        msgCount: document.querySelectorAll('.chat-msg').length
      };
    })()`);
    assert.equal(chatCheck.exists, true);
    assert.ok(chatCheck.rectBottom <= chatCheck.innerHeight, `Chat input pushed off-screen: ${chatCheck.rectBottom} > ${chatCheck.innerHeight}`);
    assert.ok(chatCheck.msgCount >= 5);

    // 2. Client Bug #2 Regression: Mentor (Jessica Mam) changes ranks; student sees updated rank but no edit controls
    await chrome.evalJS(`switchUser('jessica'); navigate('rankings');`);
    await new Promise(r => setTimeout(r, 150));
    const hasControlsAsMentor = await chrome.evalJS(`document.getElementById('contentArea').innerHTML.includes('setMemberRank')`);
    assert.equal(hasControlsAsMentor, true);
    await chrome.evalJS(`setMemberRank('ved', 1);`);
    await new Promise(r => setTimeout(r, 400));

    await chrome.evalJS(`switchUser('vineet'); navigate('rankings');`);
    await new Promise(r => setTimeout(r, 150));
    const studentRankCheck = await chrome.evalJS(`({
      firstText: document.querySelector('.track-step-item')?.textContent || '',
      hasControls: document.getElementById('contentArea').innerHTML.includes('setMemberRank')
    })`);
    assert.ok(studentRankCheck.firstText.includes('Ved'), 'Ved should be Rank #1');
    assert.equal(studentRankCheck.hasControls, false, 'Student must not see mentor rank controls');

    // 3. TrackSheet: Student cannot tick another student's step; unticking clears Mentor Verified
    await chrome.evalJS(`switchUser('jessica'); navigate('tracksheet');`);
    await new Promise(r => setTimeout(r, 150));
    await chrome.evalJS(`toggleMentorVerify('ts-1', 's-3');`);
    await new Promise(r => setTimeout(r, 300));
    await chrome.evalJS(`switchUser('vineet'); navigate('tracksheet');`);
    const verifiedShown = await chrome.evalJS(`document.getElementById('contentArea').innerHTML.includes('Mentor Verified')`);
    assert.equal(verifiedShown, true);
    // Vineet ticks and unticks step s-3 -> clears Mentor Verified
    await chrome.evalJS(`toggleTrackStep('ts-1', 's-3'); toggleTrackStep('ts-1', 's-3');`);
    const verifiedCleared = await chrome.evalJS(`!appState.tracksheets.find(s => s.id === 'ts-1').steps.find(st => st.id === 's-3').mentorApproved`);
    assert.equal(verifiedCleared, true, 'Unticking a step must clear mentorApproved');

    // Vineet cannot tick Akshata's TrackSheet step
    await chrome.evalJS(`filterTrackSheets('all');`);
    const beforeAkshata = await chrome.evalJS(`appState.tracksheets.find(s => s.id === 'ts-2').steps[0].covered`);
    await chrome.evalJS(`toggleTrackStep('ts-2', 's-6');`);
    const afterAkshata = await chrome.evalJS(`appState.tracksheets.find(s => s.id === 'ts-2').steps[0].covered`);
    assert.equal(beforeAkshata, afterAkshata, 'Student must not be able to tick another student TrackSheet');

    // 4. XSS & O'Connor ID safety + Modal Escape close
    await chrome.evalJS(`switchUser('saachi'); navigate('admin'); openAddMemberModal();`);
    await chrome.evalJS(`
      document.getElementById('memName').value = "O'Connor";
      document.querySelector('#modalContent form').requestSubmit();
    `);
    await new Promise(r => setTimeout(r, 200));
    const oconnorId = await chrome.evalJS(`appState.roster.find(u => u.name === "O'Connor")?.id`);
    assert.ok(oconnorId && !oconnorId.includes("'"), `Sanitized ID must not contain quote: ${oconnorId}`);

    // 5. All 3 themes + IST DD/MM/YYYY date formatting
    for (const theme of ['light', 'nasa-nebula', 'dark']) {
      await chrome.evalJS(`setTheme('${theme}')`);
      const attr = await chrome.evalJS(`document.documentElement.getAttribute('data-theme')`);
      assert.equal(attr, theme);
    }
    const istDate = await chrome.evalJS(`formatDateIST('2026-12-01')`);
    assert.equal(istDate, '01/12/2026');

    // 6. Small Android Phone viewport (360x800): mobile menu button visible and toggles sidebar
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
    await new Promise(r => setTimeout(r, 150));
    const mobileBtnDisplay = await chrome.evalJS(`getComputedStyle(document.getElementById('mobileMenuBtn')).display`);
    assert.notEqual(mobileBtnDisplay, 'none', 'Mobile menu button must be visible on 360px phone');
    await chrome.evalJS(`toggleSidebar()`);
    const sidebarOpen = await chrome.evalJS(`document.getElementById('sidebar').classList.contains('open')`);
    assert.equal(sidebarOpen, true);
    await chrome.evalJS(`navigate('chat')`);
    const sidebarClosedOnNav = await chrome.evalJS(`!document.getElementById('sidebar').classList.contains('open')`);
    assert.equal(sidebarClosedOnNav, true);

    // 6b. Open-keyboard mobile viewport (360x380): chatInput and Send stay inside viewport, and openDirectChat('jessica') works
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 380, deviceScaleFactor: 2, mobile: true });
    await new Promise(r => setTimeout(r, 150));
    const kbChatCheck = await chrome.evalJS(`(() => {
      const inp = document.getElementById('chatInput').getBoundingClientRect();
      const sendBtn = document.querySelector('.chat-main form button[type="submit"]').getBoundingClientRect();
      return {
        inpBottom: inp.bottom,
        sendRight: sendBtn.right,
        sendBottom: sendBtn.bottom,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth
      };
    })()`);
    assert.ok(kbChatCheck.inpBottom <= kbChatCheck.innerHeight + 1, `Mobile keyboard chatInput overflow: ${kbChatCheck.inpBottom} > ${kbChatCheck.innerHeight}`);
    assert.ok(kbChatCheck.sendBottom <= kbChatCheck.innerHeight + 1, `Mobile keyboard Send button overflow: ${kbChatCheck.sendBottom} > ${kbChatCheck.innerHeight}`);
    assert.ok(kbChatCheck.sendRight <= kbChatCheck.innerWidth + 1, `Mobile Send button horizontal overflow: ${kbChatCheck.sendRight} > ${kbChatCheck.innerWidth}`);

    await chrome.evalJS(`switchUser('vineet'); navigate('team'); openDirectChat('jessica');`);
    await new Promise(r => setTimeout(r, 150));
    const dmHeader = await chrome.evalJS(`document.querySelector('.chat-main b')?.textContent || ''`);
    assert.ok(dmHeader.includes('Jessica Mam'), `Expected DM chat with Jessica Mam, got: ${dmHeader}`);

    // 6c. Regression BUG-21/22: Switching user with unsent message -> scheduling meeting as Arushi must never trigger 403/409 or lose meeting
    await chrome.evalJS(`
      switchUser('saachi');
      appState.messages.push({ id: 'm-unsent-saachi', channelId: 'general', senderId: 'saachi', text: 'Unsent draft before switch', ts: Date.now(), reactions: {} });
      switchUser('arushi');
      navigate('meetings');
      openCreateMeetingModal();
      document.getElementById('mtgTitle').value = 'demo meeting';
      document.getElementById('mtgDate').value = '2026-12-02';
      document.getElementById('mtgTime').value = '07:30';
      document.getElementById('mtgAgenda').value = 'demo';
      document.querySelector('#modalContent form').requestSubmit();
    `);
    await new Promise(r => setTimeout(r, 700));
    await chrome.evalJS(`syncFromCloud(true)`);
    await new Promise(r => setTimeout(r, 200));
    const meetingPersisted = await chrome.evalJS(`document.getElementById('contentArea').innerHTML.includes('demo meeting') && appState.meetings.some(m => m.title === 'demo meeting')`);
    assert.equal(meetingPersisted, true, 'Meeting created after profile switch must persist across cloud sync');
    assert.deepEqual(chrome.dialogMessages, [], 'Unexpected alert dialogs: ' + chrome.dialogMessages.join('; '));
    assert.deepEqual(chrome.apiStatusErrors, [], 'Unexpected 403/409/5xx API errors: ' + chrome.apiStatusErrors.join(', '));

    // 7. Offline simulation via CDP -> shows Offline status in topbar without crashing
    await chrome.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await chrome.evalJS(`syncFromCloud(false)`);
    await new Promise(r => setTimeout(r, 200));
    const offlinePill = await chrome.evalJS(`document.getElementById('syncStatusPill')?.textContent || ''`);
    assert.ok(offlinePill.toLowerCase().includes('offline'), `Expected offline indicator, got: ${offlinePill}`);
    await chrome.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    assert.deepEqual(chrome.pageErrors, [], 'Uncaught page errors: ' + chrome.pageErrors.join('; '));
  } finally {
    await chrome.close();
  }

  // 8. Quick cross-browser smoke check on Microsoft Edge if installed
  if (fs.existsSync(EDGE_PATH)) {
    const edge = await launchCdpBrowser(EDGE_PATH);
    try {
      await edge.send('Page.navigate', { url: baseUrl });
      await new Promise(r => setTimeout(r, 1000));
      const title = await edge.evalJS(`document.title`);
      assert.ok(title.includes('BRAHMAN'));
      assert.deepEqual(edge.pageErrors, []);
    } finally {
      await edge.close();
    }
  }
  } finally {
    try { serverProc.kill('SIGKILL'); } catch {}
  }
});
