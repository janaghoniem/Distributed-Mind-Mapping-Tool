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
// server/src/services/EnhancedSocketHandler.js
// server/src/websocket/EnhancedSocketHandler.js
const Node = require('../models/Node');
const Edge = require('../models/Edge');
const logger = require('../utils/logger');
const conflictResolver = require('../services/conflictResolver');

let io;
let activeConnectionsMap = new Map();

const DEFAULT_MAP_ID = 'default_map';

class EnhancedSocketHandler {

  static setActiveConnectionsMap(map) {
    if (!(map instanceof Map)) throw new Error('Expected a Map instance');
    activeConnectionsMap = map;
  }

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

    io.on('connection', (socket) => {
      const userId = socket.handshake.query.userId || socket.id;
      logger.info(`✅ Client connected: ${socket.id} (User: ${userId})`);

      activeConnectionsMap.set(socket.id, {
        socketId: socket.id,
        userId,
        connectedAt: new Date(),
        mapId: DEFAULT_MAP_ID
      });

      socket.on('sync:request', async (data) => {
        try {
          const mapId = data?.mapId || DEFAULT_MAP_ID;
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

      const ops = ['node:add', 'node:update', 'node:remove', 'node:move', 'edge:add', 'edge:remove'];
      ops.forEach(event => {
        socket.on(event, async (data) => {
          try {
            await EnhancedSocketHandler.handleEvent(socket, event, data);
          } catch (error) {
            logger.error(`❌ Error in ${event}:`, error);
            socket.emit('error', { message: error.message });
          }
        });
      });

      socket.on('disconnect', () => {
        activeConnectionsMap.delete(socket.id);
      });
    });

    logger.info('✅ WebSocket server initialized');
    return io;
  }

  static async handleEvent(socket, event, data) {
    const mapId = data.mapId || DEFAULT_MAP_ID;
    const userId = data.userId || socket.id;

    switch (event) {

      case 'node:add': {
        const nodeId = data.node?.id;
        if (!nodeId) return;

        const op = {
          type: 'NODE_CREATE',
          node: data.node,
          nodeId,
          userId
        };

        conflictResolver.applyOperation(mapId, op);

        await Node.updateOne(
          { nodeId, mapId },
          {
            $set: {
              label: data.node.label || '',
              content: data.node.label || '',
              position: data.node.position,
              style: {
                color: data.node.color || '#3b82f6',
                shape: data.node.shape || 'circle'
              },
              isDeleted: false,
              vectorClock: Object.fromEntries(data.vectorClock || []),
              updatedAt: new Date()
            },
            $setOnInsert: {
              version: 0,
              createdAt: new Date()
            }
          },
          { upsert: true }
        );

        socket.broadcast.emit('node:add', { node: data.node, userId });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'NODE_ADD' });
        break;
      }

      case 'node:update': {
        const nodeId = data.nodeId;
        if (!nodeId) return;

        const op = {
          type: 'NODE_UPDATE',
          nodeId,
          updates: data.updates,
          userId
        };

        conflictResolver.applyOperation(mapId, op);

        const updates = {};
        if (data.updates?.label !== undefined) updates.label = updates.content = data.updates.label;
        if (data.updates?.color !== undefined) updates['style.color'] = data.updates.color;
        if (data.updates?.shape !== undefined) updates['style.shape'] = data.updates.shape;

        // ✅ FIX: always persist vectorClock from conflict resolver
        const latestVectorClock = conflictResolver.getVectorClock(mapId, nodeId);
        if (latestVectorClock) updates.vectorClock = latestVectorClock;

        updates.updatedAt = new Date();

        // ✅ FIX: upsert ensures true concurrent updates always persist
        await Node.updateOne({ nodeId, mapId }, { $set: updates, $inc: { version: 1 } }, { upsert: true });

        socket.broadcast.emit('node:update', { nodeId, updates: data.updates, userId });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'NODE_UPDATE' });
        break;
      }

      case 'node:remove': {
        const nodeId = data.nodeId;
        if (!nodeId) return;

        const op = { type: 'NODE_DELETE', nodeId, userId };
        conflictResolver.applyOperation(mapId, op);

        await Node.updateOne({ nodeId, mapId }, { $set: { isDeleted: true, updatedAt: new Date() } });

        socket.broadcast.emit('node:remove', { nodeId });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'NODE_REMOVE' });
        break;
      }

      case 'node:move': {
        const nodeId = data.nodeId;
        if (!nodeId) return;

        const op = { type: 'NODE_MOVE', nodeId, position: data.position, userId };
        conflictResolver.applyOperation(mapId, op);

        await Node.updateOne({ nodeId, mapId }, { $set: { position: data.position, updatedAt: new Date() } });

        socket.broadcast.emit('node:move', { nodeId, position: data.position });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'NODE_MOVE' });
        break;
      }

      case 'edge:add': {
        const edgeId = data.edge?.id;
        if (!edgeId) return;

        const op = { type: 'EDGE_CREATE', edge: data.edge, edgeId, userId };
        conflictResolver.applyOperation(mapId, op);

        await Edge.updateOne(
          { edgeId, mapId },
          {
            $set: {
              from: data.edge.source,
              to: data.edge.target,
              isDeleted: false,
              updatedAt: new Date()
            }
          },
          { upsert: true }
        );

        socket.broadcast.emit('edge:add', { edge: data.edge });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'EDGE_ADD' });
        break;
      }

      case 'edge:remove': {
        const edgeId = data.edgeId;
        if (!edgeId) return;

        const op = { type: 'EDGE_DELETE', edgeId, userId };
        conflictResolver.applyOperation(mapId, op);

        await Edge.updateOne({ edgeId, mapId }, { $set: { isDeleted: true, updatedAt: new Date() } });

        socket.broadcast.emit('edge:remove', { edgeId });
        socket.emit('operation:success', { operationId: `op_${Date.now()}`, type: 'EDGE_REMOVE' });
        break;
      }
    }
  }
}

module.exports = EnhancedSocketHandler;
