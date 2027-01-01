import { Recovery } from "./Security";
import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  Smartphone,
  WifiOff,
  Download,
  AtSign,
} from "lucide-react";
import { auth } from "./api";
import { validName } from "./phone";
import { Button, Page, Field, Notice } from "./ui";
import Phone from "./Phone";
import Conversations from "./Conversations";
import SekretSplash from "./SekretSplash";
import "./style.css";

function Credentials({ mode, move, accept, ticket, offline }) {
  const create = mode === "register",
    choose = mode === "choose";
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (busy || offline) return;
    const { username, password } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    if (!validName(username))
      return setError("Use 1–32 letters, numbers, underscores or hyphens.");
    if (
      !choose &&
      (password.length < 8 || new TextEncoder().encode(password).length > 72)
    )
      return setError("Use at least 8 characters and no more than 72 bytes.");
    setBusy(true);
    setError("");
    let registered = false;
    try {
      if (create) {
        await auth.register({ username, password });
        registered = true;
      }
      await accept(
        choose
          ? await auth.choose(ticket, username)
          : await auth.login({ username, password }),
      );
    } catch (e) {
      setError(
        registered ? "Account created. Please sign in to continue." : e.message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page
      back={busy ? null : () => move("welcome")}
      title={
        choose
          ? "Choose a username"
          : create
            ? "Create your account"
            : "Welcome back"
      }
      caption={
        create || choose
          ? "Choose a unique public username. Avoid using your phone number."
          : "Sign in with your SEKRET username and password."
      }
    >
      <form onSubmit={submit}>
        <Field
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Your username"
          maxLength={32}
        />
        {!choose && (
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete={create ? "new-password" : "current-password"}
            placeholder={create ? "At least 8 characters" : "Your password"}
          />
        )}
        <Notice error={error} />
        <Button disabled={busy || offline} type="submit">
          {busy
            ? "Please wait…"
            : choose
              ? "Continue"
              : create
                ? "Create account"
                : "Sign in"}{" "}
          <ArrowRight size={19} />
        </Button>
        {!choose && (
          <Button
            disabled={busy}
            className="plain"
            onClick={() => move(create ? "login" : "register")}
          >
            {create ? "Sign in instead" : "Create an account"}
          </Button>
        )}
        {mode === "login" && (
          <Button
            className="plain"
            disabled={busy}
            onClick={() => move("recover")}
          >
            Use recovery code
          </Button>
        )}
      </form>
    </Page>
  );
}
function App() {
  const [screen, set] = useState("welcome"),
    [session, sign] = useState(null),
    [ticket, setTicket] = useState(null);
  const logout = React.useCallback(() => sign(null), []);
  const [offline, setOffline] = useState(!navigator.onLine),
    [enabled, enable] = useState(false);
  const [splash, show] = useState(true);
  useEffect(() => {
    const network = () => setOffline(!navigator.onLine);
    const resize = () =>
      document.documentElement.style.setProperty(
        "--visible",
        (window.visualViewport?.height || innerHeight) + "px",
      );
    resize();
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    return () => {
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
      window.visualViewport?.removeEventListener("resize", resize);
    };
  }, []);
  useEffect(() => {
    let current = true;
    if (!offline)
      auth
        .capabilities()
        .then((d) => {
          if (current) enable(d.phone === true);
        })
        .catch(() => enable(false));
    return () => {
      current = false;
    };
  }, [offline]);
  function move(next) {
    if (next !== "choose") setTicket(null);
    set(next);
  }
  async function accept(data) {
    if (data.ticket && !data.token) {
      setTicket(data.ticket);
      move("choose");
      return;
    }
    if (!data.token) throw Error("No session was issued.");
    const { user } = await auth.me(data.token);
    if (!user?.id || !validName(user.username))
      throw Error("Could not confirm this account.");
    sign({ token: data.token, user: { id: user.id, username: user.username } });
    move("welcome");
  }
  return (
    <>
      {splash && <SekretSplash onDone={() => show(false)} />}
      {offline && (
        <div className="offline" role="status">
          <WifiOff size={18} />
          Offline · Sign-in and live chat paused
        </div>
      )}
      {session ? (
        <Conversations session={session} offline={offline} logout={logout} />
      ) : (
        <main
          className={"layout " + (screen === "welcome" ? "" : "detail")}
          inert={splash}
        >
          <div className="cover">
            <img src="/logo.svg" alt="SEKRET" />
          </div>
          <div className="panel" key={screen}>
            {screen === "welcome" ? (
              <>
                <Page
                  title="Welcome to SEKRET"
                  caption="A space for campus conversations. Connect by username and keep your phone number to yourself."
                >
                  <div className="actions">
                    <Button onClick={() => move("login")}>
                      <AtSign size={20} /> Sign in with username
                    </Button>
                    <Button
                      className="outline"
                      disabled={!enabled}
                      onClick={() => move("phone")}
                    >
                      <Smartphone size={19} />
                      Phone number {!enabled && <small>SMS unavailable</small>}
                    </Button>
                    <Button className="plain" onClick={() => move("register")}>
                      Create an account <ArrowRight size={17} />
                    </Button>
                  </div>
                </Page>
                <Button
                  className="install plain"
                  onClick={() => move("install")}
                >
                  <Download size={17} />
                  How to install SEKRET
                </Button>
              </>
            ) : screen === "install" ? (
              <Page
                title="Add to Home Screen"
                caption="Open the secure HTTPS version on your device."
                back={() => move("welcome")}
              >
                <h2>iPhone or iPad</h2>
                <p>
                  In Safari, tap Share, then Add to Home Screen. Enable Open as
                  Web App if shown and tap Add.
                </p>
                <h2>Android</h2>
                <p>
                  In Chrome, open the menu and choose Add to Home screen or
                  Install app.
                </p>
              </Page>
            ) : screen === "recover" ? (
              <Recovery {...{ move, offline }} />
            ) : screen === "phone" ? (
              <Phone
                back={() => move("welcome")}
                password={() => move("login")}
                accept={accept}
                enabled={enabled}
                offline={offline}
              />
            ) : (
              <Credentials
                mode={screen}
                move={move}
                accept={accept}
                offline={offline}
                ticket={ticket}
              />
            )}
          </div>
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
if (import.meta.env.PROD && "serviceWorker" in navigator && isSecureContext)
  navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .catch(() => console.warn("Offline page unavailable"));
