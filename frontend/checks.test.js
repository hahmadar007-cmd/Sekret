import test from "node:test";
import assert from "node:assert/strict";
import { search, format, number, validName } from "./phone.js";
import {
  applyIncomingBroadcast,
  buildWebSocketUrl,
  computeBackoffMs,
  markPendingUncertainOnDisconnect,
  mergeHistoryMessages,
  validateAndNormalizeDraft,
} from "./chatProtocol.js";
import {
  buildHistoryPath,
  filterExpiredMessages,
} from "./useMessageHistory.js";
import { readFileSync } from "node:fs";
test("search by country or calling code", () => {
  assert.equal(search("Pakistan")[0].id, "PK");
  assert(search("+1").some((c) => c.id === "CA"));
});
test("national input to E.164", () => {
  assert.equal(number(format("03001234567", "PK"), "PK"), "+923001234567");
  assert.equal(number("123", "PK"), null);
  assert.equal(number("2025550142", "US"), "+12025550142");
});
test("match daemon username constraints", () => {
  assert(validName("Qasim_1"));
  for (const s of ["", "a b", "a".repeat(33), "@user"]) assert(!validName(s));
});
test("manifest icon dimensions", () => {
  for (const icon of JSON.parse(readFileSync("public/manifest.webmanifest"))
    .icons) {
    const png = readFileSync("public" + icon.src);
    assert.equal(icon.sizes, png.readUInt32BE(16) + "x" + png.readUInt32BE(20));
  }
});
test("WebSocket URL uses ws/wss without tokens", () => {
  assert.equal(
    buildWebSocketUrl({ protocol: "http:", host: "localhost:8080" }),
    "ws://localhost:8080/ws",
  );
  assert.equal(
    buildWebSocketUrl({ protocol: "https:", host: "sekret.example" }),
    "wss://sekret.example/ws",
  );
});
test("draft validation handles multiline, emoji, and 512-byte limit", () => {
  const empty = validateAndNormalizeDraft("   \n\t ");
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, "empty");

  const multi = validateAndNormalizeDraft("Hello\nworld 🚀");
  assert.equal(multi.ok, true);
  assert.equal(multi.hadNewlines, true);
  assert.equal(multi.text, "Hello world 🚀");
  assert.equal(multi.bytes, 16);

  const tooLong = validateAndNormalizeDraft("🔥".repeat(129));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.reason, "too_long");
});
test("backoff is bounded exponential", () => {
  assert.equal(
    computeBackoffMs(0, () => 0),
    1000,
  );
  assert.equal(
    computeBackoffMs(2, () => 0),
    4000,
  );
  assert.equal(
    computeBackoffMs(10, () => 0),
    15000,
  );
});
test("broadcast reconciliation isolates rooms and avoids duplicates", () => {
  const initial = [
    {
      clientId: "local-1",
      room: "general",
      username: "alice",
      text: "ping",
      wireText: "ping",
      status: "pending",
    },
    {
      clientId: "local-2",
      room: "general",
      username: "alice",
      text: "ping",
      wireText: "ping",
      status: "pending",
    },
  ];
  const wrongRoom = applyIncomingBroadcast(
    initial,
    { room: "os", sequence: "1", username: "bob", text: "secret" },
    { currentRoom: "general", currentUsername: "alice" },
  );
  assert.equal(wrongRoom.messages.length, 2);

  const firstAck = applyIncomingBroadcast(
    initial,
    { room: "general", sequence: "10", username: "alice", text: "ping" },
    { currentRoom: "general", currentUsername: "alice" },
  );
  assert.equal(firstAck.matchedPending, true);
  assert.equal(firstAck.messages[0].status, "confirmed");
  assert.equal(firstAck.messages[1].status, "pending");

  const dup = applyIncomingBroadcast(
    firstAck.messages,
    { room: "general", sequence: "10", username: "alice", text: "ping" },
    { currentRoom: "general", currentUsername: "alice" },
  );
  assert.equal(dup.added, false);
  assert.equal(dup.messages.length, 2);
});
test("history merge and disconnect uncertainty preserve accuracy", () => {
  const uncertain = markPendingUncertainOnDisconnect([
    { clientId: "p1", room: "general", status: "pending", text: "hi" },
    { clientId: "c1", room: "general", status: "confirmed", text: "ok" },
  ]);
  assert.equal(uncertain[0].status, "uncertain");
  assert.equal(uncertain[1].status, "confirmed");

  const merged = mergeHistoryMessages(
    uncertain,
    [
      { id: 1, room: "general", username: "bob", text: "old", sequence: "1" },
      { id: 2, room: "os", username: "bob", text: "other", sequence: "1" },
    ],
    "general",
  );
  assert.equal(merged.length, 3);
  assert.equal(merged[0].text, "old");
});
test("new history replaces a live echo without losing a past daemon's identical sequence", () => {
  const echo = {
    room: "os",
    username: "lee",
    sequence: "1",
    text: "hello",
    status: "confirmed",
  };
  const old = { ...echo, id: "9007199254740992" };
  const saved = { ...echo, id: "9007199254740993" };
  const live = applyIncomingBroadcast([old], echo, {
    currentRoom: "os",
    currentUsername: "sam",
  }).messages;
  assert.equal(live.length, 2);
  const merged = mergeHistoryMessages(live, [old, saved], "os");
  assert.deepEqual(
    merged.map((m) => m.id),
    [old.id, saved.id],
  );
});
test("history helper builds cursor paths and filters expired messages", () => {
  assert.equal(
    buildHistoryPath("os", { limit: 30 }),
    "/rooms/os/messages?limit=30",
  );
  assert.equal(
    buildHistoryPath("os", { limit: 20, before: "150" }),
    "/rooms/os/messages?limit=20&before=150",
  );
  const now = Date.parse("2026-12-23T12:00:00.000Z");
  const active = filterExpiredMessages(
    [
      { id: "1", text: "keep", expires_at: null },
      { id: "2", text: "gone", expires_at: "2026-12-23T11:59:59.000Z" },
      { id: "3", text: "live", expires_at: "2026-12-23T12:00:30.000Z" },
    ],
    now,
  );
  assert.deepEqual(
    active.map((m) => m.id),
    ["1", "3"],
  );
});
import nacl from "tweetnacl";
import { channel, fileSecret, sealPart, openPart } from "./cipher.js";
test("authenticated box rejects edits, different accounts, rooms and reflected senders", () => {
  const device = () => {
    const pair = nacl.box.keyPair();
    return {
      key: Buffer.from(pair.publicKey).toString("base64"),
      secret: pair.secretKey,
    };
  };
  const a = device(),
    b = device(),
    c = device();
  const sender = channel(a, b.key, "room", "a"),
    reader = channel(b, a.key, "room", "b");
  const wire = sender.seal("study 📚");
  assert(!wire.includes("study"));
  assert.equal(reader.open(wire, "a"), "study 📚");
  assert.throws(() => reader.open(wire, "b"));
  assert.throws(() => channel(c, a.key, "room", "c").open(wire, "a"));
  assert.throws(() => channel(b, a.key, "another", "b").open(wire, "a"));
  assert.throws(() =>
    reader.open(
      wire.slice(0, 40) + (wire[40] === "A" ? "B" : "A") + wire.slice(41),
      "a",
    ),
  );
  assert.throws(() => sender.seal("🦉".repeat(100)));
  const key = fileSecret(),
    part = sealPart(new Uint8Array([1, 2, 3]), 0, key);
  assert.deepEqual(Array.from(openPart(part, 0, key)), [1, 2, 3]);
  assert.throws(() => openPart(part, 1, key));
  part[25] ^= 1;
  assert.throws(() => openPart(part, 0, key));
});

test("live echoes with the same timestamp retain numeric C sequence order", () => {
  const echoes = ["10", "9", "9007199254740993", "9007199254740992"].map(
    (sequence) => ({
      room: "os", username: "alice", sequence, text: "next",
      created_at: "2026-12-15T10:00:00.000Z", status: "confirmed",
    }),
  );
  assert.deepEqual(
    mergeHistoryMessages(echoes, [], "os").map((m) => m.sequence),
    ["9", "10", "9007199254740992", "9007199254740993"],
  );
});
