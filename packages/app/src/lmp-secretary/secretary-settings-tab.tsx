import Pin from "lucide-react-native/icons/pin";
import Plus from "lucide-react-native/icons/plus";
import Trash from "lucide-react-native/icons/trash";
import Volume2 from "lucide-react-native/icons/volume-2";
import VolumeX from "lucide-react-native/icons/volume-x";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { LocalSpeechModels } from "@/screens/settings/voice/use-local-speech-models";
import { SecretaryLocalSpeechCard } from "./secretary-local-speech-card";
import { SecretaryModelPicker } from "./secretary-model-picker";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";
import type {
  SecretaryConfigView,
  SecretaryMemoryCategory,
  SecretaryMemoryItem,
  SecretaryPetSize,
  SecretaryProfile,
  SecretaryProviderOption,
  SecretarySttMode,
} from "./types";

const MEMORY_CATEGORIES: readonly { id: SecretaryMemoryCategory; label: string }[] = [
  { id: "preference", label: "偏好" },
  { id: "project", label: "项目" },
  { id: "decision", label: "决策" },
  { id: "habit", label: "习惯" },
  { id: "fact", label: "事实" },
];

const PET_SIZES: readonly { id: SecretaryPetSize; label: string }[] = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
];

export interface SecretarySettingsTabProps {
  serverId: string | null;
  activeProvider: string;
  config: SecretaryConfigView;
  profile: SecretaryProfile;
  memories: SecretaryMemoryItem[];
  availableProviders: SecretaryProviderOption[];
  cloudSttReady: boolean;
  cloudSttLabel: string | null;
  isLocalDictationReady: boolean;
  localModels: LocalSpeechModels;
  onSaveConfig: (patch: {
    provider?: string;
    routeTarget?: string;
    model?: string;
    sttMode?: SecretarySttMode;
    sttBaseUrl?: string;
    sttApiKey?: string;
    sttModel?: string;
    ttsEnabled?: boolean;
    petVisible?: boolean;
    petSize?: SecretaryPetSize;
  }) => Promise<{ ok: boolean; message: string }>;
  onSaveProfile: (patch: {
    userName?: string;
    personaStyle?: string;
    preferredCodingCli?: string;
    preferredReviewCli?: string;
    projectAliases?: Record<string, string>;
    notes?: string;
  }) => Promise<{ ok: boolean }>;
  onUpsertMemory: (input: {
    id?: string;
    category?: SecretaryMemoryCategory;
    projectTag?: string;
    content: string;
    pinned?: boolean;
  }) => Promise<{ ok: boolean }>;
  onDeleteMemory: (id: string) => Promise<{ ok: boolean }>;
  onResetSession: () => Promise<{ ok: boolean; message: string }>;
  onOpenHubSurface: (surfaceId: "engines" | "routes") => void;
  onOpenVoiceSettings: () => void;
}

function PetSizeChip({
  sizeOption,
  active,
  onSelect,
}: {
  sizeOption: { id: SecretaryPetSize; label: string };
  active: boolean;
  onSelect: (id: SecretaryPetSize) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(sizeOption.id);
  }, [onSelect, sizeOption.id]);

  return (
    <PressHighlight
      onPress={handlePress}
      style={active ? secretaryStyles.chipActive : secretaryStyles.chip}
    >
      <Text style={active ? secretaryStyles.chipTextActive : secretaryStyles.chipText}>
        {sizeOption.label}
      </Text>
    </PressHighlight>
  );
}

function CategoryChip({
  option,
  active,
  onSelect,
}: {
  option: { id: SecretaryMemoryCategory; label: string };
  active: boolean;
  onSelect: (id: SecretaryMemoryCategory) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(option.id);
  }, [onSelect, option.id]);

  return (
    <PressHighlight
      onPress={handlePress}
      style={active ? secretaryStyles.chipActive : secretaryStyles.chip}
    >
      <Text style={active ? secretaryStyles.chipTextActive : secretaryStyles.chipText}>
        {option.label}
      </Text>
    </PressHighlight>
  );
}

function AliasRow({
  aliasKey,
  aliasTarget,
  onRemove,
}: {
  aliasKey: string;
  aliasTarget: string;
  onRemove: (key: string) => void;
}) {
  const handleRemove = useCallback(() => {
    onRemove(aliasKey);
  }, [aliasKey, onRemove]);

  return (
    <View style={secretaryStyles.rowBetween}>
      <Text style={secretaryStyles.memoryText}>
        「{aliasKey}」 → {aliasTarget}
      </Text>
      <PressHighlight onPress={handleRemove} style={secretaryStyles.iconBtn}>
        <Trash size={12} color={SECRETARY_COLORS.danger} />
      </PressHighlight>
    </View>
  );
}

function MemoryItemRow({
  memory,
  onTogglePin,
  onDelete,
}: {
  memory: SecretaryMemoryItem;
  onTogglePin: (memory: SecretaryMemoryItem) => void;
  onDelete: (id: string) => void;
}) {
  const handlePin = useCallback(() => {
    onTogglePin(memory);
  }, [memory, onTogglePin]);

  const handleDelete = useCallback(() => {
    onDelete(memory.id);
  }, [memory.id, onDelete]);

  return (
    <View style={secretaryStyles.memoryRow}>
      <View style={secretaryStyles.rowBetween}>
        <View style={secretaryStyles.rowGap}>
          <View style={secretaryStyles.memoryTag}>
            <Text style={secretaryStyles.memoryTagText}>{memory.category}</Text>
          </View>
          {memory.projectTag ? (
            <View style={secretaryStyles.memoryTag}>
              <Text style={secretaryStyles.memoryTagText}>{memory.projectTag}</Text>
            </View>
          ) : null}
        </View>

        <View style={secretaryStyles.rowGap}>
          <PressHighlight onPress={handlePin} style={secretaryStyles.iconBtn}>
            <Pin
              size={12}
              color={memory.pinned ? SECRETARY_COLORS.accent : SECRETARY_COLORS.textMuted}
            />
          </PressHighlight>
          <PressHighlight onPress={handleDelete} style={secretaryStyles.iconBtn}>
            <Trash size={12} color={SECRETARY_COLORS.danger} />
          </PressHighlight>
        </View>
      </View>

      <Text style={secretaryStyles.memoryText}>{memory.content}</Text>
    </View>
  );
}

function VoiceAndPetSection(props: {
  serverId: string | null;
  config: SecretaryConfigView;
  cloudSttReady: boolean;
  cloudSttLabel: string | null;
  isLocalDictationReady: boolean;
  localModels: LocalSpeechModels;
  onSaveConfig: SecretarySettingsTabProps["onSaveConfig"];
  onOpenVoiceSettings: () => void;
  onToast: (msg: string) => void;
}) {
  const {
    serverId,
    config,
    cloudSttReady,
    cloudSttLabel,
    isLocalDictationReady,
    localModels,
    onSaveConfig,
    onOpenVoiceSettings,
    onToast,
  } = props;

  const [sttBaseUrl, setSttBaseUrl] = useState(config.sttBaseUrl);
  const [sttModel, setSttModel] = useState(config.sttModel);
  const [sttApiKey, setSttApiKey] = useState("");
  const [apiKeyResetKey, setApiKeyResetKey] = useState(0);
  const configResetKey = `${config.sttBaseUrl}|${config.sttModel}`;

  useEffect(() => {
    setSttBaseUrl(config.sttBaseUrl);
    setSttModel(config.sttModel);
  }, [config.sttBaseUrl, config.sttModel]);

  const applyConfigPatch = useCallback(
    async (patch: Parameters<SecretarySettingsTabProps["onSaveConfig"]>[0]) => {
      const res = await onSaveConfig(patch);
      onToast(res.message || "已保存配置");
    },
    [onSaveConfig, onToast],
  );

  const handleSelectCloudStt = useCallback(() => {
    void applyConfigPatch({ sttMode: "cloud_api" });
  }, [applyConfigPatch]);

  const handleSelectLocalStt = useCallback(() => {
    void applyConfigPatch({ sttMode: "local_daemon" });
  }, [applyConfigPatch]);

  const handleToggleTts = useCallback(() => {
    void applyConfigPatch({ ttsEnabled: !config.ttsEnabled });
  }, [applyConfigPatch, config.ttsEnabled]);

  const handleSelectPetSize = useCallback(
    (petSize: SecretaryPetSize) => {
      void applyConfigPatch({ petSize });
    },
    [applyConfigPatch],
  );

  const handleSaveVoice = useCallback(() => {
    const patch: Parameters<SecretarySettingsTabProps["onSaveConfig"]>[0] = {
      sttBaseUrl: sttBaseUrl.trim(),
      sttModel: sttModel.trim(),
    };
    if (sttApiKey.trim()) {
      patch.sttApiKey = sttApiKey.trim();
    }
    setSttApiKey("");
    setApiKeyResetKey((k) => k + 1);
    void applyConfigPatch(patch);
  }, [applyConfigPatch, sttApiKey, sttBaseUrl, sttModel]);

  return (
    <View style={secretaryStyles.sectionCard}>
      <Text style={secretaryStyles.sectionTitle}>语音识别与悬浮桌宠</Text>

      <Text style={secretaryStyles.fieldLabel}>语音转文字引擎 (长按说话)</Text>
      <View style={secretaryStyles.rowWrap}>
        <PressHighlight
          onPress={handleSelectCloudStt}
          style={config.sttMode === "cloud_api" ? secretaryStyles.chipActive : secretaryStyles.chip}
        >
          <Text
            style={
              config.sttMode === "cloud_api"
                ? secretaryStyles.chipTextActive
                : secretaryStyles.chipText
            }
          >
            云端 API {cloudSttReady ? "· 已就绪" : "· 待配 Key"}
          </Text>
        </PressHighlight>

        <PressHighlight
          onPress={handleSelectLocalStt}
          style={
            config.sttMode === "local_daemon" ? secretaryStyles.chipActive : secretaryStyles.chip
          }
        >
          <Text
            style={
              config.sttMode === "local_daemon"
                ? secretaryStyles.chipTextActive
                : secretaryStyles.chipText
            }
          >
            本机离线 SenseVoice {isLocalDictationReady ? "· 已就绪" : ""}
          </Text>
        </PressHighlight>
      </View>

      {cloudSttLabel ? (
        <Text style={secretaryStyles.sectionHint}>当前云端 STT：{cloudSttLabel}</Text>
      ) : (
        <Text style={secretaryStyles.sectionHint}>
          支持硅基流动 SenseVoiceSmall 或任意 OpenAI 兼容 /audio/transcriptions 接口；若已在「API
          路由」配过硅基流动，将自动复用其 Key。
        </Text>
      )}

      <Text style={secretaryStyles.fieldLabel}>STT Base URL</Text>
      <FormTextInput
        initialValue={config.sttBaseUrl}
        resetKey={configResetKey}
        onChangeText={setSttBaseUrl}
        placeholder="https://api.siliconflow.cn/v1"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <Text style={secretaryStyles.fieldLabel}>STT 模型名称</Text>
      <FormTextInput
        initialValue={config.sttModel}
        resetKey={configResetKey}
        onChangeText={setSttModel}
        placeholder="FunAudioLLM/SenseVoiceSmall"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <Text style={secretaryStyles.fieldLabel}>
        专用 STT API Key（留空保持不变{config.hasSttApiKey ? `：${config.sttApiKeyMasked}` : ""}）
      </Text>
      <FormTextInput
        initialValue=""
        resetKey={apiKeyResetKey}
        onChangeText={setSttApiKey}
        placeholder="sk-..."
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        secureTextEntry
        style={secretaryStyles.textField}
      />

      <View style={secretaryStyles.rowBetween}>
        <PressHighlight
          onPress={handleToggleTts}
          style={config.ttsEnabled ? secretaryStyles.chipActive : secretaryStyles.chip}
        >
          <View style={secretaryStyles.rowGap}>
            {config.ttsEnabled ? (
              <Volume2 size={13} color={SECRETARY_COLORS.accentBright} />
            ) : (
              <VolumeX size={13} color={SECRETARY_COLORS.textMuted} />
            )}
            <Text
              style={config.ttsEnabled ? secretaryStyles.chipTextActive : secretaryStyles.chipText}
            >
              语音播报回复：{config.ttsEnabled ? "开" : "关"}
            </Text>
          </View>
        </PressHighlight>

        <View style={secretaryStyles.rowGap}>
          {PET_SIZES.map((sz) => (
            <PetSizeChip
              key={sz.id}
              sizeOption={sz}
              active={config.petSize === sz.id}
              onSelect={handleSelectPetSize}
            />
          ))}
        </View>
      </View>

      <PressHighlight onPress={handleSaveVoice} style={secretaryStyles.primaryBtn}>
        <Text style={secretaryStyles.primaryBtnText}>保存语音识别设置</Text>
      </PressHighlight>

      <SecretaryLocalSpeechCard
        serverId={serverId}
        localModels={localModels}
        onOpenVoiceSettings={onOpenVoiceSettings}
        onToast={onToast}
      />
    </View>
  );
}

function ProfileSection({
  profile,
  onSaveProfile,
  onToast,
}: {
  profile: SecretaryProfile;
  onSaveProfile: SecretarySettingsTabProps["onSaveProfile"];
  onToast: (msg: string) => void;
}) {
  const [userName, setUserName] = useState(profile.userName);
  const [personaStyle, setPersonaStyle] = useState(profile.personaStyle);
  const [preferredCodingCli, setPreferredCodingCli] = useState(profile.preferredCodingCli);
  const [notes, setNotes] = useState(profile.notes);
  const [aliasKey, setAliasKey] = useState("");
  const [aliasTarget, setAliasTarget] = useState("");
  const [aliasResetKey, setAliasResetKey] = useState(0);
  const profileResetKey = String(profile.updatedAt);

  useEffect(() => {
    setUserName(profile.userName);
    setPersonaStyle(profile.personaStyle);
    setPreferredCodingCli(profile.preferredCodingCli);
    setNotes(profile.notes);
  }, [profile]);

  const aliasEntries = Object.entries(profile.projectAliases);

  const handleSave = useCallback(() => {
    void (async () => {
      await onSaveProfile({
        userName: userName.trim(),
        personaStyle: personaStyle.trim(),
        preferredCodingCli: preferredCodingCli.trim(),
        notes: notes.trim(),
      });
      onToast("已保存用户画像");
    })();
  }, [notes, onSaveProfile, onToast, personaStyle, preferredCodingCli, userName]);

  const handleAddAlias = useCallback(() => {
    const k = aliasKey.trim();
    const v = aliasTarget.trim();
    if (!k || !v) return;
    setAliasKey("");
    setAliasTarget("");
    setAliasResetKey((n) => n + 1);
    void (async () => {
      await onSaveProfile({ projectAliases: { ...profile.projectAliases, [k]: v } });
      onToast(`已添加别名「${k}」→「${v}」`);
    })();
  }, [aliasKey, aliasTarget, onSaveProfile, onToast, profile.projectAliases]);

  const handleRemoveAlias = useCallback(
    (keyToRemove: string) => {
      void (async () => {
        const next = { ...profile.projectAliases };
        delete next[keyToRemove];
        await onSaveProfile({ projectAliases: next });
        onToast(`已移除别名「${keyToRemove}」`);
      })();
    },
    [onSaveProfile, onToast, profile.projectAliases],
  );

  return (
    <View style={secretaryStyles.sectionCard}>
      <Text style={secretaryStyles.sectionTitle}>用户画像与项目别名</Text>

      <Text style={secretaryStyles.fieldLabel}>大肥鱼怎么称呼你</Text>
      <FormTextInput
        initialValue={profile.userName}
        resetKey={profileResetKey}
        onChangeText={setUserName}
        placeholder="例如：老板 / 羊驼"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <Text style={secretaryStyles.fieldLabel}>沟通风格偏好</Text>
      <FormTextInput
        initialValue={profile.personaStyle}
        resetKey={profileResetKey}
        onChangeText={setPersonaStyle}
        placeholder="简洁直给、先给结论再给行动建议"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <Text style={secretaryStyles.fieldLabel}>默认主力写代码 CLI</Text>
      <FormTextInput
        initialValue={profile.preferredCodingCli}
        resetKey={profileResetKey}
        onChangeText={setPreferredCodingCli}
        placeholder="codex"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <Text style={secretaryStyles.fieldLabel}>补充备注</Text>
      <FormTextInput
        initialValue={profile.notes}
        resetKey={profileResetKey}
        onChangeText={setNotes}
        multiline
        placeholder="常用技术栈、忌讳事项等"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textArea}
      />

      <PressHighlight onPress={handleSave} style={secretaryStyles.primaryBtn}>
        <Text style={secretaryStyles.primaryBtnText}>保存画像</Text>
      </PressHighlight>

      <Text style={secretaryStyles.fieldLabel}>
        口语项目别名（例如「我那个项目」→「RemoteZSR」）
      </Text>
      {aliasEntries.map(([k, v]) => (
        <AliasRow key={k} aliasKey={k} aliasTarget={v} onRemove={handleRemoveAlias} />
      ))}

      <View style={secretaryStyles.rowGap}>
        <FormTextInput
          initialValue=""
          resetKey={aliasResetKey}
          onChangeText={setAliasKey}
          placeholder="口语称呼"
          placeholderTextColor={SECRETARY_COLORS.textMuted}
          style={secretaryStyles.textFieldFlex}
        />
        <FormTextInput
          initialValue=""
          resetKey={aliasResetKey}
          onChangeText={setAliasTarget}
          placeholder="项目名"
          placeholderTextColor={SECRETARY_COLORS.textMuted}
          style={secretaryStyles.textFieldFlex}
        />
        <PressHighlight onPress={handleAddAlias} style={secretaryStyles.secondaryBtn}>
          <Plus size={13} color={SECRETARY_COLORS.accentBright} />
        </PressHighlight>
      </View>
    </View>
  );
}

function MemorySection({
  memories,
  onUpsertMemory,
  onDeleteMemory,
  onToast,
}: {
  memories: SecretaryMemoryItem[];
  onUpsertMemory: SecretarySettingsTabProps["onUpsertMemory"];
  onDeleteMemory: SecretarySettingsTabProps["onDeleteMemory"];
  onToast: (msg: string) => void;
}) {
  const [category, setCategory] = useState<SecretaryMemoryCategory>("preference");
  const [projectTag, setProjectTag] = useState("");
  const [content, setContent] = useState("");
  const [memoryResetKey, setMemoryResetKey] = useState(0);

  const handleAdd = useCallback(() => {
    const clean = content.trim();
    if (!clean) return;
    const tag = projectTag.trim();
    setContent("");
    setProjectTag("");
    setMemoryResetKey((n) => n + 1);
    void (async () => {
      await onUpsertMemory({ category, projectTag: tag, content: clean, pinned: false });
      onToast("已写入长期记忆");
    })();
  }, [category, content, onToast, onUpsertMemory, projectTag]);

  const handleTogglePin = useCallback(
    (mem: SecretaryMemoryItem) => {
      void (async () => {
        await onUpsertMemory({
          id: mem.id,
          category: mem.category,
          projectTag: mem.projectTag,
          content: mem.content,
          pinned: !mem.pinned,
        });
        onToast(mem.pinned ? "已取消置顶" : "已置顶记忆");
      })();
    },
    [onToast, onUpsertMemory],
  );

  const handleDelete = useCallback(
    (id: string) => {
      void (async () => {
        await onDeleteMemory(id);
        onToast("已删除记忆");
      })();
    },
    [onDeleteMemory, onToast],
  );

  return (
    <View style={secretaryStyles.sectionCard}>
      <Text style={secretaryStyles.sectionTitle}>本地长期记忆（{memories.length}）</Text>
      <Text style={secretaryStyles.sectionHint}>
        存储于本机 ~/.paseo/secretary/memories.json，重置大肥鱼对话上下文也不会丢失。
      </Text>

      <View style={secretaryStyles.rowWrap}>
        {MEMORY_CATEGORIES.map((cat) => (
          <CategoryChip
            key={cat.id}
            option={cat}
            active={category === cat.id}
            onSelect={setCategory}
          />
        ))}
      </View>

      <FormTextInput
        initialValue=""
        resetKey={memoryResetKey}
        onChangeText={setProjectTag}
        placeholder="关联项目标签（可选，例如 RemoteZSR）"
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        style={secretaryStyles.textField}
      />

      <FormTextInput
        initialValue=""
        resetKey={memoryResetKey}
        onChangeText={setContent}
        placeholder="输入想让大肥鱼长期记住的偏好、架构决策或背景..."
        placeholderTextColor={SECRETARY_COLORS.textMuted}
        multiline
        style={secretaryStyles.textArea}
      />

      <PressHighlight onPress={handleAdd} style={secretaryStyles.primaryBtn}>
        <Plus size={13} color="#15110F" />
        <Text style={secretaryStyles.primaryBtnText}>添加记忆</Text>
      </PressHighlight>

      {memories.map((mem) => (
        <MemoryItemRow
          key={mem.id}
          memory={mem}
          onTogglePin={handleTogglePin}
          onDelete={handleDelete}
        />
      ))}
    </View>
  );
}

export function SecretarySettingsTab(props: SecretarySettingsTabProps) {
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <ScrollView
      style={secretaryStyles.tabBody}
      contentContainerStyle={secretaryStyles.scrollContent}
    >
      {toast ? (
        <View style={secretaryStyles.saveToast}>
          <Text style={secretaryStyles.saveToastText}>{toast}</Text>
        </View>
      ) : null}

      <SecretaryModelPicker
        serverId={props.serverId}
        config={props.config}
        activeProvider={props.activeProvider}
        availableProviders={props.availableProviders}
        onSaveModelChoice={props.onSaveConfig}
        onResetSession={props.onResetSession}
        onOpenHubSurface={props.onOpenHubSurface}
        onToast={showToast}
      />

      <VoiceAndPetSection
        serverId={props.serverId}
        config={props.config}
        cloudSttReady={props.cloudSttReady}
        cloudSttLabel={props.cloudSttLabel}
        isLocalDictationReady={props.isLocalDictationReady}
        localModels={props.localModels}
        onSaveConfig={props.onSaveConfig}
        onOpenVoiceSettings={props.onOpenVoiceSettings}
        onToast={showToast}
      />

      <ProfileSection
        profile={props.profile}
        onSaveProfile={props.onSaveProfile}
        onToast={showToast}
      />

      <MemorySection
        memories={props.memories}
        onUpsertMemory={props.onUpsertMemory}
        onDeleteMemory={props.onDeleteMemory}
        onToast={showToast}
      />
    </ScrollView>
  );
}
