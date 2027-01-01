export const MAX_MESSAGE_BYTES = 512;
export const WS_CONNECT_TIMEOUT_MS = 8000;
export const WS_MAX_RECONNECT_ATTEMPTS = 8;

const encoder = new TextEncoder();

/**
 * Builds the WebSocket gateway URL from the current page protocol and host.
 * Never appends authentication tokens to the URL.
 */
export function buildWebSocketUrl(loc = globalThis.location) {
  const protocol = loc?.protocol === "https:" ? "wss:" : "ws:";
  const host = loc?.host || "127.0.0.1:3000";
  return `${protocol}//${host}/ws`;
}

export function utf8ByteLength(text) {
  return encoder.encode(String(text || "")).length;
}

/**
 * Normalizes multiline composition to the C server's single-line protocol
 * and validates the 512-byte UTF-8 message limit.
 */
export function validateAndNormalizeDraft(rawText) {
  const raw = typeof rawText === "string" ? rawText : "";
  const withoutNull = raw.replace(/\0/g, "");
  const hadNewlines = /[\r\n]/.test(withoutNull);
  const normalized = withoutNull.replace(/[\r\n]+/g, " ").trim();
  const bytes = utf8ByteLength(normalized);

  if (normalized.length === 0) {
    return {
      ok: false,
      reason: "empty",
      text: "",
      bytes: 0,
      maxBytes: MAX_MESSAGE_BYTES,
      hadNewlines,
    };
  }
  if (bytes > MAX_MESSAGE_BYTES) {
    return {
      ok: false,
      reason: "too_long",
      text: normalized,
      bytes,
      maxBytes: MAX_MESSAGE_BYTES,
      hadNewlines,
    };
  }
  return {
    ok: true,
    reason: null,
    text: normalized,
    bytes,
    maxBytes: MAX_MESSAGE_BYTES,
    hadNewlines,
  };
}

/**
 * Bounded exponential backoff with jitter for WebSocket reconnections.
 */
export function computeBackoffMs(attempt, random = Math.random) {
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  const base = Math.min(15000, 1000 * 2 ** safeAttempt);
  const jitter = Math.floor(random() * 250);
  return base + jitter;
}

const FATAL_AUTH_ERRORS = new Set([
  "invalid_token",
  "token_in_url_forbidden",
  "unauthenticated",
  "not_a_member",
  "invalid_room",
]);

export function isFatalAuthError(code) {
  return FATAL_AUTH_ERRORS.has(code);
}

const FRIENDLY_ERRORS = {
  invalid_token: "Your session is no longer valid. Sign in again to continue.",
  auth_timeout: "Authentication timed out. Retrying connection…",
  duplicate_username:
    "Another live chat tab or session is already active for this username.",
  not_a_member: "You do not have access to this room.",
  invalid_room: "This room name is not valid.",
  not_in_room: "Not currently joined to this room.",
  message_too_long: "Message exceeds the 512-byte limit.",
  empty_message: "Type a message before sending.",
  invalid_message: "Message contains unsupported characters.",
  c_server_unavailable: "Chat server is temporarily unavailable. Reconnecting…",
  c_server_timeout: "Chat server timed out. Delivery could not be confirmed.",
  tcp_disconnected: "Connection to chat server was interrupted.",
  database_error:
    "Message was broadcast, but history storage could not be confirmed.",
};

export function formatErrorMessage(code, fallback) {
  return (
    FRIENDLY_ERRORS[code] || fallback || "Unable to complete chat request."
  );
}

function safeDecrypt(text, decryptText) {
  if (typeof decryptText !== "function") return text;
  try {
    const result = decryptText(text);
    return typeof result === "string" ? result : text;
  } catch {
    return text;
  }
}

function messageKey(msg) {
  if (msg.id !== undefined && msg.id !== null) return `id:${msg.id}`;
  return `seq:${msg.room}:${msg.sequence}:${msg.username}:${msg.text}`;
}

function compareMessages(a, b) {
  if (a.id != null && b.id != null) {
    return BigInt(a.id) < BigInt(b.id)
      ? -1
      : BigInt(a.id) > BigInt(b.id)
        ? 1
        : 0;
  }
  if (a.id != null) return -1;
  if (b.id != null) return 1;
  const aTime = a.created_at ? Date.parse(a.created_at) : 0;
  const bTime = b.created_at ? Date.parse(b.created_at) : 0;
  if (aTime !== bTime) return aTime - bTime;
  // Two live echoes can arrive in the same millisecond. C sequences are uint64.
  if (a.sequence == null || b.sequence == null) return 0;
  const left = BigInt(a.sequence), right = BigInt(b.sequence);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Merges authenticated API history with existing in-memory messages,
 * enforcing room isolation, deduplication, and preserving local unconfirmed items.
 */
export function mergeHistoryMessages(
  existing,
  incoming,
  currentRoom,
  decryptText,
) {
  const confirmedMap = new Map();
  const unconfirmed = [];

  for (const msg of existing || []) {
    if (msg.room !== currentRoom) continue;
    if (msg.status && msg.status !== "confirmed") {
      unconfirmed.push(msg);
    } else {
      confirmedMap.set(messageKey(msg), msg);
    }
  }

  for (const raw of incoming || []) {
    const room = raw.room || currentRoom;
    if (room !== currentRoom) continue;
    const msg = {
      ...raw,
      room,
      sequence: raw.sequence !== undefined ? String(raw.sequence) : undefined,
      text: safeDecrypt(raw.text, decryptText),
      status: "confirmed",
    };
    // Only replace an unkeyed live echo with a newly observed database row.
    // A daemon restart can reuse an old sequence for an identical message.
    if (msg.id != null && !confirmedMap.has(messageKey(msg))) {
      confirmedMap.delete(messageKey({ ...msg, id: null }));
    }
    confirmedMap.set(messageKey(msg), msg);
  }

  const confirmed = Array.from(confirmedMap.values()).sort(compareMessages);
  return [...confirmed, ...unconfirmed];
}

/**
 * Applies an incoming WebSocket broadcast frame for the active room.
 * Matches the oldest pending outgoing message from the current user 1-to-1
 * so repeated identical messages are each confirmed once without duplicates.
 */
export function applyIncomingBroadcast(
  messages,
  frame,
  { currentRoom, currentUsername, decryptText } = {},
) {
  if (!frame || frame.room !== currentRoom) {
    return { messages, matchedPending: false, added: false };
  }

  const sequence = String(frame.sequence ?? "");
  const displayText = safeDecrypt(frame.text, decryptText);
  const next = [...(messages || [])];

  if (frame.username === currentUsername) {
    const pendingIdx = next.findIndex(
      (m) =>
        m.status === "pending" &&
        m.room === currentRoom &&
        m.username === currentUsername &&
        (m.wireText ?? m.text) === frame.text,
    );
    if (pendingIdx !== -1) {
      next[pendingIdx] = {
        ...next[pendingIdx],
        sequence,
        text: displayText,
        status: "confirmed",
        created_at: next[pendingIdx].created_at || new Date().toISOString(),
      };
      return { messages: next, matchedPending: true, added: false };
    }
  }

  const duplicate = next.some(
    (m) =>
      m.id == null &&
      m.status === "confirmed" &&
      m.room === frame.room &&
      String(m.sequence ?? "") === sequence &&
      m.username === frame.username &&
      m.text === displayText,
  );
  if (duplicate) {
    return { messages: next, matchedPending: false, added: false };
  }

  next.push({
    clientId: `ws-${frame.room}-${sequence}-${frame.username}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    room: frame.room,
    sequence,
    username: frame.username,
    text: displayText,
    status: "confirmed",
    created_at: new Date().toISOString(),
  });

  return { messages: next, matchedPending: false, added: true };
}

/**
 * Transitions in-flight pending messages to 'uncertain' on disconnect.
 * Uncertain messages are never automatically resent to avoid duplicate delivery.
 */
export function markPendingUncertainOnDisconnect(messages) {
  let changed = false;
  const next = (messages || []).map((msg) => {
    if (msg.status === "pending") {
      changed = true;
      return { ...msg, status: "uncertain" };
    }
    return msg;
  });
  return changed ? next : messages;
}

export function formatMessageTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
