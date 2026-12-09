import { io } from "socket.io-client";
import { API_URL, getAccessToken, refreshSession } from "./api";

const socketOrigin = () => {
  const explicit = import.meta.env.VITE_SOCKET_URL;
  if (explicit) return explicit;
  if (API_URL.startsWith("http")) return new URL(API_URL).origin;
  return window.location.origin;
};

export function connectSocket() {
  const socket = io(socketOrigin(), {
    path: "/socket.io",
    auth: (cb) => cb({ token: getAccessToken() }),
    transports: ["websocket", "polling"],
    reconnectionDelayMax: 10000,
  });
  // When the server rejects the handshake (expired access token, server restarted or waking up),
  // Socket.IO does not reconnect by itself: refresh the session and connect again with backoff.
  let retries = 0;
  let timer = null;
  let closed = false;
  const retry = () => {
    clearTimeout(timer);
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(retries, 5));
    retries += 1;
    timer = setTimeout(() => { if (!closed && !socket.connected) socket.connect(); }, delay);
  };
  socket.on("connect", () => { retries = 0; clearTimeout(timer); });
  socket.on("connect_error", async (err) => {
    if (err.message === "unauthorized") {
      try { await refreshSession(); } catch { /* auth context handles logout */ }
    }
    if (!socket.active) retry();
  });
  // Coming back to the tab or the network: reconnect straight away instead of waiting for the backoff.
  const wake = () => { if (!closed && !socket.connected) { retries = 0; socket.connect(); } };
  const onVisible = () => { if (document.visibilityState === "visible") wake(); };
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", onVisible);
  socket.on("disconnect", (reason) => { if (reason === "io server disconnect") retry(); });
  const disconnect = socket.disconnect.bind(socket);
  socket.disconnect = () => {
    closed = true;
    clearTimeout(timer);
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", onVisible);
    return disconnect();
  };
  return socket;
}
