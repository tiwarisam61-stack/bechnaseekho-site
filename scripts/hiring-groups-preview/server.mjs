import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHiringFixture } from "../../tests/fixtures/hiring-groups.mjs";
import { operation } from "../crm-integration/database.mjs";

if (process.env.NODE_ENV === "production") throw new Error("The synthetic preview is development-only.");
const root = fileURLToPath(new URL("./", import.meta.url));
const repository = fileURLToPath(new URL("../../", import.meta.url));
const host = "127.0.0.1";
const port = 5197;
const origin = `http://${host}:${port}`;
const fixture = await createHiringFixture();
const { groups } = await operation(fixture, "management", "hiring_groups_list");
for (const group of groups) {
  await operation(fixture, "management", "hiring_groups_save", {
    ...group, group_id: group.id, status: "active", recruiters: group.recruiters.map((person) => person.uid),
  });
}
for (const [name, preferred, phone] of [
  ["Synthetic Punjab applicant", "Ludhiana", "+919000000021"],
  ["Synthetic Mumbai applicant", "Bombay", "+919000000022"],
  ["Synthetic Delhi NCR applicant", "Gurgaon", "+919000000023"],
  ["Synthetic multi-location applicant", "Mumbai, Noida", "+919000000024"],
]) {
  await fixture.transaction(async (tx) => {
    const { rows } = await tx.query(
      "insert into crm.candidates(name,team,submitted_by,fields) values($1,'Recruitment','management',$2) returning id",
      [name, { preferred_location: preferred }],
    );
    await tx.query("insert into crm.contact_keys values('phone',$1,$2)", [phone, rows[0].id]);
  });
}
await fixture.exec("set role service_role");
const server = await createServer({
  configFile: false, root, plugins: [
    react(), tailwindcss(), {
      name: "hiring-synthetic-api",
      configureServer(vite) {
        vite.middlewares.use("/__hiring-fixture", async (request, response) => {
          const send = (status, value) => {
            response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            response.end(JSON.stringify(value));
          };
          if (request.method !== "POST" || request.headers.origin !== origin ||
              request.headers.host !== `${host}:${port}` || request.socket.remoteAddress !== host)
            return send(403, { error: "The synthetic preview is loopback-only." });
          try {
            let body = "";
            for await (const chunk of request) {
              body += chunk;
              if (body.length > 20_000) return send(413, { error: "Request too large." });
            }
            const { operation: name, input } = JSON.parse(body);
            if (typeof name !== "string" || !name.startsWith("hiring_groups_")) return send(404, { error: "Operation unavailable." });
            return send(200, await operation(fixture, "management", name, input));
          } catch (error) {
            return send(error.code === "42501" ? 403 : 400, { error: "The synthetic operation could not be completed." });
          }
        });
      },
    },
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  server: { host, port, strictPort: true, fs: { allow: [repository] } },
});
await server.listen();
console.log(`Hiring Groups synthetic preview available at ${origin}`);
