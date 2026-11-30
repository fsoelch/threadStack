'use strict';
const express = require('express');

function createSyncRouter({ requireAuth }) {
  const router = express.Router();
  router.get('/capabilities', requireAuth, (req, res) => {
    res.json({ idempotentCreate: { version: 1, refTypes: ['todo', 'topic'] }, capturedAt: true,
      linking: { version: 1, modes: ['copy', 'linked'], scopes: ['here', 'everywhere'] } });
  });
  return router;
}

module.exports = { createSyncRouter };
