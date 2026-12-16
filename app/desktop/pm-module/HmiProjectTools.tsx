// Loaded in the PM frontend module graph by build-ui.mjs. The host owns navigation and settings.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App as AntApp, Button, ConfigProvider, Dropdown, Flex, Modal } from "antd";
import zhCN from "antd/locale/zh_CN";
import { api, errorText } from "./api";
import type { Bootstrap, BridgeAlias, FolderInspection, Project } from "./types";
import { useCompliance } from "./lib/useCompliance";
import { useGit } from "./lib/useGit";
import { AppDataProvider, NavigationProvider, WorkbenchProvider, type AppDataValue, type ProjectTab,
  type Route, type SettingsSection, type WorkbenchValue } from "./shared";
import { ThemeModeProvider, useThemeMode } from "./shared/themeMode";
import { getAntdTheme } from "./theme/antdTheme";
import { useProjectMenuItems } from "./shell/ProjectMenu";
import ProjectConfigDialog from "./shell/ProjectConfigDialog";
import GitSettings from "./shell/GitSettings";
import AutomationCard from "./workspace/AutomationCard";
import TemplateStudio from "./workspace/TemplateStudio";
import RulesTab from "./workspace/tabs/RulesTab";
import FoldersTab from "./workspace/tabs/FoldersTab";
import GitTab from "./workspace/tabs/GitTab";
import CollabTab from "./workspace/tabs/CollabTab";
import PlcTab from "./workspace/tabs/PlcTab";
import RelayDialog from "./workspace/RelayDialog";
import { MaintenanceCenter } from "./Maintenance";
import Wizard from "./Wizard";
import HmiPrompts from "./HmiPrompts";
import Resources from "./Resources";
import NormalizeDialog from "./NormalizeDialog";
import PromptDialog, { type PromptType } from "./PromptDialog";

type Page = Exclude<ProjectTab, "executionRecords"> | "analysis" | "prompts" | "templates" | "register" | "health" | "snapshots";
interface Host {
  groupPath?: string;
  assignRegistered(path: string): Promise<void>;
  workspaceName: string; counts: [number | null, number | null];
  data: Bootstrap; path: string; page: Page; workspaceId?: string; refreshKey: number;
  dark: boolean; accent: string; busy: boolean; setBusy(value: boolean): void;
  draft(value: boolean): void; reload(): Promise<void>; publish(): void;
  navigate(page: Page, path: string): void;
}

// 路由与项目选择始终由 HMI 工作区持有。此入口不创建 React 根、窗口或项目列表。
function HostTheme(host: Pick<Host, "accent" | "dark"> & {
  children: ReactNode; fill?: boolean; getPopupContainer?: () => HTMLElement
}) {
  const theme = useMemo(() => {
    const base = getAntdTheme(host.dark);
    return { ...base, token: { ...base.token, colorPrimary: host.accent || base.token?.colorPrimary } };
  }, [host.accent, host.dark]);
  return <ThemeModeProvider>
    <ConfigProvider locale={zhCN} theme={theme} getPopupContainer={host.getPopupContainer} popupMatchSelectWidth>
      <AntApp style={{ height: host.fill ? "100%" : "auto" }}>
        {host.children}
      </AntApp>
    </ConfigProvider>
  </ThemeModeProvider>;
}

export default function HmiProjectTools(host: Host) {
  return <HostTheme accent={host.accent} dark={host.dark} fill={host.page === "templates"}>
    <Tools {...host} />
  </HostTheme>;
}

export function MaterialLibrary({ data, dark, accent, notify }: Pick<Host, "accent" | "dark"> & {
  data: Bootstrap["resources"]; notify(message: string): void
}) {
  const container = useRef<HTMLDivElement>(null);
  const getPopupContainer = useCallback(() => container.current ?? document.body, []);
  return <div ref={container} className="pm-material-library">
    <HostTheme dark={dark} accent={accent} getPopupContainer={getPopupContainer}>
      <Resources data={data} notify={notify} />
    </HostTheme>
  </div>;
}

function Commands({ project }: { project: Project }) {
  const items = useProjectMenuItems(project);
  return <Dropdown menu={{ items }} trigger={["click"]}><Button>项目操作</Button></Dropdown>;
}

function Tools(host: Host) {
  const { data, path, page, busy, setBusy, reload, refreshKey, draft } = host;
  const project = data.projects.find(p => p.path === path);
  const one = useMemo(() => project ? [project] : [], [project]);
  const passive = useRef(false);
  const compliance = useCompliance(one, 0, passive);
  // 工作区页面只检查当前项目，不反复遍历整份登记表。
  const check = compliance.recheck;
  useEffect(() => { if (page === "rules" && project) void check(path); }, [check, page, path, project, refreshKey]);
  const templates = page === "templates";
  const { setMode } = useThemeMode();
  useEffect(() => setMode(host.dark ? "dark" : "light"), [setMode, host.dark]);
  const { message } = AntApp.useApp();
  const notify = useCallback((text: string) => { if (text) void message.info(text); }, [message]);
  const setError = useCallback((text: string) => { if (text) void message.error(text); }, [message]);
  const [aliases, setAliases] = useState<BridgeAlias[]>([]);
  const [query, setQuery] = useState("");
  const [settings, setSettings] = useState<SettingsSection>();
  const [dialog, setDialog] = useState<"config" | "relay" | PromptType>();
  const [inspection, setInspection] = useState<FolderInspection>();
  const [wizard, setWizard] = useState<{ project?: Project; preset?: string }>();
  const git = useGit(page === "git" && path ? [{ path }] : undefined, refreshKey,
    page === "git" || templates || !!wizard || settings === "git");
  const [done, setDone] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [select, setSelect] = useState(path);
  const selected = select || path;
  // 联合项目与其他预设共用选择器，向导保存的组成仍由工程师确认。
  const templateSet = useMemo(() => {
    const resources = data.resources;
    const base = resources.presets.find(p => p.id === "siemens-device") ?? resources.presets.find(p => p.config.plc);
    if (!base) return { resources };
    const id = "@hmi-joint";
    const joint = { ...base, id, name: "HMI＋PLC 联合项目",
      description: "在同一项目管理画面、控制器和仿真。下一步可以加选桌面应用、Web 或脚本。",
      config: { ...base.config, components: ["hmi", "plc"],
        hmi: { platform: base.config.hmi?.platform || "HMI Studio", link_plc: true } } };
    return { resources: { ...resources, presets: [joint, ...resources.presets] }, joint: { id, base: base.id } };
  }, [data.resources]);
  const current = project?.path ?? "";
  const navigate = (next: Route) => {
    if (next.kind === "settings") {
      if (next.maintenanceTab && current) host.navigate(next.maintenanceTab, current);
      else if (next.section === "git") setSettings("git");
    } else if (next.kind === "project" && next.tab !== "executionRecords") {
      host.navigate(next.tab === "folders" ? "analysis" : next.tab, next.path);
    } else if (next.kind === "templates") host.navigate("templates", "");
  };

  const registered = async (p: Project) => {
    setInspection(undefined);
    await reload();
    await host.assignRegistered(p.path);
    host.navigate("overview", p.path);
  };
  const add = async () => {
    let folder = "";
    try {
      folder = await api.chooseDirectory();
      if (folder) await registered(await api.register(folder));
    } catch (cause) {
      const result = folder ? await api.inspect(folder).catch(() => null) : null;
      if (result?.exists && !result.ready) setInspection(result);
      else setError(errorText(cause));
    }
  };
  const openWizard = (p: Project | undefined, preset?: string) => {
    if (busy || wizard) return;
    if (data.resources.errors.length) { setError("请在设置 → 素材库检查项目素材"); return; }
    if (!p && !templateSet.resources.presets.some(x => x.id === preset)) {
      host.navigate("templates", ""); return;
    }
    setDone(false); setConfirm(false); setWizard({ project: p, preset });
  };
  useEffect(() => {
    draft(Boolean(wizard && !done));
    return () => draft(false);
  }, [draft, wizard, done]);
  const tools: WorkbenchValue = {
    openConfig: () => setDialog("config"), openRelay: () => setDialog("relay"),
    openPrompt: (_project, type) => setDialog(type), openWizard, addExistingProject: () => void add(),
    logActivity: (text, tone) => tone === "error" ? setError(text) : notify(text),
  };
  const appData: AppDataValue = {
    data, busy, setBusy, loading: false, error: "", setError, message: "", notify, reload, refreshKey,
    readTime: new Date().toLocaleTimeString(), query, setQuery, selectedPath: selected, selectProject: setSelect,
    compliance, git, bridgeAliases: aliases, setBridgeAliases: setAliases,
  };
  const route: Route = templates ? { kind: "templates" } :
    { kind: "project", path, tab: page === "analysis" ? "folders" : page === "health" || page === "snapshots" ||
      page === "prompts" || page === "register" ? "overview" : page };

  return <NavigationProvider value={{ route, navigate }}><AppDataProvider value={appData}><WorkbenchProvider value={tools}>
    {templates && <TemplateStudio hosted resources={templateSet.resources} joint={templateSet.joint} />}
    {page === "prompts" && <HmiPrompts project={project} editing={draft} jump={next => host.navigate(next, "")}
      context={{ name: host.workspaceName, path, workspaceId: host.workspaceId, counts: host.counts }} />}
    {page === "analysis" && path && <Flex vertical gap={12}>
      <FoldersTab project={project ?? { path }} hosted workspaceOnly={!project} onPrompt={project && !project.error ? () => setDialog("organize") : undefined} />
    </Flex>}
    {page === "git" && path && <Flex vertical gap={12}>
      <Flex align="center" gap={8} wrap>
        <Button onClick={() => setSettings("git")}>Git 设置</Button>
        {project && <Button onClick={() => setDialog("config")}>项目配置</Button>}
        <span>仅管理本地仓库，写入前会显示命令供确认。</span>
      </Flex>
      <GitTab project={project ?? { path }} hosted />
    </Flex>}
    {page === "register" && <Button type="primary" onClick={() => void add()}>选择已有项目文件夹</Button>}
    {project && <>
      {page === "overview" && <Flex vertical gap={12}>
        <Flex align="center" gap={8} wrap>
          <Button onClick={() => setDialog("config")}>项目配置</Button>
          <Button onClick={() => setDialog("relay")} disabled={!!project.error}>换 Agent 接手</Button>
          <Button onClick={() => void api.openFolder(path).catch(e => setError(errorText(e)))}>打开文件夹</Button>
          <Commands project={project} />
        </Flex>
        {host.workspaceId && project.config?.components.includes("hmi") &&
          <AutomationCard key={refreshKey} path={path} workspace={{ id: host.workspaceId, publish: host.publish }} />}
      </Flex>}
      {page === "rules" && <RulesTab project={project} />}
      {page === "plc" && <PlcTab project={project} />}
      {page === "collaboration" && <CollabTab project={project} />}
      {(page === "health" || page === "snapshots") &&
        <MaintenanceCenter projects={one} refreshKey={refreshKey} notify={notify} selected={path}
          select={setSelect} busyChanged={setBusy} initialTab={page} />}
      {dialog === "config" && <ProjectConfigDialog project={project} onClose={() => setDialog(undefined)} />}
      {dialog === "relay" && <RelayDialog project={project} onClose={() => setDialog(undefined)} />}
      {(dialog === "archive" || dialog === "organize") && <PromptDialog project={project} initialType={dialog}
        files={data.resources.files} updates={data.resources.updates ?? []} notify={notify} onClose={() => setDialog(undefined)} />}
    </>}
    {settings && <Modal open centered footer={null} width="min(760px, 94vw)"
      title="Git 设置"
      onCancel={() => { if (!busy) setSettings(undefined); }} closable={!busy} keyboard={!busy}
      styles={{ body: { maxHeight: "72vh", overflowY: "auto" } }}>
      <GitSettings />
    </Modal>}
    {inspection && <NormalizeDialog initial={inspection} defaults={data.resources.defaults} files={data.resources.files}
      notify={notify} onRegistered={registered} onClose={() => setInspection(undefined)} />}
    {wizard && <Wizard open groupPath={host.groupPath} resources={templateSet.resources} project={wizard.project} initialPresetId={wizard.preset}
      leave={() => { if (!busy) { if (done) setWizard(undefined); else setConfirm(true); } }}
      busyChanged={setBusy} completed={() => setDone(true)} reload={reload} notify={notify}
      confirmLeave={confirm ? () => { setConfirm(false); setWizard(undefined); } : undefined} cancelLeave={() => setConfirm(false)} />}
  </WorkbenchProvider></AppDataProvider></NavigationProvider>;
}
