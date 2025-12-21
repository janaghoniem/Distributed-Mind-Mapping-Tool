// server/src/services/conflictResolver.js
/**
 * CRDT-based Conflict Resolution Service
 * Implements Automerge CRDT with OT fallback for text operations
 * Fully backward compatible with existing vector clock system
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

            case 'NODE_MOVE':
              this._applyNodeMove(draft, operation);
              break;

            case 'EDGE_CREATE':
            case 'addEdge':
              this._applyEdgeCreate(draft, operation);
              break;

            case 'EDGE_DELETE':
            case 'deleteEdge':
              this._applyEdgeDelete(draft, operation);
              break;

            default:
              logger.warn(`Unknown operation type: ${operation.type}`);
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

  // ✅ NEW FUNCTION: get vectorClock for a node
  getVectorClock(mapId, nodeId) {
    const doc = this.getDocument(mapId);
    const node = doc.nodes?.[nodeId];
    if (!node || !node.vectorClock) return null;
    return node.vectorClock;
  }

  async mergeConcurrentOperations(mapId, operations, options = {}) {
    const {
      strategy = this.defaultStrategy,
      userPriorities = {},
      currentState = null
    } = options;

    try {
      const sortedOps = this._sortOperationsByVectorClock(operations);
      const conflicts = [];
      const resolved = [];

      for (const op of sortedOps) {
        const result = await this._mergeOperation(mapId, op, {
          strategy,
          userPriorities,
          currentState
        });

        if (result.conflict) {
          conflicts.push({
            operation: op,
            reason: result.reason,
            resolution: result.resolution
          });
        }

        resolved.push(result);
      }

      const finalDoc = this.getDocument(mapId);

      return {
        success: true,
        conflicts,
        resolved,
        finalState: this._extractState(finalDoc),
        strategy
      };
    } catch (error) {
      logger.error('Error merging concurrent operations:', error);
      return { success: false, error: error.message };
    }
  }

  async _mergeOperation(mapId, operation, options) {
    const { strategy, userPriorities, currentState } = options;

    const conflict = this._detectConflict(mapId, operation, currentState);

    if (!conflict) {
      const result = this.applyOperation(mapId, operation);
      return { success: result.success, operation, conflict: false };
    }

    let resolution;

    switch (strategy) {
      case this.strategies.LAST_WRITE_WINS:
        resolution = this._resolveLWW(operation, conflict);
        break;

      case this.strategies.USER_PRIORITY:
        resolution = this._resolveUserPriority(operation, conflict, userPriorities);
        break;

      case this.strategies.SEMANTIC_MERGE:
        resolution = this._resolveSemanticMerge(operation, conflict);
        break;

      case this.strategies.CRDT_AUTO:
      default:
        resolution = this._resolveCRDT(operation, conflict);
        break;
    }

    if (!resolution.operation) {
      return {
        success: true,
        operation,
        conflict: true,
        reason: conflict.reason,
        resolution
      };
    }

    const result = this.applyOperation(mapId, resolution.operation);

    return {
      success: result.success,
      operation,
      conflict: true,
      reason: conflict.reason,
      resolution
    };
  }

  _detectConflict(mapId, operation) {
    const doc = this.getDocument(mapId);
    const state = this._extractState(doc);

    switch (operation.type) {
      case 'NODE_UPDATE':
      case 'updateNode':
        return this._detectNodeUpdateConflict(operation, state);

      case 'NODE_DELETE':
      case 'deleteNode':
        return this._detectNodeDeleteConflict(operation, state);

      case 'EDGE_CREATE':
      case 'addEdge':
        return this._detectEdgeCreateConflict(operation, state);

      default:
        return null;
    }
  }

  _detectNodeUpdateConflict(operation, state) {
    const nodeId = operation.nodeId || operation.node?.id;
    const node = state.nodes?.[nodeId];

    if (!node) {
      return {
        type: 'NODE_NOT_FOUND',
        reason: 'Node does not exist'
      };
    }

    if (
      operation.updates?.label &&
      operation.previousValue !== undefined &&
      node.label !== operation.previousValue
    ) {
      return {
        type: 'CONCURRENT_EDIT',
        reason: 'Node label modified by another user',
        currentValue: node.label,
        incomingValue: operation.updates.label,
        previousValue: operation.previousValue
      };
    }

    return null;
  }

  _detectNodeDeleteConflict(operation, state) {
    const nodeId = operation.nodeId;
    const node = state.nodes?.[nodeId];

    if (!node) {
      return {
        type: 'ALREADY_DELETED',
        reason: 'Node already deleted'
      };
    }

    const hasChildren = Object.values(state.edges || {}).some(
      e => e.source === nodeId && !e.isDeleted
    );

    if (hasChildren) {
      return {
        type: 'HAS_DEPENDENCIES',
        reason: 'Node has child nodes'
      };
    }

    return null;
  }

  _detectEdgeCreateConflict(operation, state) {
    const { source, target } = operation;

    const exists = Object.values(state.edges || {}).find(
      e => e.source === source && e.target === target && !e.isDeleted
    );

    if (exists) {
      return {
        type: 'DUPLICATE_EDGE',
        reason: 'Edge already exists'
      };
    }

    if (this._wouldCreateCycle(state, source, target)) {
      return {
        type: 'CYCLE_DETECTED',
        reason: 'Creating this edge would form a cycle'
      };
    }

    return null;
  }

  _resolveLWW(operation) {
    return {
      strategy: 'LWW',
      operation,
      winner: 'incoming'
    };
  }

  _resolveUserPriority(operation, conflict, userPriorities) {
    const incoming = userPriorities[operation.userId] || 0;
    const current = userPriorities[conflict.currentUserId] || 0;

    if (incoming > current) {
      return { strategy: 'USER_PRIORITY', operation };
    }

    return { strategy: 'USER_PRIORITY', operation: null };
  }

  _resolveSemanticMerge(operation, conflict) {
    if (conflict.type === 'CONCURRENT_EDIT') {
      const merged = this._mergeTextWithOT(
        conflict.currentValue,
        conflict.incomingValue,
        conflict.previousValue
      );

      return {
        strategy: 'SEMANTIC_MERGE',
        operation: {
          ...operation,
          updates: { ...operation.updates, label: merged }
        }
      };
    }

    return this._resolveLWW(operation);
  }

  _resolveCRDT(operation) {
    return {
      strategy: 'CRDT_AUTO',
      operation
    };
  }

  _mergeTextWithOT(base, current, incoming) {
    if (current === base) return incoming;
    if (incoming === base) return current;
    return incoming;
  }

  _wouldCreateCycle(state, source, target) {
    const visited = new Set();
    const queue = [target];

    while (queue.length) {
      const current = queue.shift();
      if (current === source) return true;
      if (visited.has(current)) continue;
      visited.add(current);

      Object.values(state.edges || {}).forEach(e => {
        if (e.source === current && !e.isDeleted) queue.push(e.target);
      });
    }
    return false;
  }

  _sortOperationsByVectorClock(operations) {
    return operations.sort((a, b) => {
      const c = vectorClockService.compare(
        vectorClockService.fromObject(a.vectorClock || {}),
        vectorClockService.fromObject(b.vectorClock || {})
      );
      if (c === 'before') return -1;
      if (c === 'after') return 1;
      return (a.timestamp || 0) - (b.timestamp || 0);
    });
  }

  _applyNodeCreate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    const nodeId = operation.nodeId || operation.node?.id;
    const node = operation.node || {};
    draft.nodes[nodeId] = {
      id: nodeId,
      label: node.label || 'New Node',
      position: node.position || { x: 0, y: 0 },
      vectorClock: operation.vectorClock || { initial: 0 },
      isDeleted: false
    };
  }

  _applyNodeUpdate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    const nodeId = operation.nodeId || operation.node?.id;
    if (!draft.nodes[nodeId]) return;
    if (operation.updates?.label !== undefined)
      draft.nodes[nodeId].label = operation.updates.label;

    if (operation.vectorClock) draft.nodes[nodeId].vectorClock = operation.vectorClock;
  }

  _applyNodeDelete(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    if (draft.nodes[operation.nodeId])
      draft.nodes[operation.nodeId].isDeleted = true;
  }

  _applyNodeMove(draft, operation) {
    if (draft.nodes?.[operation.nodeId])
      draft.nodes[operation.nodeId].position = operation.position;
  }

  _applyEdgeCreate(draft, operation) {
    if (!draft.edges) draft.edges = {};
    const id = operation.edgeId || `edge_${Date.now()}`;
    draft.edges[id] = {
      id,
      source: operation.source,
      target: operation.target,
      isDeleted: false
    };
  }

  _applyEdgeDelete(draft, operation) {
    if (draft.edges?.[operation.edgeId])
      draft.edges[operation.edgeId].isDeleted = true;
  }

  _extractState(doc) {
    return {
      nodes: doc.nodes || {},
      edges: doc.edges || {},
      metadata: doc.metadata || {}
    };
  }

  clearCache(mapId) {
    this.documentCache.delete(mapId);
  }

  getState(mapId) {
    return this._extractState(this.getDocument(mapId));
  }
}

module.exports = new ConflictResolver();
