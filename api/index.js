const express = require('express');
const cors = require('cors');
const { MongoClient } = require('mongodb');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const MONGODB_URI = process.env.MONGODB_URI;
let cachedClient = null;
let cachedDb = null;

async function getDb() {
  if (cachedDb) return cachedDb;
  if (!MONGODB_URI) return null;
  if (!cachedClient) {
    cachedClient = new MongoClient(MONGODB_URI);
    await cachedClient.connect();
  }
  cachedDb = cachedClient.db('brahman_hub');
  return cachedDb;
}

const APPEND_COLLECTIONS = new Set(['messages', 'directMessages', 'roster', 'projects', 'channels']);

function applyDeltaOps(baseState, ops) {
  const next = Object.assign({}, baseState || {});
  for (const [key, delta] of Object.entries(ops || {})) {
    let arr = Array.isArray(next[key]) ? [...next[key]] : [];
    const deletes = new Set(delta.deletes || []);
    if (deletes.size > 0) {
      arr = arr.filter(item => !item || !deletes.has(item.id));
    }
    for (const item of (delta.upserts || [])) {
      if (!item || !item.id) continue;
      const idx = arr.findIndex(x => x && x.id === item.id);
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
  return next;
}

let memoryFallback = null;

// GET /api/state
app.get('/api/state', async (req, res) => {
  try {
    const db = await getDb();
    if (db) {
      const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
      return res.json({
        success: true,
        source: 'mongodb',
        initialized: Boolean(doc && doc.state),
        data: doc && doc.state ? doc.state : null
      });
    }
    return res.json({
      success: true,
      source: 'memory',
      initialized: Boolean(memoryFallback),
      data: memoryFallback
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/state
app.post('/api/state', async (req, res) => {
  try {
    const body = req.body || {};
    const db = await getDb();

    // Mode 1: Seed initial defaults only if workspace does not exist yet
    if (body.seedState) {
      if (db) {
        await db.collection('workspace').updateOne(
          { id: 'main_hub' },
          { $setOnInsert: { id: 'main_hub', state: body.seedState, updatedAt: new Date() } },
          { upsert: true }
        );
        const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
        return res.json({ success: true, source: 'mongodb', message: 'MongoDB Atlas Ready', data: doc ? doc.state : body.seedState });
      }
      if (!memoryFallback) memoryFallback = body.seedState;
      return res.json({ success: true, source: 'memory', message: 'Seeded memory', data: memoryFallback });
    }

    // Mode 2: Item-level concurrent delta merge
    if (body.ops) {
      if (db) {
        const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
        const merged = applyDeltaOps(doc && doc.state ? doc.state : {}, body.ops);
        await db.collection('workspace').updateOne(
          { id: 'main_hub' },
          { $set: { id: 'main_hub', state: merged, updatedAt: new Date() } },
          { upsert: true }
        );
        memoryFallback = merged;
        return res.json({ success: true, source: 'mongodb', message: '🟢 Live synced with MongoDB Atlas', data: merged });
      }
      memoryFallback = applyDeltaOps(memoryFallback || {}, body.ops);
      return res.json({ success: true, source: 'memory', message: 'Saved to memory', data: memoryFallback });
    }

    // Mode 3: Explicit full state replacement (e.g. JSON backup restore)
    const fullState = body.fullState || body;
    memoryFallback = fullState;
    if (db) {
      await db.collection('workspace').updateOne(
        { id: 'main_hub' },
        { $set: { id: 'main_hub', state: fullState, updatedAt: new Date() } },
        { upsert: true }
      );
      return res.json({ success: true, source: 'mongodb', message: '🟢 Saved to MongoDB Atlas', data: fullState });
    }
    return res.json({ success: true, source: 'memory', message: 'Saved to memory (MONGODB_URI not set)', data: fullState });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/health
app.get('/api/health', async (req, res) => {
  try {
    const db = await getDb();
    res.json({
      status: 'online',
      platform: 'Vercel Serverless',
      database: db ? 'MongoDB Atlas Connected' : 'No MONGODB_URI configured',
      timestamp: new Date()
    });
  } catch (err) {
    res.status(500).json({ status: 'error', error: err.message });
  }
});

module.exports = app;
