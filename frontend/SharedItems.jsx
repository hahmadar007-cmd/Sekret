import React, { useEffect, useState, useRef } from "react";
import { Download, FileText, Timer, Paperclip, X } from "lucide-react";
import { Button } from "./ui";
import { mergeHistoryMessages } from "./chatProtocol";

// The C echo comes before the sender commits the database row. Reconcile
// the tail after delivery and rejoin. Never retry a send from this hook.
export function useHistorySync({
  messages,
  setMessages,
  roomName,
  api,
  joined,
  nearBottomRef,
  decryptHook,
  revision,
  setNextCursor,
  onError,
}) {
  const through = messages.findLast((m) => m.id)?.id;
  const lastRead = useRef(null);
  // When a long disconnect creates a gap, offer a cursor for the missing page.
  const lastSeen = useRef(through);
  useEffect(() => {
    lastSeen.current = through;
  }, [through]);
  useEffect(() => {
    if (!joined) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const data = await api("/rooms/" + roomName + "/messages?limit=50", {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (
          data.nextCursor &&
          (!lastSeen.current ||
            BigInt(data.nextCursor) > BigInt(lastSeen.current))
        ) {
          setNextCursor(data.nextCursor);
        }
        setMessages((prev) =>
          mergeHistoryMessages(prev, data.messages, roomName, decryptHook),
        );
      } catch (err) {
        if (!controller.signal.aborted) onError(err.message);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 15000);
    }
    timer = setTimeout(refresh, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [joined, roomName, api, revision, decryptHook]);

  useEffect(() => {
    if (!through || !joined) return;
    const controller = new AbortController();
    const read = () => {
      if (
        document.hidden ||
        !nearBottomRef.current ||
        lastRead.current === through
      )
        return;
      lastRead.current = through;
      api("/rooms/" + roomName + "/read", {
        body: { through: String(through) },
        signal: controller.signal,
      }).catch(() => {
        if (lastRead.current === through) lastRead.current = null;
      });
    };
    read();
    const poll = setInterval(read, 1500);
    document.addEventListener("visibilitychange", read);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", read);
      controller.abort();
    };
  }, [through, joined, roomName, api]);

  useEffect(() => {
    const deadline = messages.reduce(
      (next, m) =>
        m.expires_at ? Math.min(next, Date.parse(m.expires_at)) : next,
      Infinity,
    );
    if (!Number.isFinite(deadline)) return;
    const expire = () =>
      setMessages((prev) =>
        prev.filter(
          (m) => !m.expires_at || Date.parse(m.expires_at) > Date.now(),
        ),
      );
    const timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [messages]);
}

export function ShareOptions({
  file,
  setFile,
  ttl,
  setTtl,
  disabled,
  onError,
}) {
  const input = useRef(null);
  function select(event) {
    const f = event.target.files[0];
    event.target.value = "";
    if (!f) return;
    if (!f.size || f.size > 5242880)
      return onError("Choose a non-empty file up to 5 MiB.");
    if (!/\.(png|jpe?g|pdf)$/i.test(f.name))
      return onError("Choose a PNG, JPEG or PDF.");
    const dot = f.name.lastIndexOf(".");
    const safe =
      f.name
        .slice(0, dot)
        .replace(/[^a-z0-9_-]/gi, "_")
        .slice(0, 90) || "file";
    setFile(new File([f], safe + f.name.slice(dot), { type: f.type }));
    onError("");
  }
  return (
    <div className="share-box">
      <div className="share-controls">
        <input
          type="file"
          aria-label="Attachment"
          hidden
          ref={input}
          accept="image/png,image/jpeg,application/pdf"
          onChange={select}
        />
        <Button
          className="plain"
          disabled={disabled}
          onClick={() => input.current.click()}
        >
          <Paperclip size={17} /> Attach
        </Button>
        <label>
          <Timer size={17} />
          <select
            aria-label="Message lifetime"
            disabled={disabled}
            value={ttl}
            onChange={(e) => setTtl(Number(e.target.value))}
          >
            <option value={0}>Keep</option>
            <option value={30}>30 seconds</option>
            <option value={300}>5 minutes</option>
            <option value={3600}>1 hour</option>
            <option value={86400}>1 day</option>
          </select>
        </label>
      </div>
      {file ? (
        <div className="file-choice">
          <FileText size={18} />
          <span>{file.name}</span>
          <Button
            className="plain"
            disabled={disabled}
            aria-label="Remove file"
            onClick={() => setFile(null)}
          >
            <X size={18} />
          </Button>
        </div>
      ) : (
        <small>PNG, JPEG or PDF · Up to 5 MiB</small>
      )}
      {ttl > 0 && (
        <small>Applies to the next send. Saved copies can remain.</small>
      )}
    </div>
  );
}

export function MessageContent({ msg, api, offline, onError }) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function download() {
    setBusy(true);
    pending.current = new AbortController();
    try {
      const blob = await api("/rooms/" + msg.room + "/files/" + msg.id, {
        download: true,
        signal: pending.current.signal,
      });
      if (pending.current.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = msg.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (err) {
      if (!pending.current.signal.aborted) onError(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (msg.filename)
    return (
      <button
        className="download-file"
        disabled={offline || busy}
        onClick={download}
      >
        <Download size={18} />
        <span>
          {busy ? "Downloading…" : msg.filename}
          <small>{Math.ceil(msg.bytes / 1024)} KiB</small>
        </span>
      </button>
    );
  const loading = !msg.id && /^~sekret:[a-f0-9]{28}$/.test(msg.text);
  return (
    <p className="chat-text">
      {loading ? "Syncing message…" : (msg.caption ?? msg.text)}
    </p>
  );
}
