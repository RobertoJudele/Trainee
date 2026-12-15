import React, { useCallback, useState } from "react";
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useGenerateMyCheckInCodeMutation, useGetMyScheduleQuery, useUnassignClientFromSlotMutation } from "../features/schedule/scheduleApiSlice";
import { useGetMyPacksQuery } from "../features/schedule/clientPackApiSlice";
import { useGetMyTrainersQuery, useRedeemTrainerInviteMutation } from "../features/trainer/trainerInviteApiSlice";
import {
  useGetNotificationSettingsQuery,
  useUpdateNotificationSettingsMutation,
} from "../features/notifications/notificationApiSlice";
import { registerForPushToken } from "../src/lib/pushNotifications";
import { useSelector } from "react-redux";
import { useRouter } from "expo-router";
import { selectCurrentUser } from "../features/auth/authSlice";
import { UserRole } from "../features/auth/authApiSlice";
import { theme, typography, presets } from "../src/lib/theme";
import { Ionicons } from "@expo/vector-icons";
import { FadeInUp, GradientButton, PressableScale } from "../src/components/ui";
import ProfileMenuModal, { type ProfileMenuItem } from "../src/components/ProfileMenuModal";
import ScreenHeader from "../src/components/ScreenHeader";
import { useTourTarget } from "../src/components/onboarding/TourContext";
import { useLanguage } from "../src/lib/i18n/LanguageContext";
import { formatDateTime } from "../src/lib/datetime";
import { getApiErrorMessage } from "../src/lib/errors";
import { fonts } from "../src/lib/fonts";

export default function MyScheduleScreen() {
  const { t, language } = useLanguage();
  const router = useRouter();
  const user = useSelector(selectCurrentUser);
  const { data, isLoading, isError, refetch, isFetching } = useGetMyScheduleQuery();
  const [generateCode, { isLoading: isGeneratingCode }] = useGenerateMyCheckInCodeMutation();
  const [unassignSlot] = useUnassignClientFromSlotMutation();
  const [cancellingSlotId, setCancellingSlotId] = useState<number | null>(null);
  const [generatedCode, setGeneratedCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [menuVisible, setMenuVisible] = useState(false);
  const [connectVisible, setConnectVisible] = useState(false);
  const slots = data?.data || [];
  const { data: packsResp } = useGetMyPacksQuery(undefined, { skip: user?.role !== UserRole.CLIENT });
  const myPacks = packsResp?.data ?? [];
  const [trainerCode, setTrainerCode] = useState("");
  const [redeemInvite, { isLoading: isRedeeming }] = useRedeemTrainerInviteMutation();
  const { data: myTrainersResp } = useGetMyTrainersQuery(undefined, { skip: user?.role !== UserRole.CLIENT });
  const myTrainers = myTrainersResp?.data ?? [];
  const { data: notifResp } = useGetNotificationSettingsQuery(undefined, { skip: user?.role !== UserRole.CLIENT });
  const [updateNotificationSettings, { isLoading: savingReminders }] = useUpdateNotificationSettingsMutation();
  const remindersOn = Boolean(notifResp?.data.remindersEnabled && notifResp?.data.hasToken);

  const onToggleReminders = async (value: boolean) => {
    try {
      if (value) {
        const token = await registerForPushToken();
        if (!token) {
          Alert.alert(t("error"), t("remindersPermissionDenied"));
          return;
        }
        await updateNotificationSettings({
          expoPushToken: token,
          remindersEnabled: true,
          locale: language,
        }).unwrap();
      } else {
        await updateNotificationSettings({ remindersEnabled: false }).unwrap();
      }
    } catch (error: unknown) {
      Alert.alert(t("error"), getApiErrorMessage(error, t("error")));
    }
  };

  const onRedeemCode = async () => {
    const code = trainerCode.trim();
    if (!code) return;
    try {
      const resp = await redeemInvite({ code }).unwrap();
      setTrainerCode("");
      const name = `${resp.data.firstName} ${resp.data.lastName}`.trim();
      Alert.alert(
        t("inviteConnectedTitle"),
        t("inviteConnectedMsg").replace("{trainer}", name),
        [
          { text: t("inviteLater"), style: "cancel" },
          {
            text: t("inviteLeaveReview"),
            onPress: () => router.push(`/trainers/${resp.data.trainerId}`),
          },
        ]
      );
    } catch (error: unknown) {
      Alert.alert(t("error"), getApiErrorMessage(error, t("inviteFailed")));
    }
  };

  // Onboarding tour targets.
  const codeCardTourRef = useTourTarget("client-code-card");
  const scheduleListTourRef = useTourTarget("client-schedule-list");

  const onGenerateCode = async () => {
    try {
      const resp = await generateCode().unwrap();
      setGeneratedCode({
        code: resp.data.code,
        expiresAt: resp.data.expiresAt,
      });
    } catch (error: unknown) {
      Alert.alert(t("error"), getApiErrorMessage(error, t("error")));
    }
  };

  const handleCancelBooking = useCallback((slotId: number, startsAt: string) => {
    const dateStr = formatDateTime(startsAt, language);
    Alert.alert(
      t("cancelBooking"),
      t("cancelBookingConfirm").replace("{date}", dateStr),
      [
        { text: t("keepBooking"), style: "cancel" },
        {
          text: t("cancelBooking"),
          style: "destructive",
          onPress: async () => {
            setCancellingSlotId(slotId);
            try {
              await unassignSlot({ slotId }).unwrap();
            } catch (err: unknown) {
              Alert.alert(t("error"), getApiErrorMessage(err, t("couldNotCancelBooking")));
            } finally {
              setCancellingSlotId(null);
            }
          },
        },
      ]
    );
  }, [unassignSlot]);

  const menuItems: ProfileMenuItem[] = [
    {
      key: "reminders",
      icon: "notifications-outline",
      label: t("remindersTitle"),
      onPress: () => {},
      disabled: savingReminders,
      trailing: (
        <Switch
          value={remindersOn}
          onValueChange={onToggleReminders}
          disabled={savingReminders}
          trackColor={{ true: theme.colors.primary }}
        />
      ),
    },
    {
      key: "connect",
      icon: "person-add-outline",
      label: t("inviteEnterTitle"),
      onPress: () => {
        setMenuVisible(false);
        setConnectVisible(true);
      },
    },
  ];

  const renderHeader = (withMenu: boolean) => (
    <ScreenHeader
      title={t("mySchedule")}
      onMenuPress={withMenu ? () => setMenuVisible(true) : undefined}
      menuAccessibilityLabel={t("openProfileMenu")}
    />
  );

  if (user?.role !== UserRole.CLIENT) {
    return (
      <View style={styles.screen}>
        {renderHeader(false)}
      <View style={styles.centered}>
        <FadeInUp style={styles.centeredInner}>
          <View style={styles.emptyIconWrap}>
            <Ionicons name="lock-closed-outline" size={36} color={theme.colors.primary} />
          </View>
          <Text style={styles.title}>{t("clientAccessRequired")}</Text>
          <Text style={styles.emptyText}>{t("clientAccessMessage")}</Text>
          <GradientButton
            title={t("goHome")}
            icon="home"
            onPress={() => router.replace("/")}
            style={{ marginTop: theme.spacing.md, alignSelf: "stretch" }}
          />
        </FadeInUp>
      </View>
      </View>
    );
  }

  // isLoading only: a refetch keeps the cached data, so there is no reason to replace
  // the whole screen with a spinner once something is already on it.
  if (isLoading) {
    return (
      <View style={styles.screen}>
        {renderHeader(false)}
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.screen}>
        {renderHeader(false)}
        <View style={styles.centered}>
          <FadeInUp style={styles.centeredInner}>
            <View style={[styles.emptyIconWrap, { backgroundColor: `${theme.colors.error}15` }]}>
              <Ionicons name="cloud-offline-outline" size={36} color={theme.colors.error} />
            </View>
            <Text style={styles.emptyText}>{t("couldNotLoadSchedule")}</Text>
            <GradientButton title={t("tryAgain")} icon="refresh" onPress={refetch} style={{ marginTop: theme.spacing.md }} />
          </FadeInUp>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
    {renderHeader(true)}
    <FlatList
      style={styles.container}
      contentContainerStyle={styles.content}
      data={slots}
      keyExtractor={(item) => String(item.id)}
      refreshing={isFetching}
      onRefresh={refetch}
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={
        <>
        <View ref={codeCardTourRef} collapsable={false}>
        <FadeInUp style={styles.codeCard}>
          <View style={styles.codeCardHeader}>
            <View style={styles.codeIconWrap}>
              <Ionicons name="qr-code-outline" size={22} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{t("generateClientCode")}</Text>
              <Text style={styles.text}>{t("shareCodeMessage")}</Text>
            </View>
          </View>
          <GradientButton
            title={isGeneratingCode ? t("generating") : t("generateCheckinCode")}
            icon="key-outline"
            onPress={onGenerateCode}
            loading={isGeneratingCode}
            style={{ marginTop: theme.spacing.md }}
          />
          {generatedCode && (
            <FadeInUp style={styles.codeBox}>
              <Text style={styles.codeLabel}>{t("giveCodeToTrainer")}</Text>
              <Text style={styles.codeText}>{generatedCode.code}</Text>
              <Text style={styles.codeExpiry}>{t("expires")} {formatDateTime(generatedCode.expiresAt, language)}</Text>
            </FadeInUp>
          )}
        </FadeInUp>
        </View>
        {myPacks.length > 0 && (
          <FadeInUp style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={styles.sessionIconWrap}>
                <Ionicons name="ticket-outline" size={16} color={theme.colors.primary} />
              </View>
              <Text style={styles.title}>{t("packMyPacksTitle")}</Text>
            </View>
            {myPacks.map((pack) => {
              const trainerName = pack.trainer?.user
                ? `${pack.trainer.user.firstName} ${pack.trainer.user.lastName}`
                : "";
              const remaining = pack.totalSessions - pack.usedSessions;
              return (
                <View key={pack.id} style={styles.timeRow}>
                  <Ionicons name="barbell-outline" size={15} color={theme.colors.textSecondary} />
                  <Text style={styles.text}>
                    {t("packLeftWithTrainer")
                      .replace("{count}", `${remaining}/${pack.totalSessions}`)
                      .replace("{trainer}", trainerName)}
                  </Text>
                </View>
              );
            })}
          </FadeInUp>
        )}
        </>
      }
      ListEmptyComponent={
        <FadeInUp delay={theme.motion.stagger} style={styles.emptyState}>
          <View style={styles.emptyIconWrap}>
            <Ionicons name="calendar-outline" size={36} color={theme.colors.primary} />
          </View>
          <Text style={styles.emptyText}>{t("noUpcomingSessions")}</Text>
          <Text style={styles.text}>{t("canGenerateCode")}</Text>
        </FadeInUp>
      }
      renderItem={({ item, index }) => {
        // Every slot in this list belongs to the client and is therefore
        // always "assigned" - there is no third status to branch on.
        const statusColor = theme.colors.primary;
        return (
          <FadeInUp delay={index * theme.motion.stagger}>
            <View
              ref={index === 0 ? scheduleListTourRef : undefined}
              collapsable={false}
              style={styles.card}
            >
              <View style={styles.cardHeader}>
                <View style={styles.sessionIconWrap}>
                  <Ionicons name="calendar" size={16} color={theme.colors.primary} />
                </View>
                <Text style={styles.title}>{t("sessionLabel").replace("{id}", String(item.id))}</Text>
                <View style={[styles.statusBadge, { backgroundColor: `${statusColor}18` }]}>
                  <Text style={[styles.statusText, { color: statusColor }]}>{item.status}</Text>
                </View>
              </View>
              <View style={styles.timeRow}>
                <Ionicons name="time-outline" size={15} color={theme.colors.textSecondary} />
                <Text style={styles.text}>{formatDateTime(item.startsAt, language)}</Text>
              </View>
              <View style={styles.timeRow}>
                <Ionicons name="flag-outline" size={15} color={theme.colors.textSecondary} />
                <Text style={styles.text}>{formatDateTime(item.endsAt, language)}</Text>
              </View>
              {item.status === "assigned" && (
                <PressableScale
                  style={[styles.cancelBtn, cancellingSlotId === item.id && styles.cancelBtnDisabled]}
                  onPress={() => handleCancelBooking(item.id, item.startsAt)}
                  disabled={cancellingSlotId === item.id}
                  accessibilityRole="button"
                  accessibilityLabel={t("cancelBooking")}
                >
                  <Ionicons name="close-circle-outline" size={16} color={theme.colors.error} />
                  <Text style={styles.cancelBtnText}>
                    {cancellingSlotId === item.id ? t("cancelling") : t("cancelBooking")}
                  </Text>
                </PressableScale>
              )}
            </View>
          </FadeInUp>
        );
      }}
    />
    <ProfileMenuModal
      visible={menuVisible}
      onClose={() => setMenuVisible(false)}
      items={menuItems}
      scrollable={false}
    />
    <Modal
      visible={connectVisible}
      transparent
      animationType="slide"
      onRequestClose={() => setConnectVisible(false)}
    >
      {/* A Modal is not resized by the keyboard, so without this the bottom
          sheet stayed put and the code field sat under the keyboard. Same
          setup as BottomSheet in SchedulePrimitives. */}
      <KeyboardAvoidingView
        style={styles.sheetKeyboard}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
      <Pressable style={styles.sheetOverlay} onPress={() => setConnectVisible(false)}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.cardHeader}>
            <View style={styles.sessionIconWrap}>
              <Ionicons name="person-add-outline" size={16} color={theme.colors.primary} />
            </View>
            <Text style={styles.title}>{t("inviteEnterTitle")}</Text>
            <PressableScale
              onPress={() => setConnectVisible(false)}
              style={{ marginLeft: "auto" }}
              accessibilityRole="button"
              accessibilityLabel={t("close")}
            >
              <Ionicons name="close" size={20} color={theme.colors.textSecondary} />
            </PressableScale>
          </View>
          <Text style={styles.text}>{t("inviteEnterHint")}</Text>
          <View style={styles.inviteRow}>
            <TextInput
              style={styles.inviteInput}
              value={trainerCode}
              onChangeText={setTrainerCode}
              placeholder={t("inviteCodePh")}
              placeholderTextColor={theme.colors.textSecondary}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <GradientButton
              title={isRedeeming ? t("inviteConnecting") : t("inviteConnectBtn")}
              onPress={onRedeemCode}
              loading={isRedeeming}
            />
          </View>
          {myTrainers.length > 0 && (
            <View style={styles.myTrainersWrap}>
              <Text style={styles.myTrainersLabel}>{t("inviteYourTrainers")}</Text>
              {myTrainers.map((trainer) => (
                <PressableScale
                  key={trainer.trainerId}
                  style={styles.myTrainerRow}
                  onPress={() => {
                    setConnectVisible(false);
                    router.push(`/trainers/${trainer.trainerId}`);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${trainer.firstName} ${trainer.lastName}`}
                >
                  <Ionicons name="barbell-outline" size={15} color={theme.colors.primary} />
                  <Text style={styles.myTrainerName}>
                    {trainer.firstName} {trainer.lastName}
                  </Text>
                  <Ionicons name="chevron-forward" size={15} color={theme.colors.textSecondary} />
                </PressableScale>
              ))}
            </View>
          )}
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, paddingBottom: theme.spacing.xxl },
  centered: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: theme.colors.background, padding: theme.spacing.lg },
  centeredInner: { alignItems: "center", alignSelf: "stretch", gap: theme.spacing.xs },
  emptyIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: `${theme.colors.primary}15`,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: theme.spacing.sm,
  },
  emptyState: { alignItems: "center", paddingVertical: theme.spacing.xl, gap: 2 },
  card: {
    ...presets.card,
    padding: theme.spacing.md,
    gap: 6,
    marginBottom: theme.spacing.md,
  },
  codeCard: {
    ...presets.card,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
  },
  codeCardHeader: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  codeIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: theme.colors.primary,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadows.small,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, marginBottom: 2 },
  sessionIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: `${theme.colors.primary}15`,
    alignItems: "center",
    justifyContent: "center",
  },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusBadge: {
    marginLeft: "auto",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusText: { ...typography.label, fontFamily: fonts.monoSemiBold, textTransform: 'uppercase' },
  title: { ...typography.body1, color: theme.colors.text, fontFamily: fonts.uiBold },
  text: { ...typography.body2, color: theme.colors.textSecondary },
  emptyText: { ...typography.h3, color: theme.colors.text, textAlign: "center" },
  codeBox: {
    marginTop: theme.spacing.md,
    borderRadius: theme.roundness,
    padding: theme.spacing.md,
    backgroundColor: `${theme.colors.primary}10`,
    alignItems: "center",
    gap: 4,
  },
  codeLabel: { ...typography.caption, color: theme.colors.textSecondary },
  codeText: { ...typography.price, fontSize: 34, lineHeight: 40, color: theme.colors.primary, letterSpacing: 6 },
  codeExpiry: { ...typography.caption, color: theme.colors.textSecondary },
  cancelBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: theme.spacing.sm,
    minHeight: 44,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.control,
    borderWidth: 1.5,
    borderColor: theme.colors.error,
    alignSelf: "flex-start",
  },
  cancelBtnDisabled: { opacity: 0.5 },
  cancelBtnText: { ...typography.button, fontSize: 14, color: theme.colors.error },
  sheetKeyboard: { flex: 1 },
  sheetOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: theme.radius.sheet,
    borderTopRightRadius: theme.radius.sheet,
    padding: theme.spacing.lg,
    paddingBottom: theme.spacing.xxl,
    gap: 6,
    ...theme.shadows.medium,
  },
  inviteRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, marginTop: theme.spacing.sm },
  myTrainersWrap: { marginTop: theme.spacing.sm, gap: 6 },
  myTrainersLabel: { ...typography.caption, color: theme.colors.textSecondary },
  myTrainerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  myTrainerName: { ...typography.body2, color: theme.colors.text, fontFamily: fonts.uiSemiBold, flex: 1 },
  inviteInput: {
    ...presets.input,
    flex: 1,
  },
});
