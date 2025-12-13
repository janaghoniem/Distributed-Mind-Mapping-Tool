// ===================================

// server/src/routes/operationRoutes.js
const express = require('express');
const router = express.Router();
const operationController = require('../controllers/operationController');
const operationCleanup = require('../services/operationCleanup');

router.get('/:mapId', operationController.getOperations);
router.get('/:mapId/since/:sequence', operationController.getOperationsSince);
router.get('/:mapId/conflicts', operationController.getConflicts);
router.get('/:mapId/stats', operationController.getOperationStats);
router.get('/operation/:operationId', operationController.getOperation);
router.post('/operation/:operationId/rollback', operationController.rollbackOperation);

// Cleanup endpoints
router.post('/cleanup/manual', async (req, res) => {
  try {
    const result = await operationCleanup.cleanupOldOperations();
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/cleanup/stats', async (req, res) => {
  try {
    const stats = await operationCleanup.getStatistics();
    res.json({ success: true, stats });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Diagnostic endpoint to check operation dates
router.get('/cleanup/diagnose', async (req, res) => {
  try {
    const Operation = require('../models/Operation');
    
    const total = await Operation.countDocuments();
    const sampleOps = await Operation.find().limit(10).lean();
    
    const cutoffDate = new Date(Date.now() - operationCleanup.retentionPeriod * 3600 * 1000);
    
    // Count by date field availability
    const withCreatedAt = await Operation.countDocuments({ createdAt: { $exists: true } });
    const withTimestamp = await Operation.countDocuments({ timestamp: { $exists: true } });
    const olderThanCutoff = await Operation.countDocuments({
      $or: [
        { createdAt: { $exists: true, $lt: cutoffDate } },
        { timestamp: { $exists: true, $lt: cutoffDate } }
      ]
    });
    
    res.json({
      success: true,
      diagnostic: {
        total,
        withCreatedAt,
        withTimestamp,
        cutoffDate: cutoffDate.toISOString(),
        olderThanCutoff,
        sampleOperations: sampleOps.map(op => ({
          operationId: op.operationId,
          createdAt: op.createdAt,
          timestamp: op.timestamp,
          updatedAt: op.updatedAt,
          status: op.status,
          type: op.type
        }))
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;