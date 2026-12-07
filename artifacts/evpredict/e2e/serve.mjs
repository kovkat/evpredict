// Server for the end-to-end scenarios: fake Open-Meteo, OSRM and Nominatim, no OCPI feed (live mode shows no data),
// in-memory database,
// built client served by the built API server.
//   pnpm --filter @workspace/evpredict build && pnpm --filter @workspace/api-server build
//   node e2e/serve.mjs            (then, in another shell)  node e2e/smoke.mjs
import { startFakeOpenMeteo } from "../../api-server/test/fake-open-meteo.mjs";
import { startFakeOsrm } from "../../api-server/test/fake-osrm.mjs";
import { startFakeNominatim } from "../../api-server/test/fake-nominatim.mjs";

const meteo = await startFakeOpenMeteo(), osrm = await startFakeOsrm(), nominatim = await startFakeNominatim();
Object.assign(process.env, {
  PGLITE_DIR: "memory", OPEN_METEO_URL: meteo.url, OPEN_METEO_ARCHIVE_URL: meteo.url, OSRM_URL: osrm.url,
  NOMINATIM_URL: nominatim.url,
  INSECURE_COOKIES: "1", PORT: process.env.PORT ?? "5000",
});
delete process.env.DATABASE_URL;
await import("../../api-server/dist/server.mjs");
