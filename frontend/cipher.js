import nacl from "tweetnacl";

const encode = new TextEncoder(),
  decode = new TextDecoder("utf8", { fatal: true });
const b64 = (data) => btoa(String.fromCharCode(...data));
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
export async function fingerprint(key) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes(key)),
  );
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{8}/g)
    .join(" ");
}

// The private key never crosses the network. The non-exportable wrapping key
// and sealed identity share this browser's IndexedDB origin and threat model.
async function stored(name, value) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("sekret-identity", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("keys");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", value ? "readwrite" : "readonly"),
        store = tx.objectStore("keys");
      const req = value ? store.put(value, name) : store.get(name);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function identity(api, user, password = null) {
  if (!crypto.subtle) throw Error("Use HTTPS to enable private chat.");
  const id = user.id + ":" + user.username;
  const { key } = await api("/profile");
  if (key && password === null) {
    const entry = await stored(id + ":" + key);
    if (!entry)
      throw Error(
        "This account has another device key. Use that device or rotate in Settings.",
      );
    const secret = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: entry.iv },
        entry.wrap,
        entry.box,
      ),
    );
    return { key, secret };
  }
  const pair = nacl.box.keyPair(),
    pub = b64(pair.publicKey);
  const wrap = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const iv = nacl.randomBytes(12);
  const box = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    wrap,
    pair.secretKey,
  );
  await stored(id + ":" + pub, { wrap, iv, box });
  await api("/identity", { body: { key: pub, password } });
  return { key: pub, secret: pair.secretKey };
}
export function channel(local, peer, room, me) {
  const remote = bytes(peer);
  if (
    remote.length !== 32 ||
    nacl.scalarMult(local.secret, remote).every((b) => b === 0)
  )
    throw Error("Invalid recipient key.");
  return {
    seal(text) {
      const nonce = nacl.randomBytes(24);
      const payload = encode.encode(JSON.stringify([room, me, text]));
      const ciphertext = nacl.box(payload, nonce, remote, local.secret);
      const wire = "s4:" + b64(new Uint8Array([...nonce, ...ciphertext]));
      if (wire.length > 512)
        throw Error(
          "Private message too long. Split it into shorter messages.",
        );
      return wire;
    },
    open(text, sender) {
      if (!text.startsWith("s4:")) throw Error("Unverified message format");
      const data = bytes(text.slice(3));
      const plain = nacl.box.open(
        data.slice(24),
        data.slice(0, 24),
        remote,
        local.secret,
      );
      if (!plain) throw Error("Cannot authenticate this message.");
      const [context, from, value] = JSON.parse(decode.decode(plain));
      if (room !== context || sender !== from || typeof value !== "string")
        throw Error("Wrong sender or room.");
      return value;
    },
  };
}
export function fileSecret() {
  return b64(nacl.randomBytes(32));
}
export function sealPart(data, index, key) {
  const plain = new Uint8Array(data.byteLength + 4);
  new DataView(plain.buffer).setUint32(0, index);
  plain.set(data, 4);
  const nonce = nacl.randomBytes(24),
    cipher = nacl.secretbox(plain, nonce, bytes(key));
  const part = new Uint8Array(24 + cipher.length);
  part.set(nonce);
  part.set(cipher, 24);
  return part;
}
export function openPart(data, index, key) {
  const plain = nacl.secretbox.open(
    data.subarray(24),
    data.subarray(0, 24),
    bytes(key),
  );
  if (
    !plain ||
    new DataView(plain.buffer, plain.byteOffset).getUint32(0) !== index
  )
    throw Error("File authentication failed.");
  return plain.slice(4);
}
