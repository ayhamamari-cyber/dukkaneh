// Cloudflare Pages Function: every /api/* request goes to the dukkaneh API (server/src).
// Bindings (set per Pages project in the dashboard, never in this repo):
//   D1: CORE, SHARD_0 (+ SHARD_1 … later)   Vars: FIREBASE_PROJECT_ID, PLATFORM_ADMINS, ENV_NAME
import { handle } from "../../server/src/index.js";
export const onRequest = ({ request, env }) => handle(request, env);
