import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing } from './theme';

export function LoadingView({ text = '加载中…' }: { text?: string }) {
  return (
    <View style={styles.center} testID="loading-view">
      <ActivityIndicator color={colors.primary} />
      <Text style={styles.muted}>{text}</Text>
    </View>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.errorBanner} testID="error-banner">
      <Text style={styles.errorText}>{message}</Text>
      {onRetry ? (
        <Pressable onPress={onRetry} accessibilityRole="button" style={styles.retry}>
          <Text style={styles.retryText}>重试</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <View style={styles.center} testID="empty-state">
      <Text style={styles.emptyTitle}>{title}</Text>
      {hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

export function Notice({ text, tone = 'info' }: { text: string; tone?: 'info' | 'success' | 'warning' }) {
  const toneStyle = tone === 'success' ? styles.noticeSuccess : tone === 'warning' ? styles.noticeWarning : styles.noticeInfo;
  return (
    <View style={[styles.notice, toneStyle]} testID="notice">
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', paddingVertical: spacing.xl },
  muted: { color: colors.muted, marginTop: spacing.sm, fontSize: 13 },
  errorBanner: {
    backgroundColor: '#fdecea',
    borderRadius: radius.sm,
    padding: spacing.md,
    marginVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  errorText: { color: colors.danger, flex: 1, fontSize: 14 },
  retry: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  retryText: { color: colors.primary, fontWeight: '600' },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '600' },
  notice: { borderRadius: radius.sm, padding: spacing.md, marginVertical: spacing.sm },
  noticeInfo: { backgroundColor: colors.chipBg },
  noticeSuccess: { backgroundColor: '#e3f4e8' },
  noticeWarning: { backgroundColor: '#fff3d6' },
  noticeText: { color: colors.text, fontSize: 14 },
});
