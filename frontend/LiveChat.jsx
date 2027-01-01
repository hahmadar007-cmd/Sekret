import { upload } from "./transfer";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Clock,
  LoaderCircle,
  RefreshCw,
  SendHorizontal,
  Smile,
  Plus,
  Timer,
  Users,
  WifiOff,
} from "lucide-react";
import { MessageContent, ShareOptions, useHistorySync } from "./SharedItems";
import { Button, Notice } from "./ui";
import {
  MAX_MESSAGE_BYTES,
  WS_CONNECT_TIMEOUT_MS,
  WS_MAX_RECONNECT_ATTEMPTS,
  applyIncomingBroadcast,
  buildWebSocketUrl,
  computeBackoffMs,
  formatErrorMessage,
  formatMessageTime,
  isFatalAuthError,
  markPendingUncertainOnDisconnect,
  mergeHistoryMessages,
  validateAndNormalizeDraft,
} from "./chatProtocol";

const QUICK_EMOJIS = [
  "👍",
  "👋",
  "😂",
  "❤️",
  "🔥",
  "🎉",
  "🙏",
  "😊",
  "🤔",
  "👀",
  "✅",
  "🚀",
];

/**
 * Real-time chat interface for SEKRET Sprint 3.
 *
 * Room contract (shared with Hadi's RoomList):
 * - room.name (mandatory): backend room identifier
 * - room.id, room.displayName, room.type (optional extensions)
 *
 * Encryption integration hooks (shared with Muzammil):
 * - Optional encryptMessage(plaintext, room) -> ciphertext
 * - Optional decryptMessage(ciphertext, room) -> plaintext
 * Defaults to passthrough when not supplied. Never fabricates privacy indicators.
 */
export default function LiveChat({
  room,
  session,
  api,
  offline,
  box,
  encryptMessage,
  decryptMessage,
}) {
  const roomName = room?.name || "";
  const roomLabel = room?.displayName || roomName || "Chat";
  const currentUsername = session?.user?.username || "";

  const [messages, setMessages] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);

  const [connState, setConnState] = useState("connecting"); // connecting | authenticating | joining | joined | reconnecting | offline | error
  const [error, setError] = useState("");
  const [onlineUsers, setOnlineUsers] = useState(null);
  const [reconnectTick, setReconnectTick] = useState(0);

  const [revision, sync] = useState(0);
  const [options, showOptions] = useState(false);
  const cancel = useRef(),
    [progress, setProgress] = useState(0);
  useEffect(() => () => cancel.current?.abort(), []);
  const [file, setFile] = useState(null);
  const [ttl, setTtl] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [draft, setDraft] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const listRef = useRef(null);
  const textareaRef = useRef(null);
  const wsRef = useRef(null);
  const nearBottomRef = useRef(true);
  const initialScrolledRef = useRef(false);

  const draftCheck = useMemo(() => validateAndNormalizeDraft(draft), [draft]);

  const decryptHook = useMemo(() => {
    if (typeof decryptMessage === "function") {
      return (text) => decryptMessage(text, room);
    }
    if (typeof room?.decrypt === "function") {
      return (text) => room.decrypt(text);
    }
    return null;
  }, [decryptMessage, room]);

  useHistorySync({
    messages,
    setMessages,
    roomName,
    api,
    joined: connState === "joined" && !offline,
    nearBottomRef,
    decryptHook,
    revision,
    setNextCursor,
    onError: setError,
  });

  const scrollToBottom = (behavior = "smooth") => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    nearBottomRef.current = true;
    setUnreadCount(0);
  };

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 80;
    nearBottomRef.current = near;
    if (near) setUnreadCount(0);
  };

  // Reset room-scoped state when switching conversations.
  useEffect(() => {
    setMessages([]);
    setNextCursor(null);
    setOnlineUsers(null);
    setError("");
    setUnreadCount(0);
    setShowEmoji(false);
    initialScrolledRef.current = false;
    nearBottomRef.current = true;
  }, [roomName]);

  // Load initial authenticated message history.
  useEffect(() => {
    if (!roomName || !session?.token || offline) {
      setHistoryLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setHistoryLoading(true);

    api(`/rooms/${encodeURIComponent(roomName)}/messages?limit=50`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!active) return;
        setMessages((prev) =>
          mergeHistoryMessages(
            prev,
            data.messages || [],
            roomName,
            decryptHook,
          ),
        );
        setNextCursor(data.nextCursor || null);
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        setError(err.message || "Could not load message history.");
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [roomName, session?.token, offline]);

  // Scroll to bottom once initial history finishes loading.
  useEffect(() => {
    if (!historyLoading && !initialScrolledRef.current && messages.length > 0) {
      initialScrolledRef.current = true;
      requestAnimationFrame(() => scrollToBottom("auto"));
    }
  }, [historyLoading, messages.length]);

  // Manage authenticated WebSocket lifecycle with bounded exponential backoff.
  useEffect(() => {
    if (!roomName || !session?.token) return;
    if (offline) {
      setConnState("offline");
      setOnlineUsers(null);
      setMessages((prev) => markPendingUncertainOnDisconnect(prev));
      return;
    }

    let disposed = false;
    let attempt = 0;
    let reconnectTimer = null;
    let handshakeTimer = null;
    let activeSocket = null;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
    };

    const connect = () => {
      if (disposed) return;
      clearTimers();
      setConnState(attempt > 0 ? "reconnecting" : "connecting");

      let ws;
      try {
        ws = new WebSocket(buildWebSocketUrl());
      } catch {
        setConnState("error");
        setError("Could not open WebSocket connection.");
        return;
      }

      activeSocket = ws;
      wsRef.current = ws;
      let joinedThisSocket = false;
      let fatalStop = false;

      handshakeTimer = setTimeout(() => {
        if (disposed || ws !== activeSocket) return;
        setError("Connection timed out. Reconnecting…");
        ws.close();
      }, WS_CONNECT_TIMEOUT_MS);

      ws.addEventListener("open", () => {
        if (disposed || ws !== activeSocket) return;
        setConnState("authenticating");
        ws.send(JSON.stringify({ type: "auth", token: session.token }));
      });

      ws.addEventListener("message", (event) => {
        if (disposed || ws !== activeSocket) return;
        let frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }

        if (frame.type === "auth_ok") {
          setConnState("joining");
          ws.send(
            JSON.stringify({ type: "join", room: roomName, presence: true }),
          );
          return;
        }

        if (frame.type === "joined" && frame.room === roomName) {
          if (handshakeTimer) {
            clearTimeout(handshakeTimer);
            handshakeTimer = null;
          }
          joinedThisSocket = true;
          attempt = 0;
          setConnState("joined");
          setError("");
          return;
        }

        if (frame.type === "presence" && frame.room === roomName) {
          if (Array.isArray(frame.online)) {
            setOnlineUsers(frame.online);
          }
          return;
        }

        if (frame.type === "message") {
          sync((n) => n + 1);
          const isIncoming = frame.username !== currentUsername;
          setMessages((prev) => {
            const res = applyIncomingBroadcast(prev, frame, {
              currentRoom: roomName,
              currentUsername,
              decryptText: decryptHook,
            });
            return res.messages;
          });
          if (nearBottomRef.current || !isIncoming) {
            requestAnimationFrame(() => scrollToBottom("smooth"));
          } else if (frame.room === roomName) {
            setUnreadCount((c) => c + 1);
          }
          return;
        }

        if (frame.type === "error") {
          const msgText = formatErrorMessage(frame.error, frame.message);
          setError(msgText);
          if (
            frame.error === "c_server_timeout" ||
            frame.error === "database_error"
          ) {
            setMessages((prev) => markPendingUncertainOnDisconnect(prev));
          } else if (
            frame.error === "empty_message" ||
            frame.error === "message_too_long" ||
            frame.error === "invalid_message"
          ) {
            setMessages((prev) =>
              prev.map((m) =>
                m.status === "pending" ? { ...m, status: "failed" } : m,
              ),
            );
          }
          if (isFatalAuthError(frame.error)) {
            fatalStop = true;
            if (handshakeTimer) {
              clearTimeout(handshakeTimer);
              handshakeTimer = null;
            }
            setConnState("error");
            ws.close();
          }
        }
      });

      ws.addEventListener("close", () => {
        if (ws === wsRef.current) wsRef.current = null;
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        if (disposed) return;

        setOnlineUsers(null);
        setMessages((prev) => markPendingUncertainOnDisconnect(prev));

        if (fatalStop) {
          setConnState("error");
          return;
        }

        if (attempt >= WS_MAX_RECONNECT_ATTEMPTS) {
          setConnState("error");
          setError(
            "Unable to reconnect to live chat. Tap Reconnect to try again.",
          );
          return;
        }

        const delay = computeBackoffMs(attempt);
        attempt += 1;
        setConnState("reconnecting");
        if (joinedThisSocket) {
          setError("Connection interrupted. Reconnecting…");
        }
        reconnectTimer = setTimeout(connect, delay);
      });

      ws.addEventListener("error", () => {
        // Close event handles backoff and state cleanup.
      });
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      if (wsRef.current === activeSocket) wsRef.current = null;
      if (activeSocket) {
        if (activeSocket.readyState === WebSocket.OPEN) {
          try {
            activeSocket.send(JSON.stringify({ type: "leave" }));
          } catch {
            // Ignore send errors during teardown.
          }
        }
        if (
          activeSocket.readyState === WebSocket.OPEN ||
          activeSocket.readyState === WebSocket.CONNECTING
        ) {
          activeSocket.close();
        }
      }
    };
  }, [roomName, session?.token, offline, reconnectTick]);

  // Keep textarea height synced to content without growing unbounded.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 112) + "px";
  }, [draft]);

  async function loadOlderMessages() {
    if (!nextCursor || loadingOlder || offline) return;
    const el = listRef.current;
    const prevHeight = el ? el.scrollHeight : 0;
    setLoadingOlder(true);
    try {
      const data = await api(
        `/rooms/${encodeURIComponent(roomName)}/messages?limit=50&before=${encodeURIComponent(nextCursor)}`,
      );
      setMessages((prev) =>
        mergeHistoryMessages(prev, data.messages || [], roomName, decryptHook),
      );
      setNextCursor(data.nextCursor || null);
      requestAnimationFrame(() => {
        if (el) {
          el.scrollTop = el.scrollHeight - prevHeight;
        }
      });
    } catch (err) {
      setError(err.message || "Could not load older messages.");
    } finally {
      setLoadingOlder(false);
    }
  }

  async function handleSend(event) {
    event?.preventDefault();
    if (offline || connState !== "joined") return;
    if (sharing) return;
    if (box && !file) {
      setSharing(true);
      try {
        await box.check();
      } catch (e) {
        setError(e.message);
        return;
      } finally {
        setSharing(false);
      }
    }
    if (file || ttl) {
      if (!file && !draftCheck.ok) {
        setError("Enter a message of up to 512 bytes.");
        return;
      }
      setSharing(true);
      setProgress(0);
      setError("");
      cancel.current = new AbortController();
      try {
        if (file)
          await upload(
            api,
            roomName,
            file,
            ttl,
            box,
            cancel.current.signal,
            setProgress,
          );
        else
          await api("/rooms/" + roomName + "/items", {
            body: {
              text: box ? box.seal(draftCheck.text) : draftCheck.text,
              ttl,
            },
          });
        if (!file) setDraft("");
        setFile(null);
        setTtl(0);
        showOptions(false);
        sync((n) => n + 1);
      } catch (err) {
        setError(err.message);
      } finally {
        setSharing(false);
      }
      return;
    }
    if (!draftCheck.ok) {
      if (draftCheck.reason === "too_long") {
        setError(
          `Message is ${draftCheck.bytes} bytes (max ${MAX_MESSAGE_BYTES} bytes).`,
        );
      }
      return;
    }

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setError("Live connection is not ready yet.");
      return;
    }

    const displayText = draftCheck.text;
    let wireText = displayText;
    if (typeof encryptMessage === "function") {
      try {
        wireText = encryptMessage(displayText, room);
      } catch {
        setError("Could not encrypt. Try a shorter message.");
        return;
      }
    }

    const pendingMsg = {
      clientId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      room: roomName,
      username: currentUsername,
      text: displayText,
      wireText,
      status: "pending",
      created_at: new Date().toISOString(),
    };

    setError("");
    setDraft("");
    setShowEmoji(false);
    setMessages((prev) => [...prev, pendingMsg]);
    requestAnimationFrame(() => scrollToBottom("smooth"));

    try {
      ws.send(JSON.stringify({ type: "message", text: wireText }));
    } catch {
      setMessages((prev) =>
        prev.map((m) =>
          m.clientId === pendingMsg.clientId ? { ...m, status: "failed" } : m,
        ),
      );
      setError("Could not send message. Check your connection.");
    }
  }

  function handleComposerKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  }

  function insertEmoji(emoji) {
    setDraft((prev) => prev + emoji);
    textareaRef.current?.focus();
  }

  const presenceSummary = useMemo(() => {
    if (offline) return "Offline";
    if (connState === "joined" && Array.isArray(onlineUsers)) {
      if (onlineUsers.length === 0) return "No active members";
      const preview = onlineUsers.slice(0, 3).join(", ");
      const extra = onlineUsers.length > 3 ? ` +${onlineUsers.length - 3}` : "";
      return `${onlineUsers.length} online · ${preview}${extra}`;
    }
    if (connState === "reconnecting") return "Reconnecting…";
    if (connState === "authenticating") return "Authenticating…";
    if (connState === "joining") return `Joining ${roomName}…`;
    if (connState === "error") return "Disconnected";
    return "Connecting…";
  }, [offline, connState, onlineUsers, roomName]);

  const statusBadge =
    connState === "joined"
      ? "Live"
      : connState === "offline"
        ? "Offline"
        : connState === "error"
          ? "Error"
          : "Syncing";

  return (
    <section className="chat-surface" aria-label={`Room ${roomLabel}`}>
      <div className="chat-header">
        <div className="chat-room-id">
          <div className="chat-avatar" aria-hidden="true">
            {roomLabel.slice(0, 1).toUpperCase()}
          </div>
          <div className="chat-room-meta">
            <h2>{roomLabel}</h2>
            <p className="chat-presence" aria-live="polite">
              <Users size={14} aria-hidden="true" />
              <span>{presenceSummary}</span>
            </p>
          </div>
        </div>
        <div className="chat-header-actions">
          <span className={`chat-status chat-status-${connState}`}>
            {statusBadge}
          </span>
          {connState === "error" && !offline && (
            <Button
              className="plain chat-retry-btn"
              onClick={() => setReconnectTick((t) => t + 1)}
              aria-label="Reconnect to chat"
            >
              <RefreshCw size={16} /> Reconnect
            </Button>
          )}
        </div>
      </div>

      <Notice error={error} />

      <div className="chat-timeline-wrap">
        <div
          ref={listRef}
          className="chat-timeline"
          onScroll={handleListScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
        >
          {nextCursor && (
            <div className="chat-older-wrap">
              <Button
                className="outline chat-older-btn"
                disabled={loadingOlder || offline}
                onClick={loadOlderMessages}
              >
                {loadingOlder ? "Loading older…" : "Load older messages"}
              </Button>
            </div>
          )}

          {historyLoading ? (
            <div className="chat-empty-state">
              <LoaderCircle size={24} className="chat-spin" />
              <p>Loading conversation history…</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="chat-empty-state">
              <p>
                No messages in {roomLabel} yet. Send the first message below.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const outgoing = msg.username === currentUsername;
              const time = formatMessageTime(msg.created_at);
              const key =
                msg.clientId ||
                (msg.id !== undefined
                  ? `db-${msg.id}`
                  : `ws-${msg.sequence}-${msg.username}`);
              return (
                <article
                  key={key}
                  className={`chat-bubble-row ${outgoing ? "outgoing" : "incoming"}`}
                >
                  <div
                    className={`chat-bubble ${outgoing ? "outgoing" : "incoming"}`}
                  >
                    {!outgoing && (
                      <span className="chat-sender">@{msg.username}</span>
                    )}
                    <MessageContent
                      box={box}
                      msg={msg}
                      api={api}
                      offline={offline}
                      onError={setError}
                    />
                    <footer className="chat-meta">
                      {msg.expires_at && (
                        <span className="timer-label">
                          <Timer size={12} /> Expires{" "}
                          {new Date(msg.expires_at).toLocaleTimeString()}
                        </span>
                      )}
                      {time && <time dateTime={msg.created_at}>{time}</time>}
                      {outgoing && (
                        <span
                          className={`chat-delivery chat-delivery-${msg.status || "confirmed"}`}
                          title={
                            msg.status === "pending"
                              ? "Sending…"
                              : msg.status === "uncertain"
                                ? "Connection interrupted; delivery unconfirmed"
                                : msg.status === "failed"
                                  ? "Failed to send"
                                  : "Delivered"
                          }
                        >
                          {msg.status === "pending" ? (
                            <Clock size={13} aria-label="Sending" />
                          ) : msg.status === "uncertain" ||
                            msg.status === "failed" ? (
                            <>
                              <AlertTriangle size={13} aria-hidden="true" />
                              <span>
                                {msg.status === "uncertain"
                                  ? "Unconfirmed"
                                  : "Failed"}
                              </span>
                            </>
                          ) : (
                            <Check size={13} aria-label="Delivered" />
                          )}
                        </span>
                      )}
                    </footer>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {unreadCount > 0 && (
          <Button
            className="chat-unread-pill"
            onClick={() => scrollToBottom("smooth")}
          >
            <ArrowDown size={15} />
            {unreadCount} new {unreadCount === 1 ? "message" : "messages"}
          </Button>
        )}
      </div>

      {showEmoji && (
        <div className="chat-emoji-bar" role="toolbar" aria-label="Quick emoji">
          {QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="chat-emoji-btn"
              onClick={() => insertEmoji(emoji)}
              aria-label={`Insert ${emoji}`}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {(options || file || ttl > 0) && (
        <ShareOptions
          file={file}
          setFile={setFile}
          ttl={ttl}
          setTtl={setTtl}
          disabled={sharing || offline}
          onError={setError}
        />
      )}
      {sharing && (
        <span role="status">
          Sending…{" "}
          {file && (
            <Button className="plain" onClick={() => cancel.current.abort()}>
              Cancel {progress}%
            </Button>
          )}
        </span>
      )}
      <form className="chat-composer" onSubmit={handleSend}>
        <Button
          className="icon chat-emoji-toggle"
          aria-label="Attachment and timer"
          aria-expanded={options}
          onClick={() => {
            showOptions(!options);
            setShowEmoji(false);
            if (options) {
              setTtl(0);
              setFile(null);
            }
          }}
          disabled={sharing || offline}
        >
          {ttl > 0 ? <Timer size={20} /> : <Plus size={21} />}
        </Button>
        <Button
          className="icon chat-emoji-toggle"
          aria-label="Toggle emoji picker"
          aria-expanded={showEmoji}
          onClick={() => setShowEmoji((v) => !v)}
          disabled={offline}
        >
          <Smile size={20} />
        </Button>
        <div className="chat-input-wrap">
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder={
              file
                ? "Send file"
                : offline
                  ? "Offline — live chat paused"
                  : connState === "joined"
                    ? `Message ${roomLabel}…`
                    : "Connecting to room…"
            }
            aria-label={`Message ${roomLabel}`}
            enterKeyHint="send"
            disabled={offline || sharing || Boolean(file)}
          />
          <div className="chat-composer-hint">
            {draftCheck.hadNewlines && (
              <span>Line breaks are joined with spaces</span>
            )}
            <span
              className={
                draftCheck.bytes > MAX_MESSAGE_BYTES ? "chat-bytes-over" : ""
              }
            >
              {draftCheck.bytes}/{MAX_MESSAGE_BYTES} B
            </span>
          </div>
        </div>
        <Button
          type="submit"
          className="chat-send-btn"
          disabled={
            offline ||
            connState !== "joined" ||
            sharing ||
            (!file && !draftCheck.ok)
          }
          aria-label={file ? "Send file" : "Send message"}
        >
          {offline ? <WifiOff size={18} /> : <SendHorizontal size={18} />}
        </Button>
      </form>
    </section>
  );
}
