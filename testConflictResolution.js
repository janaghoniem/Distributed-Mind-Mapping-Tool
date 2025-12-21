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

    // 2️⃣ Ensure fresh test node (upsert)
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
          updatedAt: new Date()
        },
        $setOnInsert: { version: 0, createdAt: new Date() }
      },
      { upsert: true }
    );
    logger.log('💾 Fresh test node ensured (upsert)');

    // 3️⃣ Connect two clients
    const socket1 = io(SERVER_URL, { query: { userId: 'hala' } });
    const socket2 = io(SERVER_URL, { query: { userId: 'habiba' } });

    [socket1, socket2].forEach((socket, idx) => {
      socket.on('connect', () => logger.log(`✅ Socket${idx + 1} connected`));

      socket.on('operation:success', (data) =>
        logger.log(`✅ Socket${idx + 1} operation:success:`, JSON.stringify(data, null, 2))
      );

      socket.on('operation:conflicts', (data) =>
        logger.log(`⚠️ Socket${idx + 1} operation:conflicts:`, JSON.stringify(data, null, 2))
      );
    });

    // 4️⃣ Wait for both clients to connect
    await Promise.all([
      new Promise((res) => socket1.on('connect', res)),
      new Promise((res) => socket2.on('connect', res)),
    ]);

    logger.log('\n═══════════════════════════════════');
    logger.log('🧪 TEST 1: TRUE CONCURRENT UPDATES (LWW)');
    logger.log('═══════════════════════════════════\n');

    const timestamp = Date.now();

    // 5️⃣ Send concurrent updates from hala and habiba
    socket1.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Hala Node' },
      mapId: MAP_ID,
      userId: 'hala',
      timestamp,
      vectorClock: { hala: 1, initial: 0 },
    });

    socket2.emit('node:update', {
      nodeId: NODE_ID,
      updates: { label: 'Habiba Node' },
      mapId: MAP_ID,
      userId: 'habiba',
      timestamp,
      vectorClock: { habiba: 1, initial: 0 },
    });

    logger.log('🟢 Updates sent from both clients\n');

    // 6️⃣ Wait and check DB state
    setTimeout(async () => {
      logger.log('\n═══════════════════════════════════');
      logger.log('📊 DATABASE STATE AFTER CONCURRENT TEST');
      logger.log('═══════════════════════════════════\n');

      const node = await Node.findOne({ nodeId: NODE_ID }).lean();
      logger.log(`Label: ${node.label || node.content}`);
      logger.log(`VectorClock:`, node.vectorClock);
      logger.log(`Version: ${node.version}\n`);

      // Disconnect clients
      socket1.disconnect();
      socket2.disconnect();
      logger.log('🛑 Clients disconnected');

      await mongoose.disconnect();
      logger.log('✅ DB disconnected, test finished');

      process.exit(0);
    }, 5000);

  } catch (err) {
    logger.error('❌ Test error:', err);
    process.exit(1);
  }
})();
