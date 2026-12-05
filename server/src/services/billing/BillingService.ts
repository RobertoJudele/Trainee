import {
  BillingProvider,
  BillingState,
  Entitlement,
  FoundingGrantOffer,
  IapValidationInput,
  IapValidationResult,
  RevenueCatSubscriberData,
  RevenueCatWebhookEvent,
  StripeCheckoutSession,
  StripePortalSession,
  StripeSubscriptionSession,
  subStatus,
  TransactionRecord,
} from "./types";
import {
  BillingStateRepository,
  TransactionRepository,
  WebhookEventRepository,
  StripeGateway,
  RevenueCatGateway,
  BillingConfig,
} from "./ports";
import * as domain from "./domain";
import { Clock } from "./domain";
import { BillingPlanId, getBillingPlan } from "../../config/billingPlans";

export class BillingError extends Error {
  constructor(
    public readonly code:
      | "UNAUTHORIZED"
      | "FORBIDDEN"
      | "INVALID_PAYLOAD"
      | "NOT_TRAINER"
      | "STRIPE_DISABLED"
      | "NO_PRICE"
      | "CONFIG_MISSING"
      | "NO_CLIENT_SECRET"
      | "NO_FREE_ACCESS"
      | "REVENUECAT_NO_RECORD",
    message: string,
  ) {
    super(message);
    this.name = "BillingError";
  }
}

export class BillingService {
  constructor(
    private readonly billingRepo: BillingStateRepository,
    private readonly txRepo: TransactionRepository,
    private readonly webhookRepo: WebhookEventRepository,
    private readonly stripeGw: StripeGateway,
    private readonly revenueCatGw: RevenueCatGateway,
    private readonly config: BillingConfig,
    private readonly clock: Clock,
  ) {}

  // ── Entitlement ──────────────────────────────────────────────

  async getEntitlement(userId: number): Promise<Entitlement> {
    const state = await this.requireBillingState(userId);
    return domain.resolveEntitlement(state, {
      isRevenueCatOnly: this.config.isRevenueCatOnlyMode(),
      clock: this.clock,
    });
  }

  /**
   * Retired: trainers are free until converted, so there is no signup deadline
   * to advertise. Always closed, which makes older builds hide their banner.
   */
  getFoundingGrantOffer(): FoundingGrantOffer {
    return { isOpen: false, months: 0 };
  }

  // ── IAP validation (RevenueCat) ──────────────────────────────

  async validateIapPurchase(
    userId: number,
    input: IapValidationInput,
  ): Promise<IapValidationResult> {
    const state = await this.requireBillingState(userId);

    if (!this.config.hasRevenueCatApiKey()) {
      throw new BillingError("CONFIG_MISSING", "Missing REVENUECAT_SECRET_API_KEY");
    }

    // RevenueCat's subscriber API is the only authority here. `input` comes from the
    // app and is used to label the record, never as evidence of a purchase — in
    // particular `input.expiresAt` is deliberately not forwarded as
    // `fallbackExpiresAt`, since that value alone can activate an entitlement.
    //
    // `input.originalTransactionId` is not forwarded either: the real one is read
    // from the subscriber payload, so accepting the client's would only let any
    // caller write an arbitrary string into appleOriginalTransactionId.
    const subscriberData = await this.revenueCatGw.fetchSubscriber(String(userId));
    this.requireRevenueCatRecord(subscriberData, userId, "purchase verification");
    const snapshot = domain.resolveRevenueCatSnapshot(subscriberData, {
      entitlementId: this.config.getRevenueCatEntitlementId(),
      platform: input.platform,
      fallbackProductId: input.productId,
      clock: this.clock,
    });

    const verifiedAt = this.clock.now();
    const updated = domain.applyRevenueCatSnapshot(state, snapshot, {
      platform: input.platform,
      purchaseToken: input.purchaseToken,
      verifiedAt,
    });

    await this.billingRepo.save(updated);

    const txRecords = domain.extractTransactionsFromRevenueCat(subscriberData, state.trainerId);
    for (const tx of txRecords) {
      await this.txRepo.findOrCreate(tx);
    }

    return {
      entitlement: domain.resolveEntitlement(updated, {
        isRevenueCatOnly: this.config.isRevenueCatOnlyMode(),
        clock: this.clock,
      }),
      provider: updated.billingProvider,
      iapProductId: updated.iapProductId,
      iapExpiresAt: updated.iapExpiresAt,
      iapLastVerifiedAt: verifiedAt,
    };
  }

  // ── Free access until converted ──────────────────────────────

  /**
   * Gives the trainer free, open-ended access: a RevenueCat promotional
   * entitlement with no store purchase and no auto-charge, lasting until
   * `endFreeAccess` cuts it short. Safe to call more than once.
   *
   * Skips a trainer with a paid or store-trial subscription, and one who is
   * already open-ended. A promotional grant with a real end date (the old
   * 3-month grant) is extended.
   */
  async grantFreeAccess(userId: number): Promise<boolean> {
    if (!this.config.hasRevenueCatApiKey()) {
      throw new BillingError("CONFIG_MISSING", "Missing REVENUECAT_SECRET_API_KEY");
    }

    const state = await this.requireBillingState(userId);
    const entitlement = domain.resolveEntitlement(state, {
      isRevenueCatOnly: this.config.isRevenueCatOnlyMode(),
      clock: this.clock,
    });

    if (entitlement.isActive && (!entitlement.isPromotional || entitlement.isOpenEnded)) {
      return false;
    }

    const grantedUntil = domain.OPEN_ENDED_GRANT_UNTIL;

    // Written locally FIRST, and awaited by the caller: gating reads this row, so
    // the trainer has to be entitled by the time createTrainer answers. The app
    // posts packages and working hours the instant it gets that response, and
    // those go through the `subscription` middleware. The confirming webhook may
    // also be delayed, dropped, or not configured at all.
    await this.billingRepo.save(domain.applyPromotionalGrant(state, grantedUntil));

    // RevenueCat owns entitlement restore across devices, but it must not sit on
    // the signup path: waiting for this round trip is what used to leave a new
    // trainer unentitled long enough for their packages to be rejected. The call
    // is idempotent, so the next grant attempt re-sends it for free.
    void this.revenueCatGw
      .grantPromotionalEntitlement(
        String(userId),
        this.config.getRevenueCatEntitlementId(),
        grantedUntil.getTime(),
      )
      .catch((error) => {
        console.error("RevenueCat promotional grant push failed", { userId }, error);
      });

    return true;
  }

  /**
   * Ends a trainer's free access — the admin's "converted" step. Access stays
   * until `noticeDays` from now (0 = immediately); after that the trainer meets
   * the paywall like any unsubscribed trainer.
   *
   * RevenueCat is updated first and awaited: its subscriber record is what
   * webhooks and Restore Purchases sync from, so a local-only change would be
   * undone by the next sync. All promotional grants are revoked (a new one does
   * not shorten an existing one), then the notice period is granted afresh.
   */
  async endFreeAccess(userId: number, noticeDays: number): Promise<Entitlement> {
    const state = await this.requireBillingState(userId);
    const opts = { isRevenueCatOnly: this.config.isRevenueCatOnlyMode(), clock: this.clock };
    const entitlement = domain.resolveEntitlement(state, opts);

    if (!entitlement.isActive || !entitlement.isPromotional) {
      throw new BillingError(
        "NO_FREE_ACCESS",
        "This trainer has no running free access to end.",
      );
    }

    if (!this.config.hasRevenueCatApiKey()) {
      throw new BillingError("CONFIG_MISSING", "Missing REVENUECAT_SECRET_API_KEY");
    }

    const endsAt = new Date(this.clock.nowMs() + noticeDays * 24 * 60 * 60 * 1000);
    const entitlementId = this.config.getRevenueCatEntitlementId();

    await this.revenueCatGw.revokePromotionalEntitlements(String(userId), entitlementId);
    if (noticeDays > 0) {
      await this.revenueCatGw.grantPromotionalEntitlement(
        String(userId),
        entitlementId,
        endsAt.getTime(),
      );
    }

    const updated = domain.applyPromotionalGrant(state, endsAt);
    await this.billingRepo.save(updated);
    return domain.resolveEntitlement(updated, opts);
  }

  // ── Stripe mobile subscription ───────────────────────────────

  async createStripeSubscription(
    userId: number,
    email: string,
    name: string,
    plan?: BillingPlanId,
  ): Promise<StripeSubscriptionSession> {
    this.requireStripeEnabled();
    const state = await this.requireBillingState(userId);

    let priceId: string | undefined;
    if (plan) {
      priceId = await this.stripeGw.resolvePriceId(getBillingPlan(plan));
    } else {
      priceId = this.config.getDefaultPriceId();
    }

    if (!priceId) {
      throw new BillingError(
        "NO_PRICE",
        "No plan provided and no default STRIPE_SUBSCRIPTION_PRICE_ID / STRIPE_PRICE_ID configured",
      );
    }

    if (!state.stripeCustomerId) {
      const customer = await this.stripeGw.createCustomer(email, name, {
        userId: String(userId),
        trainerId: String(state.trainerId),
      });
      state.stripeCustomerId = customer.id;
      await this.billingRepo.save(state);
    }

    const session = await this.stripeGw.createSubscription({
      customerId: state.stripeCustomerId,
      priceId,
      trialDays: this.config.getStripeTrialDays(),
      metadata: { trainerId: String(state.trainerId), userId: String(userId) },
    });

    if (!session.paymentIntentClientSecret && !session.setupIntentClientSecret) {
      throw new BillingError(
        "NO_CLIENT_SECRET",
        "Stripe did not return a payment or setup intent client secret",
      );
    }

    return session;
  }

  // ── Stripe web checkout ──────────────────────────────────────

  async createCheckoutSession(opts: {
    plan?: string;
    lookupKey?: string;
    priceId?: string;
  }): Promise<StripeCheckoutSession> {
    this.requireStripeEnabled();

    let priceId: string | undefined;
    if (opts.plan) {
      priceId = await this.stripeGw.resolvePriceId(getBillingPlan(opts.plan as BillingPlanId));
    } else if (opts.priceId) {
      priceId = opts.priceId;
    } else if (opts.lookupKey) {
      priceId = await this.stripeGw.lookupPriceByKey(opts.lookupKey);
    }

    if (!priceId) {
      priceId = this.config.getDefaultPriceId();
    }

    if (!priceId) {
      throw new BillingError("NO_PRICE", "No Stripe price id configured or provided");
    }

    return this.stripeGw.createCheckoutSession({
      priceId,
      successUrl: this.config.getStripeSuccessUrl(),
      cancelUrl: this.config.getStripeCancelUrl(),
    });
  }

  // ── Stripe portal ────────────────────────────────────────────

  // `customerId` was previously trusted straight from the request body with
  // no check that it belonged to the caller: any authenticated (or, before
  // the route fix, unauthenticated) request naming a real Stripe customer id
  // got a live portal session for that customer's invoices, payment method
  // and subscription. `userId` is now required and the resolved customer is
  // verified to belong to that user's own trainer record before Stripe is
  // ever called - a direct customerId is checked immediately; one derived
  // from sessionId is checked right after Stripe resolves it.
  async createPortalSession(opts: {
    userId: number;
    customerId?: string;
    sessionId?: string;
  }): Promise<StripePortalSession> {
    const assertOwnedByCaller = async (customerId: string): Promise<void> => {
      const owner = await this.billingRepo.findByStripeCustomerId(customerId);
      if (!owner || owner.userId !== opts.userId) {
        throw new BillingError("FORBIDDEN", "This billing customer does not belong to you");
      }
    };

    let customerId = opts.customerId;
    if (customerId) {
      await assertOwnedByCaller(customerId);
    }

    this.requireStripeEnabled();

    if (!customerId && opts.sessionId) {
      const session = await this.stripeGw.retrieveCheckoutSession(opts.sessionId);
      customerId = session.customerId ?? undefined;
      if (customerId) {
        await assertOwnedByCaller(customerId);
      }
    }

    if (!customerId) {
      throw new BillingError("INVALID_PAYLOAD", "A customer id or checkout session id is required");
    }

    return this.stripeGw.createPortalSession({
      customerId,
      returnUrl: this.config.getStripePortalReturnUrl(),
    });
  }

  // ── Stripe webhook ───────────────────────────────────────────

  async handleStripeWebhook(
    rawBody: Buffer,
    signature: string,
  ): Promise<{ received: boolean; ignored?: boolean; reason?: string }> {
    if (!this.config.isStripeEnabled()) {
      return { received: true, ignored: true, reason: "stripe_runtime_disabled" };
    }

    const secret = this.config.getStripeWebhookSecret();
    if (!secret) {
      throw new BillingError("CONFIG_MISSING", "Missing STRIPE_WEBHOOK_SECRET");
    }

    const event = this.stripeGw.verifyWebhookSignature(rawBody, signature, secret);

    const subId = event.data.subscriptionId
      ?? event.data.invoiceSubscriptionId
      ?? event.data.checkoutSubscriptionId;

    if (!subId) return { received: true };

    const raw = await this.stripeGw.retrieveSubscription(subId);
    const state = await this.billingRepo.findByStripeCustomerId(raw.customerId);
    if (!state) return { received: true };

    const updated = domain.applyStripeSubscription(state, {
      id: raw.id,
      status: raw.status,
      trialEnd: raw.trialEnd,
      currentPeriodEnd: raw.currentPeriodEnd,
    });

    await this.billingRepo.save(updated);
    return { received: true };
  }

  // ── RevenueCat webhook ───────────────────────────────────────

  async handleRevenueCatWebhook(
    authHeader: string | undefined,
    payload: { event?: unknown },
  ): Promise<{ received: boolean; duplicate?: boolean }> {
    if (!this.revenueCatGw.isWebhookAuthorized(authHeader)) {
      throw new BillingError("UNAUTHORIZED", "Unauthorized RevenueCat webhook");
    }

    const rawEvent = payload?.event;
    if (!rawEvent || typeof rawEvent !== "object") {
      throw new BillingError("INVALID_PAYLOAD", "Invalid RevenueCat webhook payload");
    }

    // RevenueCat sends snake_case on the wire — normalize before anything reads
    // a field, or every multi-word field silently resolves to undefined.
    const event = domain.normalizeRevenueCatEvent(rawEvent as Record<string, unknown>);

    const eventId = event.id;
    if (!eventId) {
      throw new BillingError("INVALID_PAYLOAD", "RevenueCat webhook event id is required");
    }

    const existing = await this.webhookRepo.findBySourceAndEventId("revenuecat", eventId);
    if (existing?.processedAt) {
      return { received: true, duplicate: true };
    }

    if (!existing) {
      await this.webhookRepo.create({
        source: "revenuecat",
        eventId,
        eventType: event.type,
        appUserId: event.appUserId,
        eventTimestampMs: event.eventTimestampMs,
        // Store the untouched payload — normalization is for reading, not for
        // deciding what gets kept for debugging.
        payload: rawEvent as Record<string, unknown>,
      });
    }

    if (event.type.toUpperCase() === "TRANSFER") {
      await this.handleTransfer(event);
    } else {
      await this.syncFromRevenueCatEvent(event);
    }

    await this.webhookRepo.markProcessed("revenuecat", eventId);
    return { received: true };
  }

  // ── Transactions ─────────────────────────────────────────────

  async getTransactions(userId: number): Promise<TransactionRecord[]> {
    const state = await this.requireBillingState(userId);
    return this.txRepo.findAllByTrainerId(state.trainerId);
  }

  // ── Private helpers ──────────────────────────────────────────

  private async requireBillingState(userId: number): Promise<BillingState> {
    const state = await this.billingRepo.findByUserId(userId);
    if (!state) throw new BillingError("NOT_TRAINER", "You are not a trainer");
    return state;
  }

  /**
   * RevenueCat keeps a customer's history, so a customer it has just sent a
   * webhook about, or one the app's SDK reports as entitled (the only time the
   * app asks for verification), never comes back with no entitlements and no
   * subscriptions. An empty record means this server's secret key belongs to
   * another RevenueCat project: on 2026-12-03 production held the dev project's
   * key. Resolving from it falls back to the event's own data and downgraded a
   * trainer entitled until 2099, so refuse loudly instead. For a webhook the
   * rejection also leaves the event unprocessed, so RevenueCat retries it.
   */
  private requireRevenueCatRecord(
    data: RevenueCatSubscriberData,
    userId: number,
    context: string,
  ): void {
    const isEmpty =
      Object.keys(data.entitlements).length === 0 && Object.keys(data.subscriptions).length === 0;
    if (!isEmpty) return;

    const message =
      `RevenueCat returned no entitlements and no subscriptions for app user ${userId} (${context}). `
      + "Check that REVENUECAT_SECRET_API_KEY belongs to the same RevenueCat project as the app and its webhooks.";
    console.error(`[BILLING] ${message}`);
    throw new BillingError("REVENUECAT_NO_RECORD", message);
  }

  private requireStripeEnabled(): void {
    if (!this.config.isStripeEnabled()) {
      throw new BillingError(
        "STRIPE_DISABLED",
        "Stripe billing runtime is disabled for the current release mode.",
      );
    }
  }

  private async syncFromRevenueCatEvent(event: RevenueCatWebhookEvent): Promise<void> {
    const userId = Number(event.appUserId);
    if (!Number.isInteger(userId) || userId <= 0) return;

    const state = await this.billingRepo.findByUserId(userId);
    if (!state) return;
    if (domain.isStaleEvent(state, event.eventTimestampMs)) return;

    const data = await this.revenueCatGw.fetchSubscriber(String(userId));
    this.requireRevenueCatRecord(data, userId, `webhook ${event.type}`);
    const platform = domain.mapStoreToPlatform(event.store);
    const snapshot = domain.resolveRevenueCatSnapshot(data, {
      entitlementId: this.config.getRevenueCatEntitlementId(),
      platform,
      fallbackProductId: String(event.productId || "").trim() || undefined,
      fallbackExpiresAt: event.expirationAtMs ? new Date(event.expirationAtMs) : undefined,
      fallbackStore: event.store,
      fallbackOriginalTransactionId: String(event.originalTransactionId || "").trim() || undefined,
      clock: this.clock,
    });

    const updated = domain.applyRevenueCatSnapshot(state, snapshot, {
      platform,
      purchaseToken: platform === "android"
        ? String(event.transactionId || "").trim() || undefined
        : undefined,
      verifiedAt: typeof event.eventTimestampMs === "number"
        ? new Date(event.eventTimestampMs)
        : this.clock.now(),
    });

    await this.billingRepo.save(updated);

    const eventType = String(event.type).toUpperCase();
    // Only real, priced purchases become transaction records. RevenueCat sends
    // price and currency on these events; without them the row would have to
    // invent an amount, and a wrong number in a payment history is worse than
    // a missing row.
    const hasPrice = typeof event.price === "number" && Boolean(event.currency);
    if (
      (eventType === "INITIAL_PURCHASE" || eventType === "RENEWAL")
      && event.transactionId
      && hasPrice
    ) {
      const providerName = platform === "ios" ? "apple" : platform === "android" ? "google" : "none";
      await this.txRepo.findOrCreate({
        trainerId: state.trainerId,
        amount: event.price as number,
        currency: event.currency as string,
        status: "paid",
        provider: providerName,
        transactionId: event.transactionId,
        productId: event.productId || "unknown",
        paidAt: event.eventTimestampMs ? new Date(event.eventTimestampMs) : this.clock.now(),
      });
    }
  }

  private async handleTransfer(event: RevenueCatWebhookEvent): Promise<void> {
    const ts = event.eventTimestampMs;

    for (const uid of event.transferredFrom ?? []) {
      const numId = Number(uid);
      if (!Number.isInteger(numId) || numId <= 0) continue;
      const state = await this.billingRepo.findByUserId(numId);
      if (!state || domain.isStaleEvent(state, ts)) continue;
      await this.billingRepo.save(
        domain.revokeEntitlement(state, ts ? new Date(ts) : this.clock.now()),
      );
    }

    for (const uid of event.transferredTo ?? []) {
      const numId = Number(uid);
      if (!Number.isInteger(numId) || numId <= 0) continue;
      const state = await this.billingRepo.findByUserId(numId);
      if (!state || domain.isStaleEvent(state, ts)) continue;
      const data = await this.revenueCatGw.fetchSubscriber(String(numId));
      const snapshot = domain.resolveRevenueCatSnapshot(data, {
        entitlementId: this.config.getRevenueCatEntitlementId(),
        clock: this.clock,
      });
      const updated = domain.applyRevenueCatSnapshot(state, snapshot, {
        verifiedAt: ts ? new Date(ts) : this.clock.now(),
      });
      await this.billingRepo.save(updated);
    }
  }
}
