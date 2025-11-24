// // server/src/models/Operation.js
// const mongoose = require("mongoose");

// const OperationSchema = new mongoose.Schema({
//     mapId: { type: String, required: true },
//     type: { type: String, required: true },   // e.g. "addNode", "renameNode", etc.
//     payload: { type: Object, required: true },
//     vectorClock: { type: Object, required: true },
//     timestamp: { type: Date, default: Date.now }
// });

// module.exports = mongoose.model("Operation", OperationSchema);
//el fo2 habiba 


// server/src/models/Operation.js
const mongoose = require("mongoose");

const OperationSchema = new mongoose.Schema({
    // REQUIRED fields
    operationId: { 
        type: String, 
        required: true, 
        unique: true,
        index: true 
    },
    
    mapId: { 
        type: String, 
        required: true,
        index: true 
    },
    
    type: { 
        type: String, 
        required: true 
    },
    
    // OPTIONAL with defaults
    payload: { 
        type: Object, 
        default: {}
    },
    
    vectorClock: { 
        type: Map,
        of: Number,
        default: () => new Map()
    },
    
    userId: {
        type: String,
        default: 'system',
        index: true
    },
    
    clientSequence: {
        type: Number,
        default: 0
    },
    
    serverSequence: {
        type: Number,
        default: 0
    },
    
    status: {
        type: String,
        enum: ['pending', 'applied', 'failed'],
        default: 'pending',
        index: true
    },
    
    hasConflict: {
        type: Boolean,
        default: false
    },
    
    isRolledBack: {
        type: Boolean,
        default: false
    },
    
    rolledBackAt: {
        type: Date,
        default: null
    },
    
    timestamp: { 
        type: Date, 
        default: Date.now,
        index: true
    }
}, {
    timestamps: true,
    strict: false,      // Allow extra fields
    minimize: false     // Save empty objects
});

// Compound indexes for efficient queries
OperationSchema.index({ mapId: 1, timestamp: -1 });
OperationSchema.index({ mapId: 1, status: 1 });
OperationSchema.index({ mapId: 1, serverSequence: 1 });

module.exports = mongoose.model("Operation", OperationSchema);