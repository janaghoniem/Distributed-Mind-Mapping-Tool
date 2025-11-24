require('dotenv').config({ path: './server/.env' });

const mongoose = require('mongoose');
const { connectDatabase } = require('./server/src/config/database');
const Node = require('./server/src/models/Node');
const { io } = require('socket.io-client');
const logger = console;

const SERVER_URL = 'http://localhost:3000';
const MAP_ID = 'test_map';
const NODE_ID = 'conflict_test_node';

(async () => {
  try {
    // 1️⃣ Connect to DB
    await connectDatabase();
    logger.log('✅ DB connected');

    // 2️⃣ Clean up any existing test node
    await Node.deleteOne({ nodeId: NODE_ID });
    
    // 3️⃣ Create fresh test node
    const testNode = new Node({
      nodeId: NODE_ID,
      mapId: MAP_ID,
      content: 'Initial Content',
      label: 'Initial Label',
      position: { x: 0, y: 0 },
      style: { color: '#ff0000', shape: 'circle' },
      vectorClock: { initial: 0 },
      isDeleted: false,
    });
    await testNode.save();
    logger.log('💾 Fresh test node created');

    // 4️⃣ Connect two clients
    const socket1 = io(SERVER_URL, { query: { userId: 'user1' } });
    const socket2 = io(SERVER_URL, { query: { userId: 'user2' } });

    [socket1, socket2].forEach((socket, idx) => {
      socket.on('connect', () => logger.log(`✅ Socket${idx + 1} connected`));
      
      socket.on('operation:success', (data) =>
        logger.log(`✅ Socket${idx + 1} operation:success:`, JSON.stringify(data, null, 2))
      );
      
      socket.on('operation:conflicts', (data) =>
        logger.log(`⚠️ Socket${idx + 1} operation:conflicts:`, JSON.stringify(data, null, 2))
      );
      
      socket.on('state:merged', (state) =>
        logger.log(`🔀 Socket${idx + 1} state:merged - nodes:`, state.nodes.length)
      );
    });

    // 5️⃣ Wait for both clients to connect
    await Promise.all([
      new Promise((res) => socket1.on('connect', res)),
      new Promise((res) => socket2.on('connect', res)),
    ]);

    logger.log('\n═══════════════════════════════════');
    logger.log('🧪 TEST 1: TRUE CONCURRENT UPDATES');
    logger.log('═══════════════════════════════════\n');

    // Send truly concurrent updates with IDENTICAL timestamps
    const now = Date.now();
    const timestamp = now;

    logger.log('🟢 Sending concurrent updates with same timestamp...\n');

    socket1.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'User 1 Node' },  // 🎯 CHANGED
      mapId: MAP_ID,
      userId: 'user1',
      timestamp: timestamp,
      vectorClock: { user1: 1, initial: 0 },
    });

    socket2.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'User 2 Node' },  // 🎯 CHANGED
      mapId: MAP_ID,
      userId: 'user2',
      timestamp: timestamp,
      vectorClock: { user2: 1, initial: 0 },
    });

    logger.log('✅ Updates sent from both clients\n');

    // 6️⃣ Wait and check
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 DATABASE STATE AFTER TEST 1');
      logger.log('═══════════════════════════════════\n');
      
      const node = await Node.findOne({ nodeId: NODE_ID }).lean();
      logger.log(`Label: ${node.label || node.content}`);
      logger.log(`VectorClock:`, node.vectorClock);
      logger.log(`Version: ${node.version}\n`);
    }, 3000);

    // 7️⃣ Test 2: Sequential updates (should NOT conflict)
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('🧪 TEST 2: SEQUENTIAL UPDATES (NO CONFLICT)');
      logger.log('═══════════════════════════════════\n');

      socket1.emit('node:update', {
        nodeId: NODE_ID,
        updates: { label: 'User 1 Sequential' },  // 🎯 CHANGED
        mapId: MAP_ID,
        userId: 'user1',
        timestamp: Date.now(),
        vectorClock: { user1: 2, user2: 1, initial: 0 },
      });

      // Wait 500ms before second update
      setTimeout(() => {
        socket2.emit('node:update', {
          nodeId: NODE_ID,
          updates: { label: 'User 2 Sequential' },  // 🎯 CHANGED
          mapId: MAP_ID,
          userId: 'user2',
          timestamp: Date.now(),
          vectorClock: { user1: 2, user2: 2, initial: 0 },
        });
      }, 500);
    }, 5000);

    // 8️⃣ Final check
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 FINAL DATABASE STATE');
      logger.log('═══════════════════════════════════\n');
      
      const finalNode = await Node.findOne({ nodeId: NODE_ID }).lean();
      logger.log('Full node:');
      logger.log(`  nodeId: ${finalNode.nodeId}`);
      logger.log(`  label: ${finalNode.label || finalNode.content}`);
      logger.log(`  vectorClock:`, finalNode.vectorClock);
      logger.log(`  version: ${finalNode.version}`);
      logger.log(`  updatedAt: ${finalNode.updatedAt}\n`);

      // Cleanup
      await Node.deleteOne({ nodeId: NODE_ID });
      logger.log('🧹 Test node cleaned up');

      // Disconnect
      socket1.disconnect();
      socket2.disconnect();
      logger.log('🛑 Clients disconnected');

      await mongoose.disconnect();
      logger.log('✅ DB disconnected, test finished');
      
      process.exit(0);
    }, 10000);

  } catch (err) {
    logger.error('❌ Test error:', err);
    process.exit(1);
  }
})();