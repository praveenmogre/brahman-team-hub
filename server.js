const express = require('express');
const cors = require('cors');
const path = require('path');
const { MongoClient } = require('mongodb');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname)));

let db = null;

async function connectDB() {
  if (!MONGODB_URI) {
    console.warn('⚠️ MONGODB_URI environment variable not found. Running in offline/in-memory mode.');
    return null;
  }
  try {
    const client = new MongoClient(MONGODB_URI);
    await client.connect();
    console.log('✅ Connected to MongoDB Atlas successfully!');
    db = client.db('brahman_hub');
    return db;
  } catch (err) {
    console.error('❌ MongoDB Atlas Connection Error:', err.message);
    return null;
  }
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

let fallbackState = null;

app.get('/api/state', async (req, res) => {
  try {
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
      source: 'fallback',
      initialized: Boolean(fallbackState),
      data: fallbackState
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/state', async (req, res) => {
  try {
    const body = req.body || {};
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
      if (!fallbackState) fallbackState = body.seedState;
      return res.json({ success: true, source: 'fallback', message: 'Seeded memory', data: fallbackState });
    }

    if (body.ops) {
      if (db) {
        const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
        const merged = applyDeltaOps(doc && doc.state ? doc.state : {}, body.ops);
        await db.collection('workspace').updateOne(
          { id: 'main_hub' },
          { $set: { id: 'main_hub', state: merged, updatedAt: new Date() } },
          { upsert: true }
        );
        fallbackState = merged;
        return res.json({ success: true, source: 'mongodb', message: '🟢 Live synced with MongoDB Atlas', data: merged });
      }
      fallbackState = applyDeltaOps(fallbackState || {}, body.ops);
      return res.json({ success: true, source: 'fallback', message: 'Saved to memory', data: fallbackState });
    }

    const fullState = body.fullState || body;
    fallbackState = fullState;
    if (db) {
      await db.collection('workspace').updateOne(
        { id: 'main_hub' },
        { $set: { id: 'main_hub', state: fullState, updatedAt: new Date() } },
        { upsert: true }
      );
      return res.json({ success: true, source: 'mongodb', message: '🟢 Saved to MongoDB Atlas', data: fullState });
    }
    return res.json({ success: true, source: 'fallback', message: 'Saved to memory (set MONGODB_URI to persist to cloud)', data: fullState });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    database: db ? 'MongoDB Atlas Connected' : 'Local / Offline Mode',
    timestamp: new Date()
  });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`🚀 BRAHMAN Team Hub server running on port ${PORT}`);
  });
});

module.exports = app;
