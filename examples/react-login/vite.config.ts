import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The login page is served under /login/, on Keycloak's own origin.
  base: "/login/",
  // Inside a container: every interface; the published port decides who can reach it.
  server: { host: true, port: 5173, strictPort: true },
});
