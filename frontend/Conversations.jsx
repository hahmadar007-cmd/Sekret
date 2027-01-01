import React, { useCallback, useEffect, useState, lazy, Suspense } from "react";
import { ArrowLeft, LogOut, Settings as Cog } from "lucide-react";
import { Button, Notice } from "./ui";
import { identity } from "./cipher";
import { Settings, privateRoom } from "./Security";
import { request } from "./api";
import "./rooms.css";
const Rooms = lazy(() => import("./RoomList")),
  Chat = lazy(() => import("./LiveChat"));
export default function Conversations({ session, logout, offline }) {
  const { user, token } = session;
  const [room, select] = useState(null),
    [error, fail] = useState(""),
    [device, update] = useState(null),
    [security, show] = useState(false),
    [pending, verify] = useState(null),
    [busy, set] = useState(false);
  const api = useCallback(
    async (path, options) => {
      try {
        return await request(path, { ...options, token });
      } catch (e) {
        if (e.status === 401) logout();
        throw e;
      }
    },
    [token, logout],
  );
  useEffect(() => {
    let active = true;
    identity(api, user)
      .then((x) => {
        if (active) update(x);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [api, user]);
  function back() {
    select(null);
    verify(null);
    show(false);
    fail("");
  }
  async function open(r) {
    fail("");
    if (r.type === "group" && !r.name.startsWith("dm_")) return select(r);
    set(true);
    try {
      const status = await privateRoom(api, user, r, device);
      if (status.trusted) select({ ...r, box: status.box });
      else verify({ ...status, room: r });
    } catch (e) {
      fail(e.message);
    } finally {
      set(false);
    }
  }
  async function confirmKey() {
    set(true);
    try {
      await pending.approve();
      select({ ...pending.room, box: pending.box });
      verify(null);
    } catch (e) {
      back();
      fail(e.message);
    } finally {
      set(false);
    }
  }
  async function signOut() {
    set(true);
    try {
      await api("/auth/logout", { body: {} });
      logout();
    } catch (e) {
      fail("Could not revoke sessions. Reconnect and retry.");
    } finally {
      set(false);
    }
  }
  async function leave() {
    if (
      !confirm(
        "Leave " + room.displayName + "? You can join this public group again.",
      )
    )
      return;
    try {
      await api("/rooms/" + room.name + "/leave", { body: {} });
      back();
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <main className={room ? "shell thread" : "shell mailbox"}>
      <header>
        {room || security || pending ? (
          <>
            <Button className="plain" onClick={back} disabled={busy}>
              <ArrowLeft size={18} /> Chats
            </Button>
            {room?.type === "group" && (
              <Button className="plain" disabled={offline} onClick={leave}>
                Leave group
              </Button>
            )}
          </>
        ) : (
          <>
            <img src="/logo.svg" width="32" alt="SEKRET" />
            <b>@{user.username}</b>
            <Button
              className="plain"
              aria-label="Account security"
              disabled={busy}
              onClick={() => {
                fail("");
                show(true);
              }}
            >
              <Cog size={19} />
            </Button>
            <Button className="plain" disabled={busy} onClick={signOut}>
              <LogOut size={16} /> Sign out
            </Button>
          </>
        )}
      </header>
      <Notice error={error} />
      <Suspense fallback={<p role="status">Opening…</p>}>
        {security ? (
          <Settings {...{ api, user, device, update, offline }} />
        ) : pending ? (
          <section className="security">
            <h1>
              {pending.changed ? "Contact key changed" : "Verify private chat"}
            </h1>
            <p>
              Compare both fingerprints in person or on a trusted call before
              continuing. Stop if either differs.
            </p>
            <h2>@{pending.room.displayName}</h2>
            <code>{pending.key}</code>
            <h2>Your key</h2>
            <code>{pending.own}</code>
            <Button disabled={offline || busy} onClick={confirmKey}>
              Both keys match
            </Button>
          </section>
        ) : room ? (
          <Chat
            {...{ api, room, session, offline }}
            box={room.box}
            encryptMessage={room.box?.seal}
          />
        ) : (
          <Rooms api={api} onSelect={open} offline={offline || busy} />
        )}
      </Suspense>
    </main>
  );
}
