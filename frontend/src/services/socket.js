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
  socket.on("connect_error", async (err) => {
    if (err.message === "unauthorized") {
      try { await refreshSession(); } catch { /* auth context handles logout */ }
    }
  });
  return socket;
}
