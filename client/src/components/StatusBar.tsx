import React, { useState, useEffect } from 'react';
import offlineSync from '../services/offlineSync';
import { useMindMapStore } from '../store/useMindMapStore';
import { FiUsers as Users } from 'react-icons/fi';

const StatusBar: React.FC = () => {
  const { nodes, edges, viewState, connectMode, syncing } = useMindMapStore();
  const [onlineUsers] = useState(1);
  const [queuedCount, setQueuedCount] = useState(0);

  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      try {
        const n = await offlineSync.getQueueLength();
        if (mounted) setQueuedCount(n);
      } catch (e) {
        // ignore
      }
    };

    refresh();
    const id = setInterval(refresh, 2000);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => { mounted = false; clearInterval(id); window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); };
  }, []);

  const online = navigator.onLine;

  return (
    <div className="absolute bottom-4 left-4 bg-white rounded-lg shadow-lg px-4 py-2 flex items-center gap-4 text-sm text-gray-600">
      <div className="flex items-center gap-2">
        <Users size={16} />
        <span>{onlineUsers} online</span>
      </div>
      <div className="w-px h-4 bg-gray-300" />
      <span>{nodes.length} nodes</span>
      <span>{edges.length} edges</span>
      <div className="w-px h-4 bg-gray-300" />
      <span>Zoom: {Math.round(viewState.zoom * 100)}%</span>
      <div className="w-px h-4 bg-gray-300" />
      <span className={syncing ? 'text-amber-600 font-medium' : online ? 'text-emerald-600 font-medium' : 'text-gray-500'}>
        {syncing ? 'Syncing...' : online ? 'Online' : 'Offline'}
      </span>
      {queuedCount > 0 && (
        <>
          <div className="w-px h-4 bg-gray-300" />
          <span className="text-sm text-gray-600">Queued: {queuedCount}</span>
        </>
      )}
      {connectMode && (
        <>
          <div className="w-px h-4 bg-gray-300" />
          <span className="text-blue-600 font-medium">Connect Mode Active</span>
        </>
      )}
    </div>
  );
};
export default StatusBar;