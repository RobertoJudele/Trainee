import { Op, WhereOptions } from "sequelize";
import { getOptionalEnv } from "../config/env";

/**
 * Mock trainers: profiles Robi builds for a trainer he is recruiting, so he can
 * show them listed at their gym on the map. A mock is visible only to the
 * account that owns it — never to a client, another trainer, or the web.
 */

const mockDomains = (): string[] =>
  (getOptionalEnv("MOCK_TRAINER_EMAIL_DOMAINS") ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
    .filter((domain) => domain.length > 0);

/**
 * True when the email's domain is listed in MOCK_TRAINER_EMAIL_DOMAINS, read at
 * call time. Exact match: a subdomain of a listed domain is not a mock.
 */
export function isMockTrainerEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const at = email.lastIndexOf("@");
  if (at === -1) return false;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return mockDomains().includes(domain);
}

/**
 * Where-fragment for "trainers this viewer may see": every real trainer, plus
 * the viewer's own mock. A null viewer (anonymous, or a public web page) sees
 * no mocks at all.
 */
export function mockVisibilityWhere(viewerUserId: number | null): WhereOptions {
  if (viewerUserId === null) return { isMock: false };
  return { [Op.or]: [{ isMock: false }, { userId: viewerUserId }] };
}
