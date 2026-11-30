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

// Connect to MongoDB Atlas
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

// In-memory fallback if no MongoDB Atlas URI provided
let fallbackState = null;

// GET /api/state - Retrieve full team state
app.get('/api/state', async (req, res) => {
  try {
    if (db) {
      const doc = await db.collection('workspace').findOne({ id: 'main_hub' });
      if (doc && doc.state) {
        return res.json({ success: true, source: 'mongodb', data: doc.state });
      }
    }
    return res.json({ success: true, source: 'fallback', data: fallbackState });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/state - Save full team state
app.post('/api/state', async (req, res) => {
  try {
    const state = req.body;
    fallbackState = state;
    if (db) {
      await db.collection('workspace').updateOne(
        { id: 'main_hub' },
        { $set: { id: 'main_hub', state, updatedAt: new Date() } },
        { upsert: true }
      );
      return res.json({ success: true, message: 'Saved to MongoDB Atlas' });
    }
    return res.json({ success: true, message: 'Saved to memory (set MONGODB_URI to persist to cloud)' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    database: db ? 'MongoDB Atlas Connected' : 'Local / Offline Mode',
    timestamp: new Date()
  });
});

// Serve frontend for all routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Start Server
connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`🚀 BRAHMAN Team Hub server running on port ${PORT}`);
  });
});

module.exports = app;
