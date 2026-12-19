import AsyncStorage from "@react-native-async-storage/async-storage";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressHighlight } from "@/components/ui/press-highlight";
import { resolveAccountApiBaseUrl } from "@/lmp-account/api";

const DISMISSED_KEY = "lmp.announcements.dismissed.v1";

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

function dismissedKey(item: Announcement): string {
  return item.id + ":" + item.updated;
}

function parseAnnouncements(raw: unknown): Announcement[] {
  if (!Array.isArray(raw)) return [];
  const result: Announcement[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const item = value as Partial<Announcement>;
    if (
      typeof item.id !== "string" ||
      typeof item.title !== "string" ||
      typeof item.body !== "string" ||
      typeof item.updated !== "number" ||
      (item.level !== "info" && item.level !== "warning" && item.level !== "important")
    )
      continue;
    result.push({
      id: item.id,
      title: item.title,
      body: item.body,
      level: item.level,
      pinned: typeof item.pinned === "number" ? item.pinned : 0,
      created: typeof item.created === "number" ? item.created : item.updated,
      updated: item.updated,
    });
  }
  return result;
}

/** Public announcement board shown on every client (web, Windows, Android). */
export function LmpAnnouncementBanner() {
  const insets = useSafeAreaInsets();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState(0);
  const hydrated = useRef(false);

  const load = useCallback(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(resolveAccountApiBaseUrl() + "announcements", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as { announcements?: unknown };
      if (Array.isArray(data.announcements)) {
        setAnnouncements(parseAnnouncements(data.announcements));
      }
    } catch {
      // Network failures must never block the app.
    } finally {
      clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(DISMISSED_KEY)
      .then((raw) => {
        if (cancelled || !raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const stored = parsed.filter((value): value is string => typeof value === "string");
          setDismissed((previous) => new Set([...stored, ...previous]));
        }
        return null;
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) hydrated.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    void AsyncStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed].slice(-100))).catch(
      () => {},
    );
  }, [dismissed]);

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

  const visible = announcements.filter((item) => !dismissed.has(dismissedKey(item)));
  const visibleCount = visible.length;
  const current = visibleCount > 0 ? visible[Math.min(index, visibleCount - 1)] : null;
  const dismiss = useCallback(() => {
    if (!current) return;
    setDismissed((previous) => new Set(previous).add(dismissedKey(current)));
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
    <View style={[styles.host, { top: insets.top + 10 }]} pointerEvents="box-none">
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
