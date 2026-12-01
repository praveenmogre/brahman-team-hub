const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.MONGODB_URI = '';
const app = require('../api/index.js');
const backend = require('../lib/hubBackend.js');

const USERS = [
  { id: 'saachi', name: 'Saachi', role: 'Host', avatar: '👩‍🚀', xp: 500 },
  { id: 'jessica', name: 'Jessica Mam', role: 'Teacher', avatar: '👩‍🏫', xp: 600 },
  { id: 'akshata', name: 'Akshata', role: 'Member', avatar: '👩‍🔬', xp: 300 },
  { id: 'arushi', name: 'Arushi', role: 'Member', avatar: '👩‍💻', xp: 300 },
  { id: 'shifali', name: 'Shefali', role: 'Member', avatar: '📐', xp: 300 },
  { id: 'anvi', name: 'Anvi', role: 'Member', avatar: '🔬', xp: 300 },
  { id: 'sanvi', name: 'Sanvi', role: 'Member', avatar: '🛰️', xp: 300 },
  { id: 'chandrika', name: 'Chandrika', role: 'Member', avatar: '⚡', xp: 300 },
  { id: 'sainath', name: 'Sainath', role: 'Member', avatar: '🚀', xp: 300 },
  { id: 'vineet', name: 'Vineet', role: 'Member', avatar: '🤖', xp: 300 },
  { id: 'shreenika', name: 'Shreenika', role: 'Member', avatar: '📊', xp: 300 },
  { id: 'ved', name: 'Ved', role: 'Member', avatar: '🛠️', xp: 300 }
];

test('Mocked MongoDB CAS retries on version conflicts without losing concurrent edits', async () => {
  let doc = {
    id: 'main_hub',
    version: 1,
    state: {
      roster: USERS,
      projects: [{ id: 'proj-nasa', name: 'NASA', lead: 'saachi', deadline: '2027-01-15', status: 'In Progress' }],
      tasks: [],
      tracksheets: [],
      channels: [{ id: 'general', name: 'general-mission', desc: 'Main' }],
      messages: [],
      directMessages: [],
      meetings: [],
      announcements: [],
      files: [],
      notes: [],
      notifications: []
    }
  };
  let conflictInjected = 0;
  const mockCol = {
    async findOne() { return JSON.parse(JSON.stringify(doc)); },
    async updateOne(filter, update, opts) {
      if (filter.version !== undefined && conflictInjected < 2) {
        conflictInjected++;
        // Simulate another concurrent writer advancing version in between read & write
        doc.version += 1;
        doc.state.messages.push({ id: 'm-concurrent-' + conflictInjected, channelId: 'general', senderId: 'ved', text: 'Concurrent', ts: 1000 + conflictInjected, reactions: {} });
        return { matchedCount: 0, modifiedCount: 0 };
      }
      if (filter.version !== undefined && filter.version !== doc.version) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      if (update.$set) Object.assign(doc, JSON.parse(JSON.stringify(update.$set)));
      if (update.$inc && update.$inc.version) doc.version += update.$inc.version;
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };

  backend._setMockCollection(mockCol);
  try {
    const res = await backend.mutateWithRetry({
      actorId: 'akshata',
      ops: {
        messages: {
          upserts: [{ id: 'm-akshata-cas', channelId: 'general', senderId: 'akshata', text: 'Hello after CAS', ts: 5000, reactions: {} }],
          deletes: []
        }
      }
    });
    assert.equal(res.status, 200);
    assert.equal(conflictInjected, 2);
    assert.equal(doc.state.messages.some(m => m.id === 'm-concurrent-1'), true);
    assert.equal(doc.state.messages.some(m => m.id === 'm-concurrent-2'), true);
    assert.equal(doc.state.messages.some(m => m.id === 'm-akshata-cas'), true);
  } finally {
    backend._setMockCollection(null);
  }
});

test('12 concurrent users sending chats, reactions, tasks, and polling lose zero updates', async () => {
  backend._resetMemoryState();
  let server;
  await new Promise(resolve => {
    server = http.createServer(app).listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const seed = {
      roster: USERS,
      projects: [{ id: 'proj-nasa', name: 'NASA', lead: 'saachi', deadline: '2027-01-15', status: 'In Progress' }],
      tasks: [{
        id: 't-shared', title: 'Shared Task', description: 'Test', assignee: 'vineet', createdBy: 'saachi',
        projectId: 'proj-nasa', priority: 'High', status: 'In Progress', due: '2026-12-20',
        subtasks: USERS.map((u, idx) => ({ id: 'sub-' + u.id, title: 'Sub ' + idx, done: false }))
      }],
      tracksheets: USERS.map(u => ({
        id: 'ts-' + u.id, ownerId: u.id, title: u.name + ' Track', projectId: 'proj-nasa', goal: 'Goal',
        steps: [
          { id: 'step-a-' + u.id, title: 'Step A', phase: 'P1', covered: false, notes: '' },
          { id: 'step-b-' + u.id, title: 'Step B', phase: 'P2', covered: false, notes: '' }
        ]
      })),
      channels: [{ id: 'general', name: 'general-mission', desc: 'Main' }],
      messages: [{ id: 'm-shared', channelId: 'general', senderId: 'saachi', text: 'React here', ts: 1000, reactions: {} }],
      directMessages: [],
      meetings: [],
      announcements: [],
      files: [],
      notes: [],
      notifications: []
    };

    const seedRes = await fetch(baseUrl + '/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-Id': 'saachi' },
      body: JSON.stringify({ seedState: seed })
    });
    assert.equal(seedRes.status, 200);

    const latencies = [];
    // Run 12 concurrent user sessions in parallel
    await Promise.all(USERS.map(async (u, uIdx) => {
      for (let round = 0; round < 3; round++) {
        // 1. Send channel message
        const t0 = performance.now();
        const msgId = `m-${u.id}-${round}`;
        const r1 = await fetch(baseUrl + '/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Actor-Id': u.id },
          body: JSON.stringify({
            ops: {
              messages: {
                upserts: [{ id: msgId, channelId: 'general', senderId: u.id, text: `Msg ${round} from ${u.name}`, ts: Date.now() + round, reactions: {} }],
                deletes: []
              }
            }
          })
        });
        latencies.push(performance.now() - t0);
        assert.equal(r1.status, 200);

        // 2. Tick own TrackSheet step
        const r2 = await fetch(baseUrl + '/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Actor-Id': u.id },
          body: JSON.stringify({
            ops: {
              tracksheets: {
                upserts: [{
                  id: 'ts-' + u.id, ownerId: u.id, title: u.name + ' Track', projectId: 'proj-nasa', goal: 'Goal',
                  steps: [
                    { id: 'step-a-' + u.id, title: 'Step A', phase: 'P1', covered: true, notes: 'Done', _ts: Date.now() },
                    { id: 'step-b-' + u.id, title: 'Step B', phase: 'P2', covered: round >= 1, notes: '', _ts: Date.now() }
                  ]
                }],
                deletes: []
              }
            }
          })
        });
        assert.equal(r2.status, 200);

        // 3. Toggle own distinct reaction emoji on the SAME shared message
        const emoji = ['👍', '🚀', '❤️', '🔥', '👀', '🎉', '⭐', '💯', '🛸', '🛰️', '⚡', '✅'][uIdx];
        const r3 = await fetch(baseUrl + '/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Actor-Id': u.id },
          body: JSON.stringify({
            ops: {
              messages: {
                upserts: [{
                  id: 'm-shared', channelId: 'general', senderId: 'saachi', text: 'React here', ts: 1000,
                  reactions: { [emoji]: [u.id] }
                }],
                deletes: []
              }
            }
          })
        });
        assert.equal(r3.status, 200);

        // 4. Poll state
        const p = await fetch(baseUrl + '/api/state', { headers: { 'X-Actor-Id': u.id } });
        assert.equal(p.status, 200);
      }
    }));

    const finalRes = await fetch(baseUrl + '/api/state', { headers: { 'X-Actor-Id': 'saachi' } });
    const finalJson = await finalRes.json();
    const finalState = finalJson.data;

    // All 36 new messages + 1 shared message = 37 messages, no duplicates, no losses
    assert.equal(finalState.messages.length, 37);
    assert.equal(new Set(finalState.messages.map(m => m.id)).size, 37);

    // All 12 tracksheets have both steps covered
    for (const u of USERS) {
      const ts = finalState.tracksheets.find(t => t.id === 'ts-' + u.id);
      assert.equal(ts.steps.every(s => s.covered), true, `Expected all steps covered for ${u.name}`);
    }

    // All 12 reaction emojis preserved on m-shared!
    const sharedMsg = finalState.messages.find(m => m.id === 'm-shared');
    assert.equal(Object.keys(sharedMsg.reactions).length, 12);

    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)];
    assert.ok(p95 < 200, `Expected local p95 < 200ms, got ${p95.toFixed(1)}ms`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Legacy MongoDB document without version field upgrades cleanly without 409 and notifies polling clients', async () => {
  const legacyDoc = {
    id: 'main_hub',
    // No version field (simulates pre-CAS production MongoDB document)
    state: {
      roster: USERS,
      projects: [{ id: 'proj-nasa', name: 'NASA', lead: 'saachi', deadline: '2027-01-15', status: 'In Progress' }],
      tasks: [],
      tracksheets: [],
      channels: [{ id: 'general', name: 'general-mission', desc: 'Main' }],
      messages: [],
      directMessages: [],
      meetings: [],
      announcements: [],
      files: [],
      notes: [],
      notifications: []
    }
  };

  function matchesVersionFilter(filter, doc) {
    if (filter.id !== doc.id) return false;
    if (Object.prototype.hasOwnProperty.call(filter, 'version')) {
      return doc.version === filter.version;
    }
    if (Array.isArray(filter.$or)) {
      return filter.$or.some(cond => {
        if (cond.version && cond.version.$exists === false) return doc.version === undefined;
        if (Object.prototype.hasOwnProperty.call(cond, 'version')) return doc.version === cond.version;
        return false;
      });
    }
    return true;
  }

  const mockCol = {
    async findOne(query, opts) {
      if (opts && opts.projection && opts.projection.version === 1) {
        const out = { _id: '1' };
        if (legacyDoc.version !== undefined) out.version = legacyDoc.version;
        return out;
      }
      return JSON.parse(JSON.stringify(legacyDoc));
    },
    async updateOne(filter, update) {
      if (!matchesVersionFilter(filter, legacyDoc)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      if (update.$set) {
        Object.assign(legacyDoc, JSON.parse(JSON.stringify(update.$set)));
      }
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };

  backend._setMockCollection(mockCol);
  try {
    // Initial poll sees version: 1 even though doc.version is missing
    const initPoll = await backend.getStateHandler({ actorId: 'saachi' });
    assert.equal(initPoll.status, 200);
    assert.equal(initPoll.body.version, 1);

    // Arushi creates a meeting -> must succeed (200) and upgrade doc.version to 2 (not 409)
    const createRes = await backend.mutateWithRetry({
      actorId: 'arushi',
      ops: {
        meetings: {
          upserts: [{
            id: 'mtg-demo',
            title: 'demo meeting',
            date: '2026-12-02',
            time: '07:30',
            agenda: 'demo',
            hostId: 'arushi',
            room: 'BrahmanHub-DemoRoom123',
            attendees: ['arushi']
          }],
          deletes: []
        }
      }
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.body.version, 2);
    assert.equal(legacyDoc.version, 2);
    assert.equal(createRes.body.data.meetings.some(m => m.id === 'mtg-demo'), true);

    // Client polling with sinceVersion=1 must immediately receive the new meeting
    const nextPoll = await backend.getStateHandler({ actorId: 'saachi', sinceVersion: 1 });
    assert.equal(nextPoll.status, 200);
    assert.notEqual(nextPoll.body.unchanged, true);
    assert.equal(nextPoll.body.version, 2);
    assert.equal(nextPoll.body.data.meetings.some(m => m.title === 'demo meeting'), true);
  } finally {
    backend._setMockCollection(null);
  }
});
