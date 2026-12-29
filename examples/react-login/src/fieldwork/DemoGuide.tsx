import { useEffect, useRef, useState } from "react";
import { english } from "./english";

type CopyResult = "copied" | "selected" | "unavailable";
const demoEmail = "testuser@example.com";
const demoPassword = "testpassword";

function DemoCredential({ label, value, copied, feedback, onCopy }: {
  label: string;
  value: string;
  copied: boolean;
  feedback?: string;
  onCopy: (label: string, value: string, credential: HTMLElement | null) => Promise<void>;
}) {
  const credential = useRef<HTMLElement>(null);

  return (
    <li>
      <span>{label}{copied && <small aria-hidden="true">Copied</small>}</span>
      <code ref={credential}>{value}</code>
      <button type="button" aria-label={`Copy ${label.toLowerCase()}`}
        onClick={() => void onCopy(label, value, credential.current)}>
        Copy
      </button>
      {feedback && <p className="demo-guide-feedback" aria-hidden="true">{feedback}</p>}
    </li>
  );
}

export function DemoGuide({ onFill, submitting }: {
  onFill: (email: string, password: string, replace: boolean) => boolean | undefined;
  submitting: boolean;
}) {
  const guide = useRef<HTMLDetailsElement>(null);
  const copyRequest = useRef(0);
  const [feedback, setFeedback] = useState<{ label: string; result: CopyResult; message: string }>();
  const [announcement, setAnnouncement] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);

  useEffect(() => {
    if (!feedback) return;
    // Leave the live region empty briefly so repeat copies can be announced.
    const announce = window.setTimeout(() => setAnnouncement(feedback.message), 75);
    return () => window.clearTimeout(announce);
  }, [feedback]);

  function clearFeedback() {
    setAnnouncement("");
    setFeedback(undefined);
  }

  async function copy(label: string, value: string, credential: HTMLElement | null) {
    const request = ++copyRequest.current;
    const current = () => request === copyRequest.current && guide.current?.open;
    clearFeedback();

    let result: CopyResult = "copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // An older failure must not change the current text selection.
      if (!current()) return;
      const selection = window.getSelection();
      result = "unavailable";
      if (selection && credential) {
        const range = document.createRange();
        range.selectNodeContents(credential);
        selection.removeAllRanges();
        selection.addRange(range);
        result = "selected";
      }
    }
    if (!current()) return;

    const message = result === "copied" ? `${label} copied.`
      : window.matchMedia("(pointer: coarse)").matches ? `Touch and hold the ${label.toLowerCase()}. Choose Copy in the device menu.`
      : result === "selected" ? `${label} selected. Press Ctrl+C or Command+C.`
      : `Select the ${label.toLowerCase()}, then copy it.`;
    setFeedback({ label, result, message });
  }

  return (
    <details className="demo-guide" {...english} ref={guide} onToggle={(event) => {
      if (!event.currentTarget.open) {
        copyRequest.current++;
        clearFeedback();
        setConfirmReplace(false);
      }
    }}>
      <summary>Demo sign-in credentials</summary>
      <button type="button" className="secondary demo-guide-fill" disabled={submitting}
        aria-describedby={confirmReplace ? "demo-replace-notice" : undefined} onClick={() => {
          const filled = onFill(demoEmail, demoPassword, confirmReplace);
          if (filled && guide.current) guide.current.open = false;
          else if (filled === false) setConfirmReplace(true);
        }}>{confirmReplace ? "Replace with demo credentials" : "Fill demo credentials"}</button>
      <p id="demo-replace-notice" role="status" className="demo-replace-notice">
        {confirmReplace ? "This replaces any email or password you’ve entered." : ""}
      </p>
      <ul role="list">
        <DemoCredential label="Email" value={demoEmail}
          copied={feedback?.label === "Email" && feedback.result === "copied"}
          feedback={feedback?.label === "Email" && feedback.result !== "copied" ? feedback.message : undefined}
          onCopy={copy} />
        <DemoCredential label="Password" value={demoPassword}
          copied={feedback?.label === "Password" && feedback.result === "copied"}
          feedback={feedback?.label === "Password" && feedback.result !== "copied" ? feedback.message : undefined}
          onCopy={copy} />
      </ul>
      <p aria-live="polite" aria-atomic="true" className="visually-hidden">{announcement}</p>
    </details>
  );
}
