/**
 * CRDT-based Conflict Resolution Service
 * Vector Clock → Timestamp (LWW) → Deterministic fallback
 */

const Automerge = require('automerge');
const vectorClockService = require('./vectorClock');
const logger = require('../utils/logger');

class ConflictResolver {
  constructor() {
    this.documentCache = new Map();

    this.strategies = {
      LAST_WRITE_WINS: 'lww',
      USER_PRIORITY: 'user_priority',
      SEMANTIC_MERGE: 'semantic',
      CRDT_AUTO: 'crdt_auto'
    };

    this.defaultStrategy = this.strategies.LAST_WRITE_WINS;
  }

  getDocument(mapId) {
    if (!this.documentCache.has(mapId)) {
      const doc = Automerge.init();
      this.documentCache.set(mapId, doc);
      logger.info(`📄 Initialized CRDT document for map: ${mapId}`);
    }
    return this.documentCache.get(mapId);
  }

  /**
   * 🔥 NEW: Vector Clock aware LWW decision
   */
  shouldApplyUpdate(existing, incoming) {
    const vcA = vectorClockService.fromObject(existing.vectorClock || {});
    const vcB = vectorClockService.fromObject(incoming.vectorClock || {});

    const cmp = vectorClockService.compare(vcA, vcB);

    // 1️⃣ Causal dominance
    if (cmp === 'before') return true;
    if (cmp === 'after') return false;

    // 2️⃣ Concurrent → timestamp
    if (incoming.timestamp > existing.timestamp) return true;
    if (incoming.timestamp < existing.timestamp) return false;

    // 3️⃣ Deterministic tie-breaker
    return incoming.userId > existing.userId;
  }

  applyOperation(mapId, operation) {
    try {
      let doc = this.getDocument(mapId);

      const newDoc = Automerge.change(
        doc,
        `${operation.type} by ${operation.userId}`,
        draft => {
          switch (operation.type) {
            case 'NODE_CREATE':
            case 'addNode':
              this._applyNodeCreate(draft, operation);
              break;

            case 'NODE_UPDATE':
            case 'updateNode':
              this._applyNodeUpdate(draft, operation);
              break;

            case 'NODE_DELETE':
            case 'deleteNode':
              this._applyNodeDelete(draft, operation);
              break;
          }

          if (!draft.metadata) draft.metadata = {};
          draft.metadata.lastModified = new Date().toISOString();
          draft.metadata.lastModifiedBy = operation.userId;
        }
      );

      this.documentCache.set(mapId, newDoc);

      return {
        success: true,
        document: newDoc,
        changes: Automerge.getChanges(doc, newDoc)
      };
    } catch (error) {
      logger.error('Error applying operation to CRDT:', error);
      return { success: false, error: error.message };
    }
  }

  _applyNodeCreate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    const nodeId = operation.nodeId;
    draft.nodes[nodeId] = {
      id: nodeId,
      label: operation.node?.label || 'New Node',
      vectorClock: operation.vectorClock || {},
      updatedAt: operation.timestamp,
      isDeleted: false
    };
  }

  _applyNodeUpdate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    if (!draft.nodes[operation.nodeId]) return;

    if (operation.updates?.label !== undefined)
      draft.nodes[operation.nodeId].label = operation.updates.label;

    draft.nodes[operation.nodeId].updatedAt = operation.timestamp;

    if (operation.vectorClock)
      draft.nodes[operation.nodeId].vectorClock = operation.vectorClock;
  }

  _applyNodeDelete(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    if (draft.nodes[operation.nodeId])
      draft.nodes[operation.nodeId].isDeleted = true;
  }
}

module.exports = new ConflictResolver();
