import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Fieldwork } from "./fieldwork/Fieldwork";
import { demoAuthorizationUrl, hasLoginFlow, markRecoveryEntry, recoveryEntry } from "./fieldwork/demoAuth";
import "./controls.css";
import "./fieldwork/fieldwork.css";

// A direct visit starts the demo. Keycloak hands the browser back with a flow.
if (hasLoginFlow || recoveryEntry) {
  markRecoveryEntry();
  createRoot(document.getElementById("root")!).render(
    <StrictMode><Fieldwork /></StrictMode>,
  );
} else {
  location.replace(demoAuthorizationUrl());
}
