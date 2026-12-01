const express = require('express');
const cors = require('cors');
const hub = require('../lib/hubBackend');

const app = express();
app.use(cors());
app.use(express.json({ limit: '4mb' }));

function getActorId(req) {
  return req.get('x-actor-id') || req.query.actorId || null;
}

app.get('/api/state', async (req, res) => {
  const actorId = getActorId(req);
  try {
    const result = await hub.getStateHandler({
      actorId,
      sinceVersion: req.query.sinceVersion,
      backup: req.query.backup === '1'
    });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[BRAHMAN API]', { route: 'GET /api/state', actorId, error: err.message });
    return res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Internal server error' });
  }
});

app.post('/api/state', async (req, res) => {
  const actorId = getActorId(req);
  try {
    const body = req.body || {};
    const result = await hub.mutateWithRetry({
      actorId,
      seedState: body.seedState || null,
      ops: body.ops || null,
      fullState: body.fullState || (!body.seedState && !body.ops && body.roster ? body : null)
    });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[BRAHMAN API]', { route: 'POST /api/state', actorId, error: err.message });
    return res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Internal server error' });
  }
});

app.get('/api/files/:id', async (req, res) => {
  const actorId = getActorId(req);
  try {
    const result = await hub.getFileHandler({ fileId: req.params.id, actorId });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[BRAHMAN API]', { route: 'GET /api/files/:id', actorId, error: err.message });
    return res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Internal server error' });
  }
});

app.get('/api/health', async (req, res) => {
  try {
    const result = await hub.getHealthHandler();
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[BRAHMAN API]', { route: 'GET /api/health', error: err.message });
    return res.status(500).json({ status: 'error', error: 'Database unavailable' });
  }
});

module.exports = app;
