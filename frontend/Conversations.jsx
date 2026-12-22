import React, { useState } from "react";
import { LogOut, MessagesSquare } from "lucide-react";
import { Button } from "./ui";
import { request } from "./api";
// Add RoomList.jsx (Hadi) and LiveChat.jsx (Ahmad) alongside this file.
const modules = import.meta.glob(["./RoomList.jsx", "./LiveChat.jsx"], {
  eager: true,
  import: "default",
});
const Rooms = modules["./RoomList.jsx"],
  Chat = modules["./LiveChat.jsx"];
export default function Conversations({ session, logout, offline }) {
  const [room, setRoom] = useState(null);
  const api = async (path, options) => {
    try {
      return await request(path, { ...options, token: session.token });
    } catch (e) {
      if (e.status === 401) logout();
      throw e;
    }
  };
  return (
    <main className="shell">
      <header>
        <b>@{session.user.username}</b>
        <Button className="plain" onClick={logout}>
          <LogOut size={18} /> Sign out
        </Button>
      </header>
      <h1>Conversations</h1>
      {room ? (
        <>
          <Button className="plain" onClick={() => setRoom(null)}>
            Back to rooms
          </Button>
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
    </main>
  );
}
