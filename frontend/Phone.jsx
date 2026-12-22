import React, { useState, useEffect, useRef } from "react";
import { ChevronDown, X } from "lucide-react";
import { countries, search, number, format } from "./phone";
import { Button, Field, Page, Notice } from "./ui";
import { auth } from "./api";
export default function Phone({ back, password, accept, enabled, offline }) {
  const [country, setCountry] = useState(countries.find((c) => c.id === "PK"));
  const [value, setValue] = useState(""),
    [query, setQuery] = useState(""),
    [error, setError] = useState("");
  const [challenge, setChallenge] = useState(null),
    [code, setCode] = useState(""),
    [busy, setBusy] = useState(false);
  const [deadline, setDeadline] = useState(0),
    [left, setLeft] = useState(0);
  const dialog = useRef(null),
    phone = number(value, country.id);
  useEffect(() => {
    if (!deadline) return;
    const tick = () =>
      setLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [deadline]);
  async function act(action) {
    if (!enabled || busy || offline) return;
    setBusy(true);
    setError("");
    try {
      if (action === "verify") {
        await accept(await auth.verify(challenge, code));
        return;
      }
      const data =
        action === "resend"
          ? await auth.resend(challenge)
          : await auth.start(phone);
      if (!data.challengeId) throw Error("Verification is unavailable.");
      const delay = Math.max(1, Number(data.retryAfterSeconds) || 60);
      setChallenge(data.challengeId);
      setCode("");
      setDeadline(Date.now() + delay * 1000);
      setLeft(delay);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (challenge)
    return (
      <Page
        title="Verify your number"
        caption="Enter the six-digit code from your text message."
        back={
          !busy
            ? () => {
                setChallenge(null);
                setError("");
              }
            : null
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("verify");
          }}
        >
          <Field
            label="Verification code"
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            value={code}
            onChange={(e) =>
              setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
            }
          />
          <Notice error={error} />
          <Button type="submit" disabled={busy || offline || code.length !== 6}>
            {busy ? "Please wait…" : "Verify"}
          </Button>
          <Button
            className="plain"
            disabled={busy || offline || left > 0}
            onClick={() => act("resend")}
          >
            {left ? "Resend in " + left + "s" : "Resend code"}
          </Button>
        </form>
      </Page>
    );
  return (
    <Page
      title="Your phone number"
      caption="Your number stays private. Other students see your username."
      back={!busy ? back : null}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (phone) act("start");
        }}
      >
        <div>
          Country or region
          <Button
            className="selector"
            onClick={() => {
              setQuery("");
              dialog.current.showModal();
            }}
          >
            {country.label} ({country.prefix}) <ChevronDown size={19} />
          </Button>
        </div>
        <Field
          type="tel"
          autoComplete="tel-national"
          label="Phone number"
          value={value}
          placeholder="National number"
          aria-invalid={!!value && !phone}
          onChange={(e) => {
            const raw = e.target.value;
            const digits = raw.trim().startsWith(country.prefix)
              ? raw.trim().slice(country.prefix.length)
              : raw;
            setValue(format(digits, country.id));
          }}
        />
        {value && !phone && (
          <small role="status">Enter a valid number for {country.label}.</small>
        )}
        {!enabled && (
          <aside role="status">
            SMS verification isn’t available yet. Use your username and password
            to sign in.
          </aside>
        )}
        <Notice error={error} />
        <Button type="submit" disabled={!phone || !enabled || busy || offline}>
          {busy ? "Sending…" : "Send code"}
        </Button>
        <Button disabled={busy} className="plain" onClick={password}>
          Sign in with username
        </Button>
      </form>
      <dialog aria-label="Select country" ref={dialog}>
        <header>
          <strong>Select country</strong>
          <Button
            className="icon"
            aria-label="Close"
            onClick={() => dialog.current.close()}
          >
            <X />
          </Button>
        </header>
        <input
          type="search"
          aria-label="Find country"
          placeholder="Country or calling code"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="list">
          {search(query).map((c) => (
            <Button
              key={c.id}
              className="plain"
              onClick={() => {
                setCountry(c);
                setValue("");
                dialog.current.close();
              }}
            >
              {c.label}
              <span>{c.prefix}</span>
            </Button>
          ))}
          {!search(query).length && <p>No countries found</p>}
        </div>
      </dialog>
    </Page>
  );
}
