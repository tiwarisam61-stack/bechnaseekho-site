import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createSyntheticDatabase, operation } from "./database.mjs";

if (process.env.NODE_ENV === "production")
  throw new Error("The synthetic CRM preview is development-only.");
const root = fileURLToPath(new URL("./", import.meta.url));
const repository = fileURLToPath(new URL("../../", import.meta.url));
const host = "127.0.0.1";
const port = 5193;
const origin = "http://" + host + ":" + port;
const db = await createSyntheticDatabase();
await operation(db, "leader", "create", {
  name: "Synthetic Candidate A",
  city: "Pune",
  phone: "9876543210",
  qualification: "BSc",
});
await operation(db, "leader", "create", {
  name: "Synthetic Candidate B",
  city: "Noida",
  email: "candidate-b@example.invalid",
});
await operation(db, "marketing", "create", {
  name: "Synthetic Candidate C",
  city: "Delhi",
  email: "candidate-c@example.invalid",
});
const [newest, , oldest] = await operation(db, "management", "list");
await operation(db, "leader", "assign", {
  id: oldest.id,
  recruiter: "recruiter",
  reason: "Local fixture",
});
await operation(db, "leader", "status", { id: newest.id, status: "Do Not Call" });
await operation(db, "leader", "create", {
  name: "Synthetic Duplicate",
  alternate_phone: "+91 98765 43210",
});
await operation(db, "leader", "import", {
  batch: "30000000-0000-4000-8000-000000000001",
  offset: 0,
  total: 2,
  filename: "synthetic-contacts.csv",
  rows: [
    { name: "Synthetic Historical Candidate", city: "Mumbai", email: "history@example.invalid" },
    { name: "Synthetic Invalid Candidate", phone: "123" },
  ],
});
await db.exec("set role service_role");
const server = await createServer({
  configFile: false,
  root,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "crm-synthetic-api",
      configureServer(vite) {
        vite.middlewares.use("/__synthetic-crm", async (request, response) => {
          const send = (status, data) => {
            response.writeHead(status, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            });
            response.end(JSON.stringify(data));
          };
          if (
            request.method !== "POST" ||
            request.headers.origin !== origin ||
            request.headers.host !== host + ":" + port ||
            request.socket.remoteAddress !== host
          ) {
            return send(403, {
              error: "Synthetic preview is available only on its loopback origin.",
            });
          }
          try {
            let text = "";
            for await (const chunk of request) {
              text += chunk;
              if (text.length > 400_000) return send(413, { error: "Request too large." });
            }
            const { actor, operation: name, input } = JSON.parse(text);
            return send(200, await operation(db, actor, name, input));
          } catch (error) {
            const status = error.code === "42501" ? 403 : 400;
            return send(status, {
              error:
                status === 403
                  ? "The selected fixture has no access."
                  : "The synthetic operation could not be completed.",
            });
          }
        });
      },
    },
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  server: { host, port, strictPort: true, fs: { allow: [repository] } },
});
await server.listen();
console.log("CareerSync synthetic CRM preview: " + origin + "/crm");
