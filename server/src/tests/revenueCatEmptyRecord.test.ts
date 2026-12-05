import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { BillingService, BillingError } from "../services/billing/BillingService";
import {
  BillingConfig,
  BillingStateRepository,
  RevenueCatGateway,
  TransactionRepository,
  WebhookEventRepository,
} from "../services/billing/ports";
import { Clock, OPEN_ENDED_GRANT_UNTIL, normalizeRevenueCatSubscriber } from "../services/billing/domain";
import {
  BillingProvider,
  BillingState,
  RevenueCatSubscriberData,
  WebhookEventRecord,
  subStatus,
} from "../services/billing/types";

/**
 * The 2026-12-03 incident. Production's REVENUECAT_SECRET_API_KEY belonged to
 * the dev RevenueCat project, so every subscriber lookup came back empty while
 * webhooks kept arriving from the real project. The EXPIRATION of an old
 * September grant then fell back to the event's own (past) expiry and set the
 * trainer to past_due, although RevenueCat held an active grant until 2099.
 *
 * Values below are the real ones from that event and from RevenueCat.
 */

const now = new Date("2026-12-03T17:39:52.500Z");
const clock: Clock = { now: () => now, nowMs: () => now.getTime() };

const config = {
  isRevenueCatOnlyMode: () => true,
  getRevenueCatEntitlementId: () => "Trainee Pro",
  hasRevenueCatApiKey: () => true,
} as unknown as BillingConfig;

/** The founder's trainer as it stood before the event: free until 2099. */
const openEndedTrainer: BillingState = {
  trainerId: 34,
  userId: 53,
  billingProvider: BillingProvider.NONE,
  subscriptionStatus: subStatus.TRIAL,
  trialEndsAt: OPEN_ENDED_GRANT_UNTIL,
  iapExpiresAt: OPEN_ENDED_GRANT_UNTIL,
  iapLastVerifiedAt: new Date("2026-10-18T22:41:22Z"),
};

/** What a key from another RevenueCat project returns for this customer. */
const EMPTY_RECORD: RevenueCatSubscriberData = normalizeRevenueCatSubscriber({
  entitlements: {},
  subscriptions: {},
});

/** What the real project returns: the Oct 18 grant, running to 2099. */
const REAL_RECORD: RevenueCatSubscriberData = normalizeRevenueCatSubscriber({
  entitlements: {
    "Trainee Pro": {
      expires_date: "2099-12-31T23:59:59Z",
      product_identifier: "rc_promo_Trainee Pro_custom",
      purchase_date: "2026-10-18T22:41:22Z",
    },
  },
  subscriptions: {
    "rc_promo_Trainee Pro_custom": {
      expires_date: "2099-12-31T23:59:59Z",
      purchase_date: "2026-10-18T22:41:22Z",
      store: "promotional",
      period_type: "normal",
    },
  },
});

/** The Dec 3 webhook: the September grant (one of three with this product id) expiring. */
const SEPTEMBER_GRANT_EXPIRED = {
  event: {
    id: "evt-2026-12-03-expiration",
    type: "EXPIRATION",
    app_user_id: "53",
    event_timestamp_ms: Date.parse("2026-12-03T17:39:51.031Z"),
    product_id: "rc_promo_Trainee Pro_custom",
    purchased_at_ms: Date.parse("2026-09-03T17:10:03Z"),
    expiration_at_ms: Date.parse("2026-12-03T17:39:51.013Z"),
    store: "PROMOTIONAL",
    period_type: "PROMOTIONAL",
    environment: "PRODUCTION",
  },
};

const setup = (subscriberRecord: RevenueCatSubscriberData) => {
  let state = openEndedTrainer;
  const repo = {
    findByUserId: async () => state,
    save: async (next: BillingState) => {
      state = next;
    },
  } as unknown as BillingStateRepository;

  const webhookEvents = new Map<string, WebhookEventRecord>();
  const webhookRepo: WebhookEventRepository = {
    findBySourceAndEventId: async (source, eventId) => webhookEvents.get(`${source}:${eventId}`) ?? null,
    create: async (record) => {
      const stored: WebhookEventRecord = { ...record, processedAt: undefined };
      webhookEvents.set(`${record.source}:${record.eventId}`, stored);
      return stored;
    },
    markProcessed: async (source, eventId) => {
      const stored = webhookEvents.get(`${source}:${eventId}`);
      if (stored) stored.processedAt = now;
    },
  };

  const txRepo = {
    findOrCreate: async (record: unknown) => record,
    findAllByTrainerId: async () => [],
  } as unknown as TransactionRepository;

  const rc = {
    fetchSubscriber: async () => subscriberRecord,
    isWebhookAuthorized: () => true,
  } as unknown as RevenueCatGateway;

  const service = new BillingService(repo, txRepo, webhookRepo, null as never, rc, config, clock);
  const processedAt = () => webhookEvents.get(`revenuecat:${SEPTEMBER_GRANT_EXPIRED.event.id}`)?.processedAt;
  return { service, current: () => state, processedAt };
};

let consoleError: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  consoleError.mockRestore();
});

describe("RevenueCat webhook with an empty subscriber record", () => {
  // Fails if the guard is removed: the fallback expiry from the event would set
  // the trainer to past_due, exactly as happened in production.
  it("leaves the trainer's access untouched", async () => {
    const { service, current } = setup(EMPTY_RECORD);

    await service.handleRevenueCatWebhook("auth", SEPTEMBER_GRANT_EXPIRED).catch(() => undefined);

    expect(current()).toEqual(openEndedTrainer);
  });

  // Fails if the guard swallows the problem with a 200: RevenueCat would never
  // retry, and nothing would show the key is wrong.
  it("rejects the webhook, naming the key to check, and leaves it unprocessed for a retry", async () => {
    const { service, processedAt } = setup(EMPTY_RECORD);

    const outcome = service.handleRevenueCatWebhook("auth", SEPTEMBER_GRANT_EXPIRED);

    await expect(outcome).rejects.toThrow(BillingError);
    await expect(outcome).rejects.toThrow(/REVENUECAT_SECRET_API_KEY/);
    expect(processedAt()).toBeUndefined();
  });
});

describe("RevenueCat webhook with the real subscriber record", () => {
  // Guards against an over-eager guard: an old grant expiring must not touch a
  // trainer whose other grant runs to 2099.
  it("keeps the open-ended grant when an older grant expires", async () => {
    const { service, current, processedAt } = setup(REAL_RECORD);

    await service.handleRevenueCatWebhook("auth", SEPTEMBER_GRANT_EXPIRED);

    expect(current().subscriptionStatus).toBe(subStatus.TRIAL);
    expect(current().trialEndsAt).toEqual(OPEN_ENDED_GRANT_UNTIL);
    expect(processedAt()).toEqual(now);
  });
});

describe("purchase verification with an empty subscriber record", () => {
  // Fails if the guard is removed from validateIapPurchase: Restore Purchases
  // would save past_due for a trainer the app itself sees as entitled.
  it("refuses instead of saving the trainer as unsubscribed", async () => {
    const { service, current } = setup(EMPTY_RECORD);

    await expect(
      service.validateIapPurchase(53, { platform: "ios", productId: "rc_promo_Trainee Pro_custom" })
    ).rejects.toThrow(/REVENUECAT_SECRET_API_KEY/);
    expect(current()).toEqual(openEndedTrainer);
  });
});
