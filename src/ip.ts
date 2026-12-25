// Client-IP für Rate-Limits. X-Forwarded-For wird nur beachtet, wenn TRUST_PROXY=1 UND die Verbindung aus einem privaten Netz kommt
// (Caddy oder Tunnel im Docker-Netz). Direkt aus dem Internet gesendete Header zählen nie.
const PRIVATE = /^(::1$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/i;
export const isPrivate = (addr: string) => PRIVATE.test(addr);

export function clientIp(peer: string, xffHeader: string | string[] | undefined, trustProxy: boolean): { ip: string; warn?: string } {
  const xff = String(xffHeader ?? "").split(",").pop()?.trim();
  if (trustProxy) {
    if (xff && isPrivate(peer)) return { ip: xff };
    return { ip: peer, warn: xff ? "X-Forwarded-For von einer öffentlichen Adresse wird ignoriert (TRUST_PROXY=1)." : "TRUST_PROXY=1, aber eine Anfrage kam ohne X-Forwarded-For. Ist der Port direkt erreichbar (BIND=0.0.0.0)? Dann sind IP-Limits umgehbar." };
  }
  return { ip: peer, warn: xff ? "Anfragen kommen mit X-Forwarded-For an, aber TRUST_PROXY ist nicht 1. Hinter einem Proxy teilen sich dann alle Nutzer ein IP-Limit. Bitte TRUST_PROXY=1 setzen." : undefined };
}
