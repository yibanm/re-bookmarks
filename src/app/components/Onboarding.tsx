import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  AlertCircle,
  ArrowRight,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Files,
  ChevronRight,
  KeyRound,
  Library,
  LoaderCircle,
  Plug,
  Settings2,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { AIProviderConfig, AIProviderType, MovePlan, PreviewTaskProgress, Settings, TokenUsage } from "../types";
import { AI_PROVIDER_OPTIONS, AI_PROVIDER_PROFILES, protocolFor, testAIConnection } from "../services/aiProvider";
import { parseFolderPath } from "../services/bookmarks";
import { recordHabitFeedback } from "../services/habits";
import { executeMovePlans } from "../services/organizer";
import { getPreviewTask, requestClearPreviewTask, startPreviewTask } from "../services/previewTask";
import { ensureRequiredHostPermission } from "../services/hostPermissions";
import { clearPreviewPlan, getSettings } from "../services/storage";
import { useAppStore } from "../store/useAppStore";
import { Select } from "./Select";
import { AIProtocolFields } from "./AIProtocolFields";
import { AppBrand, PRODUCT_NAME } from "./AppBrand";
import { filterAvailableBookmarks, getCurrentWhitelist, type WhitelistIndex } from "../services/whitelist";
import "../../styles/quick-settings.css";

type OnboardingProps = {
  defaultView?: "popup" | "options" | "sidebar";
};

type SampleState = "idle" | "running" | "ready" | "error";

const SAMPLE_SIZE = 20;
const REVIEWED_SAMPLE_SIZE = 5;

function selectRepresentativeSample<T extends { path: string[] }>(items: T[], limit: number) {
  const sorted = [...items].sort((left, right) =>
    left.path.join("/").localeCompare(right.path.join("/"), "zh-CN")
  );
  if (sorted.length <= limit) return sorted;
  return Array.from({ length: limit }, (_, index) => sorted[Math.floor(index * sorted.length / limit)]);
}

function progressPercent(progress?: PreviewTaskProgress) {
  if (!progress) return 8;
  if (progress.totalBatches > 0) {
    return Math.max(8, Math.round((progress.completedBatches / progress.totalBatches) * 100));
  }
  if (progress.totalBookmarks > 0) {
    return Math.max(8, Math.round((progress.processedBookmarks / progress.totalBookmarks) * 100));
  }
  return 8;
}

function sameFolderPath(left: string[], right: string[]) {
  return left.join("/").toLocaleLowerCase() === right.join("/").toLocaleLowerCase();
}

function confidenceLabel(plan: MovePlan) {
  if (plan.source === "manual") return "你已修正";
  return plan.confidence >= 0.85 ? "AI 较有把握" : "建议重点确认";
}

export function Onboarding({ defaultView = "popup" }: OnboardingProps) {
  const navigate = useNavigate();
  const { bookmarks, settings, loadAll, saveSettings } = useAppStore();
  const [step, setStep] = useState(1);
  const startedSetup = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const [whitelistIndex, setWhitelistIndex] = useState<WhitelistIndex | null>(null);
  const [draft, setDraft] = useState<Settings>(settings);
  const currentProvider = useRef(draft.provider);
  currentProvider.current = draft.provider;
  const [connectionStatus, setConnectionStatus] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [sampleState, setSampleState] = useState<SampleState>("idle");
  const [samplePlans, setSamplePlans] = useState<MovePlan[]>([]);
  const [initialSamplePlans, setInitialSamplePlans] = useState<MovePlan[]>([]);
  const [samplePathDrafts, setSamplePathDrafts] = useState<Record<string, string>>({});
  const [recordedSampleCorrections, setRecordedSampleCorrections] = useState<Record<string, string>>({});
  const [sampleTokenUsage, setSampleTokenUsage] = useState<TokenUsage>();
  const [sampleProgress, setSampleProgress] = useState<PreviewTaskProgress>();
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [applyingSample, setApplyingSample] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (step !== 2) return;
    if (!startedSetup.current) {
      startedSetup.current = true;
      void loadAll();
    }
    void getCurrentWhitelist().then(({ index }) => setWhitelistIndex(index)).catch(() => setMessage("读取书签保护规则失败，请重试"));
  }, [loadAll, step]);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    if (!activeTaskId || sampleState !== "running") return;
    let alive = true;
    const poll = async () => {
      const task = await getPreviewTask();
      if (!alive || task?.id !== activeTaskId) return;
      setSampleProgress(task.progress);
      if (task.status === "completed") {
        const plans = task.movePlan ?? [];
        setInitialSamplePlans(plans);
        setSamplePlans(plans);
        setSamplePathDrafts(Object.fromEntries(
          plans.slice(0, REVIEWED_SAMPLE_SIZE).map((plan) => [plan.bookmarkId, plan.toFolderPath.join(" / ")])
        ));
        setSampleTokenUsage(task.tokenUsage);
        setSampleState("ready");
        setActiveTaskId(null);
      } else if (task.status === "failed") {
        setMessage(task.error ?? "小样本生成失败，请重试");
        setSampleState("error");
        setActiveTaskId(null);
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1200);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [activeTaskId, sampleState]);

  const availableBookmarks = useMemo(() => whitelistIndex ? filterAvailableBookmarks(bookmarks, whitelistIndex) : [], [bookmarks, whitelistIndex]);

  const providerProfile = AI_PROVIDER_PROFILES[draft.provider.type];
  const usesResponses = protocolFor(draft.provider) === "responses";
  const sample = useMemo(() => selectRepresentativeSample(availableBookmarks, SAMPLE_SIZE), [availableBookmarks]);
  const sampleSize = sample.length;
  const sampleFolderCount = new Set(samplePlans.map((plan) => plan.toFolderPath.join("/"))).size;
  const reviewedSamplePlans = samplePlans.slice(0, REVIEWED_SAMPLE_SIZE);
  const correctedSampleCount = reviewedSamplePlans.filter((plan) => {
    const initialPlan = initialSamplePlans.find((item) => item.bookmarkId === plan.bookmarkId);
    return Boolean(initialPlan && !sameFolderPath(initialPlan.toFolderPath, plan.toFolderPath));
  }).length;
  const currentSampleFolderCount = new Set(
    sample.map((bookmark) => bookmark.path.join("/") || "根目录")
  ).size;

  const updateProvider = (type: AIProviderType) => {
    const profile = AI_PROVIDER_PROFILES[type];
    const saved = draft.providerConfigs[type];
    const provider: AIProviderConfig = saved
      ? { ...saved, type }
      : {
          type,
          apiKey: "",
          model: profile.model,
          endpoint: profile.endpoint,
          temperature: profile.defaultTemperature,
          tokenParam: "auto",
          jsonMode: "auto",
          enabled: false,
        };
    setDraft((current) => ({
      ...current,
      provider,
      providerConfigs: { ...current.providerConfigs, [type]: provider },
    }));
    setConnectionStatus("idle");
    setMessage("");
  };

  const updateProviderConfig = <Key extends keyof AIProviderConfig>(key: Key, value: AIProviderConfig[Key]) => {
    setDraft((current) => {
      const provider = { ...current.provider, [key]: value, enabled: false, testedAt: undefined };
      return {
        ...current,
        provider,
        providerConfigs: { ...current.providerConfigs, [provider.type]: provider },
      };
    });
    setConnectionStatus("idle");
    setMessage("");
  };

  const updateAIDataAuthorization = (enabled: boolean) => {
    const provider = { ...draft.provider, enabled };
    const nextDraft = {
      ...draft,
      provider,
      providerConfigs: { ...draft.providerConfigs, [provider.type]: provider },
    };
    setDraft(nextDraft);
    void saveSettings(nextDraft);
  };

  const handleTestConnection = async () => {
    if (!draft.provider.apiKey.trim()) {
      setConnectionStatus("error");
      setMessage("请输入 API Key");
      return;
    }
    if (draft.provider.type === "custom") {
      if (!draft.provider.model.trim()) {
        setConnectionStatus("error");
        setMessage("请输入模型名称");
        return;
      }
      if (!/^https?:\/\/[^\s/]+/i.test(draft.provider.endpoint?.trim() ?? "")) {
        setConnectionStatus("error");
        setMessage("请输入有效的 Base URL（以 http:// 或 https:// 开头）");
        return;
      }
    }
    setConnectionStatus("testing");
    setMessage("");
    const providerToTest = draft.provider;
    try {
      await ensureRequiredHostPermission();
      if (currentProvider.current !== providerToTest) return;
      await testAIConnection(providerToTest);
      if (currentProvider.current !== providerToTest) return;
      const provider = { ...providerToTest, testedAt: Date.now() };
      const nextDraft = {
        ...draft,
        provider,
        providerConfigs: { ...draft.providerConfigs, [provider.type]: provider },
      };
      await saveSettings(nextDraft);
      setDraft(nextDraft);
      setConnectionStatus("success");
    } catch (error) {
      if (currentProvider.current !== providerToTest) return;
      setConnectionStatus("error");
      setMessage(error instanceof Error ? error.message : "连接失败，请检查 API Key");
    }
  };

  const handleGenerateSample = async () => {
    if (!sample.length) {
      setMessage("没有可用于生成小样本的书签");
      setSampleState("error");
      return;
    }
    if (!draft.provider.enabled) {
      setMessage("请先授权向 AI 服务发送分类所需数据。");
      setSampleState("error");
      return;
    }
    try {
      await ensureRequiredHostPermission();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法取得网站访问权限");
      setSampleState("error");
      return;
    }
    setSampleState("running");
    setSamplePlans([]);
    setInitialSamplePlans([]);
    setSamplePathDrafts({});
    setRecordedSampleCorrections({});
    setSampleTokenUsage(undefined);
    setSampleProgress(undefined);
    setMessage("");
    try {
      await Promise.all([clearPreviewPlan(), requestClearPreviewTask()]);
      const task = await startPreviewTask(sample, "quick", draft.provider.model);
      setActiveTaskId(task.id);
      setSampleProgress(task.progress);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "小样本生成失败，请重试");
      setSampleState("error");
    }
  };

  const handleUpdateSamplePath = (plan: MovePlan) => {
    const folderPath = parseFolderPath(samplePathDrafts[plan.bookmarkId] ?? "", draft.maxNestingLevel);
    if (!folderPath.length) {
      setMessage("请填写目标文件夹");
      return;
    }
    setSamplePlans((current) => current.map((item) => item.bookmarkId === plan.bookmarkId
      ? {
          ...item,
          toFolderPath: folderPath,
          confidence: 1,
          reason: `首次引导中手动修正为：${folderPath.join(" / ")}`,
          source: "manual",
        }
      : item));
    setSamplePathDrafts((current) => ({ ...current, [plan.bookmarkId]: folderPath.join(" / ") }));
    setMessage("");
  };

  const saveSampleCorrections = async (plans: MovePlan[]) => {
    const corrections = plans.flatMap((plan) => {
      const initialPlan = initialSamplePlans.find((item) => item.bookmarkId === plan.bookmarkId);
      const correctionKey = plan.toFolderPath.join("/");
      if (
        !initialPlan ||
        sameFolderPath(initialPlan.toFolderPath, plan.toFolderPath) ||
        recordedSampleCorrections[plan.bookmarkId] === correctionKey
      ) return [];
      return [{
        bookmarkId: plan.bookmarkId,
        correctionKey,
        result: recordHabitFeedback({
          type: "category_override" as const,
          bookmarkTitle: plan.bookmarkTitle,
          bookmarkUrl: plan.bookmarkUrl,
          suggestedFolderPath: initialPlan.toFolderPath,
          chosenFolderPath: plan.toFolderPath,
        }).catch(() => null),
      }];
    });
    await Promise.all(corrections.map((item) => item.result));
    if (corrections.length) {
      setRecordedSampleCorrections((current) => ({
        ...current,
        ...Object.fromEntries(corrections.map((item) => [item.bookmarkId, item.correctionKey])),
      }));
    }
  };

  const handleContinueAfterSample = async () => {
    await saveSampleCorrections(reviewedSamplePlans);
    setStep(4);
  };

  const handleApplyReviewedSample = async () => {
    if (!reviewedSamplePlans.length) return;
    setApplyingSample(true);
    setMessage("");
    try {
      await saveSampleCorrections(reviewedSamplePlans);
      await executeMovePlans(reviewedSamplePlans, sampleTokenUsage, { model: draft.provider.model });
      await Promise.all([
        clearPreviewPlan(),
        requestClearPreviewTask(),
        saveSettings({ ...draft, onboardingCompleted: true }),
      ]);
      await loadAll();
      navigate("/report", { replace: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "应用小样本失败，请重试");
      setApplyingSample(false);
    }
  };

  const completeOnboarding = async (destination: "home" | "preview" | "workspace" | "mcp" | "options") => {
    if (leaving || applyingSample) return;
    setLeaving(true);
    try {
      if (destination === "preview") await Promise.all([clearPreviewPlan(), requestClearPreviewTask()]);
      const latest = await getSettings();
      if (!latest.onboardingCompleted) await saveSettings({ ...latest, onboardingCompleted: true });
      const route = destination === "home" ? (defaultView === "options" ? "/workspace" : "/home") : `/${destination}`;
      if (defaultView !== "options" && ["/mcp", "/workspace", "/options"].includes(route)) {
        await chrome.tabs.create({ url: chrome.runtime.getURL(`options/index.html#${route}`) });
        navigate("/home", { replace: true });
      } else navigate(route, { replace: true });
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "打开失败，请重试");
    } finally {
      setLeaving(false);
    }
  };

  return (
    <main className={`onboarding quick-guide onboarding--${defaultView}`}>
      <div className="onboarding__shell">
        <header className="onboarding__brand">
          <AppBrand linkHome={false} />
          {step > 1 && <button type="button" disabled={applyingSample || leaving} onClick={() => void completeOnboarding("home")}>稍后再设置</button>}
        </header>

        {step > 1 && <nav className="onboarding__steps" aria-label="内置 AI 设置进度">
          {[2, 3, 4].map((item) => (
            <span key={item} className={item === step ? "is-active" : item < step ? "is-done" : ""}>
              {item < step ? <Check aria-hidden="true" /> : item - 1}
            </span>
          ))}
        </nav>}

        {step === 1 && (
          <section className="quick-welcome">
            <h1>从你的书签库开始</h1>
            <p>点击浏览器工具栏里的扩展图标，搜索书签或把当前网页收藏到指定目录。</p>
            <button disabled={leaving} type="button" className="quick-welcome-primary" onClick={() => void completeOnboarding("workspace")}>
              <Library aria-hidden="true" />打开书签库<ArrowRight aria-hidden="true" />
            </button>
            <div className="quick-welcome-options">
              <button type="button" disabled={leaving} onClick={() => void completeOnboarding("mcp")}>
                <Plug aria-hidden="true" /><span><strong>MCP 连接</strong><small>复制配置，让本机或局域网里的 AI 助手连接 Edge。</small></span><ChevronRight aria-hidden="true" />
              </button>
              <button type="button" disabled={leaving} onClick={() => { setMessage(""); setStep(2); }}>
                <Sparkles aria-hidden="true" /><span><strong>试用内置 AI</strong><small>连接服务商，先用少量书签预览分类建议。</small></span><ChevronRight aria-hidden="true" />
              </button>
              <button type="button" disabled={leaving} onClick={() => void completeOnboarding("options")}>
                <Settings2 aria-hidden="true" /><span><strong>常规设置</strong><small>选择打开方式，调整整理选项和隐私权限。</small></span><ChevronRight aria-hidden="true" />
              </button>
            </div>
            {message && <p role="alert">{message}</p>}
          </section>
        )}

        {step === 2 && (
          <section className="onboarding__panel">
            <div className="onboarding__eyebrow"><Sparkles aria-hidden="true" /> 内置 AI · 第 1 步</div>
            <h1>连接 AI 服务</h1>
            <div className="onboarding__form">
              <label>
                <span>AI 服务</span>
                <Select
                  value={draft.provider.type}
                  onChange={(next) => updateProvider(next as AIProviderType)}
                  options={AI_PROVIDER_OPTIONS.map((provider) => ({ value: provider.type, label: provider.label }))}
                />
              </label>
              <label>
                <span className="onboarding__label-row"><span><KeyRound aria-hidden="true" />API Key</span><em>仅保存在本地</em></span>
                <input
                  type="password"
                  value={draft.provider.apiKey}
                  onChange={(event) => updateProviderConfig("apiKey", event.target.value)}
                  placeholder="输入服务商提供的 API Key"
                  autoComplete="off"
                />
              </label>
              {draft.provider.type === "custom" && (
                <div className="onboarding__custom-fields">
                  <label>
                    <span>Base URL</span>
                    <input type="url" value={draft.provider.endpoint ?? ""} onChange={(event) => updateProviderConfig("endpoint", event.target.value)} placeholder="https://example.com/v1" />
                  </label>
                  <AIProtocolFields config={draft.provider} idPrefix="onboarding-provider" onChange={updateProviderConfig} />
                  <label>
                    <span>模型</span>
                    <input type="text" value={draft.provider.model} onChange={(event) => updateProviderConfig("model", event.target.value)} placeholder="输入服务支持的模型名称" />
                  </label>
                  <label>
                    <span>Temperature</span>
                    <input type="number" min="0" max="2" step="0.1" disabled={draft.provider.sendTemperature === false} value={draft.provider.temperature ?? ""} onChange={(event) => updateProviderConfig("temperature", event.target.value === "" ? undefined : Number(event.target.value))} placeholder="默认 0.1" />
                  </label>
                  <label className="provider-temperature-toggle">
                    <input type="checkbox" checked={draft.provider.sendTemperature !== false} onChange={(event) => updateProviderConfig("sendTemperature", event.target.checked)} />
                    发送 Temperature（模型不支持时关闭）
                  </label>
                  <label>
                    <span>默认回复上限（tokens）</span>
                    <input type="number" min={usesResponses ? 16 : 1} step="1" value={draft.provider.maxTokens ?? ""} onChange={(event) => updateProviderConfig("maxTokens", event.target.value === "" ? undefined : Number(event.target.value))} placeholder="按任务自动" />
                  </label>
                  <label>
                    <span>Token 参数</span>
                    <Select
                      value={usesResponses ? "auto" : draft.provider.tokenParam ?? "auto"}
                      disabled={usesResponses}
                      onChange={(next) => updateProviderConfig("tokenParam", next as AIProviderConfig["tokenParam"])}
                      options={[
                        { value: "auto", label: `自动（${usesResponses ? "max_output_tokens" : providerProfile.tokenParam}）` },
                        { value: "max_tokens", label: "max_tokens" },
                        { value: "max_completion_tokens", label: "max_completion_tokens" },
                      ]}
                    />
                  </label>
                  <label>
                    <span>JSON mode</span>
                    <Select
                      value={draft.provider.jsonMode ?? "auto"}
                      onChange={(next) => updateProviderConfig("jsonMode", next as AIProviderConfig["jsonMode"])}
                      options={[
                        { value: "auto", label: "按任务自动" },
                        { value: "on", label: "始终开启" },
                        { value: "off", label: "始终关闭" },
                      ]}
                    />
                  </label>
                </div>
              )}
            </div>
            <button className="onboarding__primary" type="button" onClick={() => void handleTestConnection()} disabled={connectionStatus === "testing"}>
              {connectionStatus === "testing" ? <LoaderCircle className="is-spinning" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
              {connectionStatus === "testing" ? "正在测试连接" : connectionStatus === "success" ? "重新测试连接" : "测试连接"}
            </button>
            {connectionStatus === "success" && (
              <>
                <div className="onboarding__status onboarding__status--success"><CheckCircle2 aria-hidden="true" />连接成功，请确认下方授权后再生成试分类</div>
                <label className="onboarding__status">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.provider.enabled)}
                    onChange={(event) => updateAIDataAuthorization(event.target.checked)}
                  />
                  允许向此服务发送书签标题、去敏 URL、文件夹路径和可获取的网页元数据；书签移动仍需后续确认
                </label>
              </>
            )}
            {connectionStatus === "error" && (
              <div className="onboarding__status onboarding__status--error"><AlertCircle aria-hidden="true" />{message}</div>
            )}
            <button className="onboarding__later" type="button" onClick={() => void completeOnboarding("home")}>
              先使用本地工具
            </button>
            <div className="onboarding__nav-row">
              <button type="button" onClick={() => setStep(1)}>返回</button>
              <button type="button" onClick={() => setStep(3)} disabled={connectionStatus !== "success" || !draft.provider.enabled}>下一步 <ArrowRight aria-hidden="true" /></button>
            </div>
          </section>
        )}

        {step === 3 && (
          <section className="onboarding__panel">
            <div className="onboarding__eyebrow"><Files aria-hidden="true" /> 内置 AI · 第 2 步</div>
            <h1>先试整理 {sampleSize} 个书签</h1>
            <p className="onboarding__lead">先检查并修正几条代表性建议。只有你主动应用后，已检查的书签才会移动。</p>
            {sampleState === "idle" || sampleState === "error" ? (
              <div className="onboarding__sample-empty">
                <span><Sparkles aria-hidden="true" /></span>
                <strong>从不同文件夹抽取代表性书签</strong>
                <button className="onboarding__primary" type="button" onClick={() => void handleGenerateSample()}>
                  生成 {sampleSize} 条试分类
                </button>
              </div>
            ) : sampleState === "running" ? (
              <div className="onboarding__sample-loading">
                <LoaderCircle className="is-spinning" aria-hidden="true" />
                <strong>AI 正在理解这些书签</strong>
                <span>已处理 {sampleProgress?.processedBookmarks ?? 0}/{sampleSize} 项</span>
                <div><i style={{ width: `${progressPercent(sampleProgress)}%` }} /></div>
              </div>
            ) : (
              <>
                <div className="onboarding__before-after">
                  <div><span>整理前结构</span><strong>{currentSampleFolderCount}</strong><small>个来源位置</small></div>
                  <ArrowRight aria-hidden="true" />
                  <div><span>{correctedSampleCount ? "修正后结构" : "建议结构"}</span><strong>{sampleFolderCount}</strong><small>{correctedSampleCount ? `已修正 ${correctedSampleCount} 条` : "个建议分类"}</small></div>
                </div>
                <div className="onboarding__suggestions">
                  {reviewedSamplePlans.map((plan) => (
                    <div className="onboarding__suggestion" key={plan.bookmarkId}>
                      <div className="onboarding__suggestion-copy">
                        <span title={plan.bookmarkTitle}>{plan.bookmarkTitle}</span>
                        <small title={plan.reason}>{confidenceLabel(plan)}，{plan.reason || "根据标题、网址与现有目录生成"}</small>
                      </div>
                      <ArrowRight aria-hidden="true" />
                      <div className="onboarding__suggestion-target">
                        <input
                          type="text"
                          aria-label={`修改“${plan.bookmarkTitle}”的目标文件夹`}
                          value={samplePathDrafts[plan.bookmarkId] ?? plan.toFolderPath.join(" / ")}
                          onChange={(event) => setSamplePathDrafts((current) => ({
                            ...current,
                            [plan.bookmarkId]: event.target.value,
                          }))}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") handleUpdateSamplePath(plan);
                          }}
                        />
                        <button type="button" onClick={() => handleUpdateSamplePath(plan)}>更新</button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="onboarding__safe-note"><ShieldCheck aria-hidden="true" />只会应用上面已检查的 {reviewedSamplePlans.length} 条；其余样本仅用于观察分类风格</div>
              </>
            )}
            {message && (
              <div className="onboarding__status onboarding__status--error"><AlertCircle aria-hidden="true" />{message}</div>
            )}
            <div className="onboarding__nav-row onboarding__nav-row--sample">
              <button type="button" onClick={() => setStep(2)} disabled={sampleState === "running" || applyingSample}>返回</button>
              <div className="onboarding__sample-actions">
                <button type="button" onClick={() => void handleContinueAfterSample()} disabled={sampleState !== "ready" || applyingSample}>
                  继续生成整理方案 <ArrowRight aria-hidden="true" />
                </button>
                <button type="button" onClick={() => void handleApplyReviewedSample()} disabled={sampleState !== "ready" || applyingSample}>
                  {applyingSample ? <LoaderCircle className="is-spinning" aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
                  {applyingSample ? "正在应用" : `应用已检查的 ${reviewedSamplePlans.length} 条`}
                </button>
              </div>
            </div>
          </section>
        )}

        {step === 4 && (
          <section className="onboarding__panel onboarding__panel--finish">
            <span className="onboarding__finish-mark"><CheckCircle2 aria-hidden="true" /></span>
            <div className="onboarding__eyebrow">内置 AI · 第 3 步</div>
            <h1>继续检查完整整理方案</h1>
            <p className="onboarding__lead">你已认可或修正代表样本。下一页会重新生成完整整理方案，只有再次确认后，{PRODUCT_NAME} 才会创建备份并移动书签。</p>
            <div className="onboarding__finish-summary">
              <span><BookOpenCheck aria-hidden="true" />可整理书签<strong>{availableBookmarks.length}</strong></span>
              <span><ShieldCheck aria-hidden="true" />确认前不会移动<strong>安全预览</strong></span>
            </div>
            <button className="onboarding__primary" type="button" onClick={() => void completeOnboarding("preview")}>
              开始完整整理 <ArrowRight aria-hidden="true" />
            </button>
            <button className="onboarding__later" type="button" onClick={() => void completeOnboarding("home")}>稍后再整理</button>
          </section>
        )}
      </div>
    </main>
  );
}
