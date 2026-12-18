import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { resolveAccountApiBaseUrl } from "@/lmp-account/api";

interface Announcement {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning" | "important";
  pinned: number;
  created: number;
  updated: number;
}

const LEVELS = {
  info: { label: "公告", color: "#4FBCF0", background: "#101A20" },
  warning: { label: "提醒", color: "#E0B356", background: "#1E1A10" },
  important: { label: "重要", color: "#E07856", background: "#1F1512" },
} as const;

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

/** Public announcement board shown on every client (web, Windows, Android). */
export function LmpAnnouncementBanner() {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch(resolveAccountApiBaseUrl() + "announcements", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { announcements?: Announcement[] };
      if (Array.isArray(data.announcements)) setAnnouncements(data.announcements);
    } catch {
      // Network failures must never block the app.
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 120000);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void load();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [load]);

  const visible = announcements.filter((item) => !dismissed.has(item.id));
  const visibleCount = visible.length;
  const current = visibleCount > 0 ? visible[Math.min(index, visibleCount - 1)] : null;
  const dismiss = useCallback(() => {
    if (!current) return;
    setDismissed((previous) => new Set(previous).add(current.id));
    setIndex(0);
  }, [current]);
  const next = useCallback(
    () => setIndex((value) => (value + 1) % Math.max(visibleCount, 1)),
    [visibleCount],
  );
  if (!current) return null;

  const palette = LEVELS[current.level] ?? LEVELS.info;
  const cardStyle = [
    styles.card,
    { borderColor: palette.color, backgroundColor: palette.background },
  ];
  const tagStyle = [styles.tag, { borderColor: palette.color }];
  const tagTextStyle = [styles.tagText, { color: palette.color }];

  return (
    <View style={styles.host} pointerEvents="box-none">
      <View style={cardStyle}>
        <View style={tagStyle}>
          <Text style={tagTextStyle}>{palette.label}</Text>
        </View>
        <View style={styles.textCol}>
          <Text style={styles.title}>{current.title}</Text>
          <Text style={styles.body} numberOfLines={3}>
            {current.body}
          </Text>
          <Text style={styles.meta}>{formatDate(current.updated)}</Text>
        </View>
        <View style={styles.actions}>
          {visible.length > 1 ? (
            <PressHighlight onPress={next} style={styles.countBtn} accessibilityLabel="下一条公告">
              <Text style={styles.countText}>
                {Math.min(index, visible.length - 1) + 1}/{visible.length}
              </Text>
            </PressHighlight>
          ) : null}
          <PressHighlight onPress={dismiss} style={styles.closeBtn} accessibilityLabel="关闭公告">
            <X size={16} color="#D7E2E8" />
          </PressHighlight>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    top: 14,
    left: 16,
    right: 16,
    zIndex: 9390,
    alignItems: "center",
  },
  card: {
    width: "100%",
    maxWidth: 660,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1.5,
    shadowColor: "#000000",
    shadowOpacity: 0.52,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 22,
  },
  tag: {
    marginTop: 2,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  tagText: {
    fontSize: 10,
    fontWeight: "700",
  },
  textCol: {
    flex: 1,
    gap: 3,
  },
  title: {
    color: "#F5F2EE",
    fontSize: 13,
    fontWeight: "700",
  },
  body: {
    color: "#C6BEB7",
    fontSize: 12,
    lineHeight: 17,
  },
  meta: {
    color: "#7C8B94",
    fontSize: 10,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  countBtn: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
  },
  countText: {
    color: "#C6D4DC",
    fontSize: 11,
    fontWeight: "700",
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    alignItems: "center",
    justifyContent: "center",
  },
});
