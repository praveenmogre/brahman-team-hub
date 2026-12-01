const { MongoClient } = require('mongodb');

const ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const HTTP_URL_REGEX = /^https?:\/\//i;
const MAX_FILE_DATAURL_CHARS = 2_150_000; // ~1.5 MB binary after base64 overhead
const MAX_TOTAL_FILES_CHARS = 8_500_000; // Keep single doc safely below MongoDB 16 MB limit
const MAX_CAS_RETRIES = 15;
const APPEND_COLLECTIONS = new Set(['messages', 'directMessages', 'roster', 'projects', 'channels']);
const SHARED_KEYS = [
  'roster', 'projects', 'tasks', 'tracksheets', 'channels',
  'messages', 'directMessages', 'meetings', 'announcements',
  'files', 'notes', 'notifications'
];

let cachedClient = null;
let cachedDb = null;
let cachedDbName = null;
let mockCollection = null;

// Isolated in-memory fallback used when MONGODB_URI is unset (local dev & unit tests)
let memoryDoc = null;

function resolveDbName(env = process.env) {
  return env.DB_NAME || (env.VERCEL_ENV === 'preview' ? 'brahman_hub_preview' : 'brahman_hub');
}

function _resetMemoryState() {
  memoryDoc = null;
}

function _setMockCollection(col) {
  mockCollection = col;
}

async function getCollection() {
  if (mockCollection) return mockCollection;
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  const dbName = resolveDbName();
  if (cachedDb && cachedDbName === dbName) {
    return cachedDb.collection('workspace');
  }
  if (!cachedClient) {
    cachedClient = new MongoClient(uri, {
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 5000
    });
    await cachedClient.connect();
  }
  cachedDbName = dbName;
  cachedDb = cachedClient.db(dbName);
  return cachedDb.collection('workspace');
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function getActor(state, actorId) {
  if (!actorId || !state || !Array.isArray(state.roster)) return null;
  return state.roster.find(u => u && u.id === actorId) || null;
}

function isHostOrTeacher(actor) {
  return Boolean(actor && (actor.role === 'Host' || actor.role === 'Teacher'));
}

function clampXp(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(999999, Math.round(n)));
}

function validateId(id, label = 'id') {
  if (typeof id !== 'string' || !ID_REGEX.test(id)) {
    const err = new Error(`Invalid ${label}`);
    err.status = 400;
    throw err;
  }
}

function validateStateItems(state) {
  if (!state || typeof state !== 'object') {
    const err = new Error('Invalid state payload');
    err.status = 400;
    throw err;
  }
  for (const key of SHARED_KEYS) {
    if (state[key] === undefined) continue;
    if (!Array.isArray(state[key])) {
      const err = new Error(`Collection ${key} must be an array`);
      err.status = 400;
      throw err;
    }
    for (const item of state[key]) {
      if (!item || typeof item !== 'object') {
        const err = new Error(`Invalid item in ${key}`);
        err.status = 400;
        throw err;
      }
      validateId(item.id, `${key}.id`);
    }
  }
  if (Array.isArray(state.roster)) {
    const seenNames = new Set();
    let adminCount = 0;
    for (const u of state.roster) {
      if (!u.name || typeof u.name !== 'string' || !u.name.trim()) {
        const err = new Error('Member name is required');
        err.status = 400;
        throw err;
      }
      const norm = u.name.trim().toLowerCase();
      if (seenNames.has(norm)) {
        const err = new Error(`Duplicate member name: ${u.name}`);
        err.status = 400;
        throw err;
      }
      seenNames.add(norm);
      if (!['Host', 'Teacher', 'Member'].includes(u.role)) {
        const err = new Error(`Invalid role for ${u.name}`);
        err.status = 400;
        throw err;
      }
      if (u.role === 'Host' || u.role === 'Teacher') adminCount++;
      u.xp = clampXp(u.xp);
    }
    if (state.roster.length > 0 && adminCount === 0) {
      const err = new Error('Cannot remove or demote the last Host or Teacher');
      err.status = 400;
      throw err;
    }
  }
  if (Array.isArray(state.files)) {
    let totalDataChars = 0;
    for (const f of state.files) {
      if (f.url && !HTTP_URL_REGEX.test(String(f.url))) {
        const err = new Error('File URL must start with http:// or https://');
        err.status = 400;
        throw err;
      }
      if (f.dataUrl) {
        if (typeof f.dataUrl !== 'string' || f.dataUrl.length > MAX_FILE_DATAURL_CHARS) {
          const err = new Error('File exceeds 1.5 MB limit');
          err.status = 413;
          throw err;
        }
        totalDataChars += f.dataUrl.length;
      }
    }
    if (totalDataChars > MAX_TOTAL_FILES_CHARS) {
      const err = new Error('Total embedded file storage limit (8 MB) reached. Use Google Drive links for larger files.');
      err.status = 413;
      throw err;
    }
  }
}

function forbidden(msg) {
  const err = new Error(msg);
  err.status = 403;
  return err;
}

function authorizeAndSanitizeOps(baseState, ops, actorId) {
  const actor = getActor(baseState, actorId);
  if (!actor) {
    throw forbidden('Active team member profile required (X-Actor-Id)');
  }
  const privileged = isHostOrTeacher(actor);

  for (const [key, delta] of Object.entries(ops || {})) {
    if (!SHARED_KEYS.includes(key)) {
      const err = new Error(`Unknown collection: ${key}`);
      err.status = 400;
      throw err;
    }
    const existingArr = Array.isArray(baseState[key]) ? baseState[key] : [];
    const existingById = new Map(existingArr.filter(Boolean).map(x => [x.id, x]));
    const upserts = Array.isArray(delta.upserts) ? delta.upserts : [];
    const deletes = Array.isArray(delta.deletes) ? delta.deletes : [];

    for (const delId of deletes) {
      validateId(delId, `${key}.delete`);
      const existing = existingById.get(delId);
      if (!existing) continue;
      if (!privileged) {
        if (key === 'announcements' || key === 'projects' || key === 'roster' || key === 'channels') {
          throw forbidden(`Only Host or Teacher can delete ${key}`);
        }
        if (key === 'tracksheets' && existing.ownerId !== actorId) {
          throw forbidden('Cannot delete another member TrackSheet');
        }
        if (key === 'tasks' && existing.createdBy !== actorId && existing.assignee !== actorId) {
          throw forbidden('Cannot delete another member task');
        }
        if ((key === 'messages' || key === 'directMessages') && existing.senderId !== actorId) {
          throw forbidden('Cannot delete another member message');
        }
        if (key === 'files' && existing.uploadedBy !== actorId) {
          throw forbidden('Cannot delete another member file');
        }
        if (key === 'notes' && existing.authorId !== actorId) {
          throw forbidden('Cannot delete another member note');
        }
        if (key === 'meetings' && existing.hostId !== actorId) {
          throw forbidden('Cannot cancel another member meeting');
        }
      }
    }

    for (const item of upserts) {
      if (!item || typeof item !== 'object') {
        const err = new Error(`Invalid item in ${key}`);
        err.status = 400;
        throw err;
      }
      validateId(item.id, `${key}.id`);
      const existing = existingById.get(item.id);

      if (key === 'files') {
        if (item.url && !HTTP_URL_REGEX.test(String(item.url))) {
          const err = new Error('File URL must start with http:// or https://');
          err.status = 400;
          throw err;
        }
        if (item.dataUrl && String(item.dataUrl).length > MAX_FILE_DATAURL_CHARS) {
          const err = new Error('File exceeds 1.5 MB limit');
          err.status = 413;
          throw err;
        }
      }

      if (privileged) continue;

      // Student / Member restrictions
      if (key === 'announcements' || key === 'roster' || key === 'channels') {
        throw forbidden(`Only Host or Teacher can modify ${key}`);
      }
      if (key === 'projects' && existing) {
        throw forbidden('Only Host or Teacher can modify existing projects');
      }
      if (key === 'tracksheets') {
        if (existing && existing.ownerId !== actorId) {
          throw forbidden('Cannot modify another member TrackSheet');
        }
        if (!existing && item.ownerId !== actorId) {
          throw forbidden('Cannot create a TrackSheet for another member');
        }
        const prevSteps = new Map(((existing && existing.steps) || []).map(s => [s.id, s]));
        for (const st of (item.steps || [])) {
          validateId(st.id, 'tracksheets.steps.id');
          const prev = prevSteps.get(st.id);
          const hadApproval = Boolean(prev && prev.mentorApproved);
          if (st.mentorApproved && !hadApproval) {
            throw forbidden('Only Host or Teacher can verify TrackSheet steps');
          }
          if (prev && st.mentorNote !== prev.mentorNote && (st.mentorNote || prev.mentorNote)) {
            throw forbidden('Only Host or Teacher can edit mentor feedback');
          }
          // Auto-clear verification if student unticks or edits title/phase
          if (prev && prev.mentorApproved && (!st.covered || st.title !== prev.title || st.phase !== prev.phase)) {
            st.mentorApproved = false;
          }
        }
      }
      if (key === 'tasks') {
        if (!existing && item.createdBy !== actorId) {
          throw forbidden('Forged task creator');
        }
        if (existing && existing.assignee !== actorId && existing.createdBy !== actorId) {
          throw forbidden('Cannot modify task assigned to another member');
        }
      }
      if (key === 'messages' || key === 'directMessages') {
        if (!existing) {
          if (item._reactionPatch) continue;
          if (item.senderId !== actorId) throw forbidden('Cannot forge message sender');
          if (key === 'directMessages') {
            const expectedThread = [item.senderId, item.receiverId].sort().join('__');
            if (item.threadId !== expectedThread) throw forbidden('Invalid DM threadId');
          }
        } else {
          // Existing message: only allow reaction updates or sender editing own text
          if (item.senderId !== existing.senderId) throw forbidden('Cannot alter message sender');
          if (item.text !== existing.text && existing.senderId !== actorId) {
            throw forbidden('Cannot edit another member message');
          }
        }
      }
      if (key === 'files') {
        if (!existing && item.uploadedBy !== actorId) throw forbidden('Forged file uploader');
        if (existing && existing.uploadedBy !== actorId) throw forbidden('Cannot overwrite another member file');
      }
      if (key === 'notes') {
        if (!existing && item.authorId !== actorId) throw forbidden('Forged note author');
        if (existing && existing.authorId !== actorId) throw forbidden('Cannot edit another member note');
      }
      if (key === 'meetings') {
        if (!existing) {
          if (item._attendancePatch) continue;
          if (item.hostId !== actorId) throw forbidden('Forged meeting host');
        } else if (existing.hostId !== actorId) {
          // Members may only toggle their own attendance on others' meetings
          if (item.title !== existing.title || item.date !== existing.date || item.time !== existing.time || item.room !== existing.room) {
            throw forbidden('Only meeting host or mentor can edit meeting details');
          }
        }
      }
    }
  }
}

function mergeSubItems(existingItems, incomingItems, deletedIds = [], preserveMentorFn = null) {
  const delSet = new Set(deletedIds || []);
  const existingMap = new Map((existingItems || []).filter(Boolean).map(s => [s.id, s]));
  const incomingMap = new Map((incomingItems || []).filter(Boolean).map(s => [s.id, s]));
  const result = [];
  const seen = new Set();

  for (const inc of (incomingItems || [])) {
    if (!inc || !inc.id || delSet.has(inc.id)) continue;
    seen.add(inc.id);
    const prev = existingMap.get(inc.id);
    if (!prev) {
      result.push(inc);
    } else {
      const prevTs = Number(prev._ts || 0);
      const incTs = Number(inc._ts || 0);
      const chosen = incTs >= prevTs ? clone(inc) : clone(prev);
      if (preserveMentorFn) preserveMentorFn(prev, chosen);
      result.push(chosen);
    }
  }
  // Keep steps/subtasks created concurrently by other users that weren't explicitly deleted
  for (const prev of (existingItems || [])) {
    if (!prev || !prev.id || seen.has(prev.id) || delSet.has(prev.id)) continue;
    if (!incomingMap.has(prev.id)) {
      result.push(prev);
    }
  }
  return result;
}

function mergeReactions(existingItem, incomingItem, actorId) {
  const merged = clone(existingItem.reactions || {});
  if (incomingItem._reactionPatch && incomingItem._reactionPatch.emoji) {
    const { emoji, active } = incomingItem._reactionPatch;
    const list = new Set(Array.isArray(merged[emoji]) ? merged[emoji] : []);
    if (active) list.add(actorId);
    else list.delete(actorId);
    if (list.size === 0) delete merged[emoji];
    else merged[emoji] = [...list];
    return merged;
  }
  // Fallback when full reactions object is sent: only reconcile actorId's entries
  const incReactions = incomingItem.reactions || {};
  const allEmojis = new Set([...Object.keys(merged), ...Object.keys(incReactions)]);
  for (const emoji of allEmojis) {
    const existingSet = new Set(Array.isArray(merged[emoji]) ? merged[emoji] : []);
    const incList = Array.isArray(incReactions[emoji]) ? incReactions[emoji] : [];
    if (incList.includes(actorId)) {
      existingSet.add(actorId);
    } else if (Object.prototype.hasOwnProperty.call(incReactions, emoji) && incList.length === 0) {
      existingSet.delete(actorId);
    }
    if (existingSet.size === 0) delete merged[emoji];
    else merged[emoji] = [...existingSet];
  }
  return merged;
}

function applyDeltaOps(baseState, ops, actorId) {
  const next = clone(baseState || {});
  const xpDeltas = new Map();

  for (const [key, delta] of Object.entries(ops || {})) {
    let arr = Array.isArray(next[key]) ? [...next[key]] : [];
    const deletes = new Set(delta.deletes || []);
    if (deletes.size > 0) {
      arr = arr.filter(item => !item || !deletes.has(item.id));
    }

    for (const rawItem of (delta.upserts || [])) {
      if (!rawItem || !rawItem.id) continue;
      const item = clone(rawItem);
      const idx = arr.findIndex(x => x && x.id === item.id);
      const existing = idx > -1 ? arr[idx] : null;

      if (key === 'files' && existing && existing.dataUrl && !item.dataUrl && item.hasData) {
        item.dataUrl = existing.dataUrl;
      }

      if (key === 'tracksheets' && existing) {
        const deletedStepIds = item._deletedStepIds || [];
        delete item._deletedStepIds;
        const prevStepMap = new Map((existing.steps || []).map(s => [s.id, s]));
        item.steps = mergeSubItems(existing.steps, item.steps, deletedStepIds);

        // Award/revert XP safely on server when a step's covered flag flips
        let deltaXp = 0;
        for (const st of item.steps) {
          const prev = prevStepMap.get(st.id);
          if (prev && Boolean(prev.covered) !== Boolean(st.covered)) {
            deltaXp += st.covered ? 50 : -50;
          } else if (!prev && st.covered) {
            deltaXp += 50;
          }
        }
        if (deltaXp !== 0 && item.ownerId) {
          xpDeltas.set(item.ownerId, (xpDeltas.get(item.ownerId) || 0) + deltaXp);
        }
      } else if (key === 'tracksheets' && !existing) {
        delete item._deletedStepIds;
      }

      if (key === 'tasks' && existing) {
        const deletedSubIds = item._deletedSubtaskIds || [];
        delete item._deletedSubtaskIds;
        item.subtasks = mergeSubItems(existing.subtasks, item.subtasks, deletedSubIds);
      } else if (key === 'tasks' && !existing) {
        delete item._deletedSubtaskIds;
      }

      if ((key === 'messages' || key === 'directMessages') && existing) {
        item.reactions = mergeReactions(existing, item, actorId);
        delete item._reactionPatch;
      } else if (key === 'messages' || key === 'directMessages') {
        if (item._reactionPatch) continue;
        delete item._reactionPatch;
      }

      if (key === 'meetings' && existing && actorId) {
        delete item._attendancePatch;
        const actor = getActor(next, actorId);
        if (!isHostOrTeacher(actor) && existing.hostId !== actorId) {
          const prevAtt = new Set(existing.attendees || []);
          const incAtt = new Set(item.attendees || []);
          if (incAtt.has(actorId)) prevAtt.add(actorId);
          else prevAtt.delete(actorId);
          item.attendees = [...prevAtt];
        }
      } else if (key === 'meetings') {
        if (item._attendancePatch) continue;
        delete item._attendancePatch;
      }

      if (idx > -1) {
        arr[idx] = item;
      } else if (APPEND_COLLECTIONS.has(key)) {
        arr.push(item);
      } else {
        arr.unshift(item);
      }
    }
    next[key] = arr;
  }

  if (xpDeltas.size > 0 && Array.isArray(next.roster)) {
    for (const u of next.roster) {
      if (xpDeltas.has(u.id)) {
        u.xp = clampXp((u.xp || 0) + xpDeltas.get(u.id));
      }
    }
  }

  return next;
}

function projectStateForClient(state, { actorId = null, includeBackup = false } = {}) {
  if (!state) return null;
  const out = clone(state);
  if (!includeBackup) {
    if (Array.isArray(out.directMessages)) {
      out.directMessages = actorId
        ? out.directMessages.filter(m => m && (m.senderId === actorId || m.receiverId === actorId))
        : [];
    }
    if (Array.isArray(out.files)) {
      out.files = out.files.map(f => {
        if (!f) return f;
        const copy = Object.assign({}, f);
        if (copy.dataUrl) {
          copy.hasData = true;
          delete copy.dataUrl;
        }
        return copy;
      });
    }
  }
  return out;
}

async function readDoc(col) {
  if (col) {
    return await col.findOne({ id: 'main_hub' });
  }
  return memoryDoc ? clone(memoryDoc) : null;
}

async function getStateHandler({ actorId = null, sinceVersion = null, backup = false } = {}) {
  const col = await getCollection();
  const source = col ? 'mongodb' : 'memory';

  if (sinceVersion !== null && sinceVersion !== undefined && sinceVersion !== '') {
    const parsedVer = Number(sinceVersion);
    const verDoc = col
      ? await col.findOne({ id: 'main_hub' }, { projection: { version: 1 } })
      : (memoryDoc ? { version: memoryDoc.version || 1 } : null);
    if (verDoc && Number.isFinite(parsedVer) && Number(verDoc.version || 1) === parsedVer) {
      return {
        status: 200,
        body: { success: true, source, unchanged: true, version: verDoc.version || 1 }
      };
    }
  }

  const doc = await readDoc(col);
  if (!doc || !doc.state) {
    return {
      status: 200,
      body: { success: true, source, initialized: false, version: 0, data: null }
    };
  }

  if (backup) {
    const actor = getActor(doc.state, actorId);
    if (!isHostOrTeacher(actor)) {
      throw forbidden('Only Host or Teacher can export a full backup');
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      source,
      initialized: true,
      version: doc.version || 1,
      data: projectStateForClient(doc.state, { actorId, includeBackup: backup })
    }
  };
}

async function mutateWithRetry({ actorId = null, seedState = null, ops = null, fullState = null }) {
  const col = await getCollection();
  const source = col ? 'mongodb' : 'memory';

  // Mode 1: Idempotent initial seeding
  if (seedState) {
    validateStateItems(seedState);
    if (col) {
      await col.updateOne(
        { id: 'main_hub' },
        { $setOnInsert: { id: 'main_hub', version: 1, state: seedState, updatedAt: new Date() } },
        { upsert: true }
      );
      const doc = await col.findOne({ id: 'main_hub' });
      return {
        status: 200,
        body: {
          success: true,
          source,
          version: doc.version || 1,
          message: 'MongoDB Atlas Ready',
          data: projectStateForClient(doc.state, { actorId })
        }
      };
    }
    if (!memoryDoc) {
      memoryDoc = { id: 'main_hub', version: 1, state: clone(seedState), updatedAt: new Date() };
    }
    return {
      status: 200,
      body: {
        success: true,
        source,
        version: memoryDoc.version,
        message: 'Seeded memory',
        data: projectStateForClient(memoryDoc.state, { actorId })
      }
    };
  }

  // Mode 2 & 3: CAS retry loop
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
    const doc = await readDoc(col);
    const hasNumericVersion = Boolean(doc && typeof doc.version === 'number' && Number.isFinite(doc.version));
    const currentVersion = doc ? (hasNumericVersion ? doc.version : 1) : 0;
    const newVer = currentVersion + 1;
    const baseState = doc && doc.state ? doc.state : {};

    let nextState;
    if (ops) {
      authorizeAndSanitizeOps(baseState, ops, actorId);
      nextState = applyDeltaOps(baseState, ops, actorId);
    } else if (fullState) {
      if (doc && doc.state && Array.isArray(doc.state.roster) && doc.state.roster.length > 0) {
        const actor = getActor(doc.state, actorId);
        if (!isHostOrTeacher(actor)) {
          throw forbidden('Only Host or Teacher can perform a full workspace restore');
        }
      }
      nextState = clone(fullState);
    } else {
      const err = new Error('Missing ops or fullState');
      err.status = 400;
      throw err;
    }

    validateStateItems(nextState);

    if (col) {
      if (doc) {
        const filter = hasNumericVersion
          ? { id: 'main_hub', version: doc.version }
          : (doc.version === undefined || doc.version === null)
            ? { id: 'main_hub', $or: [{ version: { $exists: false } }, { version: null }] }
            : { id: 'main_hub', version: doc.version };
        const updateRes = await col.updateOne(
          filter,
          { $set: { state: nextState, version: newVer, updatedAt: new Date() } }
        );
        if (updateRes.matchedCount === 1) {
          return {
            status: 200,
            body: {
              success: true,
              source,
              version: newVer,
              message: '🟢 Live synced with MongoDB Atlas',
              data: projectStateForClient(nextState, { actorId })
            }
          };
        }
      } else {
        const updateRes = await col.updateOne(
          { id: 'main_hub' },
          { $setOnInsert: { id: 'main_hub', version: 1, state: nextState, updatedAt: new Date() } },
          { upsert: true }
        );
        if (updateRes.upsertedCount === 1) {
          return {
            status: 200,
            body: {
              success: true,
              source,
              version: 1,
              message: '🟢 Live synced with MongoDB Atlas',
              data: projectStateForClient(nextState, { actorId })
            }
          };
        }
      }
      // Version conflict -> retry loop
      continue;
    }

    // Memory mode
    memoryDoc = { id: 'main_hub', version: newVer, state: nextState, updatedAt: new Date() };
    return {
      status: 200,
      body: {
        success: true,
        source,
        version: newVer,
        message: 'Saved to memory (MONGODB_URI not set)',
        data: projectStateForClient(nextState, { actorId })
      }
    };
  }

  const conflictErr = new Error('Concurrent write conflict; please retry');
  conflictErr.status = 409;
  throw conflictErr;
}

async function getFileHandler({ fileId, actorId = null }) {
  validateId(fileId, 'fileId');
  const col = await getCollection();
  const doc = await readDoc(col);
  if (!doc || !doc.state) {
    const err = new Error('Workspace not initialized');
    err.status = 404;
    throw err;
  }
  const actor = getActor(doc.state, actorId);
  if (!actor) {
    throw forbidden('Active team member profile required');
  }
  const file = (doc.state.files || []).find(f => f && f.id === fileId);
  if (!file) {
    const err = new Error('File not found');
    err.status = 404;
    throw err;
  }
  return { status: 200, body: { success: true, file } };
}

async function getHealthHandler() {
  const col = await getCollection();
  return {
    status: 200,
    body: {
      status: 'online',
      platform: process.env.VERCEL ? 'Vercel Serverless' : 'Node Express',
      database: col ? `MongoDB Atlas Connected (${resolveDbName()})` : 'Local / In-Memory Mode',
      timestamp: new Date()
    }
  };
}

module.exports = {
  SHARED_KEYS,
  resolveDbName,
  getStateHandler,
  mutateWithRetry,
  getFileHandler,
  getHealthHandler,
  _resetMemoryState,
  _setMockCollection
};
