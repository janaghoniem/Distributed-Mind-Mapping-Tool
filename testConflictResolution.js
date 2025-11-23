require('dotenv').config({ path: './server/.env' });

const mongoose = require('mongoose');
const { connectDatabase } = require('./server/src/config/database');
const Node = require('./server/src/models/Node');
const { io } = require('socket.io-client');
const logger = console;

const SERVER_URL = 'http://localhost:3000';
const MAP_ID = 'test_map';
const NODE_ID = 'node123';

(async () => {
  try {
    // 1️⃣ Connect to DB
    await connectDatabase();
    logger.log('✅ DB connected');

    // 2️⃣ Check initial node count
    const initialCount = await Node.countDocuments({ mapId: MAP_ID });
    logger.log(`📊 Initial node count: ${initialCount}`);

    // 3️⃣ Create test node
    let testNode = await Node.findOne({ nodeId: NODE_ID });
    if (!testNode) {
      testNode = new Node({
        nodeId: NODE_ID,
        mapId: MAP_ID,
        content: 'Initial Content',
        position: { x: 0, y: 0 },
        style: { color: '#ff0000', shape: 'circle' },
        isDeleted: false,
      });
      await testNode.save();
      logger.log('💾 Test node created');
    } else {
      logger.log('ℹ️ Test node already exists');
    }

    // Verify it was saved
    const afterCreateCount = await Node.countDocuments({ mapId: MAP_ID });
    logger.log(`📊 Node count after creation: ${afterCreateCount}`);

    // 4️⃣ Connect two clients
    const socket1 = io(SERVER_URL, { query: { userId: 'user1' } });
    const socket2 = io(SERVER_URL, { query: { userId: 'user2' } });

    // Listen for ALL events
    [socket1, socket2].forEach((socket, idx) => {
      socket.on('connect', () => logger.log(`✅ Socket${idx + 1} connected`));
      
      socket.on('disconnect', () => logger.log(`❌ Socket${idx + 1} disconnected`));
      
      socket.on('connect_error', (err) => 
        logger.error(`❌ Socket${idx + 1} connection error:`, err.message)
      );
      
      socket.on('error', (err) => 
        logger.error(`❌ Socket${idx + 1} error:`, err)
      );
      
      // Listen for success responses
      socket.on('node:updated', (data) =>
        logger.log(`✅ Socket${idx + 1} node:updated:`, JSON.stringify(data, null, 2))
      );
      
      socket.on('operation:success', (data) =>
        logger.log(`✅ Socket${idx + 1} operation:success:`, JSON.stringify(data, null, 2))
      );
      
      socket.on('operation:conflicts', (data) =>
        logger.log(`⚠️ Socket${idx + 1} operation:conflicts:`, JSON.stringify(data, null, 2))
      );
      
      socket.on('state:merged', (state) =>
        logger.log(`🔀 Socket${idx + 1} state:merged:`, JSON.stringify(state, null, 2))
      );
    });

    // 5️⃣ Wait for both clients to connect
    await Promise.all([
      new Promise((res) => socket1.on('connect', res)),
      new Promise((res) => socket2.on('connect', res)),
    ]);

    logger.log('\n🟢 Sending concurrent updates...\n');

    // 6️⃣ Emit conflicting updates
    socket1.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Label from User 1' },
      mapId: MAP_ID,
      userId: 'user1',
      vectorClock: { user1: 1 },
    });

    socket2.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Label from User 2' },
      mapId: MAP_ID,
      userId: 'user2',
      vectorClock: { user2: 1 },
    });

    logger.log('✅ Updates sent from both clients\n');

    // 7️⃣ Wait and check multiple times
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 CHECKING DATABASE STATE (2s)');
      logger.log('═══════════════════════════════════\n');
      
      const count2s = await Node.countDocuments({ mapId: MAP_ID });
      logger.log(`Node count: ${count2s}`);
      
      const allNodes = await Node.find({ mapId: MAP_ID }).lean();
      allNodes.forEach(node => {
        logger.log(`\nNode: ${node.nodeId}`);
        logger.log(`  Label: ${node.label || 'N/A'}`);
        logger.log(`  Content: ${node.content}`);
        logger.log(`  VectorClock: ${JSON.stringify(node.vectorClock || {})}`);
      });
    }, 2000);

    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 CHECKING DATABASE STATE (5s)');
      logger.log('═══════════════════════════════════\n');
      
      const count5s = await Node.countDocuments({ mapId: MAP_ID });
      logger.log(`Node count: ${count5s}`);
      
      const allNodes = await Node.find({ mapId: MAP_ID }).lean();
      allNodes.forEach(node => {
        logger.log(`\nNode: ${node.nodeId}`);
        logger.log(`  Label: ${node.label || 'N/A'}`);
        logger.log(`  Content: ${node.content}`);
        logger.log(`  VectorClock: ${JSON.stringify(node.vectorClock || {})}`);
      });
    }, 5000);

    // 8️⃣ Final check and cleanup
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 FINAL DATABASE STATE (10s)');
      logger.log('═══════════════════════════════════\n');
      
      const finalCount = await Node.countDocuments({ mapId: MAP_ID });
      logger.log(`Final node count: ${finalCount}`);
      
      const finalNodes = await Node.find({ mapId: MAP_ID }).lean();
      finalNodes.forEach(node => {
        logger.log(`\nNode: ${node.nodeId}`);
        logger.log(`  Label: ${node.label || 'N/A'}`);
        logger.log(`  Content: ${node.content}`);
        logger.log(`  VectorClock: ${JSON.stringify(node.vectorClock || {})}`);
        logger.log(`  Full object:`, JSON.stringify(node, null, 2));
      });

      // DON'T clean up - let's see what happens
      // await Node.deleteOne({ nodeId: NODE_ID });
      logger.log('\n⚠️ NOT cleaning up - check your database manually');

      // Disconnect clients
      socket1.disconnect();
      socket2.disconnect();
      logger.log('🛑 Clients disconnected');

      // Disconnect DB
      await mongoose.disconnect();
      logger.log('✅ DB disconnected, test finished');
      
      process.exit(0);
    }, 10000);
  } catch (err) {
    logger.error('❌ Test error:', err);
    process.exit(1);
  }
})();