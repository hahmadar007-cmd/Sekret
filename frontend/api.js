// Only the token in React state authorizes calls. Never persist responses.
const errors = {
  invalid_credentials: "Check your username and password.",
  username_taken: "This username is taken. Try another.",
  rate_limited: "Too many attempts. Please try again later.",
  invalid_input: "Check the details you entered.",
  invalid_code: "That code is incorrect. Try again.",
  expired_code: "This code has expired. Request another.",
  unauthorized: "Your session has expired. Sign in again.",
};
export async function request(path, { token, body, signal } = {}) {
  if (!/^\/[a-z]/i.test(path)) throw Error("Invalid API path.");
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, 12000);
  try {
    const res = await fetch("/api" + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: abort.signal,
    });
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
  login: (body) => post("login", body),
  register: (body) => post("register", body),
  me: (token) => request("/auth/me", { token }),
  capabilities: () => request("/auth/capabilities"),
  start: (phone) => post("phone/start", { phone }),
  resend: (challengeId) => post("phone/resend", { challengeId }),
  verify: (challengeId, code) => post("phone/verify", { challengeId, code }),
  choose: (ticket, username) => post("phone/username", { ticket, username }),
};
