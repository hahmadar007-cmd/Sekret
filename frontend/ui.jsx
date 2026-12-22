import React, { useEffect, useRef } from "react";
import { ArrowLeft, AlertCircle } from "lucide-react";
export function Button({ className = "", ...props }) {
  return <button type="button" className={"button " + className} {...props} />;
}
export function Field({ label, ...props }) {
  return (
    <label>
      {label}
      <input required {...props} />
    </label>
  );
}
export function Notice({ error }) {
  return error ? (
    <p role="alert" className="alert">
      <AlertCircle size={18} />
      {error}
    </p>
  ) : null;
}
export function Page({ title, caption, back, children }) {
  const heading = useRef(null);
  useEffect(() => {
    heading.current.focus({ preventScroll: true });
  }, [title]);
  return (
    <section className="page">
      {back && (
        <nav>
          <Button className="icon" aria-label="Back" onClick={back}>
            <ArrowLeft />
          </Button>
        </nav>
      )}
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      <p>{caption}</p>
      {children}
    </section>
  );
}
