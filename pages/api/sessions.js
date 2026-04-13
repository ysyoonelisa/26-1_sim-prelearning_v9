export const config = { maxDuration: 30 };
// pages/api/sessions.js
// Upstash Redis — 학생별 개별 키 저장 (동시 접속 안전)
// 키: pre-session:{studentCode}:{scenarioNum} / 목록: pre-session-keys (Set)

async function redis(method, args) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Redis not configured");
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify([method, ...args]),
  });
  if (!res.ok) throw new Error(`Redis ${res.status}`);
  return (await res.json()).result;
}

async function redisPipeline(commands) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Redis not configured");
  const res = await fetch(`${url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`Redis pipeline ${res.status}`);
  return await res.json();
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    if (req.method === "POST") {
      const d = req.body;
      if (!d.studentCode || !d.scenarioNum) return res.status(400).json({ error: "Missing fields" });
      const key = `pre-session:${d.studentCode}:${d.scenarioNum}`;
      await redisPipeline([
        ["SET", key, JSON.stringify(d)],
        ["SADD", "pre-session-keys", key],
      ]);
      return res.status(200).json({ success: true });
    }

    if (req.method === "GET") {
      // ★ 이어하기: 특정 학생+시나리오 세션 조회 (비밀번호 불필요)
      if (req.query.password === "__check__" && req.query.studentCode && req.query.scenarioNum) {
        const key = `pre-session:${req.query.studentCode}:${req.query.scenarioNum}`;
        try {
          const val = await redis("GET", [key]);
          if (val) {
            return res.status(200).json({ session: JSON.parse(val) });
          }
        } catch (e) { /* key 없음 */ }
        return res.status(200).json({ session: null });
      }

      // 관리자: 전체 세션 조회
      const adminPw = process.env.ADMIN_PASSWORD || "admin2026";
      if (req.query.password !== adminPw) return res.status(401).json({ error: "Unauthorized" });
      const keys = await redis("SMEMBERS", ["pre-session-keys"]);
      if (!keys || keys.length === 0) return res.status(200).json({ sessions: [] });
      const values = await redis("MGET", keys);
      const sessions = values.filter(v => v).map(v => { try { return JSON.parse(v); } catch { return null; } }).filter(v => v);
      return res.status(200).json({ sessions });
    }

    if (req.method === "DELETE") {
      const adminPw = process.env.ADMIN_PASSWORD || "admin2026";
      if (req.query.password !== adminPw) return res.status(401).json({ error: "Unauthorized" });
      const keys = await redis("SMEMBERS", ["pre-session-keys"]);
      if (keys && keys.length > 0) {
        const cmds = keys.map(k => ["DEL", k]);
        cmds.push(["DEL", "pre-session-keys"]);
        await redisPipeline(cmds);
      }
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    console.error("Sessions API error:", error);
    return res.status(500).json({ error: error.message });
  }
}
