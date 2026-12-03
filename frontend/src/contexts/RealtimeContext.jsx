import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { connectSocket } from "../services/socket";
import { api } from "../services/api";
import { useAuth } from "./AuthContext";
import { useToast } from "./ToastContext";

const RealtimeContext = createContext(null);

/**
 * Owns the Socket.IO connection and app-wide live state:
 * channel connection status, inbox unread counts and notifications.
 * Pages subscribe to events with useRealtimeEvent().
 */
export function RealtimeProvider({ children }) {
  const { user, can } = useAuth();
  const toast = useToast();
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState([]);
  const [inboxCounts, setInboxCounts] = useState(null);
  const [notifications, setNotifications] = useState({ items: [], unread: 0 });
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const loadChannels = useCallback(() => api.get("/channels").then(setChannels).catch(() => {}), []);
  const loadInbox = useCallback(() => (can("inbox.read") ? api.get("/conversations/counts").then(setInboxCounts).catch(() => {}) : null), [can]);
  const loadNotifications = useCallback(() => api.get("/notifications").then((r) => setNotifications({ items: r.data, unread: r.meta.unread })).catch(() => {}), []);

  useEffect(() => {
    if (!user) return undefined;
    loadChannels(); loadInbox(); loadNotifications();
    const s = connectSocket();
    setSocket(s);
    s.on("connect", () => setConnected(true));
    s.on("disconnect", () => setConnected(false));
    s.on("notification", (n) => {
      setNotifications((st) => ({ items: [n, ...st.items].slice(0, 30), unread: st.unread + 1 }));
      toastRef.current.info(n.body ?? "", n.title);
    });
    const refreshInbox = () => loadInbox();
    s.on("conversation:new", refreshInbox);
    s.on("message:new", refreshInbox);
    s.on("conversation:updated", refreshInbox);
    return () => { s.disconnect(); setSocket(null); setConnected(false); };
  }, [user, loadChannels, loadInbox, loadNotifications]);

  const markAllRead = useCallback(async () => {
    await api.post("/notifications/read", {});
    setNotifications((st) => ({ items: st.items.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })), unread: 0 }));
  }, []);

  return (
    <RealtimeContext.Provider value={{ socket, connected, channels, reloadChannels: loadChannels, inboxCounts, reloadInbox: loadInbox, notifications, markAllRead }}>
      {children}
    </RealtimeContext.Provider>
  );
}

export const useRealtime = () => useContext(RealtimeContext);

/** Subscribe to one or more socket events for the lifetime of a component. */
export function useRealtimeEvent(events, handler) {
  const { socket } = useRealtime();
  const ref = useRef(handler);
  ref.current = handler;
  const key = Array.isArray(events) ? events.join("|") : events;
  useEffect(() => {
    if (!socket) return undefined;
    const list = key.split("|");
    const fn = (payload) => ref.current(payload);
    list.forEach((e) => socket.on(e, fn));
    return () => list.forEach((e) => socket.off(e, fn));
  }, [socket, key]);
}
