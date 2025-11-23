// client/src/services/socket.ts
import { io } from "socket.io-client";

const SERVER_URL = import.meta.env.VITE_SERVER_URL || "http://localhost:3000";

export const socket = io(SERVER_URL, {
  autoConnect: true,
  query: {
    userId: `${Math.random().toString(36).substring(2, 9)}` // replace with actual user ID if available
  }
});
