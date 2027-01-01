import React, { useEffect, useState } from "react";
import { Button, Field, Notice, Page } from "./ui";
import { auth } from "./api";
import { identity, fingerprint, channel } from "./cipher";

export function Recovery({ move, offline }) {
  const [error, fail] = useState(""),
    [busy, set] = useState(false),
    [done, finish] = useState(false);
  async function reset(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    if (
      body.password.length < 10 ||
      new TextEncoder().encode(body.password).length > 72
    )
      return fail("Use at least 10 characters and at most 72 bytes.");
    set(true);
    fail("");
    try {
      await auth.recover(body);
      finish(true);
    } catch (e) {
      fail(e.message);
    } finally {
      set(false);
    }
  }
  return (
    <Page
      back={() => move("login")}
      title={done ? "Password changed" : "Recover account"}
      caption={
        done
          ? "Sign in again and create a fresh recovery code."
          : "Use your single-use recovery code. This cannot restore lost private keys."
      }
    >
      {done ? (
        <Button onClick={() => move("login")}>Back to sign in</Button>
      ) : (
        <form onSubmit={reset}>
          <Field
            name="username"
            label="Username"
            autoCapitalize="none"
            autoComplete="username"
          />
          <Field
            name="code"
            label="Recovery code"
            type="password"
            autoComplete="off"
            minLength={32}
            maxLength={32}
          />
          <Field
            name="password"
            label="New password"
            placeholder="At least 10 characters"
            type="password"
            autoComplete="new-password"
          />
          <Notice error={error} />
          <Button type="submit" disabled={busy || offline}>
            {busy ? "Checking…" : "Reset password"}
          </Button>
        </form>
      )}
    </Page>
  );
}

export function Settings({ api, user, device, update, offline }) {
  const [error, fail] = useState(""),
    [code, save] = useState(""),
    [busy, set] = useState(false),
    [key, show] = useState("");
  useEffect(() => {
    if (device)
      fingerprint(device.key)
        .then(show)
        .catch((e) => fail(e.message));
  }, [device]);
  async function submit(e) {
    e.preventDefault();
    const action = e.nativeEvent.submitter?.value;
    const form = e.currentTarget,
      password = new FormData(form).get("password");
    if (
      action === "rotate" &&
      !confirm(
        "Replace your private key? Old private messages and files will be unreadable with the new key. Contacts must verify it again.",
      )
    )
      return;
    set(true);
    fail("");
    save("");
    try {
      if (action === "rotate") update(await identity(api, user, password));
      else
        save((await api("/auth/recovery-code", { body: { password } })).code);
      form.reset();
    } catch (e) {
      fail(e.message);
    } finally {
      set(false);
    }
  }
  return (
    <section className="security">
      <h1>Account security</h1>
      <h2>Your key fingerprint</h2>
      {key ? (
        <code>{key}</code>
      ) : (
        <p>This browser has no active private key.</p>
      )}
      <p>
        Compare this number with your contact in person. Clearing site data
        loses the key on this browser.
      </p>
      <h2>Account recovery</h2>
      <p>
        Save your code privately. A new code cancels the previous one. Password
        recovery signs out all sessions and cannot restore lost keys.
      </p>
      <form onSubmit={submit}>
        <Field
          type="password"
          name="password"
          label="Current password"
          autoComplete="current-password"
        />
        <Button type="submit" value="code" disabled={busy || offline}>
          Generate recovery code
        </Button>
        {code && (
          <div role="status">
            <code data-testid="recovery">{code}</code>
            <Button className="plain" onClick={() => save("")}>
              Hide code
            </Button>
          </div>
        )}
        <Notice error={error} />
        <Button
          type="submit"
          value="rotate"
          className="outline"
          disabled={busy || offline}
        >
          Replace device key
        </Button>
      </form>
    </section>
  );
}

export async function privateRoom(api, user, room, device) {
  const lookup = () => api("/rooms/" + room.name + "/identity");
  if (!device)
    throw Error("No private key on this device. Check Account security.");
  const peer = await lookup();
  if (peer.username !== room.displayName || peer.own !== device.key)
    throw Error("Account key changed. Sign in again.");
  if (!peer.key)
    throw Error(
      "Your contact must sign in on a supported browser before private chat is available.",
    );
  const tag = "sekret:verified:" + user.id + ":" + room.id + ":" + device.key;
  const previous = localStorage.getItem(tag);
  const key = await fingerprint(peer.key);
  const box = channel(device, peer.key, room.name, user.username);
  async function check() {
    const latest = await lookup();
    if (
      latest.key !== peer.key ||
      latest.own !== device.key ||
      latest.username !== peer.username
    )
      throw Error("Device key changed. Reopen this chat and verify both keys.");
  }
  return {
    key,
    own: await fingerprint(device.key),
    changed: !!previous && previous !== key,
    trusted: previous === key,
    box: { ...box, check },
    approve: async () => {
      await check();
      localStorage.setItem(tag, key);
    },
  };
}
