import { useCallback, useEffect, useState } from "react";
import { mergeHistoryMessages } from "./chatProtocol.js";

export function buildHistoryPath(roomName, { limit = 50, before = null } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before !== null && before !== undefined && String(before) !== "") {
    params.set("before", String(before));
  }
  return "/rooms/" + encodeURIComponent(roomName) + "/messages?" + params.toString();
}

export function filterExpiredMessages(messages, nowMs = Date.now()) {
  if (!Array.isArray(messages)) return [];
  return messages.filter(
    (msg) => !msg.expires_at || Date.parse(msg.expires_at) > nowMs,
  );
}

/**
 * Reusable history hook for LiveChat.jsx: loads persistent room history,
 * supports cursor pagination via `loadOlder()`, reconciles WebSocket echoes,
 * filters expired messages, and updates read tracking via POST /read.
 */
export default function useMessageHistory({
  api,
  room,
  pageSize = 30,
  decryptHook,
}) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState("");
  const roomName = room?.name || "";

  const loadLatest = useCallback(
    async (signal) => {
      if (!roomName || !api) return;
      setLoading(true);
      setError("");
      try {
        const data = await api(buildHistoryPath(roomName, { limit: pageSize }), {
          signal,
        });
        if (signal?.aborted) return;
        setMessages((prev) =>
          filterExpiredMessages(
            mergeHistoryMessages(prev, data.messages || [], roomName, decryptHook),
          ),
        );
        setNextCursor(data.nextCursor || null);
      } catch (err) {
        if (!signal?.aborted) setError(err.message);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [api, roomName, pageSize, decryptHook],
  );

  useEffect(() => {
    setMessages([]);
    setNextCursor(null);
    if (!roomName) return;
    const controller = new AbortController();
    loadLatest(controller.signal);
    return () => controller.abort();
  }, [roomName, loadLatest]);

  const loadOlder = useCallback(async () => {
    if (!roomName || !api || !nextCursor || loadingOlder) return false;
    setLoadingOlder(true);
    setError("");
    try {
      const data = await api(
        buildHistoryPath(roomName, { limit: pageSize, before: nextCursor }),
      );
      setMessages((prev) =>
        filterExpiredMessages(
          mergeHistoryMessages(prev, data.messages || [], roomName, decryptHook),
        ),
      );
      setNextCursor(data.nextCursor || null);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setLoadingOlder(false);
    }
  }, [api, roomName, pageSize, nextCursor, loadingOlder, decryptHook]);

  const markRead = useCallback(
    async (throughId) => {
      if (!roomName || !api || !throughId) return;
      await api("/rooms/" + encodeURIComponent(roomName) + "/read", {
        body: { through: String(throughId) },
      });
    },
    [api, roomName],
  );

  return {
    messages,
    setMessages,
    nextCursor,
    hasMore: Boolean(nextCursor),
    loading,
    loadingOlder,
    error,
    reload: () => loadLatest(),
    loadOlder,
    markRead,
  };
}
