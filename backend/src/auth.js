import { CognitoJwtVerifier } from "aws-jwt-verify";
import { cfg } from "./config.js";
import { q } from "./db.js";

const verifier = cfg.authMode === "cognito"
  ? CognitoJwtVerifier.create({ userPoolId: cfg.userPoolId, tokenUse: "id", clientId: cfg.clientId })
  : null;

// Cognito groups used as roles. Always checked HERE on the server from the verified token, never from the UI.
export const GROUPS = { merchant: "merchants", admin: "admins", returns: "returns-team", support: "support-team" };
const has = (user, g) => !!user && user.groups.includes(g);

// Verifies the Cognito ID token (signature, expiry, issuer, audience). Not just decoding it.
export async function authenticate(req, _res, next) {
  try {
    const h = req.headers.authorization || "";
    if (cfg.authMode === "dev") {
      // LOCAL TESTING ONLY: x-dev-user: alice  and  x-dev-role: merchant,admin  (comma list)
      const u = req.headers["x-dev-user"];
      if (u) req.user = { id: u, username: u, email: `${u}@dev.local`, name: u,
        groups: String(req.headers["x-dev-role"] || "").split(",").map((x) => x.trim()).filter(Boolean)
          .map((r) => ({ merchant: "merchants", admin: "admins", returns: "returns-team", support: "support-team" }[r] || r)) };
      return next();
    }
    if (h.startsWith("Bearer ")) {
      const p = await verifier.verify(h.slice(7));
      req.user = { id: p.sub, username: p["cognito:username"] || p.sub, email: p.email, name: p.name, groups: p["cognito:groups"] || [] };
    }
  } catch (e) { /* invalid token: treated as anonymous */ }
  next();
}

export const requireUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: "login required" });

const requireGroup = (g, label) => (req, res, next) =>
  !req.user ? res.status(401).json({ error: "login required" })
  : !has(req.user, g) ? res.status(403).json({ error: `${label} account required` }) : next();

export const requireAdmin = requireGroup(GROUPS.admin, "admin");
export const requireReturnsTeam = requireGroup(GROUPS.returns, "returns team");

// A merchant needs the group in the token AND must not be banned (ban is checked in RDS on every request,
// so it takes effect immediately, without waiting for the token to expire).
export async function requireMerchant(req, res, next) {
  try {
    if (!req.user) return res.status(401).json({ error: "login required" });
    if (!has(req.user, GROUPS.merchant)) return res.status(403).json({ error: "merchant account required" });
    const m = await q("SELECT banned, store_name FROM merchants WHERE user_id = ?", [req.user.id]);
    if (m.rows[0]?.banned) return res.status(403).json({ error: "merchant account is suspended" });
    req.merchant = { storeName: m.rows[0]?.store_name || req.user.name || "Merchant Store" };
    next();
  } catch (e) { next(e); }
}
