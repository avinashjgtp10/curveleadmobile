import { apiClient } from "./client";

/**
 * Backend contract for push notifications (implemented server-side — see PUSH_NOTIFICATIONS.md).
 * A 404 from these calls means an incorrect API URL, a route configuration problem, or an
 * outdated backend deployment — not a missing endpoint.
 *
 * POST /notifications/push-tokens
 *   body: { token: string; platform: "android" | "ios"; device_id?: string }
 *   Registers (or refreshes) an Expo push token for the authenticated user.
 *   Should upsert on (user_id, token) so re-registering the same token is a no-op.
 *
 * DELETE /notifications/push-tokens
 *   body: { token: string }
 *   Removes a single token (e.g. on logout) without affecting other devices/users
 *   that may have registered the same token previously.
 */

export async function registerPushToken(token: string, platform: "android" | "ios", deviceId?: string) {
  await apiClient.post("/notifications/push-tokens", { token, platform, device_id: deviceId });
}

export async function unregisterPushToken(token: string) {
  await apiClient.delete("/notifications/push-tokens", { data: { token } });
}

export interface ServerPushTestDevice {
  token_hint: string;
  platform: string | null;
  registered_at: string | null;
  valid_token: boolean;
  expo_project: string | null;
  ticket: "ok" | "error" | null;
  ticket_error: string | null;
  receipt: "pending" | "ok" | "error" | null;
  receipt_error: string | null;
}

export interface ServerPushTest {
  id: string;
  state: "no_token" | "waiting" | "sent" | "failed";
  /** Plain-language result, written by the server. */
  summary: string;
  devices: ServerPushTestDevice[];
}

/** Asks the server to send one real push to this user's phone(s) after `delaySeconds` (so the app can be closed first). */
export async function startServerPushTest(delaySeconds: number) {
  const { data } = await apiClient.post<ServerPushTest>("/notifications/push-test", { delay_seconds: delaySeconds });
  return data;
}

/** Stage-by-stage result of a test started with startServerPushTest. */
export async function getServerPushTest(id: string) {
  const { data } = await apiClient.get<ServerPushTest>(`/notifications/push-test/${id}`);
  return data;
}
