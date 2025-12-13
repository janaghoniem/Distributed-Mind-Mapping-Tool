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
    // Cache for Automerge documents per map
    this.documentCache = new Map();
    
    // Merge strategies
    this.strategies = {
      LAST_WRITE_WINS: 'lww',
      USER_PRIORITY: 'user_priority',
      SEMANTIC_MERGE: 'semantic',
      CRDT_AUTO: 'crdt_auto'
    };
    
    // Default strategy
    this.defaultStrategy = this.strategies.CRDT_AUTO;
  }

  /**
   * Initialize or get Automerge document for a map
   * @param {String} mapId - Map identifier
   * @returns {Object} Automerge document
   */
  getDocument(mapId) {
    if (!this.documentCache.has(mapId)) {
      const doc = Automerge.init();
      this.documentCache.set(mapId, doc);
      logger.info(`📄 Initialized CRDT document for map: ${mapId}`);
    }
    return this.documentCache.get(mapId);
  }

  /**
   * Apply operation to CRDT document
   * @param {String} mapId - Map identifier
   * @param {Object} operation - Operation to apply
   * @returns {Object} Result with merged state
   */
  applyOperation(mapId, operation) {
    try {
      let doc = this.getDocument(mapId);
      
      // Create change based on operation type
      const newDoc = Automerge.change(doc, `${operation.type} by ${operation.userId}`, (draft) => {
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
        
        // Store metadata
        if (!draft.metadata) draft.metadata = {};
        draft.metadata.lastModified = new Date().toISOString();
        draft.metadata.lastModifiedBy = operation.userId;
      });
      
      this.documentCache.set(mapId, newDoc);
      
      return {
        success: true,
        document: newDoc,
        changes: Automerge.getChanges(doc, newDoc)
      };
      
    } catch (error) {
      logger.error('Error applying operation to CRDT:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Merge concurrent operations using CRDT
   * @param {String} mapId - Map identifier
   * @param {Array} operations - Concurrent operations to merge
   * @param {Object} options - Merge options
   * @returns {Object} Merge result
   */
  async mergeConcurrentOperations(mapId, operations, options = {}) {
    const {
      strategy = this.defaultStrategy,
      userPriorities = {},
      currentState = null
    } = options;

    try {
      // Sort operations by vector clock
      const sortedOps = this._sortOperationsByVectorClock(operations);
      
      // Track conflicts
      const conflicts = [];
      const resolved = [];
      
      // Apply operations in causal order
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
      
      // Get final merged state
      const finalDoc = this.getDocument(mapId);
      
      return {
        success: true,
        conflicts: conflicts,
        resolved: resolved,
        finalState: this._extractState(finalDoc),
        strategy: strategy
      };
      
    } catch (error) {
      logger.error('Error merging concurrent operations:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Merge single operation with conflict detection
   * @private
   */
  async _mergeOperation(mapId, operation, options) {
    const { strategy, userPriorities, currentState } = options;
    
    // Check for conflicts
    const conflict = this._detectConflict(mapId, operation, currentState);
    
    if (!conflict) {
      // No conflict - apply directly
      const result = this.applyOperation(mapId, operation);
      return {
        success: result.success,
        operation: operation,
        conflict: false
      };
    }
    
    // Resolve conflict based on strategy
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
    
    // Apply resolved operation
    const result = this.applyOperation(mapId, resolution.operation);
    
    return {
      success: result.success,
      operation: operation,
      conflict: true,
      reason: conflict.reason,
      resolution: resolution
    };
  }

  /**
   * Detect conflicts between operations
   * @private
   */
  _detectConflict(mapId, operation, currentState) {
    const doc = this.getDocument(mapId);
    const state = this._extractState(doc);
    
    // Check entity-level conflicts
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

  /**
   * Detect node update conflicts (concurrent edits)
   * @private
   */
  _detectNodeUpdateConflict(operation, state) {
    const nodeId = operation.nodeId || operation.node?.id;
    const node = state.nodes?.[nodeId];
    
    if (!node) {
      return {
        type: 'NODE_NOT_FOUND',
        reason: 'Node does not exist',
        severity: 'error'
      };
    }
    
    // Check for concurrent text edits
    if (operation.updates?.label && node.label !== operation.previousValue) {
      return {
        type: 'CONCURRENT_EDIT',
        reason: 'Node label modified by another user',
        severity: 'warning',
        currentValue: node.label,
        incomingValue: operation.updates.label,
        previousValue: operation.previousValue
      };
    }
    
    // Check for concurrent position changes
    if (operation.updates?.position && 
        JSON.stringify(node.position) !== JSON.stringify(operation.previousPosition)) {
      return {
        type: 'CONCURRENT_MOVE',
        reason: 'Node moved by another user',
        severity: 'info',
        currentPosition: node.position,
        incomingPosition: operation.updates.position
      };
    }
    
    return null;
  }

  /**
   * Detect node delete conflicts
   * @private
   */
  _detectNodeDeleteConflict(operation, state) {
    const nodeId = operation.nodeId;
    const node = state.nodes?.[nodeId];
    
    if (!node) {
      return {
        type: 'ALREADY_DELETED',
        reason: 'Node already deleted',
        severity: 'warning'
      };
    }
    
    // Check if node has children
    const hasChildren = Object.values(state.edges || {}).some(
      edge => edge.source === nodeId && !edge.isDeleted
    );
    
    if (hasChildren) {
      return {
        type: 'HAS_DEPENDENCIES',
        reason: 'Node has child nodes',
        severity: 'warning',
        action: 'orphan_children'
      };
    }
    
    return null;
  }

  /**
   * Detect edge create conflicts (cycle detection)
   * @private
   */
  _detectEdgeCreateConflict(operation, state) {
    // Extract source and target from multiple possible locations
    const source = operation.source || operation.edge?.source || operation.edge?.from;
    const target = operation.target || operation.edge?.target || operation.edge?.to;
    
    if (!source || !target) {
      logger.warn('Edge create conflict detection: missing source or target', operation);
      return null;
    }
    
    // Check if edge already exists
    const existingEdge = Object.values(state.edges || {}).find(
      edge => edge.source === source && edge.target === target && !edge.isDeleted
    );
    
    if (existingEdge) {
      return {
        type: 'DUPLICATE_EDGE',
        reason: 'Edge already exists',
        severity: 'warning'
      };
    }
    
    // Check for cycle (simple BFS check)
    if (this._wouldCreateCycle(state, source, target)) {
      return {
        type: 'CYCLE_DETECTED',
        reason: 'Creating this edge would form a cycle',
        severity: 'error'
      };
    }
    
    return null;
  }

  /**
   * Last-Write-Wins resolution strategy
   * @private
   */
  _resolveLWW(operation, conflict) {
    // Always accept the incoming operation (last write wins)
    return {
      strategy: 'LWW',
      operation: operation,
      winner: 'incoming',
      reason: 'Last write wins policy'
    };
  }

  /**
   * User priority resolution strategy
   * @private
   */
  _resolveUserPriority(operation, conflict, userPriorities) {
    const incomingPriority = userPriorities[operation.userId] || 0;
    const currentPriority = userPriorities[conflict.currentUserId] || 0;
    
    if (incomingPriority > currentPriority) {
      return {
        strategy: 'USER_PRIORITY',
        operation: operation,
        winner: 'incoming',
        reason: `User ${operation.userId} has higher priority`
      };
    }
    
    // Keep current state
    return {
      strategy: 'USER_PRIORITY',
      operation: null,
      winner: 'current',
      reason: `Current user has higher priority`
    };
  }

  /**
   * Semantic merge resolution (intelligent text merging)
   * @private
   */
  _resolveSemanticMerge(operation, conflict) {
    if (conflict.type === 'CONCURRENT_EDIT') {
      // Use OT for text merging
      const merged = this._mergeTextWithOT(
        conflict.currentValue,
        conflict.incomingValue,
        conflict.previousValue
      );
      
      return {
        strategy: 'SEMANTIC_MERGE',
        operation: {
          ...operation,
          updates: {
            ...operation.updates,
            label: merged
          }
        },
        winner: 'merged',
        reason: 'Text merged using OT'
      };
    }
    
    // Fallback to LWW
    return this._resolveLWW(operation, conflict);
  }

  /**
   * CRDT automatic resolution
   * @private
   */
  _resolveCRDT(operation, conflict) {
    // Let Automerge handle it automatically
    return {
      strategy: 'CRDT_AUTO',
      operation: operation,
      winner: 'crdt',
      reason: 'Resolved automatically by CRDT'
    };
  }

  /**
   * Merge text using Operational Transform
   * @private
   */
  _mergeTextWithOT(base, current, incoming) {
    // Simple OT implementation for text
    // For production, use a library like ot.js or ShareDB
    
    try {
      // If current is same as base, accept incoming
      if (current === base) return incoming;
      
      // If incoming is same as base, keep current
      if (incoming === base) return current;
      
      // Both changed - merge character by character
      const baseChars = base.split('');
      const currentChars = current.split('');
      const incomingChars = incoming.split('');
      
      const merged = [];
      let i = 0, j = 0, k = 0;
      
      while (i < baseChars.length || j < currentChars.length || k < incomingChars.length) {
        if (i < baseChars.length && j < currentChars.length && k < incomingChars.length) {
          if (baseChars[i] === currentChars[j] && baseChars[i] === incomingChars[k]) {
            merged.push(baseChars[i]);
            i++; j++; k++;
          } else if (currentChars[j] === incomingChars[k]) {
            merged.push(currentChars[j]);
            j++; k++;
            i++;
          } else {
            // Conflict - keep both
            merged.push(currentChars[j], incomingChars[k]);
            j++; k++; i++;
          }
        } else if (j < currentChars.length) {
          merged.push(currentChars[j++]);
        } else if (k < incomingChars.length) {
          merged.push(incomingChars[k++]);
        } else {
          i++;
        }
      }
      
      return merged.join('');
      
    } catch (error) {
      logger.error('OT merge failed:', error);
      // Fallback to incoming
      return incoming;
    }
  }

  /**
   * Check if adding edge would create cycle
   * @private
   */
  _wouldCreateCycle(state, source, target) {
    const visited = new Set();
    const queue = [target];
    
    while (queue.length > 0) {
      const current = queue.shift();
      
      if (current === source) return true;
      if (visited.has(current)) continue;
      
      visited.add(current);
      
      // Find outgoing edges
      Object.values(state.edges || {}).forEach(edge => {
        if (edge.source === current && !edge.isDeleted) {
          queue.push(edge.target);
        }
      });
    }
    
    return false;
  }

  /**
   * Sort operations by vector clock (causal order)
   * @private
   */
  _sortOperationsByVectorClock(operations) {
    return operations.sort((a, b) => {
      const clockA = a.vectorClock || a.vc || {};
      const clockB = b.vectorClock || b.vc || {};
      
      const comparison = vectorClockService.compare(
        vectorClockService.fromObject(clockA),
        vectorClockService.fromObject(clockB)
      );
      
      if (comparison === 'before') return -1;
      if (comparison === 'after') return 1;
      
      // Concurrent - sort by timestamp
      return (a.timestamp || 0) - (b.timestamp || 0);
    });
  }

  /**
   * CRDT operations - Node Create
   * @private
   */
  _applyNodeCreate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    
    const nodeId = operation.nodeId || operation.node?.id;
    const node = operation.node || operation.data;
    
    draft.nodes[nodeId] = {
      id: nodeId,
      label: node.label || node.text || 'New Node',
      position: node.position || { x: 0, y: 0 },
      color: node.color || '#3b82f6',
      shape: node.shape || 'circle',
      createdAt: new Date().toISOString(),
      createdBy: operation.userId,
      isDeleted: false
    };
  }

  /**
   * CRDT operations - Node Update
   * @private
   */
  _applyNodeUpdate(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    
    const nodeId = operation.nodeId || operation.node?.id;
    const updates = operation.updates || operation.node;
    
    if (!draft.nodes[nodeId]) {
      logger.warn(`Cannot update non-existent node: ${nodeId}`);
      return;
    }
    
    const node = draft.nodes[nodeId];
    
    if (updates.label !== undefined) node.label = updates.label;
    if (updates.text !== undefined) node.label = updates.text;
    if (updates.position !== undefined) node.position = updates.position;
    if (updates.color !== undefined) node.color = updates.color;
    if (updates.shape !== undefined) node.shape = updates.shape;
    
    node.lastModified = new Date().toISOString();
    node.lastModifiedBy = operation.userId;
  }

  /**
   * CRDT operations - Node Delete
   * @private
   */
  _applyNodeDelete(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    
    const nodeId = operation.nodeId || operation.node?.id;
    
    if (!draft.nodes[nodeId]) {
      logger.warn(`Cannot delete non-existent node: ${nodeId}`);
      return;
    }
    
    // Soft delete
    draft.nodes[nodeId].isDeleted = true;
    draft.nodes[nodeId].deletedAt = new Date().toISOString();
    draft.nodes[nodeId].deletedBy = operation.userId;
  }

  /**
   * CRDT operations - Node Move
   * @private
   */
  _applyNodeMove(draft, operation) {
    if (!draft.nodes) draft.nodes = {};
    
    const nodeId = operation.nodeId;
    const position = operation.position;
    
    if (!draft.nodes[nodeId]) {
      logger.warn(`Cannot move non-existent node: ${nodeId}`);
      return;
    }
    
    draft.nodes[nodeId].position = position;
    draft.nodes[nodeId].lastModified = new Date().toISOString();
  }

  /**
   * CRDT operations - Edge Create
   * @private
   */
  _applyEdgeCreate(draft, operation) {
    if (!draft.edges) draft.edges = {};
    
    // Extract edge data from multiple possible locations
    const edgeId = operation.edgeId || operation.edge?.id || `edge_${Date.now()}`;
    const source = operation.source || operation.edge?.source || operation.edge?.from;
    const target = operation.target || operation.edge?.target || operation.edge?.to;
    
    if (!source || !target) {
      logger.warn('Edge create: missing source or target', operation);
      return;
    }
    
    // Check if edge already exists to avoid duplicates
    const existingEdge = Object.values(draft.edges).find(
      edge => edge.source === source && edge.target === target && !edge.isDeleted
    );
    
    if (existingEdge) {
      logger.info(`Edge already exists in CRDT: ${source} -> ${target}`);
      return;
    }
    
    draft.edges[edgeId] = {
      id: edgeId,
      source: source,
      target: target,
      createdAt: new Date().toISOString(),
      createdBy: operation.userId,
      isDeleted: false
    };
  }

  /**
   * CRDT operations - Edge Delete
   * @private
   */
  _applyEdgeDelete(draft, operation) {
    if (!draft.edges) draft.edges = {};
    
    const edgeId = operation.edgeId;
    
    if (!draft.edges[edgeId]) {
      logger.warn(`Cannot delete non-existent edge: ${edgeId}`);
      return;
    }
    
    draft.edges[edgeId].isDeleted = true;
    draft.edges[edgeId].deletedAt = new Date().toISOString();
    draft.edges[edgeId].deletedBy = operation.userId;
  }

  /**
   * Extract plain state from Automerge document
   * @private
   */
  _extractState(doc) {
    return {
      nodes: doc.nodes || {},
      edges: doc.edges || {},
      metadata: doc.metadata || {}
    };
  }

  /**
   * Clear document cache for a map
   * @param {String} mapId - Map identifier
   */
  clearCache(mapId) {
    this.documentCache.delete(mapId);
    logger.info(`🗑️  Cleared CRDT cache for map: ${mapId}`);
  }

  /**
   * Get document state for debugging
   * @param {String} mapId - Map identifier
   * @returns {Object} Document state
   */
  getState(mapId) {
    const doc = this.getDocument(mapId);
    return this._extractState(doc);
  }
}

module.exports = new ConflictResolver();