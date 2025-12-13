// server/src/services/operationCleanup.js
/**
 * Operation Cleanup Service
 * Automatically removes old operation records to prevent database bloat
 */

const Operation = require('../models/Operation');
const logger = require('../utils/logger');

class OperationCleanupService {
  constructor() {
    this.cleanupInterval = null;
    this.isRunning = false;
    
    // Configuration - can be set via environment variables
    this.retentionPeriod = parseFloat(process.env.OPERATION_RETENTION_HOURS) || 1; // Default: 1 hour (ideal for production)
    this.cleanupIntervalMs = parseInt(process.env.CLEANUP_INTERVAL_MS) || 5 * 60 * 1000; // Default: 5 minutes
  }

  /**
   * Initialize TTL index on Operation collection
   * MongoDB will automatically delete documents when they expire
   */
  async initializeTTLIndex() {
    try {
      const collection = Operation.collection;
      
      // Create TTL index on createdAt field
      // Documents will be automatically deleted after retention period
      await collection.createIndex(
        { createdAt: 1 },
        { 
          expireAfterSeconds: this.retentionPeriod * 3600, // Convert hours to seconds
          name: 'operation_ttl_index'
        }
      );
      
      logger.info(`✅ TTL index created on operations collection (retention: ${this.retentionPeriod} hours)`);
      
      // Also create index on timestamp field as backup
      await collection.createIndex(
        { timestamp: 1 },
        { 
          expireAfterSeconds: this.retentionPeriod * 3600,
          name: 'operation_timestamp_ttl_index'
        }
      );
      
      logger.info(`✅ TTL index created on operations.timestamp field`);
      
    } catch (error) {
      if (error.code === 85) {
        // Index already exists with different options
        logger.warn('⚠️ TTL index already exists with different options. Dropping and recreating...');
        try {
          await Operation.collection.dropIndex('operation_ttl_index');
          await Operation.collection.dropIndex('operation_timestamp_ttl_index');
          await this.initializeTTLIndex();
        } catch (dropError) {
          logger.error('❌ Error recreating TTL index:', dropError);
        }
      } else {
        logger.error('❌ Error creating TTL index:', error);
        throw error;
      }
    }
  }

  /**
   * Manual cleanup job - removes operations older than retention period
   * This is a backup in case TTL index fails or for manual cleanup
   */
  async cleanupOldOperations() {
    if (this.isRunning) {
      logger.warn('⚠️ Cleanup already in progress, skipping...');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      const cutoffDate = new Date(Date.now() - this.retentionPeriod * 3600 * 1000);
      
      logger.info(`🧹 Starting operation cleanup (removing operations before ${cutoffDate.toISOString()})...`);

      // First, get some sample data to debug
      const sampleOps = await Operation.find().limit(3).lean();
      if (sampleOps.length > 0) {
        logger.info(`📋 Sample operation dates:`, sampleOps.map(op => ({
          id: op.operationId,
          createdAt: op.createdAt,
          timestamp: op.timestamp,
          updatedAt: op.updatedAt
        })));
      }

      // Build query that checks both createdAt and timestamp fields
      // Delete if EITHER field is older than cutoff (whichever exists)
      // This handles:
      // - Operations with both fields (delete if either is old)
      // - Operations with only createdAt
      // - Operations with only timestamp (legacy)
      const query = {
        $or: [
          { createdAt: { $lt: cutoffDate } },
          { timestamp: { $lt: cutoffDate } }
        ]
      };

      // Count how many match before deleting
      const matchingCount = await Operation.countDocuments(query);
      logger.info(`🔍 Found ${matchingCount} operations matching cleanup criteria`);

      if (matchingCount === 0) {
        logger.info(`ℹ️  No operations older than ${this.retentionPeriod} hour(s) found`);
      }

      // Delete operations older than retention period
      const result = await Operation.deleteMany(query);

      const duration = Date.now() - startTime;
      
      logger.info(`✅ Cleanup completed: Deleted ${result.deletedCount} operations in ${duration}ms`);

      // Log statistics
      const totalOps = await Operation.countDocuments();
      logger.info(`📊 Current operation count: ${totalOps}`);

      // Log oldest remaining operation for reference
      const oldestRemaining = await Operation.findOne().sort({ createdAt: 1, timestamp: 1 }).lean();
      if (oldestRemaining) {
        const oldestDate = oldestRemaining.createdAt || oldestRemaining.timestamp;
        const ageInMinutes = Math.floor((Date.now() - new Date(oldestDate).getTime()) / 60000);
        logger.info(`📅 Oldest remaining operation: ${ageInMinutes} minutes old (${oldestDate})`);
      }

      return {
        success: true,
        deletedCount: result.deletedCount,
        duration,
        totalRemaining: totalOps,
        matchingCount
      };

    } catch (error) {
      logger.error('❌ Error during operation cleanup:', error);
      logger.error('Error stack:', error.stack);
      return {
        success: false,
        error: error.message
      };
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Cleanup only failed operations (keeps successful ones for longer)
   */
  async cleanupFailedOperations() {
    try {
      const cutoffDate = new Date(Date.now() - 24 * 3600 * 1000); // 24 hours for failed ops
      
      const query = {
        status: 'failed',
        $or: [
          { createdAt: { $exists: true, $lt: cutoffDate } },
          { timestamp: { $exists: true, $lt: cutoffDate } }
        ]
      };
      
      const result = await Operation.deleteMany(query);

      logger.info(`🧹 Cleaned up ${result.deletedCount} failed operations older than 24 hours`);
      return result.deletedCount;

    } catch (error) {
      logger.error('❌ Error cleaning up failed operations:', error);
      return 0;
    }
  }

  /**
   * Start scheduled cleanup job
   */
  startScheduledCleanup() {
    if (this.cleanupInterval) {
      logger.warn('⚠️ Cleanup job already started');
      return;
    }

    logger.info(`🔄 Starting scheduled cleanup job (interval: ${this.cleanupIntervalMs / 1000}s)`);

    // Run immediately on start
    this.cleanupOldOperations();

    // Then run at interval
    this.cleanupInterval = setInterval(() => {
      this.cleanupOldOperations();
      // Also cleanup failed operations separately
      this.cleanupFailedOperations();
    }, this.cleanupIntervalMs);
  }

  /**
   * Stop scheduled cleanup job
   */
  stopScheduledCleanup() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
      logger.info('🛑 Stopped scheduled cleanup job');
    }
  }

  /**
   * Get cleanup statistics
   */
  async getStatistics() {
    try {
      const total = await Operation.countDocuments();
      const byStatus = {
        pending: await Operation.countDocuments({ status: 'pending' }),
        applied: await Operation.countDocuments({ status: 'applied' }),
        failed: await Operation.countDocuments({ status: 'failed' })
      };

      // Get oldest operation (check both createdAt and timestamp)
      const oldestOp = await Operation.findOne().sort({ createdAt: 1, timestamp: 1 }).lean();
      const newestOp = await Operation.findOne().sort({ createdAt: -1, timestamp: -1 }).lean();

      const oldestDate = oldestOp ? (oldestOp.createdAt || oldestOp.timestamp) : null;
      const newestDate = newestOp ? (newestOp.createdAt || newestOp.timestamp) : null;
      
      // Calculate age of oldest operation
      let oldestAgeMinutes = null;
      if (oldestDate) {
        oldestAgeMinutes = Math.floor((Date.now() - new Date(oldestDate).getTime()) / 60000);
      }

      // Count operations older than retention period
      const cutoffDate = new Date(Date.now() - this.retentionPeriod * 3600 * 1000);
      const oldOpsCount = await Operation.countDocuments({
        $or: [
          { createdAt: { $exists: true, $lt: cutoffDate } },
          { timestamp: { $exists: true, $lt: cutoffDate } }
        ]
      });

      return {
        total,
        byStatus,
        retentionPeriodHours: this.retentionPeriod,
        oldestOperation: oldestDate,
        oldestAgeMinutes,
        newestOperation: newestDate,
        operationsOlderThanRetention: oldOpsCount,
        isScheduled: this.cleanupInterval !== null,
        nextCleanupIn: this.cleanupInterval ? Math.floor(this.cleanupIntervalMs / 1000) : null
      };

    } catch (error) {
      logger.error('❌ Error getting cleanup statistics:', error);
      return null;
    }
  }
}

// Export singleton instance
module.exports = new OperationCleanupService();

