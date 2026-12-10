// Simple in-memory limiter per IP. Fine for 1-2 tasks; the real limit belongs in WAF (rate-based rule).
const hits = new Map();
export function rateLimit({ windowMs = 60000, max = 120 } = {}) {
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const ip = (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    if (n > max) return res.status(429).json({ error: "too many requests" });
    next();
  };
}
