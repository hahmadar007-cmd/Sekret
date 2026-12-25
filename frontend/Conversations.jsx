import React, { useState, useCallback, lazy, Suspense } from "react";
import "./rooms.css";
import { ArrowLeft, LogOut, MessagesSquare } from "lucide-react";
import { Button, Notice } from "./ui";
import { request } from "./api";

const modules = import.meta.glob(["./RoomList.jsx", "./LiveChat.jsx"]);
const Rooms = modules["./RoomList.jsx"] && lazy(modules["./RoomList.jsx"]),
  Chat = modules["./LiveChat.jsx"] && lazy(modules["./LiveChat.jsx"]);
export default function Conversations({ session, logout, offline }) {
  const [room, setRoom] = useState(null);
  const [error, fail] = useState("");
  const api = useCallback(
    async (path, options) => {
      try {
        return await request(path, { ...options, token: session.token });
      } catch (e) {
        if (e.status === 401) logout();
        throw e;
      }
    },
    [session.token, logout],
  );
  function back() {
    fail("");
    setRoom(null);
  }
  async function leave() {
    if (
      !window.confirm(
        "Leave " + room.displayName + "? You can join this public group again.",
      )
    )
      return;
    try {
      await api("/rooms/" + room.name + "/leave", { body: {} });
      back();
    } catch (err) {
      fail(err.message);
    }
  }
  return (
    <main className={room ? "shell thread" : "shell mailbox"}>
      <header>
        {room ? (
          <>
            <Button className="plain" onClick={back}>
              <ArrowLeft size={18} /> Chats
            </Button>
            {room.type === "group" && (
              <Button className="plain" disabled={offline} onClick={leave}>
                Leave group
              </Button>
            )}
          </>
        ) : (
          <>
            <img src="/logo.svg" alt="SEKRET" width="32" />
            <b>@{session.user.username}</b>
            <Button className="plain" onClick={logout}>
              <LogOut size={16} /> Sign out
            </Button>
          </>
        )}
      </header>
      <Notice error={error} />
      <Suspense fallback={<p role="status">Opening…</p>}>
        {room ? (
          <>
            {Chat ? (
              <Chat room={room} session={session} api={api} offline={offline} />
            ) : (
              <p>Live chat is under development.</p>
            )}
          </>
        ) : Rooms ? (
          <Rooms api={api} onSelect={setRoom} offline={offline} />
        ) : (
          <div className="empty">
            <MessagesSquare size={48} />
            <h2>Rooms are under development</h2>
            <p>
              Your account is signed in. The room list and live chat aren’t
              available yet.
            </p>
          </div>
        )}
      </Suspense>
    </main>
  );
}
