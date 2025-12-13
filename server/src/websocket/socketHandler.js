// // server/src/websocket/enhancedSocketHandler.js
// /**
//  * Enhanced WebSocket Handler with Conflict Resolution
//  * Integrates CRDT conflict resolver with existing WebSocket logic
//  * FULLY BACKWARD COMPATIBLE - only adds conflict resolution layer
//  */

// const conflictResolver = require('../services/conflictResolver');
// const vectorClockService = require('../services/vectorClock');
// const Node = require('../models/Node');
// const Edge = require('../models/Edge');
// const Operation = require('../models/Operation');
// const logger = require('../utils/logger');

// /**
//  * Enhance existing socket handler with conflict resolution
//  * This wraps your existing handlers without breaking them
//  */
// class EnhancedSocketHandler {

//   /**
//    * Process operation with conflict resolution
//    * @param {Object} socket - Socket.io socket
//    * @param {Object} operation - Operation data
//    * @param {Function} originalHandler - Your existing handler function
//    */
//   static async handleWithConflictResolution(socket, operation, originalHandler) {
//     try {
//       const mapId = operation.mapId || 'default_map';

//       // Enhance operation with metadata
//       const enhancedOp = {
//         ...operation,
//         mapId,
//         timestamp: operation.timestamp || Date.now(),
//         vectorClock: operation.vectorClock || operation.vc || {},
//         userId: operation.userId || socket.id
//       };

//       // Check for concurrent operations
//       const pendingOps = await this._getPendingOperations(mapId, enhancedOp);

//       if (pendingOps.length > 0) {
//         // Concurrent operations detected - use conflict resolver
//         logger.info(`🔀 Concurrent operations detected: ${pendingOps.length + 1} total`);

//         const mergeResult = await conflictResolver.mergeConcurrentOperations(
//           mapId,
//           [...pendingOps, enhancedOp],
//           {
//             strategy: 'crdt_auto', // or get from config
//             currentState: await this._getCurrentState(mapId)
//           }
//         );

//         if (!mergeResult.success) {
//           socket.emit('operation:error', {
//             operationId: enhancedOp.id,
//             error: mergeResult.error
//           });
//           return;
//         }

//         // Log conflicts if any
//         if (mergeResult.conflicts.length > 0) {
//           logger.warn(`⚠️  Resolved ${mergeResult.conflicts.length} conflict(s)`);

//           // Notify client about conflicts
//           socket.emit('operation:conflicts', {
//             operationId: enhancedOp.id,
//             conflicts: mergeResult.conflicts.map(c => ({
//               type: c.reason,
//               resolution: c.resolution.strategy
//             }))
//           });
//         }

//         // Apply resolved operations
//         for (const resolved of mergeResult.resolved) {
//           if (resolved.operation) {
//             await originalHandler(resolved.operation);
//           }
//         }

//         // Broadcast merged state
//         this._broadcastMergedState(socket, mapId, mergeResult.finalState);

//       } else {
//         // No conflicts - use existing handler
//         await originalHandler(enhancedOp);
//       }

//       // Store operation in log
//       await this._logOperation(enhancedOp);

//     } catch (error) {
//       logger.error('❌ Enhanced handler error:', error);
//       socket.emit('operation:error', {
//         operationId: operation.id,
//         error: error.message
//       });
//     }
//   }

//   /**
//    * Get pending concurrent operations
//    * @private
//    */
//   static async _getPendingOperations(mapId, currentOp) {
//     try {
//       // Find operations from the last 5 seconds that might be concurrent
//       const fiveSecondsAgo = Date.now() - 5000;

//       const recentOps = await Operation.find({
//         mapId,
//         timestamp: { $gte: new Date(fiveSecondsAgo) },
//         status: { $in: ['pending', 'applied'] }
//       }).sort({ timestamp: 1 });

//       // Filter for truly concurrent operations (based on vector clock)
//       const concurrent = recentOps.filter(op => {
//         const comparison = vectorClockService.compare(
//           vectorClockService.fromObject(op.vectorClock),
//           vectorClockService.fromObject(currentOp.vectorClock)
//         );

//         return comparison === 'concurrent';
//       });

//       return concurrent.map(op => ({
//         ...op.toObject(),
//         type: op.type,
//         userId: op.userId,
//         vectorClock: op.vectorClock
//       }));

//     } catch (error) {
//       logger.error('Error getting pending operations:', error);
//       return [];
//     }
//   }

//   /**
//    * Get current state from database
//    * @private
//    */
//   static async _getCurrentState(mapId) {
//     try {
//       const nodes = await Node.find({ mapId, isDeleted: false }).lean();
//       const edges = await Edge.find({ mapId, isDeleted: false }).lean();

//       const state = {
//         nodes: {},
//         edges: {}
//       };

//       nodes.forEach(n => {
//         state.nodes[n.nodeId] = {
//           id: n.nodeId,
//           label: n.content,
//           position: n.position,
//           color: n.style?.color,
//           shape: n.style?.shape
//         };
//       });

//       edges.forEach(e => {
//         state.edges[e.edgeId] = {
//           id: e.edgeId,
//           source: e.from,
//           target: e.to,
//           isDeleted: false
//         };
//       });

//       return state;

//     } catch (error) {
//       logger.error('Error getting current state:', error);
//       return { nodes: {}, edges: {} };
//     }
//   }

//   /**
//    * Broadcast merged state to all clients
//    * @private
//    */
//   static _broadcastMergedState(socket, mapId, state) {
//     const broadcast = {
//       type: 'state:merged',
//       mapId,
//       nodes: Object.values(state.nodes).filter(n => !n.isDeleted),
//       edges: Object.values(state.edges).filter(e => !e.isDeleted),
//       timestamp: Date.now()
//     };

//     // Broadcast to all clients including sender
//     socket.emit('state:merged', broadcast);
//     socket.broadcast.emit('state:merged', broadcast);
//   }

//   /**
//    * Log operation with enhanced metadata
//    * @private
//    */
//   static async _logOperation(operation) {
//     try {
//       const serverSequence = await Operation.countDocuments({ 
//         mapId: operation.mapId 
//       }) + 1;

//       const opLog = new Operation({
//         operationId: operation.id || `op_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
//         mapId: operation.mapId,
//         type: operation.type,
//         payload: operation,
//         vectorClock: vectorClockService.fromObject(operation.vectorClock),
//         timestamp: new Date(operation.timestamp),
//         userId: operation.userId,
//         clientSequence: operation.clientSequence || 0,
//         serverSequence,
//         status: 'applied'
//       });

//       await opLog.save();

//     } catch (error) {
//       logger.error('Error logging operation:', error);
//     }
//   }

//   /**
//    * Wrapper functions for each operation type
//    * These maintain backward compatibility with your existing handlers
//    */

//   static async handleNodeAdd(socket, data, existingHandler) {
//     await this.handleWithConflictResolution(socket, {
//       type: 'NODE_CREATE',
//       ...data
//     }, existingHandler);
//   }

//   static async handleNodeUpdate(socket, data, existingHandler) {
//     // Store previous value for conflict detection
//     try {
//       const node = await Node.findOne({ 
//         nodeId: data.nodeId, 
//         mapId: data.mapId || 'default_map' 
//       });

//       await this.handleWithConflictResolution(socket, {
//         type: 'NODE_UPDATE',
//         previousValue: node?.content,
//         previousPosition: node?.position,
//         ...data
//       }, existingHandler);

//     } catch (error) {
//       logger.error('Error in handleNodeUpdate:', error);
//     }
//   }

//   static async handleNodeDelete(socket, data, existingHandler) {
//     await this.handleWithConflictResolution(socket, {
//       type: 'NODE_DELETE',
//       ...data
//     }, existingHandler);
//   }

//   static async handleNodeMove(socket, data, existingHandler) {
//     await this.handleWithConflictResolution(socket, {
//       type: 'NODE_MOVE',
//       ...data
//     }, existingHandler);
//   }

//   static async handleEdgeAdd(socket, data, existingHandler) {
//     await this.handleWithConflictResolution(socket, {
//       type: 'EDGE_CREATE',
//       ...data
//     }, existingHandler);
//   }

//   static async handleEdgeDelete(socket, data, existingHandler) {
//     await this.handleWithConflictResolution(socket, {
//       type: 'EDGE_DELETE',
//       ...data
//     }, existingHandler);
//   }
// }

// module.exports = EnhancedSocketHandler;


// server/src/websocket/enhancedSocketHandler.js
/**
 * Robust Enhanced WebSocket Handler with Conflict Resolution
 */


//heeeeeereeeeeeee here


// const conflictResolver = require('../services/conflictResolver');
// const vectorClockService = require('../services/vectorClock');
// const Node = require('../models/Node');
// const Edge = require('../models/Edge');
// const Operation = require('../models/Operation');
// const MapModel = require('../models/Map');
// const logger = require('../utils/logger');

// let io;
// let activeConnectionsMap = new Map(); // shared map for connections
// let activeCursorsMap = new Map();     // shared map for cursors per map

// const DEFAULT_MAP_ID = 'default_map';

// class EnhancedSocketHandler {

//   // Inject Map instance from outside (singleton)
//   static setActiveConnectionsMap(map) {
//     if (!(map instanceof Map)) {
//       throw new Error('Expected a Map instance');
//     }
//     activeConnectionsMap = map;
//   }

//   // Setup WebSocket server
//   static setupWebSocket(server) {
//     const { Server } = require('socket.io');

//     io = new Server(server, {
//       cors: {
//         origin: process.env.CLIENT_URL || 'http://localhost:5173',
//         credentials: true,
//         methods: ['GET', 'POST']
//       },
//       pingTimeout: 60000,
//       pingInterval: 25000
//     });

//     activeConnectionsMap = new Map();
//     activeCursorsMap = new Map();
//     this.ensureDefaultMap();

//     io.on('connection', (socket) => {
//       const userId = socket.handshake.query.userId || socket.id;
//       logger.info(`✅ Client connected: ${socket.id} (User: ${userId})`);

//       activeConnectionsMap.set(socket.id, {
//         socketId: socket.id,
//         userId,
//         connectedAt: new Date(),
//         mapId: DEFAULT_MAP_ID
//       });

//       // SYNC REQUEST
//       socket.on('sync:request', async (data) => {
//         try {
//           const mapId = data?.mapId || DEFAULT_MAP_ID;
//           logger.info(`📥 Sync request from ${socket.id} for map: ${mapId}`);

//           const nodes = await Node.find({ mapId, isDeleted: false }).lean();
//           const edges = await Edge.find({ mapId, isDeleted: false }).lean();

//           socket.emit('sync:response', {
//             nodes: nodes.map(n => ({
//               id: n.nodeId,
//               label: n.content || 'Node',
//               position: n.position,
//               color: n.style?.color || '#3b82f6',
//               shape: n.style?.shape || 'circle'
//             })),
//             edges: edges.map(e => ({
//               id: e.edgeId,
//               source: e.from,
//               target: e.to
//             }))
//           });
//         } catch (error) {
//           logger.error('❌ Sync error:', error);
//           socket.emit('sync:error', { error: error.message });
//         }
//       });

//       // NODE/EDGE events with conflict resolution
//       const ops = ['node:add', 'node:update', 'node:remove', 'node:move', 'edge:add', 'edge:remove'];
//       ops.forEach(event => {
//         socket.on(event, async (data) => {
//           try {
//             await EnhancedSocketHandler.handleEvent(socket, event, data);
//           } catch (error) {
//             logger.error(`❌ Error in ${event}:`, error);
//             socket.emit('error', { message: error.message });
//           }
//         });
//       });

//       // CURSOR: handle per map
//       socket.on('cursor:update', ({ x, y }) => {
//         const mapId = socket.mapId || DEFAULT_MAP_ID;

//         if (!activeCursorsMap.has(mapId)) activeCursorsMap.set(mapId, {});

//         const cursors = activeCursorsMap.get(mapId);
//         cursors[socket.id] = { x, y, userId: activeConnectionsMap.get(socket.id)?.userId || socket.id };

//         // Broadcast updated cursors to everyone else in the same map
//         socket.to(`map:${mapId}`).emit('cursor:update', cursors);
//       });

//       // JOIN MAP
//       socket.on('join-map', ({ mapId }) => {
//         socket.join(`map:${mapId}`);
//         socket.mapId = mapId;

//         const conn = activeConnectionsMap.get(socket.id);
//         if (conn) conn.mapId = mapId;

//         logger.info(`📍 Client ${socket.id} joined map: ${mapId}`);
//         socket.emit('joined-map', { mapId });

//         // Send existing cursors to the newly joined user
//         if (activeCursorsMap.has(mapId)) {
//           socket.emit('cursor:update', activeCursorsMap.get(mapId));
//         }
//       });

//       // LEAVE MAP
//       socket.on('leave-map', ({ mapId }) => {
//         socket.leave(`map:${mapId}`);
//         logger.info(`👋 Client ${socket.id} left map: ${mapId}`);
//       });

//       // DISCONNECT
//       socket.on('disconnect', () => {
//         logger.info(`❌ Client disconnected: ${socket.id} (User: ${userId})`);

//         activeConnectionsMap.delete(socket.id);

//         const mapId = socket.mapId || DEFAULT_MAP_ID;
//         if (activeCursorsMap.has(mapId)) {
//           const cursors = activeCursorsMap.get(mapId);
//           delete cursors[socket.id];
//           socket.to(`map:${mapId}`).emit('cursor:update', cursors);
//         }

//         socket.broadcast.emit('user:left', { userId });
//       });
//     });

//     logger.info('✅ WebSocket server initialized');
//     return io;
//   }

//   // Handle all events with conflict resolution
//   static async handleEvent(socket, event, data) {
//     const mapId = data.mapId || DEFAULT_MAP_ID;
//     let originalHandler;

//     switch (event) {
//       case 'node:add':
//         originalHandler = async (op) => {
//           const newNode = new Node({
//             nodeId: op.node.id,
//             mapId,
//             content: op.node.label,
//             position: op.node.position,
//             style: { color: op.node.color, shape: op.node.shape || 'circle' },
//             isDeleted: false
//           });
//           await newNode.save();
//           socket.broadcast.emit('node:add', { node: op.node, userId: op.userId });
//         };
//         break;
//       case 'node:update':
//         originalHandler = async (op) => {
//           const updates = {};
//           if (op.updates.label !== undefined) updates.content = op.updates.label;
//           if (op.updates.color !== undefined) updates['style.color'] = op.updates.color;
//           if (op.updates.shape !== undefined) updates['style.shape'] = op.updates.shape;
//           updates.updatedAt = new Date();
//           await Node.updateOne({ nodeId: op.nodeId, mapId }, { $set: updates });
//           socket.broadcast.emit('node:update', { nodeId: op.nodeId, updates: op.updates, userId: op.userId });
//         };
//         break;
//       case 'node:remove':
//       case 'edge:remove':
//       case 'node:move':
//       case 'edge:add':
//         originalHandler = async (op) => {
//           // Implement similar to above based on op type
//         };
//         break;
//     }

//     await EnhancedSocketHandler.handleWithConflictResolution(socket, {
//       ...data,
//       type: event.toUpperCase()
//     }, originalHandler);
//   }

//   // Conflict resolution core
//   static async handleWithConflictResolution(socket, operation, originalHandler) {
//     try {
//       const mapId = operation.mapId || DEFAULT_MAP_ID;
//       const enhancedOp = {
//         ...operation,
//         mapId,
//         timestamp: operation.timestamp || Date.now(),
//         vectorClock: operation.vectorClock || operation.vc || {},
//         userId: operation.userId || socket.id
//       };

//       const pendingOps = await this._getPendingOperations(mapId, enhancedOp);

//       if (pendingOps.length > 0) {
//         logger.info(`🔀 Concurrent operations detected: ${pendingOps.length + 1} total`);
//         const mergeResult = await conflictResolver.mergeConcurrentOperations(
//           mapId,
//           [...pendingOps, enhancedOp],
//           { strategy: 'crdt_auto', currentState: await this._getCurrentState(mapId) }
//         );

//         if (!mergeResult.success) {
//           socket.emit('operation:error', { operationId: enhancedOp.id, error: mergeResult.error });
//           return;
//         }

//         if (mergeResult.conflicts.length > 0) {
//           socket.emit('operation:conflicts', {
//             operationId: enhancedOp.id,
//             conflicts: mergeResult.conflicts.map(c => ({ type: c.reason, resolution: c.resolution.strategy }))
//           });
//         }

//         for (const resolved of mergeResult.resolved) {
//           if (resolved.operation) await originalHandler(resolved.operation);
//         }

//         this._broadcastMergedState(socket, mapId, mergeResult.finalState);
//       } else {
//         await originalHandler(enhancedOp);
//       }

//       await this._logOperation(enhancedOp);

//     } catch (error) {
//       logger.error('❌ Enhanced handler error:', error);
//       socket.emit('operation:error', { operationId: operation.id, error: error.message });
//     }
//   }

//   // Get pending ops
//   static async _getPendingOperations(mapId, currentOp) {
//     try {
//       const fiveSecondsAgo = Date.now() - 5000;
//       const recentOps = await Operation.find({
//         mapId,
//         timestamp: { $gte: new Date(fiveSecondsAgo) },
//         status: { $in: ['pending', 'applied'] }
//       }).sort({ timestamp: 1 });

//       return recentOps.filter(op => {
//         const comp = vectorClockService.compare(
//           vectorClockService.fromObject(op.vectorClock),
//           vectorClockService.fromObject(currentOp.vectorClock)
//         );
//         return comp === 'concurrent';
//       }).map(op => ({ ...op.toObject(), vectorClock: op.vectorClock, userId: op.userId }));
//     } catch (err) {
//       logger.error('Error getting pending operations:', err);
//       return [];
//     }
//   }

//   // Get current state
//   static async _getCurrentState(mapId) {
//     try {
//       const nodes = await Node.find({ mapId, isDeleted: false }).lean();
//       const edges = await Edge.find({ mapId, isDeleted: false }).lean();
//       const state = { nodes: {}, edges: {} };
//       nodes.forEach(n => state.nodes[n.nodeId] = { id: n.nodeId, label: n.content, position: n.position, color: n.style?.color, shape: n.style?.shape });
//       edges.forEach(e => state.edges[e.edgeId] = { id: e.edgeId, source: e.from, target: e.to, isDeleted: false });
//       return state;
//     } catch (err) {
//       logger.error('Error getting current state:', err);
//       return { nodes: {}, edges: {} };
//     }
//   }

//   // Broadcast merged state
//   static _broadcastMergedState(socket, mapId, state) {
//     const broadcast = {
//       type: 'state:merged',
//       mapId,
//       nodes: Object.values(state.nodes).filter(n => !n.isDeleted),
//       edges: Object.values(state.edges).filter(e => !e.isDeleted),
//       timestamp: Date.now()
//     };
//     socket.emit('state:merged', broadcast);
//     socket.broadcast.emit('state:merged', broadcast);
//   }

//   // Log operation
//   static async _logOperation(op) {
//     try {
//       const serverSeq = await Operation.countDocuments({ mapId: op.mapId }) + 1;
//       const opLog = new Operation({
//         operationId: op.id || `op_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
//         mapId: op.mapId,
//         type: op.type,
//         payload: op,
//         vectorClock: vectorClockService.fromObject(op.vectorClock),
//         timestamp: new Date(op.timestamp),
//         userId: op.userId,
//         clientSequence: op.clientSequence || 0,
//         serverSequence: serverSeq,
//         status: 'applied'
//       });
//       await opLog.save();
//     } catch (err) {
//       logger.error('Error logging operation:', err);
//     }
//   }

//   // Ensure default map
//   static async ensureDefaultMap() {
//     try {
//       const exists = await MapModel.findOne({ mapId: DEFAULT_MAP_ID });
//       if (!exists) {
//         await new MapModel({ mapId: DEFAULT_MAP_ID, title: 'Default Map', description: 'Auto-created', ownerId: 'system', isDeleted: false }).save();
//         logger.info('✅ Created default map');
//       }
//     } catch (err) {
//       logger.error('❌ Error creating default map:', err.message);
//     }
//   }

// }

// module.exports = EnhancedSocketHandler;

//da kan shaghal shaklan bas

// const conflictResolver = require('../services/conflictResolver');
// const vectorClockService = require('../services/vectorClock');
// const Node = require('../models/Node');
// const Edge = require('../models/Edge');
// const Operation = require('../models/Operation');
// const MapModel = require('../models/Map');
// const logger = require('../utils/logger');

// let io;
// let activeConnectionsMap = new Map(); // shared map for connections
// let activeCursorsMap = new Map();     // shared map for cursors per map

// const DEFAULT_MAP_ID = 'default_map';

// class EnhancedSocketHandler {

//   // Inject Map instance from outside (singleton)
//   static setActiveConnectionsMap(map) {
//     if (!(map instanceof Map)) {
//       throw new Error('Expected a Map instance');
//     }
//     activeConnectionsMap = map;
//   }

//   // Setup WebSocket server
//   static setupWebSocket(server) {
//     const { Server } = require('socket.io');

//     io = new Server(server, {
//       cors: {
//         origin: process.env.CLIENT_URL || 'http://localhost:5173',
//         credentials: true,
//         methods: ['GET', 'POST']
//       },
//       pingTimeout: 60000,
//       pingInterval: 25000
//     });

//     activeConnectionsMap = new Map();
//     activeCursorsMap = new Map();
//     //ensureDefaultMap();

//     io.on('connection', (socket) => {
//       const userId = socket.handshake.query.userId || socket.id;
//       logger.info(`✅ Client connected: ${socket.id} (User: ${userId})`);

//       activeConnectionsMap.set(socket.id, {
//         socketId: socket.id,
//         userId,
//         connectedAt: new Date(),
//         mapId: DEFAULT_MAP_ID
//       });

//       // SYNC REQUEST
//       socket.on('sync:request', async (data) => {
//         try {
//           const mapId = data?.mapId || DEFAULT_MAP_ID;
//           logger.info(`📥 Sync request from ${socket.id} for map: ${mapId}`);

//           const nodes = await Node.find({ mapId, isDeleted: false }).lean();
//           const edges = await Edge.find({ mapId, isDeleted: false }).lean();

//           socket.emit('sync:response', {
//             nodes: nodes.map(n => ({
//               id: n.nodeId,
//               label: n.label || n.content || 'Node',
//               position: n.position,
//               color: n.style?.color || '#3b82f6',
//               shape: n.style?.shape || 'circle'
//             })),
//             edges: edges.map(e => ({
//               id: e.edgeId,
//               source: e.from,
//               target: e.to
//             }))
//           });
//         } catch (error) {
//           logger.error('❌ Sync error:', error);
//           socket.emit('sync:error', { error: error.message });
//         }
//       });

//       // NODE/EDGE events with conflict resolution
//       const ops = ['node:add', 'node:update', 'node:remove', 'node:move', 'edge:add', 'edge:remove'];
//       ops.forEach(event => {
//         socket.on(event, async (data) => {
//           logger.info(`📨 Received ${event} from ${socket.id}:`, JSON.stringify(data, null, 2));
//           try {
//             await EnhancedSocketHandler.handleEvent(socket, event, data);
//           } catch (error) {
//             logger.error(`❌ Error in ${event}:`, error);
//             socket.emit('error', { message: error.message });
//           }
//         });
//       });

//       // CURSOR: handle per map
//       socket.on('cursor:update', ({ x, y }) => {
//         const mapId = socket.mapId || DEFAULT_MAP_ID;

//         if (!activeCursorsMap.has(mapId)) activeCursorsMap.set(mapId, {});

//         const cursors = activeCursorsMap.get(mapId);
//         cursors[socket.id] = { x, y, userId: activeConnectionsMap.get(socket.id)?.userId || socket.id };

//         // Broadcast updated cursors to everyone else in the same map
//         socket.to(`map:${mapId}`).emit('cursor:update', cursors);
//       });

//       // JOIN MAP
//       socket.on('join-map', ({ mapId }) => {
//         socket.join(`map:${mapId}`);
//         socket.mapId = mapId;

//         const conn = activeConnectionsMap.get(socket.id);
//         if (conn) conn.mapId = mapId;

//         logger.info(`📍 Client ${socket.id} joined map: ${mapId}`);
//         socket.emit('joined-map', { mapId });

//         // Send existing cursors to the newly joined user
//         if (activeCursorsMap.has(mapId)) {
//           socket.emit('cursor:update', activeCursorsMap.get(mapId));
//         }
//       });

//       // LEAVE MAP
//       socket.on('leave-map', ({ mapId }) => {
//         socket.leave(`map:${mapId}`);
//         logger.info(`👋 Client ${socket.id} left map: ${mapId}`);
//       });

//       // DISCONNECT
//       socket.on('disconnect', () => {
//         logger.info(`❌ Client disconnected: ${socket.id} (User: ${userId})`);

//         activeConnectionsMap.delete(socket.id);

//         const mapId = socket.mapId || DEFAULT_MAP_ID;
//         if (activeCursorsMap.has(mapId)) {
//           const cursors = activeCursorsMap.get(mapId);
//           delete cursors[socket.id];
//           socket.to(`map:${mapId}`).emit('cursor:update', cursors);
//         }

//         socket.broadcast.emit('user:left', { userId });
//       });
//     });

//     logger.info('✅ WebSocket server initialized');
//     return io;
//   }

//   // Handle all events with conflict resolution
//   static async handleEvent(socket, event, data) {
//     const mapId = data.mapId || DEFAULT_MAP_ID;
//     let originalHandler;

//     switch (event) {
//       case 'node:add':
//         originalHandler = async (op) => {
//           logger.info(`➕ Adding node: ${op.node?.id}`);
//           const newNode = new Node({
//             nodeId: op.node.id,
//             mapId,
//             content: op.node.label || '',
//             label: op.node.label || '',
//             position: op.node.position,
//             style: { color: op.node.color, shape: op.node.shape || 'circle' },
//             vectorClock: op.vectorClock || {},
//             isDeleted: false
//           });
//           await newNode.save();
//           logger.info(`✅ Node added: ${op.node.id}`);
//           socket.broadcast.emit('node:add', { node: op.node, userId: op.userId });
//         };
//         break;

//       case 'node:update':
//         originalHandler = async (op) => {
//           logger.info(`🔄 Processing node:update for nodeId: ${op.nodeId}`);

//           const updates = {};

//           // Handle label (store in both content and label fields)
//           if (op.updates?.label !== undefined) {
//             updates.content = op.updates.label;
//             updates.label = op.updates.label;
//             logger.info(`  📝 Updating label to: ${op.updates.label}`);
//           }

//           if (op.updates?.color !== undefined) {
//             updates['style.color'] = op.updates.color;
//             logger.info(`  🎨 Updating color to: ${op.updates.color}`);
//           }

//           if (op.updates?.shape !== undefined) {
//             updates['style.shape'] = op.updates.shape;
//             logger.info(`  🔷 Updating shape to: ${op.updates.shape}`);
//           }

//           // Update vector clock
//           if (op.vectorClock) {
//             updates.vectorClock = op.vectorClock;
//             logger.info(`  🕐 Updating vectorClock:`, op.vectorClock);
//           }

//           updates.updatedAt = new Date();
//           updates.$inc = { version: 1 };

//           logger.info(`📝 Executing update for node ${op.nodeId}:`, updates);

//           const result = await Node.updateOne(
//             { nodeId: op.nodeId, mapId: op.mapId || mapId },
//             { $set: updates, $inc: { version: 1 } }
//           );

//           logger.info(`✅ Update result:`, { matched: result.matchedCount, modified: result.modifiedCount });

//           if (result.matchedCount === 0) {
//             logger.warn(`⚠️ Node not found: ${op.nodeId}`);
//           }

//           // Broadcast to other clients
//           socket.broadcast.emit('node:update', {
//             nodeId: op.nodeId,
//             updates: op.updates,
//             userId: op.userId
//           });
//         };
//         break;

//       case 'node:remove':
//         originalHandler = async (op) => {
//           logger.info(`🗑️ Removing node: ${op.nodeId}`);
//           await Node.updateOne(
//             { nodeId: op.nodeId, mapId },
//             { $set: { isDeleted: true, updatedAt: new Date() } }
//           );
//           socket.broadcast.emit('node:remove', { nodeId: op.nodeId, userId: op.userId });
//         };
//         break;

//       case 'node:move':
//         originalHandler = async (op) => {
//           logger.info(`📍 Moving node: ${op.nodeId} to`, op.position);
//           await Node.updateOne(
//             { nodeId: op.nodeId, mapId },
//             { $set: { position: op.position, updatedAt: new Date() } }
//           );
//           socket.broadcast.emit('node:move', { nodeId: op.nodeId, position: op.position, userId: op.userId });
//         };
//         break;

//       case 'edge:add':
//         originalHandler = async (op) => {
//           logger.info(`🔗 Adding edge: ${op.edge?.id}`);
//           const newEdge = new Edge({
//             edgeId: op.edge.id,
//             mapId,
//             from: op.edge.source,
//             to: op.edge.target,
//             isDeleted: false
//           });
//           await newEdge.save();
//           socket.broadcast.emit('edge:add', { edge: op.edge, userId: op.userId });
//         };
//         break;

//       case 'edge:remove':
//         originalHandler = async (op) => {
//           logger.info(`🗑️ Removing edge: ${op.edgeId}`);
//           await Edge.updateOne(
//             { edgeId: op.edgeId, mapId },
//             { $set: { isDeleted: true, updatedAt: new Date() } }
//           );
//           socket.broadcast.emit('edge:remove', { edgeId: op.edgeId, userId: op.userId });
//         };
//         break;
//     }

//     await EnhancedSocketHandler.handleWithConflictResolution(socket, {
//       ...data,
//       type: event.toUpperCase().replace(':', '_')
//     }, originalHandler);
//   }

//   // Conflict resolution core
//   static async handleWithConflictResolution(socket, operation, originalHandler) {
//     try {
//       const mapId = operation.mapId || DEFAULT_MAP_ID;
//       const enhancedOp = {
//         ...operation,
//         mapId,
//         timestamp: operation.timestamp || Date.now(),
//         vectorClock: operation.vectorClock || operation.vc || {},
//         userId: operation.userId || socket.id
//       };

//       logger.info(`🔍 Processing operation type: ${enhancedOp.type}, vectorClock:`, enhancedOp.vectorClock);

//       const pendingOps = await this._getPendingOperations(mapId, enhancedOp);

//       if (pendingOps.length > 0) {
//         logger.info(`🔀 Concurrent operations detected: ${pendingOps.length + 1} total`);
//         const mergeResult = await conflictResolver.mergeConcurrentOperations(
//           mapId,
//           [...pendingOps, enhancedOp],
//           { strategy: 'crdt_auto', currentState: await this._getCurrentState(mapId) }
//         );

//         if (!mergeResult.success) {
//           socket.emit('operation:error', { operationId: enhancedOp.id, error: mergeResult.error });
//           return;
//         }

//         if (mergeResult.conflicts.length > 0) {
//           logger.info(`⚠️ Conflicts found: ${mergeResult.conflicts.length}`);
//           socket.emit('operation:conflicts', {
//             operationId: enhancedOp.id,
//             conflicts: mergeResult.conflicts.map(c => ({ type: c.reason, resolution: c.resolution.strategy }))
//           });
//         }

//         for (const resolved of mergeResult.resolved) {
//           if (resolved.operation) {
//             logger.info(`🔧 Applying resolved operation`);
//             await originalHandler(resolved.operation);
//           }
//         }

//         this._broadcastMergedState(socket, mapId, mergeResult.finalState);
//       } else {
//         // NO CONCURRENT OPERATIONS - just execute the handler
//         logger.info(`✅ No conflicts detected, executing handler directly`);
//         await originalHandler(enhancedOp);

//         // Emit success to client
//         socket.emit('operation:success', {
//           operationId: enhancedOp.id || `op_${Date.now()}`,
//           type: enhancedOp.type
//         });
//         logger.info(`✅ Operation completed successfully`);
//       }

//       await this._logOperation(enhancedOp);

//     } catch (error) {
//       logger.error('❌ Enhanced handler error:', error);
//       socket.emit('operation:error', { operationId: operation.id, error: error.message });
//     }
//   }

//   // Get pending ops
//   static async _getPendingOperations(mapId, currentOp) {
//     try {
//       const fiveSecondsAgo = Date.now() - 5000;
//       const recentOps = await Operation.find({
//         mapId,
//         timestamp: { $gte: new Date(fiveSecondsAgo) },
//         status: { $in: ['pending', 'applied'] }
//       }).sort({ timestamp: 1 });

//       return recentOps.filter(op => {
//         const comp = vectorClockService.compare(
//           vectorClockService.fromObject(op.vectorClock),
//           vectorClockService.fromObject(currentOp.vectorClock)
//         );
//         return comp === 'concurrent';
//       }).map(op => ({ ...op.toObject(), vectorClock: op.vectorClock, userId: op.userId }));
//     } catch (err) {
//       logger.error('Error getting pending operations:', err);
//       return [];
//     }
//   }

//   // Get current state
//   static async _getCurrentState(mapId) {
//     try {
//       const nodes = await Node.find({ mapId, isDeleted: false }).lean();
//       const edges = await Edge.find({ mapId, isDeleted: false }).lean();
//       const state = { nodes: {}, edges: {} };
//       nodes.forEach(n => state.nodes[n.nodeId] = { 
//         id: n.nodeId, 
//         label: n.label || n.content, 
//         position: n.position, 
//         color: n.style?.color, 
//         shape: n.style?.shape,
//         vectorClock: n.vectorClock || {}
//       });
//       edges.forEach(e => state.edges[e.edgeId] = { 
//         id: e.edgeId, 
//         source: e.from, 
//         target: e.to, 
//         isDeleted: false 
//       });
//       return state;
//     } catch (err) {
//       logger.error('Error getting current state:', err);
//       return { nodes: {}, edges: {} };
//     }
//   }

//   // Broadcast merged state
//   static _broadcastMergedState(socket, mapId, state) {
//     const broadcast = {
//       type: 'state:merged',
//       mapId,
//       nodes: Object.values(state.nodes).filter(n => !n.isDeleted),
//       edges: Object.values(state.edges).filter(e => !e.isDeleted),
//       timestamp: Date.now()
//     };
//     logger.info(`📡 Broadcasting merged state to clients`);
//     socket.emit('state:merged', broadcast);
//     socket.broadcast.emit('state:merged', broadcast);
//   }

//   // Log operation
//   static async _logOperation(op) {
//     try {
//       const serverSeq = await Operation.countDocuments({ mapId: op.mapId }) + 1;
//       const opLog = new Operation({
//         operationId: op.id || `op_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
//         mapId: op.mapId,
//         type: op.type,
//         payload: op,
//         vectorClock: vectorClockService.fromObject(op.vectorClock),
//         timestamp: new Date(op.timestamp),
//         userId: op.userId,
//         clientSequence: op.clientSequence || 0,
//         serverSequence: serverSeq,
//         status: 'applied'
//       });
//       await opLog.save();
//       logger.info(`📝 Operation logged: ${opLog.operationId}`);
//     } catch (err) {
//       logger.error('Error logging operation:', err);
//     }
//   }

//   // Ensure default map
//   static async ensureDefaultMap() {
//     try {
//       const exists = await MapModel.findOne({ mapId: DEFAULT_MAP_ID });
//       if (!exists) {
//         await new MapModel({ 
//           mapId: DEFAULT_MAP_ID, 
//           title: 'Default Map', 
//           description: 'Auto-created', 
//           ownerId: 'system', 
//           isDeleted: false 
//         }).save();
//         logger.info('✅ Created default map');
//       }
//     } catch (err) {
//       logger.error('❌ Error creating default map:', err.message);
//     }
//   }

// }

// module.exports = EnhancedSocketHandler;
// da akhro


const conflictResolver = require('../services/conflictResolver');
const vectorClockService = require('../services/vectorClock');
const Node = require('../models/Node');
const Edge = require('../models/Edge');
const Operation = require('../models/Operation');
const MapModel = require('../models/Map');
const logger = require('../utils/logger');

let io;
let activeConnectionsMap = new Map(); // shared map for connections
let activeCursorsMap = new Map();     // shared map for cursors per map

const DEFAULT_MAP_ID = 'default_map';

class EnhancedSocketHandler {

  // Inject Map instance from outside (singleton)
  static setActiveConnectionsMap(map) {
    if (!(map instanceof Map)) {
      throw new Error('Expected a Map instance');
    }
    activeConnectionsMap = map;
  }

  // Setup WebSocket server
  static setupWebSocket(server) {
    const { Server } = require('socket.io');

    io = new Server(server, {
      cors: {
        origin: process.env.CLIENT_URL || 'http://localhost:5173',
        credentials: true,
        methods: ['GET', 'POST']
      },
      pingTimeout: 60000,
      pingInterval: 25000
    });

    activeConnectionsMap = new Map();
    activeCursorsMap = new Map();
    //this.ensureDefaultMap();

    io.on('connection', (socket) => {
      const userId = socket.handshake.query.userId || socket.id;
      logger.info(`✅ Client connected: ${socket.id} (User: ${userId})`);

      activeConnectionsMap.set(socket.id, {
        socketId: socket.id,
        userId,
        connectedAt: new Date(),
        mapId: DEFAULT_MAP_ID
      });

      // SYNC REQUEST
      socket.on('sync:request', async (data) => {
        try {
          const mapId = data?.mapId || DEFAULT_MAP_ID;
          logger.info(`📥 Sync request from ${socket.id} for map: ${mapId}`);

          const nodes = await Node.find({ mapId, isDeleted: false }).lean();
          const edges = await Edge.find({ mapId, isDeleted: false }).lean();

          socket.emit('sync:response', {
            nodes: nodes.map(n => ({
              id: n.nodeId,
              label: n.label || n.content || 'Node',
              position: n.position,
              color: n.style?.color || '#3b82f6',
              shape: n.style?.shape || 'circle'
            })),
            edges: edges.map(e => ({
              id: e.edgeId,
              source: e.from,
              target: e.to
            }))
          });
        } catch (error) {
          logger.error('❌ Sync error:', error);
          socket.emit('sync:error', { error: error.message });
        }
      });

      // NODE/EDGE events with conflict resolution
      const ops = ['node:add', 'node:update', 'node:remove', 'node:move', 'edge:add', 'edge:remove'];
      ops.forEach(event => {
        socket.on(event, async (data) => {
          logger.info(`📨 Received ${event} from ${socket.id}:`, JSON.stringify(data, null, 2));
          try {
            await EnhancedSocketHandler.handleEvent(socket, event, data);
          } catch (error) {
            logger.error(`❌ Error in ${event}:`, error);
            socket.emit('error', { message: error.message });
          }
        });
      });

      // CURSOR: handle per map
      socket.on('cursor:update', ({ x, y }) => {
        const mapId = socket.mapId || DEFAULT_MAP_ID;

        if (!activeCursorsMap.has(mapId)) activeCursorsMap.set(mapId, {});

        const cursors = activeCursorsMap.get(mapId);
        cursors[socket.id] = { x, y, userId: activeConnectionsMap.get(socket.id)?.userId || socket.id };

        // Broadcast updated cursors to everyone else in the same map
        socket.to(`map:${mapId}`).emit('cursor:update', cursors);
      });

      // JOIN MAP
      socket.on('join-map', ({ mapId }) => {
        socket.join(`map:${mapId}`);
        socket.mapId = mapId;

        const conn = activeConnectionsMap.get(socket.id);
        if (conn) conn.mapId = mapId;

        logger.info(`📍 Client ${socket.id} joined map: ${mapId}`);
        socket.emit('joined-map', { mapId });

        // Send existing cursors to the newly joined user
        if (activeCursorsMap.has(mapId)) {
          socket.emit('cursor:update', activeCursorsMap.get(mapId));
        }
      });

      // LEAVE MAP
      socket.on('leave-map', ({ mapId }) => {
        socket.leave(`map:${mapId}`);
        logger.info(`👋 Client ${socket.id} left map: ${mapId}`);
      });

      // DISCONNECT
      socket.on('disconnect', () => {
        logger.info(`❌ Client disconnected: ${socket.id} (User: ${userId})`);

        activeConnectionsMap.delete(socket.id);

        const mapId = socket.mapId || DEFAULT_MAP_ID;
        if (activeCursorsMap.has(mapId)) {
          const cursors = activeCursorsMap.get(mapId);
          delete cursors[socket.id];
          socket.to(`map:${mapId}`).emit('cursor:update', cursors);
        }

        socket.broadcast.emit('user:left', { userId });
      });
    });

    logger.info('✅ WebSocket server initialized');
    return io;
  }

  // Handle all events with conflict resolution
  static async handleEvent(socket, event, data) {
    const mapId = data.mapId || DEFAULT_MAP_ID;
    let originalHandler;

    switch (event) {
      case 'node:add':
        originalHandler = async (op) => {
          logger.info(`➕ Adding node: ${op.node?.id}`);
          const newNode = new Node({
            nodeId: op.node.id,
            mapId,
            content: op.node.label || '',
            label: op.node.label || '',
            position: op.node.position,
            style: { color: op.node.color, shape: op.node.shape || 'circle' },
            vectorClock: op.vectorClock || {},
            isDeleted: false
          });
          await newNode.save();
          logger.info(`✅ Node added: ${op.node.id}`);
          socket.broadcast.emit('node:add', { node: op.node, userId: op.userId });
        };
        break;

      case 'node:update':
        originalHandler = async (op) => {
          logger.info(`🔄 Processing node:update for nodeId: ${op.nodeId}`);

          const updates = {};

          // Handle label (store in both content and label fields)
          if (op.updates?.label !== undefined) {
            updates.content = op.updates.label;
            updates.label = op.updates.label;
            logger.info(`  📝 Updating label to: ${op.updates.label}`);
          }

          if (op.updates?.color !== undefined) {
            updates['style.color'] = op.updates.color;
            logger.info(`  🎨 Updating color to: ${op.updates.color}`);
          }

          if (op.updates?.shape !== undefined) {
            updates['style.shape'] = op.updates.shape;
            logger.info(`  🔷 Updating shape to: ${op.updates.shape}`);
          }

          // Update vector clock
          if (op.vectorClock) {
            updates.vectorClock = op.vectorClock;
            logger.info(`  🕐 Updating vectorClock:`, op.vectorClock);
          }

          updates.updatedAt = new Date();

          logger.info(`📝 Executing update for node ${op.nodeId}:`, updates);

          const result = await Node.updateOne(
            { nodeId: op.nodeId, mapId: op.mapId || mapId },
            { $set: updates, $inc: { version: 1 } }
          );

          logger.info(`✅ Update result:`, { matched: result.matchedCount, modified: result.modifiedCount });
          // ⬇️⬇️⬇️ PASTE THE VERIFICATION CODE RIGHT HERE ⬇️⬇️⬇️
          if (result.matchedCount > 0) {
            const updatedNode = await Node.findOne({ nodeId: op.nodeId }).lean();
            logger.info(`🔍 DATABASE VERIFICATION SUCCESS:`);
            logger.info(`  Node ID: ${updatedNode.nodeId}`);
            logger.info(`  Label: ${updatedNode.label}`);
            logger.info(`  VectorClock:`, updatedNode.vectorClock);
            logger.info(`  Version: ${updatedNode.version}`);
          } else {
            logger.error(`❌ DATABASE VERIFICATION FAILED: Node ${op.nodeId} not found!`);
          }
          // ⬆️⬆️⬆️ END OF VERIFICATION CODE ⬆️⬆️⬆️

          if (result.matchedCount === 0) {
            logger.warn(`⚠️ Node not found: ${op.nodeId}`);
          }

          // Broadcast to other clients
          socket.broadcast.emit('node:update', {
            nodeId: op.nodeId,
            updates: op.updates,
            userId: op.userId
          });
        };
        break;

      case 'node:remove':
        originalHandler = async (op) => {
          logger.info(`🗑️ Removing node: ${op.nodeId}`);
          await Node.updateOne(
            { nodeId: op.nodeId, mapId },
            { $set: { isDeleted: true, updatedAt: new Date() } }
          );
          socket.broadcast.emit('node:remove', { nodeId: op.nodeId, userId: op.userId });
        };
        break;

      case 'node:move':
        originalHandler = async (op) => {
          logger.info(`📍 Moving node: ${op.nodeId} to`, op.position);
          await Node.updateOne(
            { nodeId: op.nodeId, mapId },
            { $set: { position: op.position, updatedAt: new Date() } }
          );
          socket.broadcast.emit('node:move', { nodeId: op.nodeId, position: op.position, userId: op.userId });
        };
        break;

      case 'edge:add':
        originalHandler = async (op) => {
          try {
            // Extract edge data - handle multiple formats
            const edgeId = op.edge?.id || op.edgeId || `edge_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            const source = op.edge?.source || op.source;
            const target = op.edge?.target || op.target;
            
            if (!source || !target) {
              throw new Error('Edge source and target are required');
            }
            
            logger.info(`🔗 Adding edge: ${edgeId} from ${source} to ${target}`);
            
            // Check if edge already exists
            const existingEdge = await Edge.findOne({ 
              edgeId, 
              mapId, 
              isDeleted: false 
            });
            
            if (existingEdge) {
              logger.warn(`⚠️ Edge ${edgeId} already exists, skipping`);
              return;
            }
            
            const newEdge = new Edge({
              edgeId,
              mapId,
              from: source,
              to: target,
              isDeleted: false
            });
            
            await newEdge.save();
            logger.info(`✅ Edge saved successfully: ${edgeId}`);
            
            // Broadcast to other clients
            socket.broadcast.emit('edge:add', { 
              edge: { id: edgeId, source, target }, 
              userId: op.userId 
            });
          } catch (error) {
            logger.error(`❌ Error adding edge:`, error);
            throw error;
          }
        };
        break;

      case 'edge:remove':
        originalHandler = async (op) => {
          try {
            // Extract edgeId from multiple possible locations
            const edgeId = op.edgeId || op.edge?.id || op.id;
            
            if (!edgeId) {
              throw new Error('Edge ID is required for removal');
            }
            
            logger.info(`🗑️ Removing edge: ${edgeId}`);
            
            const result = await Edge.updateOne(
              { edgeId, mapId },
              { $set: { isDeleted: true, updatedAt: new Date() } }
            );
            
            if (result.matchedCount === 0) {
              logger.warn(`⚠️ Edge ${edgeId} not found for removal`);
            } else {
              logger.info(`✅ Edge ${edgeId} marked as deleted`);
            }
            
            socket.broadcast.emit('edge:remove', { edgeId, userId: op.userId });
          } catch (error) {
            logger.error(`❌ Error removing edge:`, error);
            throw error;
          }
        };
        break;
    }

    await EnhancedSocketHandler.handleWithConflictResolution(socket, {
      ...data,
      type: event.toUpperCase().replace(':', '_')
    }, originalHandler);
  }

  // Normalize operation structure for conflict resolver
  static _normalizeOperationForConflictResolver(operation) {
    const normalized = { ...operation };
    
    // Normalize edge operations - ensure both edge object and direct source/target exist
    if (normalized.type === 'EDGE_ADD' || normalized.type === 'EDGE_CREATE') {
      // Extract from edge object if present
      if (normalized.edge) {
        normalized.source = normalized.edge.source || normalized.edge.from || normalized.source;
        normalized.target = normalized.edge.target || normalized.edge.to || normalized.target;
        normalized.edgeId = normalized.edge.id || normalized.edgeId;
      }
      
      // Also handle if source/target are already at top level (but not in edge object)
      if (!normalized.source && normalized.from) {
        normalized.source = normalized.from;
      }
      if (!normalized.target && normalized.to) {
        normalized.target = normalized.to;
      }
    }
    
    // Normalize from payload if it exists (from pending operations)
    if (normalized.payload && typeof normalized.payload === 'object') {
      // Merge payload data into normalized
      Object.assign(normalized, normalized.payload);
      
      // Re-extract edge data after merging payload
      if ((normalized.type === 'EDGE_ADD' || normalized.type === 'EDGE_CREATE') && normalized.edge) {
        normalized.source = normalized.edge.source || normalized.edge.from || normalized.source;
        normalized.target = normalized.edge.target || normalized.edge.to || normalized.target;
        normalized.edgeId = normalized.edge.id || normalized.edgeId;
      }
    }
    
    return normalized;
  }

  // Normalize resolved operation back to handler format
  static _normalizeOperationForHandler(operation) {
    const normalized = { ...operation };
    
    // Ensure edge operations have the edge object structure
    if (normalized.type === 'EDGE_ADD' || normalized.type === 'EDGE_CREATE') {
      // If edge object doesn't exist, create it from available data
      if (!normalized.edge) {
        const edgeId = normalized.edgeId || normalized.id || `edge_${Date.now()}`;
        const source = normalized.source || normalized.from;
        const target = normalized.target || normalized.to;
        
        if (source && target) {
          normalized.edge = {
            id: edgeId,
            source: source,
            target: target
          };
        }
      } else {
        // Ensure edge object has all required fields
        normalized.edge.id = normalized.edge.id || normalized.edgeId || normalized.id;
        normalized.edge.source = normalized.edge.source || normalized.edge.from || normalized.source;
        normalized.edge.target = normalized.edge.target || normalized.edge.to || normalized.target;
      }
      
      // Also preserve direct fields for backward compatibility
      normalized.edgeId = normalized.edgeId || normalized.edge?.id;
      normalized.source = normalized.source || normalized.edge?.source;
      normalized.target = normalized.target || normalized.edge?.target;
    }
    
    return normalized;
  }

  // Conflict resolution core
  static async handleWithConflictResolution(socket, operation, originalHandler) {
    try {
      const mapId = operation.mapId || DEFAULT_MAP_ID;
      const enhancedOp = this._normalizeOperationForConflictResolver({
        ...operation,
        mapId,
        timestamp: operation.timestamp || Date.now(),
        vectorClock: operation.vectorClock || operation.vc || {},
        userId: operation.userId || socket.id,
        id: operation.id || `op_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
      });

      logger.info(`🔍 Processing operation type: ${enhancedOp.type}, vectorClock:`, enhancedOp.vectorClock);
      logger.info(`🆔 Operation ID: ${enhancedOp.id}`);
      if (enhancedOp.type === 'EDGE_ADD' || enhancedOp.type === 'EDGE_CREATE') {
        logger.info(`🔗 Edge operation - source: ${enhancedOp.source}, target: ${enhancedOp.target}, edge:`, enhancedOp.edge);
      }

      // 🔧 FIX: Log operation FIRST as 'pending' so other concurrent ops can find it
      logger.info(`📝 Logging operation as 'pending'...`);
      await this._logOperation(enhancedOp, 'pending');
      logger.info(`✅ Operation logged successfully`);

      logger.info(`🔍 Now checking for pending operations...`);
      const pendingOps = await this._getPendingOperations(mapId, enhancedOp);

      if (pendingOps.length > 0) {
        logger.info(`🔀 Concurrent operations detected: ${pendingOps.length + 1} total`);
        
        // Normalize pending operations for conflict resolver
        const normalizedPendingOps = pendingOps.map(op => {
          const normalized = this._normalizeOperationForConflictResolver({
            ...op.payload || op,
            id: op.operationId,
            vectorClock: op.vectorClock,
            userId: op.userId,
            timestamp: op.timestamp || op.createdAt
          });
          return normalized;
        });
        
        const mergeResult = await conflictResolver.mergeConcurrentOperations(
          mapId,
          [...normalizedPendingOps, enhancedOp],
          { strategy: 'crdt_auto', currentState: await this._getCurrentState(mapId) }
        );

        if (!mergeResult.success) {
          socket.emit('operation:error', { operationId: enhancedOp.id, error: mergeResult.error });
          await this._updateOperationStatus(enhancedOp.id, 'failed');
          return;
        }

        if (mergeResult.conflicts.length > 0) {
          logger.info(`⚠️ Conflicts found: ${mergeResult.conflicts.length}`);
          socket.emit('operation:conflicts', {
            operationId: enhancedOp.id,
            conflicts: mergeResult.conflicts.map(c => ({ type: c.reason, resolution: c.resolution.strategy }))
          });
        }

        for (const resolved of mergeResult.resolved) {
          if (resolved.operation) {
            logger.info(`🔧 Applying resolved operation`);
            // Normalize resolved operation back to handler format
            const normalizedResolved = this._normalizeOperationForHandler(resolved.operation);
            await originalHandler(normalizedResolved);
          }
        }

        this._broadcastMergedState(socket, mapId, mergeResult.finalState);

        // Update all involved operations to 'applied'
        await this._updateOperationStatus(enhancedOp.id, 'applied');
        for (const op of pendingOps) {
          await this._updateOperationStatus(op.operationId, 'applied');
        }
      } else {
        // NO CONCURRENT OPERATIONS - just execute the handler
        logger.info(`✅ No conflicts detected, executing handler directly`);
        const normalizedForHandler = this._normalizeOperationForHandler(enhancedOp);
        await originalHandler(normalizedForHandler);

        // Emit success to client
        socket.emit('operation:success', {
          operationId: enhancedOp.id,
          type: enhancedOp.type
        });
        logger.info(`✅ Operation completed successfully`);

        // Update status to 'applied'
        await this._updateOperationStatus(enhancedOp.id, 'applied');
      }

    } catch (error) {
      logger.error('❌ Enhanced handler error:', error);
      logger.error('Error stack:', error.stack);
      socket.emit('operation:error', { operationId: operation.id, error: error.message });
      if (operation.id) {
        await this._updateOperationStatus(operation.id, 'failed');
      }
    }
  }

  // Get pending ops
  static async _getPendingOperations(mapId, currentOp) {
    try {
      const fiveSecondsAgo = Date.now() - 5000;

      logger.info(`🔍 Checking for pending operations:`);
      logger.info(`  MapID: ${mapId}`);
      logger.info(`  Current op ID: ${currentOp.id}`);
      logger.info(`  Current op VC: ${JSON.stringify(currentOp.vectorClock)}`);
      logger.info(`  Searching from: ${new Date(fiveSecondsAgo).toISOString()}`);

      // 🔥 FIX 1 — The missing database query
      const recentOps = await Operation.find({
        mapId,
        status: { $in: ['pending', 'logged'] },
        operationId: { $ne: currentOp.id }, // avoid comparing to itself
        createdAt: { $gte: new Date(fiveSecondsAgo) }
      });

      logger.info(`  Found ${recentOps.length} recent ops`);

      // 🔥 FIX 2 — Now we can filter correctly
      const concurrent = recentOps
        .filter(op => {
          logger.info(`  📊 Comparing with op ${op.operationId}:`);

          const opVectorClock =
            op.vectorClock instanceof Map
              ? vectorClockService.toObject(op.vectorClock)
              : op.vectorClock;

          const currentVectorClock = currentOp.vectorClock;

          logger.info(`    Original Op VC:`, opVectorClock);
          logger.info(`    Original Current VC:`, currentVectorClock);

          const vc1 = vectorClockService.fromObject(opVectorClock);
          const vc2 = vectorClockService.fromObject(currentVectorClock);

          logger.info(
            `    Converted VC1 (entries):`,
            Array.from(vc1.entries())
          );
          logger.info(
            `    Converted VC2 (entries):`,
            Array.from(vc2.entries())
          );

          const comp = vectorClockService.compare(vc1, vc2);
          logger.info(`    ⚡ Comparison result: "${comp}"`);

          const isConcurrent = comp === 'concurrent';
          logger.info(
            `    ${isConcurrent ? '✅ IS CONCURRENT' : '❌ NOT CONCURRENT'}`
          );

          return isConcurrent;
        })
        .map(op => {
          const vectorClock =
            op.vectorClock instanceof Map
              ? vectorClockService.toObject(op.vectorClock)
              : op.vectorClock;

          // Extract the operation data from payload if it exists
          const opData = op.toObject();
          const payload = opData.payload || {};
          
          // Merge payload with operation data, prioritizing payload
          return {
            ...opData,
            ...payload,
            vectorClock,
            userId: op.userId || payload.userId,
            operationId: opData.operationId || payload.id,
            id: opData.operationId || payload.id,
            timestamp: opData.timestamp || opData.createdAt || payload.timestamp
          };
        });

      logger.info(`  🎯 Total concurrent ops found: ${concurrent.length}`);
      if (concurrent.length > 0) {
        logger.info(`  🔥 CONCURRENT OPERATIONS DETECTED!`);
      }

      return concurrent;
    } catch (err) {
      logger.error('❌ Error getting pending operations:', err);
      logger.error('Stack trace:', err.stack);
      return [];
    }
  }


  // Get current state
  static async _getCurrentState(mapId) {
    try {
      const nodes = await Node.find({ mapId, isDeleted: false }).lean();
      const edges = await Edge.find({ mapId, isDeleted: false }).lean();
      const state = { nodes: {}, edges: {} };
      nodes.forEach(n => state.nodes[n.nodeId] = {
        id: n.nodeId,
        label: n.label || n.content,
        position: n.position,
        color: n.style?.color,
        shape: n.style?.shape,
        vectorClock: n.vectorClock || {}
      });
      edges.forEach(e => state.edges[e.edgeId] = {
        id: e.edgeId,
        source: e.from,
        target: e.to,
        isDeleted: false
      });
      return state;
    } catch (err) {
      logger.error('Error getting current state:', err);
      return { nodes: {}, edges: {} };
    }
  }

  // Broadcast merged state
  static _broadcastMergedState(socket, mapId, state) {
    const broadcast = {
      type: 'state:merged',
      mapId,
      nodes: Object.values(state.nodes).filter(n => !n.isDeleted),
      edges: Object.values(state.edges).filter(e => !e.isDeleted),
      timestamp: Date.now()
    };
    logger.info(`📡 Broadcasting merged state to clients`);
    socket.emit('state:merged', broadcast);
    socket.broadcast.emit('state:merged', broadcast);
  }

  // Log operation
  static async _logOperation(op, status = 'applied') {
    try {
      logger.info(`📝 _logOperation called with ID: ${op.id}, status: ${status}`);

      if (!op.id) {
        logger.error(`❌ Operation ID is missing! Op:`, op);
        throw new Error('Operation ID is required');
      }

      const serverSeq = await Operation.countDocuments({ mapId: op.mapId }) + 1;

      // Handle vector clock conversion safely
      let vectorClockValue;
      try {
        vectorClockValue = vectorClockService.fromObject(op.vectorClock);
        logger.info(`🕐 Vector clock converted:`, vectorClockValue);
      } catch (vcErr) {
        logger.warn(`⚠️ Vector clock conversion failed, using raw value:`, vcErr.message);
        vectorClockValue = op.vectorClock || {};
      }

      // Create operation document
      const opData = {
        operationId: op.id,
        mapId: op.mapId,
        type: op.type,
        payload: op,
        vectorClock: vectorClockValue,
        timestamp: new Date(op.timestamp),
        userId: op.userId,
        clientSequence: op.clientSequence || 0,
        serverSequence: serverSeq,
        status: status
      };

      logger.info(`💾 Creating operation document:`, {
        operationId: opData.operationId,
        type: opData.type,
        status: opData.status,
        timestamp: opData.timestamp
      });

      const opLog = new Operation(opData);

      // Save with error handling
      const savedOp = await opLog.save();
      logger.info(`✅ Mongoose save returned:`, {
        id: savedOp._id,
        operationId: savedOp.operationId,
        status: savedOp.status
      });

      // Verify it was saved
      const saved = await Operation.findOne({ operationId: op.id }).lean();
      if (saved) {
        logger.info(`✅ Operation verified in DB: ${saved.operationId}, status: ${saved.status}`);
      } else {
        logger.error(`❌ Operation NOT FOUND after save! operationId: ${op.id}`);
        throw new Error('Operation save verification failed');
      }

    } catch (err) {
      logger.error('❌ Error logging operation:', err.message);
      logger.error('Stack:', err.stack);
      throw err; // Re-throw to catch it in the caller
    }
  }

  // Update operation status
  static async _updateOperationStatus(operationId, status) {
    try {
      await Operation.updateOne(
        { operationId },
        { $set: { status, updatedAt: new Date() } }
      );
      logger.info(`📝 Operation ${operationId} status updated to: ${status}`);
    } catch (err) {
      logger.error('Error updating operation status:', err);
    }
  }

  // Ensure default map
  static async ensureDefaultMap() {
    try {
      const exists = await MapModel.findOne({ mapId: DEFAULT_MAP_ID });
      if (!exists) {
        await new MapModel({
          mapId: DEFAULT_MAP_ID,
          title: 'Default Map',
          description: 'Auto-created',
          ownerId: 'system',
          isDeleted: false
        }).save();
        logger.info('✅ Created default map');
      }
    } catch (err) {
      logger.error('❌ Error creating default map:', err.message);
    }
  }

}

module.exports = EnhancedSocketHandler;