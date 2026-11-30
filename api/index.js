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

let memoryFallback = null;

// GET /api/state
app.get('/api/state', async (req, res) => {
  try {
    const db = await getDb();
    if (db) {
      const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
      if (doc && doc.state) {
        return res.json({ success: true, source: 'mongodb', data: doc.state });
      }
    }
    return res.json({ success: true, source: 'memory', data: memoryFallback });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/state
app.post('/api/state', async (req, res) => {
  try {
    const state = req.body;
    memoryFallback = state;
    const db = await getDb();
    if (db) {
      await db.collection('workspace').updateOne(
        { id: 'main_hub' },
        { $set: { id: 'main_hub', state, updatedAt: new Date() } },
        { upsert: true }
      );
      return res.json({ success: true, message: 'Saved to MongoDB Atlas' });
    }
    return res.json({ success: true, message: 'Saved to memory (MONGODB_URI not set)' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/health
app.get('/api/health', async (req, res) => {
  const db = await getDb();
  res.json({
    status: 'online',
    platform: 'Vercel Serverless',
    database: db ? 'MongoDB Atlas Connected' : 'No MONGODB_URI configured',
    timestamp: new Date()
  });
});

module.exports = app;
