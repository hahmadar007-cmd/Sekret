import React, { useState, useEffect, useRef } from "react";
import { Search, Plus, Users, ArrowUpRight, X } from "lucide-react";
import { Button, Notice } from "./ui";
import { validName } from "./phone";
import { formatMessageTime } from "./chatProtocol";

function when(value) {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? formatMessageTime(value)
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Avatar({ name, group }) {
  return (
    <span
      className={group ? "room-avatar group" : "room-avatar"}
      aria-hidden="true"
    >
      {group ? <Users size={21} /> : name.slice(0, 2).toUpperCase()}
    </span>
  );
}

export default function RoomList({ api, onSelect, offline }) {
  const [list, setList] = useState(null),
    [query, search] = useState(""),
    [people, setPeople] = useState([]);
  const [error, fail] = useState(""),
    [searchError, setSearchError] = useState(""),
    [busy, working] = useState(false);
  const [refresh, reload] = useState(0),
    [creating, create] = useState(false),
    [group, setGroup] = useState("");
  const [looking, setLooking] = useState(false),
    [actionError, warn] = useState("");
  const term = query.trim().replace(/^@/, "");
  const locked = offline || busy;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (offline) return;
    const controller = new AbortController();
    let timer;
    async function load() {
      if (document.hidden) {
        timer = setTimeout(load, 5000);
        return;
      }
      try {
        const data = await api("/rooms", { signal: controller.signal });
        if (!controller.signal.aborted) {
          setList(data);
          fail("");
        }
      } catch (err) {
        if (!controller.signal.aborted) fail(err.message);
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 10000);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [offline, refresh, api]);

  useEffect(() => {
    setPeople([]);
    setSearchError("");
    setLooking(false);
    if (offline || !validName(term)) return;
    setLooking(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await api("/users/search?q=" + encodeURIComponent(term), {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setPeople(data.users);
      } catch (err) {
        if (!controller.signal.aborted) setSearchError(err.message);
      } finally {
        if (!controller.signal.aborted) setLooking(false);
      }
    }, 240);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [term, offline, api, refresh]);

  async function enter(path, body = {}) {
    if (locked) return;
    working(true);
    warn("");
    try {
      const { room } = await api(path, { body });
      if (active.current) onSelect(room);
    } catch (err) {
      warn(err.message);
    } finally {
      working(false);
    }
  }
  const matches = (name) => name.toLowerCase().includes(term.toLowerCase());
  const rooms = list?.rooms.filter((r) => matches(r.displayName)) || [];
  const available = list?.available.filter((r) => matches(r.name)) || [];
  const users = people.filter(
    (u) =>
      !rooms.some((r) => r.type === "private" && r.displayName === u.username),
  );
  return (
    <section className="inbox">
      <div className="room-title">
        <h1>Conversations</h1>
        <Button
          className="new-group"
          disabled={locked}
          aria-label={creating ? "Cancel group" : "New group"}
          aria-expanded={creating}
          onClick={() => {
            create(!creating);
            warn("");
          }}
        >
          {creating ? <X size={19} /> : <Plus size={19} />}
          <span>{creating ? "Cancel" : "Group"}</span>
        </Button>
      </div>
      {creating ? (
        <form
          className="group-form"
          onSubmit={(e) => {
            e.preventDefault();
            enter("/rooms", { name: group });
          }}
        >
          <label>
            Public group name
            <input
              autoFocus
              required
              value={group}
              maxLength={32}
              placeholder="e.g. study-group"
              onChange={(e) => setGroup(e.target.value)}
            />
          </label>
          <small>
            Use letters, numbers, hyphens or underscores. Anyone with an account
            can join and read the history.
          </small>
          <Button type="submit" disabled={locked || !validName(group)}>
            Create group
          </Button>
        </form>
      ) : (
        <label className="find-room">
          <Search size={19} />
          <input
            aria-label="Search conversations or usernames"
            placeholder="Search chats or @username"
            type="search"
            value={query}
            maxLength={33}
            onChange={(e) => {
              search(e.target.value);
              warn("");
            }}
          />
        </label>
      )}
      <Notice error={actionError || error || searchError} />
      {(error || searchError) && (
        <Button
          className="plain"
          disabled={locked}
          onClick={() => reload((n) => n + 1)}
        >
          Try again
        </Button>
      )}
      {busy && <p role="status">Opening conversation…</p>}
      {!list && !error && !offline && (
        <p role="status">Loading conversations…</p>
      )}
      {list && !rooms.length && !term && (
        <p>Join a group or search for a username to start a chat.</p>
      )}
      {rooms.map((r) => (
        <button
          key={r.id}
          className="room-row"
          disabled={locked}
          onClick={() => onSelect(r)}
        >
          <Avatar name={r.displayName} group={r.type === "group"} />
          <span className="room-info">
            <strong>
              {r.type === "private" ? "@" : ""}
              {r.displayName}
            </strong>
            <span>
              {r.preview ||
                (r.type === "group" ? "Public group" : "Private chat")}
            </span>
          </span>
          <span className="room-activity">
            {r.lastAt && <time dateTime={r.lastAt}>{when(r.lastAt)}</time>}
            {r.unread > 0 && (
              <b aria-label={r.unread + " unread"}>{r.unread}</b>
            )}
          </span>
        </button>
      ))}
      {looking && <p role="status">Finding people…</p>}
      {users.length > 0 && <h2>People</h2>}
      {users.map(({ username }) => (
        <button
          key={username}
          className="room-row"
          disabled={locked}
          onClick={() => enter("/conversations/private", { username })}
        >
          <Avatar name={username} />
          <span className="room-info">
            <strong>@{username}</strong>
            <span>Start private chat</span>
          </span>
          <ArrowUpRight size={19} />
        </button>
      ))}
      {available.length > 0 && <h2>Public groups</h2>}
      {available.map(({ name }) => (
        <div key={name} className="room-row">
          <Avatar name={name} group />
          <span className="room-info">
            <strong>{name}</strong>
          </span>
          <Button
            disabled={locked}
            className="join"
            aria-label={"Join " + name}
            onClick={() => enter("/rooms/" + name + "/join")}
          >
            Join
          </Button>
        </div>
      ))}
      {term &&
        list &&
        !offline &&
        !looking &&
        !searchError &&
        !rooms.length &&
        !available.length &&
        !users.length && (
          <p role="status">No matches. Check the username or group name.</p>
        )}
    </section>
  );
}
