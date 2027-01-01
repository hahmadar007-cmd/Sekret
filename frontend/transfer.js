import { fileSecret, sealPart, openPart } from "./cipher";
const unit = 262144;
export async function digest(data) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function upload(api, room, file, ttl, box, signal, progress) {
  if (box) await box.check();
  const path = "/rooms/" + room + "/transfers",
    key = box && fileSecret();
  const meta = box
    ? box.seal(JSON.stringify([file.name, key, file.size]))
    : file.name;
  const { ref } = await api(path, {
    body: { meta, ttl, size: file.size },
    signal,
  });
  const root = path + "/" + ref;
  try {
    for (let i = 0; i * unit < file.size; i++) {
      const chunk = new Uint8Array(
        await file.slice(i * unit, (i + 1) * unit).arrayBuffer(),
      );
      const data = box ? sealPart(chunk, i, key) : chunk;
      const hash = await digest(data);
      const ack = await api(root + "/part/" + i, {
        file: new Blob([data]),
        digest: hash,
        signal,
      });
      if (ack.digest !== hash) throw Error("Chunk rejected.");
      progress(Math.min(100, Math.floor(((i + 1) * unit * 100) / file.size)));
    }
    if (box) await box.check();
    await api(root + "/finish", { body: {}, signal });
  } catch (e) {
    await api(root + "/cancel", { body: {} }).catch(() => {});
    throw Error(
      signal.aborted
        ? "Transfer stopped. Check history if already sent."
        : e.message,
    );
  }
}
export function describe(msg, box) {
  const [name, key, size] = box
    ? JSON.parse(box.open(msg.meta, msg.username))
    : [msg.meta, null, msg.size];
  if (
    !/^[a-z0-9_-]{1,90}\.(png|jpe?g|pdf|txt|ogg|webm|mp4)$/i.test(name) ||
    !/^~file:[a-f0-9-]{36}$/.test(msg.text) ||
    size !== msg.size ||
    size > 33554432 ||
    size < 1
  )
    throw Error("Invalid attachment");
  return { name, key, size };
}
export async function receive(api, msg, info, signal) {
  const chunks = [];
  for (let i = 0; i * unit < info.size; i++) {
    const blob = await api(
      "/rooms/" + msg.room + "/transfers/" + msg.text + "/part/" + i,
      { download: true, signal, digest: true },
    );
    const data = new Uint8Array(await blob.arrayBuffer());
    const clear = info.key ? openPart(data, i, info.key) : data;
    if (clear.length !== Math.min(unit, info.size - unit * i))
      throw Error("Incomplete attachment.");
    chunks.push(clear);
  }
  const ext = info.name.split(".").pop().toLowerCase();
  return new Blob(chunks, {
    type: ["webm", "ogg", "mp4"].includes(ext)
      ? "audio/" + ext
      : "application/octet-stream",
  });
}
