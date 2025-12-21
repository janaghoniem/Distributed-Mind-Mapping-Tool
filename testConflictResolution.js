require('dotenv').config({ path: './server/.env' });

const mongoose = require('mongoose');
const { connectDatabase } = require('./server/src/config/database');
const Node = require('./server/src/models/Node');
const { io } = require('socket.io-client');
const logger = console;

const SERVER_URL = 'http://localhost:3000';
const MAP_ID = 'test_map';
const NODE_ID = 'vc_test_node';

(async () => {
  try {
    await connectDatabase();
    logger.log('✅ DB connected');

    // Ensure fresh node
    await Node.updateOne(
      { nodeId: NODE_ID, mapId: MAP_ID },
      {
        $set: {
          content: 'Initial Content',
          label: 'Initial Label',
          position: { x: 0, y: 0 },
          style: { color: '#ff0000', shape: 'circle' },
          vectorClock: { initial: 0 },
          isDeleted: false,
          updatedAt: new Date(),
          lastModifiedBy: ''
        },
        $setOnInsert: { version: 0, createdAt: new Date() }
      },
      { upsert: true }
    );
    logger.log('💾 Fresh test node ensured (upsert)');

    const socket1 = io(SERVER_URL, { query: { userId: 'hala' } });
    const socket2 = io(SERVER_URL, { query: { userId: 'habiba' } });

    const clients = { hala: socket1, habiba: socket2 };
    const clocks = { hala: 0, habiba: 0 }; // Track current vector clocks

    const logDbState = async (scenario) => {
      const node = await Node.findOne({ nodeId: NODE_ID }).lean();
      logger.log(`\n📊 DATABASE STATE AFTER ${scenario}`);
      logger.log(`Label: ${node.label || node.content}`);
      logger.log(`VectorClock:`, node.vectorClock);
      logger.log(`Version: ${node.version}`);
      logger.log(`Last modified by: ${node.lastModifiedBy}\n`);
    };

    await new Promise((res) => {
      socket1.on('connect', res);
      socket2.on('connect', res);
    });

    // Helper to send update with incremented vector clock
    const sendUpdate = (userId, label) => {
      clocks[userId] += 1; // increment this user's clock
      const vc = { ...clocks }; // snapshot vector clock
      clients[userId].emit('node:update', {
        nodeId: NODE_ID,
        updates: { label },
        mapId: MAP_ID,
        userId,
        timestamp: Date.now(),
        vectorClock: vc
      });
    };

    // ---------------- SCENARIO 1: Hala wins ----------------
    sendUpdate('hala', 'Hala Scenario1');
    sendUpdate('habiba', 'Habiba Scenario1');
    logger.log('🟢 Scenario 1 updates sent');
    await new Promise((res) => setTimeout(res, 1000));
    await logDbState('Scenario 1');

    // ---------------- SCENARIO 2: Habiba wins ----------------
    sendUpdate('hala', 'Hala Scenario2');
    sendUpdate('habiba', 'Habiba Scenario2');
    logger.log('🟢 Scenario 2 updates sent');
    await new Promise((res) => setTimeout(res, 1000));
    await logDbState('Scenario 2');

    // ---------------- SCENARIO 3: Concurrent updates ----------------
    // Increment both at the same time (concurrent)
    clocks.hala += 1;
    clocks.habiba += 1;
    clients.hala.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Hala Scenario3' },
      mapId: MAP_ID,
      userId: 'hala',
      timestamp: Date.now(),
      vectorClock: { ...clocks }
    });
    clients.habiba.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Habiba Scenario3' },
      mapId: MAP_ID,
      userId: 'habiba',
      timestamp: Date.now(),
      vectorClock: { ...clocks }
    });
    logger.log('🟢 Scenario 3 updates sent: Concurrent, one may be ignored');
    await new Promise((res) => setTimeout(res, 1000));
    await logDbState('Scenario 3');

    socket1.disconnect();
    socket2.disconnect();
    logger.log('🛑 Clients disconnected');

    await mongoose.disconnect();
    logger.log('✅ DB disconnected, test finished');
    process.exit(0);

  } catch (err) {
    logger.error('❌ Test error:', err);
    process.exit(1);
  }
})();
