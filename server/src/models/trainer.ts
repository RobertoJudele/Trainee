import {
  TrainerProfileAttributes,
  TrainerProfileCreationAttributes,
} from "../types/trainer";
import {
  Table,
  Column,
  Model,
  DataType,
  ForeignKey,
  BelongsTo,
  HasMany,
  BelongsToMany,
  Default,
  AllowNull,
  Validate,
  CreatedAt,
  UpdatedAt,
  Scopes,
} from "sequelize-typescript";
import { User } from "./user";
import { RATING_PRIOR } from "../utils/rating";
import { TrainerSpecialization } from "./trainerSpecialization";
import type { Specialization } from "./specialization";
import { TrainerImage } from "./trainerImage";
import { TrainerTransformation } from "./trainerTransformation";
import { TrainerPackage } from "./trainerPackage";
import { Review } from "./review";
import { activeSubscriptionWhere } from "../services/billing/activeSubscriptionScope";
import { mockVisibilityWhere } from "../utils/mockTrainer";
import { Op } from "sequelize";

@Scopes(() => ({
  // Only trainers whose subscription is active per resolveEntitlement.
  // Function scope → evaluated per query, so `now` is always fresh.
  active: () => ({ where: activeSubscriptionWhere() }),
  // Hides other accounts' mock trainers (see utils/mockTrainer.ts). Nested
  // under Op.and so it never collides with a caller's own Op.or (text search).
  visibleTo: (viewerUserId: number | null) => ({
    where: { [Op.and]: [mockVisibilityWhere(viewerUserId)] },
  }),
}))
@Table({
  tableName: "trainer_profiles",
  timestamps: true,
})
export class Trainer extends Model<
  TrainerProfileAttributes,
  TrainerProfileCreationAttributes
> {
  /**
   * The only way to scope a list of trainers shown to someone: an active
   * subscription, and no other account's mock. `viewerUserId` is the logged-in
   * viewer, or null for anonymous callers and public web pages.
   * noUnscopedTrainerListing.test.ts keeps a bare scope("active") from coming back.
   */
  static listedFor(viewerUserId: number | null) {
    return Trainer.scope(["active", { method: ["visibleTo", viewerUserId] }]);
  }

  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id!: number;

  @AllowNull(true)
  @Default(DataType.UUIDV4)
  @Column({ type: DataType.UUID, field: "public_id", unique: true })
  publicId?: string;

  /**
   * Readable identifier for the public web page: /t/andrei-popescu.
   *
   * publicId is a UUID — fine inside an API path, unusable as the link a trainer
   * puts in their Instagram bio. Assigned once at creation and never regenerated:
   * a link already printed on a poster must not rot because someone fixed a typo
   * in their surname.
   */
  @AllowNull(true)
  @Column({ type: DataType.STRING(60), field: "slug", unique: true })
  slug?: string;

  @ForeignKey(() => User)
  @AllowNull(false)
  @Column({ type: DataType.INTEGER, field: "user_id" })
  userId!: number;

  // TEXT, not STRING: STRING is VARCHAR(255) and the API allows 1000 characters
  // (updateTrainerValidation). Existing databases: migrations/012.
  @Column(DataType.TEXT)
  bio?: string;

  @Validate({ min: 0, max: 50 })
  @Column({ type: DataType.INTEGER, field: "experience_years" })
  experienceYears?: number;

  @Validate({ min: 0, max: 999.99 })
  @Column({ type: DataType.DECIMAL(5, 2), field: "hourly_rate" })
  hourlyRate?: number;

  @Validate({ min: 0, max: 999.99 })
  @Column({ type: DataType.DECIMAL(5, 2), field: "session_rate" })
  sessionRate?: number;

  @Validate({ len: [2, 100] })
  @Column({ type: DataType.STRING(100), field: "location_city" })
  locationCity?: string;

  @Validate({ len: [2, 50] })
  @Column({ type: DataType.STRING(50), field: "location_state" })
  locationState?: string;

  @Validate({ len: [2, 50] })
  @Column({ type: DataType.STRING(50), field: "location_country" })
  locationCountry?: string;

  @Column({ type: DataType.DECIMAL(10, 8) })
  latitude?: number;

  @Column({ type: DataType.DECIMAL(11, 8) })
  longitude?: number;

  @Column({ type: DataType.STRING(255), field: "instagram_url" })
  instagramUrl?: string;

  @Column({ type: DataType.STRING(255), field: "facebook_url" })
  facebookUrl?: string;

  @Column({ type: DataType.STRING(255), field: "whatsapp_url" })
  whatsappUrl?: string;

  // The trainer's name as the contact button needs it in Romanian, in the
  // dative: "lui Andrei", "Elenei". Typed in by hand at onboarding, because a
  // grammar rule gets names like Alex or Ilie wrong. Empty means the app falls
  // back to a button without a name.
  @Column({ type: DataType.STRING(60), field: "contact_name_dative" })
  contactNameDative?: string;

  // Shown as a "Prima ședință gratis" badge on the search card and next to the
  // price on the profile. A plain on/off: no duration or conditions.
  @AllowNull(false)
  @Default(false)
  @Column({ type: DataType.BOOLEAN, field: "free_first_session" })
  freeFirstSession!: boolean;

  // A profile Robi builds to show a recruit how they'd look on the map. Set at
  // creation from the account's email domain (MOCK_TRAINER_EMAIL_DOMAINS) and
  // visible only to that account: every listing goes through listedFor().
  @AllowNull(false)
  @Default(false)
  @Column({ type: DataType.BOOLEAN, field: "is_mock" })
  isMock!: boolean;

  @Column({ type: DataType.GEOMETRY("POINT", 4326), field: "location" })
  location?: {
    type: "Point";
    coordinates: [number, number];
  };

  @Default(false)
  @Column({ type: DataType.BOOLEAN, field: "is_featured" })
  isFeatured!: boolean;

  @Default(true)
  @Column({ type: DataType.BOOLEAN, field: "is_available" })
  isAvailable!: boolean;

  @Default(0)
  @Column({ type: DataType.INTEGER, field: "profile_views" })
  profileViews!: number;

  @Default(0.0)
  @Column({ type: DataType.DECIMAL(3, 2), field: "total_rating" })
  totalRating!: number;

  @Default(0)
  @Column({ type: DataType.INTEGER, field: "review_count" })
  reviewCount!: number;

  // Shrunk rating used for search ordering — see Review.updateTrainerRating.
  // totalRating stays the honest displayed mean; this is what ranks.
  // Defaults to the prior, not 0: an unreviewed trainer is an unknown, not a bad
  // one. Starting at 0 would make a single 1-star review a promotion.
  @Default(RATING_PRIOR)
  @Column({ type: DataType.DECIMAL(4, 3), field: "ranking_score" })
  rankingScore!: number;

  @Column({type: DataType.DATE, field:"trial_Ends_At"})
  trialEndsAt!: Date

  @Default('trial')
  @Column({type: DataType.ENUM('trial', 'active', 'past_due', 'canceled'), field:"subscription_status"})
  subscriptionStatus!: string

  @Column({type: DataType.STRING(100),field:"stripe_customer_id"})
  stripeCustomerId!: string

  @Column({type: DataType.STRING(100),field:"stripe_subscription_id"})
  stripeSubscriptionId!: string

  @Default("none")
  @Column({ type: DataType.ENUM("none", "stripe", "apple", "google"), field: "billing_provider" })
  billingProvider!: string

  @Column({ type: DataType.STRING(255), field: "apple_original_transaction_id" })
  appleOriginalTransactionId?: string

  @Column({ type: DataType.STRING(255), field: "google_purchase_token" })
  googlePurchaseToken?: string

  @Column({ type: DataType.STRING(120), field: "iap_product_id" })
  iapProductId?: string

  @Column({ type: DataType.DATE, field: "iap_expires_at" })
  iapExpiresAt?: Date

  @Column({ type: DataType.DATE, field: "iap_last_verified_at" })
  iapLastVerifiedAt?: Date

  @Column({type: DataType.DATE, field: "current_period_ends_at"})
  currentPeriodEndsAt?: Date

  /**
   * When the "contacted by 5 people" conversion alert was emailed. Set once, so
   * each trainer triggers the alert at most once; see trainerContactAlerts.ts.
   */
  @AllowNull(true)
  @Column({ type: DataType.DATE, field: "contact_alert_sent_at" })
  contactAlertSentAt?: Date | null

  @CreatedAt
  @Column({ field: "created_at" })
  createdAt!: Date;

  @UpdatedAt
  @Column({ field: "updated_at" })
  updatedAt!: Date;

  @BelongsTo(() => User) user!: User;

  @HasMany(() => TrainerImage) images!: TrainerImage[];

  @HasMany(() => TrainerTransformation) transformations!: TrainerTransformation[];

  @HasMany(() => TrainerPackage) packages!: TrainerPackage[];

  @BelongsToMany(
    () => {
      const { Specialization } = require("./specialization");
      return Specialization;
    },
    () => {
      const { TrainerSpecialization } = require("./trainerSpecialization");
      return TrainerSpecialization;
    },
    "trainer_id"
  ) // Explicitly specify foreign key
  specializations!: Specialization[];

  @HasMany(() => Review, { onDelete: "CASCADE", hooks: true })
  reviews!: Review[];

  @HasMany(() => TrainerSpecialization)
  trainerSpecializations!: TrainerSpecialization[];

  async incrementViews(): Promise<void> {
    this.profileViews += 1;
    await this.save();
  }

  get averageRating(): number {
    return this.reviewCount > 0 ? Number(this.totalRating) : 0;
  }

  get isComplete(): boolean {
    return !!(
      this.bio &&
      this.experienceYears !== null &&
      this.sessionRate &&
      this.locationCity &&
      this.locationState
    );
  }
}
