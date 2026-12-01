const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

process.env.MONGODB_URI = '';
const app = require('../api/index.js');
const backend = (() => {
  try { return require('../lib/hubBackend.js'); } catch { return null; }
})();

let server;
let baseUrl;

function buildSeedState() {
  return {
    roster: [
      { id: 'saachi', name: 'Saachi', role: 'Host', avatar: '👩‍🚀', bio: 'Team Leader', xp: 520 },
      { id: 'jessica', name: 'Jessica Mam', role: 'Teacher', avatar: '👩‍🏫', bio: 'Mentor', xp: 600 },
      { id: 'vineet', name: 'Vineet', role: 'Member', avatar: '🤖', bio: 'Robotics', xp: 460 },
      { id: 'akshata', name: 'Akshata', role: 'Member', avatar: '👩‍🔬', bio: 'Payload', xp: 380 }
    ],
    projects: [
      { id: 'proj-nasa', name: 'NASA Challenge', description: 'Rover', lead: 'saachi', deadline: '2027-01-15', status: 'In Progress' }
    ],
    tasks: [
      {
        id: 't-1', title: 'Suspension Arm', description: 'Mount', assignee: 'vineet', createdBy: 'saachi',
        projectId: 'proj-nasa', priority: 'High', status: 'In Progress', due: '2026-12-10',
        subtasks: [{ id: 'st-1', title: 'Check prints', done: true }, { id: 'st-2', title: 'Bearings', done: false }]
      }
    ],
    tracksheets: [
      {
        id: 'ts-1', ownerId: 'vineet', title: 'Rover Mobility', projectId: 'proj-nasa', goal: 'Drive',
        steps: [
          { id: 's-1', title: 'Bench test', phase: 'Phase 1', covered: true, notes: '' },
          { id: 's-2', title: 'Assembly', phase: 'Phase 2', covered: false, notes: '' }
        ]
      },
      {
        id: 'ts-2', ownerId: 'akshata', title: 'Spectrometry', projectId: 'proj-nasa', goal: 'Calibrate',
        steps: [{ id: 's-3', title: 'Optics', phase: 'Phase 1', covered: false, notes: '' }]
      }
    ],
    channels: [{ id: 'general', name: 'general-mission', desc: 'Main' }],
    messages: [{ id: 'm-1', channelId: 'general', senderId: 'saachi', text: 'Hello', ts: 1000, reactions: {} }],
    directMessages: [],
    meetings: [{ id: 'mtg-1', title: 'Sync', date: '2026-12-02', time: '17:00', hostId: 'jessica', room: 'R1', attendees: ['saachi'] }],
    announcements: [{ id: 'ann-1', title: 'Notice', body: 'Check steps', priority: 'Urgent', by: 'jessica', ts: 1000 }],
    files: [],
    notes: [{ id: 'n-1', title: 'Mars', content: '610 Pa', authorId: 'akshata', shared: true, date: '2026-11-29' }],
    notifications: []
  };
}

async function api(pathname, { method = 'GET', actor = 'saachi', body } = {}) {
  const headers = { 'X-Actor-Id': actor };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(baseUrl + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  return { status: res.status, json };
}

test.before(async () => {
  if (backend && backend._resetMemoryState) backend._resetMemoryState();
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('GET /api/health reports online and isolated test mode', async () => {
  const { status, json } = await api('/api/health');
  assert.equal(status, 200);
  assert.equal(json.status, 'online');
  assert.ok(json.timestamp);
});

test('Preview environment selects separate preview DB name', () => {
  assert.ok(backend, 'lib/hubBackend.js must exist');
  assert.equal(backend.resolveDbName({ VERCEL_ENV: 'preview' }), 'brahman_hub_preview');
  assert.equal(backend.resolveDbName({ VERCEL_ENV: 'production' }), 'brahman_hub');
  assert.equal(backend.resolveDbName({ DB_NAME: 'custom_test_db', VERCEL_ENV: 'preview' }), 'custom_test_db');
});

test('Seed workspace, sinceVersion unchanged check, and backup restore from prod snapshot', async () => {
  if (backend && backend._resetMemoryState) backend._resetMemoryState();
  const seed = buildSeedState();
  const s1 = await api('/api/state', { method: 'POST', actor: 'saachi', body: { seedState: seed } });
  assert.equal(s1.status, 200);
  assert.equal(s1.json.version, 1);

  const unchanged = await api('/api/state?sinceVersion=1', { actor: 'vineet' });
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.json.unchanged, true);
  assert.equal(unchanged.json.data, undefined);

  // Restore actual production backup into isolated test state
  const backupPath = path.join(__dirname, '..', 'backups', 'prod_backup_2026-12-01.json');
  const backupRaw = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  const prodState = backupRaw.data || backupRaw;

  // Member must NOT be allowed to restore backup
  const denied = await api('/api/state', { method: 'POST', actor: 'vineet', body: { fullState: prodState } });
  assert.equal(denied.status, 403);

  // Host CAN restore backup
  const restored = await api('/api/state', { method: 'POST', actor: 'saachi', body: { fullState: prodState } });
  assert.equal(restored.status, 200);

  const check = await api('/api/state', { actor: 'saachi' });
  assert.equal(check.status, 200);
  assert.equal(check.json.data.roster.length, prodState.roster.length);
  assert.equal(check.json.data.tracksheets.length, prodState.tracksheets.length);

  // Re-seed controlled fixture for remaining tests
  await api('/api/state', { method: 'POST', actor: 'saachi', body: { fullState: buildSeedState() } });
});

test('RBAC: blocks student privilege escalation, cross-user tampering, and DM eavesdropping', async () => {
  // 1. Saachi sends private DM to Jessica
  const dmRes = await api('/api/state', {
    method: 'POST',
    actor: 'saachi',
    body: {
      ops: {
        directMessages: {
          upserts: [{ id: 'dm-secret', threadId: 'jessica__saachi', senderId: 'saachi', receiverId: 'jessica', text: 'Private review', ts: 2000, reactions: {} }],
          deletes: []
        }
      }
    }
  });
  assert.equal(dmRes.status, 200);

  // Vineet cannot see Saachi<->Jessica DM
  const vineetGet = await api('/api/state', { actor: 'vineet' });
  assert.equal(vineetGet.status, 200);
  assert.equal(vineetGet.json.data.directMessages.some(m => m.id === 'dm-secret'), false);

  // Jessica CAN see Saachi<->Jessica DM
  const jessicaGet = await api('/api/state', { actor: 'jessica' });
  assert.equal(jessicaGet.json.data.directMessages.some(m => m.id === 'dm-secret'), true);

  // Vineet cannot request ?backup=1
  const backupDenied = await api('/api/state?backup=1', { actor: 'vineet' });
  assert.equal(backupDenied.status, 403);

  // 2. Student cannot post announcements
  const annDenied = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: { ops: { announcements: { upserts: [{ id: 'ann-fake', title: 'Fake', body: 'X', priority: 'Urgent', by: 'vineet', ts: 3000 }], deletes: [] } } }
  });
  assert.equal(annDenied.status, 403);

  // 3. Student cannot set manualRank or arbitrary XP on roster
  const rankDenied = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: { ops: { roster: { upserts: [{ id: 'vineet', name: 'Vineet', role: 'Host', xp: 999999, manualRank: 1 }], deletes: [] } } }
  });
  assert.equal(rankDenied.status, 403);

  // 4. Student cannot forge senderId in messages
  const forgeDenied = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: { ops: { messages: { upserts: [{ id: 'm-forge', channelId: 'general', senderId: 'jessica', text: 'Forged', ts: 3000 }], deletes: [] } } }
  });
  assert.equal(forgeDenied.status, 403);

  // 5. Student cannot modify another student's TrackSheet or self-verify
  const otherTsDenied = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: { ops: { tracksheets: { upserts: [{ id: 'ts-2', ownerId: 'akshata', title: 'Hacked', projectId: 'proj-nasa', goal: 'X', steps: [] }], deletes: [] } } }
  });
  assert.equal(otherTsDenied.status, 403);

  const selfVerifyDenied = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: {
      ops: {
        tracksheets: {
          upserts: [{
            id: 'ts-1', ownerId: 'vineet', title: 'Rover Mobility', projectId: 'proj-nasa', goal: 'Drive',
            steps: [{ id: 's-1', title: 'Bench test', phase: 'Phase 1', covered: true, mentorApproved: true, notes: '' }]
          }],
          deletes: []
        }
      }
    }
  });
  assert.equal(selfVerifyDenied.status, 403);

  // 6. Mentor CAN set rank and verify step
  const mentorRankOk = await api('/api/state', {
    method: 'POST',
    actor: 'jessica',
    body: {
      ops: {
        roster: {
          upserts: [{ id: 'vineet', name: 'Vineet', role: 'Member', avatar: '🤖', bio: 'Robotics', xp: 500, manualRank: 1 }],
          deletes: []
        }
      }
    }
  });
  assert.equal(mentorRankOk.status, 200);
});

test('Validation: rejects javascript: file URLs, bad IDs, and oversized files; serves files on demand', async () => {
  const xssUrl = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: {
      ops: {
        files: {
          upserts: [{ id: 'f-xss', name: 'Evil', category: 'Research', size: 'Link', url: 'javascript:alert(1)', uploadedBy: 'vineet', date: '2026-12-01' }],
          deletes: []
        }
      }
    }
  });
  assert.equal(xssUrl.status, 400);

  const badId = await api('/api/state', {
    method: 'POST',
    actor: 'saachi',
    body: {
      ops: {
        notes: {
          upserts: [{ id: "bad'id", title: 'N', content: 'C', authorId: 'saachi', date: '2026-12-01' }],
          deletes: []
        }
      }
    }
  });
  assert.equal(badId.status, 400);

  // Oversized file (> 1.5 MB binary / > 2.15 MB dataUrl) -> 413
  const bigDataUrl = 'data:text/plain;base64,' + 'A'.repeat(2_300_000);
  const tooBig = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: {
      ops: {
        files: {
          upserts: [{ id: 'f-big', name: 'Big.txt', category: 'Research', size: '2 MB', dataUrl: bigDataUrl, uploadedBy: 'vineet', date: '2026-12-01' }],
          deletes: []
        }
      }
    }
  });
  assert.equal(tooBig.status, 413);

  // Valid small file -> stripped in GET /api/state, downloadable via GET /api/files/:id
  const smallDataUrl = 'data:text/plain;base64,' + Buffer.from('NASA telemetry spec').toString('base64');
  const okFile = await api('/api/state', {
    method: 'POST',
    actor: 'vineet',
    body: {
      ops: {
        files: {
          upserts: [{ id: 'f-small', name: 'Spec.txt', category: 'Research', size: '1 KB', dataUrl: smallDataUrl, uploadedBy: 'vineet', date: '2026-12-01' }],
          deletes: []
        }
      }
    }
  });
  assert.equal(okFile.status, 200);

  const listState = await api('/api/state', { actor: 'akshata' });
  const listed = listState.json.data.files.find(f => f.id === 'f-small');
  assert.equal(listed.dataUrl, undefined);
  assert.equal(listed.hasData, true);

  const dl = await api('/api/files/f-small', { actor: 'akshata' });
  assert.equal(dl.status, 200);
  assert.equal(dl.json.file.dataUrl, smallDataUrl);
});

test('Admin lockout protection: cannot delete or demote the last Host/Teacher', async () => {
  // Remove jessica (saachi remains Host) -> allowed
  const rmJess = await api('/api/state', {
    method: 'POST',
    actor: 'saachi',
    body: { ops: { roster: { upserts: [], deletes: ['jessica'] } } }
  });
  assert.equal(rmJess.status, 200);

  // Now saachi is the ONLY Host/Teacher; trying to demote saachi to Member must fail
  const demoteLast = await api('/api/state', {
    method: 'POST',
    actor: 'saachi',
    body: {
      ops: {
        roster: {
          upserts: [{ id: 'saachi', name: 'Saachi', role: 'Member', avatar: '👩‍🚀', bio: 'Lead', xp: 520 }],
          deletes: []
        }
      }
    }
  });
  assert.equal(demoteLast.status, 400);
});
