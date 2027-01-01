// Only the token in React state authorizes calls. Never persist responses.
const errors = {
  invalid_transfer: "Check file format, size and remaining upload quota.",
  invalid_origin: "Open SEKRET from the same local address as its API.",
  key_changed: "The account key changed. Sign in again to verify it.",
  unknown_user: "This username is unavailable.",
  chat_unavailable: "Chat server offline. Your message was not sent.",
  chat_timeout: "Delivery timed out. Check history before retrying.",
  room_capacity: "All server rooms are in use. Open an existing conversation.",
  room_taken: "This group already exists. Join it from Public groups.",
  invalid_room: "Choose a different name without the reserved dm_ prefix.",
  unsupported_file: "Choose a PNG, JPEG or PDF with a matching file extension.",
  not_found: "This item is unavailable or has expired.",
  not_a_member: "Join this group to access the conversation.",
  delivered_storage_unconfirmed:
    "Delivery may have occurred. Check history before sending again.",
  invalid_credentials: "Check your username and password.",
  username_taken: "This username is taken. Try another.",
  rate_limited: "Too many attempts. Please try again later.",
  invalid_input: "Check the details you entered.",
  invalid_code: "That code is incorrect. Try again.",
  expired_code: "This code has expired. Request another.",
  unauthorized: "Your session has expired. Sign in again.",
};
export async function request(
  path,
  { token, body, signal, file, ttl, download, digest } = {},
) {
  if (!/^\/[a-z]/i.test(path)) throw Error("Invalid API path.");
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, file || download ? 60000 : 12000);
  try {
    const res = await fetch("/api" + path, {
      method: file || body ? "POST" : "GET",
      body: file || (body ? JSON.stringify(body) : undefined),
      headers: {
        ...(file
          ? {
              "Content-Type": "application/octet-stream",
              ...(digest
                ? { "X-Digest": digest }
                : { "X-Filename": file.name, "X-Lifetime": String(ttl) }),
            }
          : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: abort.signal,
    });
    if (res.ok && download) {
      const blob = await res.blob();
      if (
        digest &&
        (await (
          await import("./transfer")
        ).digest(await blob.arrayBuffer())) !== res.headers.get("X-Digest")
      )
        throw Object.assign(Error("Integrity check failed"), { status: 422 });
      return blob;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data)
      throw Object.assign(
        new Error(
          errors[data?.error] || "Service unavailable. Please try again.",
        ),
        { status: res.status },
      );
    return data;
  } catch (err) {
    if (err.status) throw err;
    throw Error("Could not reach SEKRET. Check your connection.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
const post = (route, body) => request("/auth/" + route, { body });
export const auth = {
  recover: (body) => post("recover", body),
  login: (body) => post("login", body),
  register: (body) => post("register", body),
  me: (token) => request("/auth/me", { token }),
  capabilities: () => request("/auth/capabilities"),
  start: (phone) => post("phone/start", { phone }),
  resend: (challengeId) => post("phone/resend", { challengeId }),
  verify: (challengeId, code) => post("phone/verify", { challengeId, code }),
  choose: (ticket, username) => post("phone/username", { ticket, username }),
};
