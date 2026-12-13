import { updateWorldScene } from "./world-scene.js?v=4.29.0";
import { openActionRebuild } from "./action-rebuild.js?v=4.37.0";
import { relationshipBoundaryEditor } from "./relationship-boundary.js";
import { createContactWorkbench } from "./contact-workbench.js";
import { createSocialLearning } from "./social-learning.js";
import { createRelationshipsPage } from "./relationships.js";
import { createModelCallsPage } from "./model-calls.js?v=4.35.0";
import { createLifePage, renderLifeFocus, openLifeSettings } from "./life.js?v=4.38.0";
import { memorySearchFields } from "./memory-settings.js?v=4.46.18";
import { familiarityDescriptionEditor, relationshipPromptEditor } from "./relationship-prompt.js";
import { thoughtDate, updateThoughtDates } from "./thought-history.js";
import { createEmotionRecords } from "./emotion-records.js?v=4.49.4";
import { mountLifeWorkspace } from "./life-workspace.js";
import { createVisitsPage } from "./visits.js?v=4.56.1";
import { openBrowseSettings } from "./browse-settings.js?v=4.34.7";
import { personAvatar, personColor, bindPeopleSort } from "./people-ui.js";
import { openRelationshipRulesEditor } from "./relationship-rules.js";
import { applyDetailedLevels, DETAILED_LEVELS, ordinaryRelationshipCompletionButton } from "./relationship-preset.js";
import { relationshipGroups, relationshipStageEditor, renameRelationship, setInitialRelationship, setRelationshipAliases, removeRelationship } from "./relationship-editing.js";
import { initialiseAppearance, openAppearancePicker } from "./appearance.js?v=4.29.0";
import { initialiseWorkspace, updateWorkspaceContext } from "./workspace-ui.js?v=4.34.9";

/**
 * 小世界前端。
 *
 * 设计原则：能点就不要手输、每一个输入框都有悬停说明、按动作类型显示/隐藏无关字段。
 * 运行在 AstrBot 插件 Page 的沙箱 iframe 里，只能通过 window.AstrBotPluginPage bridge
 * 调用插件后端，不能直接访问 Dashboard 的 cookie（所以插件二次密码的 token 只放内存）。
 */

const bridge = window.AstrBotPluginPage;

const ui = {
  status: {},
  config: { world: {}, schedules: {}, sessions: {} },
  scope: "",
  scopeBlocks: new Set(),
  sessions: [],
  tools: [],
  overview: [],
  selectedNode: "",
  selectedAction: "",
  selectedZone: "",
  mapLevel: "world",
  mapDetails: null,
  mapView: { scale: 1, x: 0, y: 0 },
  mapViewReady: false,
  mapViewAuto: true,
  mapLabelMode: (() => {
    try {
      return window.localStorage.getItem("mw-map-label-mode") || "smart";
    } catch (error) {
      return "smart";
    }
  })(),
  // 取景方式：默认「适应」——整张图都在视野里；想铺满整块画布可以切「填满」。
  mapFillMode: (() => {
    try {
      return window.localStorage.getItem("mw-map-fill-mode") || "contain";
    } catch (error) {
      return "contain";
    }
  })(),
  scopePanelOpen: false,
  mapHoverNode: "",
  mapHoverEdge: "",
  mapHoverFrom: "",
  mapHoverTo: "",
  mapSideOpen: true,
  // 调试页是否已经预览过（没预览过就给一句说明，不留空框）
  debugHasOutput: false,
  // 全局设置：当前选中的分类标签，以及哪些标签里有未保存的改动
  settingsTab: "basic",
  dirtyTabs: new Set(),
  events: {},
  // 「数值」默认只读展示（彩色条），点「编辑数值」才切成滑杆
  valuesEdit: false,
  valueDraft: {},
  selectedSchedule: "",
  // 日程执行记录：展开过哪几轮
  scheduleHistoryOpen: new Set(),
  // 内心活动一次先画一页，旧记录按需继续展开，避免一进页面就卡住
  thoughtRows: [],
  thoughtRenderLimit: 40,
  selectedGroup: "",
  // 动作库左侧菜单选中的那一组（""=全部；"group:名字" / "ext:扩展名"）
  actionGroup: "",
  // 动作库的筛选 / 排序 / 批量选择（动作一多，光靠分组不够用）
  actionFilters: { virtual: false, legacy: false, disabled: false },
  actionSort: "recent",
  actionSelectMode: false,
  actionSelected: new Set(),
  // 上一次点中的位置：按住 Shift 再点就选中这一段（批量勾选不用一个个点）
  actionLastIndex: null,
  actionCollapsed: new Set(),
  // 「最近的线索」是不是展开成全部（默认只列前几条，多了给一个展开按钮）
  eventThreadsExpanded: false,
  // 分块生成区域时的进行中草稿：中途失败后可以接着上一块继续，不用从头再来
  zoneChunkBuild: null,
  // 右下角天气 / 缩放工具是否收起
  mapToolsCollapsed: false,
  // 「从工具导入」弹窗的临时状态
  importState: null,
  presets: [],
  activePreset: "",
  token: "",
  statusTimer: null,
  historyHours: 24,
  historyBusy: false,
  defaults: { actions: {}, captions: {} },
  // 通讯录：认识的人 + 当前选中的人
  contacts: [],
  contactUser: "",
  contactDetail: null,
  contactsView: "contacts",
  contactDetailTab: "profile",
  contactsFilter: "all",
  contactsSort: "recent",
  contactsMeta: {},
  contactsStats: null,
  contactsAudit: [],
  contactsBackups: [],
  contactFieldHistory: {},
};

/* ================================================================== */
/* 常量：中文标签与说明                                                 */
/* ================================================================== */

const ATTRS = [
  { key: "energy", label: "精力", hint: "越低越想睡觉，睡觉会恢复" },
  { key: "loneliness", label: "孤独感", hint: "越高越想找人说话" },
  { key: "curiosity", label: "好奇心", hint: "越高越想去书房上网查东西" },
  {
    key: "affect",
    label: "心潮",
    hint: "情绪被激起的强度（不是开心程度）：越高越容易冲动、表达越浓；被夸、吵架、被冷落都会推高，之后慢慢回落。",
  },
  {
    key: "valence",
    label: "效价",
    hint: "心情好坏（0.5 为中性，越高越正面）：基线由精力 / 孤独 / 无聊 / 好奇推导，事件只造成短期偏移，之后回落。",
  },
  { key: "boredom", label: "无聊", hint: "越高越想换个地方待着" },
  {
    key: "desire",
    label: "欲求",
    hint: "想被人实实在在地碰一下（摸摸头、抱抱、亲亲）：没人碰就慢慢涨，被亲近一次落一截。",
  },
];

/** 地点「氛围」六个维度：中文名 + 影响说明（键名照旧写进提示词，方便和 JSON 对照）。 */
const ATMOSPHERES = [
  { key: "calm", label: "安静", hint: "越安静，精力恢复越快、无聊增长越慢" },
  { key: "intimacy", label: "私密", hint: "越私密，越适合休息和说心里话" },
  { key: "visibility", label: "显眼", hint: "越高越容易被大家注意到" },
  { key: "liveliness", label: "热闹", hint: "越热闹，心潮回落得越慢、无聊下降" },
  { key: "loneliness", label: "孤单", hint: "越高，在这里越容易觉得孤单" },
  { key: "curiosity", label: "新鲜", hint: "越高，在这里越容易好奇想找新鲜事" },
];

const GENDERS = [
  { key: "male", label: "男", hint: "文案里用「他」" },
  { key: "female", label: "女", hint: "文案里用「她」" },
  { key: "other", label: "塑料袋", hint: "不分性别，文案里用「ta」" },
];

/**
 * 「调试输出」可以勾选的事件类型。
 * key 必须和 core/models.py 里的 ECHO_EVENT_TYPES 一致（有一条单测做对齐检查）。
 */
const ECHO_TYPE_CHOICES = [
  {
    key: "incoming",
    icon: "📨",
    label: "收到消息",
    hint:
      "每一条到达插件的消息都记一笔（谁说的、说了什么、有没有喊她）。" +
      "选「完整」才发到群里，「精简」只留在日志页。",
    group: "core",
  },
  {
    key: "plan",
    icon: "🧠",
    label: "她的决定",
    hint: "这一轮打算做什么、为什么这么做、是谁定的（规则 / 大模型 / 日程 / 极端保护）。",
    group: "core",
  },
  {
    key: "action_start",
    icon: "▶️",
    label: "开始动作",
    hint: "开始一个动作，带预计耗时；移动还会写明去哪个地点。",
    group: "core",
  },
  {
    key: "action_done",
    icon: "✅",
    label: "动作完成",
    hint: "持续动作做完；精简模式下只显示做完了哪个动作。",
    group: "core",
  },
  {
    key: "action",
    icon: "🎬",
    label: "静默动作的内容",
    hint: "想事情这类本来不发到群里的动作写了什么。她自己说过的话不会重复发。",
    group: "core",
  },
  {
    key: "tool_call",
    icon: "🔧",
    label: "调用工具",
    hint: "她调了哪个工具、实际传出去的参数；精简模式下只留工具名。",
    group: "tool",
  },
  {
    key: "tool_result",
    icon: "📥",
    label: "工具返回",
    hint: "工具返回了什么、失败了报什么错，用来核对她说的是不是编的。",
    group: "tool",
  },
  {
    key: "command_call",
    icon: "🧩",
    label: "触发指令",
    hint: "她把哪条 AstrBot 指令发出去了（指令型动作）。",
    group: "tool",
  },
  {
    key: "command_result",
    icon: "📤",
    label: "指令返回",
    hint: "那条指令返回了什么、有没有跑失败。",
    group: "tool",
  },
  {
    key: "skip",
    icon: "⏭️",
    label: "被跳过的动作",
    hint: "某个动作没做成的具体原因（缺参数、地点不对、工具不存在…）。",
    group: "core",
  },
  {
    key: "memory",
    icon: "📝",
    label: "写了一条记忆",
    hint: "她的生活经历被记下时发出来，方便核对活动、事件与内心。",
    group: "mind",
  },
  {
    key: "remember",
    icon: "🗂️",
    label: "她主动记进通讯录",
    hint: "她当场用「记住」动作写进通讯录的东西：记住了什么、没记成的原因。",
    group: "mind",
  },
  {
    key: "drowsy",
    icon: "😪",
    label: "困了（临睡期）",
    hint: "到点了先迷糊一会儿再睡，这段时间她还没躺下。",
    group: "sleep",
  },
  {
    key: "goodnight",
    icon: "🌙",
    label: "睡前晚安",
    hint: "睡前她自己决定要不要说晚安、发给谁；不说也会记一笔。",
    group: "sleep",
  },
  {
    key: "goodmorning",
    icon: "☀️",
    label: "睡醒早安",
    hint: "睡醒后她自己决定要不要说早安。",
    group: "sleep",
  },
  { key: "sleep_rhythm", icon: "🛌", label: "自主作息", hint: "模型决定、规则兜底与过劳保护", group: "sleep" },
  {
    key: "nickname",
    icon: "🏷️",
    label: "群名片变化",
    hint: "群名片变动的目标文案与是否成功。",
    group: "misc",
  },
  {
    key: "cancel",
    icon: "🛑",
    label: "按你说的停下",
    hint: "对方明确说别做了时，她停掉了哪个动作、放弃了哪些安排。",
    group: "sleep",
  },
  {
    key: "vision",
    icon: "🖼️",
    label: "图片内容",
    hint: "她是怎么看图的：转述成功时写了什么、失败是为什么、或者直接把图片交给多模态主模型。",
    group: "misc",
  },
  {
    key: "recall_start",
    icon: "💭",
    label: "回想开始",
    hint: "她想回忆什么（大模型给的意图），以及解析出来的检索范围（地点 / 区域 / 主题词）。",
    group: "mind",
  },
  {
    key: "recall_done",
    icon: "📖",
    label: "回想完成",
    hint: "她从记忆里翻出了什么；什么都没翻到时会写明。",
    group: "mind",
  },
  {
    key: "schedule_edit",
    icon: "🗓️",
    label: "改日程",
    hint: "她自己查看 / 添加 / 删除了哪条日程，成功了还是被拒了（用户配的日程她删不掉）。",
    group: "schedule",
  },
  {
    key: "schedule",
    icon: "📅",
    label: "日程开始执行",
    hint: "哪条日程开始执行了、是到点触发的还是你点了「立即执行」、这一串要跑哪些动作。",
    group: "schedule",
  },
  {
    key: "engagement",
    icon: "💤",
    label: "进入安静期",
    hint: "连续主动说话没人回应，触发无人回应保护。",
    group: "sleep",
  },
  {
    key: "extreme",
    icon: "🚨",
    label: "极端保护",
    hint: "精力透支、太久没人说话这类兜底规则被触发。",
    group: "sleep",
  },
  {
    key: "context",
    icon: "🗜️",
    label: "上下文管理",
    hint: "短期窗口的人工清理等上下文操作。",
    group: "misc",
  },
  {
    key: "wake_up",
    icon: "🌅",
    label: "被叫醒",
    hint: "她睡觉时被唤醒词叫起来。",
    group: "sleep",
  },
  {
    key: "sleep_reply",
    icon: "😴",
    label: "睡着时的回话",
    hint: "睡着时被 @，只回了一句固定文案。",
    group: "sleep",
  },
  {
    key: "sleep_skip",
    icon: "🤐",
    label: "睡着时没回复",
    hint: "睡着时被消息叫到，但按配置保持安静。",
    group: "sleep",
  },
  {
    key: "mood_reset",
    icon: "🌤️",
    label: "心情缓过来了",
    hint: "心情低落持续太久时，她自己缓一缓：效价朝基线拉回一半。",
    group: "sleep",
  },
  {
    key: "soothed",
    icon: "🫂",
    label: "被安抚 / 被理解",
    hint: "她低落时，抱一抱或有人听懂她那几句带来的那份心情回升（不占日常聊天额度）。",
    group: "mind",
  },
  {
    key: "poke",
    icon: "👉",
    label: "戳一戳",
    hint: "她戳某个群友的结果；没戳成时会写明原因（协议端不支持 / 冷却中…）。",
    group: "tool",
  },
  {
    key: "search_sources",
    icon: "🔗",
    label: "检索来源",
    hint: "这一轮联网查到了哪几条、来自哪些链接（默认不在群里发，只在日志里）。",
    group: "tool",
  },
  {
    key: "weather",
    icon: "🌤️",
    label: "天气",
    hint: "她查到 / 后台静默查到的天气写成了什么（也会写进提示词当背景）。",
    group: "misc",
  },
  {
    key: "search",
    icon: "🌐",
    label: "联网搜索",
    hint:
      "她开始联网检索时发一条。**检索期间的工具调用不会逐条发到群里**" +
      "（只在「日志」页里逐条保留），免得一次检索刷出十几行。",
    group: "tool",
  },
  {
    key: "search_digest",
    icon: "🧾",
    label: "检索整理",
    hint:
      "检索到的材料（条数、开头几条的预览）与压缩模型返回的要点。" +
      "用来分辨「源站只有入口页」和「压缩丢内容」这两种情况。",
    group: "tool",
  },
  {
    key: "event",
    icon: "🎰",
    label: "遇到事件",
    hint: "她自己遇上了什么事（做饭糊了、锅盖卡住、群里吵起来了…）。",
    group: "event",
  },
  {
    key: "event_choice",
    icon: "🌙",
    label: "事件抉择",
    hint: "这件事她打算怎么处理、派哪项能力值上。",
    group: "event",
  },
  {
    key: "event_action",
    icon: "🧰",
    label: "事件中调用动作",
    hint:
      "她为了这件事去调了动作（查资料、拍张照…），以及动作拿回来的结果。" +
      "这类结果默认只用来帮她判断，不直接发到群里。",
    group: "event",
  },
  {
    key: "event_check",
    icon: "🎲",
    label: "掷骰判定",
    hint: "能力值 × 情境修正 × 难度 = 概率 → 掷骰 → 四档结果（大成功 / 成功 / 勉强成功 / 失败）。",
    group: "event",
  },
  {
    key: "event_result",
    icon: "📖",
    label: "事件结果",
    hint: "这件事的结果、能力值变化，以及线索还有没有后续。",
    group: "event",
  },
  {
    key: "help",
    icon: "🆘",
    label: "求助与建议",
    hint: "她开口求助、收到群友的建议、等超时自己收尾。",
    group: "event",
  },
  {
    key: "event_idle",
    icon: "⏳",
    label: "挂起与收尾",
    hint: "线索挂起 / 过期 / 收尾：这件事暂时告一段落。",
    group: "event",
  },
];

/** 调试输出的分组：类型多了以后按用途分块，找起来快。 */
const ECHO_GROUPS = [
  { key: "core", label: "决定与动作", hint: "她这一轮想做什么、做成了没有" },
  { key: "tool", label: "工具与指令", hint: "调用了哪个工具 / 指令，拿回了什么" },
  { key: "mind", label: "记忆与回想", hint: "记忆写成什么样、主动回想翻到了什么" },
  { key: "schedule", label: "日程", hint: "日程什么时候被触发、她怎么改自己的日程" },
  { key: "sleep", label: "睡眠与保护", hint: "睡觉门禁、被叫醒、打断、兜底保护" },
  { key: "event", label: "事件与线索", hint: "遇上什么事、怎么判定、求助与后续" },
  { key: "misc", label: "图片 · 上下文 · 名片", hint: "看图、上下文管理、群名片变化" },
];

/** 日志页：事件类型 → 图标与中文名。 */
const LOG_TYPES = {
  reply: { icon: "💬", label: "回复（含推理草稿）" },
  plan: { icon: "🧠", label: "决策 / 计划" },
  action: { icon: "🎬", label: "执行动作" },
  action_start: { icon: "▶️", label: "开始持续动作" },
  action_done: { icon: "✅", label: "动作完成" },
  bot_message: { icon: "📣", label: "主动发言" },
  speech_decision: { icon: "💭", label: "想法与发言决定" },
  speech_result: { icon: "💬", label: "发言结果" },
  speech_decision_failed: { icon: "⚠️", label: "未形成有效发言决定" },
  user_message: { icon: "👤", label: "用户消息" },
  tool: { icon: "🔧", label: "工具调用" },
  move: { icon: "🚶", label: "移动" },
  schedule: { icon: "⏰", label: "日程到点" },
  skip: { icon: "⏭️", label: "被跳过" },
  nickname: { icon: "🪪", label: "群名片" },
  engagement: { icon: "🔇", label: "进入安静期" },
  extreme: { icon: "⚠️", label: "极端保护" },
  wake_up: { icon: "👋", label: "被叫醒" },
  interrupt: { icon: "✋", label: "打断" },
  cancel: { icon: "🛑", label: "按你说的停下" },
  vision: { icon: "🖼️", label: "图片内容" },
  recall_start: { icon: "💭", label: "回想开始" },
  recall_done: { icon: "📖", label: "想起了什么" },
  remember: { icon: "🗂️", label: "她主动记进通讯录" },
  drowsy: { icon: "😪", label: "困了（临睡期）" },
  goodnight: { icon: "🌙", label: "睡前晚安" },
  goodmorning: { icon: "☀️", label: "睡醒早安" },
  schedule_edit: { icon: "🗓️", label: "改日程" },
  command: { icon: "🧩", label: "触发指令" },
  command_call: { icon: "🧩", label: "触发指令" },
  command_result: { icon: "📤", label: "指令返回" },
  tool_call: { icon: "🔧", label: "调用工具" },
  tool_result: { icon: "📥", label: "工具返回" },
  mood_reset: { icon: "🌤️", label: "心情缓过来" },
  day_mood: { icon: "🌅", label: "今天的调子" },
  desire_push: { icon: "🫂", label: "想被碰一碰" },
  soothed: { icon: "🫂", label: "被安抚 / 被理解" },
  storm: { icon: "🌩️", label: "情绪上头 / 平复" },
  poke: { icon: "👉", label: "戳一戳" },
  search_sources: { icon: "🔗", label: "检索来源" },
  weather: { icon: "🌤️", label: "天气" },
  search: { icon: "🌐", label: "联网搜索" },
  event: { icon: "🎰", label: "遇到事件" },
  event_choice: { icon: "🌙", label: "事件抉择" },
  event_check: { icon: "🎲", label: "掷骰判定" },
  event_result: { icon: "📖", label: "事件结果" },
  help: { icon: "🆘", label: "求助与建议" },
  event_idle: { icon: "⏳", label: "挂起与收尾" },
  chain: { icon: "🔗", label: "动作链" },
  cold_start: { icon: "🌅", label: "冷启动" },
  bot_spoke: { icon: "🗣️", label: "发言等待回应" },
};

/** 扩展注册的事件类型（`/config` 里的 `debug_events`）：并进上面那张表。 */
let EXT_DEBUG_TYPES = [];
/** 扩展注册的调试类型在「调试输出」清单里长什么样（每种一行）。 */
let EXT_ECHO_CHOICES = [];
/** 它们各自归到哪一组（一个扩展一组）。 */
let EXT_ECHO_GROUPS = [];

function applyDebugEvents(rows) {
  EXT_DEBUG_TYPES = [];
  EXT_ECHO_CHOICES = [];
  EXT_ECHO_GROUPS = [];
  const byGroup = new Map();
  (Array.isArray(rows) ? rows : []).forEach((item) => {
    const key = String((item && item.type) || "").trim();
    if (!key) return;
    EXT_DEBUG_TYPES.push(key);
    if (!LOG_TYPES[key]) {
      LOG_TYPES[key] = {
        icon: String((item && item.icon) || "•"),
        label: String((item && item.label) || key),
      };
    }
    const owner = String((item && item.ext) || "扩展");
    const groupKey = `ext:${owner}`;
    if (!byGroup.has(groupKey)) {
      byGroup.set(groupKey, true);
      EXT_ECHO_GROUPS.push({
        key: groupKey,
        label: `扩展：${owner}`,
        hint: "扩展自己注册的调试类型：勾上就把它们也发到群里（完整 / 精简各选一次）。",
      });
    }
    EXT_ECHO_CHOICES.push({
      key,
      icon: String((item && item.icon) || "•"),
      label: String((item && item.label) || key),
      hint: String((item && item.hint) || "扩展注册的调试类型。"),
      group: groupKey,
    });
  });
}

const OPS = [
  { key: "+", label: "增加" },
  { key: "-", label: "减少" },
  { key: "=", label: "设为" },
  { key: "×", label: "乘以" },
];

const WEEKDAYS = [
  { key: "mon", label: "周一" },
  { key: "tue", label: "周二" },
  { key: "wed", label: "周三" },
  { key: "thu", label: "周四" },
  { key: "fri", label: "周五" },
  { key: "sat", label: "周六" },
  { key: "sun", label: "周日" },
];

const STATES = [
  { key: "idle", label: "空闲" },
  { key: "awakening", label: "刚醒" },
  { key: "sleeping", label: "睡觉" },
  { key: "napping", label: "小睡" },
  { key: "drowsy", label: "犯困了" },
  { key: "staring", label: "发呆" },
  { key: "searching", label: "上网" },
  { key: "reading", label: "看书" },
  { key: "walking", label: "移动中" },
  { key: "thinking", label: "沉思" },
  { key: "browsing", label: "翻消息中" },
];

/**
 * 状态显示名：内置状态用内置中文；动作自己写的「执行期间状态标识」
 * （例如 watching）用「<动作名>中」，实在认不出来才退回原样——
 * 状态页不该出现让人看不懂的英文标识。
 */
function stateLabelOf(stateId, data) {
  const key = String(stateId || "");
  if (!key) return "";
  const known = STATES.find((item) => item.key === key);
  if (known) return known.label;
  // 扩展给的（"兴奋中"这种）优先于任何推断
  const fromExtension = String((data && data.extension_status) || "").trim();
  if (fromExtension && key === String((data && data.state) || "")) return fromExtension;
  const action = (actions() || []).find(
    (item) => String((item.during || {}).state || "") === key,
  );
  if (action) return `${action.name || action.id}中`;
  return key;
}

const CATEGORIES = [
  { key: "instant", label: "瞬时动作", hint: "立刻完成，不占用时间（例如说话、抱抱）" },
  { key: "continuous", label: "持续动作", hint: "要占用一段时间，期间她的状态会变成「执行期间状态」（例如睡觉、看书、上网）" },
];

const LLM_LEVELS = [
  {
    key: "template",
    label: "模板",
    hint: "不调用大模型，直接发固定文案（最省钱）。适合「伸懒腰」这类固定小动作",
  },
  {
    key: "single",
    label: "单轮",
    hint: "让大模型说一句话。适合说话、抱抱、分享见闻",
  },
  {
    key: "tool",
    label: "工具型（旧版）",
    hint: "旧版能力：工具调用已经交回 AstrBot 原生 Agent，这类动作会被标成「旧版」并停用，只作迁移用。",
  },
  {
    key: "command",
    label: "指令触发（旧版）",
    hint: "旧版能力：插件不再代发指令，这类动作会被标成「旧版」并停用；要办事请让原生 Agent 调工具。",
  },
];

const TRIGGERS = [
  {
    key: "none",
    label: "什么都不做",
    hint: "动作做完即结束。工具 / 指令型动作看「工具结果回话」：打开则把结果交回大模型说一句，关闭则不开口。",
  },
  {
    key: "llm_followup",
    label: "让她接着说一句",
    hint: "把动作结果交给大模型，用她自己的人设说出来（例如搜索完把结果讲成见闻）",
  },
  {
    key: "schedule",
    label: "接着执行另一个日程",
    hint: "动作完成后立刻执行指定日程里的动作链",
  },
];

/** 图片转述提示词的占位文字：真正的默认值从后端 `/defaults` 取（core/defaults.py 一份）。 */
const DEFAULT_CAPTION_PROMPT =
  "你是群聊图片转述器……（留空即用内置默认，点标题右侧的 ↺ 可以看默认内容）";

const DEFAULT_CAPTION_RELATION_PROMPT =
  "你会拿到图片的文字转述和当前对话……（留空即用内置默认）";

const DEFAULT_FORWARD_PROMPT =
  "你在读一段被转发的聊天记录……（留空即用内置默认，点标题右侧的 ↺ 可以看默认内容）";

const TARGET_TYPES = [
  { key: "none", label: "自己 / 空间", hint: "动作只作用于她自己或环境，默认不发到群里" },
  { key: "user", label: "某个群友", hint: "动作的目标是人（例如抱抱、挥手）" },
  { key: "group", label: "整个群", hint: "动作面向所有人（例如说话、分享）" },
];

/** 一个动作挂了多个工具时的用法。 */
const TOOL_MODES = [
  { key: "sequence", label: "按顺序都调", hint: "装了的都调一遍，按顺序，结果合并（例如先搜索、再抓正文）" },
  { key: "fallback", label: "依次尝试", hint: "只用一个：按顺序挑第一个能用的，失败了换下一个" },
  { key: "smart", label: "智能选择", hint: "让辅助模型按她的意图挑一个（选择与补参数一次完成），失败就换下一个" },
];

/** 工具型动作的编排形态。 */
const TOOL_FLOWS = [
  {
    key: "simple",
    label: "直接调用",
    hint: "调完把结果交回给她说一句；多个工具按上面的「工具用法」执行。",
  },
  {
    key: "search",
    label: "联网检索",
    hint: "查东西专用：多条查询词 → 整理成带编号的证据 → 可选抓正文 → 不够再补查，她照着证据讲，不许编。",
  },
];

/** 检索深度。 */
const SEARCH_DEPTHS = [
  { key: "quick", label: "快查", hint: "只查一轮，不读正文、不补查。问一句立刻要答案时用。" },
  { key: "standard", label: "标准", hint: "查一轮 + 读前两篇正文 + 不够时补查一轮（默认）。" },
  { key: "deep", label: "深挖", hint: "至少读三篇、最多补查两轮，适合让她把一件事讲透。" },
];

const SCOPE_MODES = [
  { key: "global", label: "全局", hint: "任何地点都能做这个动作" },
  { key: "node", label: "仅特定地点", hint: "这个动作属于指定地点；她不在那儿时想用它，会被带过去再做" },
];

const EVENT_USABLE_MODES = [
  {
    key: "auto",
    label: "跟随规则",
    hint: "工具型 / 指令型动作可用；会主动往群里发东西的动作（分享那类）排除在外",
  },
  { key: "allow", label: "强制允许", hint: "即使不符合上面的规则，事件里也可以调用它" },
  { key: "deny", label: "事件中禁用", hint: "事件里不允许调用它" },
];

const DURATION_MODES = [
  { key: "fixed", label: "固定时长", hint: "每次都用同样的时长" },
  {
    key: "llm",
    label: "由大模型决定",
    hint: "把时长交给大模型在区间内自己定（例如「小睡一会儿」睡多久由她决定），超出区间会被自动夹住",
  },
];

const SCOPE_MODES_MEMORY = [
  { key: "group_persona", label: "群 + 人格（推荐）", hint: "同一个她在不同群里共享人格记忆，但不串群" },
  { key: "group", label: "只看本群", hint: "记忆严格限制在当前会话" },
  { key: "persona", label: "按人格共享", hint: "该人格在所有群的记忆都能想起" },
  { key: "global", label: "全局共享", hint: "所有会话共享记忆（慎用）" },
];

/* ================================================================== */
/* 基础工具                                                            */
/* ================================================================== */

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 统一的「这里还没有内容」：虚线框 + 图标 + 一句人话（+ 可选按钮）。
 * 各页的空状态长得一样，整页看起来才像做完的，而不是没加载出来。
 */
function emptyState(icon, text, buttons = []) {
  const box = el("div", "empty-state");
  if (icon) box.appendChild(el("div", "empty-icon", icon));
  box.appendChild(el("div", "empty-text", text));
  const usable = (buttons || []).filter(Boolean);
  if (usable.length) {
    const bar = el("div", "toolbar empty-actions");
    usable.forEach((item) => bar.appendChild(item));
    box.appendChild(bar);
  }
  return box;
}

/** 空状态里的「去某一页」按钮：点了就切过去。 */
function gotoButton(label, tab) {
  const button = el("button", "ghost small", label);
  button.type = "button";
  button.addEventListener("click", () => {
    const target = document.querySelector(`#tabs button[data-tab="${tab}"]`);
    if (target) target.click();
  });
  return button;
}

function option(value, label) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.remove("hidden");
  window.clearTimeout(toast._timer);
  toast._timer = window.setTimeout(() => node.classList.add("hidden"), 2600);
}

/**
 * 复制一段文本。
 * 插件页跑在沙箱 iframe 里，clipboard 权限不一定给，所以失败时退回"选中 + 复制"。
 */
function copyText(text) {
  const fallback = () => {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "readonly");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (error) {
      ok = false;
    }
    area.remove();
    toast(ok ? "已复制" : "复制失败：可以手动选中再复制");
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(text).then(() => toast("已复制"), fallback);
    return;
  }
  fallback();
}

/**
 * 让一个按钮进入"处理中"状态，返回恢复用的函数。

 * 那些要调模型的按钮（生成候选、出题、从聊天挑…）动辄几秒到几十秒，
 * 不置灰、不写"生成中"的话，用户看到的就是"点了没反应"。
 */
function busyButton(button, text = "处理中…") {
  if (!button) return () => {};
  const original = button.textContent;
  button.disabled = true;
  button.textContent = text;
  return () => {
    button.disabled = false;
    button.textContent = original;
  };
}

function setSaveState(text) {
  $("save-state").textContent = text || "";
}

/** 标记"有未保存的改动"（保存成功后会自动热加载）。 */
function markDirty() {
  ui.dirty = true;
  setSaveState("有未保存的改动");
  // 哪个标签页里改的，就在那个标签上点一个小圆点：
  // 分类以后最容易出的疏漏就是"在别的页改完，忘了保存"
  if (ui.settingsTab) ui.dirtyTabs.add(ui.settingsTab);
  renderSettingsTabs();
}

/** 当前性别对应的称呼：她 / 他 / ta。 */
function pronoun() {
  const gender = (ui.config.world && ui.config.world.gender) || "female";
  if (gender === "male") return "他";
  if (gender === "other") return "ta";
  return "她";
}

/**
 * 把编辑器界面上写死的「她」换成当前称呼。
 * 只处理自己写的说明文字；带 data-keep-text 的容器（记忆内容、状态、日志等）跳过，
 * 避免改动用户/模型产生的原文。
 */
function applyPronoun(root) {
  if (!root) return;
  const replacement = pronoun();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    let skip = false;
    // 一路查到最外层：data-keep-text 通常挂在列表容器上（如 #memory-list），
    // 而这里的 root 可能是刚插入的那一小块 DOM，所以不能在中途提前停。
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.dataset && parent.dataset.keepText) {
        skip = true;
        break;
      }
    }
    if (!skip) nodes.push(node);
  }
  nodes.forEach((node) => {
    const text = node.nodeValue;
    if (!text) return;
    // 只换界面文案里写死的「她」（默认称呼就是她）；
    // 「他」在用户自己的内容里到处都是（动作名「提醒他喝水」、群友说的话），不能动。
    const next = text.replace(/她/g, replacement);
    if (next !== text) node.nodeValue = next;
  });
}

/**
 * 表单是"点一下重绘一次"的，单次替换会漏掉之后新生成的文字，
 * 所以监听 DOM 变化，新增节点一出现就替换称呼。
 */
function watchPronoun() {
  const root = $("app");
  if (!root || watchPronoun._observer) return;
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === 1) applyPronoun(node);
        else if (node.nodeType === 3 && node.parentElement) applyPronoun(node.parentElement);
      });
    });
  });
  observer.observe(root, { childList: true, subtree: true });
  watchPronoun._observer = observer;
}

async function apiGet(endpoint, params = {}) {
  const query = { config_scope: ui.scope, ...params };
  if (ui.token) query.token = ui.token;
  return bridge.apiGet(endpoint, query);
}

async function apiPost(endpoint, body = {}) {
  const payload = { config_scope: ui.scope, ...body };
  if (ui.token) payload.token = ui.token;
  return bridge.apiPost(endpoint, payload);
}

/** 带悬停说明的问号图标。 */
function tipBox(text) {
  if (!text) return null;
  const span = el("span", "tip", "?");
  span.setAttribute("data-tip", text);
  span.setAttribute("title", text);
  return span;
}

function fieldHead(label, hint, onRestore) {
  const head = el("div", "field-head");
  head.appendChild(el("span", "", label));
  const tip = tipBox(hint);
  if (tip) head.appendChild(tip);
  if (onRestore) {
    // 「恢复默认」：默认文案来自后端（core/defaults.py），前端不复制一份
    const button = el("button", "icon-btn restore-btn", "↺");
    button.type = "button";
    button.title = "恢复成内置默认";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      onRestore();
    });
    head.appendChild(button);
  }
  return head;
}

/* ---- 通用表单控件（每个都支持 hint 悬停说明） ---- */

/**
 * 组合框：点一下就把候选列表展开，同时也允许直接输入新值。
 * （原生 datalist 要先打字才会展开，这里换成"点开即显示全部候选 + 输入即过滤"。）
 */
function comboField(label, value, options, onChange, opts = {}) {
  const wrapper = el("div", "field combo-field");
  wrapper.appendChild(fieldHead(label, opts.hint));
  const box = el("div", "combo");
  const input = document.createElement("input");
  input.type = "text";
  input.value = value ?? "";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  box.appendChild(input);

  const caret = el("button", "combo-caret", "▾");
  caret.type = "button";
  caret.title = "展开候选";
  box.appendChild(caret);

  const panel = el("div", "combo-panel hidden");
  box.appendChild(panel);
  wrapper.appendChild(box);

  const all = Array.from(new Set((options || []).map((item) => String(item))))
    .filter((item) => item)
    .sort();
  let cursor = -1;

  function visible() {
    const keyword = input.value.trim().toLowerCase();
    if (!keyword) return all;
    return all.filter((item) => item.toLowerCase().includes(keyword));
  }

  function commit(text) {
    input.value = text;
    onChange(text);
  }

  function close() {
    panel.classList.add("hidden");
    cursor = -1;
  }

  function draw() {
    const items = visible();
    panel.innerHTML = "";
    if (!items.length) {
      panel.appendChild(
        el(
          "div",
          "combo-empty",
          all.length ? "没有匹配的分组，直接输入就是新建一个" : "还没有别的分组，直接输入即可",
        ),
      );
    }
    items.forEach((item, index) => {
      const row = el("div", `combo-item${index === cursor ? " cursor" : ""}`, item);
      row.addEventListener("mousedown", (event) => {
        // mousedown 早于 input 的 blur，先抢下来再关面板
        event.preventDefault();
        commit(item);
        close();
      });
      panel.appendChild(row);
    });
    panel.classList.remove("hidden");
  }

  caret.addEventListener("mousedown", (event) => {
    event.preventDefault();
    if (panel.classList.contains("hidden")) draw();
    else close();
  });
  input.addEventListener("focus", draw);
  input.addEventListener("click", draw);
  input.addEventListener("input", () => {
    cursor = -1;
    draw();
  });
  input.addEventListener("change", () => commit(input.value.trim()));
  input.addEventListener("blur", () => window.setTimeout(close, 120));
  input.addEventListener("keydown", (event) => {
    const items = visible();
    if (event.key === "Escape") {
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!items.length) return;
      event.preventDefault();
      cursor = (cursor + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      draw();
      return;
    }
    if (event.key === "Enter" && cursor >= 0 && items[cursor]) {
      event.preventDefault();
      commit(items[cursor]);
      close();
    }
  });
  return wrapper;
}

function inputField(label, value, onChange, opts = {}) {
  const wrapper = el("label");
  if (opts.adv) wrapper.dataset.adv = "1";
  wrapper.appendChild(
    fieldHead(label, opts.hint, opts.onRestore
      ? () => {
          const text = String(opts.onRestore() ?? "");
          input.value = text;
          onChange(text);
          markDirty();
        }
      : null),
  );
  const input = document.createElement("input");
  input.type = opts.type || "text";
  if (opts.min !== undefined) input.min = opts.min;
  if (opts.max !== undefined) input.max = opts.max;
  if (opts.step !== undefined) input.step = opts.step;
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.list && opts.list.length) {
    const listId = `dl-${Math.random().toString(36).slice(2, 8)}`;
    const datalist = document.createElement("datalist");
    datalist.id = listId;
    opts.list.forEach((item) => datalist.appendChild(option(String(item), String(item))));
    wrapper.appendChild(datalist);
    input.setAttribute("list", listId);
  }
  input.value = value ?? "";
  input.addEventListener("change", () => onChange(input.value));
  if (opts.onInput) input.addEventListener("input", () => opts.onInput(input.value));
  wrapper.appendChild(input);
  return wrapper;
}

function textareaField(label, value, onChange, opts = {}) {
  const wrapper = el("label");
  if (opts.adv) wrapper.dataset.adv = "1";
  wrapper.appendChild(
    fieldHead(label, opts.hint, opts.onRestore
      ? () => {
          const text = String(opts.onRestore() ?? "");
          input.value = text;
          onChange(text);
          markDirty();
        }
      : null),
  );
  const input = document.createElement("textarea");
  input.value = value ?? "";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.rows) input.rows = opts.rows;
  input.addEventListener("change", () => onChange(input.value));
  wrapper.appendChild(input);
  return wrapper;
}

/** 一行里的小输入框（关系表 / 亲密度分级那种密集编辑用）。 */
function cellInput(value, onInput, opts = {}) {
  const input = document.createElement("input");
  input.type = opts.type || "text";
  input.value = value ?? "";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.min !== undefined) input.min = opts.min;
  if (opts.max !== undefined) input.max = opts.max;
  if (opts.step !== undefined) input.step = opts.step;
  if (opts.title) input.title = opts.title;
  if (opts.width) input.style.width = `${opts.width}px`;
  input.addEventListener("change", () => {
    onInput(input.value);
    markDirty();
  });
  return input;
}

function cellCheck(label, checked, onChange, title = "") {
  const wrap = el("label", "cell-check");
  if (title) wrap.title = title;
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = Boolean(checked);
  box.addEventListener("change", () => {
    onChange(box.checked);
    markDirty();
  });
  wrap.appendChild(box);
  wrap.appendChild(el("span", "", label));
  return wrap;
}

/** 一行里的小下拉框（关系表选档位这种"从固定几项里挑一个"用）。 */
function cellSelect(value, options, onChange, opts = {}) {
  const select = document.createElement("select");
  (options || []).forEach((item) => {
    select.appendChild(option(String(item.value), String(item.label)));
  });
  select.value = String(value ?? "");
  if (opts.title) select.title = opts.title;
  if (opts.width) select.style.width = `${opts.width}px`;
  select.addEventListener("change", () => {
    onChange(select.value);
    markDirty();
  });
  return select;
}

/**
 * 关系表：每行一种关系。以前是一整块 JSON，改一个上限都得对着括号数数。
 * 槽位决定"同类关系只能有一个"（例如 romance 槽位里男友和女友不能并存）。
 */
/* ==================== 「手感」滑块 ====================
 *
 * 新用户脑子里想的是"话多话少""粘不粘人"，不是 max_llm_text_per_hour。
 * 一个滑块 = 一组本来要一起调才自洽的字段（自主发言上限调高了、预算还卡着，
 * 行为就自相矛盾）。规矩：
 *
 * - **每个滑块管的字段互不重叠**，不然拖完 A 再拖 B，A 的效果就没了；
 * - **中间那档 = 内置默认值**，老用户拖到中间等于没改；
 * - 拖动只写它管的那几个字段，别的一律不碰；
 * - 明细摊开给用户看——只有滑块没有明细就是黑箱。
 */

const KNOB_LEVEL_NAMES = ["很低", "偏低", "标准", "偏高", "很高"];

const KNOBS = [
  {
    id: "chat_freq",
    label: "主动说话频率",
    hint: "她多久主动冒一次头（被叫到时的回话不算）。这是上限与倾向：具体说多少还看她心情和孤独感。",
    levels: [
      { "limits.max_autonomous_per_hour": 2, "limits.max_llm_text_per_hour": 8,
        "limits.max_llm_plan_per_hour": 4 },
      { "limits.max_autonomous_per_hour": 4, "limits.max_llm_text_per_hour": 14,
        "limits.max_llm_plan_per_hour": 7 },
      { "limits.max_autonomous_per_hour": 6, "limits.max_llm_text_per_hour": 20,
        "limits.max_llm_plan_per_hour": 10 },
      { "limits.max_autonomous_per_hour": 10, "limits.max_llm_text_per_hour": 30,
        "limits.max_llm_plan_per_hour": 16 },
      { "limits.max_autonomous_per_hour": 16, "limits.max_llm_text_per_hour": 45,
        "limits.max_llm_plan_per_hour": 24 },
    ],
  },
  {
    id: "clingy",
    label: "私聊粘人程度",
    hint: "她想你的速度、主动来找你的次数，以及她多想要人陪着贴着。",
    levels: [
      { "profile.miss_growth_per_min": 0.0005, "profile.miss_threshold": 0.8,
        "profile.miss_cooldown_min_minutes": 40,
        "profile.miss_cooldown_max_minutes": 120, "profile.miss_push_threshold": 0.9,
        "profile.miss_loneliness_weight": 0.4,
        "state_dynamics.desire_growth_per_min": 0.00012,
        "state_dynamics.desire_push_threshold": 0.9 },
      { "profile.miss_growth_per_min": 0.0008, "profile.miss_threshold": 0.7,
        "profile.miss_cooldown_min_minutes": 25,
        "profile.miss_cooldown_max_minutes": 90, "profile.miss_push_threshold": 0.8,
        "profile.miss_loneliness_weight": 0.6,
        "state_dynamics.desire_growth_per_min": 0.00018,
        "state_dynamics.desire_push_threshold": 0.85 },
      { "profile.miss_growth_per_min": 0.0012, "profile.miss_threshold": 0.6,
        "profile.miss_cooldown_min_minutes": 15,
        "profile.miss_cooldown_max_minutes": 60, "profile.miss_push_threshold": 0.70,
        "profile.miss_loneliness_weight": 0.8,
        "state_dynamics.desire_growth_per_min": 0.000231,
        "state_dynamics.desire_push_threshold": 0.75 },
      { "profile.miss_growth_per_min": 0.0018, "profile.miss_threshold": 0.5,
        "profile.miss_cooldown_min_minutes": 10,
        "profile.miss_cooldown_max_minutes": 45, "profile.miss_push_threshold": 0.6,
        "profile.miss_loneliness_weight": 1.0,
        "state_dynamics.desire_growth_per_min": 0.0003,
        "state_dynamics.desire_push_threshold": 0.65 },
      { "profile.miss_growth_per_min": 0.0026, "profile.miss_threshold": 0.4,
        "profile.miss_cooldown_min_minutes": 5,
        "profile.miss_cooldown_max_minutes": 30, "profile.miss_push_threshold": 0.5,
        "profile.miss_loneliness_weight": 1.2,
        "state_dynamics.desire_growth_per_min": 0.0004,
        "state_dynamics.desire_push_threshold": 0.55 },
    ],
  },
  {
    id: "verbosity",
    label: "一次说几句",
    hint: "单次回复的长度上限，以及说话太密的判定。调低她会更像群里随手打两行。",
    levels: [
      { "limits.max_messages_per_say": 1, "reply_style.dense_max_lines": 2,
        "reply_style.dense_window_minutes": 15 },
      { "limits.max_messages_per_say": 2, "reply_style.dense_max_lines": 3,
        "reply_style.dense_window_minutes": 12 },
      { "limits.max_messages_per_say": 3, "reply_style.dense_max_lines": 4,
        "reply_style.dense_window_minutes": 10 },
      { "limits.max_messages_per_say": 5, "reply_style.dense_max_lines": 6,
        "reply_style.dense_window_minutes": 8 },
      { "limits.max_messages_per_say": 6, "reply_style.dense_max_lines": 8,
        "reply_style.dense_window_minutes": 5 },
    ],
  },
  {
    id: "mood_swing",
    label: "情绪起伏",
    hint: "她多容易被逗乐、多容易被惹到，以及情绪回得多快。调高会更容易兴奋起来。",
    levels: [
      { "state_dynamics.chat_valence_cap": 0.02, "state_dynamics.chat_valence_daily_cap": 0.06,
        "state_dynamics.valence_decay_per_min": 0.022 },
      { "state_dynamics.chat_valence_cap": 0.035, "state_dynamics.chat_valence_daily_cap": 0.1,
        "state_dynamics.valence_decay_per_min": 0.018 },
      { "state_dynamics.chat_valence_cap": 0.05, "state_dynamics.chat_valence_daily_cap": 0.15,
        "state_dynamics.valence_decay_per_min": 0.014 },
      { "state_dynamics.chat_valence_cap": 0.08, "state_dynamics.chat_valence_daily_cap": 0.25,
        "state_dynamics.valence_decay_per_min": 0.010 },
      { "state_dynamics.chat_valence_cap": 0.12, "state_dynamics.chat_valence_daily_cap": 0.4,
        "state_dynamics.valence_decay_per_min": 0.006 },
    ],
  },
  {
    id: "life_rich",
    label: "生活丰富度",
    hint: "她一个人待着时遇上事的多少。调高更热闹（也更费模型），调低更像安静过日子。",
    levels: [
      { "events.micro_per_hour": 0.3, "events.small_per_hour": 0.1,
        "events.big_per_hour": 0.01, "events.min_gap_minutes": 120 },
      { "events.micro_per_hour": 0.6, "events.small_per_hour": 0.2,
        "events.big_per_hour": 0.015, "events.min_gap_minutes": 60 },
      { "events.micro_per_hour": 1, "events.small_per_hour": 0.3,
        "events.big_per_hour": 0.02, "events.min_gap_minutes": 30 },
      { "events.micro_per_hour": 2, "events.small_per_hour": 0.6,
        "events.big_per_hour": 0.04, "events.min_gap_minutes": 15 },
      { "events.micro_per_hour": 4, "events.small_per_hour": 1.2,
        "events.big_per_hour": 0.08, "events.min_gap_minutes": 5 },
    ],
  },
  {
    id: "whimsy",
    label: "任性度",
    hint: "她有多凭性子来：调高会让这一轮更多交给大模型自由发挥，情绪上头更久，也爱随手拍张照。",
    levels: [
      { "decider.llm_rate_min": 0.01, "decider.llm_rate_max": 0.15,
        "state_dynamics.mood_override_duration": 180, "events.photo_chance": 0.1,
        "events.genre_cooldown_minutes": 480 },
      { "decider.llm_rate_min": 0.03, "decider.llm_rate_max": 0.28,
        "state_dynamics.mood_override_duration": 360, "events.photo_chance": 0.2,
        "events.genre_cooldown_minutes": 300 },
      { "decider.llm_rate_min": 0.05, "decider.llm_rate_max": 0.4,
        "state_dynamics.mood_override_duration": 600, "events.photo_chance": 0.3,
        "events.genre_cooldown_minutes": 180 },
      { "decider.llm_rate_min": 0.09, "decider.llm_rate_max": 0.55,
        "state_dynamics.mood_override_duration": 900, "events.photo_chance": 0.45,
        "events.genre_cooldown_minutes": 90 },
      { "decider.llm_rate_min": 0.15, "decider.llm_rate_max": 0.75,
        "state_dynamics.mood_override_duration": 1500, "events.photo_chance": 0.6,
        "events.genre_cooldown_minutes": 30 },
    ],
  },
  {
    id: "memory_diligence",
    label: "画像详略",
    hint: "人物资料整理得多勤、一次处理多少内容。生活经历会独立记录。",
    levels: [
      { "profile.digest_chars": 40, "profile.digest_limit": 3,
        "context.chat_answered_lines": 25 },
      { "profile.digest_chars": 50, "profile.digest_limit": 4,
        "context.chat_answered_lines": 32 },
      { "profile.digest_chars": 60, "profile.digest_limit": 5,
        "context.chat_answered_lines": 40 },
      { "profile.digest_chars": 80, "profile.digest_limit": 7,
        "context.chat_answered_lines": 50 },
      { "profile.digest_chars": 100, "profile.digest_limit": 10,
        "context.chat_answered_lines": 60 },
    ],
  },
];

function getPath(obj, path) {
  return String(path)
    .split(".")
    .reduce((node, key) => (node == null ? undefined : node[key]), obj);
}

function setPath(obj, path, value) {
  const keys = String(path).split(".");
  let node = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (node[keys[i]] == null || typeof node[keys[i]] !== "object") node[keys[i]] = {};
    node = node[keys[i]];
  }
  node[keys[keys.length - 1]] = value;
}

/** 这一档写在配置里的位置（1~5）；没记过就是标准档。 */
function knobLevel(world, knob) {
  const stored = Number(((world.ui_knobs || {})[knob.id] || 3));
  return Math.min(5, Math.max(1, Number.isFinite(stored) ? stored : 3));
}

/** 用户是不是在这一档上手动改过字段（改过就把滑块旁标一句，别让人以为是滑块没生效）。 */
function knobTouched(world, knob) {
  const values = knob.levels[knobLevel(world, knob) - 1];
  return Object.keys(values).some((path) => Number(getPath(world, path)) !== Number(values[path]));
}

function applyKnobLevel(world, knob, level) {
  const values = knob.levels[Math.min(5, Math.max(1, level)) - 1];
  Object.keys(values).forEach((path) => setPath(world, path, values[path]));
}

/**
 * 配置字段的中文人话。
 *
 * 说明文字只有后端一份（core/models.py 的 FIELD_LABELS，跟着 /defaults 一起下发），
 * 前端不另抄一张表；取不到就退回字段路径，至少不会显示成空的。
 */
function fieldLabel(path) {
  const map = (ui.defaults && ui.defaults.field_labels) || {};
  return map[path] || path;
}

/** 「手感」滑块：向导和全局设置共用同一块。 */
function knobEditor(world, onChange) {
  world.ui_knobs = world.ui_knobs || {};
  const box = el("div", "full knob-box");
  KNOBS.forEach((knob) => {
    const row = el("div", "knob-row");
    const head = el("div", "knob-head");
    head.appendChild(el("span", "knob-label", knob.label));
    const levelText = el("span", "knob-level", "");
    const touched = el("span", "knob-touched", "");
    head.appendChild(touched);
    head.appendChild(levelText);
    row.appendChild(head);

    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "1";
    slider.max = "5";
    slider.step = "1";
    slider.value = String(knobLevel(world, knob));
    slider.className = "knob-slider";
    row.appendChild(slider);

    const detail = document.createElement("details");
    detail.className = "knob-detail";
    const summary = document.createElement("summary");
    summary.appendChild(el("span", "", "会改哪些参数"));
    detail.appendChild(summary);
    const body = el("div", "knob-detail-body");
    detail.appendChild(body);
    row.appendChild(detail);
    if (knob.hint) row.appendChild(el("p", "muted knob-hint", knob.hint));
    if (knob.id === "chat_freq") {
      row.appendChild(
        el(
          "p",
          "muted knob-hint knob-off-note",
          "最低档只是「很克制」，不是关闭。想让她完全不自主搭话，请用右上角的「全局自主搭话」开关；"
            + "生活继续推进，主动发言与生活分享还需要白名单授权。",
        ),
      );
    }

    function draw() {
      const level = knobLevel(world, knob);
      slider.value = String(level);
      levelText.textContent = `${KNOB_LEVEL_NAMES[level - 1]}（${level}/5）`;
      const values = knob.levels[level - 1];
      body.innerHTML = "";
      Object.keys(values).forEach((path) => {
        const now = Number(getPath(world, path));
        const want = Number(values[path]);
        const changed = now !== want;
        const item = el("div", "knob-detail-row");
        const nameCell = el("div", "knob-detail-name");
        nameCell.appendChild(el("span", "", fieldLabel(path)));
        nameCell.appendChild(el("code", "knob-detail-path", path));
        item.appendChild(nameCell);
        item.appendChild(el("span", "", `${want}`));
        if (changed) {
          item.appendChild(el("span", "muted", `（现在是 ${now}）`));
        }
        body.appendChild(item);
      });
      touched.textContent = knobTouched(world, knob) ? "已手动调整" : "";
    }

    slider.addEventListener("input", () => {
      world.ui_knobs[knob.id] = Number(slider.value);
      applyKnobLevel(world, knob, Number(slider.value));
      markDirty();
      draw();
      if (typeof onChange === "function") onChange();
    });
    draw();
    box.appendChild(row);
  });
  return box;
}

/**
 * 可折叠的编辑块：平时收成一行摘要，点开才铺开改。
 *
 * 「关系表 / 亲密度分级」一屏放不下，又一年改不了几次——不该让它们把整页撑成一堵墙。
 * 标题仍然走 ``fieldHead``，所以设置搜索照样搜得到。
 */
function foldEditor(title, hint) {
  const box = el("details", "full fold-editor");
  const summary = document.createElement("summary");
  summary.appendChild(fieldHead(title, hint));
  const note = el("span", "fold-note muted", "");
  summary.appendChild(note);
  box.appendChild(summary);
  box._note = note;
  return box;
}

/** Relationships and their own progression conditions. */
function bondsEditor(world) {
  world.profile = world.profile || {};
  if (!Array.isArray(world.profile.bonds)) world.profile.bonds = [];
  const box = foldEditor("关系表", "一行一种关系：槽位、亲密度区间、别名都在这儿改。");
  box.appendChild(pillsField(
    "自动发展普通友谊", world.profile.relationship_auto_enabled === false ? "off" : "on",
    [{key: "on", label: "开", hint: "按各普通关系的交谈日期与好感条件逐渐发展。"},
      {key: "off", label: "关", hint: "保留已有关系，暂停按日期与好感推进。"}],
    value => {world.profile.relationship_auto_enabled = value === "on"; markDirty();}, {},
  ));
  const complete = ordinaryRelationshipCompletionButton({profile: world.profile, preset: ui.defaults.friendship_preset, el,
    onApplied: () => {markDirty(); renderSettings(); toast("已补齐普通关系，请保存");}, onError: toast});
  if (complete) box.appendChild(complete);
  box.appendChild(
    el(
      "p",
      "muted",
      "每行一种关系。槽位相同的算一类（例如 romance 里男友和女友不能并存）。"
        + "「最低 / 最高档」是这个关系对应的亲密度区间：绑定男友之后，"
        + "让相处方式和关系一致；生效档位 = 好感给的档位，"
        + "先被最低档抬起、再被最高档压下；绑上的那一刻好感也会被抬到最低档的下边界"
        + "（已经更高的不动）。允许越过上限时，可随好感继续发展，但身份不变。特殊关系的自然形成默认关闭。",
    ),
  );
  const levelOptions = (world.profile.levels || [])
    .map((item, index) => ({ value: String(index), label: `${index} · ${item.name || "未命名"}` }));

  // 新认识的人默认挂哪一条关系：只认一个来源（profile.default_bond），
  // 跟"第一次见到他先挂什么"用的是同一个字段。
  const defaultRow = el("div", "list-row");
  defaultRow.appendChild(el("span", "muted", "新认识的人默认是"));
  const defaultSelect = document.createElement("select");
  (world.profile.bonds || []).forEach((item) => {
    defaultSelect.appendChild(option(String(item.name || ""), String(item.name || "（无名）")));
  });
  const fallbackName = String((world.profile.bonds[0] || {}).name || "");
  defaultSelect.value = String(world.profile.default_bond || fallbackName);
  defaultSelect.title = "第一次见到一个人时先给他这条关系；只能有一条";
  defaultSelect.setAttribute("aria-label", "新认识的人默认关系");
  defaultSelect.addEventListener("change", () => {
    setInitialRelationship(world.profile, defaultSelect.value);
    markDirty();
  });
  defaultRow.appendChild(defaultSelect);
  box.appendChild(defaultRow);
  const rows = el("div", "list-editor-rows");
  box.appendChild(rows);

  function redraw() {
    rows.innerHTML = "";
    const groups = relationshipGroups(world.profile, ui.defaults.friendship_preset);
    box._note.textContent = groups.map(group => `${group.label} ${group.items.length}`).join(" · ");
    const syncDefault = () => {
      defaultSelect.replaceChildren(...world.profile.bonds.map(item => option(item.name || "", item.name || "（无名）")));
      defaultSelect.value = world.profile.default_bond || "";
    };
    syncDefault();
    for (const group of groups) {
      if (!group.items.length) continue;
      const section = el("section", "relationship-group"); section.dataset.kind = group.kind;
      const heading = el("h4", "relationship-group-title");
      heading.append(el("span", "", group.label), el("small", "muted", `${group.items.length} 种`));
      section.append(heading); rows.append(section);
      group.items.forEach(({bond: item}) => {
        const row = el("div", "list-row");
        row.appendChild(
          cellInput(item.name || "", value => {renameRelationship(world.profile, item, value); syncDefault();}, {
            placeholder: "名称",
            width: 72,
          }),
        );
        row.appendChild(
          cellInput(item.slot || "", (value) => (item.slot = value), {
            placeholder: "槽位",
            title: "同类关系靠槽位判重：槽位相同的只能有一个",
            width: 84,
          }),
        );
        row.appendChild(cellInput(item.group || "", value => (item.group = value), {
          placeholder: "替代组", width: 84, title: "同一人、同组只保留一种关系；留空可并存",
        }));
        row.appendChild(cellCheck("自然形成", item.auto_form, value => (item.auto_form = value), "允许模型根据真实相处确立；关闭后只能管理员设置"));
        row.appendChild(cellCheck("允许越过上限", item.allow_boundary_crossing,
          value => (item.allow_boundary_crossing = value), "好感可超出通常距离上限；不会自动改变身份或取消动作边界"));
        row.appendChild(
          el("span", "muted", "最低"),
        );
        row.appendChild(
          cellSelect(item.floor ?? 0, levelOptions, (value) => (item.floor = num(value)), {
            title: "这个关系至少到哪一档（关系本身就是一种态度）",
            width: 112,
          }),
        );
        row.appendChild(
          el("span", "muted", "最高"),
        );
        row.appendChild(
          cellSelect(item.cap ?? 0, levelOptions, (value) => (item.cap = num(value)), {
            title: "通常距离上限；允许越过上限时可随好感继续发展",
            width: 112,
          }),
        );
        row.appendChild(
          cellInput((item.aliases || []).join("，"), (value) => {
            setRelationshipAliases(world.profile, item, value
              .split(/[，,]/)
              .map((one) => one.trim())
              .filter(Boolean));
          }, { placeholder: "别名，逗号分隔", width: 130 }),
        );
        row.appendChild(
          cellCheck("唯一", item.unique, value => {item.unique = value; redraw();}, "同槽位在当前生活组中只能有一人"),
        );
        row.appendChild(
          cellCheck("负面", item.negative, value => {item.negative = value; redraw();}, "负面关系：不惦记、不主动"),
        );
        const del = el("button", "icon-btn", "✕");
        del.type = "button";
        del.title = "删掉这种关系";
        del.addEventListener("click", () => {
          removeRelationship(world.profile, item);
          markDirty();
          redraw();
        });
        row.appendChild(del);
        section.appendChild(row);
        const options = el("div", "relationship-options");
        options.append(relationshipPromptEditor({item, kind: "关系", el, onChange: markDirty}));
        if (group.kind === "ordinary") {
          const growth = relationshipStageEditor({profile: world.profile, bond: item, preset: ui.defaults.friendship_preset,
            el, onChange: markDirty, onError: toast});
          if (growth) options.append(growth);
        }
        section.append(options);
      });
    }
    const add = el("button", "small ghost", "＋ 加一种关系");
    add.type = "button";
    add.addEventListener("click", () => {
      world.profile.bonds.push({
        name: "新关系",
        slot: "",
        cap: 3,
        aliases: [],
      });
      markDirty();
      redraw();
    });
    rows.appendChild(add);
  }
  redraw();
  box.appendChild(
    el(
      "p",
      "hint-line",
      "关系表字段：name（关系名）/ slot（槽位，同槽互斥）/ floor 与 cap（这个关系的" +
        "亲密度区间，都填分级表的下标）/ group（同类关系，同一个人身上只留一条，例如群友 / " +
        "朋友 / 闺蜜 / 男友 / 女友 都是 close；留空 = 能和别的并存）/ unique（只能有一个）/ " +
        "negative（负面关系）/ aliases（别名）。默认初始关系在表头那个下拉里选，只有一条。",
    ),
  );
  return box;
}

/**
 * 相处距离：好感区间，以及可选的额外说明和动作边界。
 *
 * 每一档自己也是一行摘要（点开才铺开改）——七八档全摊开就是一整屏。
 */
function levelsEditor(world) {
  world.profile = world.profile || {};
  if (!Array.isArray(world.profile.levels)) world.profile.levels = [];
  const box = foldEditor("亲密度分级", "按好感度描述相处距离；具体言行遵循原有人设，额外说明可选。");
  box.appendChild(pillsField(
    "补充熟悉程度描述", world.profile.familiarity_descriptions_enabled === true ? "on" : "off",
    [{key: "on", label: "开", hint: "仅补充当前档位的简短熟悉程度，不规定性格或行为。"},
      {key: "off", label: "关", hint: "默认关闭，沿用原有关系上下文；保存的短描述保留。"}],
    value => {world.profile.familiarity_descriptions_enabled = value === "on"; markDirty(); renderSettings();},
    {hint: "已有自定义说明与动作边界按原规则使用。"},
  ));
  const preset = el("button", "small ghost", "使用十档相处方案");
  preset.type = "button";
  preset.addEventListener("click", async () => {
    if (!await confirmDialog({title: "使用十档相处方案", danger: false,
      message: DETAILED_LEVELS.map(level => level.name).join(" → ")
        + "。将替换档位、熟悉程度描述和动作边界，并换算各关系的上下限；熟悉程度开关保持当前选择，额外说明默认留空。现有关系、好感和自然形成开关保留，保存后生效。",
      confirmText: "应用到草稿"})) return;
    applyDetailedLevels(world.profile);
    markDirty();
    renderSettings();
  });
  box.appendChild(preset);
  box.appendChild(
    el(
      "p",
      "muted",
      "档位只描述当前相处距离，不规定撒娇、吃醋或说话方式；具体表现遵循原有人设和情境。"
        + "需要时展开「额外说明」补充；明确配置的行为边界仍然生效。点一条展开编辑。",
    ),
  );
  const rows = el("div", "list-editor-rows");
  box.appendChild(rows);

  function redraw() {
    rows.innerHTML = "";
    box._note.textContent = world.profile.levels.length
      ? `${world.profile.levels.length} 档 · 点开编辑`
      : "还没有分档";
    world.profile.levels.forEach((item, index) => {
      const card = el("details", "list-card level-card");
      const head = el("summary", "level-head");
      const title = el("b", "level-name", "");
      const range = el("span", "muted", "");
      head.appendChild(title);
      head.appendChild(range);
      card.appendChild(head);
      const syncHead = () => {
        title.textContent = item.name || "未命名";
        range.textContent = `好感 ${levelNum(item.min_affinity)} ~ ${levelNum(item.max_affinity)}`;
      };

      const body = el("div", "level-body");
      const edit = el("div", "list-row");
      edit.appendChild(
        cellInput(item.name || "", (value) => {
          item.name = value;
          syncHead();
        }, {
          placeholder: "档位名",
          width: 72,
        }),
      );
      edit.appendChild(el("span", "muted", "好感"));
      edit.appendChild(
        cellInput(item.min_affinity ?? 0, (value) => {
          item.min_affinity = num(value);
          syncHead();
        }, {
          type: "number",
          min: -100,
          max: 100,
          width: 64,
        }),
      );
      edit.appendChild(el("span", "muted", "~"));
      edit.appendChild(
        cellInput(item.max_affinity ?? 0, (value) => {
          item.max_affinity = num(value);
          syncHead();
        }, {
          type: "number",
          min: -100,
          max: 100,
          width: 64,
        }),
      );
      const del = el("button", "icon-btn", "✕");
      del.type = "button";
      del.title = "删掉这一档";
      del.addEventListener("click", () => {
        world.profile.levels.splice(index, 1);
        for (const bond of world.profile.bonds || []) {
          for (const field of ["floor", "cap"]) {
            const value = Number(bond[field] || 0);
            bond[field] = Math.max(0, value >= index ? value - 1 : value);
          }
        }
        markDirty();
        renderSettings();
      });
      edit.appendChild(del);
      body.appendChild(edit);

      body.appendChild(familiarityDescriptionEditor({item, el, onChange: markDirty}));
      body.appendChild(relationshipPromptEditor({item, kind: "档位", el, onChange: markDirty}));

      body.appendChild(relationshipBoundaryEditor({item, actions: world.actions || [], el, onChange: markDirty}));
      card.appendChild(body);
      rows.appendChild(card);
      syncHead();
    });
    const add = el("button", "small ghost", "＋ 加一档");
    add.type = "button";
    add.addEventListener("click", () => {
      world.profile.levels.push({
        name: "新档位",
        min_affinity: 0,
        max_affinity: 10,
        deny: [],
        prompt: "",
      });
      markDirty();
      redraw();
    });
    rows.appendChild(add);
  }
  redraw();
  box.appendChild(
    el(
      "p",
      "hint-line",
      "每档设置名称与好感区间即可。额外说明和动作边界均可留空；需要限制时按动作名称搜索勾选。",
    ),
  );
  box.appendChild(
    el(
      "p",
      "hint-line",
      "生效亲密度 = 好感度达到的档位，先被关系的「最低档」抬起、再被「最高档」压下：" +
        "这是相处距离的数值范围，不代表必须采取某种亲昵行为；言行仍由人设和情境决定。改完点右上角「保存」。",
    ),
  );
  return box;
}

/** 摘要行里显示的好感数字：空值当 0，别让摘要出现 "undefined"。 */
function levelNum(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(parsed) : "0";
}

function splitIds(value) {
  return String(value || "")
    .split(/[，,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function selectField(label, value, choices, onChange, opts = {}) {
  const wrapper = el("label");
  if (opts.adv) wrapper.dataset.adv = "1";
  wrapper.appendChild(fieldHead(label, opts.hint));
  const node = document.createElement("select");
  node.setAttribute("aria-label", label);
  choices.forEach((choice) => {
    const [choiceValue, choiceLabel] =
      typeof choice === "object" ? [choice.key, choice.label] : choice;
    node.appendChild(option(choiceValue, choiceLabel));
  });
  node.value = value ?? "";
  node.addEventListener("change", () => onChange(node.value));
  wrapper.appendChild(node);
  return wrapper;
}

function checkboxField(label, checked, onChange, opts = {}) {
  const wrapper = el("label", "inline");
  if (opts.adv) wrapper.dataset.adv = "1";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("aria-label", label);
  input.checked = !!checked;
  input.addEventListener("change", () => onChange(input.checked));
  wrapper.appendChild(input);
  wrapper.appendChild(el("span", "", label));
  const tip = tipBox(opts.hint);
  if (tip) wrapper.appendChild(tip);
  return wrapper;
}

/** 单选按钮组（比下拉更直观）。 */
function pillsField(label, value, choices, onChange, opts = {}) {
  const wrapper = el("div", "field");
  if (opts.adv) wrapper.dataset.adv = "1";
  wrapper.appendChild(fieldHead(label, opts.hint));
  const row = el("div", "pill-row");
  choices.forEach((choice) => {
    const button = el("button", `pill${choice.key === value ? " on" : ""}`, choice.label);
    button.type = "button";
    if (choice.hint) {
      button.setAttribute("data-tip", choice.hint);
      button.setAttribute("title", choice.hint);
    }
    button.addEventListener("click", () => onChange(choice.key));
    row.appendChild(button);
  });
  wrapper.appendChild(row);
  return wrapper;
}

/** 「调试输出」：按用途分块列出，想发哪几类就勾哪几类。 */
function echoTypesField(world) {
  const wrapper = el("div", "field echo-field");
  wrapper.appendChild(
    fieldHead(
      "调试输出",
      "把群里本来看不见的事作为消息发出来，用来排查「她为什么这么做」。\n" +
        "只补上听不到的部分：她自己说过的话照常只发一次，不会重复。\n" +
        "一个都不勾 = 关闭调试输出。\n" +
        "这些消息不会被当成「她说的话」：不进聊天上下文、不计无人回应保护、不影响数值。",
    ),
  );

  /** 每个类型各自的显示方式：关（不在表里）/ 完整 full / 精简 compact。 */
  const modes = () => {
    const table =
      world.echo_modes && typeof world.echo_modes === "object" ? world.echo_modes : {};
    if (Object.keys(table).length) return table;
    // 老配置（勾选列表 + 全局精简）在页面里直接迁过来
    const migrated = {};
    (Array.isArray(world.echo_types) ? world.echo_types : []).forEach((name) => {
      migrated[name] = world.echo_compact ? "compact" : "full";
    });
    world.echo_modes = migrated;
    return migrated;
  };
  const chosen = () => Object.keys(modes());
  const setMode = (key, value) => {
    const table = { ...modes() };
    if (!value || value === "off") delete table[key];
    else table[key] = value;
    world.echo_modes = table;
  };
  const nextMode = (key) => {
    const now = modes()[key];
    if (now === "full") return "compact";
    if (now === "compact") return "off";
    return "full";
  };
  const MODE_LABELS = { full: "完整", compact: "精简" };

  /** 常用的一批：排查"她为什么这么做"最需要的几类。 */
  const COMMON_ECHO_TYPES = [
    "plan",
    "action_start",
    "action_done",
    "action",
    "search",
    "tool_call",
    "tool_result",
    "skip",
  ];

  const toolbar = el("div", "echo-toolbar");
  const counted = el(
    "span",
    "hint",
    `已选 ${chosen().length} / ${ECHO_TYPE_CHOICES.length} 类`,
  );
  const buttons = el("div", "row-item");
  const quick = [
    ["全选（完整）", () => setAll("full", true)],
    ["常用", () => setAll("full", false, COMMON_ECHO_TYPES)],
    ["清空", () => setAll("off")],
  ];
  function setAll(mode, everything, only = null) {
    const table = {};
    if (mode !== "off") {
      ECHO_TYPE_CHOICES.forEach((item) => {
        if (everything || (only || []).includes(item.key)) table[item.key] = mode;
      });
    }
    world.echo_modes = table;
  }
  quick.forEach(([text, run]) => {
    const button = el("button", "ghost", text);
    button.type = "button";
    button.addEventListener("click", () => {
      run();
      renderSettings();
    });
    buttons.appendChild(button);
  });
  toolbar.appendChild(counted);
  toolbar.appendChild(buttons);

  /** 每一类一个可点的小卡片：图标 + 名字，说明放在悬停提示里。 */
  const typeButton = (choice) => {
    const mode = modes()[choice.key] || "";
    const box = el("button", `echo-chip${mode ? " on" : ""}`);
    box.type = "button";
    box.appendChild(el("span", "echo-icon", choice.icon));
    box.appendChild(el("span", "", choice.label));
    if (mode) box.appendChild(el("span", "echo-mode", MODE_LABELS[mode] || mode));
    const tip = `${choice.hint || ""}\n点一下切换：关 → 完整 → 精简。`;
    box.setAttribute("data-tip", tip.trim());
    box.setAttribute("title", tip.trim());
    box.addEventListener("click", () => {
      setMode(choice.key, nextMode(choice.key));
      markDirty();
      renderSettings();
    });
    return box;
  };

  const groups = el("div", "echo-groups");
  // 扩展注册的类型排在最后，一个扩展一组
  const allGroups = [...ECHO_GROUPS, ...EXT_ECHO_GROUPS];
  const allChoices = [...ECHO_TYPE_CHOICES, ...EXT_ECHO_CHOICES];
  allGroups.forEach((group) => {
    const items = allChoices.filter((item) => (item.group || "core") === group.key);
    if (!items.length) return;
    const block = el("div", "echo-group");
    const head = el("div", "echo-group-head");
    const title = el("span", "echo-group-title", group.label);
    if (group.hint) {
      title.setAttribute("data-tip", group.hint);
      title.setAttribute("title", group.hint);
    }
    head.appendChild(title);
    const table = modes();
    const onCount = items.filter((item) => table[item.key]).length;
    head.appendChild(el("span", "hint", `${onCount}/${items.length}`));
    const toggle = el("button", "ghost tiny", onCount === items.length ? "取消本组" : "全选本组");
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const keys = items.map((item) => item.key);
      const next = { ...modes() };
      keys.forEach((key) => {
        if (onCount === items.length) delete next[key];
        else next[key] = "full";
      });
      world.echo_modes = next;
      renderSettings();
    });
    head.appendChild(toggle);
    block.appendChild(head);
    const row = el("div", "echo-grid");
    items.forEach((item) => row.appendChild(typeButton(item)));
    block.appendChild(row);
    groups.appendChild(block);
  });

  wrapper.appendChild(toolbar);
  wrapper.appendChild(
    el(
      "p",
      "muted",
      "点一个类型切换显示方式：关 → 完整（带参数与结果）→ 精简（只留要点）。",
    ),
  );
  wrapper.appendChild(groups);
  return wrapper;
}

/** 自由文本的标签编辑：加一个删一个，不用手写逗号分隔。 */
function tagField(label, values, onChange, opts = {}) {
  const wrapper = el("div", "field");
  wrapper.appendChild(fieldHead(label, opts.hint));
  let current = Array.isArray(values) ? values.slice() : [];
  const list = el("div", "pill-row");

  const emit = () => onChange(current.slice());

  const paint = () => {
    list.innerHTML = "";
    current.forEach((word, index) => {
      const chip = el("span", "pill on");
      chip.appendChild(el("span", "", String(word)));
      const remove = el("button", "ghost", "×");
      remove.type = "button";
      remove.title = "删掉这个词";
      remove.style.padding = "0 4px";
      remove.addEventListener("click", () => {
        current = current.slice();
        current.splice(index, 1);
        emit();
        paint();
      });
      chip.appendChild(remove);
      list.appendChild(chip);
    });
    if (!current.length) {
      list.appendChild(el("span", "hint", opts.emptyText || "（还没有，下面加一个）"));
    }
  };

  const row = el("div", "row-item");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "grow";
  input.placeholder = opts.placeholder || "输入内容后按回车";
  const add = () => {
    const word = input.value.trim();
    input.value = "";
    if (!word || current.includes(word)) return;
    current = current.concat([word]);
    emit();
    paint();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  });
  const button = el("button", "ghost", "添加");
  button.type = "button";
  button.addEventListener("click", add);
  row.appendChild(input);
  row.appendChild(button);

  wrapper.appendChild(list);
  wrapper.appendChild(row);
  paint();
  return wrapper;
}

/** 时长输入：数字 + 单位（内部统一按秒存储）。 */
function timeField(label, seconds, onChange, opts = {}) {
  const wrapper = el("div", "field");
  wrapper.appendChild(fieldHead(label, opts.hint));
  const row = el("div", "row-item");
  const total = Math.max(0, num(seconds));
  let unit = "second";
  let value = total;
  if (total >= 3600 && total % 3600 === 0) {
    unit = "hour";
    value = total / 3600;
  } else if (total >= 60 && total % 60 === 0) {
    unit = "minute";
    value = total / 60;
  }
  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.className = "w-md";
  input.value = value;
  const unitSelect = document.createElement("select");
  unitSelect.className = "w-md";
  unitSelect.appendChild(option("second", "秒"));
  unitSelect.appendChild(option("minute", "分钟"));
  unitSelect.appendChild(option("hour", "小时"));
  unitSelect.value = unit;
  const emit = () => {
    const factor = unitSelect.value === "hour" ? 3600 : unitSelect.value === "minute" ? 60 : 1;
    onChange(Math.max(0, Math.round(num(input.value) * factor)));
  };
  input.addEventListener("change", emit);
  unitSelect.addEventListener("change", () => {
    // 切换单位时保持"读起来一样"的数值，避免 30 分钟变成 30 小时
    const factor = unitSelect.value === "hour" ? 3600 : unitSelect.value === "minute" ? 60 : 1;
    const previous = unitSelect.dataset.previous === "hour" ? 3600 : unitSelect.dataset.previous === "minute" ? 60 : 1;
    input.value = Math.round((num(input.value) * previous) / factor);
    unitSelect.dataset.previous = unitSelect.value;
    emit();
  });
  unitSelect.dataset.previous = unit;
  row.appendChild(input);
  row.appendChild(unitSelect);
  wrapper.appendChild(row);
  return wrapper;
}

/* ================================================================== */
/* 两列多选弹窗                                                        */
/* ================================================================== */

let pickerState = null;

function openPicker({
  title,
  hint = "",
  items,
  selected = [],
  multi = true,
  col1 = "名称",
  col2 = "说明",
  onConfirm,
  exclusiveValues = [],
}) {
  pickerState = {
    // 兜底再洗一遍：别的入口直接调 openPicker 时也不会带进没有 id 的条目
    items: pickerEntries(items),
    chosen: new Set(pickerValues(selected)),
    multi,
    onConfirm,
    exclusiveValues: pickerValues(exclusiveValues),
    collapsed: {},
    cursor: "",
    group: "",
  };
  $("modal-title").textContent = title;
  $("modal-hint").textContent = hint || "";
  $("modal-col1").textContent = col1;
  $("modal-col2").textContent = col2;
  $("modal-search").value = "";
  fillPickerGroups();
  $("modal").classList.remove("hidden");
  renderPickerList();
  $("modal-search").focus();
}

/** 选择器的「只看某一组」下拉：组名来自当前列表。 */
function fillPickerGroups() {
  const select = $("modal-group");
  if (!select || !pickerState) return;
  const groups = Array.from(
    new Set(pickerState.items.map((item) => String(item.group || "其它"))),
  );
  select.innerHTML = "";
  select.appendChild(option("", `全部分组（${groups.length}）`));
  groups.forEach((group) => {
    const count = pickerState.items.filter(
      (item) => String(item.group || "其它") === group,
    ).length;
    select.appendChild(option(group, `${group}（${count}）`));
  });
  select.value = groups.includes(pickerState.group) ? pickerState.group : "";
  pickerState.group = select.value;
}

/** 当前筛选条件下看得见的条目（搜索词 + 分组），键盘操作和列表渲染共用。 */
function visiblePickerItems() {
  if (!pickerState) return [];
  const keyword = $("modal-search").value.trim().toLowerCase();
  const onlyGroup = (pickerState.group || "").trim();
  return pickerState.items.filter((item) => {
    if (onlyGroup && String(item.group || "其它") !== onlyGroup) return false;
    if (!keyword) return true;
    return [item.name, item.desc, item.id, item.tag, item.group]
      .map((value) => String(value || "").toLowerCase())
      .join(" ")
      .includes(keyword);
  });
}

function renderPickerList() {
  if (!pickerState) return;
  const list = $("modal-list");
  list.innerHTML = "";
  const visible = visiblePickerItems();

  // 已选置顶：不用在长列表里翻找自己勾了什么
  const chosenRows = visible.filter((item) => pickerState.chosen.has(item.id));
  if (chosenRows.length) {
    list.appendChild(pickGroupHeader(`已选（${chosenRows.length}）`, null));
    chosenRows.forEach((item) => list.appendChild(pickRow(item)));
  }

  // 其余按分组折叠
  const rest = visible.filter((item) => !pickerState.chosen.has(item.id));
  const groups = [];
  rest.forEach((item) => {
    const group = String(item.group || "其它");
    if (!groups.includes(group)) groups.push(group);
  });
  groups.forEach((group) => {
    const rows = rest.filter((item) => String(item.group || "其它") === group);
    list.appendChild(pickGroupHeader(group, rows));
    const collapsed = pickerState.collapsed[group] === true;
    if (!collapsed) rows.forEach((item) => list.appendChild(pickRow(item)));
  });
  if (!visible.length) {
    list.appendChild(el("p", "muted", "没有匹配的条目。"));
  }
  $("modal-count").textContent = `已选 ${pickerState.chosen.size} 项`;
}

/** 分组的表头：可折叠 + 全选本组。 */
function pickGroupHeader(title, rows) {
  const head = el("div", "pick-group");
  const group = rows ? String(rows[0].group || "其它") : "";
  const toggle = el("button", "pick-group-toggle", title);
  toggle.type = "button";
  if (group) {
    toggle.title = pickerState.collapsed[group] ? "展开这一组" : "收起这一组";
    toggle.addEventListener("click", () => {
      pickerState.collapsed[group] = !pickerState.collapsed[group];
      renderPickerList();
    });
  }
  head.appendChild(toggle);
  if (rows && rows.length) {
    const all = el("button", "ghost small", "全选本组");
    all.type = "button";
    all.addEventListener("click", () => {
      rows.forEach((item) => pickerState.chosen.add(item.id));
      renderPickerList();
    });
    head.appendChild(all);
  }
  return head;
}

function pickRow(item) {
  const row = el("div", "pick-row");
  if (pickerState.cursor === item.id) row.classList.add("cursor");
  const nameCell = el("div", "pick-name");
  const box = document.createElement("input");
  box.type = pickerState.multi ? "checkbox" : "radio";
  box.name = "modal-pick";
  box.checked = pickerState.chosen.has(item.id);
  nameCell.appendChild(box);
  nameCell.appendChild(el("span", "", item.name || item.id));
  if (item.tag) nameCell.appendChild(el("span", "tag", item.tag));
  row.appendChild(nameCell);
  row.appendChild(el("div", "pick-desc", item.desc || ""));
  row.addEventListener("click", (event) => {
    if (event.target === box) return;
    box.checked = pickerState.multi ? !box.checked : true;
    togglePick(item.id, box.checked);
    if (!pickerState.multi) renderPickerList();
  });
  box.addEventListener("change", () => {
    togglePick(item.id, box.checked);
    if (!pickerState.multi) renderPickerList();
  });
  return row;
}

function togglePick(id, on) {
  if (!pickerState) return;
  if (!pickerState.multi) pickerState.chosen.clear();
  if (on && pickerState.exclusiveValues.length) {
    const exclusive = new Set(pickerState.exclusiveValues.map((item) => String(item)));
    const isExclusive = exclusive.has(String(id));
    for (const chosen of pickerState.chosen) {
      if (exclusive.has(String(chosen)) !== isExclusive) pickerState.chosen.delete(chosen);
    }
  }
  if (on) pickerState.chosen.add(id);
  else pickerState.chosen.delete(id);
  const list = $("modal-list");
  if (list) $("modal-count").textContent = `已选 ${pickerState.chosen.size} 项`;
}

function closePicker() {
  $("modal").classList.add("hidden");
  pickerState = null;
}

function bindPicker() {
  $("modal-close").addEventListener("click", closePicker);
  $("modal-cancel").addEventListener("click", closePicker);
  $("modal").addEventListener("click", (event) => {
    if (event.target === $("modal")) closePicker();
  });
  $("modal-search").addEventListener("input", renderPickerList);
  $("modal-group").addEventListener("change", () => {
    if (!pickerState) return;
    pickerState.group = $("modal-group").value;
    renderPickerList();
  });
  // 键盘操作：↑↓ 移动、空格/回车勾选、Esc 关闭、Ctrl/Cmd+回车直接确认
  $("modal-search").addEventListener("keydown", (event) => {
    if (!pickerState) return;
    const rows = visiblePickerItems();
    if (event.key === "Escape") {
      event.preventDefault();
      closePicker();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        $("modal-ok").click();
        return;
      }
      const first = rows.find((item) => item.id === pickerState.cursor) || rows[0];
      if (first) {
        togglePick(first.id, !pickerState.chosen.has(first.id));
        renderPickerList();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!rows.length) return;
      const index = rows.findIndex((item) => item.id === pickerState.cursor);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = rows[(index + step + rows.length) % rows.length];
      pickerState.cursor = next.id;
      renderPickerList();
    }
  });
  $("modal-all").addEventListener("click", () => {
    if (!pickerState) return;
    // 「全选」只选当前筛选出来的那些：先筛「只看某个插件」再全选，才是想要的效果
    visiblePickerItems().forEach((item) => pickerState.chosen.add(item.id));
    renderPickerList();
  });
  $("modal-none").addEventListener("click", () => {
    if (!pickerState) return;
    pickerState.chosen.clear();
    renderPickerList();
  });
  $("modal-ok").addEventListener("click", () => {
    if (!pickerState) return;
    const chosen = Array.from(pickerState.chosen);
    const callback = pickerState.onConfirm;
    closePicker();
    callback(chosen);
  });
}

/* ================================================================== */
/* 通用表单弹窗                                                        */
/* ================================================================== */

/* 插件页跑在 sandbox="allow-scripts allow-forms allow-downloads" 的 iframe 里，
   没有 allow-modals，window.prompt / window.confirm 会被浏览器直接拦掉（点了没反应）。
   所以所有输入和确认都必须在页面里自己画。 */

let dialogState = null;

function openFormDialog({
  title,
  hint = "",
  fields,
  values = {},
  confirmText = "确定",
  wide = false,
  onSubmit,
  onDismiss,
}) {
  dialogState = { fields, values: { ...values }, onSubmit, onDismiss };
  $("dialog-title").textContent = title;
  $("dialog-hint").textContent = hint || "";
  // 确认键是全局共用的一个按钮：上一次弹窗把它禁掉过（没勾隐私须知那种），
  // 这里必须显式放开，否则下一个弹窗点「确定」怎么点都没反应。
  $("dialog-ok").disabled = false;
  $("dialog-ok").textContent = confirmText;
  $("dialog-cancel").classList.remove("hidden");
  const body = $("dialog-body");
  body.innerHTML = "";
  const card = $("dialog-card");
  if (card) card.classList.toggle("wide", Boolean(wide));

  fields.forEach((field) => {
    const wrap = el("div", "field");
    wrap.appendChild(fieldHead(field.label, field.hint));
    let control;
    if (field.type === "textarea") {
      control = document.createElement("textarea");
      control.rows = field.rows || 3;
      control.value = values[field.key] ?? field.value ?? "";
    } else if (field.type === "select") {
      control = document.createElement("select");
      (field.options || []).forEach((choice) =>
        control.appendChild(option(String(choice.value), choice.label)),
      );
      control.value = String(
        values[field.key] ?? field.value ?? (field.options?.[0]?.value ?? ""),
      );
    } else if (field.type === "checkboxes") {
      // 多选一组的勾选框（分块应用预设那种）
      control = el("div", "picker-list");
      const picked = new Set(
        (values[field.key] ?? field.value ?? []).map((item) => String(item)),
      );
      (field.options || []).forEach((choice) => {
        const row = el("label", "picker-row");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = String(choice.value);
        box.checked = picked.has(String(choice.value));
        row.appendChild(box);
        row.appendChild(el("span", "", choice.label));
        control.appendChild(row);
      });
    } else if (field.type === "checkbox") {
      control = document.createElement("input");
      control.type = "checkbox";
      control.checked = Boolean(values[field.key] ?? field.value ?? false);
    } else {
      control = document.createElement("input");
      control.type = field.type || "text";
      if (field.step !== undefined) control.step = field.step;
      if (field.min !== undefined) control.min = field.min;
      if (field.max !== undefined) control.max = field.max;
      if (field.placeholder) control.placeholder = field.placeholder;
      control.value = values[field.key] ?? field.value ?? "";
    }
    control.dataset.dialogKey = field.key;
    if (typeof field.onChange === "function") {
      const handler = () => {
        const current = {};
        fields.forEach((item) => {
          const node = body.querySelector(`[data-dialog-key="${item.key}"]`);
          if (node) current[item.key] = node.value;
        });
        field.onChange({ control, values: current, body, fields });
      };
      control.addEventListener("change", handler);
      if (field.watchInput) control.addEventListener("input", handler);
    }
    wrap.appendChild(control);
    body.appendChild(wrap);
  });

  const error = el("div", "dialog-error", "");
  error.id = "dialog-error";
  body.appendChild(error);
  $("dialog-ok").classList.remove("danger");
  $("dialog").classList.remove("hidden");
  const first = body.querySelector("input, textarea, select");
  if (first) first.focus();
}

/** 关闭弹窗。fromSubmit=true 表示"确定"关的，不再触发 onDismiss。 */
function closeDialog(fromSubmit = false) {
  const dismiss = !fromSubmit && dialogState && dialogState.onDismiss;
  $("dialog").classList.add("hidden");
  const body = $("dialog-body");
  if (body) body.classList.remove("dialog-wide");
  const card = $("dialog-card");
  if (card) card.classList.remove("wide", "map-details-dialog");
  dialogState = null;
  if (typeof dismiss === "function") dismiss();
}

function collectDialogValues() {
  const body = $("dialog-body");
  const result = {};
  if (!dialogState) return result;
  dialogState.fields.forEach((field) => {
    const control = body.querySelector(`[data-dialog-key="${field.key}"]`);
    if (!control) return;
    if (field.type === "checkboxes") {
      const boxes = body.querySelectorAll(
        `[data-dialog-key="${field.key}"] input[type="checkbox"]`,
      );
      result[field.key] = Array.from(boxes)
        .filter((box) => box.checked)
        .map((box) => box.value);
    } else if (field.type === "checkbox") {
      result[field.key] = Boolean(control.checked);
    } else if (field.type === "number") {
      const raw = control.value.trim();
      result[field.key] = raw === "" ? field.emptyValue ?? 0 : num(raw, field.emptyValue ?? 0);
    } else {
      result[field.key] = control.value.trim();
    }
  });
  return result;
}

async function submitDialog() {
  const submitted = dialogState;
  if (!submitted || submitted.submitting) return;
  const error = $("dialog-error");
  if (error) error.textContent = "";
  const handler = submitted.onSubmit;
  const values = submitted.custom ? submitted.values || {} : collectDialogValues();
  const button = $("dialog-ok");
  const label = button.textContent;
  submitted.submitting = true;
  button.disabled = true;
  button.textContent = submitted.busyText || "处理中…";
  try {
    const done = await handler(values);
    // 提交回调可能打开下一步预览，旧请求只能关闭自己的弹窗。
    if (dialogState === submitted && done !== false) closeDialog(true);
  } catch (exception) {
    if (dialogState === submitted && error) {
      error.textContent = exception?.message || "操作失败，请重试";
      error.setAttribute("role", "alert");
    }
  } finally {
    submitted.submitting = false;
    if (dialogState === submitted) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

/**
 * 自定义内容的弹窗：生成预览这类"要自己画列表"的地方用它。
 * ``build(body, state)`` 里自己画内容，改动写进 ``state`` 对象，提交时会原样传给 onSubmit。
 */
function openCustomDialog({
  title,
  hint = "",
  build,
  confirmText = "确定",
  hideCancel = false,
  onSubmit,
  onDismiss,
}) {
  const state = {};
  dialogState = { custom: true, values: state, onSubmit, onDismiss };
  $("dialog-title").textContent = title;
  $("dialog-hint").textContent = hint || "";
  // 同上：隐私须知那个弹窗在没勾选时会把共用的确认键禁掉，开新弹窗时放开
  $("dialog-ok").disabled = false;
  $("dialog-ok").textContent = confirmText;
  // 「改一下就生效」的弹窗不需要取消按钮：留一个关闭就够
  const cancelButton = $("dialog-cancel");
  if (cancelButton) cancelButton.classList.toggle("hidden", Boolean(hideCancel));
  const body = $("dialog-body");
  body.innerHTML = "";
  body.classList.add("dialog-wide");
  const card = $("dialog-card");
  if (card) card.classList.add("wide");
  build(body, state);
  const error = el("div", "dialog-error", "");
  error.id = "dialog-error";
  body.appendChild(error);
  $("dialog-ok").classList.remove("danger");
  $("dialog").classList.remove("hidden");
  const first = body.querySelector("input, textarea, select");
  if (first) first.focus();
}

function confirmDialog({ title = "确认", message = "", confirmText = "确定", danger = true }) {
  return new Promise((resolve) => {
    const onNo = () => resolve(false);
    let settled = false;
    const settle = (answer) => {
      if (settled) return;
      settled = true;
      resolve(answer);
      $("dialog-cancel").removeEventListener("click", onNo);
    };
    $("dialog-cancel").addEventListener("click", onNo);
    openFormDialog({
      title,
      hint: message,
      fields: [],
      confirmText,
      // 点 ✕ 或点背景关掉弹窗，一律按"否"处理，避免调用方一直等
      onDismiss: () => settle(false),
      onSubmit: () => {
        settle(true);
        return true;
      },
    });
    if (danger) $("dialog-ok").classList.add("danger");
  });
}

function bindDialog() {
  $("dialog-close").addEventListener("click", closeDialog);
  $("dialog-cancel").addEventListener("click", closeDialog);
  $("dialog-ok").addEventListener("click", submitDialog);
  $("dialog").addEventListener("click", (event) => {
    if (event.target === $("dialog")) closeDialog();
  });
  $("dialog").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.tagName !== "TEXTAREA") submitDialog();
  });
}

/** 多选字段：按钮展示已选内容，点击弹出两列选择框。 */
function pickerField(label, values, items, onChange, opts = {}) {
  const wrapper = el("div", "field");
  wrapper.appendChild(fieldHead(label, opts.hint));
  const button = el("button", "picker");
  button.type = "button";
  const entries = pickerEntries(items);
  const selected = pickerValues(values);
  const text = el(
    "div",
    `picker-text${selected.length ? "" : " empty"}`,
    selected.length
      ? selected
          .map(
            (id) =>
              (entries.find((item) => item.id === id) || { name: id }).name || id,
          )
          .join("、")
      : opts.empty || "点击选择…",
  );
  button.appendChild(text);
  button.appendChild(el("span", "picker-caret", "▾"));
  button.title = selected.length
    ? selected
        .map((id) => (entries.find((item) => item.id === id) || { name: id }).name || id)
        .join("、")
    : opts.empty || "点击选择…";
  button.addEventListener("click", () => {
    openPicker({
      title: label,
      hint: opts.hint,
      items: entries,
      selected,
      multi: opts.multi !== false,
      col1: opts.col1 || "名称",
      col2: opts.col2 || "说明",
      exclusiveValues: opts.exclusiveValues || [],
      onConfirm: (chosen) => onChange(chosen),
    });
  });
  wrapper.appendChild(button);
  if (selected.length && opts.renderChips) {
    const chips = el("div", "chips");
    selected.forEach((id) => {
      const item = entries.find((entry) => entry.id === id);
      chips.appendChild(el("span", "chip-item", item ? item.name : id));
    });
    wrapper.appendChild(chips);
  }
  return wrapper;
}

/** 选择器的条目：既认 `{ id, name }`，也认 `{ value, label }`（「选会话」那类选项用的是后者）。
 *
 * 没有 id 的条目一律丢掉：勾选写进配置的就是 id，塞进 null 保存会直接报校验错误。
 */
function pickerEntries(items) {
  return (Array.isArray(items) ? items : [])
    .map((raw) => {
      const item = raw && typeof raw === "object" ? raw : {};
      const id =
        item.id !== undefined && item.id !== null ? item.id : item.value;
      const name = item.name || item.label || String(id ?? "");
      return { ...item, id: id === undefined || id === null ? "" : id, name };
    })
    .filter((item) => String(item.id).trim() !== "");
}

/** 选择器里已经勾上的值：过滤掉 null / 空串，显示的标题才对得上。 */
function pickerValues(values) {
  return (Array.isArray(values) ? values : [])
    .filter((id) => id !== undefined && id !== null && String(id).trim() !== "");
}

/* ================================================================== */
/* 效果行编辑器（把 JSON 变成"属性 + 方式 + 数值"）                      */
/* ================================================================== */

function effectsToRows(effects) {
  const rows = [];
  let mood = "";
  Object.entries(effects || {}).forEach(([attr, raw]) => {
    const text = String(raw).trim();
    if (attr === "mood" || text.startsWith("mood:")) {
      mood = text.replace(/^mood:/, "");
      return;
    }
    const match = text.match(/^([+\-=×*]?)\s*([0-9.]+)$/);
    if (!match) return;
    rows.push({ attr, op: match[1] || "+", value: num(match[2], 0) });
  });
  return { rows, mood };
}

function rowsToEffects(rows, mood) {
  const effects = {};
  rows.forEach((row) => {
    if (!row.attr) return;
    let op = row.op || "+";
    if (op === "*") op = "×";
    effects[row.attr] = `${op}${row.value}`;
  });
  if (mood) effects.mood = `mood:${mood}`;
  return effects;
}

function effectsEditor(label, hint, effects, onChange, opts = {}) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", label));
  const tip = tipBox(hint);
  if (tip) title.appendChild(tip);
  wrapper.appendChild(title);

  const { rows, mood } = effectsToRows(effects);
  if (mood && !opts.perMinute) {
    rows.push({ mood: true, value: mood });
  }

  const list = el("div", "rows");
  const state = rows.map((row) => ({ ...row }));

  function emit() {
    const plain = [];
    let moodValue = "";
    state.forEach((row) => {
      if (row.mood) {
        moodValue = row.value;
        return;
      }
      plain.push(row);
    });
    onChange(rowsToEffects(plain, moodValue));
  }

  function render() {
    list.innerHTML = "";
    state.forEach((row, index) => {
      const line = el("div", "row-item");
      if (row.mood) {
        const label2 = el("span", "w-md", "完成后心情");
        line.appendChild(label2);
        const input = document.createElement("input");
        input.className = "grow";
        input.placeholder = "例如：温柔 / 开心 / 困倦";
        input.value = row.value || "";
        input.addEventListener("change", () => {
          row.value = input.value.trim();
          emit();
        });
        line.appendChild(input);
      } else {
        const attrSelect = document.createElement("select");
        ATTRS.forEach((attr) => attrSelect.appendChild(option(attr.key, attr.label)));
        attrSelect.value = row.attr || "energy";
        attrSelect.className = "w-md";
        attrSelect.addEventListener("change", () => {
          row.attr = attrSelect.value;
          emit();
        });
        line.appendChild(attrSelect);

        const opSelect = document.createElement("select");
        OPS.filter((op) => (opts.perMinute ? op.key === "+" || op.key === "-" : true)).forEach(
          (op) => opSelect.appendChild(option(op.key, op.label)),
        );
        opSelect.value = row.op || "+";
        opSelect.className = "w-sm";
        opSelect.addEventListener("change", () => {
          row.op = opSelect.value;
          emit();
        });
        line.appendChild(opSelect);

        const input = document.createElement("input");
        input.type = "number";
        input.step = "0.001";
        input.className = "w-sm";
        input.value = row.value ?? 0;
        input.addEventListener("change", () => {
          row.value = num(input.value, 0);
          emit();
        });
        line.appendChild(input);
      }
      const remove = el("button", "small danger", "删除");
      remove.type = "button";
      remove.addEventListener("click", () => {
        state.splice(index, 1);
        render();
        emit();
      });
      line.appendChild(remove);
      list.appendChild(line);
    });
    if (!state.length) list.appendChild(el("p", "muted", "（还没有设置效果）"));
    wrapper.insertBefore(list, wrapper.querySelector(".rows-actions"));
  }

  const actions = el("div", "row-item rows-actions");
  const add = el("button", "small ghost", "+ 添加一条");
  add.type = "button";
  add.addEventListener("click", () => {
    if (opts.perMinute) state.push({ attr: "energy", op: "+", value: 0.001 });
    else state.push({ attr: "energy", op: "+", value: 0.05 });
    render();
  });
  actions.appendChild(add);
  if (!opts.perMinute) {
    const addMood = el("button", "small ghost", "+ 完成后心情");
    addMood.type = "button";
    addMood.addEventListener("click", () => {
      if (state.some((row) => row.mood)) return;
      state.push({ mood: true, value: "" });
      render();
    });
    actions.appendChild(addMood);
  }
  wrapper.appendChild(actions);
  render();
  return wrapper;
}

/* ================================================================== */
/* 日程动作链编辑器                                                     */
/* ================================================================== */

/** 动作在「动作链」下拉里的显示名：带上"需要先在哪儿"的提示，避免选了才发现跑不了。 */
function actionChainLabel(action) {
  const base = action.name || action.id;
  const need = stepRequiredNode({ type: action.id });
  return need ? `${base}（需先在${nodeLabel(need)}）` : base;
}

/** 这个动作要求人在哪个地点：「仅特定地点」的第一个地点。 */
function stepRequiredNode(step) {
  const action = actions().find((item) => item.id === step.type);
  if (!action) return "";
  if (action.scope === "node" && Array.isArray(action.allowed_nodes) && action.allowed_nodes.length) {
    return action.allowed_nodes[0];
  }
  return "";
}

function nodeLabel(nodeId) {
  const node = nodes().find((item) => item.id === nodeId);
  return node ? node.name || node.id : nodeId || "？";
}

/** 这条链里在这一步之前，是否已经安排了走到目标地点。 */
function chainAlreadyMovesTo(chain, index, nodeId) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const step = chain[i];
    if (step.type === "walk_to" && (step.target_node || step.target) === nodeId) return true;
  }
  return false;
}

/** 持续动作的时长：数字 + 单位（分钟 / 小时 / 秒），内部仍按秒存储。 */
function chainTimeRow(step, definition, emit) {
  const wrap = el("span", "row-item");
  const fallback =
    num(step.duration) ||
    num(definition.duration_mode === "llm" ? definition.duration_min : definition.duration) ||
    60;
  const unit = fallback >= 3600 && fallback % 3600 === 0 ? 3600 : 60;
  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.className = "w-sm";
  input.value = Math.max(1, Math.round(fallback / unit));
  input.title = "这一步持续多久（留空表示用动作自己的默认值）";
  const select = document.createElement("select");
  select.className = "w-sm";
  [["60", "分钟"], ["3600", "小时"], ["1", "秒"]].forEach(([value, label]) =>
    select.appendChild(option(value, label)),
  );
  select.value = String(unit);
  select.dataset.prev = String(unit);
  const write = () => {
    step.duration = Math.max(0, Math.round(num(input.value) * num(select.value, 60)));
    emit();
  };
  input.addEventListener("change", write);
  select.addEventListener("change", () => {
    const seconds = num(input.value) * num(select.dataset.prev || 60, 60);
    const next = num(select.value, 60);
    input.value = Math.max(0, Math.round(seconds / next));
    select.dataset.prev = select.value;
    write();
  });
  wrap.appendChild(input);
  wrap.appendChild(select);
  return wrap;
}

function chainEditor(chain, onChange, opts = {}) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "动作链"));
  title.appendChild(
    tipBox(
      "按顺序执行：持续动作先开始，做完再走下一步。地点是硬条件，" +
        "不在该地点的步骤会被跳过——可以在前面补一步「移动到」。" +
        (opts.smart
          ? "（已开「智能日程」：意图由大模型到点补写，这里不用填。）"
          : "工具型 / 指令型步骤要填「意图」，参数才补得出来。"),
    ),
  );
  wrapper.appendChild(title);

  const list = el("div", "rows");
  const state = (chain || []).map((step) => ({ ...step }));

  function emit() {
    onChange(state.map((step) => ({ ...step })));
  }

  function render() {
    list.innerHTML = "";
    state.forEach((step, index) => {
      const line = el("div", "row-item");
      // 动作多了以后下拉很难用：和地点里选动作一样，点开弹窗（可搜索、按分组筛）
      const currentAction = actions().find((item) => item.id === step.type);
      const actionButton = el(
        "button",
        "ghost grow action-pick",
        currentAction ? actionChainLabel(currentAction) : step.type || "选择动作…",
      );
      actionButton.type = "button";
      actionButton.title = "点开选择动作：可以搜索、按分组只看一类";
      actionButton.addEventListener("click", () => {
        openPicker({
          title: `第 ${index + 1} 步做什么？`,
          hint: "和地点里选动作是同一个窗口：可以搜索、按分组筛选；这里只能选一个。",
          items: actionItems(),
          selected: step.type ? [step.type] : [],
          multi: false,
          col1: "动作",
          col2: "说明",
          onConfirm: (chosen) => {
            const chosenId = chosen[0];
            if (!chosenId || chosenId === step.type) return;
            step.type = chosenId;
            if (chosenId === "walk_to" && !step.target_node) {
              step.target_node = nodes()[0]?.id || "";
            }
            render();
            emit();
          },
        });
      });
      line.appendChild(actionButton);

      const definition = actions().find((action) => action.id === step.type);
      if (step.type === "walk_to") {
        const nodeSelect = document.createElement("select");
        nodeSelect.className = "w-md";
        nodes().forEach((node) => nodeSelect.appendChild(option(node.id, node.name || node.id)));
        // 新建的移动步骤默认指向第一个节点，并立刻写回配置：
        // 否则保存下来的是没有目标的 {"type": "walk_to"}，运行时只会报「找不到目标，移动取消」。
        if (!step.target_node) step.target_node = nodes()[0]?.id || "";
        nodeSelect.value = step.target_node;
        nodeSelect.title = "要移动到哪个地点";
        nodeSelect.addEventListener("change", () => {
          step.target_node = nodeSelect.value;
          emit();
        });
        line.appendChild(nodeSelect);
        emit();
      } else if (definition && definition.category === "continuous") {
        line.appendChild(el("span", "muted", "持续"));
        line.appendChild(chainTimeRow(step, definition, emit));
      }

      if (step.type === "say") {
        const messageInput = document.createElement("input");
        messageInput.className = "grow";
        messageInput.placeholder = "要说的内容（留空则由大模型自己说）";
        messageInput.title = "固定台词。留空表示让大模型根据当下情境自己说。";
        messageInput.value = (step.messages || []).join(" / ");
        messageInput.addEventListener("change", () => {
          const text = messageInput.value.trim();
          step.messages = text ? [text] : [];
          emit();
        });
        line.appendChild(messageInput);
      }

      // 工具型 / 指令型步骤要一句「想干什么」，参数才补得出来。
      // 智能日程到点由大模型补这一步的意图，这里就不必填了。
      if (definition && ["tool", "command"].includes(definition.llm_level) && !opts.smart) {
        const intentInput = document.createElement("input");
        intentInput.className = "grow";
        intentInput.placeholder = "这一步想干什么（例如：看看今天有什么科技新闻）";
        intentInput.title =
          "交给辅助模型去补工具 / 指令参数的一句话。留空时保存会尝试自动生成一句，" +
          "运行时会用动作自己的说明兜底。";
        intentInput.value = step.intent || "";
        intentInput.addEventListener("change", () => {
          step.intent = intentInput.value.trim();
          emit();
        });
        line.appendChild(intentInput);
      }

      // 这一步需要某个地点，但前面没安排走过去 → 给一个一键补移动的入口
      const need = stepRequiredNode(step);
      if (need && !chainAlreadyMovesTo(state, index, need)) {
        const jump = el("button", "small ghost", `↩ 先移动到${nodeLabel(need)}`);
        jump.type = "button";
        jump.title =
          `这一步要求她在「${nodeLabel(need)}」。点一下会在它前面插入一步「移动到${nodeLabel(need)}」，` +
          "否则执行到这里会因为地点不对被跳过。";
        jump.addEventListener("click", () => {
          state.splice(index, 0, { type: "walk_to", target_node: need });
          render();
          emit();
        });
        line.appendChild(jump);
      }

      const remove = el("button", "small danger", "删除");
      remove.type = "button";
      remove.addEventListener("click", () => {
        state.splice(index, 1);
        render();
        emit();
      });
      line.appendChild(remove);
      list.appendChild(line);
    });
    if (!state.length) list.appendChild(el("p", "muted", "（还没有步骤）"));
  }

  const actionsRow = el("div", "row-item");
  const add = el("button", "small ghost", "+ 添加一步");
  add.type = "button";
  add.addEventListener("click", () => {
    state.push({ type: actions()[0]?.id || "say", messages: [], duration: 0 });
    render();
    emit();
  });
  actionsRow.appendChild(add);
  wrapper.appendChild(list);
  wrapper.appendChild(actionsRow);
  render();
  return wrapper;
}

/* ================================================================== */
/* 键值行编辑器（群名片文案等）                                          */
/* ================================================================== */

function kvEditor(label, hint, map, onChange, opts = {}) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", label));
  const tip = tipBox(hint);
  if (tip) title.appendChild(tip);
  wrapper.appendChild(title);

  const list = el("div", "rows");
  const state = Object.entries(map || {}).map(([key, value]) => ({ key, value }));

  // 键是"可下拉选择、也可手输"的：用 datalist 做候选，
  // 这样既能从动作里带出来的状态里挑，也能自己写一个没见过的状态 id。
  const listId = `kv-${Math.random().toString(36).slice(2, 9)}`;
  if (opts.keyChoices) {
    const datalist = document.createElement("datalist");
    datalist.id = listId;
    const known = new Set(opts.keyChoices.map((choice) => String(choice.key)));
    opts.keyChoices.forEach((choice) => {
      const opt = document.createElement("option");
      opt.value = String(choice.key);
      if (choice.label && choice.label !== choice.key) opt.label = choice.label;
      datalist.appendChild(opt);
    });
    // 已经写在配置里、但不在候选里的键也列出来，免得看着像丢了
    state.forEach((row) => {
      if (!row.key || known.has(row.key)) return;
      const opt = document.createElement("option");
      opt.value = row.key;
      opt.label = "（自定义，当前配置里在用）";
      datalist.appendChild(opt);
      known.add(row.key);
    });
    wrapper.appendChild(datalist);
  }

  function emit() {
    const result = {};
    state.forEach((row) => {
      if (row.key) result[row.key] = row.value;
    });
    onChange(result);
  }

  function render() {
    list.innerHTML = "";
    state.forEach((row, index) => {
      const line = el("div", "row-item");
      if (opts.keyChoices) {
        const keyInput = document.createElement("input");
        keyInput.className = "w-md";
        keyInput.setAttribute("list", listId);
        keyInput.placeholder = opts.keyPlaceholder || "可下拉选择，也可直接输入";
        keyInput.value = row.key || "";
        keyInput.addEventListener("change", () => {
          row.key = keyInput.value.trim();
          emit();
        });
        line.appendChild(keyInput);
      } else {
        const keyInput = document.createElement("input");
        keyInput.className = "w-md";
        keyInput.placeholder = opts.keyPlaceholder || "键";
        keyInput.value = row.key || "";
        keyInput.addEventListener("change", () => {
          row.key = keyInput.value.trim();
          emit();
        });
        line.appendChild(keyInput);
      }
      const valueInput = document.createElement("input");
      valueInput.className = "grow";
      valueInput.placeholder = opts.valuePlaceholder || "显示文案";
      valueInput.value = row.value || "";
      valueInput.addEventListener("change", () => {
        row.value = valueInput.value;
        emit();
      });
      line.appendChild(valueInput);
      const remove = el("button", "small danger", "删除");
      remove.type = "button";
      remove.addEventListener("click", () => {
        state.splice(index, 1);
        render();
        emit();
      });
      line.appendChild(remove);
      list.appendChild(line);
    });
    if (!state.length) list.appendChild(el("p", "muted", "（没有条目）"));
  }

  const actionsRow = el("div", "row-item");
  const add = el("button", "small ghost", "+ 添加一条");
  add.type = "button";
  add.addEventListener("click", () => {
    // 键是自由文本（可下拉可选、也可手输），所以新增时留空让用户自己填
    state.push({ key: "", value: "" });
    render();
  });
  actionsRow.appendChild(add);
  wrapper.appendChild(list);
  wrapper.appendChild(actionsRow);
  render();
  return wrapper;
}

/* ================================================================== */
/* 登录                                                                */
/* ================================================================== */

async function boot() {
  bindPicker();
  bindDialog();
  bindHistory();
  bindReview();
  bindEval();
  if (!bridge || typeof bridge.apiGet !== "function") {
    $("login").classList.remove("hidden");
    $("login-message").textContent =
      "没有检测到 AstrBot 的插件页面 bridge，请在 AstrBot WebUI 的插件详情页里打开本页面。";
    return;
  }
  if (window.parent === window) {
    // 直接访问页面时拿不到插件页的凭证，接口永远不会响应，这里先给个说法，别留一片空白。
    $("login").classList.remove("hidden");
    $("login-message").textContent =
      "请在 AstrBot WebUI 的插件详情页里打开本页面（插件管理 → 小世界）。";
    return;
  }
  try {
    await Promise.race([
      bridge.ready(),
      new Promise((resolve) => window.setTimeout(resolve, 5000)),
    ]);
  } catch (error) {
    /* 独立打开页面时 bridge 可能不可用，继续尝试 */
  }
  let status = null;
  try {
    status = await apiGet("auth/status");
  } catch (error) {
    $("login").classList.remove("hidden");
    $("login-message").textContent = `无法连接插件后端：${error.message || error}`;
    return;
  }
  if (!status || !status.password_required) {
    ui.token = "";
    await startApp();
    return;
  }
  $("login").classList.remove("hidden");
  $("login-button").addEventListener("click", doLogin);
  $("login-password").addEventListener("keydown", (event) => {
    if (event.key === "Enter") doLogin();
  });
}

async function doLogin() {
  $("login-message").textContent = "";
  try {
    const result = await bridge.apiPost("auth/login", {
      password: $("login-password").value,
    });
    ui.token = result.token || "";
    $("login").classList.add("hidden");
    await startApp();
  } catch (error) {
    $("login-message").textContent = error.message || "登录失败";
  }
}

/* ================================================================== */
/* 启动与数据加载                                                       */
/* ================================================================== */

async function startApp() {
  $("app").classList.remove("hidden");
  initialiseAppearance({ changed: () => {
    const canvas = $("history-canvas");
    if (canvas && Array.isArray(ui.historyPoints)) drawHistoryChart(canvas, ui.historyPoints);
  } });
  initialiseWorkspace();
  bindTabs();
  bindButtons();
  applySidebarRail();
  applyMapToolsCollapsed(mapToolsCollapsedPref());
  syncTopbarHeight();
  // 顶栏换了内容（会话列表、编辑范围、按钮文案）就可能换行，高度跟着变；
  // 盯着它量，地图舞台永远按真实高度算，不会留一条缝或者被压掉一截。
  if (window.ResizeObserver) {
    const bar = document.querySelector(".topbar");
    if (bar) new ResizeObserver(() => syncTopbarHeight()).observe(bar);
    const mapObserver = new ResizeObserver(scheduleMapViewport);
    [$("map-stage"), document.querySelector(".map-topbar"), $("map-side"), $("map-bottom-tools")]
      .filter(Boolean).forEach(node => mapObserver.observe(node));
  }
  renderHistoryWindows();
  watchPronoun();
  await loadAll();
  syncTopbarHeight();
  // 第一次打开：把她"必须先配的"和"最影响手感的"集中问一遍（关掉也算看过，不反复弹）
  if (!ui.config || !ui.config.world || ui.config.features?.world === false) return;
  if (ui.config.world.wizard_done !== true) {
    openWizard();
  }
}

/* ================================================================== */
/* 主题：深色 / 浅色，选择记在 localStorage（下次刷新还在）              */
/* ================================================================== */

const ACTION_VIEW_KEY = "mw-action-view";

async function loadAll(scope = ui.scope) {
  setSaveState("加载中…");
  try {
    const [config, tools, defaults] = await Promise.all([
      apiGet("config", { config_scope: scope, compact: 1 }),
      apiGet("tools", { config_scope: scope }),
      apiGet("defaults"),
    ]);
    if (!config.global_config && !(config.scope ?? scope)) {
      config.global_config = structuredClone({ world: config.world, schedules: config.schedules });
    }
    ui.config = config;
    renderFeatureNotice(config.features);
    ui.scope = config.scope ?? scope;
    ui.scopeBlocks = new Set(config.scope_blocks || []);
    ui.tools = tools.tools || [];
    ui.defaults = defaults || { actions: {}, captions: {} };
    // 扩展注册的调试类型跟内置默认文案一起给（同一份 /defaults 载荷）
    applyDebugEvents((ui.defaults || {}).debug_events);
    ui.sessions = (config.sessions && config.sessions.sessions) || [];
    if (config.warnings && config.warnings.length) {
      toast(`配置提醒：${config.warnings.join("；")}`);
    }
    renderEverything();
    ui.configSnapshot = configFingerprint();
    setSaveState("已加载");
    return true;
  } catch (error) {
    setSaveState("加载失败");
    toast(error.message || "加载配置失败");
    return false;
  }
}

function renderFeatureNotice(features) {
  let notice = $("feature-notice");
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "feature-notice";
    notice.className = "banner";
    document.querySelector("#app main").prepend(notice);
  }
  const labels = {
    inner_thoughts: "内心活动", contacts: "通讯录", relationships: "关系与好感",
    world: "世界模拟", actions: "虚拟动作", schedules: "日程", events: "事件",
    autonomous_life: "自主生活", proactive_chat: "主动发言", chat_browse: "聊天浏览",
    memory: "生活记忆", calendar_diary: "日历与日记",
    social_learning: "社交学习", state_values: "数值状态", weather: "天气",
    nickname_sync: "群名片同步", world_generation: "内容生成", world_visits: "世界串门",
    profile_extraction: "自动画像提取",
  };
  const disabled = Object.keys(labels).filter((key) => features?.[key] === false);
  notice.classList.toggle("hidden", !disabled.length);
  notice.textContent = disabled.length
    ? `已关闭：${disabled.map((key) => labels[key]).join("、")}。可在 AstrBot 插件配置 → 功能开关调整；已保存的配置与历史记录仍可查看。`
    : "";
}

function renderEverything() {
  if (!ui.selectedZone && zones().length) ui.selectedZone = zones()[0].id;
  renderSessionSelects();
  if ($("tab-thoughts").classList.contains("active")) loadThoughts();
  renderMap();
  renderNodeForm();
  renderActionGrid();
  renderActionForm();
  renderScheduleList();
  renderScheduleForm();
  renderSessionList();
  renderMemoryFilters();
  renderSettings();
  renderToolWarnings();
  refreshStatus();
  loadTools({ tools: ui.tools });
  loadOverview();
  applyPronoun($("app"));
  renderConfigScope();
}

const CONFIG_BLOCKS = { map: "地图", actions: "动作库", schedules: "日程", settings: "设置" };
const MAP_CONFIG_KEYS = new Set(["zones", "zone_edges", "nodes", "edges"]);
const ACTION_CONFIG_KEYS = new Set(["actions", "purged_actions", "idle_life"]);
const GLOBAL_CONFIG_KEYS = new Set([
  "admin_ids",
  "proactive_chat_paused",
  "proactive_session_whitelist",
  "life_share_session_whitelist",
  "wizard_done",
  "schema_version",
  "default_actions_disabled",
]);

function configFingerprint() {
  return JSON.stringify([ui.config.world, ui.config.schedules, ui.config.sessions, [...ui.scopeBlocks].sort()],
    (key, value) => ["proactive_chat_paused", "proactive_session_whitelist", "life_share_session_whitelist"].includes(key) ? undefined : value);
}

function currentConfigBlock() {
  const tab = document.querySelector("#tabs button.active")?.dataset.tab;
  if (tab === "life") return document.querySelector(".life-manager[open] #tab-schedules") ? "schedules" : "settings";
  return ["events", "memories"].includes(tab) ? "settings" : CONFIG_BLOCKS[tab] ? tab : "";
}

function restoreGlobalBlock(block) {
  const base = ui.config.global_config;
  if (!base) return;
  if (block === "schedules") {
    ui.config.schedules = structuredClone(base.schedules);
    return;
  }
  const belongs = (key) => block === "map" ? MAP_CONFIG_KEYS.has(key)
    : block === "actions" ? ACTION_CONFIG_KEYS.has(key)
    : !MAP_CONFIG_KEYS.has(key) && !ACTION_CONFIG_KEYS.has(key) && !GLOBAL_CONFIG_KEYS.has(key);
  Object.keys(ui.config.world).filter(belongs).forEach((key) => delete ui.config.world[key]);
  Object.entries(base.world).filter(([key]) => belongs(key)).forEach(([key, value]) => {
    ui.config.world[key] = structuredClone(value);
  });
}

function renderConfigScope() {
  const select = $("config-scope");
  select.replaceChildren(new Option("全局默认", ""));
  const owners = ui.config.scope_owners || {};
  const seen = new Set();
  ui.sessions.forEach((session) => {
    const owner = owners[session.session_id] || session.session_id;
    if (seen.has(owner)) return;
    seen.add(owner);
    const main = ui.sessions.find((item) => item.session_id === owner) || session;
    const group = (ui.config.sessions.groups || []).find((item) => (item.sessions || []).includes(owner));
    const name = group ? `会话组：${group.name || group.id}` : main.note || main.group_name || owner;
    select.add(new Option(name, owner));
  });
  select.value = ui.scope;
  const paused = ui.config.world.proactive_chat_paused === true;
  $("proactive-enabled").checked = !paused;
  const accessCount = (ui.config.world.proactive_session_whitelist || []).length;
  $("proactive-state").textContent = paused ? "已暂停" : accessCount ? `已开启 · ${accessCount} 个会话` : "待设白名单";
  const master = document.querySelector(".proactive-master");
  if (master) master.textContent = paused ? "全局已暂停 · 点击开启" : "全局已开启 · 点击暂停";
  const block = currentConfigBlock();
  const local = Boolean(ui.scope);
  $("scope-edit-label").classList.toggle("hidden", !local || !block);
  $("scope-edit").checked = ui.scopeBlocks.has(block);
  const name = CONFIG_BLOCKS[block];
  const active = document.querySelector("#tabs button.active")?.dataset.tab;
  const recordNote = ["thoughts", "memories", "logs", "debug"].includes(active)
    ? "页面记录以页内“会话”选择为准。" : active === "ticks" ? "运行记录展示所有会话的世界时钟。" : "";
  $("scope-note").textContent = recordNote + (!local
    ? "全局默认应用于所有继承该配置的群和私聊。"
    : block ? (ui.scopeBlocks.has(block)
      ? `${name}已单独配置，保存后生效；取消勾选并保存可恢复继承全局。`
      : `${name}正在继承全局（只读）；勾选后可单独修改此配置块。`)
    : ["sessions", "presets"].includes(active)
      ? "会话管理与预设属于全局配置，请切换到全局默认后编辑。"
      : recordNote ? "编辑范围用于地图、动作库、日程与设置。"
      : "此页操作对象由顶部“会话”选择；编辑范围用于地图、动作库、日程与设置。");
  Object.keys(CONFIG_BLOCKS).forEach((key) => {
    const section = $(`tab-${key}`);
    section.inert = local && !ui.scopeBlocks.has(key);
    section.classList.toggle("scope-locked", section.inert);
  });
  ["sessions", "presets"].forEach((key) => { $(`tab-${key}`).inert = local; });
  // 顶栏那颗按钮跟着范围变：全局时是「范围说明」，切到某个会话时提醒这是「本页配置」。
  const toggle = $("config-bar-toggle");
  if (toggle) {
    toggle.classList.toggle("local", local);
    toggle.textContent = local ? "本页配置" : "范围说明";
  }
  // Maintenance operations always act on global files.
  const purge = $("action-purge-legacy");
  if (purge) purge.disabled = local;
}

function bindConfigScopes() {
  $("config-scope").addEventListener("change", async (event) => {
    const next = event.target.value;
    event.target.value = ui.scope;
    if (next === ui.scope) return;
    if ((ui.dirty || configFingerprint() !== ui.configSnapshot) && !await confirmDialog({
      title: "切换编辑范围", message: "当前修改尚未保存。放弃这些修改并切换？取消后可以先保存。", confirmText: "放弃并切换",
    })) return;
    const release = busyButton($("save"), "切换中…");
    $("config-scope").disabled = true;
    try {
      if (await loadAll(next)) {
        ui.dirty = false;
        ui.dirtyTabs.clear();
        renderSettingsTabs();
      }
    } finally { release(); $("config-scope").disabled = false; }
    // 切到某个会话（会话组）之后，最该看到的就是「本页单独配置」这一条，
    // 所以顺手把范围说明展开；切回全局默认则收起来。
    setScopePanelOpen(Boolean(next));
  });
  $("scope-edit").addEventListener("change", async (event) => {
    const block = currentConfigBlock();
    if (!ui.scope || !block) return;
    if (event.target.checked) ui.scopeBlocks.add(block);
    else {
      if (!await confirmDialog({ title: "恢复全局配置", message: `保存后将移除本会话的${CONFIG_BLOCKS[block]}独立配置，持续继承全局。`, confirmText: "恢复继承" })) {
        renderConfigScope(); return;
      }
      ui.scopeBlocks.delete(block);
      restoreGlobalBlock(block);
    }
    markDirty();
    renderEverything();
  });
  $("proactive-enabled").addEventListener("change", async (event) => {
    const enabled = event.target.checked;
    event.target.disabled = true;
    try {
      await apiPost("config/proactive", { enabled });
      ui.config.world.proactive_chat_paused = !enabled;
      if (ui.config.global_config) ui.config.global_config.world.proactive_chat_paused = !enabled;
      toast(enabled ? "全局自主发言已开启，仅白名单会话可发言" : "全部自主发言已暂停，生活照常推进");
    } catch (error) { toast(error.message || "切换失败"); }
    finally { event.target.disabled = false; renderConfigScope(); }
  });
}

function bindTabs() {
  $("tabs").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-tab]");
    if (!button) return;
    showTab(button.dataset.tab);
  });
}

/** 「更多筛选」：把次要筛选条件收起来，默认只留会话 + 关键词。 */

/** 右下角天气 + 缩放工具有没有收起（记住上次的选择）。 */
function mapToolsCollapsedPref() {
  try {
    return window.localStorage.getItem("mw-map-tools-collapsed") === "1";
  } catch (error) {
    return false;
  }
}

function applyMapToolsCollapsed(collapsed) {
  ui.mapToolsCollapsed = Boolean(collapsed);
  const box = $("map-bottom-tools");
  if (box) box.classList.toggle("collapsed", ui.mapToolsCollapsed);
  const button = $("map-tools-toggle");
  if (button) {
    button.textContent = ui.mapToolsCollapsed ? "▴" : "▾";
    button.title = ui.mapToolsCollapsed ? "展开天气与缩放工具" : "收起天气与缩放工具";
  }
  try {
    window.localStorage.setItem(
      "mw-map-tools-collapsed", ui.mapToolsCollapsed ? "1" : "0",
    );
  } catch (error) {
    /* 隐私模式写不进缓存，本次仍然生效 */
  }
}

/** 把当前的缩放与平移真正写到画布上（节点、连线和标签一起动）。 */
function applyMapView() {
  const world = $("canvas-world");
  if (!world) return;
  const view = ui.mapView || { scale: 1, x: 0, y: 0 };
  // 平移吸附到整像素、缩放吸附到 1% 档位：小数变换会让浏览器先把这一层栅格化成
  // 位图再拉伸，于是"一会儿糊一会儿清楚"；整数档位重复命中同一份栅格，稳定得多。
  const scale = Math.max(0.05, Math.round(view.scale * 100) / 100);
  world.style.transform = `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px) scale(${scale})`;
  const label = $("map-zoom-label");
  if (label) label.textContent = `${Math.round(view.scale * 100)}%`;
}

function mapZoomBy(factor, clientX, clientY) {
  const canvas = $("canvas");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const room = mapViewportRoom();
  const px = clientX == null ? (room ? room.x + room.width / 2 : rect.width / 2) : clientX - rect.left;
  const py = clientY == null ? (room ? room.y + room.height / 2 : rect.height / 2) : clientY - rect.top;
  const view = ui.mapView || (ui.mapView = { scale: 1, x: 0, y: 0 });
  const next = Math.max(MAP_MIN_SCALE, Math.min(MAP_MAX_SCALE, view.scale * factor));
  if (Math.abs(next - view.scale) < 0.001) return;
  view.x = px - (px - view.x) * (next / view.scale);
  view.y = py - (py - view.y) * (next / view.scale);
  view.scale = next;
  ui.mapViewReady = true;
  ui.mapViewAuto = false;
  applyMapView();
}

/** 按当前顶栏、窗口与属性面板的真实边界取出可见地图空间。 */
function mapViewportRoom() {
  const canvas = $("canvas");
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return null;
  const bounds = canvas.getBoundingClientRect();
  let left = Math.max(bounds.left, 0) + 20;
  let right = Math.min(bounds.right, window.innerWidth) - 20;
  let top = Math.max(bounds.top, 0) + 20;
  let bottom = Math.min(bounds.bottom, window.innerHeight) - 20;
  const toolbar = document.querySelector(".map-topbar")?.getBoundingClientRect();
  if (toolbar) top = Math.max(top, toolbar.bottom + 20);
  const dock = $("map-bottom-tools")?.getBoundingClientRect();
  if (dock) bottom = Math.min(bottom, dock.top - 16);
  const side = $("map-side");
  if (side && !side.classList.contains("collapsed")) {
    // offset* 不受面板开合动画的 transform 影响。
    const stage = $("map-stage").getBoundingClientRect();
    const landscape = window.matchMedia("(min-width: 641px) and (max-height: 500px) and (orientation: landscape)").matches;
    if (window.innerWidth > 1100 || landscape) right = Math.min(right, stage.left + side.offsetLeft - 20);
    else bottom = Math.min(bottom, stage.top + side.offsetTop - 20);
  }
  return { x: left - bounds.left, y: top - bounds.top,
    width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

let mapViewportFrame = 0;
function scheduleMapViewport() {
  if (mapViewportFrame) return;
  mapViewportFrame = window.requestAnimationFrame(() => {
    mapViewportFrame = 0;
    if (!$("tab-map")?.classList.contains("active")) return;
    $("map-stage").style.setProperty("--map-dock-height", `${($("map-bottom-tools")?.offsetHeight || 0) + 16}px`);
    const toolbar = document.querySelector(".map-topbar");
    $("map-stage").style.setProperty("--map-toolbar-height", `${toolbar ? toolbar.offsetTop + toolbar.offsetHeight + 8 : 0}px`);
    if (!ui.mapViewReady || ui.mapViewAuto) fitMapToCanvas({ silent: true });
    else applyMapView();
  });
}

/**
 * 生成地图时用的形状（宽 ÷ 高）：按「适应画布」实际能用的那块地方算
 * ——也就是去掉左边距、顶栏和右侧属性面板之后剩下的区域。
 * 形状一致，生成出来的地图天生就是铺满的，不用再靠放大裁切去凑。
 */
function mapViewportAspect() {
  const room = mapViewportRoom();
  return room && room.width >= 60 && room.height >= 60
    ? Math.round(room.width / room.height * 100) / 100 : 0;
}

/** 取景方式：适应（默认，整张图都在视野里）/ 填满（放大到铺满整块画布）。 */
function mapFillMode() {
  return ui.mapFillMode === "contain" ? "contain" : "cover";
}

function renderMapFillSwitch() {
  const mode = mapFillMode();
  if ($("map-zoom-fit")) $("map-zoom-fit").classList.toggle("on", mode === "contain");
  if ($("map-zoom-cover")) $("map-zoom-cover").classList.toggle("on", mode === "cover");
}

function setMapFillMode(mode) {
  ui.mapFillMode = mode === "contain" ? "contain" : "cover";
  try {
    window.localStorage.setItem("mw-map-fill-mode", ui.mapFillMode);
  } catch (error) {
    /* 隐私模式下写不进缓存，本次仍然生效 */
  }
  renderMapFillSwitch();
}

function fitMapToCanvas({ silent = false, mode = "" } = {}) {
  const canvas = $("canvas");
  if (!canvas) return;
  if (canvas.clientWidth < 60 || canvas.clientHeight < 60) return;
  const level = ui.mapLevel === "zone" ? "zone" : "world";
  const list = level === "zone" ? nodesInZone(ui.selectedZone) : zones();
  if (!(list || []).length) {
    if (!silent) toast(level === "zone" ? "这个区域里还没有地点" : "还没有区域");
    return;
  }
  const xs = list.map((item) => num(item.x, 0));
  const ys = list.map((item) => num(item.y, 0));
  const minX = Math.min(...xs) - 4;
  const minY = Math.min(...ys) - 16;
  const maxX = Math.max(...xs) + 4;
  const maxY = Math.max(...ys) + 4;
  const contentW = Math.max(1, maxX - minX + MAP_NODE_W);
  const contentH = Math.max(1, maxY - minY + MAP_NODE_H);
  const room = mapViewportRoom();
  if (!room || room.width < 30 || room.height < 30) return;
  const availW = room.width;
  const availH = room.height;
  // 「适应」按短边算：整张图都在视野里；「填满」按长边算：放大到盖住整块画布。
  // 完整取景允许比手动缩放更小，密集地图在小窗口中也能放下。
  const cover = (mode || mapFillMode()) === "cover";
  const ratio = cover
    ? Math.max(availW / contentW, availH / contentH)
    : Math.min(availW / contentW, availH / contentH);
  // 「适应」在很空的图上不至于糊成一片；「填满」为了铺满可以放大得多一点，
  // 但也不至于把两三个节点撑满整块画布。
  const scale = Math.max(0.05, Math.min(cover ? 2.0 : 1.6, ratio));
  ui.mapView = {
    scale,
    x: room.x + (availW - contentW * scale) / 2 - minX * scale,
    y: room.y + (availH - contentH * scale) / 2 - minY * scale,
  };
  ui.mapViewReady = true;
  ui.mapViewAuto = true;
  applyMapView();
  if (!silent) toast(level === "zone" ? "地点已经放进视野" : "区域已经放进视野");
}

/**
 * 重新铺开：把当前这一层的坐标交给后端按窗口形状重算。
 * 只改编辑器里的草稿，不点保存就什么都不会写进配置。
 */
async function relayoutMap() {
  const level = ui.mapLevel === "zone" ? "zone" : "world";
  const zone = zones().find((item) => item.id === ui.selectedZone);
  const inside = level === "zone" ? nodesInZone(ui.selectedZone) : [];
  const count = level === "zone" ? inside.length : zones().length;
  if (count < 2) {
    toast(level === "zone" ? "这个区域里至少要有两个地点" : "至少要有两个区域");
    return;
  }
  const ok = await confirmDialog({
    title: level === "zone" ? "重新铺开这个区域" : "重新铺开整张地图",
    message: level === "zone"
      ? "把区域里的地点按当前窗口形状重新排成网格。位置会先体现在草稿里，点「保存」才写进配置。"
      : "按当前窗口形状重新摆放所有区域：有路线的靠近，没路线的散开，整张图铺满画布。"
        + "位置先体现在草稿里，点「保存」才写进配置。",
    confirmText: "重新铺开",
  });
  if (!ok) return;
  let result;
  if (level === "zone") {
    result = await apiPost("map/layout", {
      level: "zone",
      count,
      aspect: mapViewportAspect(),
    });
    const positions = result.positions || [];
    inside.forEach((node, index) => {
      const point = positions[index];
      if (!Array.isArray(point)) return;
      node.x = Math.round(num(point[0]));
      node.y = Math.round(num(point[1]));
    });
  } else {
    result = await apiPost("map/layout", {
      level: "world",
      aspect: mapViewportAspect(),
      zones: zones().map((item) => ({
        id: item.id,
        is_home: Boolean(item.is_home),
      })),
      zone_edges: zoneEdges().map((edge) => ({
        from_zone: edge.from_zone,
        to_zone: edge.to_zone,
      })),
    });
    const positions = result.positions || {};
    zones().forEach((item) => {
      const point = positions[item.id];
      if (!Array.isArray(point)) return;
      item.x = Math.round(num(point[0]));
      item.y = Math.round(num(point[1]));
    });
  }
  markDirty();
  renderMap();
  renderNodeForm();
  centerMapView();
  toast(
    level === "zone"
      ? `已重新铺开「${(zone && (zone.name || zone.id)) || "这个区域"}」，记得保存`
      : `已重新铺开 ${count} 个区域，记得保存`,
  );
}

/** 只调整视野，不移动任何节点；生成完地图后用。 */
function centerMapView() {
  fitMapToCanvas({ silent: true });
}

/** 滚轮缩放 + 拖拽空白处平移；只绑一次。 */
function bindMapCanvas() {
  const canvas = $("canvas");
  if (!canvas || canvas.dataset.mapBound === "1") return;
  canvas.dataset.mapBound = "1";
  canvas.addEventListener(
    "wheel",
    (event) => {
      if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
        event.preventDefault();
        mapZoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX, event.clientY);
      }
    },
    { passive: false },
  );
  canvas.addEventListener("mousedown", (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (event.target.closest(".node") || event.target.closest(".portal-chip")) return;
    if (event.target.closest(".edge-hit")) return;
    event.preventDefault();
    const view = ui.mapView || (ui.mapView = { scale: 1, x: 0, y: 0 });
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = view.x;
    const originY = view.y;
    canvas.classList.add("panning");
    const onMove = (moveEvent) => {
      view.x = originX + (moveEvent.clientX - startX);
      view.y = originY + (moveEvent.clientY - startY);
      ui.mapViewReady = true;
      ui.mapViewAuto = false;
      applyMapView();
    };
    const onUp = () => {
      canvas.classList.remove("panning");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  canvas.addEventListener("dblclick", (event) => {
    if (event.target.closest(".node")) return;
    mapZoomBy(1.4, event.clientX, event.clientY);
  });
}

function bindSegmented(segId, panes) {
  const seg = $(segId);
  if (!seg) return;
  const buttons = Array.from(seg.querySelectorAll("button[data-seg]"));
  const show = (key) => {
    buttons.forEach((item) => item.classList.toggle("on", item.dataset.seg === key));
    Object.entries(panes).forEach(([name, paneId]) => {
      const pane = $(paneId);
      if (pane) pane.classList.toggle("hidden", name !== key);
    });
  };
  buttons.forEach((item) => {
    item.addEventListener("click", () => show(item.dataset.seg));
  });
}

function bindFilterToggle(buttonId, scopeSelector) {
  const button = $(buttonId);
  const panel = document.querySelector(`${scopeSelector} .filter-extra`);
  if (!button || !panel) return;
  button.addEventListener("click", () => {
    const open = !panel.classList.toggle("hidden");
    button.classList.toggle("on", open);
    button.textContent = open ? "收起筛选 ▴" : "更多筛选 ▾";
  });
}

/** 顶栏里那一行控件会随窗口换行，量一次实际高度，地图舞台才知道自己该多高。 */
function syncTopbarHeight() {
  const bar = document.querySelector(".topbar");
  if (!bar) return;
  const height = Math.round(bar.getBoundingClientRect().height);
  if (height > 0) {
    document.documentElement.style.setProperty("--topbar-h", `${height}px`);
  }
}

/** 「范围说明」气泡：本页单独配置 + 继承说明。默认收起，顶栏永远只有一行。 */
function setScopePanelOpen(open) {
  ui.scopePanelOpen = Boolean(open);
  const panel = $("scope-popover");
  if (panel) panel.classList.toggle("hidden", !ui.scopePanelOpen);
  const toggle = $("config-bar-toggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(ui.scopePanelOpen));
    toggle.classList.toggle("on", ui.scopePanelOpen);
  }
}

function showTab(name, button) {
  ui.memoryDetailRevision = (ui.memoryDetailRevision || 0) + 1;
  const openLifeSchedules = name === "schedules";
  const lifeDestination = {events: "experiences", schedules: "today"}[name];
  if (lifeDestination) {
    lifePage.select(lifeDestination);
    name = "life"; button = null;
  }
  const target = button || document.querySelector(`#tabs button[data-tab="${name}"]`);
  document.querySelectorAll("#tabs button").forEach((item) => {
    item.classList.toggle("active", item === target);
    if (item === target) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  document.querySelectorAll(".tab").forEach((section) => {
    section.classList.toggle("active", section.id === `tab-${name}`);
  });
  const title = $("page-title");
  if (title && target) title.textContent = target.textContent.trim();
  const app = $("app");
  if (app) app.classList.toggle("map-focus", name === "map");
  updateWorkspaceContext();
  syncTopbarHeight();
  if (name === "status") refreshStatus();
  if (name === "visits") visitsPage.reload();
  else visitsPage.clearSecrets();
  if (name === "events") loadEvents();
  if (name === "contacts") loadContacts();
  if (name === "relationships") relationshipsPage.reload();
  if (name === "memories") loadMemories();
  if (name === "thoughts") loadThoughts();
  else emotionRecords.clear();
  if (name === "logs") loadLogs();
  if (name === "model-calls") modelCallsPage.reload();
  if (name === "life") {
    lifePage.reload();
    if ($("tab-life").dataset.lifeView === "week") lifePage.loadWeek();
  }
  else for (const manager of document.querySelectorAll('.life-manager[open]')) manager.close();
  if (openLifeSchedules) lifePage.openSchedules();
  if (name === "schedules") loadScheduleHistory();
  if (name === "ticks") loadTicks();
  if (name === "map") {
    renderMap();
    loadOverview();
  }
  if (name === "debug") {
    loadTools();
    showDebugPlaceholder();
  }
  if (name === "presets") loadPresets();
  renderConfigScope();
}

function bindButtons() {
  bindConfigScopes();
  if ($("sidebar-toggle")) {
    $("sidebar-toggle").addEventListener("click", () => {
      setSidebarRail(!$("app").classList.contains("side-rail"));
    });
  }
  if ($("thoughts-refresh")) {
    $("thoughts-refresh").addEventListener("click", loadThoughts);
  }
  if ($("ticks-refresh")) {
    $("ticks-refresh").addEventListener("click", loadTicks);
  }
  if ($("schedule-history-refresh")) {
    $("schedule-history-refresh").addEventListener("click", loadScheduleHistory);
  }
  if ($("thought-session")) {
    $("thought-session").addEventListener("change", loadThoughts);
  }
  $("thought-date")?.addEventListener("change", () => {
    ui.thoughtDate = $("thought-date").value; ui.thoughtRenderLimit = 40; renderThoughtsPage();
  });
  if ($("thoughts-clear")) {
    $("thoughts-clear").addEventListener("click", clearThoughts);
  }
  if ($("config-bar-toggle")) {
    $("config-bar-toggle").addEventListener("click", (event) => {
      event.stopPropagation();
      setScopePanelOpen(!ui.scopePanelOpen);
    });
    document.addEventListener("click", (event) => {
      if (!ui.scopePanelOpen) return;
      if (event.target.closest("#scope-popover") || event.target.closest("#config-bar-toggle")) return;
      setScopePanelOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && ui.scopePanelOpen) setScopePanelOpen(false);
    });
  }
  $("save").addEventListener("click", saveAll);
  bindFilterToggle("memory-filter-toggle", "#tab-memories");
  bindFilterToggle("log-filter-toggle", "#tab-logs");
  bindSegmented("session-seg", { sessions: "session-pane", groups: "group-pane" });
  if ($("theme-toggle")) {
    $("theme-toggle").addEventListener("click", openAppearancePicker);
  }
  if ($("hero-goto-events")) {
    $("hero-goto-events").addEventListener("click", () => showTab("events"));
  }
  ["map-fit", "map-fit-zone"].forEach((id) => {
    if ($(id)) {
      $(id).addEventListener("click", () => {
        setMapFillMode("contain");
        fitMapToCanvas({ mode: "contain" });
      });
    }
  });
  ["map-relayout", "map-relayout-zone"].forEach((id) => {
    if ($(id)) $(id).addEventListener("click", relayoutMap);
  });
  if ($("debug-expand")) {
    $("debug-expand").addEventListener("click", () => {
      const sections = Array.from(document.querySelectorAll("#debug-output .debug-section"));
      const open = $("debug-expand").dataset.expanded !== "1";
      sections.forEach((item) => {
        if (open) item.setAttribute("open", "open");
        else item.removeAttribute("open");
      });
      applyDebugExpandState();
    });
  }
  if ($("debug-copy")) {
    $("debug-copy").addEventListener("click", () => {
      const text = String(ui.debugPrompt || "");
      if (!text) {
        toast("先点一次「预览接管请求」或「预览自主提示词」");
        return;
      }
      copyText(text);
    });
  }
  if ($("action-view-cards")) {
    ui.actionView = readActionView();
    $("action-view-cards").addEventListener("click", () => {
      ui.actionView = "cards";
      applyActionView();
    });
    $("action-view-table").addEventListener("click", () => {
      ui.actionView = "table";
      applyActionView();
    });
  }
  if ($("settings-save-top")) {
    $("settings-save-top").addEventListener("click", saveAll);
  }
  if ($("settings-search")) {
    $("settings-search").addEventListener("input", (event) =>
      searchSettings(event.target.value),
    );
  }
  if ($("event-refresh")) {
    $("event-refresh").addEventListener("click", loadEvents);
  }
  if ($("event-generate")) {
    $("event-generate").addEventListener("click", generateEventDrafts);
  }
  if ($("contacts-refresh")) {
    $("contacts-refresh").addEventListener("click", () =>
      setContactsView(ui.contactsView),
    );
  }
  if ($("contacts-consolidate")) {
    $("contacts-consolidate").addEventListener("click", async () => {
      const session = $("contacts-session") ? $("contacts-session").value : "";
      if (!session) return;
      toast("正在整理…（会调用「记忆整理模型」）");
      try {
        const result = await apiPost("profile/consolidate", { session });
        toast(result.note || result.summary || "整理完了");
        loadContacts();
      } catch (error) {
        toast(error.message || "整理失败");
      }
    });
  }
  if ($("contacts-preview")) {
    $("contacts-preview").addEventListener("click", async () => {
      const session = $("contacts-session") ? $("contacts-session").value : "";
      if (!session) return;
      toast("正在跑一遍整理（只看结果，不写库）…");
      try {
        const result = await apiPost("profile/consolidate", {
          session,
          dry_run: true,
        });
        renderConsolidatePreview(result);
      } catch (error) {
        toast(error.message || "预览失败");
      }
    });
  }
  if ($("contacts-search")) {
    $("contacts-search").addEventListener("input", renderContactsList);
  }
  if ($("contacts-clear")) {
    $("contacts-clear").addEventListener("click", async () => {
      const session = $("contacts-session") ? $("contacts-session").value : "";
      if (!session) return;
      const count = (ui.contacts || []).length;
      const sure = await confirmDialog({
        title: "清空通讯录",
        message:
          `这个会话组里她认识的人（现在 ${count} 个）会全部被忘掉：` +
          "画像、事实、关系、好感记录一起删，没法撤回；关系档位、会话白名单、聊天记录都不动。",
        confirmText: count ? `忘掉这 ${count} 个人` : "清空",
      });
      if (!sure) return;
      try {
        const result = await apiPost("profile/forget-all", { session });
        ui.contactUser = "";
        toast(
          result.people
            ? `清空好了：忘掉 ${result.people} 个人`
            : "本来就没人，通讯录已经是空的",
        );
        await loadContacts();
      } catch (error) {
        toast(error.message || "清空失败");
      }
    });
  }
  $("contacts-open-relationship").addEventListener("click", () => {
    const uid = ui.contactUser;
    contactWorkbench.close();
    showTab("relationships");
    relationshipsPage.select(uid);
  });
  if ($("contacts-session")) {
    $("contacts-session").addEventListener("change", () => {
      $("contacts-session").title = $("contacts-session").selectedOptions[0]?.textContent || "";
      ui.contactUser = "";
      setContactsView(ui.contactsView);
    });
  }

  document.querySelectorAll("[data-contacts-view]").forEach((button) => {
    button.addEventListener("click", () => setContactsView(button.dataset.contactsView));
  });
  const contactFilterMap = {
    "contacts-filter-all": "all",
    "contacts-filter-detailed": "detailed",
    "contacts-filter-locked": "locked",
    "contacts-filter-duplicates": "duplicates",
  };
  Object.entries(contactFilterMap).forEach(([id, value]) => {
    if (!$(id)) return;
    $(id).addEventListener("click", () => {
      ui.contactsFilter = value;
      Object.keys(contactFilterMap).forEach((buttonId) => {
        $(buttonId)?.classList.toggle("on", contactFilterMap[buttonId] === value);
      });
      renderContactsList();
    });
  });
  if ($("contacts-sort")) {
    ui.contactsSort = bindPeopleSort($("contacts-sort"), [
      ["recent", "最近联系"], ["affinity", "好感 · 从高到低"], ["affinity_asc", "好感 · 从低到高"],
      ["name", "称呼顺序"], ["messages", "交谈次数 · 从多到少"], ["profile", "画像完整度 · 从高到低"],
    ], value => {
      ui.contactsSort = value;
      renderContactsList();
    }, "按当前会话中的联系人数据排序，切换会话后沿用所选方式。");
  }
  document.querySelectorAll("[data-contact-detail-tab]").forEach((button) => {
    button.addEventListener("click", () =>
      setContactDetailTab(button.dataset.contactDetailTab),
    );
  });
  if ($("contacts-audit-refresh")) {
    $("contacts-audit-refresh").addEventListener("click", loadContactsAudit);
  }
  if ($("contacts-audit-search")) {
    let timer = null;
    $("contacts-audit-search").addEventListener("input", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(loadContactsAudit, 250);
    });
  }
  if ($("contacts-audit-action")) {
    $("contacts-audit-action").addEventListener("change", loadContactsAudit);
  }
  if ($("contacts-audit-export")) {
    $("contacts-audit-export").addEventListener("click", async () => {
      const session = $("contacts-session") ? $("contacts-session").value : "";
      try {
        await bridge.download(
          "profile/weaver/audit-csv",
          { session },
          "my-world-profile-audit.csv",
        );
      } catch (error) {
        toast(error.message || "导出失败");
      }
    });
  }
  if ($("contacts-data")) {
    $("contacts-data").addEventListener("click", (event) => {
      const node = event.target.closest("[data-data-act]");
      if (!node) return;
      contactsDataAction(node);
    });
  }
  if ($("contacts-goto-sessions")) {
    $("contacts-goto-sessions").addEventListener("click", () => {
      const button = document.querySelector('#tabs button[data-tab="sessions"]');
      if (button) button.click();
    });
  }
  if ($("contacts-list")) {
    $("contacts-list").addEventListener("click", (event) => {
      const row = event.target.closest(".contact-card");
      if (!row) return;
      ui.contactUser = row.dataset.user;
      loadContactDetail(ui.contactUser);
    });
  }
  if ($("contacts-detail")) {
    $("contacts-detail").addEventListener("click", (event) => {
      const node = event.target.closest("[data-act]");
      if (!node) return;
      contactAction(node);
    });
  }
  if ($("event-history")) {
    $("event-history").addEventListener("click", () => openEventModal());
  }
  if ($("event-modal-close")) {
    $("event-modal-close").addEventListener("click", closeEventModal);
  }
  if ($("event-modal-done")) {
    $("event-modal-done").addEventListener("click", closeEventModal);
  }
  if ($("event-modal")) {
    // 点遮罩关掉弹窗（和动作抽屉一个手感）
    $("event-modal").addEventListener("click", (event) => {
      if (event.target === $("event-modal")) closeEventModal();
    });
  }
  if ($("event-submit")) {
    $("event-submit").addEventListener("click", async () => {
      const box = $("event-seed");
      const text = box ? box.value.trim() : "";
      if (!text) {
        toast("先写一件要发生的事，例如：出门忘了带伞");
        return;
      }
      try {
        const data = await apiPost("state/action", { action: "event", text, session: $("status-session").value });
        toast((data && data.note) || "这件事发生了，看她怎么处理");
        if (box) box.value = "";
        ui.events = (data && data.events) || ui.events;
        renderEventsPanel();
        refreshStatus();
      } catch (error) {
        toast(`投递失败：${error.message || error}`);
      }
    });
  }

  $("status-refresh").addEventListener("click", refreshStatus);
  $("status-session").addEventListener("change", () => {
    ui.valuesEdit = false;
    ui.valueDraft = {};
    ui.valueSession = "";
    refreshStatus();
    // 换会话 = 可能换了人格：简易人设跟着刷新一遍
    if (typeof ui.loadPersonaBrief === "function") {
      ui.loadPersonaBrief({ overwrite: true });
    }
  });
  $("values-edit").addEventListener("click", () => {
    if (ui.valuesEdit) return saveValueDraft();
    ui.valuesEdit = true;
    ui.valueSession = $("status-session").value;
    ui.valueDraft = {};
    renderValueRows(((ui.status || {}).values) || {}, ui.status || {});
  });
  $("state-tick").addEventListener("click", () => stateAction("tick"));
  $("state-decide").addEventListener("click", () => stateAction("decide", { force: true }));
  $("state-interrupt").addEventListener("click", () => stateAction("interrupt"));
  $("state-wake").addEventListener("click", () => stateAction("wake"));
  $("state-clear-context").addEventListener("click", clearChatContext);
  $("status-nickname-save").addEventListener("click", saveNickname);
  $("status-nickname-fetch").addEventListener("click", () => nicknameAction("refresh_nickname"));
  // 锁定 / 解锁合成一个按钮：按钮文字跟着当前状态走
  $("status-nickname-toggle").addEventListener("click", () => {
    const locked = Boolean((ui.status || {}).nickname_locked);
    nicknameAction(locked ? "unlock_nickname" : "lock_nickname");
  });
  $("status-nickname-reset").addEventListener("click", () => nicknameAction("reset_nickname"));

  $("map-routes")?.addEventListener("click", openMapRoutes);
  $("map-back").addEventListener("click", backToWorldMap);
  const weatherRefresh = $("map-weather-refresh");
  if (weatherRefresh) weatherRefresh.addEventListener("click", refreshWeatherNow);
  $("zone-add").addEventListener("click", addZone);
  if ($("zone-generate")) {
    $("zone-generate").addEventListener("click", generateZoneDrafts);
  }
  if ($("map-generate-all")) {
    $("map-generate-all").addEventListener("click", generateWorldMapDrafts);
  }
  $("zone-delete").addEventListener("click", deleteZone);
  $("zone-edge-add").addEventListener("click", addPortal);
  $("map-json").addEventListener("click", editMapJson);
  $("zone-enter").addEventListener("click", () => {
    if (!ui.selectedZone) {
      toast("先选中一个区域");
      return;
    }
    enterZone(ui.selectedZone);
  });
  $("node-add").addEventListener("click", addNode);
  $("node-delete").addEventListener("click", deleteNode);
  $("edge-add").addEventListener("click", addEdge);
  $("portal-add").addEventListener("click", addPortal);
  $("map-session").addEventListener("change", renderMap);
  $("map-show-all").addEventListener("change", renderMap);
  bindMapCanvas();
  if ($("map-zoom-in")) {
    $("map-zoom-in").addEventListener("click", () => mapZoomBy(1.2));
  }
  if ($("map-tools-toggle")) {
    $("map-tools-toggle").addEventListener("click", () =>
      applyMapToolsCollapsed(!ui.mapToolsCollapsed),
    );
  }
  if ($("map-zoom-out")) {
    $("map-zoom-out").addEventListener("click", () => mapZoomBy(1 / 1.2));
  }
  if ($("map-zoom-fit")) {
    $("map-zoom-fit").addEventListener("click", () => {
      setMapFillMode("contain");
      fitMapToCanvas({ mode: "contain" });
    });
  }
  if ($("map-zoom-cover")) {
    $("map-zoom-cover").addEventListener("click", () => {
      setMapFillMode("cover");
      fitMapToCanvas({ mode: "cover" });
    });
  }
  renderMapFillSwitch();
  document.querySelectorAll("#tab-map [data-label-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      ui.mapLabelMode = button.dataset.labelMode || "smart";
      try {
        window.localStorage.setItem("mw-map-label-mode", ui.mapLabelMode);
      } catch (error) {
        /* 隐私模式下写不进缓存，本次仍然生效 */
      }
      renderMap();
    });
  });
  const mapSide = $("map-side");
  const setMapSide = (open) => {
    if (!mapSide) return;
    ui.mapSideOpen = open;
    mapSide.classList.toggle("collapsed", !open);
    const stage = $("map-stage");
    if (stage) stage.classList.toggle("side-open", open);
    if ($("map-side-toggle")) $("map-side-toggle").classList.toggle("on", open);
    scheduleMapViewport();
  };
  if ($("map-side-toggle")) {
    $("map-side-toggle").addEventListener("click", () =>
      setMapSide(mapSide ? mapSide.classList.contains("collapsed") : true),
    );
  }
  if ($("map-side-close")) {
    $("map-side-close").addEventListener("click", () => setMapSide(false));
  }
  setMapSide(window.innerWidth >= 1100);
  let mapWasWide = window.innerWidth >= 1100;
  window.addEventListener("resize", () => {
    const wide = window.innerWidth >= 1100;
    if (mapWasWide && !wide) setMapSide(false);
    mapWasWide = wide;
    syncTopbarHeight();
    const mapTab = $("tab-map");
    if (!mapTab || !mapTab.classList.contains("active")) return;
    scheduleMapViewport();
  });
  $("action-add").addEventListener("click", addAction);
  if ($("action-generate-world")) {
    $("action-generate-world").addEventListener("click", generateWorldActions);
  }
  if ($("action-generate-generic")) {
    $("action-generate-generic").addEventListener("click", generateGenericActions);
  }
  $("action-generate-idle")?.addEventListener("click", generateIdleActions);
  $("action-idle-settings")?.addEventListener("click", editIdleLife);
  // 旧版「从工具导入」入口已经下线（工具调用交回 AstrBot 原生）；元素不在时不要绑。
  $("action-search").addEventListener("input", renderActionGrid);
  $("action-json").addEventListener("click", editActionsJson);
  if ($("action-enable-defaults")) {
    $("action-enable-defaults").addEventListener("click", () =>
      setDefaultActionsEnabled(true),
    );
  }
  if ($("action-disable-defaults")) {
    $("action-disable-defaults").addEventListener("click", () =>
      setDefaultActionsEnabled(false),
    );
  }
  if ($("action-purge-legacy")) {
    $("action-purge-legacy").addEventListener("click", purgeLegacyActions);
  }
  // 动作库的筛选 / 排序 / 批量选择
  const filterMap = {
    "action-filter-virtual": "virtual",
    "action-filter-legacy": "legacy",
    "action-filter-disabled": "disabled",
  };
  Object.entries(filterMap).forEach(([id, key]) => {
    const box = $(id);
    if (!box) return;
    // 筛选是「小胶囊」按钮，不是开关：点一下切换，选中的亮起来。
    box.addEventListener("click", () => {
      ui.actionFilters[key] = !ui.actionFilters[key];
      box.classList.toggle("on", Boolean(ui.actionFilters[key]));
      renderActionGrid();
    });
  });
  $("action-sort").addEventListener("change", () => {
    ui.actionSort = $("action-sort").value || "recent";
    renderActionGrid();
  });
  $("action-filter-reset").addEventListener("click", () => {
    ui.actionFilters = {};
    ui.actionGroup = "";
    ui.actionSort = "recent";
    if ($("action-search")) $("action-search").value = "";
    if ($("action-sort")) $("action-sort").value = "recent";
    Object.keys(filterMap).forEach((id) => {
      if ($(id)) $(id).classList.remove("on");
    });
    renderActionGrid();
  });
  $("action-select-mode").addEventListener("click", () => {
    ui.actionSelectMode = !ui.actionSelectMode;
    $("action-select-mode").classList.toggle("on", ui.actionSelectMode);
    if (!ui.actionSelectMode) ui.actionSelected = new Set();
    ui.actionLastIndex = null;
    renderActionGrid();
  });
  $("action-bulk-enable").addEventListener("click", () => setSelectedActionsEnabled(true));
  $("action-bulk-disable").addEventListener("click", () => setSelectedActionsEnabled(false));
  $("action-bulk-group").addEventListener("click", setSelectedActionsGroup);
  $("action-bulk-delete").addEventListener("click", deleteSelectedActions);
  $("action-bulk-all").addEventListener("click", () => {
    // 只选「现在看得见的」：筛选剩下的就是这么几个动作时，一次全勾上
    visibleActions().forEach((action) => ui.actionSelected.add(String(action.id)));
    ui.actionLastIndex = null;
    renderActionGrid();
  });
  $("action-bulk-invert").addEventListener("click", () => {
    const next = new Set(ui.actionSelected);
    visibleActions().forEach((action) => {
      const id = String(action.id);
      if (next.has(id)) next.delete(id);
      else next.add(id);
    });
    ui.actionSelected = next;
    renderActionGrid();
  });
  $("action-bulk-clear").addEventListener("click", () => {
    ui.actionSelected = new Set();
    ui.actionLastIndex = null;
    renderActionGrid();
  });
  // 「从工具导入」弹窗
  $("import-close").addEventListener("click", closeImportModal);
  $("import-cancel").addEventListener("click", closeImportModal);
  $("import-search").addEventListener("input", () => {
    if (!ui.importState) return;
    ui.importState.keyword = $("import-search").value;
    ui.importState.preview = null;
    renderImportList();
  });
  $("import-group").addEventListener("change", () => {
    if (!ui.importState) return;
    ui.importState.group = $("import-group").value || "";
    ui.importState.preview = null;
    renderImportList();
  });
  $("import-all").addEventListener("click", () => {
    if (!ui.importState) return;
    visibleImportTools().forEach((tool) => ui.importState.chosen.add(tool.name));
    ui.importState.preview = null;
    renderImportList();
  });
  $("import-none").addEventListener("click", () => {
    if (!ui.importState) return;
    ui.importState.chosen = new Set();
    ui.importState.preview = null;
    renderImportList();
  });
  $("import-newonly").addEventListener("click", () => {
    if (!ui.importState) return;
    ui.importState.chosen = new Set(
      visibleImportTools()
        .filter((tool) => !toolImportedActions(tool).length)
        .map((tool) => tool.name),
    );
    ui.importState.preview = null;
    renderImportList();
  });
  ["import-naming", "import-group-mode", "import-scope", "import-duplicate"].forEach((id) => {
    $(id).addEventListener("change", () => {
      syncImportOptionVisibility();
      if (ui.importState) ui.importState.preview = null;
      $("import-preview").classList.add("hidden");
    });
  });
  ["import-enabled", "import-visible", "import-nodes", "import-group-name"].forEach((id) => {
    $(id).addEventListener("change", () => {
      if (ui.importState) ui.importState.preview = null;
      $("import-preview").classList.add("hidden");
    });
  });
  $("import-preview-btn").addEventListener("click", () => runToolImport(true));
  $("import-run").addEventListener("click", () => runToolImport(false));
  $("action-drawer-close").addEventListener("click", closeActionDrawer);
  $("action-cancel").addEventListener("click", closeActionDrawer);
  // 点遮罩等同「取消」：草稿丢掉，不写回列表
  $("drawer-backdrop").addEventListener("click", closeActionDrawer);
  $("action-save").addEventListener("click", () => {
    if (saveActionDraft()) closeActionDrawer();
  });
  $("schedule-add").addEventListener("click", addSchedule);
  if ($("schedule-generate")) {
    $("schedule-generate").addEventListener("click", generateScheduleDrafts);
  }
  const commandMenus = () => document.querySelectorAll(".command-menu[open], .directory-options[open], .contacts-management[open]");
  document.addEventListener("click", (event) => commandMenus().forEach(menu => {
    if (!menu.contains(event.target)) menu.open = false;
  }));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    commandMenus().forEach(menu => { menu.open = false; });
  });
  $("event-auto")?.addEventListener("click", editAutoEvents);
  $("memory-policy")?.addEventListener("click", editMemoryPolicy);
  if ($("schedule-auto")) {
    $("schedule-auto").addEventListener("click", editAutoSchedules);
  }
  // 「立即执行用哪个会话」也决定落点里能勾哪些：换了就重画表单
  $("schedule-session").addEventListener("change", () => renderScheduleForm());
  $("session-add").addEventListener("click", addSession);
  $("group-add").addEventListener("click", addGroup);
  $("memory-search").addEventListener("click", loadMemories);
  $("memory-session").addEventListener("change", loadMemories);
  $("memory-add").addEventListener("click", addMemory);
  $("memory-select-all").addEventListener("click", () =>
    toggleSelectAll("memory-list", "memorySelection"),
  );
  $("memory-delete-selected").addEventListener("click", () =>
    deleteSelected("memory"),
  );
  $("memory-clear").addEventListener("click", () => clearAll("memory"));

  $("log-refresh").addEventListener("click", loadLogs);
  $("log-select-all").addEventListener("click", () =>
    toggleSelectAll("log-list", "logSelection"),
  );
  $("log-delete-selected").addEventListener("click", () => deleteSelected("log"));
  $("log-clear").addEventListener("click", () => clearAll("log"));
  $("log-session").addEventListener("change", loadLogs);
  $("log-type").addEventListener("change", loadLogs);
  $("log-limit").addEventListener("change", loadLogs);
  $("log-keyword").addEventListener("keydown", (event) => {
    if (event.key === "Enter") loadLogs();
  });
  $("log-export").addEventListener("click", async () => {
    const session = $("log-session").value;
    if (!session) return;
    try {
      await bridge.download("logs/export", { session }, "my-world-logs.json");
      toast("已开始下载日志");
    } catch (error) {
      toast(error.message || "导出失败");
    }
  });
  $("memory-export").addEventListener("click", () => {
    const session = $("memory-session").value;
    bridge
      .download("memories/export", { session }, "my-world-memories.json")
      .then(() => toast("已开始下载记忆"))
      .catch((error) => toast(error.message || "导出失败"));
  });
  $("pwd-save").addEventListener("click", savePassword);
  $("restore-default").addEventListener("click", restoreDefault);
  $("debug-inject").addEventListener("click", () => loadPrompt("takeover"));
  $("preset-save").addEventListener("click", saveCurrentAsPreset);
  $("preset-import").addEventListener("click", importPreset);
  $("preset-new-default").addEventListener("click", newDefaultPreset);
  $("preset-refresh").addEventListener("click", loadPresets);
  $("debug-auto").addEventListener("click", () => loadPrompt("autonomous"));
  $("debug-session").addEventListener("change", resetDebugPreview);
  $("debug-backup").addEventListener("click", async () => {
    try {
      const result = await apiPost("backup", {});
      toast(`已备份：${result.file}`);
    } catch (error) {
      toast(error.message || "备份失败");
    }
  });

  ui.statusTimer = window.setInterval(() => {
    if ($("tab-status").classList.contains("active")) refreshStatus();
  }, 10000);
  ui.logTimer = window.setInterval(() => {
    if ($("log-auto").checked && $("tab-logs").classList.contains("active")) loadLogs();
  }, 5000);
  ui.ticksTimer = window.setInterval(() => {
    if ($("ticks-auto").checked && $("tab-ticks").classList.contains("active")) loadTicks();
  }, 5000);
  ui.mapTimer = window.setInterval(() => {
    if ($("tab-map").classList.contains("active")) loadOverview();
  }, 10000);
}

async function saveAll() {
  setSaveState("保存中…");
  try {
    if (ui.scope) {
      const result = await apiPost("config/scope", {
        world: ui.config.world, schedules: ui.config.schedules, blocks: [...ui.scopeBlocks],
      });
      ui.dirty = false;
      ui.dirtyTabs.clear();
      await loadAll();
      setSaveState("会话配置已保存并生效");
      toast((result.warnings || []).length ? `已保存，提醒：${result.warnings.join("；")}` : "会话配置已保存并生效");
      return true;
    }
    const worldResult = await apiPost("config/world", { world: ui.config.world });
    const scheduleResult = await apiPost("config/schedules", {
      schedules: ui.config.schedules,
    });
    const sessionResult = await apiPost("config/sessions", {
      sessions: ui.config.sessions,
    });
    const warnings = [
      ...(worldResult.warnings || []),
      ...(scheduleResult.warnings || []),
      ...(sessionResult.warnings || []),
      ...toolActionWarnings(),
    ];
    // 保存时顺手给缺意图的工具 / 指令步骤补的意图（写进配置了，编辑器里能看到）
    const autoIntents = scheduleResult.filled || [];
    // 保存即生效：不用再单独点「热加载」
    ui.dirty = false;
    ui.dirtyTabs.clear();
    renderSettingsTabs();
    setSaveState("已保存并生效");
    toast(
      warnings.length
        ? `已保存并生效，提醒：${warnings.join("；")}`
        : autoIntents.length
          ? `已保存并生效，顺手补了这些步骤的意图：${autoIntents.join("；")}`
          : "已保存并生效",
    );
    await loadAll();
    return true;
  } catch (error) {
    setSaveState("保存失败");
    toast(error.message || "保存失败");
    return false;
  }
}

/** 工具型动作必须选工具；没选的在这里统一提醒（仍然允许保存，运行时会跳过并写日志）。 */
function toolActionWarnings() {
  // 停用的动作运行时会被直接跳过，别再拿它来烦用户
  const live = actions().filter((action) => action.enabled !== false);
  const missing = live
    .filter((action) => action.llm_level === "tool" && !actionToolNames(action).length)
    .map((action) => action.name || action.id);
  const noCommand = live
    .filter((action) => action.llm_level === "command" && !String(action.trigger_command || "").trim())
    .map((action) => action.name || action.id);
  const warnings = [];
  if (missing.length) warnings.push(`这些工具型动作还没选工具，会被跳过：${missing.join("、")}`);
  if (noCommand.length) {
    warnings.push(`这些指令型动作还没填要触发的指令，会被跳过：${noCommand.join("、")}`);
  }
  return warnings.concat(missingToolActionWarnings());
}

/**
 * 工具型动作里，配的工具在 AstrBot 里一个都不存在的那些。
 *
 * 「找不到工具」只会体现在运行时的跳过日志里，用户不点开日志根本不知道，
 * 所以在状态页和动作页都挂一条横幅直接说出来。
 */
function missingToolActions() {
  const installed = new Set((ui.tools || []).map((item) => item.name));
  const installedList = Array.from(installed);
  // 只配了一个工具的动作允许按前缀对上（官方搜索工具叫 web_search_tavily 这类）
  const usable = (names) => {
    if (!names.length) return false;
    if (names.some((name) => installed.has(name))) return true;
    if (names.length > 1) return false;
    const wanted = String(names[0]).toLowerCase();
    return wanted.length >= 5 && installedList.some((name) => name.toLowerCase().startsWith(wanted));
  };
  return actions()
    .filter((action) => action.enabled !== false)
    .filter((action) => action.llm_level === "tool")
    .map((action) => {
      const names = actionToolNames(action);
      const fallbacks = Array.isArray(action.tool_fallbacks)
        ? action.tool_fallbacks.filter(Boolean)
        : [];
      const all = Array.from(new Set(names.concat(fallbacks)));
      if (!all.length) return null; // 一个工具都没选：上面那条提醒负责
      if (usable(names) || fallbacks.some((name) => usable([name]))) return null;
      return { name: action.name || action.id, tools: all };
    })
    .filter(Boolean);
}

function missingToolActionWarnings() {
  const missing = missingToolActions();
  if (!missing.length) return [];
  const detail = missing
    .map((item) => `${item.name}（${item.tools.join(" / ")}）`)
    .join("；");
  return [
    `有 ${missing.length} 个工具型动作对应的工具在 AstrBot 里不存在，点了会被跳过：${detail}`,
  ];
}

/** 把「工具不存在」提醒画到状态页和动作页的横幅上。 */
function renderToolWarnings() {
  const missing = missingToolActions();
  const targets = [
    $("status-banner"),
    $("action-banner"),
    $("debug-banner"),
  ].filter(Boolean);
  targets.forEach((box) => {
    if (!missing.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = "";
    box.appendChild(
      el("span", "banner-icon", "⚠"),
    );
    const body = el("div", "banner-body");
    body.appendChild(
      el(
        "div",
        "banner-title",
        `有 ${missing.length} 个工具型动作对应的工具不存在，执行时会被跳过`,
      ),
    );
    body.appendChild(
      el(
        "div",
        "banner-detail",
        missing
          .map((item) => `${item.name} → ${item.tools.join(" / ")}`)
          .join("　·　"),
      ),
    );
    body.appendChild(
      el(
        "div",
        "banner-hint",
        "在动作里把工具换成 AstrBot 里已经装好的那个（搜索、天气这类内置动作也带备选，装任意一个搜索工具就能用）。",
      ),
    );
    box.appendChild(body);
  });
}

/** 一个动作挂了哪些工具（新写法 tool_names 优先，兼容老的 tool_name）。 */
function actionToolNames(action) {
  const list = Array.isArray(action.tool_names) ? action.tool_names.filter(Boolean) : [];
  if (list.length) return list;
  return action.tool_name ? [action.tool_name] : [];
}

/* ================================================================== */
/* 实时状态                                                             */
/* ================================================================== */

/** 手改群名片（走平台的 set_group_card）。 */
async function saveNickname() {
  const sessionId = $("status-session").value;
  const text = String($("status-nickname").value || "").trim();
  if (!sessionId) return;
  if (!text) {
    toast("名片不能为空");
    return;
  }
  try {
    const result = await apiPost("state/action", {
      session: sessionId,
      action: "set_nickname",
      text,
    });
    // 这一组里的每个群都会改一遍，回执里说清改了几个
    toast(result.ok ? result.note || "群名片已改" : result.reason || "改名片失败");
    refreshStatus();
  } catch (error) {
    toast(error.message || "改名片失败");
  }
}

/** 锁定 / 解锁 / 恢复原名。 */
async function nicknameAction(action) {
  const sessionId = $("status-session").value;
  if (!sessionId) return;
  try {
    const result = await apiPost("state/action", { session: sessionId, action });
    if (action === "refresh_nickname") {
      toast(result.ok ? `读到了她现在的群名片：「${result.card}」` : result.note || "没读到群名片");
    } else {
      toast(result.note || "已执行");
    }
    refreshStatus();
  } catch (error) {
    toast(error.message || "执行失败");
  }
}

function contactSessionLabel(session) {
  const key = String(session.session_id || "");
  const parts = key.split(":");
  const number = parts.slice(2).join(":") || key;
  const privateChat = session.type === "private" || parts[1] === "FriendMessage";
  const clean = value => String(value || "").trim();
  const name = clean(session.note) || clean(ui.config.session_names?.[key]) || clean(session.group_name);
  if (privateChat) return `私聊 · ${name ? name + " · " : ""}${number}`;
  return `${name || "群聊"} · ${number}`;
}

function sessionHistoryReason(session) {
  if (ui.config.inactive_session_adapters?.includes(session.session_id)) return "适配器未加载";
  return session.enabled === false ? "已停用" : "";
}

function renderSessionSelects({ labelsOnly = false } = {}) {
  const options = scopeOptions();
  [
    "status-session",
    "memory-session",
    "debug-session",
    "log-session",
    "map-session",
    "schedule-session",
    "contacts-session",
    "thought-session",
  ].forEach((id) => {
    const select = $(id);
    if (!select) return;
    const scopedOptions = id === "thought-session" ? scopeOptions({withMembers: true}) : options;
    if (labelsOnly) {
      // Metadata refresh must not change the loaded contact scope or remove a
      // selected historical session that is absent from current configuration.
      const labels = new Map(scopedOptions.map(item => [item.value, item.label]));
      for (const item of select.options) {
        if (id === "contacts-session" && ui.config.session_names?.[item.value]) {
          const session = ui.sessions.find(row => row.session_id === item.value) || {session_id: item.value};
          item.textContent = contactSessionLabel(session);
        } else if (labels.has(item.value)) {
          item.textContent = labels.get(item.value);
        }
      }
      if (id === "contacts-session") select.title = select.selectedOptions[0]?.textContent || "";
      return;
    }
    const previous = select.value;
    select.innerHTML = "";
    if (!scopedOptions.length) {
      select.appendChild(option("", "（还没有白名单会话）"));
      return;
    }
    const choices = id === "contacts-session"
      ? ui.sessions.map(item => ({value: item.session_id, label: contactSessionLabel(item)}))
      : scopedOptions;
    if (id === "thought-session") {
      const live = choices.filter(item => !item.history);
      const history = choices.filter(item => item.history);
      live.forEach(item => select.appendChild(option(item.value, item.label)));
      if (history.length) {
        const archived = document.createElement("optgroup");
        archived.label = "历史会话";
        history.forEach(item => archived.appendChild(option(item.value, item.label)));
        select.appendChild(archived);
      }
    } else {
      choices.forEach((item) => select.appendChild(option(item.value, item.label)));
    }
    select.value = choices.some((item) => item.value === previous)
      ? previous
      : select.options[0]?.value || "";
    if (id === "contacts-session") select.title = select.selectedOptions[0]?.textContent || "";
  });
}

/**
 * 编辑器里所有"选会话"的地方都列这个：会话组 + 没进组的会话。
 *
 * ``withMembers``：连组里的成员会话也一起列（日程的落点需要——勾组是把话落在组代表那里，
 * 想指定"就说给这个群听"得能单独勾到它）。
 * ``onlyFor``：只列"这个会话那一组"的东西（它自己那个组 + 组里的会话）。
 * 日程的落点用它——落点只在"她这一处"里挑，跨组选了也没意义。
 */
function scopeOptions({ withMembers = false, onlyFor = "" } = {}) {
  const options = [];
  const grouped = new Set();
  const ownerOf = new Map();
  const sessionsById = new Map(ui.sessions.map(session => [session.session_id, session]));
  const scopeOwner = onlyFor ? groupOwning(onlyFor) : null;
  groups().forEach((group) => {
    if (onlyFor && (!scopeOwner || String(group.id) !== String(scopeOwner.id))) return;
    (group.sessions || []).forEach((id) => {
      grouped.add(id);
      ownerOf.set(id, group);
    });
    const history = (group.sessions || []).length > 0 && group.sessions.every(id => {
      const session = sessionsById.get(id);
      return session && sessionHistoryReason(session);
    });
    options.push({
      value: group.id,
      label: `组：${group.name || group.id}（${(group.sessions || []).length} 个会话）`,
      desc: (group.sessions || []).join("、") || "（还没有成员）",
      history,
    });
  });
  ui.sessions.forEach((session) => {
    const owner = ownerOf.get(session.session_id);
    if (onlyFor) {
      const belongs = owner && scopeOwner && String(owner.id) === String(scopeOwner.id);
      const isSelf = String(session.session_id) === String(onlyFor);
      if (!belongs && !isSelf) return;
    }
    if (owner && !withMembers) return;
    options.push({
      value: session.session_id,
      label: contactSessionLabel(session),
      history: sessionHistoryReason(session),
      desc:
        (session.type === "private" ? "私聊" : "群聊") +
        (owner ? ` · 属于「${owner.name || owner.id}」` : ""),
    });
  });
  // 兜底：onlyFor 指向一个已经不在名单里的会话（删过又加、id 变了）时，
  // 别给一个空列表让人没法选——退回"全都列出来"。
  if (onlyFor && !options.length) return scopeOptions({ withMembers });
  return options;
}

/**
 * 这里传进来的可能是**会话 id**，也可能是**组 id**。
 *
 * 「选会话」那一排下拉的第一个选项就是组（`options[0].value` = 组 id），
 * 只认会话 id 的话就会返回 null → 日程的落点列表直接空掉（删过会话又加回来时最容易撞上）。
 */
function groupOwning(sessionId) {
  const wanted = String(sessionId || "");
  if (!wanted) return null;
  const all = groups();
  return (
    all.find((group) => String(group.id) === wanted) ||
    all.find((group) =>
      (group.sessions || []).some((id) => String(id) === wanted),
    ) ||
    null
  );
}

const PLAN_SOURCES = {
  rule: "规则决策",
  llm: "大模型自己安排",
  schedule: "日程的后续步骤",
  forced: "极端保护（强制）",
};

/** 把计划渲染成人话，而不是一坨 JSON。 */
function formatPlan(plan) {
  if (!plan) return "（没有进行中的计划——她现在是自由状态，等下一轮 tick 再决定）";
  const lines = [];
  const source = PLAN_SOURCES[plan.source] || plan.source;
  if (source) lines.push(`来源：${source}`);
  if (plan.reason) lines.push(`原因：${plan.reason}`);
  const steps = plan.steps || [];
  const current = Number(plan.current_step || 0);
  if (steps.length) lines.push("步骤：");
  steps.forEach((step, index) => {
    const mark = index < current ? "✅" : index === current ? "▶" : "·";
    const definition = actions().find((item) => item.id === step.action);
    const name = definition ? definition.name || definition.id : step.action;
    const where = step.target_node ? ` → ${nodeLabel(step.target_node)}` : "";
    const what = (step.messages || []).length ? `：${step.messages.join(" / ")}` : "";
    lines.push(`${mark} ${name}${where}${what}`);
  });
  if (plan.valid_for) lines.push(`有效期：${Math.round(Number(plan.valid_for) / 60)} 分钟`);
  return lines.join("\n") || "（计划是空的）";
}

/** 数值条的颜色规则：精力越高越好，孤独/无聊越低越好，其余两种算中性。 */
const VALUE_TONES = {
  energy: "high",
  loneliness: "low",
  boredom: "low",
  curiosity: "neutral",
  affect: "neutral",
  valence: "polar",
  // 欲求是"想要多少"：高不算坏事，跟好奇心一样按中性上色
  desire: "neutral",
  // 睡眠压力跟孤独/无聊一样"越高越要留神"：0.40 有点困、0.70 快睡了
  sleep_pressure: "low",
};

function valueToneClass(key, value) {
  const tone = VALUE_TONES[key] || "neutral";
  if (tone === "neutral") return "neutral";
  // 换算成"该不该留神"：值越大越需要留神；
  // polar 是"以 0.5 为中性"的两极量（效价），只有偏负才需要留神。
  const worry =
    tone === "high" ? 1 - value : tone === "polar" ? Math.max(0, 0.5 - value) * 2 : value;
  if (worry < 0.4) return "good";
  if (worry < 0.7) return "mid";
  return "bad";
}

/** 「睡眠压力」那一条：不是常规数值（改不了、也不在 values 里），只在用得上的时候露出来。 */
const SLEEP_ROW = {
  key: "sleep_pressure",
  label: "睡眠压力",
  hint: "攒够了就撑不住要睡：0.40 有点困、0.70 快睡了；睡一觉会落下来。",
};

/** 什么时候才显示这一条：在夜间睡眠时段里，或者已经困了（压力 ≥ 0.40，即"有点困"档）。 */
function sleepRowVisible(data) {
  const sleep = (data || {}).sleep || {};
  const night = (data || {}).night || {};
  const pressure = num(sleep.pressure, 0);
  return Boolean(night.now) || Boolean(night.sleeping) || pressure >= 0.4;
}

function setNumericStatePanels(enabled) {
  const visible = Boolean(enabled);
  document.querySelector(".wellbeing-card")?.classList.toggle("hidden", !visible);
  document.querySelector(".history-card")?.classList.toggle("hidden", !visible);
}

function renderValueRows(values, data) {
  const box = $("status-values");
  if (!box) return;
  const enabled = data?.state_values_enabled !== false;
  ui.stateValuesEnabled = enabled;
  setNumericStatePanels(enabled);
  if (!enabled) {
    ui.valuesEdit = false;
    ui.valueDraft = {};
    box.replaceChildren();
    const hint = $("status-values-hint");
    if (hint) hint.textContent = "数值状态已关闭；已有状态数据会保留。";
    return;
  }
  // Native toggle events are queued; polling may redraw before they run.
  const previousSleepDetails = box.querySelector(".sleep-rhythm-details");
  if (previousSleepDetails) ui.sleepRhythmOpen = previousSleepDetails.open;
  box.innerHTML = "";
  ATTRS.forEach((attr) => {
    const value = num(ui.valuesEdit && attr.key in ui.valueDraft ? ui.valueDraft[attr.key] : values[attr.key], 0.5);
    const row = el("div", "value-row");
    // 语义色调交给 CSS 上色：数值大号字、进度条发光都跟着它走
    row.classList.add(`tone-${valueToneClass(attr.key, value)}`);
    row.appendChild(el("span", "value-label", attr.label));
    if (ui.valuesEdit) {
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "1";
      slider.step = "0.01";
      slider.value = String(value);
      slider.title = attr.hint || "";
      const readout = el("span", "value-num", value.toFixed(2));
      slider.addEventListener("input", () => {
        const next = num(slider.value, 0.5);
        ui.valueDraft[attr.key] = next;
        readout.textContent = next.toFixed(2);
      });
      row.appendChild(slider);
      row.appendChild(readout);
    } else {
      const bar = el("div", "value-bar");
      const fill = el("div", `value-fill ${valueToneClass(attr.key, value)}`);
      fill.style.width = `${Math.round(value * 100)}%`;
      bar.appendChild(fill);
      bar.title = attr.hint || "";
      row.appendChild(bar);
      row.appendChild(el("span", "value-num", value.toFixed(2)));
    }
    box.appendChild(row);
  });

  // 睡眠压力：接在那几条常规数值下面；不该显示的时候整条不进 DOM
  if (data && sleepRowVisible(data)) {
    const pressure = num((data.sleep || {}).pressure, 0);
    const tone = valueToneClass(SLEEP_ROW.key, pressure);
    const row = el("div", "value-row");
    row.classList.add(`tone-${tone}`);
    row.appendChild(el("span", "value-label", SLEEP_ROW.label));
    const bar = el("div", "value-bar");
    const fill = el("div", `value-fill ${tone}`);
    fill.style.width = `${Math.round(pressure * 100)}%`;
    bar.appendChild(fill);
    bar.title = SLEEP_ROW.hint;
    row.appendChild(bar);
    row.appendChild(el("span", "value-num", pressure.toFixed(2)));
    box.appendChild(row);
  }

  if (data?.sleep?.mode === "autonomous") {
    const rhythm = data.sleep.rhythm || {};
    const details = el("details", "row-item sleep-rhythm-details");
    details.open = Boolean(ui.sleepRhythmOpen);
    details.addEventListener("toggle", () => {
      if (details.isConnected) ui.sleepRhythmOpen = details.open;
    });
    details.appendChild(el("summary", "", "自主作息 · " +
      ({sleep: "准备休息", sleeping: "睡眠中", awake: "已醒来", continue: "继续活动"}[rhythm.decision] || "等待评估")));
    if (rhythm.reason) details.appendChild(el("p", "muted", rhythm.reason));
    const clockText = timestamp => new Date(timestamp * 1000).toLocaleString("zh-CN", {hour12: false});
    if (rhythm.planned_wake_at) details.appendChild(el("p", "muted", `预计醒来：${clockText(rhythm.planned_wake_at)}`));
    else if (rhythm.next_evaluation_at) details.appendChild(el("p", "muted", `下次评估最早：${clockText(rhythm.next_evaluation_at)}`));
    (data.sleep.history || []).slice(-3).reverse().forEach(item => details.appendChild(el("p", "muted",
      `${item.kind === "nap" ? "小睡" : "整觉"} ${num(item.hours, 0).toFixed(1)} 小时 · ${item.interrupted ? "被打断" : "自然醒"} · ${clockText(item.ended_at)}`)));
    box.appendChild(details);
  }

  if (ui.valuesEdit) {
    const row = el("div", "row-item");
    const save = el("button", "ghost", "保存数值");
    save.type = "button";
    save.title = "把上面的数值写回她的状态（会记一条日志）";
    save.addEventListener("click", saveValueDraft);
    const cancel = el("button", "ghost", "取消");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      ui.valuesEdit = false;
      ui.valueDraft = {};
      refreshStatus();
    });
    row.appendChild(save);
    row.appendChild(cancel);
    box.appendChild(row);
  }

  const button = $("values-edit");
  if (button) button.textContent = ui.valuesEdit ? "保存数值" : "编辑数值";
  const hint = $("status-values-hint");
  if (hint) {
    hint.textContent = ui.valuesEdit
      ? "改完点「保存数值」写回状态。"
      : "可以点击右上角「编辑数值」进行修改。";
  }
}

async function saveValueDraft() {
  if (ui.valueSaving) return;
  const sessionId = ui.valueSession;
  if (!sessionId || sessionId !== $("status-session").value) return;
  const values = { ...ui.valueDraft };
  if (!Object.keys(values).length) {
    ui.valuesEdit = false;
    ui.valueDraft = {};
    return refreshStatus();
  }
  ui.valueSaving = true;
  ui.statusRequest = (ui.statusRequest || 0) + 1;
  try {
    const result = await apiPost("state/action", { session: sessionId, action: "set_values", values });
    if (result.ok === false || !Object.keys(result.applied || {}).length) throw new Error(result.note || "未保存任何数值");
    ui.valuesEdit = false;
    ui.valueDraft = {};
    toast("数值已保存；之后仍会随生活自然变化");
    await refreshStatus();
  } catch (error) {
    toast(error.message || "保存失败，草稿已保留");
  } finally {
    ui.valueSaving = false;
  }
}

/** 状态卡的一行：左边一个灰色小标签，右边是内容。 */
function statusLine(box, label, value, tone = "") {
  const row = el("div", `status-line${tone ? ` ${tone}` : ""}`);
  if (label) row.appendChild(el("span", "status-key", label));
  const text = el("span", "status-val");
  text.textContent = value;
  row.appendChild(text);
  box.appendChild(row);
  return row;
}

/** 状态卡里带进度条的一行：进度条 + 后面的说明文字。 */
function statusMeter(box, label, ratio, note) {
  const row = el("div", "status-line");
  row.appendChild(el("span", "status-key", label));
  const meter = el("div", "status-meter");
  const bar = el("div", "bar");
  const fill = document.createElement("i");
  const safe = Math.min(1, Math.max(0, Number(ratio) || 0));
  fill.style.width = `${Math.round(safe * 100)}%`;
  bar.appendChild(fill);
  meter.appendChild(bar);
  meter.appendChild(el("span", "status-note", note));
  row.appendChild(meter);
  box.appendChild(row);
  return row;
}

/** 「还有多久」说成人话。 */
function countdownText(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  if (value < 1) return "马上就到";
  if (value < 60) return `还有 ${value} 分钟`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `还有 ${hours} 小时 ${rest} 分` : `还有 ${hours} 小时`;
}

/** 「多久以前」说成人话。 */
function agoText(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (value < 5) return "刚刚";
  if (value < 60) return `${value} 秒前`;
  if (value < 3600) return `${Math.floor(value / 60)} 分钟前`;
  return `${Math.floor(value / 3600)} 小时前`;
}

/** 「多长时间」说成人话（不加"还有"）。 */
function durationText(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  if (value < 60) return `${value} 分钟`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

/** 一个动作 / 一步计划显示成活的名字。 */
function actionLabel(id) {
  if (!id) return "";
  const definition = actions().find((item) => item.id === id);
  return definition ? definition.name || definition.id : id;
}

/** 左栏「当前状态」：没选会话时的占位。 */
function setStatusEmpty(text) {
  $("status-head").innerHTML = "";
  renderHero(null, "");
  ["status-time", "status-progress", "status-runtime", "status-diagnostics"].forEach((id) => {
    const box = $(id);
    if (!box) return;
    box.innerHTML = "";
  });
  // 以前三块各写一遍「还没有会话」，一页三行同样的灰字；现在收成一块空状态。
  const card = document.querySelector("#tab-status .status-card");
  if (card) card.classList.add("hidden");
  const box = $("status-empty");
  if (box) {
    box.classList.remove("hidden");
    box.innerHTML = "";
    box.appendChild(
      emptyState("💬", text || "还没有可以观察的会话。", [
        gotoButton("去会话页添加", "sessions"),
      ]),
    );
  }
  // 趋势图那一块没有会话时也没数据：收掉空画布，换成一句说明
  if ($("history-canvas")) $("history-canvas").classList.add("hidden");
  if ($("history-empty")) $("history-empty").classList.remove("hidden");
  if ($("history-metrics")) $("history-metrics").textContent = "";
  // 右边那几张只读卡片同理：给占位说明，别留一排像输入框的空盒子
  const valuesBox = $("status-values");
  if (valuesBox) {
    valuesBox.innerHTML = "";
    valuesBox.appendChild(el("p", "muted", "选了会话才看得到她的数值。"));
  }
  setStatusPre("status-plan", "", "（选了会话才看得到）");
  const contextBox = $("status-context");
  if (contextBox) {
    contextBox.innerHTML = "";
    contextBox.appendChild(el("p", "muted", "选了会话才看得到。"));
  }
  $("status-warn").innerHTML = "";
}

/** 有数据了：把空状态收起来，把三块状态放回去。 */
function clearStatusEmpty() {
  const box = $("status-empty");
  if (box) {
    box.classList.add("hidden");
    box.innerHTML = "";
  }
  const card = document.querySelector("#tab-status .status-card");
  if (card) card.classList.remove("hidden");
}

/** 只读展示框：没内容时给一句浅色占位，别留一个看着像输入框的空盒子。 */
function setStatusPre(id, text, placeholder = "") {
  const box = $(id);
  if (!box) return;
  const body = String(text == null ? "" : text).trim();
  if (body) {
    box.textContent = body;
    box.classList.remove("pre-empty");
    return;
  }
  box.textContent = placeholder;
  box.classList.add("pre-empty");
}

/** 群聊短期窗口状态。 */
function renderChatContext(data) {
  const box = $("status-context");
  if (!box) return;
  box.replaceChildren();
  const head = el("div", "chat-context-head");
  const count = Number(data?.chat_history_count || 0);
  head.appendChild(el("span", "chat-context-count", `本会话 · 记住 ${count} 条消息`));
  const participation = data.participation || {};
  const participationLabels = {joined: "接上了话题", listening: "继续旁听", deferred: "等待合适的现场", waiting: "等待当前对话或活动结束", considering: "正在考虑接话", failed: "接话判断未完成", cancelled: "接话已取消", not_sent: "接话未发出"};
  head.appendChild(el("span", "conversation-state", participationLabels[participation.decision] || "安静听着"));
  box.appendChild(head);
  box.appendChild(el("p", "conversation-note", String(data.chat_note || "").trim() || (count ? "近期的话还留在上下文里，暂时没有整理成话题备忘。" : "这里还很安静。有人说起感兴趣的事，她会先听，再决定要不要接一句。")));
  const stats = el("div", "conversation-stats");
  for (const [label, value] of [["还没回应", data.chat_unreplied_count], ["已经回应", data.chat_replied_count]]) {
    const item = el("div"); item.append(el("strong", "", String(Number(value || 0))), el("span", "", label)); stats.append(item);
  }
  box.append(stats);
}

function renderConsolePlan(plan) {
  const box = $("status-plan"); box.replaceChildren(); box.classList.remove("pre-empty");
  const steps = plan?.steps || [];
  if (!steps.length) {
    box.append(el("span", "plan-state", "留一点自由时间"), el("p", "plan-reason", "她还没安排下一步。生活会继续，下一次决定也可以只是好好休息。"));
    return;
  }
  box.append(el("span", "plan-state", PLAN_SOURCES[plan.source] || "正在安排"));
  if (plan.reason) box.append(el("p", "plan-reason", plan.reason));
  const list = el("ol", "console-plan-steps");
  const current = Number(plan.current_step || 0);
  steps.forEach((step, i) => {
    const row = el("li", i < current ? "is-done" : i === current ? "is-current" : "");
    row.append(el("span", "plan-step-index", i < current ? "✓" : String(i + 1).padStart(2, "0")));
    const text = el("div"); text.append(el("strong", "", actionLabel(step.action) || "生活安排"));
    if (step.target_node) text.append(el("small", "", nodeLabel(step.target_node)));
    if (step.messages?.length) text.append(el("p", "", step.messages.join(" / ")));
    row.append(text); list.append(row);
  });
  box.append(list);
}

/**
 * 人物面板顶部：头像取名字首字，下面是「名字 + 一行摘要」。
 * 数据全部来自已有的状态快照，不额外请求。
 */
function renderHero(data, stateLabel) {
  updateWorldScene(data, stateLabel);
  const avatar = $("hero-avatar");
  const nameBox = $("hero-name");
  const subBox = $("hero-sub");
  if (!avatar || !nameBox || !subBox) return;
  const kpiBox = $("hero-kpis");
  if (kpiBox) kpiBox.innerHTML = "";
  if (!data) {
    avatar.textContent = "？";
    nameBox.textContent = "（还没选会话）";
    subBox.textContent = "先去「会话」页把群或私聊加进白名单。";
    return;
  }
  const nickname = String(data.nickname || "").trim();
  const base = String(data.nickname_base || "").trim();
  // 平台的真实名片优先：dynamic_card_plus 改过之后也要跟得上，
  // "原名（base）"只当兜底——以前优先用它，才会一直显示第一次改过的名字。
  const live = String(data.nickname_live || "").trim();
  const label = live || nickname || base || sessionShortName(data.session_id || "");
  avatar.textContent = label ? Array.from(label)[0] : "？";
  nameBox.textContent = label || "（还没设置群名片）";
  const action = data.current_action || {};
  const where = [data.zone_name, data.node_name].filter(Boolean).join(" · ");
  const doing = (data.activity || {}).label || action.desc || (action.type ? actionLabel(action.type) : "");
  subBox.textContent = [
    stateLabel || data.state || "",
    where,
    doing ? `在做：${doing}` : "没在做什么",
    data.mood ? `心情 ${data.mood}` : "",
  ]
    .filter(Boolean)
    .join(" ｜ ");

  // 人物面板下方四张指标卡：一眼看全"在哪、在做什么、心情、下一个节点"
  if (!kpiBox) return;
  const next = data.next_schedule || null;
  const tickSeconds = Math.max(1, Number(data.tick_seconds || 60));
  const done = Number(action.elapsed_ticks || 0), total = Number(action.duration_ticks || 0);
  const actionNote = total > 0
    ? `已进行 ${durationText(Math.round(done * tickSeconds / 60))} · 约 ${durationText(Math.round(Math.max(0, total - done) * tickSeconds / 60))}后完成`
    : String(data.activity_reason || "").trim() || (data.night?.sleeping ? "正在休息，醒来后继续生活" : "按自己的节奏，度过这一刻");
  const moodNote = data.day_mood?.label ? `今天的调子 · ${data.day_mood.label}`
    : data.values?.valence != null ? `心情底色 ${Math.round(Number(data.values.valence) * 100)} / 100` : "心情随经历慢慢变化";
  [
    { label: "地点", value: where || "（未知）", note: data.travel?.length ? `从这里，可去 ${data.travel.length} 个地方` : "此刻生活停留的地方", tone: "accent" },
    { label: "正在做", value: doing || "自由休息", note: actionNote, progress: total > 0 ? Math.min(1, done / total) : null, tone: "accent" },
    { label: "心情", value: data.mood || "（未记录）", note: moodNote, tone: "violet" },
    {
      label: "下一条日程",
      value: next ? `${next.time} ${next.actions || ""}`.trim() : "没有启用的日程",
      note: next ? countdownText(next.in_minutes) : "",
      tone: "gold",
    },
  ].forEach((item) => {
    const tile = el("div", `kpi kpi-${item.tone}`);
    tile.appendChild(el("span", "kpi-label", item.label));
    tile.appendChild(el("span", "kpi-value", item.value));
    if (item.note) tile.appendChild(el("span", "kpi-note", item.note));
    if (item.progress != null) {
      const track = el("span", "kpi-progress"), fill = el("i"); fill.style.width = `${item.progress * 100}%`;
      track.append(fill); track.setAttribute("aria-hidden", "true"); tile.append(track);
    }
    // 卡片里放不下时折两行；再长就让鼠标悬停看全文（同时给 title 兜底）
    const full = [item.value, item.note].filter(Boolean).join(" · ");
    if (Array.from(full).length > 14) {
      tile.dataset.full = full;
      tile.title = full;
    }
    kpiBox.appendChild(tile);
  });
}

/**
 * 左栏「当前状态」三小节：
 *   时间与日程 → 现在几点/时段、世界时间对照、下一条日程倒计时
 *   正在进行   → 当前动作进度、计划进度、区域 · 地点
 *   互动与运行 → 最近活跃的人、未回应的群聊、刚聊过什么、本小时额度、通道状态
 */
function renderStatusSections(data, stateLabel) {
  const head = $("status-head");
  head.innerHTML = "";
  const style = data.style || {};
  const styleCell = String(style.cell || "").trim();
  const cellLabels = {
    "calm+positive": "舒坦",
    "calm+neutral": "平静",
    "calm+negative": "低落",
    "stirred+positive": "轻快",
    "stirred+neutral": "平静",
    "stirred+negative": "不痛快",
    "excited+positive": "兴奋",
    "excited+neutral": "心潮起伏",
    "excited+negative": "恼火",
  };
  // 后端给的格子机器名是 aXvY（心潮档 × 效价档）；上面那张表是语义别名，
  // 认得就用别名，认不出就按档位名拼一个，别把 a2v2 这种原样甩给用户
  const cellLabel = (key) => {
    if (!key) return "";
    if (cellLabels[key]) return cellLabels[key];
    const hit = /^a([0-4])v([0-4])$/.exec(key);
    if (!hit) return key;
    const arousal = ["静", "平", "微起", "起", "激动"][Number(hit[1])];
    const valence = ["很差", "偏差", "一般", "偏好", "很好"][Number(hit[2])];
    return [arousal, valence].filter(Boolean).join(" · ") || key;
  };
  const dayMood = data.day_mood || {};
  [
    `状态：${stateLabel}`,
    ...(data.state_values_enabled === false ? [] : [
    `心情：${data.mood}`,
    dayMood.label
      ? `今天的调子：${dayMood.label}${dayMood.enabled === false ? "（已关，不影响数值）" : ""}`
      : "",
    styleCell
      ? `这一轮：${cellLabel(styleCell)}${
          Number(style.say_limit || 0) ? ` · 最多 ${style.say_limit} 条` : ""
        }${data.storm ? " · 正在气头上" : ""}`
      : "",
    ]),
  ]
    .filter(Boolean)
    .forEach((text) => head.appendChild(el("span", "chip", text)));
  $("status-warn").innerHTML = "";

  // ---------------- 时间与日程 ----------------
  const timeBox = $("status-time");
  timeBox.innerHTML = "";
  const clock = String(data.clock_text || "").replace(/^现在是：/, "");
  statusLine(timeBox, "现在", clock || "（读不到系统时间）");
  const tickSeconds = Math.max(1, Math.round(Number(data.tick_seconds || 60)));
  statusLine(
    timeBox,
    "世界时间",
    `已度过 ${data.world_elapsed_text || "0 分钟"}`,
  );
  const next = data.next_schedule;
  if (next) {
    statusLine(
      timeBox,
      "下一条日程",
      `${countdownText(next.in_minutes)} · ${next.weekday} ${next.time} · ${
        next.actions || "（没配动作）"
      }${next.auto_travel ? " · 自动先走过去" : ""}`,
    );
  } else {
    statusLine(timeBox, "下一条日程", "没有启用的日程", "muted");
  }
  // 别的插件留下的状态（今日穿搭、背包…）：记在她这儿的状态槽
  const slots = data.external_state || {};
  const slotKeys = Object.keys(slots);
  if (slotKeys.length) {
    slotKeys.forEach((key) => {
      const info = slots[key] || {};
      const label = String(info.label || key);
      const text = String(info.text || "").trim();
      const at = Number(info.at || 0);
      const when = at ? `（${agoText(Math.max(0, Date.now() / 1000 - at))}拿到的）` : "";
      statusLine(timeBox, label, `${text}${when}`.trim() || "（空）", "muted");
    });
  }

  // ---------------- 正在进行 ----------------
  const progressBox = $("status-progress");
  progressBox.innerHTML = "";
  const action = data.current_action || {};
  if (action.type) {
    const done = Number(action.elapsed_ticks || 0);
    const total = Math.max(1, Number(action.duration_ticks || 1));
    const label = action.desc || actionLabel(action.type) || action.type;
    const totalText = durationText(Math.round((total * tickSeconds) / 60));
    const doneText = durationText(Math.round((done * tickSeconds) / 60));
    statusMeter(
      progressBox,
      "当前动作",
      done / total,
      `${label}（${doneText} / ${totalText}，${done}/${total} tick${
        action.interruptible === false ? "，不可打断" : ""
      }）`,
    );
  } else {
    statusMeter(progressBox, "当前动作", 0, (data.activity || {}).label || "自由休息");
  }
  const plan = data.current_plan;
  const steps = plan && plan.steps ? plan.steps : [];
  if (steps.length) {
    const index = Math.min(Number(plan.current_step || 0), steps.length);
    const step = steps[Math.min(index, steps.length - 1)] || {};
    const where = step.target_node ? ` → ${nodeLabel(step.target_node)}` : "";
    statusMeter(
      progressBox,
      "计划进度",
      index / steps.length,
      `第 ${Math.min(index + 1, steps.length)}/${steps.length} 步：${actionLabel(
        step.action,
      )}${where}`,
    );
  } else {
    statusMeter(progressBox, "计划进度", 0, "没有进行中的计划");
  }
  const zoneName = data.zone_name || "（未归属区域）";
  const nodeName = data.node_name || data.node_id || "未知";
  statusLine(progressBox, "区域 · 地点", `${zoneName} · ${nodeName}`);
  const travel = data.travel || [];
  statusLine(
    progressBox,
    "可以走到",
    travel.length
      ? travel.map((item) => `${item.name} ${item.ticks} tick`).join("、")
      : "（这里没有连到别的地方）",
    travel.length ? "" : "muted",
  );

  // ---------------- 互动与运行 ----------------
  const runtimeBox = $("status-runtime");
  runtimeBox.innerHTML = "";
  const presence = data.user_presence || [];
  const tickAgo = (item) => {
    const ticks = Number(data.world_time || 0) - Number(item.world_time || 0);
    return ticks > 0 ? `${durationText(Math.round((ticks * tickSeconds) / 60))}前` : "刚刚";
  };
  // 一行最多摆这么多人：再多就变成一堵墙，想知道全量去看日志
  const presenceShown = 4;
  const presenceTotal = Math.max(Number(data.user_presence_total || 0), presence.length);
  const presenceText = presence.length
    ? presence
        .slice(0, presenceShown)
        .map((item) => `${item.name || item.user_id}（${tickAgo(item)}）`)
        .join("、") +
      (presenceTotal > Math.min(presence.length, presenceShown)
        ? `　等 ${presenceTotal} 人`
        : "")
    : "还没人跟她说过话";
  statusLine(
    runtimeBox,
    `最近活跃${presenceTotal ? `（共 ${presenceTotal} 人，显示 ${Math.min(
      presence.length,
      presenceShown,
    )} 个）` : ""}`,
    presenceText,
    presence.length ? "" : "muted",
  );
  statusLine(
    runtimeBox,
    "未回应",
    `本会话 ${Number(data.chat_unreplied_count || 0)} 行没回、${
      Number(data.chat_replied_count || 0)
    } 行已回（留档 ${data.chat_history_count || 0} 条）`,
  );
  const chatNote = String(data.chat_note || "").trim();
  statusLine(
    runtimeBox,
    "刚聊过",
    chatNote || "（还没记下之前聊过什么）",
    chatNote ? "" : "muted",
  );
  statusLine(
    runtimeBox,
    "决策意愿",
    `${Number(data.willingness || 0).toFixed(2)}（这一轮问大模型的概率 ${Math.round(
      Number(data.llm_sample_rate || 0) * 100,
    )}%）`,
  );
  // 插话被哪道闸拦住：光看频率看不出瓶颈在哪
  const interjectLabels = {
    allowed: "开口",
    cooldown: "插话冷却",
    engage: "无人回应冷却",
    hourly: "每小时上限",
    reply_cd: "刚回过话",
    disabled: "插话已关闭",
  };
  const interject = data.interject || {};
  if (data.participation?.decision) {
    statusLine(runtimeBox, "群聊参与",
      data.participation.decision === "joined" ? "接上了刚才的话题" :
      data.participation.reason || ({listening: "听过近期群聊，继续旁听", considering: "正在考虑是否接话", failed: "接话判断未完成"}[data.participation.decision] || "等待合适的现场"));
  }
  const interjectParts = Object.keys(interject).map(
    (key) => `${interjectLabels[key] || key} ${interject[key]}`,
  );
  if (interjectParts.length) {
    statusLine(
      runtimeBox,
      "插话（本小时）",
      `想插话时被拦住：${interjectParts.join(" · ")}`,
    );
  }
  // 工具被熔断时摆出来，并给一个"立即重试"，不用等退避结束
  const breakers = data.tool_breakers || [];
  if (breakers.length) {
    const box = el("div", "status-line");
    box.appendChild(el("span", "status-key", "暂不可用"));
    const body = el("span", "status-val");
    breakers.forEach((item, index) => {
      if (index) body.appendChild(el("span", "", "　"));
      const text = `${item.tool}（剩 ${item.seconds_left} 秒）`;
      body.appendChild(el("span", "", text));
      const retry = el("button", "ghost small", "重试");
      retry.type = "button";
      retry.title = item.reason || "立即解除这个工具的熔断";
      retry.addEventListener("click", async () => {
        try {
          await apiPost("state/action", {
            session: data.session_id,
            action: "reset_tools",
            tool: item.tool,
          });
          toast(`${item.tool} 已解除，可以再试`);
          refreshStatus();
        } catch (error) {
          toast(error.message || "解除失败");
        }
      });
      body.appendChild(retry);
    });
    box.appendChild(body);
    runtimeBox.appendChild(box);
  }
  const budget = data.budget || {};
  const budgetParts = [
    ["计划", "plan"],
    ["回话", "text"],
    ["补参", "tool_param"],
    ["分享", "share"],
    ["自主", "autonomous"],
  ]
    .filter(([, key]) => budget[key])
    .map(([label, key]) => `${label} ${budget[key].left}/${budget[key].limit}`);
  statusLine(
    runtimeBox,
    "本小时额度",
    budgetParts.length ? budgetParts.join(" · ") : "（没有额度配置）",
    budgetParts.length ? "" : "muted",
  );
  const chatMood = data.chat_mood || {};
  if (chatMood.daily_cap) {
    const spent = Number(chatMood.spent || 0);
    statusLine(
      runtimeBox,
      "聊天的情绪额度",
      `今天 ${spent >= 0 ? "+" : ""}${spent.toFixed(3)} / ${Number(chatMood.daily_cap).toFixed(2)}`
        + `（单轮最多 ${Number(chatMood.turn_cap || 0).toFixed(3)}）`
        + "｜日常聊天改的是好感度，心情的量程留给真发生的事",
      "",
    );
  }
  const miss = data.miss || {};
  const missPeople = miss.people || [];
  if (missPeople.length || miss.push_cap) {
    const parts = missPeople.slice(0, 3).map((item) => {
      if (item.waiting) {
        return `${item.name}（刚聊过，${item.ready_in_minutes} 分钟后才会开始想）`;
      }
      return `${item.name}${item.will_reach_out ? " · 想找个机会聊聊" : " · 惦记着"}`;
    });
    const quota = miss.push_cap
      ? `生活组主动联系剩余 ${Number(miss.push_left || 0)}/${miss.push_cap} 次`
      : "生活组主动联系额度为 0";
    statusLine(
      runtimeBox,
      "想找的人",
      (parts.length ? parts.join("；") : "暂时没惦记谁，先过自己的生活")
        + (miss.enabled === false ? " · 主动找人已关闭" : ""),
      "",
    );
    statusLine(runtimeBox, "联系额度", `${quota} · 想念阈值 ${Number(miss.threshold || 0).toFixed(2)}`);
  }
  const topics = data.open_topics || [];
  if (topics.length) {
    statusLine(
      runtimeBox,
      "还没聊完的",
      topics
        .map(
          (item) =>
            `${item.who_name || item.who || "某人"}：${item.text}`
            + (Number(item.asked) ? `（已问 ${item.asked} 次）` : ""),
        )
        .join("；"),
      "",
    );
  }
  const channel = data.channel || {};
  const blocked = Number(channel.send_blocked_seconds || 0);
  statusLine(
    runtimeBox,
    "发送通道",
    blocked
      ? `⚠ 刚发送失败，${blocked} 秒内不再尝试（失败不重发）`
      : "正常",
    blocked ? "warn" : "",
  );
  const lastLLM = channel.last_llm || {};
  let llmText = "还没调用过";
  let llmTone = "muted";
  if (channel.has_llm === false) {
    llmText = "没有接上模型";
    llmTone = "warn";
  } else if (lastLLM.at) {
    llmText = `${agoText(lastLLM.ago_seconds)}调用${
      lastLLM.ok ? "成功" : `失败：${lastLLM.error || "未知原因"}`
    }`;
    llmTone = lastLLM.ok ? "" : "warn";
  }
  statusLine(
    runtimeBox,
    "模型通道",
    `${channel.llm_provider ? channel.llm_provider : "跟随当前会话供应商"} · ${llmText}`,
    llmTone,
  );
  const diagnostics = $("status-diagnostics"); diagnostics.replaceChildren();
  statusLine(diagnostics, "世界时钟", `第 ${data.world_time} 拍 · 每拍约 ${tickSeconds} 秒`);
  for (const row of [...runtimeBox.children]) {
    const key = row.querySelector(".status-key")?.textContent || "";
    if (["决策意愿", "插话（本小时）", "暂不可用", "本小时额度", "聊天的情绪额度", "联系额度", "发送通道", "模型通道"].includes(key)) diagnostics.append(row);
  }
  // The overview already carries these counts and the full conversation note.
  for (const row of [...runtimeBox.children]) {
    if (["未回应", "刚聊过"].includes(row.querySelector(".status-key")?.textContent)) row.remove();
  }
  const allowed = (ui.config.world.proactive_session_whitelist || []).includes(data.session_id);
  statusLine(runtimeBox, "自主发言", ui.config.world.proactive_chat_paused ? "全局已暂停 · 生活继续" : allowed ? "白名单已授权 · 按情境决定是否开口" : "未加入全局白名单 · 只回应正常对话");
}

/* ---------------- 数值曲线：她最近过得怎么样 ---------------- */

const HISTORY_WINDOWS = [
  { hours: 6, label: "6 小时" },
  { hours: 24, label: "24 小时" },
  { hours: 72, label: "3 天" },
];

function renderHistoryWindows() {
  const box = $("history-windows");
  if (!box) return;
  box.innerHTML = "";
  HISTORY_WINDOWS.forEach((item) => {
    const button = el("button", `pill${ui.historyHours === item.hours ? " on" : ""}`, item.label);
    button.type = "button";
    button.addEventListener("click", () => {
      ui.historyHours = item.hours;
      renderHistoryWindows();
      renderHistory();
    });
    box.appendChild(button);
  });
}

async function renderHistory() {
  const sessionId = $("status-session").value;
  const canvas = $("history-canvas");
  if (!canvas) return;
  if (ui.stateValuesEnabled === false) {
    setNumericStatePanels(false);
    canvas.classList.add("hidden");
    $("history-metrics").textContent = "";
    if ($("history-empty")) $("history-empty").classList.add("hidden");
    return;
  }
  const hours = ui.historyHours;
  const key = `${sessionId}:${hours}`;
  if (ui.historyPending?.key === key) return;
  const requestId = ui.historyRequest = (ui.historyRequest || 0) + 1;
  const emptyBox = $("history-empty");
  if (!sessionId) {
    ui.historyPending = null;
    // 没选会话：别留一个空画布占半屏，直接给一块说明
    canvas.classList.add("hidden");
    $("history-metrics").textContent = "";
    if (emptyBox) emptyBox.classList.remove("hidden");
    return;
  }
  ui.historyPending = {key, requestId};
  let data = null;
  try {
    data = await apiGet("state/history", { session: sessionId, hours });
  } catch (error) {
    data = null;
  } finally {
    if (ui.historyPending?.requestId === requestId) ui.historyPending = null;
  }
  if ($("status-session").value !== sessionId || ui.historyHours !== hours || ui.historyRequest !== requestId) return;
  const points = (data && data.points) || [];
  ui.historyPoints = points;
  const hasChart = points.length >= 2;
  canvas.classList.toggle("hidden", !hasChart);
  if (hasChart) drawHistoryChart(canvas, points);
  const metrics = (data && data.metrics) || {};
  $("history-metrics").textContent = hasChart
    ? `起伏 ${num(metrics.swing_per_hour, 0).toFixed(2)}/小时 · 峰值心潮 ${num(
        metrics.peak_arousal,
        0,
      ).toFixed(2)} · 低谷 ${Math.round(num(metrics.low_minutes, 0))} 分钟`
    : "";
  if (emptyBox) emptyBox.classList.toggle("hidden", hasChart);
}

/** 两条线：心潮（蓝）与效价（橙），虚线是效价的中性位。 */
function drawHistoryChart(canvas, points) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(320, canvas.clientWidth || 640);
  const height = 192;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  // 图例放右上角：挤在左下角会和 0.0 这条网格线的刻度叠在一起
  const pad = { left: 30, right: 14, top: 30, bottom: 27 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const style = getComputedStyle(document.body);
  const line = style.getPropertyValue("--line").trim() || "#e2e6ec";
  const muted = style.getPropertyValue("--muted").trim() || "#7a8798";
  const accent = style.getPropertyValue("--accent").trim() || "#5b7cfa";
  const second = style.getPropertyValue("--chart-2").trim() || "#e08c3c";

  ctx.strokeStyle = line;
  ctx.fillStyle = muted;
  ctx.font = "10px ui-monospace, Menlo, Consolas, monospace";
  ctx.lineWidth = 1;
  [0, 0.5, 1].forEach((level) => {
    const y = pad.top + innerH * (1 - level);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(level.toFixed(1), 4, y + 3);
  });
  if (points.length < 2) return;

  const first = points[0].at;
  const last = points[points.length - 1].at;
  const span = Math.max(1, last - first);
  const xOf = (at) => pad.left + (innerW * (at - first)) / span;
  const yOf = (value) => pad.top + innerH * (1 - Math.max(0, Math.min(1, value)));

  // 效价的中性位：0.5
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = line;
  ctx.beginPath();
  ctx.moveTo(pad.left, yOf(0.5));
  ctx.lineTo(width - pad.right, yOf(0.5));
  ctx.stroke();
  ctx.setLineDash([]);

  const series = [
    // 颜色跟着 CSS 的 token 走，换主题不用回来改这里
    { key: "affect", color: accent, label: "心潮" },
    { key: "valence", color: second, label: "效价" },
  ];
  series.forEach((item) => {
    // A transparent fill gives the curve depth while preserving the actual samples.
    const area = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
    area.addColorStop(0, item.color);
    area.addColorStop(1, "transparent");
    ctx.beginPath();
    ctx.moveTo(xOf(first), height - pad.bottom);
    points.forEach(point => ctx.lineTo(xOf(point.at), yOf(num(point[item.key], 0.5))));
    ctx.lineTo(xOf(last), height - pad.bottom);
    ctx.closePath();
    ctx.globalAlpha = .12;
    ctx.fillStyle = area;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2;
    ctx.shadowColor = item.color;
    ctx.shadowBlur = 6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(point.at);
      const y = yOf(num(point[item.key], 0.5));
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(xOf(last), yOf(num(points.at(-1)[item.key], .5)), 3, 0, Math.PI * 2);
    ctx.fillStyle = item.color;
    ctx.fill();
  });
  ctx.fillStyle = muted;
  ctx.font = "9px ui-monospace, Menlo, Consolas, monospace";
  [first, last].forEach((at, index) => {
    const label = new Date(at * 1000).toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit", hour12: false});
    ctx.textAlign = index ? "right" : "left";
    ctx.fillText(label, index ? width - pad.right : pad.left, height - 5);
  });
  ctx.textAlign = "left";
  const latest = points.at(-1);
  canvas.setAttribute("aria-label", `心情趋势，共 ${points.length} 个记录。最近心潮 ${num(latest.affect, .5).toFixed(2)}，效价 ${num(latest.valence, .5).toFixed(2)}。`);
  // 图例：右上角一排，色块 + 文字
  ctx.font = "10px ui-monospace, Menlo, Consolas, monospace";
  const legendWidths = series.map((item) => 14 + ctx.measureText(item.label).width);
  let legendX = width - pad.right - legendWidths.reduce((acc, value) => acc + value + 12, -12);
  series.forEach((item, index) => {
    ctx.fillStyle = item.color;
    ctx.beginPath();
    ctx.roundRect(legendX, pad.top - 19, 10, 3, 2);
    ctx.fill();
    ctx.fillStyle = muted;
    ctx.fillText(item.label, legendX + 14, pad.top - 15);
    legendX += legendWidths[index] + 12;
  });
}

/* ================================================================== */
/* 她遇上什么事：能力值雷达 + 当前这件事 + 历史事件                      */
/* ================================================================== */

ui.radarValues = null;
ui.eventModalOpen = false;
ui.eventModalFocus = "";
ui.eventModalOpenRows = new Set();
ui.eventPending = false;
ui.renderSigs = {};

/**
 * 状态页每几秒会刷新一次：内容没变就别重画。
 *
 * 重画会把入场动画和弹窗滚动位置一起重置——看起来像页面在闪，
 * 而且鼠标停在历史事件里翻细节时突然跳回顶部。
 */
function renderOnce(key, signature) {
  ui.renderSigs = ui.renderSigs || {};
  if (ui.renderSigs[key] === signature) return false;
  ui.renderSigs[key] = signature;
  return true;
}

/** 一条线索此刻的状态：进行中 / 等群友 / 挂着没演完 / 已完结。 */
function eventStatusMeta(thread) {
  if (!thread || thread.status !== "open") {
    return { key: "closed", label: "已完结", cls: "closed" };
  }
  if (thread.waiting_help) {
    return { key: "help", label: "等群友拿主意", cls: "help" };
  }
  if (thread.suspended) {
    return { key: "idle", label: "挂着没演完", cls: "idle" };
  }
  return { key: "open", label: "进行中", cls: "open" };
}

function eventClockText(at) {
  const stamp = Number(at || 0);
  if (!stamp) return "";
  const date = new Date(stamp * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 事件里的时间：刚发生说人话，久远的写日期。 */
function eventTimeText(at, now) {
  const stamp = Number(at || 0);
  if (!stamp) return "";
  const diff = Math.max(0, num(now, Date.now() / 1000) - stamp);
  if (diff < 90) return "刚刚";
  if (diff < 3600) return `${Math.round(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.round(diff / 3600)} 小时前`;
  if (diff < 86400 * 3) return `${Math.round(diff / 86400)} 天前`;
  return eventClockText(stamp);
}

/** 「还有多久」说成人话（下一幕什么时候来）。 */
function eventWaitText(at, now) {
  const left = Number(at || 0) - num(now, Date.now() / 1000);
  if (!Number.isFinite(left) || left <= 0) return "马上就到";
  if (left < 90) return `${Math.round(left)} 秒`;
  if (left < 5400) return `${Math.round(left / 60)} 分钟`;
  return `${(left / 3600).toFixed(1)} 小时`;
}

function eventBadge(text, cls = "") {
  return el("span", `event-badge${cls ? ` ${cls}` : ""}`, text);
}

/* ---------------- 能力值雷达（替身面板那种） ---------------- */

const RADAR_KEYS = ["stamina", "wits", "dexterity", "composure"];

function radarPoints(values, cx, cy, radius) {
  const count = values.length || 1;
  return values.map((value, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const safe = Math.max(0, Math.min(1, num(value, 0)));
    return [cx + Math.cos(angle) * radius * safe, cy + Math.sin(angle) * radius * safe];
  });
}

function radarPointText(points) {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

/**
 * 画四维能力雷达。值变了就从上一帧补间过去——直接重画会「啪」地跳一下，
 * 看起来像页面卡了一帧。
 */
function renderAbilityRadar(box, abilities) {
  if (!box) return;
  const items = RADAR_KEYS.map((key) => {
    const item = (abilities || {})[key] || {};
    return {
      key,
      label: item.label || key,
      value: num(item.value, 0),
      hint: item.hint || "",
    };
  });
  if (!RADAR_KEYS.some(key => abilities?.[key] && Number.isFinite(Number(abilities[key].value)))) {
    box.innerHTML = "";
    box.appendChild(el("p", "muted", "还没有能力值数据。"));
    return;
  }

  const size = 210;
  const cx = size / 2;
  const cy = size / 2 + 2;
  const radius = size / 2 - 42;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("class", "radar");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "能力值雷达图");

  const defs = document.createElementNS(svgNS, "defs");
  const gradient = document.createElementNS(svgNS, "linearGradient");
  gradient.setAttribute("id", "radar-fill");
  gradient.setAttribute("x1", "0");
  gradient.setAttribute("y1", "0");
  gradient.setAttribute("x2", "1");
  gradient.setAttribute("y2", "1");
  // 渐变用页面 token，和数值条/曲线的颜色保持一致
  const palette = getComputedStyle(document.body);
  [
    ["0%", palette.getPropertyValue("--accent").trim() || "#5b7cfa"],
    ["100%", palette.getPropertyValue("--ok").trim() || "#35a06b"],
  ].forEach(([offset, color]) => {
    const stop = document.createElementNS(svgNS, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", color);
    gradient.appendChild(stop);
  });
  defs.appendChild(gradient);
  svg.appendChild(defs);

  [0.25, 0.5, 0.75, 1].forEach((ratio) => {
    const ring = document.createElementNS(svgNS, "polygon");
    ring.setAttribute("points", radarPointText(radarPoints(items.map(() => ratio), cx, cy, radius)));
    ring.setAttribute("class", ratio === 1 ? "radar-ring outer" : "radar-ring");
    svg.appendChild(ring);
  });

  const spokes = document.createElementNS(svgNS, "g");
  spokes.setAttribute("class", "radar-spokes");
  items.forEach((_item, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / items.length;
    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", String(cx));
    line.setAttribute("y1", String(cy));
    line.setAttribute("x2", (cx + Math.cos(angle) * radius).toFixed(1));
    line.setAttribute("y2", (cy + Math.sin(angle) * radius).toFixed(1));
    spokes.appendChild(line);
  });
  svg.appendChild(spokes);

  const shape = document.createElementNS(svgNS, "polygon");
  shape.setAttribute("class", "radar-shape");
  svg.appendChild(shape);
  const dots = [];
  items.forEach((item, index) => {
    const dot = document.createElementNS(svgNS, "circle");
    dot.setAttribute("class", "radar-dot");
    dot.setAttribute("r", "3.2");
    svg.appendChild(dot);
    dots.push(dot);

    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / items.length;
    const text = document.createElementNS(svgNS, "text");
    text.setAttribute("class", "radar-label");
    text.setAttribute("x", (cx + Math.cos(angle) * (radius + 24)).toFixed(1));
    text.setAttribute("y", (cy + Math.sin(angle) * (radius + 18)).toFixed(1));
    text.setAttribute(
      "text-anchor",
      Math.abs(Math.cos(angle)) < 0.2 ? "middle" : Math.cos(angle) > 0 ? "start" : "end",
    );
    text.setAttribute("dominant-baseline", "middle");
    text.textContent = `${item.label} ${item.value.toFixed(2)}`;
    svg.appendChild(text);
  });

  const paint = (values) => {
    const points = radarPoints(values, cx, cy, radius);
    shape.setAttribute("points", radarPointText(points));
    points.forEach(([x, y], index) => {
      if (!dots[index]) return;
      dots[index].setAttribute("cx", x.toFixed(1));
      dots[index].setAttribute("cy", y.toFixed(1));
    });
  };

  const target = items.map((item) => item.value);
  const from =
    Array.isArray(ui.radarValues) && ui.radarValues.length === target.length
      ? ui.radarValues
      : target.map(() => 0);
  ui.radarValues = target;
  paint(from);

  box.innerHTML = "";
  box.appendChild(svg);
  const legend = el("div", "radar-legend");
  items.forEach((item, index) => {
    const row = el("div", `radar-legend-row ability-${index}`);
    row.appendChild(el("span", "ability-index", `0${index + 1}`));
    row.appendChild(el("span", "radar-legend-name", item.label));
    row.appendChild(el("span", "radar-legend-value", item.value.toFixed(2)));
    row.appendChild(el("span", "radar-legend-hint muted", item.hint || ""));
    const track = el("div", "ability-track"), fill = el("i"); fill.style.width = `${Math.min(1, Math.max(0, item.value)) * 100}%`; track.append(fill); row.append(track);
    legend.appendChild(row);
  });
  box.appendChild(legend);

  const changed = from.some((value, index) => Math.abs(value - target[index]) > 0.001);
  if (!changed) {
    paint(target);
    return;
  }
  const started = performance.now();
  const duration = 420;
  const step = (at) => {
    const t = Math.min(1, (at - started) / duration);
    const eased = 1 - (1 - t) ** 3;
    paint(target.map((value, index) => from[index] + (value - from[index]) * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* ---------------- 一幕：她选了什么 → 判定 → 结果 ---------------- */

function eventStepRow(step) {
  const row = el("li", "event-step");
  row.appendChild(el("span", "event-step-index", String(step.index || "")));
  const body = el("div", "event-step-body");
  const head = el("div", "event-step-head");
  head.appendChild(el("span", "event-step-desc", step.desc || "（没有选择）"));
  if (step.tier_label) head.appendChild(el("span", `tier-chip ${step.tier || ""}`, step.tier_label));
  body.appendChild(head);
  if (step.result) body.appendChild(el("p", "event-step-result", step.result));
  const meta = [];
  if (step.ability) meta.push(`拼的是${step.ability}`);
  const delta = Object.entries(step.ability_delta || {})
    .map(([name, value]) => `${name} ${Number(value) > 0 ? "+" : ""}${value}`)
    .join("、");
  if (delta) meta.push(delta);
  if (meta.length) body.appendChild(el("p", "event-step-meta muted", meta.join(" · ")));
  row.appendChild(body);
  return row;
}

function eventTimeline(steps) {
  const timeline = el("ol", "event-timeline");
  (steps || []).forEach((step) => timeline.appendChild(eventStepRow(step)));
  if (!(steps || []).length) {
    timeline.appendChild(el("li", "event-step empty muted", "还没有分幕（微事件只写结果）。"));
  }
  return timeline;
}

/** 当前这件事：详情 + 「立即推进一幕」/「立刻完结」。 */
function currentEventNote(thread, pending, now) {
  const meta = eventStatusMeta(thread);
  if (meta.key === "help") {
    return `在等群友拿主意，${formatCountdown((pending || {}).until)}后自己动手`;
  }
  if (thread.pending_followup) {
    return `下一幕：${eventWaitText(thread.next_step_at, now)}后（还没完的是「${thread.pending_followup}」）`;
  }
  return `${thread.step_count || 0} 幕 · 开始于 ${eventTimeText(thread.opened_at, now)}`;
}

function renderCurrentEvent(box, badgeBox, data) {
  if (!box) return;
  box.innerHTML = "";
  ui.eventNoteNode = null;
  const now = num(data.now, Date.now() / 1000);
  const threads = data.threads || [];
  const active = threads.find((item) => item.is_active && item.status === "open") || null;
  const pending = data.pending_help || {};
  const meta = active ? eventStatusMeta(active) : null;
  if (badgeBox) {
    badgeBox.textContent = meta ? meta.label : "";
    badgeBox.className = `pane-badge${meta ? ` ${meta.cls}` : ""}`;
  }
  if (!active) {
    box.appendChild(
      el(
        "p",
        "muted event-empty",
        "今天暂时没有正在经历的事。可以顺其自然，也可以在「投递与事件设置」里给她安排一件小事。",
      ),
    );
    return;
  }

  const titleRow = el("div", "event-title-row");
  titleRow.appendChild(el("h4", "event-title", active.title || "一件事"));
  if (active.tier_label) titleRow.appendChild(eventBadge(active.tier_label, "tier"));
  if (active.place_name) titleRow.appendChild(eventBadge(active.place_name, "place"));
  if (active.genre) titleRow.appendChild(eventBadge(active.genre, "genre"));
  if (active.tone) titleRow.appendChild(eventBadge(({daily: "日常", good: "好事", bad: "坏事", annoying: "糟心事", strange: "怪事"})[active.tone] || active.tone, "genre"));
  if (active.critical) titleRow.appendChild(eventBadge("危险", "danger"));
  box.appendChild(titleRow);
  if (active.hook) box.appendChild(el("p", "event-hook", active.hook));
  box.appendChild(eventTimeline(active.steps));

  const foot = el("div", "event-foot");
  const note = el("span", "event-foot-note muted", currentEventNote(active, pending, now));
  ui.eventNoteNode = note;
  foot.appendChild(note);

  const actions = el("span", "row-item");
  if (active.can_advance) {
    const advance = el("button", "ghost small", "立即推进一幕");
    advance.type = "button";
    advance.title = "不等那个间隔了，现在就往下演一幕";
    advance.addEventListener("click", () => eventAction("advance_event", active.id));
    actions.appendChild(advance);
  }
  if (active.can_close) {
    const close = el("button", "danger small", "立刻完结");
    close.type = "button";
    close.title = "这件事就此收尾，写一句总结后结束";
    close.addEventListener("click", () => closeEventThread(active));
    actions.appendChild(close);
  }
  if (actions.childNodes.length) foot.appendChild(actions);
  box.appendChild(foot);
}

/**
 * 最近的线索：一行一条，点开进历史弹窗看细节。
 *
 * 以前硬切前 4 条，她经历过的事在页面上根本看不全（见 #2）。
 * 现在默认列 6 条 + 一行钩子，还有更多就给一个「展开全部」。
 */
function renderRecentThreads(box, data) {
  if (!box) return;
  box.innerHTML = "";
  const now = num(data.now, Date.now() / 1000);
  const activeId = data.active_id || "";
  const others = (data.threads || []).filter((item) => item.id !== activeId);
  if (!others.length) {
    box.appendChild(emptyState("🧵", "还没有别的线索：她遇上的事会一条条记在这里。"));
    return;
  }
  const limit = ui.eventThreadsExpanded ? others.length : 6;
  others.slice(0, limit).forEach((thread) => {
    const meta = eventStatusMeta(thread);
    const row = el("button", "event-recent-row");
    row.type = "button";
    row.appendChild(el("span", `event-dot ${meta.cls}`));
    const mid = el("span", "event-recent-mid");
    mid.appendChild(el("span", "event-recent-title", thread.title || "一件事"));
    if (thread.hook) {
      mid.appendChild(el("span", "event-recent-hook", String(thread.hook)));
    }
    row.appendChild(mid);
    row.appendChild(eventBadge(meta.label, `status ${meta.cls}`));
    row.appendChild(
      el(
        "span",
        "event-recent-meta muted",
        `${thread.step_count || 0} 幕 · ${eventTimeText(thread.updated_at || thread.opened_at, now)}`,
      ),
    );
    row.addEventListener("click", () => openEventModal(thread.id));
    box.appendChild(row);
  });
  if (others.length > 6) {
    const more = el(
      "button",
      "ghost small event-recent-more",
      ui.eventThreadsExpanded ? "收起" : `展开全部（共 ${others.length} 条）`,
    );
    more.type = "button";
    more.addEventListener("click", () => {
      ui.eventThreadsExpanded = !ui.eventThreadsExpanded;
      renderRecentThreads(box, data);
    });
    box.appendChild(more);
  }
}

/* ---------------- 历史事件弹窗 ---------------- */

/* ==================== 改动历史 ==================== */
/* ==================== 人设体检 ==================== */

/* ==================== 测评 ==================== */

function openEvalModal(rounds) {
  const modal = $("eval-modal");
  if (!modal) return;
  ui.evalRounds = rounds || [];
  if ($("eval-modal-hint")) {
    $("eval-modal-hint").textContent =
      `下面 ${ui.evalRounds.length} 轮就是要问的问题。确认没问题再点「开始跑」——`
      + "它带着完整提示词（人设 + 声音样例 + 状态 + 画像）走真实调用，但**不写任何状态**，"
      + "跑多少遍都不会弄脏她的世界。";
  }
  if ($("eval-status")) $("eval-status").textContent = "";
  renderEvalQuestions();
  modal.classList.remove("hidden");
}

function closeEvalModal() {
  const modal = $("eval-modal");
  if (modal) modal.classList.add("hidden");
}

function renderEvalQuestions() {
  const box = $("eval-body");
  if (!box) return;
  box.innerHTML = "";
  ui.evalRounds.forEach((item, index) => {
    const card = el("div", "eval-card");
    const head = el("div", "eval-card-head");
    head.appendChild(el("span", "review-tag", item.scene || `第 ${index + 1} 轮`));
    head.appendChild(el("span", "muted", `第 ${index + 1} 轮`));
    card.appendChild(head);
    card.appendChild(el("div", "eval-user", `用户：${item.user_text}`));
    if (item.watch) card.appendChild(el("div", "muted eval-note", `看什么：${item.watch}`));
    if (item.taboo) card.appendChild(el("div", "muted eval-note", `禁忌：${item.taboo}`));
    box.appendChild(card);
  });
}

function renderEvalResults(data) {
  const box = $("eval-body");
  if (!box) return;
  box.innerHTML = "";
  (data.results || []).forEach((item) => {
    const card = el("div", "eval-card");
    const head = el("div", "eval-card-head");
    head.appendChild(el("span", "review-tag", item.scene || `第 ${item.index} 轮`));
    head.appendChild(el("span", "muted", `第 ${item.index} 轮`));
    if ((item.actions || []).length) {
      head.appendChild(el("span", "muted", `动作：${item.actions.join("、")}`));
    }
    card.appendChild(head);
    card.appendChild(el("div", "eval-user", `用户：${item.user_text}`));
    if (item.error) {
      card.appendChild(el("div", "eval-error", `这一轮挂了：${item.error}`));
    } else if ((item.reply || []).length) {
      (item.reply || []).forEach((text) => {
        card.appendChild(el("div", "eval-reply", text));
      });
    } else {
      card.appendChild(el("div", "muted", "她这一轮没说活（只做了动作，或者保持安静）"));
    }
    if (item.reasoning && Object.keys(item.reasoning).length) {
      const details = el("details", "eval-reason");
      details.appendChild(el("summary", "", "她的判断"));
      details.appendChild(
        el(
          "div",
          "muted",
          Object.entries(item.reasoning)
            .map(([key, value]) => `${key}：${value}`)
            .join("\n"),
        ),
      );
      card.appendChild(details);
    }
    if (item.watch) card.appendChild(el("div", "muted eval-note", `看什么：${item.watch}`));
    if (item.taboo) card.appendChild(el("div", "muted eval-note", `禁忌：${item.taboo}`));
    box.appendChild(card);
  });
}

async function runEvalNow() {
  if (!(ui.evalRounds || []).length) return;
  const sessionId = $("status-session") ? $("status-session").value : "";
  const concurrency = Number($("eval-concurrency").value || 3);
  const providerId = $("eval-provider") ? $("eval-provider").value.trim() : "";
  const button = $("eval-run");
  button.disabled = true;
  if ($("eval-status")) {
    $("eval-status").textContent =
      `跑着呢：${ui.evalRounds.length} 轮，并发 ${concurrency}…（真实调用，会花点时间）`;
  }
  try {
    const data = await apiPost("eval-run", {
      session: sessionId,
      rounds: ui.evalRounds,
      concurrency,
      provider_id: providerId,
    });
    renderEvalResults(data);
    const failed = (data.results || []).filter((item) => item.error).length;
    if ($("eval-status")) {
      $("eval-status").textContent = failed
        ? `跑完 ${data.count} 轮，其中 ${failed} 轮出错`
        : `跑完 ${data.count} 轮`;
    }
  } catch (error) {
    if ($("eval-status")) $("eval-status").textContent = error.message || "跑失败";
  } finally {
    button.disabled = false;
  }
}

function bindEval() {
  if ($("eval-modal-close")) $("eval-modal-close").addEventListener("click", closeEvalModal);
  if ($("eval-modal-done")) $("eval-modal-done").addEventListener("click", closeEvalModal);
  if ($("eval-run")) $("eval-run").addEventListener("click", runEvalNow);
  if ($("eval-modal")) {
    $("eval-modal").addEventListener("click", (event) => {
      if (event.target === $("eval-modal")) closeEvalModal();
    });
  }
}

function openReviewModal(report, issueLines) {
  const modal = $("review-modal");
  if (!modal) return;
  ui.reviewReport = report;
  ui.reviewPicked = new Set();
  const hint = $("review-modal-hint");
  if (hint) {
    hint.textContent =
      `原文 ${report.persona_chars} 字｜${report.length_hint || ""}。`
      + "下面每条勾了才会写进角色卡，没勾的原样保留。";
  }
  const issueBox = $("review-issues");
  const changeBox = $("review-changes");
  issueBox.innerHTML = "";
  changeBox.innerHTML = "";

  const okPoints = report.ok_points || [];
  const issues = report.issues || [];
  if (okPoints.length || issues.length || (report.questions || []).length) {
    const card = el("div", "review-card");
    card.appendChild(el("div", "review-card-title", "体检结果"));
    okPoints.forEach((text) => {
      const row = el("div", "review-line ok");
      row.appendChild(el("span", "review-tag ok", "好"));
      row.appendChild(el("span", "", text));
      card.appendChild(row);
    });
    issues.forEach((item) => {
      const row = el("div", "review-line");
      row.appendChild(
        el("span", `review-tag ${item.level.includes("冲突") ? "warn" : ""}`, item.level),
      );
      const body = el("div", "review-line-body");
      body.appendChild(el("div", "", `${item.kind}：${item.detail}`));
      if (item.quote) body.appendChild(el("div", "review-quote", item.quote));
      row.appendChild(body);
      card.appendChild(row);
    });
    (report.questions || []).forEach((text) => {
      const row = el("div", "review-line");
      row.appendChild(el("span", "review-tag", "待确认"));
      row.appendChild(el("span", "", text));
      card.appendChild(row);
    });
    issueBox.appendChild(card);
  }

  function updateCount() {
    if ($("review-count")) {
      $("review-count").textContent = `已选 ${ui.reviewPicked.size} / ${
        (report.rewrite || []).length + (report.add || []).length
      } 条`;
    }
  }

  function addChangeCard(kind, item, index) {
    const value = `${kind}${index}`;
    const card = el("label", "review-card change");
    const head = el("div", "review-card-head");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.addEventListener("change", () => {
      if (box.checked) ui.reviewPicked.add(value);
      else ui.reviewPicked.delete(value);
      updateCount();
    });
    head.appendChild(box);
    head.appendChild(
      el("span", "review-tag", kind === "rewrite" ? "改写" : `新增·${item.field || "补充"}`),
    );
    if (item.why) head.appendChild(el("span", "muted", item.why));
    card.appendChild(head);
    if (kind === "rewrite") {
      card.appendChild(el("div", "review-before", item.before));
      card.appendChild(el("div", "review-arrow", "↓"));
      card.appendChild(el("div", "review-after", item.after));
    } else {
      card.appendChild(el("div", "review-after", item.text));
    }
    changeBox.appendChild(card);
  }

  (report.rewrite || []).forEach((item, index) => addChangeCard("rewrite", item, index));
  (report.add || []).forEach((item, index) => addChangeCard("add", item, index));
  if (!changeBox.children.length) {
    changeBox.appendChild(
      el("p", "muted", "模型没给出可应用的改动——上面那些是它看到的问题，可以照着改。"),
    );
  }
  updateCount();
  modal.classList.remove("hidden");
}

function closeReviewModal() {
  const modal = $("review-modal");
  if (modal) modal.classList.add("hidden");
}

async function applyReviewPicked() {
  const report = ui.reviewReport || {};
  const picked = ui.reviewPicked || new Set();
  if (!picked.size) {
    toast("一条都没勾：那就什么都不改");
    return;
  }
  const rewrite = [];
  const add = [];
  (report.rewrite || []).forEach((item, index) => {
    if (picked.has(`rewrite${index}`)) rewrite.push(item);
  });
  (report.add || []).forEach((item, index) => {
    if (picked.has(`add${index}`)) add.push(item);
  });
  try {
    const result = await apiPost("persona/apply", { rewrite, add });
    const bits = [`改了 ${(result.applied || []).length} 处`];
    if ((result.skipped || []).length) bits.push(`跳过：${result.skipped.join("；")}`);
    bits.push(`现在 ${result.chars} 字`);
    toast(bits.join("｜"));
    closeReviewModal();
    ui.config = await apiGet("config");
    renderSettings();
  } catch (error) {
    toast(error.message || "应用失败");
  }
}

function bindReview() {
  if ($("review-modal-close")) {
    $("review-modal-close").addEventListener("click", closeReviewModal);
  }
  if ($("review-modal-cancel")) {
    $("review-modal-cancel").addEventListener("click", closeReviewModal);
  }
  if ($("review-modal-apply")) {
    $("review-modal-apply").addEventListener("click", applyReviewPicked);
  }
  if ($("review-modal")) {
    $("review-modal").addEventListener("click", (event) => {
      if (event.target === $("review-modal")) closeReviewModal();
    });
  }
}

const HISTORY_BLOCK_LABELS = {
  map: "地图",
  actions: "动作",
  settings: "世界设置",
  persona: "人设",
  schedules: "日程",
  sessions: "会话",
};

function historyBlockList() {
  return Object.keys(HISTORY_BLOCK_LABELS);
}

function relativeTime(text) {
  const stamp = Date.parse(String(text || "").replace(" ", "T"));
  if (!stamp) return "";
  const minutes = Math.round((Date.now() - stamp) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

async function openHistoryModal() {
  const modal = $("history-modal");
  if (!modal) return;
  ui.historySelected = ui.historySelected || "";
  ui.historyBlocks = ui.historyBlocks || new Set(historyBlockList());
  modal.classList.remove("hidden");
  await refreshHistory();
}

function closeHistoryModal() {
  const modal = $("history-modal");
  if (modal) modal.classList.add("hidden");
}

async function refreshHistory() {
  const list = $("history-list");
  if (!list) return;
  let data = {};
  try {
    data = await apiGet("history");
  } catch (error) {
    toast(error.message || "读历史失败");
    return;
  }
  const items = data.items || [];
  ui.historyItems = items;
  if ($("history-count")) {
    $("history-count").textContent = items.length
      ? `共 ${items.length} 条（上限 ${data.keep || 50}）`
      : "还没有历史";
  }
  list.innerHTML = "";
  if (!items.length) {
    list.appendChild(el("p", "muted", "还没有记录：改一次配置（保存 / 应用预设 / 生成）之后这里就会有一条。"));
    if ($("history-detail")) $("history-detail").innerHTML = "";
    return;
  }
  if (!items.some((item) => item.id === ui.historySelected)) {
    ui.historySelected = items[0].id;
  }
  items.forEach((item) => {
    const row = el("button", "history-row");
    row.type = "button";
    if (item.id === ui.historySelected) row.classList.add("active");
    const head = el("div", "history-row-head");
    head.appendChild(el("strong", "", item.created_at || item.name || item.id));
    const ago = relativeTime(item.created_at);
    if (ago) head.appendChild(el("span", "muted", ago));
    if (item.legacy) head.appendChild(el("span", "tag", "旧版备份"));
    row.appendChild(head);
    row.appendChild(
      el("span", "muted", `${item.reason || "改动"}｜${item.summary || ""}`),
    );
    row.addEventListener("click", () => {
      ui.historySelected = item.id;
      renderHistoryRows();
      loadHistoryDetail(item.id);
    });
    list.appendChild(row);
  });
  await loadHistoryDetail(ui.historySelected);
}

function renderHistoryRows() {
  const list = $("history-list");
  if (!list) return;
  Array.from(list.children).forEach((row, index) => {
    const item = (ui.historyItems || [])[index];
    if (!item) return;
    row.classList.toggle("active", item.id === ui.historySelected);
  });
}

function historyText(value) {
  return JSON.stringify(value ?? {}, null, 2);
}

function historyValueText(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "（没有）";
  return JSON.stringify(value, null, 2);
}

/**
 * 两份配置之间**改了哪几处**。
 *
 * 以前是把两边 JSON 逐行比一遍，然后把"删掉的行"和"新增的行"各列一坨——
 * 整块 settings 好几千行，根本看不出动的是哪一处。现在按**路径**递归比：
 * `persona.text`、`settings.profile.bonds[2].cap` 这样一条条列出来。
 */
function historyDiffPairs(before, after, limit = 60) {
  const rows = [];
  const push = (item) => {
    if (rows.length < limit) rows.push(item);
  };
  const walk = (left, right, path) => {
    if (rows.length >= limit) return;
    const bothArrays = Array.isArray(left) && Array.isArray(right);
    if (bothArrays) {
      const max = Math.max(left.length, right.length);
      for (let index = 0; index < max && rows.length < limit; index += 1) {
        const at = path ? `${path}[${index}]` : `[${index}]`;
        if (index >= left.length) push({ path: at, kind: "add", after: right[index] });
        else if (index >= right.length) push({ path: at, kind: "del", before: left[index] });
        else walk(left[index], right[index], at);
      }
      return;
    }
    const bothObjects =
      left && right && typeof left === "object" && typeof right === "object";
    if (bothObjects) {
      const keys = [...Object.keys(left)];
      Object.keys(right).forEach((key) => {
        if (!keys.includes(key)) keys.push(key);
      });
      keys.forEach((key) => {
        const at = path ? `${path}.${key}` : key;
        if (!(key in left)) push({ path: at, kind: "add", after: right[key] });
        else if (!(key in right)) push({ path: at, kind: "del", before: left[key] });
        else walk(left[key], right[key], at);
      });
      return;
    }
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      push({ path: path || "（整块）", kind: "change", before: left, after: right });
    }
  };
  walk(before ?? {}, after ?? {}, "");
  return rows;
}

function historyBlockPayload(body, block) {
  const source = body || {};
  if (block === "schedules") return source.schedules || {};
  if (block === "sessions") return source.sessions || {};
  const world = source.world || {};
  if (block === "map") {
    return {
      zones: world.zones,
      zone_edges: world.zone_edges,
      nodes: world.nodes,
      edges: world.edges,
    };
  }
  if (block === "actions") return world.actions || {};
  if (block === "persona") return world.persona || {};
  const skip = new Set(["zones", "zone_edges", "nodes", "edges", "actions", "persona"]);
  const settings = {};
  Object.keys(world).forEach((key) => {
    if (!skip.has(key)) settings[key] = world[key];
  });
  return settings;
}

async function loadHistoryDetail(snapshotId) {
  const box = $("history-detail");
  if (!box) return;
  box.innerHTML = "";
  if (!snapshotId) return;
  let detail = {};
  try {
    detail = await apiGet("history/item", { id: snapshotId });
  } catch (error) {
    box.appendChild(el("p", "muted", error.message || "读不到这条历史"));
    return;
  }
  const head = el("div", "history-detail-head");
  head.appendChild(el("strong", "", detail.created_at || detail.id));
  head.appendChild(el("span", "muted", `｜${detail.reason || "改动"}｜${detail.summary || ""}`));
  box.appendChild(head);

  const picked = ui.historyBlocks || new Set(historyBlockList());
  const pick = el("div", "history-blocks");
  historyBlockList().forEach((key) => {
    const changed = (detail.changed || []).includes(key);
    const label = el("label", "history-block");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = picked.has(key);
    input.addEventListener("change", () => {
      if (input.checked) picked.add(key);
      else picked.delete(key);
      ui.historyBlocks = picked;
    });
    label.appendChild(input);
    label.appendChild(
      el("span", changed ? "history-changed" : "", HISTORY_BLOCK_LABELS[key] || key),
    );
    if (changed) label.appendChild(el("span", "tag", "和现在不同"));
    pick.appendChild(label);
  });
  box.appendChild(pick);

  const diffs = el("div", "history-diff");
  let changedCount = 0;
  historyBlockList().forEach((key) => {
    if (!(detail.changed || []).includes(key)) return;
    changedCount += 1;
    const pairs = historyDiffPairs(
      historyBlockPayload(detail.snapshot, key),
      historyBlockPayload(detail.current, key),
    );
    const item = el("div", "history-diff-block");
    item.appendChild(
      el(
        "div",
        "history-diff-title",
        `${HISTORY_BLOCK_LABELS[key]}：${pairs.length} 处改动`,
      ),
    );
    if (!pairs.length) {
      item.appendChild(el("p", "muted", "（这一块内容相同）"));
    }
    pairs.forEach((pair) => {
      const card = el("div", "history-pair");
      const head = el("div", "history-pair-head");
      head.appendChild(el("code", "history-path", pair.path || "（整块）"));
      head.appendChild(
        el(
          "span",
          "review-tag",
          pair.kind === "add" ? "新增" : pair.kind === "del" ? "删除" : "改动",
        ),
      );
      card.appendChild(head);
      if (pair.kind !== "add") {
        card.appendChild(el("div", "review-before", historyValueText(pair.before).slice(0, 400)));
      }
      if (pair.kind !== "del") {
        card.appendChild(el("div", "review-after", historyValueText(pair.after).slice(0, 400)));
      }
      item.appendChild(card);
    });
    diffs.appendChild(item);
  });
  if (!changedCount) {
    diffs.appendChild(el("p", "muted", "这一版和现在的配置完全一样。"));
  }
  box.appendChild(diffs);

  const actions = el("div", "history-actions");
  const restore = el("button", "small primary", "恢复选中的部分");
  restore.type = "button";
  restore.addEventListener("click", () => restoreHistory(detail));
  actions.appendChild(restore);
  const remove = el("button", "small ghost danger", "删除这条");
  remove.type = "button";
  remove.disabled = Boolean(detail.legacy);
  if (detail.legacy) remove.title = "旧版备份不在这里删，请到 presets/backups 目录处理";
  remove.addEventListener("click", () => deleteHistoryItem(detail));
  actions.appendChild(remove);
  box.appendChild(actions);
}

async function restoreHistory(detail) {
  const blocks = Array.from(ui.historyBlocks || new Set(historyBlockList()));
  if (!blocks.length) {
    toast("至少选一块要恢复的内容");
    return;
  }
  const labels = blocks.map((key) => HISTORY_BLOCK_LABELS[key] || key).join("、");
  const ok = await confirmDialog({
    title: "恢复这一版？",
    message: `会把当前配置里的「${labels}」换成 ${detail.created_at} 那一版。恢复前的这一版会自动存进历史，随时能再恢复回来。`,
    confirmText: "恢复",
  });
  if (!ok) return;
  try {
    const result = await apiPost("history/restore", { id: detail.id, blocks });
    const bits = [`已恢复 ${(result.blocks || []).length} 块`];
    if ((result.warnings || []).length) bits.push(`提醒：${result.warnings.join("；")}`);
    toast(bits.join("；"));
    await loadAll();
    await refreshHistory();
  } catch (error) {
    toast(error.message || "恢复失败");
  }
}

async function deleteHistoryItem(detail) {
  const ok = await confirmDialog({
    title: "删除这条历史？",
    message: `删除后就翻不回 ${detail.created_at} 这一版了（当前配置不受影响）。`,
    confirmText: "删除",
  });
  if (!ok) return;
  try {
    await apiPost("history/delete", { id: detail.id });
    ui.historySelected = "";
    toast("已删除");
    await refreshHistory();
  } catch (error) {
    toast(error.message || "删除失败");
  }
}

async function clearHistory() {
  const ok = await confirmDialog({
    title: "清空改动历史？",
    message: "会删掉所有历史快照（早期那批 before-apply 备份不受影响）。当前配置不受影响。",
    confirmText: "清空",
  });
  if (!ok) return;
  try {
    const result = await apiPost("history/clear", {});
    ui.historySelected = "";
    toast(`已清空 ${result.removed || 0} 条`);
    await refreshHistory();
  } catch (error) {
    toast(error.message || "清空失败");
  }
}

function bindHistory() {
  if ($("history-open")) $("history-open").addEventListener("click", () => openHistoryModal());
  if ($("history-modal-close")) {
    $("history-modal-close").addEventListener("click", closeHistoryModal);
  }
  if ($("history-modal-done")) {
    $("history-modal-done").addEventListener("click", closeHistoryModal);
  }
  if ($("history-clear")) $("history-clear").addEventListener("click", clearHistory);
  if ($("history-modal")) {
    $("history-modal").addEventListener("click", (event) => {
      if (event.target === $("history-modal")) closeHistoryModal();
    });
  }
}

function openEventModal(focusId = "") {
  const modal = $("event-modal");
  if (!modal) return;
  ui.eventModalOpen = true;
  ui.eventModalFocus = focusId || "";
  ui.eventModalOpenRows = new Set(focusId ? [focusId] : []);
  modal.classList.remove("hidden");
  renderEventModal(true);
}

function closeEventModal() {
  const modal = $("event-modal");
  if (modal) modal.classList.add("hidden");
  ui.eventModalOpen = false;
}

function renderEventModal(force = false) {
  const body = $("event-modal-body");
  const hint = $("event-modal-hint");
  if (!body) return;
  const data = ui.events || {};
  const threads = data.threads || [];
  const sessionId = $("status-session") ? $("status-session").value : "";
  const sig = `${sessionId}|${threads
    .map((item) => `${item.id}:${item.status}:${item.step_count}:${item.updated_at}`)
    .join(",")}`;
  if (force && ui.renderSigs) ui.renderSigs.modal = "";
  // 刷新时内容没变就不重画：不然滚动位置会跳回顶部、入场动画也会重放一遍
  if (!renderOnce("modal", sig)) return;
  const now = num(data.now, Date.now() / 1000);
  const opened = ui.eventModalOpenRows || new Set();
  body.innerHTML = "";
  if (hint) {
    hint.textContent = threads.length
      ? "点一条展开看每一幕：她选了什么、判定如何、结果怎样。没完结的可以在这里手动推进或直接完结。"
      : "还没有留下经历。日常会慢慢积累，也可以从「投递与事件设置」开始一件小事。";
  }
  threads.forEach((thread) => {
    const meta = eventStatusMeta(thread);
    const card = el("div", `event-history-row${opened.has(thread.id) ? " open" : ""}`);
    const head = el("button", "event-history-head");
    head.type = "button";
    head.appendChild(el("span", "event-chevron", "▸"));
    head.appendChild(el("span", "event-history-title", thread.title || "一件事"));
    head.appendChild(eventBadge(meta.label, `status ${meta.cls}`));
    if (thread.tier_label) head.appendChild(eventBadge(thread.tier_label, "tier"));
    head.appendChild(
      el(
        "span",
        "event-history-meta muted",
        [thread.place_name, `${thread.step_count || 0} 幕`, eventClockText(thread.opened_at)]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    head.addEventListener("click", () => {
      const nextOpen = !opened.has(thread.id);
      if (nextOpen) opened.add(thread.id);
      else opened.delete(thread.id);
      ui.eventModalOpenRows = opened;
      card.classList.toggle("open", nextOpen);
      const inner = card.querySelector(".event-history-inner");
      if (nextOpen && inner && inner.dataset.ready !== "1") {
        fillEventHistoryPanel(inner, thread, now);
      }
      if (nextOpen && head.scrollIntoView) {
        // 展开后把它滚进可见区域：内容多的时候不至于"展开了一屏外的东西"
        requestAnimationFrame(() => head.scrollIntoView({ block: "nearest" }));
      }
    });
    card.appendChild(head);

    const wrap = el("div", "event-history-panel");
    const inner = el("div", "event-history-inner");
    // 60 条线索时不为折叠卡片预建全部时间线；首次点开才填内容，页面会轻很多。
    if (opened.has(thread.id)) fillEventHistoryPanel(inner, thread, now);
    wrap.appendChild(inner);
    card.appendChild(wrap);
    body.appendChild(card);
  });
}

function fillEventHistoryPanel(inner, thread, now) {
  if (!inner || inner.dataset.ready === "1") return;
  inner.innerHTML = "";
  if (thread.hook) inner.appendChild(el("p", "event-hook", thread.hook));
  inner.appendChild(eventTimeline(thread.steps));
  if (thread.line) {
    inner.appendChild(el("p", "event-history-line", `她自己的账：${thread.line}`));
  }
  if (thread.pending_followup) {
    inner.appendChild(
      el(
        "p",
        "event-history-note muted",
        `还没完的是「${thread.pending_followup}」· 下一幕 ${eventWaitText(thread.next_step_at, now)}后`,
      ),
    );
  }
  if (thread.status === "closed") {
    inner.appendChild(
      el(
        "p",
        "event-history-note muted",
        `完结于 ${eventClockText(thread.closed_at || thread.updated_at)}`,
      ),
    );
  }
  const actions = el("div", "event-history-actions");
  if (thread.can_advance) {
    const advance = el("button", "ghost small", "立即推进一幕");
    advance.type = "button";
    advance.addEventListener("click", () => eventAction("advance_event", thread.id));
    actions.appendChild(advance);
  }
  if (thread.can_close) {
    const close = el("button", "danger small", "立刻完结");
    close.type = "button";
    close.addEventListener("click", () => closeEventThread(thread));
    actions.appendChild(close);
  }
  if (actions.childNodes.length) inner.appendChild(actions);
  inner.dataset.ready = "1";
}

async function closeEventThread(thread) {
  const ok = await confirmDialog({
    title: "完结这件事？",
    message:
      `「${thread.title || "一件事"}」不再往下演了：她会写一句收尾，然后就翻过去。` +
      "已经演过的那几幕和记忆都留着。",
    confirmText: "完结",
  });
  if (!ok) return;
  eventAction("close_event", thread.id);
}

/** 手动推进 / 立刻完结：回来之后把最新的概览画一遍。 */
async function eventAction(action, threadId = "") {
  const sessionId = $("status-session") ? $("status-session").value : "";
  if (!sessionId) {
    toast("先选一个会话");
    return;
  }
  if (ui.eventPending) {
    toast("上一次还在处理，这次点击已忽略");
    return;
  }
  ui.eventPending = true;
  try {
    const data = await apiPost("state/action", {
      session: sessionId,
      action,
      thread: threadId,
    });
    if (data && data.ok === false && data.note) {
      toast(data.note);
      return;
    }
    toast((data && data.note) || "已执行");
    if (data && data.events) {
      ui.events = data.events;
      renderEventsPanel();
    }
    refreshStatus();
  } catch (error) {
    toast(error.message || "执行失败");
  } finally {
    ui.eventPending = false;
  }
}

/** 拉一次事件概览（能力值 / 未了的事 / 最近的线索）。 */
async function loadEvents() {
  const box = $("status-events");
  if (!box) return;
  const sessionId = $("status-session") ? $("status-session").value : "";
  if (!sessionId) {
    box.textContent = "还没有会话。";
    ui.events = null;
    renderEventsPanel();
    return;
  }
  try {
    const data = await apiGet("events", { session: sessionId });
    if ($("status-session").value !== sessionId) return;
    ui.events = data;
    renderEventsPanel();
  } catch (error) {
    if ($("status-session").value !== sessionId) return;
    box.textContent = `读取事件失败：${error.message || error}`;
  }
}

function renderEventsPanel() {
  const data = ui.events || {};
  const abilityBox = $("status-abilities");
  const listBox = $("status-events");
  const hintBox = $("event-hint");
  if (!abilityBox || !listBox) return;
  const sessionId = $("status-session") ? $("status-session").value : "";
  const threads = data.threads || [];
  const threadSig = threads
    .map((item) => `${item.id}:${item.status}:${item.step_count}:${item.updated_at}`)
    .join(",");

  const radarSig = `${sessionId}|${RADAR_KEYS.map((key) => num((data.abilities || {})[key]?.value, 0)).join(",")}`;
  if (renderOnce("radar", radarSig)) renderAbilityRadar(abilityBox, data.abilities || {});
  const active = threads.find((item) => item.is_active && item.status === "open") || null;
  const currentSig = active
    ? [
        sessionId,
        active.id,
        active.status,
        active.step_count,
        active.pending_followup,
        active.can_advance,
        active.can_close,
        active.waiting_help,
        active.suspended,
        (data.pending_help || {}).state,
      ].join("|")
    : `${sessionId}|none`;
  if (renderOnce("current", currentSig)) {
    renderCurrentEvent($("event-current"), $("event-current-badge"), data);
  } else if (active && ui.eventNoteNode) {
    // 结构没变、只有"还有多久"在走：只改那一行字，不重画整块
    ui.eventNoteNode.textContent = currentEventNote(
      active,
      data.pending_help || {},
      num(data.now, Date.now() / 1000),
    );
  }
  if (renderOnce("recent", `${sessionId}|${threadSig}`)) {
    renderRecentThreads(listBox, data);
  }
  const countBox = $("event-history-count");
  if (countBox) countBox.textContent = String(threads.length);
  const historyButton = $("event-history");
  if (historyButton) historyButton.disabled = !threads.length;
  if (ui.eventModalOpen) renderEventModal();

  renderRecentThreads(listBox, data);

  if (hintBox) {
    hintBox.textContent = data.enabled === false
      ? "事件系统关着（在「全局设置 → 世界与事件 → 事件」里打开）。"
      : "";
  }
}

function formatCountdown(until) {
  const left = Number(until || 0) - Date.now() / 1000;
  if (!Number.isFinite(left) || left <= 0) return "一会儿";
  if (left < 90) return `${Math.round(left)} 秒`;
  return `${Math.round(left / 60)} 分钟`;
}

/** 事件题材与权重：代码按权重抽，不让模型自己分配比例。 */
function genreEditor(world) {
  world.events = world.events || {};
  if (!Array.isArray(world.events.genres)) world.events.genres = [];
  const box = el("div", "full");
  box.appendChild(
    fieldHead(
      "事件题材与权重",
      "程序按权重抽取生活领域，模型负责写具体内容；好事、坏事等倾向另在事件页设置。权重 0 = 不生成。",
    ),
  );
  const list = el("div", "genre-list");
  const paint = () => {
    list.innerHTML = "";
    (world.events.genres || []).forEach((item, index) => {
      const row = el("div", "genre-row");
      const name = document.createElement("input");
      name.type = "text";
      name.value = item.name || "";
      name.placeholder = "题材名";
      name.addEventListener("change", () => {
        item.name = name.value.trim();
        markDirty();
      });
      const weight = document.createElement("input");
      weight.type = "number";
      weight.min = "0";
      weight.step = "1";
      weight.title = "权重：相对比例，0 就是不生成这一类";
      weight.value = item.weight ?? 0;
      weight.addEventListener("change", () => {
        item.weight = num(weight.value, 0);
        markDirty();
      });
      const examples = document.createElement("input");
      examples.type = "text";
      examples.value = item.examples || "";
      examples.placeholder = "例子：被误解、被人跟着";
      examples.addEventListener("change", () => {
        item.examples = examples.value.trim();
        markDirty();
      });
      const remove = el("button", "icon-btn", "✕");
      remove.type = "button";
      remove.title = "删掉这一类";
      remove.addEventListener("click", () => {
        world.events.genres.splice(index, 1);
        markDirty();
        paint();
      });
      row.appendChild(name);
      row.appendChild(weight);
      row.appendChild(examples);
      row.appendChild(remove);
      list.appendChild(row);
    });
    const add = el("button", "small ghost", "＋ 加一类题材");
    add.type = "button";
    add.addEventListener("click", () => {
      world.events.genres.push({ name: "新题材", weight: 5, examples: "" });
      markDirty();
      paint();
    });
    list.appendChild(add);
  };
  paint();
  box.appendChild(list);
  return box;
}

async function refreshStatus() {
  loadEvents();
  const requestId = ui.statusRequest = (ui.statusRequest || 0) + 1;
  const sessionId = $("status-session").value;
  if (!sessionId) {
    setStatusEmpty("还没有添加任何会话白名单。");
    ui.stateValuesEnabled = true;
    setNumericStatePanels(true);
    renderHistory();
    return;
  }
  try {
    const data = await apiGet("state", { session: sessionId });
    if ($("status-session").value !== sessionId || ui.statusRequest !== requestId) return;
    ui.status = data;
    ui.stateValuesEnabled = data.state_values_enabled !== false;
    if (!ui.stateValuesEnabled) {
      ui.valuesEdit = false;
      ui.valueDraft = {};
    }
    setNumericStatePanels(ui.stateValuesEnabled);
    clearStatusEmpty();
    // 扩展想显示的状态优先（例如亲密扩展在戏里时说"兴奋中"）：
    // 这是编辑器里的一行字，群名片不受影响
    const stateLabel = stateLabelOf(data.state, data);
    renderLifeFocus($("life-focus"), data, {el, open: () => showTab("life")});
    renderHero(data, stateLabel);
    renderStatusSections(data, stateLabel);
    renderToolWarnings();
    renderHistory();
    // 地图上标出她此刻所在的地点
    if ($("tab-map")) renderMap();

    const values = data.values || {};
    if (ui.valuesEdit && ui.valueSession !== sessionId) {
      ui.valuesEdit = false;
      ui.valueDraft = {};
    }
    // Do not replace the slider being dragged or overwrite its draft during polling.
    if (!ui.valuesEdit) renderValueRows(values, data);

    // 群名片：直接改、锁定/解锁、恢复原名
    const nicknameOwner = String(data.nickname_owner || "");
    $("status-nickname-owner").textContent = nicknameOwner ? `由${nicknameOwner}管理` : "";
    ["status-nickname", "status-nickname-save", "status-nickname-reset"].forEach((id) => {
      $(id).disabled = Boolean(nicknameOwner);
    });
    const nicknameBox = $("status-nickname");
    if (nicknameBox && document.activeElement !== nicknameBox) {
      // 有平台上的真实名片就显示它（dynamic_card_plus 改过也跟得上），
      // 读不到就退回插件记录的那份。
      nicknameBox.value = data.nickname_live || data.nickname || "";
      const titleBits = [`她现在：${data.state || ""}`];
      if (data.node_name) titleBits.push(data.node_name);
      if (data.nickname_live) titleBits.push("来自平台上的当前名片");
      nicknameBox.title = titleBits.filter(Boolean).join(" · ");
    }
    const nickToggle = $("status-nickname-toggle");
    if (nickToggle) {
      const locked = Boolean(data.nickname_locked);
      nickToggle.textContent = locked ? "解锁" : "锁定";
      nickToggle.title = locked
        ? `已锁定，插件不会自动改名（原名：${data.nickname_base || "还没记下来"}）。点一下解锁。`
        : "解锁状态下她会随状态自动改名。点一下锁住。";
      nickToggle.classList.toggle("primary", locked);
    }
    const currentAction = data.current_action || {};
    const sleeping = data.state === "sleeping" || data.state === "napping";
    $("state-interrupt").disabled = !currentAction.type;
    $("state-wake").disabled = !sleeping;

    renderConsolePlan(data.current_plan);
    // 「内心活动」整块搬到「内心活动」页了：那里有位置把"回了谁、回了哪条"一起排开，
    // 控制台这边只留一个入口，不再挤一长条文字。

    renderChatContext(data);

    const logs = await apiGet("logs", { session: sessionId, limit: 60 });
    if ($("status-session").value !== sessionId || ui.statusRequest !== requestId) return;
    const events = logs.events || [];
    // 她"什么都没做"的时候，最常见的原因是某一步被跳过了（缺工具 / 地点不对）。
    // 把最近一条跳过直接摆在状态卡上，省得用户去翻日志。
    const skipIndex = events.findIndex((item) => item.event_type === "skip");
    if (skipIndex >= 0) {
      const didSomethingAfter = events
        .slice(0, skipIndex)
        .some((item) => item.event_type === "action" || item.event_type === "action_start");
      if (!didSomethingAfter) {
        $("status-warn").appendChild(el("div", "warn-line", `⚠ ${events[skipIndex].text}`));
      }
    }
  } catch (error) {
    if ($("status-session").value === sessionId && ui.statusRequest === requestId) toast(error.message || "读取状态失败");
  }
}

/** 清空这个会话的近期消息与话题备忘。 */
async function clearChatContext() {
  const sessionId = $("status-session").value;
  if (!sessionId) return;
  const snapshot = ui.status || {};
  const count = Number(snapshot.chat_history_count || 0);
  const ok = await confirmDialog({
    title: "清空群聊上下文？",
    message:
      `会清掉「${sessionId}」保存的 ${count} 条群聊留档` +
      "。她的世界状态、记忆、日程都不受影响，但接下来她看不到之前的群聊了。",
    confirmText: "清空",
  });
  if (!ok) return;
  try {
    const result = await apiPost("state/action", { session: sessionId, action: "clear_context" });
    toast(`已清空 ${result.removed ?? 0} 条群聊留档`);
    refreshStatus();
  } catch (error) {
    toast(error.message || "清空失败");
  }
}

async function stateAction(action, extra = {}) {
  const sessionId = $("status-session").value;
  if (!sessionId) {
    // 以前这里直接 return：没选会话时点任何按钮都毫无反应，看起来像"按钮坏了"
    toast("先在上面选一个会话；如果列表是空的，去「会话白名单」把群加回来");
    return;
  }
  if (ui.stateActionPending) {
    // 上一次请求还没回来：这次直接忽略（连着点只是浪费，等会儿会一口气生效）
    toast("上一次还在处理，这次点击已忽略");
    return;
  }
  ui.stateActionPending = true;
  try {
    const result = await apiPost("state/action", {
      session: sessionId,
      action,
      ...extra,
    });
    if (result && result.ok === false && result.note) {
      // 后端明确说了"她正在忙，稍等"这类原因时，优先显示它
      toast(result.note);
      return;
    }
    if (result.messages && result.messages.length) {
      toast(`已发送：${result.messages.join(" / ")}`);
    } else if (result.notes && result.notes.length) {
      toast(result.notes.join("；"));
    } else if (action === "interrupt") {
      toast(result.interrupted ? "已打断她正在做的事" : "她现在没有在做动作");
    } else if (action === "wake") {
      toast(result.was_sleeping ? "已把她叫醒" : "她本来就没在睡");
    } else {
      toast("已执行");
    }
    refreshStatus();
  } catch (error) {
    toast(error.message || "执行失败");
  } finally {
    ui.stateActionPending = false;
  }
}

/* ================================================================== */
/* 数据访问                                                            */
/* ================================================================== */

function nodes() {
  return ui.config.world.nodes || (ui.config.world.nodes = []);
}

function edges() {
  return ui.config.world.edges || (ui.config.world.edges = []);
}

function actions() {
  return ui.config.world.actions || (ui.config.world.actions = []);
}

function zones() {
  return ui.config.world.zones || (ui.config.world.zones = []);
}

function zoneEdges() {
  return ui.config.world.zone_edges || (ui.config.world.zone_edges = []);
}

function defaultZoneId() {
  const first = zones()[0];
  return first ? first.id : "";
}

/** 节点属于哪个区域（没写归属就算第一个区域）。 */
function zoneOfNode(node) {
  return (node && node.zone_id) || defaultZoneId();
}

function nodesInZone(zoneId) {
  return nodes().filter((node) => zoneOfNode(node) === zoneId);
}

function zoneItems() {
  return zones().map((zone) => ({
    id: zone.id,
    name: zone.name || zone.id,
    desc: zone.note || `${nodesInZone(zone.id).length} 个地点`,
  }));
}

function schedules() {
  return ui.config.schedules.schedules || (ui.config.schedules.schedules = []);
}

function nodeItems() {
  // 按区域分组：地点多了以后，选地点时先看区域再看地点
  const zoneNames = {};
  zones().forEach((zone) => {
    zoneNames[zone.id] = zone.name || zone.id;
  });
  return nodes().map((node) => ({
    id: node.id,
    name: node.name || node.id,
    desc: node.prompt || "",
    tag: node.id,
    group: zoneNames[zoneOfNode(node)] || "未分组",
  }));
}

/** 会话 id 的短名字，用在标记的悬浮提示里。 */
function sessionShortName(sessionId) {
  if (!sessionId) return "";
  const parts = String(sessionId).split(":");
  const platform = parts[0] || "";
  const type = (parts[1] || "").replace("Message", "");
  const id = parts.slice(2).join(":");
  return `${platform}/${type}/${id}`;
}

/** 拉取所有会话的简要状态（地图页一次看全「她分别在哪个群、在哪」）。 */
async function loadOverview() {
  try {
    const data = await apiGet("states");
    ui.overview = data.sessions || [];
    renderMap();
    renderSessionList();
  } catch (error) {
    ui.overview = [];
  }
}

function actionItems() {
  return actions().filter(action => !action.idle).map((action) => ({
    id: action.id,
    name: action.name || action.id,
    desc: action.description || describeAction(action),
    tag:
      (action.scope === "node" ? "限地点" : "全局") +
      (action.enabled === false ? " · 已停用" : ""),
    group: groupOfAction(action),
  }));
}

function toolItems() {
  if (!ui.tools.length) {
    return [{ id: "", name: "（AstrBot 还没有注册任何工具）", desc: "", group: "其它" }];
  }
  return ui.tools.map((tool) => ({
    id: tool.name,
    name:
      (tool.source === "official" ? "官方 · " : tool.plugin ? `插件 · ` : "") + tool.name,
    desc:
      (tool.source === "official"
        ? "官方内置工具（AstrBot 自带，不用额外装插件）。\n"
        : tool.plugin
          ? `来自插件「${tool.plugin}」。\n`
        : "") +
      (isSelfSendTool(tool.name)
        ? "⚠ 这是「直接把消息发到当前会话」的内置工具：插件里选它不会生效（会绕过回复管线，导致表情包识别、分段回复、发送前插件都不生效）。\n"
        : "") + (tool.description || ""),
    group: toolGroup(tool),
  }));
}

/** 工具按来源分组：官方搜索 / 官方其它 / 插件（按提供它的插件名分）。 */
function toolGroup(tool) {
  const name = String(tool.name || "");
  if (tool.source === "official") {
    return /^web_search_|^tavily_|^exa_|^firecrawl_|^bocha|^anysearch/i.test(name)
      ? "官方 · 搜索"
      : "官方 · 其它";
  }
  const owner = String(tool.plugin || "").trim();
  if (owner) return `插件 · ${owner}`;
  if (/^web_search_|search$/i.test(name)) return "插件 · 搜索";
  return "插件 · 其它";
}

/** AstrBot 内置的直发消息工具：插件不会调用它们。 */
function isSelfSendTool(name) {
  return ["send_message_to_user", "send_message", "send_msg", "reply_message"].includes(
    String(name || "").trim().toLowerCase(),
  );
}

function describeAction(action) {
  const category = action.category === "continuous" ? "持续" : "瞬时";
  const level = { template: "模板", single: "单轮", tool: "工具" }[action.llm_level] || "";
  const scope = action.scope === "node" ? `仅 ${(action.allowed_nodes || []).join("/")}` : "全局";
  return `${category} · ${level} · ${scope}`;
}

/* ================================================================== */
/* 地图                                                                */
/* ================================================================== */

const MAP_NS = "http://www.w3.org/2000/svg";
const MAP_NODE_W = 128;
const MAP_NODE_H = 72;
const MAP_MIN_SCALE = 0.25;
const MAP_MAX_SCALE = 2.6;

function mapCenter(item) {
  return { x: num(item.x) + MAP_NODE_W / 2, y: num(item.y) + MAP_NODE_H / 2 };
}

const MAP_ICON_ALIASES = {
  bed: "🛏",
  bedroom: "🛏",
  book: "📚",
  books: "📚",
  window: "🪟",
  sofa: "🛋",
  cup: "☕",
  tea: "🍵",
  pot: "🍲",
  kitchen: "🍳",
  bath: "🛁",
  bathroom: "🛁",
  tree: "🌳",
  park: "🌳",
  star: "✨",
  sun: "☀️",
  moon: "🌙",
  tv: "📺",
  pc: "💻",
  computer: "💻",
  music: "🎵",
  flower: "🌸",
  cat: "🐱",
  sea: "🌊",
};

function displayIcon(value, fallback = "●") {
  const text = String(value || "").trim();
  if (!text) return fallback;
  const alias = MAP_ICON_ALIASES[text.toLowerCase()];
  if (alias) return alias;
  return /[^\x00-\x7F]/.test(text) ? text : fallback;
}

function mixColors(left, right) {
  const parse = (value) => {
    const text = String(value || "").trim().replace("#", "");
    if (!/^[0-9a-f]{6}$/i.test(text)) return null;
    return [0, 2, 4].map((index) => parseInt(text.slice(index, index + 2), 16));
  };
  const a = parse(left);
  const b = parse(right);
  if (!a && !b) return "var(--muted)";
  if (!a) return `rgb(${b.join(",")})`;
  if (!b) return `rgb(${a.join(",")})`;
  return `rgb(${a.map((value, index) => Math.round((value + b[index]) / 2)).join(",")})`;
}

function edgeAnchorPoint(x1, y1, x2, y2, offset = 0) {
  const baseX = (x1 + x2) / 2;
  const baseY = (y1 + y2) / 2;
  let angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
  if (angle > 90) angle -= 180;
  else if (angle < -90) angle += 180;
  const rad = (angle * Math.PI) / 180;
  return {
    x: baseX + Math.sin(rad) * offset,
    y: baseY - Math.cos(rad) * offset,
    angle,
  };
}

function rectsOverlap(left, right, pad = 0) {
  return !(
    left.x + left.w + pad < right.x
    || right.x + right.w + pad < left.x
    || left.y + left.h + pad < right.y
    || right.y + right.h + pad < left.y
  );
}

function textPixelWidth(text, size = 9.5) {
  let width = 0;
  for (const char of String(text)) {
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(char)
      ? size
      : size * 0.58;
  }
  return width;
}

function labelRect(point, leftText, rightText, above) {
  // 路线名字写成一行「入口 ⟷ 入口」：线多的时候比两行叠着好认，也不会挤成一块。
  const width = textPixelWidth(`${leftText} ⟷ ${rightText}`) + 14;
  const height = 15;
  const rad = (point.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const boxW = width * cos + height * sin;
  const boxH = width * sin + height * cos;
  const centerY = point.y + (above ? -9 : 9);
  return {
    x: point.x - boxW / 2,
    y: centerY - boxH / 2,
    w: boxW,
    h: boxH,
  };
}

function makeTickChip(point, text, key, from, to, pairVisible) {
  const group = document.createElementNS(MAP_NS, "g");
  group.setAttribute("class", "edge-tick-chip");
  group.dataset.role = "tick";
  group.dataset.edgeKey = key;
  group.dataset.from = from;
  group.dataset.to = to;
  group.dataset.pairVisible = pairVisible ? "1" : "0";
  const width = textPixelWidth(text, 9) + 12;
  group.setAttribute(
    "transform",
    `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)}) rotate(${point.angle.toFixed(1)})`,
  );
  const rect = document.createElementNS(MAP_NS, "rect");
  rect.setAttribute("x", String(-width / 2));
  rect.setAttribute("y", "-8");
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", "16");
  rect.setAttribute("rx", "6");
  rect.setAttribute("class", "edge-tick-bg");
  group.appendChild(rect);
  const label = document.createElementNS(MAP_NS, "text");
  label.setAttribute("class", "edge-tick");
  label.setAttribute("text-anchor", "middle");
  label.setAttribute("dominant-baseline", "middle");
  label.textContent = text;
  group.appendChild(label);
  return group;
}

function mapNeighbors(id) {
  const result = new Set();
  const list = ui.mapLevel === "world" ? zoneEdges() : edges();
  list.forEach((edge) => {
    const from = ui.mapLevel === "world" ? edge.from_zone : edge.from;
    const to = ui.mapLevel === "world" ? edge.to_zone : edge.to;
    if (from === id) result.add(to);
    if (to === id) result.add(from);
  });
  return result;
}

function applyMapFocus() {
  const hoverNode = ui.mapHoverNode;
  const hoverEdge = ui.mapHoverEdge;
  const hoverFrom = ui.mapHoverFrom;
  const hoverTo = ui.mapHoverTo;
  const focusedIds = new Set();
  if (hoverNode) {
    focusedIds.add(hoverNode);
    mapNeighbors(hoverNode).forEach((id) => focusedIds.add(id));
  }
  if (hoverEdge) {
    if (hoverFrom) focusedIds.add(hoverFrom);
    if (hoverTo) focusedIds.add(hoverTo);
  }
  const focused = Boolean(hoverNode || hoverEdge);
  const smartWorld = ui.mapLevel === "world" && (ui.mapLabelMode || "smart") === "smart";
  document.querySelectorAll("#canvas-nodes .node").forEach((element) => {
    const id = element.dataset.id;
    const related = !focused || focusedIds.has(id);
    element.classList.toggle("dimmed", focused && !related);
    element.classList.toggle("hot", Boolean(hoverNode) && id === hoverNode);
  });
  document.querySelectorAll("#canvas-edges .edge-path").forEach((path) => {
    const related = hoverEdge ? path.dataset.key === hoverEdge
      : Boolean(hoverNode) && (path.dataset.from === hoverNode || path.dataset.to === hoverNode);
    const hot = hoverEdge ? path.dataset.key === hoverEdge : (Boolean(hoverNode) && related);
    path.classList.toggle("hidden-route", smartWorld && !related);
    path.classList.toggle("dimmed", focused && !hot);
    path.classList.toggle("hot", hot);
  });
  document.querySelectorAll("#canvas-labels [data-edge-key]").forEach((element) => {
    const key = element.dataset.edgeKey;
    const related = hoverEdge ? key === hoverEdge
      : Boolean(hoverNode) && (element.dataset.from === hoverNode || element.dataset.to === hoverNode);
    const pairVisible = element.dataset.pairVisible === "1";
    const wantPair = hoverEdge
      ? key === hoverEdge
      : (Boolean(hoverNode) && related ? true : pairVisible);
    const show = smartWorld ? related && element.dataset.role === "pair"
      : element.dataset.role === "pair" ? wantPair : !wantPair;
    element.classList.toggle("hidden-label", !show);
    element.classList.toggle("dimmed", focused && !related);
  });
  document.querySelectorAll("#canvas-edges .edge-hit").forEach(hit => {
    hit.style.pointerEvents = smartWorld ? "none" : "stroke";
  });
}

function renderMap() {
  ui.mapHoverNode = "";
  ui.mapHoverEdge = "";
  updateMapToolbar();
  renderWeatherBanner();
  if (ui.mapLevel === "world") renderWorldMap();
  else renderZoneMap();
  const hovered = document.querySelector("#canvas-nodes .node:hover");
  ui.mapHoverNode = hovered ? hovered.dataset.id : "";
  applyMapFocus();
  refreshMapDetails();
  scheduleMapViewport();
}

/** 会话筛选也包含同一共享生活组的其它会话。 */
function mapScopeMatches(item, scope) {
  if (String(item.session_id) === String(scope)) return true;
  const group = groups().find(group => String(group.id) === String(scope));
  return Boolean(group && (group.sessions || []).some(id => String(id) === String(item.session_id)));
}

function mapNodeMeta(box) {
  let meta = box.querySelector(".node-meta");
  if (!meta) {
    meta = el("div", "node-meta");
    box.appendChild(meta);
  }
  return meta;
}

function stopMapButtonGestures(button) {
  button.addEventListener("mousedown", event => event.stopPropagation());
  button.addEventListener("dblclick", event => event.stopPropagation());
}

function mapDetailMarkers(level, id) {
  const scope = $("map-session")?.value || "";
  const all = $("map-show-all")?.checked;
  return (ui.overview || []).filter(item => {
    if (!all && !mapScopeMatches(item, scope)) return false;
    const node = nodes().find(node => node.id === item.node_id);
    return level === "world" ? node && zoneOfNode(node) === id : item.node_id === id;
  });
}

function mapNodeExits(nodeId, zoneId) {
  return zoneEdges().filter(edge =>
    (edge.from_zone === zoneId && edge.from_node === nodeId)
    || (edge.to_zone === zoneId && edge.to_node === nodeId));
}

function openMapDetails(kind, id, level = ui.mapLevel) {
  ui.mapDetails = { kind, id, level, zoneId: ui.selectedZone };
  openCustomDialog({
    title: "地图详情", hideCancel: true, confirmText: "关闭",
    build: body => body.appendChild(el("div", "map-details-body")),
    onSubmit: () => { ui.mapDetails = null; return true; },
    onDismiss: () => { ui.mapDetails = null; },
  });
  $("dialog-card").classList.remove("wide");
  $("dialog-card").classList.add("map-details-dialog");
  refreshMapDetails();
  $("dialog-close").focus();
}

function refreshMapDetails() {
  const selection = ui.mapDetails;
  const body = $("dialog-body")?.querySelector(".map-details-body");
  if (!selection || !body || $("dialog").classList.contains("hidden")) return;
  const { kind, id, level, zoneId } = selection;
  const place = level === "world" ? zones().find(zone => zone.id === id) : nodes().find(node => node.id === id);
  if (!place) { closeDialog(); return; }
  const exits = kind === "exits" ? mapNodeExits(id, zoneId) : [];
  const markers = kind === "activity" ? mapDetailMarkers(level, id) : [];
  const fingerprint = JSON.stringify([place.name, exits, markers, $("map-session")?.value]);
  if (selection.fingerprint === fingerprint) return;
  selection.fingerprint = fingerprint;
  const scrollTop = $("dialog-body").scrollTop;
  body.innerHTML = "";
  $("dialog-title").textContent = `${place.name || id} · ${kind === "exits" ? "跨区通道" : "此刻活动"}`;
  $("dialog-hint").textContent = kind === "exits"
    ? "选择通道查看对面区域，角色的位置不会因此改变。"
    : "各会话的当前活动；共享同一份生活状态的会话合并显示。";
  if (kind === "exits") {
    exits.forEach(edge => {
      const outgoing = edge.from_zone === zoneId;
      const targetZone = outgoing ? edge.to_zone : edge.from_zone;
      const targetNode = outgoing ? edge.to_node : edge.from_node;
      const zone = zones().find(zone => zone.id === targetZone);
      const row = el("button", "map-exit-row");
      row.type = "button";
      row.appendChild(el("span", "map-exit-name", `${zone?.name || targetZone} · ${nodeLabel(targetNode)}`));
      row.appendChild(el("span", "map-exit-cost", `${num(edge.ticks, 1)} tick${edge.bidirectional === false ? outgoing ? " · 单向出口" : " · 单向入口" : " · 双向"}`));
      row.addEventListener("click", () => { closeDialog(); enterZone(targetZone); });
      body.appendChild(row);
    });
  } else {
    const scope = $("map-session")?.value || "";
    const grouped = new Map();
    markers.forEach(item => {
      const key = item.state_key || item.session_id;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(item);
    });
    grouped.forEach(items => {
      const row = el("div", "node-activity-row");
      const current = items[0].activity || {};
      const names = items.map(item => sessionShortName(item.session_id)).join("、");
      row.appendChild(el("div", "node-activity-session", `${items.some(item => mapScopeMatches(item, scope)) ? "当前 · " : ""}${names}${items.length > 1 ? " · 共享生活" : ""}`));
      row.appendChild(el("div", "node-activity-doing", `${current.kind === "idle" ? "🍃 " : ""}正在 ${current.label || items[0].state || "自由休息"}`));
      row.appendChild(el("div", "node-activity-place", nodeLabel(items[0].node_id)));
      if (current.detail) row.appendChild(el("div", "node-activity-detail", current.detail));
      body.appendChild(row);
    });
  }
  if (!body.childElementCount) body.appendChild(el("p", "muted", kind === "exits" ? "这里暂时没有跨区通道。" : "当前筛选下没有会话在这里。"));
  $("dialog-body").scrollTop = scrollTop;
}

function appendMapActivity(box, markers, focusSession) {
  const owner = groupOwning(focusSession);
  const marker = markers.find(item => item.session_id === focusSession)
    || markers.find(item => owner && item.session_id === owner.main_session)
    || markers.find(item => mapScopeMatches(item, focusSession)) || markers[0];
  if (!marker) return;
  const activity = marker.activity || {};
  const text = activity.label || stateLabelOf(marker.state, marker) || "自由休息";
  const badge = el("button", "node-activity");
  badge.type = "button";
  badge.setAttribute("aria-haspopup", "dialog");
  if (activity.kind === "idle") {
    const icon = el("span", "node-activity-icon", "🍃");
    icon.title = "闲置生活：空闲时的小事，正式活动优先";
    badge.appendChild(icon);
  }
  badge.appendChild(el("span", "node-activity-kind", "正在"));
  badge.appendChild(el("span", "node-activity-text", text));
  const full = markers.map(item => {
    const current = item.activity || {};
    return `${sessionShortName(item.session_id)} · ${nodeLabel(item.node_id)}\n${current.label || item.state || "自由休息"}${current.detail ? `：${current.detail}` : ""}`;
  }).join("\n\n");
  badge.title = full;
  box.title = full;
  if (markers.length > 1) badge.appendChild(el("span", "node-activity-count", `+${markers.length - 1}`));
  badge.setAttribute("aria-label", `查看此刻活动，${markers.length} 个会话`);
  stopMapButtonGestures(badge);
  badge.addEventListener("click", event => {
    event.stopPropagation();
    openMapDetails("activity", box.dataset.id);
  });
  mapNodeMeta(box).appendChild(badge);
}

/** 天气图标：按描述里的关键词猜一个，猜不到就用通用的。 */
function weatherIcon(desc) {
  const text = String(desc || "");
  if (/雷/.test(text)) return "⛈";
  if (/雪|冰/.test(text)) return "❄️";
  if (/雨/.test(text)) return "🌧";
  if (/雾|霾/.test(text)) return "🌫";
  if (/阴/.test(text)) return "☁️";
  if (/云/.test(text)) return "⛅";
  if (/晴/.test(text)) return "☀️";
  return "🌤";
}

/** "多久之前"由前端算：她那边是按自然日算的（今天说小时、昨天前天直说）。 */
function weatherAge(at) {
  const stamp = Number(at);
  if (!Number.isFinite(stamp) || stamp <= 0) return "";
  const now = new Date();
  const then = new Date(stamp * 1000);
  const hours = (now.getTime() - then.getTime()) / 3600000;
  if (hours < 1) return "刚刚查的";
  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((startOfDay(now) - startOfDay(then)) / 86400000);
  if (days <= 0) return `${Math.floor(hours)} 小时前查的`;
  if (days === 1) return "昨天查的";
  if (days === 2) return "前天查的";
  return `${days} 天前查的`;
}

/** 地图页顶部的天气条：数据来自 /config 的 weather 字段。 */
function renderWeatherBanner() {
  const box = $("map-weather");
  if (!box) return;
  const weather = (ui.config && ui.config.weather) || {};
  const text = String(weather.text || "").trim();
  const main = $("map-weather-main");
  const age = $("map-weather-age");
  if (!text) {
    box.classList.remove("hidden");
    $("map-weather-icon").textContent = "🌤";
    main.textContent = "还没有天气记录";
    main.className = "weather-main muted";
    age.textContent = "";
    box.setAttribute("title", "她（或群友）在聊天里查一次天气，这里就会记下来");
    return;
  }
  box.classList.remove("hidden");
  const sourceLabel = weather.source === "tool"
    ? "她在聊天里查到的"
    : weather.source === "manual"
      ? "手动刷新"
      : "";
  box.setAttribute("title", sourceLabel ? `${text}（${sourceLabel}）` : text);
  $("map-weather-icon").textContent = weatherIcon(weather.desc);
  main.className = "weather-main";
  // 主行只放「城市 · 天气 · 温度」；原文整段进 title，别糊在横幅上
  const headParts = [weather.city, weather.desc, weather.temp].filter(Boolean);
  const head = headParts.join(" · ");
  main.textContent = head || text;
  age.innerHTML = "";
  if (head) {
    // 湿度 / 风力 / 预报各自一小块：比一长串原文好扫
    const chips = [weather.humidity, weather.wind, weather.forecast].filter(Boolean);
    for (const chip of chips) {
      age.appendChild(el("span", "weather-chip", chip));
    }
    if (!chips.length && text !== head) {
      age.appendChild(el("span", "weather-line", text));
    }
    if (chips.length) age.appendChild(el("span", "", " · "));
  }
  age.appendChild(el("span", "", weatherAge(weather.at)));
  if (sourceLabel) {
    age.appendChild(el("span", "", " · "));
    age.appendChild(el("span", "", sourceLabel));
  }
}

async function refreshWeatherNow() {
  const button = $("map-weather-refresh");
  if (!button) return;
  button.disabled = true;
  button.textContent = "查询中…";
  try {
    // 天气是全局的（后端不要求 session），但顺手把当前选中的会话带上，便于排查
    const session =
      ($("map-session") && $("map-session").value) ||
      ($("status-session") && $("status-session").value) ||
      "";
    const data = await apiPost("state/action", {
      action: "refresh_weather",
      ...(session ? { session } : {}),
    });
    if (data && data.weather) {
      ui.config.weather = data.weather;
    }
    renderWeatherBanner();
    // 插件页在 sandbox iframe 里，window.alert 会被拦掉；统一用页面内的 toast
    if (data && data.note) {
      toast(data.note);
    } else {
      toast("天气已更新");
    }
  } catch (error) {
    toast(`查天气失败：${error.message || error}`);
  } finally {
    button.disabled = false;
    button.textContent = "刷新";
  }
}

/** 世界地图：只画区域节点和区域之间的连线。 */
/**
 * 把连线标签顺着线的方向摆到线的上侧。
 * 朝左的线会把文字翻正，避免倒着读。
 */
function placeEdgeLabel(label, x1, y1, x2, y2, offset = 9) {
  const point = edgeAnchorPoint(x1, y1, x2, y2, offset);
  label.setAttribute("x", point.x);
  label.setAttribute("y", point.y);
  label.setAttribute("text-anchor", "middle");
  label.setAttribute("dominant-baseline", "middle");
  label.setAttribute(
    "transform",
    `rotate(${point.angle.toFixed(1)} ${point.x.toFixed(1)} ${point.y.toFixed(1)})`,
  );
  return point;
}

function renderWorldMap() {
  const container = $("canvas-nodes");
  const svg = $("canvas-edges");
  const labels = $("canvas-labels");
  const world = $("canvas-world");
  container.innerHTML = "";
  svg.innerHTML = "";
  if (labels) labels.innerHTML = "";

  const focusSession = $("map-session") ? $("map-session").value : "";
  const showAll = $("map-show-all") ? $("map-show-all").checked : false;
  const positions = (ui.overview || []).filter(
    (item) => item.node_id && (showAll || mapScopeMatches(item, focusSession)),
  );
  const zoneOfSession = (item) => {
    const node = nodes().find((row) => row.id === item.node_id);
    return node ? zoneOfNode(node) : "";
  };

  const canvas = $("canvas");
  const maxX = zones().reduce((acc, zone) => Math.max(acc, num(zone.x)), 0);
  const maxY = zones().reduce((acc, zone) => Math.max(acc, num(zone.y)), 0);
  // 尺寸给"里面的内容层"，不给画布本身：
  // 给画布设 min-width 会让它撑破栅格列、盖住右侧属性面板（节点拉远时必现）。
  const mapWidth = Math.max(760, maxX + MAP_NODE_W + 160);
  const mapHeight = Math.max(520, maxY + MAP_NODE_H + 140);
  container.style.width = `${mapWidth}px`;
  container.style.height = `${mapHeight}px`;
  if (world) {
    world.style.width = `${mapWidth}px`;
    world.style.height = `${mapHeight}px`;
  }
  svg.setAttribute("width", String(mapWidth));
  svg.setAttribute("height", String(mapHeight));
  if (labels) {
    labels.setAttribute("width", String(mapWidth));
    labels.setAttribute("height", String(mapHeight));
  }

  const byId = {};
  zones().forEach((zone) => {
    byId[zone.id] = zone;
  });
  const nodeById = {};
  nodes().forEach((node) => {
    nodeById[node.id] = node;
  });

  const seen = {};
  const labelLayer = labels || svg;
  const labelMode = ui.mapLabelMode || "smart";
  const occupied = [];
  const tickRects = [];
  const nodeRects = zones().map((zone) => ({
    x: num(zone.x),
    y: num(zone.y),
    w: MAP_NODE_W,
    h: MAP_NODE_H,
  }));
  zoneEdges().forEach((edge) => {
    const from = byId[edge.from_zone];
    const to = byId[edge.to_zone];
    if (!from || !to) return;
    const key = [edge.from_zone, edge.to_zone].sort().join("|");
    const index = seen[key] || 0;
    seen[key] = index + 1;
    const fromPoint = mapCenter(from);
    const toPoint = mapCenter(to);
    const x1 = fromPoint.x;
    const y1 = fromPoint.y;
    const x2 = toPoint.x;
    const y2 = toPoint.y;
    // 路线用直线表达拓扑；看点放在"连了多少种路"，不靠弯曲制造复杂度。
    const d = `M ${x1} ${y1} L ${x2} ${y2}`;
    const edgeKey = `${key}#${index}`;
    const above = index % 2 === 0;

    // 透明加粗命中线：线只有 2px，鼠标很难点中，单独给一条 14px 的命中路径
    const hit = document.createElementNS(MAP_NS, "path");
    hit.setAttribute("d", d);
    hit.setAttribute("class", "edge-hit");
    hit.dataset.from = edge.from_zone;
    hit.dataset.to = edge.to_zone;
    hit.dataset.key = edgeKey;
    svg.appendChild(hit);

    const path = document.createElementNS(MAP_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", `edge-path${edge.bidirectional === false ? " oneway" : ""}`);
    path.setAttribute("stroke", mixColors(from.color, to.color));
    path.dataset.from = edge.from_zone;
    path.dataset.to = edge.to_zone;
    path.dataset.key = edgeKey;
    svg.appendChild(path);
    const title = document.createElementNS(MAP_NS, "title");
    title.textContent =
      `${nodeLabel(edge.from_node)} ⟷ ${nodeLabel(edge.to_node)}（${num(edge.ticks, 1)} tick）`;
    path.appendChild(title);

    const fromText = nodeLabel(edge.from_node);
    const toText = nodeLabel(edge.to_node);
    const point = edgeAnchorPoint(x1, y1, x2, y2, 0);
    const rect = labelRect(point, fromText, toText, above);
    const pairFits = labelMode === "all"
      || (labelMode !== "ticks"
        && !nodeRects.some((box) => rectsOverlap(rect, box, 4))
        && !occupied.some((box) => rectsOverlap(rect, box, 8)));
    if (pairFits) occupied.push(rect);

    const pair = document.createElementNS(MAP_NS, "text");
    pair.setAttribute("class", "edge-ticks edge-pair");
    pair.dataset.role = "pair";
    pair.dataset.edgeKey = edgeKey;
    pair.dataset.from = edge.from_zone;
    pair.dataset.to = edge.to_zone;
    pair.dataset.pairVisible = pairFits ? "1" : "0";
    placeEdgeLabel(pair, x1, y1, x2, y2, 0);
    const fromNode = nodeById[edge.from_node];
    const toNode = nodeById[edge.to_node];
    const fromColor = (fromNode && fromNode.color) || from.color || "";
    const toColor = (toNode && toNode.color) || to.color || "";
    const lineOffset = above ? "-9" : "9";
    // 一行「入口 ⟷ 入口」：三段各自上色，所以要自己算好每一段的起点
    // （每个 tspan 都带 x 的话，text-anchor 会各自居中，三段就叠在一起了）。
    const fromWidth = textPixelWidth(fromText);
    const arrowWidth = textPixelWidth(" ⟷ ");
    const totalWidth = fromWidth + arrowWidth + textPixelWidth(toText);
    let cursor = point.x - totalWidth / 2;
    const spells = [
      { text: fromText, fill: fromColor, width: fromWidth, dy: lineOffset },
      { text: " ⟷ ", fill: "", width: arrowWidth, dy: "0" },
      { text: toText, fill: toColor, width: textPixelWidth(toText), dy: "0" },
    ];
    spells.forEach((spell) => {
      const span = document.createElementNS(MAP_NS, "tspan");
      span.setAttribute("x", cursor);
      span.setAttribute("dy", spell.dy);
      if (spell.fill) span.setAttribute("fill", spell.fill);
      span.textContent = spell.text;
      pair.appendChild(span);
      cursor += spell.width;
    });
    pair.setAttribute("text-anchor", "start");
    labelLayer.appendChild(pair);

    const tickPoint = edgeAnchorPoint(x1, y1, x2, y2, above ? 10 : -10);
    const tickText = `${num(edge.ticks, 1)}t`;
    const tickW = textPixelWidth(tickText, 9) + 12;
    const tickRect = {
      x: tickPoint.x - tickW / 2,
      y: tickPoint.y - 8,
      w: tickW,
      h: 16,
    };
    const tickFits = labelMode === "ticks"
      || (!pairFits
        && !occupied.some((box) => rectsOverlap(tickRect, box, 4))
        && !tickRects.some((box) => rectsOverlap(tickRect, box, 4)));
    if (tickFits) tickRects.push(tickRect);
    const tick = makeTickChip(
      tickPoint,
      tickText,
      edgeKey,
      edge.from_zone,
      edge.to_zone,
      pairFits,
    );
    if (!tickFits) tick.classList.add("hidden-label");
    labelLayer.appendChild(tick);

    const hoverOn = () => {
      ui.mapHoverEdge = edgeKey;
      ui.mapHoverFrom = edge.from_zone;
      ui.mapHoverTo = edge.to_zone;
      applyMapFocus();
    };
    const hoverOff = () => {
      if (ui.mapHoverEdge === edgeKey) {
        ui.mapHoverEdge = "";
        ui.mapHoverFrom = "";
        ui.mapHoverTo = "";
      }
      applyMapFocus();
    };
    hit.addEventListener("mouseenter", hoverOn);
    hit.addEventListener("mouseleave", hoverOff);
  });

  zones().forEach((zone) => {
    const box = el("div", "node");
    if (zone.id === ui.selectedZone) box.classList.add("selected");
    const inside = nodesInZone(zone.id);
    const markers = positions.filter((item) => zoneOfSession(item) === zone.id);
    if (markers.length) {
      box.classList.add("here");
      const focused = markers.some((item) => mapScopeMatches(item, focusSession));
      const label = focused
        ? markers.length > 1
          ? `她在这里 · ${markers.length} 个会话`
          : "她在这里"
        : `${markers.length} 个会话`;
      if (!focused) box.classList.add("other");
      const badge = el("div", "node-here", label);
      badge.setAttribute(
        "title",
        markers
          .map(
            (item) =>
              `${sessionShortName(item.session_id)}：${nodeLabel(item.node_id)}`,
          )
          .join("\n"),
      );
      box.appendChild(badge);
    }
    box.style.left = `${num(zone.x)}px`;
    box.style.top = `${num(zone.y)}px`;
    box.style.setProperty("--node-color", zone.color || "#7FB2E5");
    box.dataset.id = zone.id;
    box.dataset.kind = "zone";
    const head = el("div", "node-head");
    head.appendChild(el("span", "node-icon", displayIcon(zone.icon)));
    head.appendChild(el("div", "node-name", zone.name || zone.id));
    head.title = zone.name || zone.id;
    box.appendChild(head);
    box.appendChild(el("div", "node-id", zone.id));
    if (!markers.length) mapNodeMeta(box).appendChild(el("div", "node-count", `${inside.length} 个地点`));
    appendMapActivity(box, markers, focusSession);
    box.addEventListener("mousedown", (event) => startDrag(event, zone));
    // 单击只切选中态（重建 DOM 会让双击永远打不到同一个元素）
    box.addEventListener("click", () => selectZone(zone.id));
    box.addEventListener("dblclick", (event) => {
      event.preventDefault();
      enterZone(zone.id);
    });
    box.addEventListener("mouseenter", () => {
      ui.mapHoverNode = zone.id;
      applyMapFocus();
    });
    box.addEventListener("mouseleave", () => {
      if (ui.mapHoverNode === zone.id) ui.mapHoverNode = "";
      applyMapFocus();
    });
    container.appendChild(box);
  });

  if (!ui.mapViewReady) fitMapToCanvas({ silent: true });
  else applyMapView();
  applyMapFocus();
}

/** 选中一个区域：只更新高亮和右侧表单，不重画地图。 */
function selectZone(zoneId) {
  ui.selectedZone = zoneId;
  document.querySelectorAll("#canvas-nodes .node[data-kind='zone']").forEach((item) => {
    item.classList.toggle("selected", item.dataset.id === zoneId);
  });
  renderNodeForm();
}

/** 选中一个地点（区域地图里用）。 */
function selectNode(nodeId) {
  ui.selectedNode = nodeId;
  document.querySelectorAll("#canvas-nodes .node[data-kind='node']").forEach((item) => {
    item.classList.toggle("selected", item.dataset.id === nodeId);
  });
  renderNodeForm();
}

/** 区域地图：只画这个区域里的地点、区域内的连线，以及通往其他区域的「出口」。 */
function renderZoneMap() {
  const container = $("canvas-nodes");
  const svg = $("canvas-edges");
  const labels = $("canvas-labels");
  const world = $("canvas-world");
  container.innerHTML = "";
  svg.innerHTML = "";
  if (labels) labels.innerHTML = "";
  const zoneId = ui.selectedZone;
  const inside = nodesInZone(zoneId);
  const insideIds = new Set(inside.map((node) => node.id));

  const focusSession = $("map-session") ? $("map-session").value : "";
  const showAll = $("map-show-all") ? $("map-show-all").checked : false;
  const positions = (ui.overview || []).filter(
    (item) =>
      insideIds.has(item.node_id) && (showAll || mapScopeMatches(item, focusSession)),
  );
  const hereMarkers = (nodeId) => positions.filter((item) => item.node_id === nodeId);

  const canvas = $("canvas");
  const maxX = inside.reduce((acc, node) => Math.max(acc, num(node.x)), 0);
  const maxY = inside.reduce((acc, node) => Math.max(acc, num(node.y)), 0);
  const mapWidth = Math.max(760, maxX + MAP_NODE_W + 180);
  const mapHeight = Math.max(520, maxY + MAP_NODE_H + 160);
  container.style.width = `${mapWidth}px`;
  container.style.height = `${mapHeight}px`;
  if (world) {
    world.style.width = `${mapWidth}px`;
    world.style.height = `${mapHeight}px`;
  }
  svg.setAttribute("width", String(mapWidth));
  svg.setAttribute("height", String(mapHeight));
  if (labels) {
    labels.setAttribute("width", String(mapWidth));
    labels.setAttribute("height", String(mapHeight));
  }

  const byId = {};
  inside.forEach((node) => {
    byId[node.id] = node;
  });

  const labelLayer = labels || svg;
  edges().forEach((edge, index) => {
    const from = byId[edge.from];
    const to = byId[edge.to];
    if (!from || !to) return;
    const fromPoint = mapCenter(from);
    const toPoint = mapCenter(to);
    const x1 = fromPoint.x;
    const y1 = fromPoint.y;
    const x2 = toPoint.x;
    const y2 = toPoint.y;
    // 房间路线同样保持直线，路网是否丰富由拓扑决定。
    const d = `M ${x1} ${y1} L ${x2} ${y2}`;
    const edgeKey = `${edge.id || `${edge.from}-${edge.to}`}#${index}`;
    const hit = document.createElementNS(MAP_NS, "path");
    hit.setAttribute("d", d);
    hit.setAttribute("class", "edge-hit");
    hit.dataset.from = edge.from;
    hit.dataset.to = edge.to;
    hit.dataset.key = edgeKey;
    svg.appendChild(hit);
    const path = document.createElementNS(MAP_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", `edge-path${edge.bidirectional === false ? " oneway" : ""}`);
    path.setAttribute("stroke", mixColors(from.color, to.color));
    path.dataset.from = edge.from;
    path.dataset.to = edge.to;
    path.dataset.key = edgeKey;
    svg.appendChild(path);
    const title = document.createElementNS(MAP_NS, "title");
    title.textContent =
      `${nodeLabel(edge.from)} ⟷ ${nodeLabel(edge.to)}（${num(edge.ticks, 1)} tick）`;
    path.appendChild(title);
    const point = edgeAnchorPoint(x1, y1, x2, y2, 10);
    labelLayer.appendChild(
      makeTickChip(point, `${num(edge.ticks, 1)}t`, edgeKey, edge.from, edge.to, false),
    );
    const hoverOn = () => {
      ui.mapHoverEdge = edgeKey;
      ui.mapHoverFrom = edge.from;
      ui.mapHoverTo = edge.to;
      applyMapFocus();
    };
    const hoverOff = () => {
      if (ui.mapHoverEdge === edgeKey) {
        ui.mapHoverEdge = "";
        ui.mapHoverFrom = "";
        ui.mapHoverTo = "";
      }
      applyMapFocus();
    };
    hit.addEventListener("mouseenter", hoverOn);
    hit.addEventListener("mouseleave", hoverOff);
  });

  inside.forEach((node) => {
    const box = el("div", "node");
    if (node.id === ui.selectedNode) box.classList.add("selected");
    const markers = hereMarkers(node.id);
    if (markers.length) {
      box.classList.add("here");
      const focused = markers.some((item) => mapScopeMatches(item, focusSession));
      let label = "";
      if (focused) {
        label = markers.length > 1 ? `她在这里（共 ${markers.length} 个会话）` : "她在这里";
      } else if (markers.length === 1) {
        label = sessionShortName(markers[0].session_id);
        box.classList.add("other");
      } else {
        label = `${markers.length} 个会话在这里`;
        box.classList.add("other");
      }
      const badge = el("div", "node-here", label);
      badge.setAttribute(
        "title",
        markers.map((item) => sessionShortName(item.session_id)).join("\n"),
      );
      box.appendChild(badge);
    }
    box.style.left = `${num(node.x)}px`;
    box.style.top = `${num(node.y)}px`;
    box.style.setProperty("--node-color", node.color || "#8B7DD8");
    box.dataset.id = node.id;
    box.dataset.kind = "node";
    const head = el("div", "node-head");
    head.appendChild(el("span", "node-icon", displayIcon(node.icon)));
    head.appendChild(el("div", "node-name", node.name || node.id));
    head.title = node.name || node.id;
    box.appendChild(head);
    const identifier = el("div", "node-id-row");
    identifier.appendChild(el("div", "node-id", node.id));
    box.appendChild(identifier);
    appendMapActivity(box, markers, focusSession);
    const exits = mapNodeExits(node.id, zoneId);
    if (exits.length) {
      const button = el("button", "portal-chip", `↗ ${exits.length}`);
      button.type = "button";
      button.title = `跨区通道（${exits.length} 条），点击查看对面地点与耗时`;
      button.setAttribute("aria-label", `${node.name || node.id}的跨区通道，${exits.length} 条`);
      button.setAttribute("aria-haspopup", "dialog");
      stopMapButtonGestures(button);
      button.addEventListener("click", event => {
        event.stopPropagation();
        openMapDetails("exits", node.id, "zone");
      });
      identifier.appendChild(button);
    }
    box.addEventListener("mousedown", (event) => startDrag(event, node));
    box.addEventListener("click", () => selectNode(node.id));
    box.addEventListener("mouseenter", () => {
      ui.mapHoverNode = node.id;
      applyMapFocus();
    });
    box.addEventListener("mouseleave", () => {
      if (ui.mapHoverNode === node.id) ui.mapHoverNode = "";
      applyMapFocus();
    });
    container.appendChild(box);
  });

  if (!ui.mapViewReady) fitMapToCanvas({ silent: true });
  else applyMapView();
  applyMapFocus();
}

function enterZone(zoneId) {
  ui.mapLevel = "zone";
  ui.selectedZone = zoneId;
  ui.selectedNode = nodesInZone(zoneId)[0] ? nodesInZone(zoneId)[0].id : "";
  ui.mapViewReady = false;
  ui.mapHoverNode = "";
  ui.mapHoverEdge = "";
  renderMap();
  renderNodeForm();
}

function backToWorldMap() {
  ui.mapLevel = "world";
  ui.mapViewReady = false;
  ui.mapHoverNode = "";
  ui.mapHoverEdge = "";
  renderMap();
  renderNodeForm();
}

function openMapRoutes() {
  const places = nodes();
  if (!places.length) return toast("先在地图里添加地点。");
  const names = new Map(places.map(node => [node.id, node.name || node.id]));
  const choices = places.map(node => ({value: node.id, label: node.name || node.id}));
  openFormDialog({
    title: "路线检查", hint: "检查当前草稿，无需先保存。按路线耗时选路，考虑单向通道与跨区门户，不调用模型。",
    confirmText: "计算与检查", values: {start: places.find(node => node.id === "bedroom")?.id || places[0].id, target: places.at(-1).id},
    fields: [{key: "start", label: "从哪里出发", type: "select", options: choices}, {key: "target", label: "想去哪里", type: "select", options: choices}],
    onSubmit: async (values) => {
      const map = Object.fromEntries(["nodes", "edges", "zones", "zone_edges"].map(key => [key, ui.config.world[key] || []]));
      const result = await apiPost("map/inspect", {map, start: values.start, target: values.target});
      const body = $("dialog-body");
      body.querySelector(".map-route-result")?.remove();
      const panel = el("section", "map-route-result");
      const listNames = ids => ids.map(id => names.get(id) || id).join("、");
      panel.appendChild(el("h3", "", result.path ? "推荐路线" : "暂时走不到"));
      panel.appendChild(el("p", "", result.path ? result.path.map(id => names.get(id) || id).join(" → ") : "请检查区内连线、跨区门户与路线方向。"));
      if (result.path) panel.appendChild(el("p", "muted", `耗时 ${result.ticks} 拍，约 ${Math.round(result.ticks * Number(result.tick_seconds || 60) / 60)} 分钟（按当前时钟速度）`));
      panel.appendChild(el("p", "", `从此起点可达 ${result.reachable.length} / ${places.length} 个地点`));
      if (result.unreachable.length) panel.appendChild(el("p", "warn", `走不到：${listNames(result.unreachable)}`));
      if (result.no_return.length) panel.appendChild(el("p", "warn", `可以去，但无法沿地图返回起点：${listNames(result.no_return)}`));
      if (result.warnings?.length) panel.appendChild(el("p", "muted", result.warnings.join("；")));
      body.appendChild(panel);
      panel.scrollIntoView({block: "nearest"});
      return false;
    },
  });
}

function updateMapToolbar() {
  const world = ui.mapLevel === "world";
  const zone = zones().find((item) => item.id === ui.selectedZone);
  $("toolbar-world").classList.toggle("hidden", !world);
  $("toolbar-zone").classList.toggle("hidden", world);
  $("map-back").classList.toggle("hidden", world);
  $("map-crumbs").textContent = world
    ? "世界地图"
    : `世界地图 / ${zone ? zone.name || zone.id : ""}`;
  $("map-crumbs-note").textContent = world
    ? "世界地图上是各个区域；点区域进去看它里面的地点。"
    : "区域地图：只显示这个区域里的地点，左上角可以返回世界地图。";
  document.querySelectorAll("#tab-map [data-label-mode]").forEach((button) => {
    button.classList.toggle("on", button.dataset.labelMode === (ui.mapLabelMode || "smart"));
  });
  $("node-title").textContent = world ? "区域属性" : "地点属性";
}

function startDrag(event, node) {
  event.stopPropagation();
  const startX = event.clientX;
  const startY = event.clientY;
  const originX = num(node.x);
  const originY = num(node.y);
  const scale = (ui.mapView && ui.mapView.scale) || 1;
  const kind = node.zone_id !== undefined || node.is_home !== undefined ? "zone" : "node";
  let moved = false;
  // 画布是缩放过的：屏幕上的位移要除以缩放，才能得到内容坐标系里的位移。
  ui.mapHoverNode = node.id;

  // 拖动时每帧只重画一次地图：mousemove 触发频率远高于屏幕刷新，
  // 每次都重建整棵 SVG / 节点 DOM 会明显卡顿。
  let pendingFrame = false;
  const scheduleMapRender = () => {
    if (pendingFrame) return;
    pendingFrame = true;
    window.requestAnimationFrame(() => {
      pendingFrame = false;
      renderMap();
    });
  };

  function onMove(moveEvent) {
    const dx = (moveEvent.clientX - startX) / scale;
    const dy = (moveEvent.clientY - startY) / scale;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) {
      moved = true;
      ui.mapViewAuto = false;
      event.preventDefault();
      document.body.classList.add("dragging-map-node");
      if (kind === "node") ui.selectedNode = node.id;
    }
    node.x = Math.max(0, Math.round(originX + dx));
    node.y = Math.max(0, Math.round(originY + dy));
    scheduleMapRender();
  }

  function onUp() {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    document.body.classList.remove("dragging-map-node");
    if (ui.mapHoverNode === node.id) ui.mapHoverNode = "";
    // 没真正拖动就别重建 DOM：单击 / 双击必须打在同一个节点上。
    if (!moved) {
      applyMapFocus();
      return;
    }
    applyMapFocus();
    // 拖动过程中不重画属性面板；松手时再同步一次坐标输入框
    renderMap();
    renderNodeForm();
  }

  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

/* ================================================================== */
/* 节点表单                                                            */
/* ================================================================== */

/* ---------------- 区域属性（世界地图那一层） ---------------- */

function renderZoneForm(form) {
  const zone = zones().find((item) => item.id === ui.selectedZone);
  $("node-title").textContent = zone ? `区域属性：${zone.name || zone.id}` : "区域属性";
  if (!zone) {
    form.appendChild(
      el("p", "muted", "世界地图上是各个区域。点一个区域进行编辑，或点「新增区域」。"),
    );
    return;
  }
  const inside = nodesInZone(zone.id);
  form.appendChild(
    inputField("区域 ID", zone.id || "", (value) => renameZone(zone.id, value), {
      hint: "内部标识，房间靠它归属区域；改名会自动同步房间里记的归属。",
    }),
  );
  form.appendChild(
    inputField("名称", zone.name || "", (value) => (zone.name = value), {
      hint: "世界地图上显示的名字，也会出现在提示词里。",
    }),
  );
  form.appendChild(
    textareaField("区域说明", zone.note || "", (value) => (zone.note = value), {
      hint: "一句话描述这个区域（例如「外面人来人往，容易遇到新鲜事」），会写进提示词。",
      rows: 2,
    }),
  );
  form.appendChild(
    inputField("颜色", zone.color || "#7FB2E5", (value) => (zone.color = value), {
      hint: "只影响世界地图上的显示。",
      type: "color",
    }),
  );
  form.appendChild(
    inputField("图标", zone.icon || "", (value) => (zone.icon = value), {
      hint: "可选，写个 emoji 也行。",
    }),
  );
  form.appendChild(
    checkboxField(
      "这是她的家",
      zone.is_home === true,
      (value) => {
        // 只能有一个家：勾了这个，别的区域自动取消
        zones().forEach((item) => {
          item.is_home = item.id === zone.id ? Boolean(value) : false;
        });
        renderNodeForm();
        renderZoneList();
      },
      {
        hint: "久待会想出去走走；一个区域就够，不勾就按卧室所在区域算。",
      },
    ),
  );
  const position = el("div", "row-item");
  position.appendChild(
    inputField("世界地图 X", num(zone.x), (value) => {
      zone.x = num(value);
      renderMap();
    }),
  );
  position.appendChild(
    inputField("世界地图 Y", num(zone.y), (value) => {
      zone.y = num(value);
      renderMap();
    }),
  );
  form.appendChild(position);

  form.appendChild(portalEditor(zone));

  form.appendChild(zoneGeneratorBox(zone));

  form.appendChild(el("div", "section-title", `区域内的地点（${inside.length}）`));
  const list = el("div", "rows");
  inside.forEach((node) => {
    const line = el("div", "row-item");
    line.appendChild(el("span", "grow", `${node.name || node.id}（${node.id}）`));
    const go = el("button", "small ghost", "查看");
    go.type = "button";
    go.addEventListener("click", () => {
      ui.selectedNode = node.id;
      enterZone(zone.id);
      ui.selectedNode = node.id;
      renderMap();
      renderNodeForm();
    });
    line.appendChild(go);
    list.appendChild(line);
  });
  if (!inside.length) {
    list.appendChild(el("p", "muted", "这个区域还没有地点，点「新增节点」加一个。"));
  }
  form.appendChild(list);
}

/** 用大模型给这个区域批量生成动作 / 地点。 */
function zoneGeneratorBox(zone) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "用大模型生成地点"));
  title.appendChild(
    tipBox(
      "按这个区域的样子生成新地点，自动摆位并接上路线。结果先列在弹窗，" +
        "勾选后才写进配置；动作另到各地点里生成。",
    ),
  );
  wrapper.appendChild(title);

  const row2 = el("div", "row-item");
  const countInput = document.createElement("input");
  countInput.type = "number";
  countInput.min = "1";
  countInput.max = "5";
  countInput.value = "3";
  countInput.className = "w-sm";
  countInput.title = "一次生成几个地点（最多 8 个）";
  const runNodes = el("button", "ghost", "生成地点");
  runNodes.type = "button";
  runNodes.addEventListener("click", () =>
    generateZoneNodes(zone.id, countInput.value, runNodes, extraPrompt.value),
  );
  row2.appendChild(el("span", "muted", "一次生成"));
  row2.appendChild(countInput);
  row2.appendChild(el("span", "muted", "个地点"));
  row2.appendChild(runNodes);
  wrapper.appendChild(row2);

  // 批量给这个区域里的每个地点生成动作（每个地点各生成几个）
  const row3 = el("div", "row-item");
  const actionCount = document.createElement("input");
  actionCount.type = "number";
  actionCount.min = "1";
  actionCount.max = "5";
  actionCount.value = "3";
  actionCount.className = "w-sm";
  actionCount.title = "每个地点各生成几个动作（最多 5 个）";
  const runActions = el("button", "ghost", "生成动作");
  runActions.type = "button";
  runActions.title = "给这个区域里的每个地点分别生成几个动作，弹窗里勾选后才写进配置";
  runActions.addEventListener("click", () =>
    generateZoneActions(zone.id, actionCount.value, runActions, extraPrompt.value),
  );
  row3.appendChild(el("span", "muted", "每个地点生成"));
  row3.appendChild(actionCount);
  row3.appendChild(el("span", "muted", "个动作"));
  row3.appendChild(runActions);
  const rebuild = el("button", "ghost", "重做区域动作…"); rebuild.type = "button";
  row3.style.flexWrap = "wrap";
  rebuild.onclick = () => rebuildLocationActions({zone: zone.id}); row3.append(rebuild);
  wrapper.appendChild(row3);
  const extraPrompt = generationExtraField(wrapper);

  // 一次配齐：地点 + 地点专属动作 + 额外提示词（可选替换现有地点）
  const row4 = el("div", "row-item");
  const regenerate = el("button", "ghost", "重做这个区域…");
  regenerate.type = "button";
  regenerate.title = "重新起草这个区域的地点，可顺带生成地点专属动作、可选替换现有地点";
  regenerate.addEventListener("click", () => regenerateZoneDialog(zone));
  row4.appendChild(regenerate);
  row4.appendChild(
    el("span", "muted", "地点数、每个地点的动作数、额外提示词一次填完；替换是可选的"),
  );
  wrapper.appendChild(row4);
  return wrapper;
}

/** 「重做这个区域」：地点 + 可选的地点专属动作，一次草稿、一次确认。 */
function regenerateZoneDialog(zone) {
  const inside = nodesInZone(zone.id);
  askGenerateCount({
    title: `重做区域：${zone.name || zone.id}`,
    hint: `给这个区域重新起草一批地点。现在这个区域有 ${inside.length} 个地点；`
      + "选「替换」的话，确认时会把它们连边一起清掉，只绑定这些旧地点的专属动作也会删除；"
      + "全局动作和仍绑定区域外地点的共享动作会保留。",
    defaultValue: Math.max(1, Math.min(6, inside.length || 3)),
    min: 1,
    max: 8,
    second: {
      label: "每个地点生成几个动作（0 = 不生成）",
      defaultValue: 0,
      min: 0,
      max: 6,
    },
    choice: {
      label: "怎么处理现有的地点",
      defaultValue: "append",
      options: [
        { value: "append", text: "追加：老的留着，新的加进来" },
        { value: "replace", text: "替换：清掉现有地点，并删除只绑定旧地点的专属动作" },
      ],
    },
    extra: {
      label: "额外提示词（可选）",
      placeholder: "例如：多一点安静、适合发呆的角落",
    },
    onRun: async (count, actionsPerNode, extraPrompt, choiceValue) => {
      const result = await apiPost("generate/zone", {
        zone: zone.id,
        count,
        actions_per_node: actionsPerNode || 0,
        extra_prompt: extraPrompt,
        replace: choiceValue === "replace",
      });
      const drafts = result.nodes || [];
      if (!drafts.length) {
        throw new Error((result.problems || []).join("；") || "没有生成出可用的地点，请重试");
      }
      return () => openZoneRegenerateDialog(zone, result);
    },
  });
}

function openZoneRegenerateDialog(zone, result) {
  const drafts = result.nodes || [];
  const draftActions = result.actions || [];
  const removeNodes = result.remove_nodes || [];
  const draftZoneEdges = result.zone_edges || [];
  const problems = result.problems || [];
  openCustomDialog({
    title: `重做「${zone.name || zone.id}」：${drafts.length} 个新地点`,
    hint: removeNodes.length
      ? `确认后会清掉这个区域现有的 ${removeNodes.length} 个地点和连边，`
        + "删除只绑定这些地点的专属动作，再写入这 "
        + `${drafts.length} 个新地点并自动接回相邻区域；全局及共享动作保留。`
      : "确认后把这批新地点加进这个区域，原有的地点留着。",
    confirmText: "写入这个区域",
    build: (body) => {
      const summary = generationSummaryBox(result.generation);
      if (summary) body.appendChild(summary);
      buildNodeDraftList(body, drafts);
      if (draftActions.length) {
        body.appendChild(
          el("p", "muted", `随地点一起生成了 ${draftActions.length} 个地点专属动作，确认时一并加入动作库。`),
        );
      }
      if (problems.length) {
        body.appendChild(el("p", "muted", "生成提醒：" + problems.join("；")));
      }
    },
    onSubmit: async () => {
      const picked = drafts.filter((item) => item._pick !== false);
      if (!picked.length) {
        toast("至少要留一个地点");
        return false;
      }
      return commitZoneRegenerate(
        zone, picked, result.edges || [], draftActions, removeNodes, draftZoneEdges,
      );
    },
  });
}

/** 把「重做这个区域」的结果写进配置：清旧地点 → 写新地点 → 接边 → 并入动作。 */
async function commitZoneRegenerate(
  zone,
  picked,
  newEdges,
  draftActions,
  removeNodes,
  draftZoneEdges,
) {
  const removed = new Set(removeNodes || []);
  // 1) 清掉旧地点：先摘节点，再把挂在它们身上的边一起扔掉
  ui.config.world.nodes = nodes().filter((node) => !removed.has(node.id));
  ui.config.world.edges = edges().filter(
    (edge) => !removed.has(edge.from) && !removed.has(edge.to),
  );
  ui.config.world.zone_edges = zoneEdges().filter(
    (edge) => !removed.has(edge.from_node) && !removed.has(edge.to_node),
  );
  // 旧地点已经不存在了：只绑定这些地点的专属动作一并清掉；如果还绑着
  // 区域外的地点，则保留成仍然可触发的共享动作。
  const retainedNodeIds = new Set(nodes().map((node) => node.id));
  const removedActions = pruneNodeScopedActions(retainedNodeIds);
  // 2) 写进新地点（id 撞了就往后排）
  const usedNodes = new Set(nodes().map((item) => item.id));
  const idMap = {};
  picked.forEach((draft) => {
    const payload = { ...draft };
    delete payload._pick;
    if (usedNodes.has(payload.id)) {
      const base = payload.id;
      let id = `${base}_2`;
      let index = 3;
      while (usedNodes.has(id)) id = `${base}_${index++}`;
      idMap[base] = id;
      payload.id = id;
    }
    usedNodes.add(payload.id);
    nodes().push(payload);
  });
  const remap = (id) => idMap[id] || id;
  const addedNodeIds = new Set(picked.map((item) => remap(item.id)));
  (newEdges || [])
    .filter((edge) => addedNodeIds.has(remap(edge.from)) && addedNodeIds.has(remap(edge.to)))
    .forEach((edge) =>
      edges().push({
        ...edge,
        from: remap(edge.from),
        to: remap(edge.to),
        id: `${edge.id || "e"}_${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
      }),
    );
  // 新地点接回相邻区域：替换掉旧门户后，如果原跨区路线跟着失效，这里补新的门户路线。
  (draftZoneEdges || [])
    .filter(
      (edge) =>
        usedNodes.has(remap(edge.from_node))
        && usedNodes.has(remap(edge.to_node)),
    )
    .forEach((edge) => {
      const fromNode = remap(edge.from_node);
      const toNode = remap(edge.to_node);
      const pair = [fromNode, toNode].sort().join("|");
      if (
        zoneEdges().some(
          (item) => [item.from_node, item.to_node].sort().join("|") === pair,
        )
      ) {
        return;
      }
      zoneEdges().push({
        ...edge,
        from_node: fromNode,
        to_node: toNode,
        id: `${edge.id || "z"}_${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
      });
    });
  // 3) 随地点生成的动作：只留落点真进去的，并把重命名过的地点 id 映射过去
  const keptActions = (draftActions || [])
    .filter((item) => {
      const owners = (item.allowed_nodes || []).map((id) => remap(id));
      return owners.length > 0 && owners.every((id) => addedNodeIds.has(id));
    })
    .map((item) => ({
      ...item,
      allowed_nodes: (item.allowed_nodes || []).map((id) => remap(id)),
      ...(item.node_id ? { node_id: remap(item.node_id) } : {}),
    }));
  const addedActions = pushActionDrafts(keptActions);
  markDirty();
  renderMap();
  renderNodeForm();
  await saveAll();
  const notes = [`已写入 ${picked.length} 个地点`];
  if (removed.size) notes.push(`清掉 ${removed.size} 个旧地点`);
  if ((draftZoneEdges || []).length) notes.push(`接回 ${draftZoneEdges.length} 条跨区路线`);
  if (addedActions.length) notes.push(`顺带加入 ${addedActions.length} 个动作`);
  if (removedActions) notes.push(`${removedActions} 个绑定旧地点的专属动作已一并清掉`);
  toast(notes.join("；"));
  return true;
}

/** 地点自己的生成入口：按这个地点的样子生成几个动作。 */
function nodeGeneratorBox(node) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "用大模型生成动作"));
  title.appendChild(
    tipBox(
      "按这个地点（及其区域）的样子生成动作，结果先列在弹窗里，" +
        "改好名字、勾选后才写进配置。模型用「内容生成模型」。",
    ),
  );
  wrapper.appendChild(title);
  const row = el("div", "row-item");
  const countInput = document.createElement("input");
  countInput.type = "number";
  countInput.min = "1";
  countInput.max = "5";
  countInput.value = "3";
  countInput.className = "w-sm";
  countInput.title = "生成几个动作（最多 5 个）";
  const run = el("button", "ghost", "生成动作");
  run.type = "button";
  run.addEventListener("click", () =>
    generateNodeActions(node.id, countInput.value, run, extraPrompt.value),
  );
  row.appendChild(el("span", "muted", "生成"));
  row.appendChild(countInput);
  row.appendChild(el("span", "muted", "个动作"));
  row.appendChild(run);
  const rebuild = el("button", "ghost", "重做地点动作…"); rebuild.type = "button";
  row.style.flexWrap = "wrap";
  rebuild.onclick = () => rebuildLocationActions({node: node.id}); row.append(rebuild);
  wrapper.appendChild(row);
  const extraPrompt = generationExtraField(wrapper);
  return wrapper;
}

function generationExtraField(parent) {
  const details = el("details", "generation-extra");
  details.append(el("summary", "muted", "额外提示词（可选）"));
  const field = el("label", "field");
  const input = document.createElement("textarea");
  input.rows = 3;
  input.setAttribute("aria-label", "额外提示词（可选）");
  input.placeholder = "例如：适合不需要睡眠、通过充电恢复精力的角色；多一些安静的独处活动。";
  field.append(input, el("span", "muted", "只用于这次生成，留空按原有设定生成。"));
  details.append(field);
  parent.append(details);
  return input;
}

function rebuildLocationActions(scope = {}) {
  return openActionRebuild(scope, {ui, el, nodes, askGenerateCount, apiPost, openCustomDialog,
    buildActionDraftList, markDirty, render: () => {renderActionGrid(); renderMap();}, saveAll, toast});
}

/** 生成按钮的「正在跑」状态：禁用 + 换文案，防止连点。 */
async function withLoading(button, text, task) {
  if (!button) return task();
  if (button.dataset.busy === "1") return undefined;
  const original = button.textContent;
  button.dataset.busy = "1";
  button.disabled = true;
  button.textContent = text;
  try {
    return await task();
  } finally {
    button.dataset.busy = "";
    button.disabled = false;
    button.textContent = original;
  }
}

/** 生成动作：拉草稿 → 弹窗预览（可改名、改归属、勾选）→ 确认后才写进配置。 */
async function generateNodeActions(nodeId, perNode, button, extraPrompt = "") {
  return withLoading(button, "生成中…", async () => {
    try {
      const result = await apiPost("generate/actions", {
        node: nodeId,
        per_node: num(perNode, 3),
        extra_prompt: extraPrompt.trim(),
      });
      const drafts = result.actions || [];
      if (!drafts.length) {
        toast((result.problems || []).join("；") || "没有生成出可用的动作");
        return;
      }
      openCustomDialog({
        title: `生成的动作（${drafts.length} 个）`,
        hint:
          "先看清楚再决定：可以改名字、改归属地点、勾掉不要的。「确认加入」会直接写进配置并生效，不用再点保存。",
        confirmText: "确认加入选中的",
        build: (body) => buildActionDraftList(body, drafts, result.problems || []),
        onSubmit: () => commitGeneratedActions(drafts),
      });
    } catch (error) {
      toast(error.message || "生成失败");
    }
  });
}

/** 区域级批量生成动作：和单个地点走同一套草稿弹窗。 */
async function generateZoneActions(zoneId, perNode, button, extraPrompt = "") {
  return withLoading(button, "生成中…", async () => {
    try {
      const result = await apiPost("generate/actions", {
        zone: zoneId,
        per_node: num(perNode, 3),
        extra_prompt: extraPrompt.trim(),
      });
      const drafts = result.actions || [];
      if (!drafts.length) {
        toast((result.problems || []).join("；") || "没有生成出可用的动作");
        return;
      }
      openCustomDialog({
        title: `生成的动作（${drafts.length} 个）`,
        hint: "每个地点各自的候选动作；改完、勾选之后才会写进配置。",
        confirmText: "确认加入选中的",
        build: (body) => buildActionDraftList(body, drafts, result.problems || []),
        onSubmit: () => commitGeneratedActions(drafts),
      });
    } catch (error) {
      toast(error.message || "生成失败");
    }
  });
}

/** 动作库全局生成：读她的人设 + 整张地图，按地点生成一批虚拟动作。 */
function generateWorldActions() {
  askGenerateCount({
    title: "按人设与地图生成动作",
    hint: "读她的人设和整张地图，按地点生成一批虚拟动作；先预览，确认后才写进动作库。",
    defaultValue: 8,
    min: 1,
    max: 24,
    extra: { placeholder: "希望生成的活动、角色习惯或需要避开的内容" },
    onRun: async (count, _second, extraPrompt) => {
      const result = await apiPost("generate/world-actions", { count, extra_prompt: extraPrompt });
      const drafts = result.actions || [];
      if (!drafts.length) {
        throw new Error(
          (result.problems || []).join("；") || "没有生成出可用的动作，请重试",
        );
      }
      return () => openCustomDialog({
        title: `生成的动作（${drafts.length} 个）`,
        hint: "每个动作已经绑好一个地点；改名、调地点、勾选之后才会写进动作库。",
        confirmText: "确认加入选中的",
        build: (body) => buildActionDraftList(body, drafts, result.problems || []),
        onSubmit: () => commitGeneratedActions(drafts),
      });
    },
  });
}

/** 动作库通用生成：不看人设，写一批普通人都会做的小事；地图可选参考。 */
function generateGenericActions() {
  askGenerateCount({
    title: "生成通用动作",
    hint: "不看人设，写一批普通人过日子都会做的小事（散步、泡茶、听歌、晒太阳…）；"
      + "先预览，确认后才写进动作库，之后随时可以自己改。",
    defaultValue: 12,
    min: 1,
    max: 24,
    choice: {
      label: "绑到哪儿",
      defaultValue: "map",
      options: [
        { value: "map", text: "参考地图：按地点绑好（推荐）" },
        { value: "free", text: "不看地图：生成后由插件铺到地点上" },
      ],
    },
    extra: { placeholder: "例如：适合室内的小事，多一些可以恢复精力的活动" },
    onRun: async (count, _second, extraPrompt, choiceValue) => {
      const result = await apiPost("generate/generic-actions", {
        count,
        use_map: choiceValue !== "free",
        extra_prompt: extraPrompt,
      });
      const drafts = result.actions || [];
      if (!drafts.length) {
        throw new Error(
          (result.problems || []).join("；") || "没有生成出可用的动作，请重试",
        );
      }
      return () => openCustomDialog({
        title: `生成的通用动作（${drafts.length} 个）`,
        hint: "这些都是通用的小事，已经绑好地点；改名、调地点、勾选之后才会写进动作库。",
        confirmText: "确认加入选中的",
        build: (body) => buildActionDraftList(body, drafts, result.problems || []),
        onSubmit: () => commitGeneratedActions(drafts),
      });
    },
  });
}

function editIdleLife() {
  const config = ui.config.world.idle_life || {};
  openFormDialog({
    title: "闲置生活设置",
    hint: "空闲时静默轮换已启用的闲置动作，正式动作优先。无需每轮调模型，也不会发送闲置文案。改完后保存配置。",
    fields: [
      { key: "enabled", label: "自动闲置生活", type: "checkbox", value: config.enabled !== false },
      { key: "min", label: "最短停留（分钟）", type: "number", value: num(config.duration_min_minutes, 10), min: 1, max: 120 },
      { key: "max", label: "最长停留（分钟）", type: "number", value: num(config.duration_max_minutes, 30), min: 1, max: 120 },
      { key: "relief", label: "闲置缓解强度（0~1）", type: "number", value: num(config.relief_scale, 0.35), min: 0, max: 1, step: 0.05 },
      { key: "prompt", label: "生成时的补充要求", type: "textarea", value: config.generation_prompt || "", hint: "例如喜欢哼歌、喜欢观察小细节。只在生成草稿时使用。" },
    ],
    onSubmit: (data) => {
      const low = Number(data.min), high = Number(data.max), relief = Number(data.relief);
      if (![low, high, relief].every(Number.isFinite) || low < 1 || high > 120 || low > high || relief < 0 || relief > 1) {
        toast("时长须为 1~120 分钟，最长不小于最短；强度须为 0~1");
        return false;
      }
      ui.config.world.idle_life = { ...config, enabled: Boolean(data.enabled), duration_min_minutes: Math.round(low), duration_max_minutes: Math.round(high), relief_scale: relief, generation_prompt: data.prompt || "" };
      markDirty();
      return true;
    },
  });
}

function generateIdleActions() {
  askGenerateCount({
    title: "按人设生成闲置动作",
    hint: "读当前人设和闲置生活的补充要求，生成不依赖特定地点的生活细节。确认后才加入动作库；运行时静默轮换。",
    defaultValue: 8, min: 1, max: 24,
    extra: { placeholder: "本次生成的额外要求，会与闲置生活设置中的补充要求一起使用" },
    onRun: async (count, _second, extraPrompt) => {
      if (ui.dirty && !(await saveAll())) throw new Error("先保存人设与闲置设置，再生成动作");
      const result = await apiPost("generate/idle-actions", { count, extra_prompt: extraPrompt });
      const drafts = result.actions || [];
      if (!drafts.length) throw new Error((result.problems || []).join("；") || "没有可用草稿，请重试");
      return () => openCustomDialog({
        title: `闲置动作草稿（${drafts.length} 个）`,
        hint: "这些是通用闲置动作：不依赖地点、自动静默执行。可在动作卡片中修改名称、生活类别和数值效果。",
        confirmText: "加入选中的动作",
        build: (body) => buildActionDraftList(body, drafts, result.problems || []),
        onSubmit: () => commitGeneratedActions(drafts),
      });
    },
  });
}

function buildActionDraftList(body, drafts, problems) {
  drafts.forEach((draft) => {
    draft._pick = draft._pick !== false;
  });
  const toolbar = el("div", "row-item");
  const all = el("button", "ghost small", "全选");
  all.type = "button";
  all.addEventListener("click", () => {
    drafts.forEach((item) => (item._pick = true));
    renderDraftRows();
  });
  const none = el("button", "ghost small", "全不选");
  none.type = "button";
  none.addEventListener("click", () => {
    drafts.forEach((item) => (item._pick = false));
    renderDraftRows();
  });
  toolbar.appendChild(all);
  toolbar.appendChild(none);
  const count = el("span", "muted", "");
  toolbar.appendChild(count);
  body.appendChild(toolbar);

  const list = el("div", "draft-list");
  body.appendChild(list);

  if (problems.length) {
    const note = el("div", "hint", `模型那边有这些情况：\n${problems.join("\n")}`);
    body.appendChild(note);
  }

  function renderDraftRows() {
    list.innerHTML = "";
    count.textContent = `已勾选 ${drafts.filter((item) => item._pick !== false).length} 个`;
    drafts.forEach((draft, index) => {
      const row = el("div", "draft-row");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = draft._pick !== false;
      box.addEventListener("change", () => {
        draft._pick = box.checked;
        count.textContent = `已勾选 ${drafts.filter((item) => item._pick !== false).length} 个`;
      });
      row.appendChild(box);

      const nameInput = document.createElement("input");
      nameInput.className = "grow";
      nameInput.value = draft.name || draft.id;
      nameInput.title = "动作名称";
      nameInput.addEventListener("input", () => (draft.name = nameInput.value));
      row.appendChild(nameInput);

      const nodeButton = el(
        "button",
        "ghost small",
        (draft.allowed_nodes || []).map((id) => nodeLabel(id)).join("、") || (draft.scope === "global" ? "全局" : "选地点"),
      );
      nodeButton.type = "button";
      nodeButton.title = "这个动作属于哪些地点";
      nodeButton.addEventListener("click", () => {
        openPicker({
          title: "这个动作属于哪些地点？",
          items: nodeItems(),
          selected: draft.allowed_nodes || [],
          multi: true,
          onConfirm: (chosen) => {
            draft.allowed_nodes = chosen;
            draft.scope = chosen.length ? "node" : "global";
            nodeButton.textContent = chosen.map((id) => nodeLabel(id)).join("、") || "全局";
          },
        });
      });
      row.appendChild(nodeButton);

      const remove = el("button", "icon-btn danger", "🗑");
      remove.type = "button";
      remove.title = "不要这个";
      remove.addEventListener("click", () => {
        drafts.splice(index, 1);
        renderDraftRows();
      });
      row.appendChild(remove);

      row.appendChild(
        el("div", "draft-desc", `${draft.id}｜${draft.description || ""}`),
      );
      list.appendChild(row);
    });
    if (!drafts.length) list.appendChild(el("p", "muted", "都删掉了。"));
  }

  renderDraftRows();
}

/**
 * 地点没了以后整理专属动作：没有任何可用地点的动作直接删掉，
 * 还绑着其他地点的共享动作只剔除失效地点。返回彻底删掉的动作数。
 */
function pruneNodeScopedActions(retainedNodeIds) {
  const retained = retainedNodeIds instanceof Set
    ? retainedNodeIds
    : new Set(retainedNodeIds || []);
  const current = actions();
  const next = current.filter((action) => {
    if (action.scope !== "node" || !(action.allowed_nodes || []).length) return true;
    const kept = (action.allowed_nodes || []).filter((id) => retained.has(id));
    if (!kept.length) return false;
    action.allowed_nodes = kept;
    return true;
  });
  ui.config.world.actions = next;
  return current.length - next.length;
}

/** 把生成好的动作草稿并进动作库（**不保存**）：调用方自己 markDirty + saveAll。 */
function pushActionDrafts(drafts) {
  const picked = (drafts || []).filter((item) => item && item._pick !== false);
  const used = new Set(actions().map((item) => item.id));
  const added = [];
  picked.forEach((draft) => {
    const payload = { ...draft };
    delete payload._pick;
    if (used.has(payload.id)) {
      let id = `${payload.id}_2`;
      let index = 3;
      while (used.has(id)) id = `${payload.id}_${index++}`;
      payload.id = id;
    }
    used.add(payload.id);
    payload.created_at = payload.created_at || Date.now();
    actions().push(payload);
    added.push(payload);
  });
  return added;
}

async function commitGeneratedActions(drafts) {
  const added = pushActionDrafts(drafts);
  if (!added.length) {
    toast("一个都没勾");
    return false;
  }
  markDirty();
  renderActionGrid();
  // 生成结果确认即保存：不然用户以为没添加成功，还要再找一次右上角的「保存」
  await saveAll();
  toast(`已加入 ${added.length} 个动作并保存`);
  return true;
}

/* ================================================================== */
/* 用大模型生成：区域 / 日程 / 事件                                    */
/* ================================================================== */

function emptyLLMUsage() {
  return {
    available: false,
    partial: false,
    responses: 0,
    reported_responses: 0,
    input: 0,
    input_other: 0,
    input_cached: 0,
    output: 0,
    total: 0,
  };
}

function mergeLLMUsage(left, right) {
  const current = { ...emptyLLMUsage(), ...(left || {}) };
  const extra = { ...emptyLLMUsage(), ...(right || {}) };
  const responses = num(current.responses) + num(extra.responses);
  const reported = num(current.reported_responses) + num(extra.reported_responses);
  return {
    available: responses > 0 && reported > 0,
    partial: responses > 0 && reported > 0 && reported < responses,
    responses,
    reported_responses: reported,
    input: num(current.input) + num(extra.input),
    input_other: num(current.input_other) + num(extra.input_other),
    input_cached: num(current.input_cached) + num(extra.input_cached),
    output: num(current.output) + num(extra.output),
    total: num(current.total) + num(extra.total),
  };
}

function generationDurationText(seconds) {
  const total = Math.max(0, Math.round(num(seconds)));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

function tokenUsageText(usage) {
  const data = { ...emptyLLMUsage(), ...(usage || {}) };
  if (!data.available) return "模型未返回 token 用量";
  const parts = [
    `输入 ${num(data.input).toLocaleString("zh-CN")}`,
    `输出 ${num(data.output).toLocaleString("zh-CN")}`,
  ];
  if (num(data.input_cached)) {
    parts.push(`其中缓存 ${num(data.input_cached).toLocaleString("zh-CN")}`);
  }
  if (data.partial) {
    parts.push(`${num(data.reported_responses)}/${num(data.responses)} 次响应有用量`);
  }
  return `${num(data.total).toLocaleString("zh-CN")} tokens（${parts.join(" · ")}）`;
}

function generationSummaryBox(generation) {
  if (!generation) return null;
  const usage = generation.usage || {};
  const box = el("div", "generation-summary");
  const add = (label, value, hint = "") => {
    const item = el("div", "generation-summary-item");
    item.appendChild(el("span", "generation-summary-label", label));
    item.appendChild(el("strong", "generation-summary-value", value));
    if (hint) item.appendChild(el("span", "generation-summary-hint muted", hint));
    box.appendChild(item);
  };
  add("总耗时", generationDurationText(generation.elapsed_seconds));
  add("Token 消耗", tokenUsageText(usage));
  const responses = num(usage.responses);
  if (responses) add("模型响应", `${responses} 次`);
  return box;
}

/**
 * 先问「生成几个」，再拿去调生成接口。
 * 生成会读她的人设与已有世界，结果永远先当草稿，用户改完确认才落库。
 */
function askGenerateCount({
  title, hint, defaultValue, min = 1, max, second, third, extra, choice, onRun,
  rememberExtraKey = "",
}) {
  let value = String(defaultValue);
  let secondValue = second ? String(second.defaultValue) : "";
  let thirdValue = third ? String(third.defaultValue ?? 0) : "";
  let savedExtra = "";
  if (rememberExtraKey) {
    try {
      savedExtra = window.localStorage.getItem(rememberExtraKey) || "";
    } catch (error) {
      savedExtra = "";
    }
  }
  let extraValue = extra
    ? String(savedExtra || extra.defaultValue || "")
    : "";
  const choiceOptions = (choice && choice.options) || [];
  let choiceValue = choice
    ? String(choice.defaultValue ?? (choiceOptions[0] || {}).value ?? "")
    : "";
  let status;
  let progressBox;
  let progressText = "";
  let input;
  let secondInput;
  let thirdInput;
  let extraInput;
  let choiceInput;
  openCustomDialog({
    title,
    hint,
    confirmText: "开始生成",
    build: (body) => {
      const field = el("label", "field");
      field.appendChild(el("span", "", "生成几个"));
      input = document.createElement("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max || 8);
      input.value = value;
      input.addEventListener("input", () => {
        value = input.value;
      });
      field.appendChild(input);
      body.appendChild(field);
      if (second) {
        const secondField = el("label", "field");
        secondField.appendChild(el("span", "", second.label));
        secondInput = document.createElement("input");
        secondInput.type = "number";
        secondInput.min = String(second.min ?? 1);
        secondInput.max = String(second.max ?? 8);
        secondInput.value = secondValue;
        secondInput.addEventListener("input", () => {
          secondValue = secondInput.value;
        });
        secondField.appendChild(secondInput);
        body.appendChild(secondField);
      }
      if (third) {
        const thirdField = el("label", "field");
        thirdField.appendChild(el("span", "", third.label));
        thirdInput = document.createElement("input");
        thirdInput.type = "number";
        thirdInput.min = String(third.min ?? 0);
        thirdInput.max = String(third.max ?? 6);
        thirdInput.value = thirdValue;
        thirdInput.addEventListener("input", () => {
          thirdValue = thirdInput.value;
        });
        thirdField.appendChild(thirdInput);
        if (third.hint) thirdField.appendChild(el("span", "muted", third.hint));
        body.appendChild(thirdField);
      }
      if (extra) {
        const extraField = el("label", "field");
        extraField.appendChild(el("span", "", extra.label || "额外提示词（可选）"));
        extraInput = document.createElement("textarea");
        extraInput.rows = 2;
        extraInput.placeholder = extra.placeholder || "";
        extraInput.value = extraValue;
        extraInput.addEventListener("input", () => {
          extraValue = extraInput.value;
          if (rememberExtraKey) {
            try {
              window.localStorage.setItem(rememberExtraKey, extraValue);
            } catch (error) {
              // localStorage 不可用时只影响“记住上次输入”，不影响生成。
            }
          }
        });
        extraField.appendChild(extraInput);
        body.appendChild(extraField);
      }
      if (choice) {
        const choiceField = el("label", "field");
        choiceField.appendChild(el("span", "", choice.label || "类型"));
        choiceInput = document.createElement("select");
        choiceOptions.forEach((item) => {
          choiceInput.add(new Option(item.text, item.value));
        });
        choiceInput.value = choiceValue;
        choiceInput.addEventListener("change", () => {
          choiceValue = choiceInput.value;
        });
        choiceField.appendChild(choiceInput);
        body.appendChild(choiceField);
      }
      status = el("p", "muted generation-status");
      status.setAttribute("role", "status");
      body.appendChild(status);
      progressBox = el("div", "generation-progress");
      body.appendChild(progressBox);
    },
    onSubmit: async () => {
      const count = Number(value);
      if (!Number.isInteger(count) || count < min || count > (max || 8)) {
        throw new Error(`生成数量请填写 ${min} 到 ${max || 8} 之间的整数`);
      }
      let secondCount = null;
      if (second) {
        secondCount = Number(secondValue);
        const secondMin = second.min ?? 1;
        const secondMax = second.max ?? 8;
        if (
          !Number.isInteger(secondCount)
          || secondCount < secondMin
          || secondCount > secondMax
        ) {
          throw new Error(`${second.label}请填写 ${secondMin} 到 ${secondMax} 之间的整数`);
        }
      }
      let thirdCount = null;
      if (third) {
        thirdCount = Number(thirdValue || 0);
        const thirdMax = third.max ?? 6;
        if (!Number.isInteger(thirdCount) || thirdCount < 0 || thirdCount > thirdMax) {
          throw new Error(`${third.label}请填写 0 到 ${thirdMax} 之间的整数`);
        }
      }
      const current = dialogState;
      const started = Date.now();
      input.disabled = true;
      if (secondInput) secondInput.disabled = true;
      if (thirdInput) thirdInput.disabled = true;
      if (extraInput) extraInput.disabled = true;
      if (choiceInput) choiceInput.disabled = true;
      const update = () => {
        const seconds = Math.floor((Date.now() - started) / 1000);
        const base = progressText || "正在生成草稿";
        // 整张地图 + 每个地点的动作本来就要几分钟：过一分钟给一句说明，
        // 免得用户以为卡死了（服务端默认 10 分钟才判超时，设置里还能调大 / 关掉）。
        status.textContent =
          seconds >= 60
            ? `${base}，已等待 ${seconds} 秒…内容多的时候几分钟很正常，别关窗口`
            : `${base}，已等待 ${seconds} 秒…`;
      };
      // 分块生成会一段一段来：这里把"第几块 / 已完成的块"实时显示出来
      const report = (text, rows = []) => {
        progressText = String(text || "");
        if (progressBox) {
          progressBox.innerHTML = "";
          (rows || []).forEach((row) => {
            progressBox.appendChild(el("div", "generation-progress-row", String(row)));
          });
        }
        update();
      };
      update();
      const ticker = window.setInterval(update, 1000);
      try {
        // 这里不再自己掐 130 秒：生成多久由服务端的「生成超时」决定，
        // 前端只负责显示已等待的时间。
        const preview = await onRun(
          count, secondCount, extraValue.trim(), choiceValue, thirdCount, report,
        );
        // 用户关闭了等待窗口时，迟到的结果不能覆盖另一个弹窗。
        if (dialogState === current && typeof preview === "function") preview();
      } finally {
        window.clearInterval(ticker);
        input.disabled = false;
        if (secondInput) secondInput.disabled = false;
        if (thirdInput) thirdInput.disabled = false;
        if (extraInput) extraInput.disabled = false;
        if (choiceInput) choiceInput.disabled = false;
        status.textContent = "";
      }
    },
  });
  dialogState.busyText = "生成中…";
}

function generateZoneDrafts() {
  askGenerateCount({
    title: "生成新区域",
    hint: "读人设与已有世界起草新区域；先预览，改完确认才写进地图。",
    defaultValue: 2,
    max: 4,
    second: { label: "每个区域生成几个地点（含入口）", defaultValue: 2, min: 1, max: 8 },
    third: {
      label: "每个地点生成几个动作（0 = 不生成）",
      defaultValue: 2,
      min: 0,
      max: 6,
      hint: "填了会再花一次内容生成调用，给每个新地点配几条「地点专属动作」。",
    },
    extra: {
      label: "额外提示词（可选）",
      placeholder: "例如：爱丽丝的梦游仙境；偏童话、奇幻一点",
    },
    rememberExtraKey: "mw-generator-zone-extra",
    onRun: async (count, nodesPerZone, extraPrompt, _choice, actionsPerNode, report) => {
      const result = await generateZonesInChunks({
        count,
        nodesPerZone,
        actionsPerNode,
        extraPrompt,
        report,
        key: `zones|${count}|${nodesPerZone}|${actionsPerNode}|${extraPrompt}`,
      });
      if (!result.zones.length) {
        throw new Error((result.problems || []).join("；") || "没有生成出可用的区域，请重试");
      }
      return () =>
        openZoneDraftDialog(
          result.zones,
          result.problems || [],
          result.nodes || [],
          result.zone_edges || [],
          {},
          result.actions || [],
          result.generation || null,
        );
    },
  });
}

function openZoneDraftDialog(
  drafts,
  problems,
  draftNodes = [],
  draftZoneEdges = [],
  draftPositions = {},
  draftActions = [],
  generation = null,
) {
  drafts.forEach((draft) => {
    draft._pick = true;
  });
  openCustomDialog({
    title: `生成的新区域（${drafts.length} 个）`,
    hint: "改名字和说明，勾掉不要的；确认后写入地图，新区域会自动带落脚点、接到已有区域，"
      + "并跟整张地图一起按当前窗口形状铺开。",
    confirmText: "加入选中的",
    build: (body) => {
      const summary = generationSummaryBox(generation);
      if (summary) body.appendChild(summary);
      const list = el("div", "list");
      drafts.forEach((draft) => {
        const row = el("div", "row-item");
        const pick = document.createElement("input");
        pick.type = "checkbox";
        pick.checked = true;
        pick.addEventListener("change", () => {
          draft._pick = pick.checked;
        });
        row.appendChild(pick);
        const fields = el("div", "form grow");
        const nameField = el("label", "field");
        nameField.appendChild(el("span", "", "区域名"));
        const nameInput = document.createElement("input");
        nameInput.value = draft.name || draft.id;
        nameInput.addEventListener("input", () => {
          draft.name = nameInput.value;
        });
        nameField.appendChild(nameInput);
        fields.appendChild(nameField);
        const noteField = el("label", "field");
        noteField.appendChild(el("span", "", "说明（写进提示词）"));
        const noteInput = document.createElement("textarea");
        noteInput.rows = 2;
        noteInput.value = draft.note || "";
        noteInput.addEventListener("input", () => {
          draft.note = noteInput.value;
        });
        noteField.appendChild(noteInput);
        fields.appendChild(noteField);
        const inside = draftNodes.filter((node) => node.zone_id === draft.id);
        fields.appendChild(
          el(
            "p",
            "muted",
            inside.length
              ? `地点：${inside.map((node) => node.name || node.id).join("、")}`
              : "地点：没有，确认后会补一个落脚点",
          ),
        );
        row.appendChild(fields);
        list.appendChild(row);
      });
      body.appendChild(list);
      if (problems.length) {
        body.appendChild(el("p", "muted", "生成提醒：" + problems.join("；")));
      }
    },
    onSubmit: async () => {
      const chosen = drafts.filter((draft) => draft._pick);
      if (!chosen.length) {
        toast("至少要选一个区域");
        return false;
      }
      const used = new Set(zones().map((zone) => zone.id));
      const addedZoneIds = new Set();
      chosen.forEach((draft) => {
        const payload = { ...draft };
        delete payload._pick;
        if (!used.has(payload.id)) {
          zones().push(payload);
          addedZoneIds.add(payload.id);
        }
      });
      const usedNodes = new Set(nodes().map((node) => node.id));
      const idMap = {};
      draftNodes
        .filter((node) => addedZoneIds.has(node.zone_id))
        .forEach((node) => {
          const payload = { ...node };
          if (usedNodes.has(payload.id)) {
            const base = payload.id;
            let id = `${base}_2`;
            let index = 3;
            while (usedNodes.has(id)) id = `${base}_${index++}`;
            idMap[base] = id;
            payload.id = id;
          }
          usedNodes.add(payload.id);
          nodes().push(payload);
        });
      const remap = (id) => idMap[id] || id;
      draftZoneEdges
        .filter((edge) => usedNodes.has(remap(edge.from_node)) && usedNodes.has(remap(edge.to_node)))
        .forEach((edge) => {
          zoneEdges().push({
            ...edge,
            from_node: remap(edge.from_node),
            to_node: remap(edge.to_node),
            id: `${edge.id || "z"}_${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
          });
        });
      // 随区域一起生成的地点专属动作：只留落点真被加进来的那些，
      // 并把被重命名过的地点 id 一起映射过去（不然动作会挂到不存在的点上）
      const addedNodeIds = new Set(
        draftNodes
          .filter((node) => addedZoneIds.has(node.zone_id))
          .map((node) => remap(node.id)),
      );
      const keptActions = draftActions
        .filter((item) => {
          const owners = (item.allowed_nodes || []).map((id) => remap(id));
          return owners.length > 0 && owners.every((id) => addedNodeIds.has(id));
        })
        .map((item) => ({
          ...item,
          allowed_nodes: (item.allowed_nodes || []).map((id) => remap(id)),
          ...(item.node_id ? { node_id: remap(item.node_id) } : {}),
        }));
      const addedActions = pushActionDrafts(keptActions);
      // 后端把整张地图（含既有区域）按当前窗口形状重算过一次位置：
      // 新区域落在该去的邻居旁边，老区域不会被推得到处乱跑。
      Object.entries(draftPositions).forEach(([zoneId, point]) => {
        const zone = zones().find((item) => item.id === zoneId);
        if (!zone || !Array.isArray(point)) return;
        zone.x = Math.round(num(point[0]));
        zone.y = Math.round(num(point[1]));
      });
      await saveAll();
      renderMap();
      loadOverview();
      if (addedActions.length) {
        toast(`顺带加入 ${addedActions.length} 个地点专属动作`);
      }
    },
  });
}

/**
 * 分块生成区域：一次只生成一块，按顺序累积。
 *
 * 整张地图一次生成要几分钟，普通 HTTP 请求容易被 Cloudflare 的 100 秒掐断；
 * 切成一块一块之后每个请求都短，而且后一块能看到前面已经生成的区域 / 地点 / 路线——
 * 上下文不丢，地图的连通性和世界观也更容易保持一致。
 *
 * 中途失败时把进度留在 ``ui.zoneChunkBuild``：再点一次"开始生成"会从失败的那一块
 * 继续（参数没变的前提下），已经生成好的区域不会重来。
 */
async function generateZonesInChunks({
  count, nodesPerZone, actionsPerNode, extraPrompt, report, key,
}) {
  const saved = ui.zoneChunkBuild;
  const resume = Boolean(
    saved && saved.key === key && saved.draft && saved.index > 0 && saved.index < count,
  );
  const draft = resume
    ? saved.draft
    : {
        zones: [],
        nodes: [],
        edges: [],
        zone_edges: [],
        actions: [],
        problems: [],
        generation: null,
      };
  const startAt = resume ? saved.index : 0;
  let elapsedSeconds = resume ? num(saved.elapsed_seconds) : 0;
  let usage = resume ? mergeLLMUsage(null, saved.usage) : emptyLLMUsage();
  const rows = draft.zones.map(
    (zone, index) => `第 ${index + 1}/${count} 块：${zone.name || zone.id}`,
  );
  for (let index = startAt; index < count; index += 1) {
    const liveUsage = usage.available
      ? ` · 已用 ${num(usage.total).toLocaleString("zh-CN")} tokens`
      : "";
    report(`正在生成第 ${index + 1}/${count} 块${liveUsage}`, [...rows]);
    const chunk = await apiPost("generate/zone-chunk", {
      index,
      total: count,
      nodes_per_zone: nodesPerZone,
      actions_per_node: actionsPerNode || 0,
      extra_prompt: extraPrompt,
      existing: {
        // 传快照：请求发出去之后本地还会继续追加，别让旧请求的 payload 跟着变
        zones: [...draft.zones],
        nodes: [...draft.nodes],
        zone_edges: [...draft.zone_edges],
      },
      aspect: mapViewportAspect(),
    });
    const zone = chunk.zone;
    if (!zone) {
      throw new Error(
        (chunk.problems || []).join("；") || `第 ${index + 1} 块没有生成出可用的区域`,
      );
    }
    draft.zones.push(zone);
    // 后端每块都会重排整张图：已有区域的位置也一起更新，免得几个区域叠在同一个点
    Object.entries(chunk.positions || {}).forEach(([zoneId, point]) => {
      const target = draft.zones.find((item) => String(item.id) === String(zoneId));
      if (!target || !Array.isArray(point)) return;
      target.x = Math.round(num(point[0]));
      target.y = Math.round(num(point[1]));
    });
    draft.nodes.push(...(chunk.nodes || []));
    draft.edges.push(...(chunk.edges || []));
    // 跨区连线按"两端地点"去重：模型给的 + 后端自动补的可能是同一条
    (chunk.zone_edges || []).forEach((edge) => {
      const pair = [edge.from_node, edge.to_node].sort().join("|");
      const exists = draft.zone_edges.some(
        (item) => [item.from_node, item.to_node].sort().join("|") === pair,
      );
      if (!exists) draft.zone_edges.push(edge);
    });
    draft.actions.push(...(chunk.actions || []));
    draft.problems.push(...(chunk.problems || []));
    elapsedSeconds += Math.max(0, num((chunk.generation || {}).elapsed_seconds));
    usage = mergeLLMUsage(usage, (chunk.generation || {}).usage);
    rows.push(
      `第 ${index + 1}/${count} 块：${zone.name || zone.id}（${(chunk.nodes || []).length} 个地点）`,
    );
    ui.zoneChunkBuild = {
      key,
      draft,
      index: index + 1,
      elapsed_seconds: elapsedSeconds,
      usage,
    };
  }
  ui.zoneChunkBuild = null;
  draft.generation = {
    elapsed_seconds: elapsedSeconds,
    usage,
    chunks: count,
  };
  report("生成完成，正在整理预览", [...rows]);
  return draft;
}

function generateWorldMapDrafts() {
  if (ui.scope) {
    toast("一键重建会替换整张地图结构，请先切换到「全局默认」再操作；当前会话请用「生成区域」或手动编辑。");
    return;
  }
  askGenerateCount({
    title: "一键重建地图",
    hint: "读她的人设与关系，重新设计区域、地点和路线。先预览，确认后会替换当前地图。",
    defaultValue: 4,
    min: 2,
    max: 6,
    second: { label: "每个区域生成几个地点（含入口）", defaultValue: 3, min: 1, max: 8 },
    third: {
      label: "每个地点生成几个动作（0 = 不生成）",
      defaultValue: 2,
      min: 0,
      max: 6,
      hint: "顺带给每个新地点配几条「地点专属动作」；会再花一次内容生成调用。",
    },
    extra: {
      label: "额外提示词（可选）",
      placeholder: "例如：爱丽丝的梦游仙境；偏童话、奇幻一点",
    },
    rememberExtraKey: "mw-generator-world-extra",
    onRun: async (count, nodesPerZone, extraPrompt, _choice, actionsPerNode, report) => {
      const result = await generateZonesInChunks({
        count,
        nodesPerZone,
        actionsPerNode,
        extraPrompt,
        report,
        key: `world|${count}|${nodesPerZone}|${actionsPerNode}|${extraPrompt}`,
      });
      if (!result.zones.length) {
        throw new Error((result.problems || []).join("；") || "没有生成出可用的地图，请重试");
      }
      return () => openWorldMapDraftDialog(result);
    },
  });
}

function openWorldMapDraftDialog(result) {
  const zones = result.zones || [];
  const nodes = result.nodes || [];
  const edges = result.edges || [];
  const zoneEdges = result.zone_edges || [];
  const problems = result.problems || [];
  const nodesByZone = {};
  nodes.forEach((node) => {
    (nodesByZone[node.zone_id] = nodesByZone[node.zone_id] || []).push(node);
  });
  openCustomDialog({
    title: `一键重建地图（${zones.length} 个区域 / ${nodes.length} 个地点）`,
    hint: "确认后会替换当前的区域、地点和路线。可以先调整区域名和说明；"
      + "地点与连线之后还能在地图页继续调整。",
    confirmText: "替换当前地图",
    build: (body) => {
      const summary = generationSummaryBox(result.generation);
      if (summary) body.appendChild(summary);
      const list = el("div", "list");
      zones.forEach((zone) => {
        const row = el("div", "row-item");
        const fields = el("div", "form grow");
        const nameField = el("label", "field");
        nameField.appendChild(el("span", "", "区域名"));
        const nameInput = document.createElement("input");
        nameInput.value = zone.name || zone.id;
        nameInput.addEventListener("input", () => {
          zone.name = nameInput.value;
        });
        nameField.appendChild(nameInput);
        fields.appendChild(nameField);
        const noteField = el("label", "field");
        noteField.appendChild(el("span", "", "说明（写进提示词）"));
        const noteInput = document.createElement("textarea");
        noteInput.rows = 2;
        noteInput.value = zone.note || "";
        noteInput.addEventListener("input", () => {
          zone.note = noteInput.value;
        });
        noteField.appendChild(noteInput);
        fields.appendChild(noteField);
        const inside = nodesByZone[zone.id] || [];
        fields.appendChild(
          el(
            "p",
            "muted",
            inside.length
              ? `地点：${inside.map((node) => node.name || node.id).join("、")}`
              : "地点：没有，确认前请补一个",
          ),
        );
        row.appendChild(fields);
        list.appendChild(row);
      });
      body.appendChild(list);
      const routeCount = zoneEdges.length;
      body.appendChild(
        el("p", "muted", `跨区路线：${routeCount} 条${routeCount ? "" : "（预计确认时自动补）"}`),
      );
      if (problems.length) {
        body.appendChild(el("p", "muted", "生成提醒：" + problems.join("；")));
      }
    },
    onSubmit: async () => {
      if (!zones.length || !nodes.length) {
        toast("这张地图不完整，至少要有区域和地点");
        return false;
      }
      const nodeIds = new Set(nodes.map((node) => node.id));
      const keptEdges = edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));
      const keptZoneEdges = zoneEdges.filter(
        (edge) => nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node),
      );
      if (zones.length > 1 && !keptZoneEdges.length) {
        toast("区域之间还没有路，请重新生成一次，或先确认后手动补线");
      }
      return commitGeneratedWorldMap(
        zones, nodes, keptEdges, keptZoneEdges, result.actions || [],
      );
    },
  });
}

async function commitGeneratedWorldMap(zones, nodes, edges, zoneEdges, newActions = []) {
  const newNodeIds = new Set(nodes.map((node) => node.id));
  // 整张地图都换了：绑在旧地点上的专属动作留着也没地方能触发，直接一起换掉。
  // 分组是按动作派生的，动作清空之后空分组自然消失。
  const removedActions = pruneNodeScopedActions(newNodeIds);
  let droppedWalks = 0;
  ((ui.config.schedules && ui.config.schedules.schedules) || []).forEach((schedule) => {
    const steps = schedule.action_chain || [];
    const kept = steps.filter((step) => {
      if (step.type !== "walk_to" || !step.target_node) return true;
      if (newNodeIds.has(step.target_node)) return true;
      droppedWalks += 1;
      return false;
    });
    if (kept.length) schedule.action_chain = kept;
    else {
      schedule.action_chain = [];
      schedule.enabled = false;
    }
  });
  ui.config.world.zones = zones;
  ui.config.world.nodes = nodes;
  ui.config.world.edges = edges;
  ui.config.world.zone_edges = zoneEdges;
  // 这张地图顺带生成的地点专属动作：地点就是刚写进去的这些，直接并进动作库
  const addedActions = pushActionDrafts(newActions);
  ui.selectedZone = zones[0] ? zones[0].id : "";
  ui.selectedNode = nodes[0] ? nodes[0].id : "";
  ui.mapLevel = "world";
  markDirty();
  renderMap();
  renderNodeForm();
  await saveAll();
  renderMap();
  centerMapView();
  const notes = [`已替换为 ${zones.length} 个区域、${nodes.length} 个地点、${zoneEdges.length} 条跨区路线`];
  if (addedActions.length) notes.push(`顺带加入 ${addedActions.length} 个地点专属动作`);
  if (removedActions) notes.push(`${removedActions} 个绑定旧地点的专属动作已一并清掉`);
  if (droppedWalks) notes.push(`日程里有 ${droppedWalks} 个旧地点步骤已移除`);
  toast(notes.join("；"));
  return true;
}

/**
 * 自动生成日程：每天过了设定的时间点，她自己排几条一次性安排。
 * 配置写进日程配置里的 auto 块，和别的设置一样，点右上角「保存」后生效。
 */
function canEditLifeSettings() {
  if (ui.scope && !ui.scopeBlocks.has("settings")) {
    toast("此范围正在继承全局设置。请在顶栏「本页配置」中开启单独配置，或切回全局默认。");
    return false;
  }
  return true;
}

function editAutoEvents() {
  if (!canEditLifeSettings()) return;
  const world = ui.config.world;
  const events = world.events || (world.events = {});
  const auto = events.auto || {};
  const tones = [["daily", "日常", 40], ["good", "好事", 30], ["bad", "坏事", 10], ["annoying", "糟心事", 10], ["strange", "怪事", 10]];
  openFormDialog({
    title: "自动生成事件", wide: true,
    hint: "按概率生成新事件，不堆积。关闭后仍可手动投递，已有线索会继续。保存到顶部编辑范围。",
    confirmText: "应用设置",
    values: {
      enabled: auto.enabled !== false,
      max_per_day: auto.max_per_day ?? 12, start_hour: auto.start_hour ?? 0, end_hour: auto.end_hour ?? 0,
      min_gap: events.min_gap_minutes ?? 30,
      micro: events.micro_per_hour ?? 1, small: events.small_per_hour ?? .3, big: events.big_per_hour ?? .02,
      extra_prompt: auto.extra_prompt || "",
      ...Object.fromEntries(tones.map(([key, , fallback]) => [key, auto.tone_weights ? (auto.tone_weights[key] ?? 0) : fallback])),
    },
    fields: [
      {key: "enabled", label: "启用自动生成", type: "checkbox"},
      {key: "max_per_day", label: "每天最多几件（1~100）", type: "number", hint: "每个共享生活独立计数，微事件也计入；已有事件的后续不重复计数。"},
      {key: "start_hour", label: "开始时刻（0~23 点）", type: "number"},
      {key: "end_hour", label: "结束时刻（0~23 点）", type: "number", hint: "不含结束小时；起止相同表示全天，支持跨午夜。睡眠限制仍生效。"},
      {key: "min_gap", label: "两件事至少间隔几分钟", type: "number"},
      {key: "micro", label: "微事件：每小时期望次数", type: "number", hint: "只影响状态与记忆。0 表示关闭这一档。"},
      {key: "small", label: "小事件：每小时期望次数", type: "number"},
      {key: "big", label: "大事件：每小时期望次数", type: "number"},
      ...tones.map(([key, label]) => ({key, label: `${label} · 相对权重`, type: "number", hint: "数值越大越常见，0 表示不生成；不要求加起来等于 100。"})),
      {key: "extra_prompt", label: "额外偏好", type: "textarea", hint: "例如：最近以平静的校园日常为主，偶尔有小惊喜。题材和禁区仍在设置页管理。"},
    ],
    onSubmit: (values) => {
      const weights = Object.fromEntries(tones.map(([key]) => [key, Math.max(0, num(values[key], 0))]));
      if (!Object.values(weights).some((value) => value > 0)) {
        toast("至少保留一种事件类别；要暂停请关闭自动生成。");
        return false;
      }
      events.auto = {
        ...auto, enabled: Boolean(values.enabled),
        max_per_day: Math.max(1, Math.min(100, Math.round(num(values.max_per_day, 12)))),
        start_hour: Math.max(0, Math.min(23, Math.round(num(values.start_hour, 0)))),
        end_hour: Math.max(0, Math.min(23, Math.round(num(values.end_hour, 0)))),
        tone_weights: weights, extra_prompt: String(values.extra_prompt || "").trim(),
      };
      events.min_gap_minutes = Math.max(0, Math.min(1440, num(values.min_gap, 30)));
      for (const [field, key] of [["micro_per_hour", "micro"], ["small_per_hour", "small"], ["big_per_hour", "big"]]) events[field] = Math.max(0, Math.min(12, num(values[key], 0)));
      markDirty();
      toast("事件设置已修改，点顶栏「保存」后生效");
      return true;
    },
  });
}

function editMemoryPolicy() {
  if (!canEditLifeSettings()) return;
  const world = ui.config.world, scope = ui.scope;
  const memory = {...world.memory};
  const reads = [];
  openCustomDialog({
    title: "生活回忆设置",
    hint: "记录她的生活、内心与梦。人物资料在通讯录管理，群词典独立维护，聊天往事交给 Anamnesis。",
    confirmText: "应用设置",
    build: body => {
      const basics = el("div", "memory-policy-basics"); body.append(basics);
      const mode = el("select"); mode.add(new Option("根据地点与话题自动回想", "auto")); mode.add(new Option("只在主动查询时回想", "manual")); mode.value = memory.automatic_recall || "auto";
      const chars = el("input"); chars.type = "number"; chars.min = 0; chars.max = 12000; chars.value = memory.recall_max_chars ?? 1200;
      const review = el("input"); review.type = "checkbox"; review.checked = memory.sleep_review !== false;
      mode.dataset.dialogKey = "automatic"; chars.dataset.dialogKey = "chars"; review.dataset.dialogKey = "sleep_review";
      for (const [name, input] of [["何时回想生活", mode], ["自动回忆字符预算", chars], ["睡眠时整理生活经历", review]]) {
        const wrap = el("label", "field"); if (input.type === "checkbox") wrap.classList.add("memory-toggle"); wrap.append(el("span", "", name), input); basics.append(wrap);
      }
      reads.push(() => { if (!chars.checkValidity()) throw new Error("自动回忆字符预算需在 0 到 12000 之间"); memory.automatic_recall = mode.value; memory.recall_max_chars = Number(chars.value); memory.sleep_review = review.checked; });
      memorySearchFields({container: body, memory, providers: ui.config.embedding_providers, defaultProvider: ui.config.embedding_default, el});
    },
    onSubmit: () => {
      if (ui.scope !== scope || ui.config.world !== world) { toast("配置范围已改变，请重新打开设置"); return false; }
      reads.forEach(read => read());
      world.memory = memory;
      markDirty();
      toast("生活回忆设置已修改，点顶栏「保存」后生效");
      return true;
    },
  });
}

function editAutoSchedules() {
  const schedules = (ui.config && ui.config.schedules) || {};
  schedules.auto = schedules.auto || {};
  const auto = schedules.auto;
  openFormDialog({
    title: "自动生成日程",
    hint: "打开之后，每天过了设定的时间点，她会按人设与地图自己排几条一次性安排；"
      + "跑完那一次就自动删掉，不会越积越多。",
    confirmText: "保存这项设置",
    values: {
      enabled: auto.enabled === true,
      per_day: num(auto.per_day, 2),
      hour: num(auto.hour, 8),
      extra_prompt: auto.extra_prompt || "",
    },
    fields: [
      { key: "enabled", label: "启用自动生成", type: "checkbox" },
      {
        key: "per_day",
        label: "每天生成几条（1~6）",
        type: "number",
        hint: "生成出来的都是一次性安排：做完就删，第二天再排新的。",
      },
      { key: "hour", label: "几点之后开始排（0~23）", type: "number" },
      {
        key: "extra_prompt",
        label: "额外要求（可选）",
        type: "textarea",
        hint: "例如：最近在准备考试，晚上多在书房。",
      },
    ],
    onSubmit: (values) => {
      auto.enabled = Boolean(values.enabled);
      auto.per_day = Math.max(1, Math.min(6, Math.round(num(values.per_day, 2))));
      auto.hour = Math.max(0, Math.min(23, Math.round(num(values.hour, 8))));
      auto.extra_prompt = String(values.extra_prompt || "").trim();
      markDirty();
      toast(
        auto.enabled
          ? "自动生成已开：点右上角「保存」后生效"
          : "自动生成已关：点右上角「保存」后生效",
      );
      return true;
    },
  });
}

function generateScheduleDrafts() {
  askGenerateCount({
    title: "生成日程",
    hint: "读人设、地图与她的日常起草日程；先预览，改完确认才写进配置。",
    defaultValue: 3,
    max: 6,
    choice: {
      label: "排哪一种",
      defaultValue: "routine",
      options: [
        { value: "routine", text: "日常作息（每天循环）" },
        { value: "once", text: "一次性安排（做完自动删除）" },
      ],
    },
    extra: {
      label: "额外要求（可选）",
      placeholder: "例如：这周在准备考试，晚上多在书房；或者今天想去买点东西",
    },
    onRun: async (count, _second, extraPrompt, flavor) => {
      const result = await apiPost("generate/schedules", {
        count,
        flavor,
        extra_prompt: extraPrompt,
      });
      const drafts = result.schedules || [];
      if (!drafts.length) {
        throw new Error((result.problems || []).join("；") || "没有生成出可用的日程，请重试");
      }
      return () => openScheduleDraftDialog(drafts, result.problems || []);
    },
  });
}

function openScheduleDraftDialog(drafts, problems) {
  drafts.forEach((draft) => {
    draft._pick = true;
    draft._days = (draft.days || []).join(",");
  });
  openCustomDialog({
    title: `生成的日程（${drafts.length} 条）`,
    hint: "时间、星期与备注都能改；勾掉不要的，确认后写进日程并保存。",
    confirmText: "加入选中的",
    build: (body) => {
      const list = el("div", "list");
      drafts.forEach((draft) => {
        const row = el("div", "row-item");
        const pick = document.createElement("input");
        pick.type = "checkbox";
        pick.checked = true;
        pick.addEventListener("change", () => {
          draft._pick = pick.checked;
        });
        row.appendChild(pick);
        const fields = el("div", "form grow");
        const timeField = el("label", "field");
        timeField.appendChild(el("span", "", "时间（HH:MM）"));
        const timeInput = document.createElement("input");
        timeInput.value = draft.time || "08:00";
        timeInput.addEventListener("input", () => {
          draft.time = timeInput.value;
        });
        timeField.appendChild(timeInput);
        fields.appendChild(timeField);
        // 一次性安排：跑完就删，所以要写清哪一天
        if (draft.once) {
          const dateField = el("label", "field");
          dateField.appendChild(el("span", "", "哪一天（YYYY-MM-DD，只做这一次）"));
          const dateInput = document.createElement("input");
          dateInput.value = draft.date || "";
          dateInput.placeholder = "2026-10-16";
          dateInput.addEventListener("input", () => {
            draft.date = dateInput.value.trim();
          });
          dateField.appendChild(dateInput);
          fields.appendChild(dateField);
        }
        const daysField = el("label", "field");
        daysField.appendChild(el("span", "", "星期（mon,tue,… 空 = 每天）"));
        const daysInput = document.createElement("input");
        daysInput.value = draft._days || "";
        daysInput.addEventListener("input", () => {
          draft._days = daysInput.value;
        });
        daysField.appendChild(daysInput);
        fields.appendChild(daysField);
        const noteField = el("label", "field");
        noteField.appendChild(el("span", "", "备注"));
        const noteInput = document.createElement("input");
        noteInput.value = draft.note || "";
        noteInput.addEventListener("input", () => {
          draft.note = noteInput.value;
        });
        noteField.appendChild(noteInput);
        fields.appendChild(noteField);
        const steps = el(
          "p",
          "muted",
          "动作链：" +
            (draft.action_chain || [])
              .map((step) => step.type + (step.intent ? `（${step.intent}）` : ""))
              .join(" → "),
        );
        fields.appendChild(steps);
        row.appendChild(fields);
        list.appendChild(row);
      });
      body.appendChild(list);
      if (problems.length) {
        body.appendChild(el("p", "muted", "生成提醒：" + problems.join("；")));
      }
    },
    onSubmit: async () => {
      const chosen = drafts.filter((draft) => draft._pick);
      if (!chosen.length) {
        toast("至少要选一条日程");
        return false;
      }
      const badDate = chosen.find(
        (draft) => draft.once && !/^\d{4}-\d{2}-\d{2}$/.test(String(draft.date || "")),
      );
      if (badDate) {
        toast(`${badDate.id} 是一次性日程，要先写清日期（YYYY-MM-DD）`);
        return false;
      }
      const used = new Set(schedules().map((item) => item.id));
      chosen.forEach((draft) => {
        const payload = { ...draft };
        delete payload._pick;
        delete payload._days;
        const days = String(draft._days || "")
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean);
        if (draft.once) {
          payload.once = true;
          payload.days = [];
        } else {
          payload.once = false;
          payload.date = "";
          payload.days = days.length ? days : ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
        }
        if (!used.has(payload.id)) schedules().push(payload);
      });
      await saveAll();
      renderScheduleList();
    },
  });
}

function generateEventDrafts() {
  askGenerateCount({
    title: "生成事件",
    hint: "读人设、地图与最近经历起草事件；好事、糟心事、怪事都能有，勾中的才会投递给她。",
    defaultValue: 3,
    max: 6,
    choice: {
      label: "这一批的味道",
      defaultValue: "",
      options: [
        { value: "", text: "混合（好事 / 糟心事 / 怪事 / 日常都有）" },
        { value: "good", text: "偏好事" },
        { value: "bad", text: "偏糟心事" },
        { value: "weird", text: "偏莫名其妙的事" },
        { value: "daily", text: "偏日常小事" },
      ],
    },
    extra: {
      label: "额外要求（可选）",
      placeholder: "例如：最近她刚搬完家，围绕新邻居写几件事",
    },
    onRun: async (count, _second, extraPrompt, flavor) => {
      const result = await apiPost("generate/events", {
        count,
        flavor,
        extra_prompt: extraPrompt,
      });
      const drafts = result.events || [];
      if (!drafts.length) {
        throw new Error((result.problems || []).join("；") || "没有生成出可用的事件，请重试");
      }
      return () => openEventDraftDialog(drafts, result.problems || []);
    },
  });
}

function openEventDraftDialog(drafts, problems) {
  drafts.forEach((draft) => {
    draft._pick = false;
  });
  openCustomDialog({
    title: `生成的事件（${drafts.length} 件）`,
    hint: "挑一件投给她（默认不勾，避免手一滑全投了）；投递后她会在下一次回复里遇上这件事。",
    confirmText: "投递选中的",
    build: (body) => {
      const list = el("div", "list");
      drafts.forEach((draft) => {
        const row = el("div", "row-item");
        const pick = document.createElement("input");
        pick.type = "checkbox";
        pick.checked = false;
        pick.addEventListener("change", () => {
          draft._pick = pick.checked;
        });
        row.appendChild(pick);
        const fields = el("div", "form grow");
        const titleField = el("label", "field");
        titleField.appendChild(el("span", "", "标题"));
        const titleInput = document.createElement("input");
        titleInput.value = draft.title || "";
        titleInput.addEventListener("input", () => {
          draft.title = titleInput.value;
        });
        titleField.appendChild(titleInput);
        fields.appendChild(titleField);
        // 这一批事件要「好事、糟心事、怪事、日常」都有：把模型标的味道显出来，
        // 一眼能看出有没有全是同一种，也能自己改标题时顺手判断。
        const kindLabels = { good: "好事", bad: "糟心事", weird: "怪事", daily: "日常" };
        if (draft.kind || draft.place) {
          const bits = [];
          if (draft.kind) bits.push(`味道：${kindLabels[draft.kind] || draft.kind}`);
          if (draft.place) bits.push(`发生在：${draft.place}`);
          fields.appendChild(el("p", "muted", bits.join(" · ")));
        }
        const textField = el("label", "field");
        textField.appendChild(el("span", "", "发生什么（投递原文）"));
        const textInput = document.createElement("textarea");
        textInput.rows = 3;
        textInput.value = draft.text || "";
        textInput.addEventListener("input", () => {
          draft.text = textInput.value;
        });
        textField.appendChild(textInput);
        fields.appendChild(textField);
        row.appendChild(fields);
        list.appendChild(row);
      });
      body.appendChild(list);
      if (problems.length) {
        body.appendChild(el("p", "muted", "生成提醒：" + problems.join("；")));
      }
    },
    onSubmit: async () => {
      const chosen = drafts.filter((draft) => draft._pick && String(draft.text || "").trim());
      if (!chosen.length) {
        toast("先勾一件要投递的事");
        return false;
      }
      for (const draft of chosen) {
        const result = await apiPost("events/deliver", { text: draft.text });
        if (result.note) toast(result.note);
      }
      await loadEvents();
    },
  });
}

/** 生成地点：草稿带自动摆位与自动连线，确认后才加进来。 */
async function generateZoneNodes(zoneId, count, button, extraPrompt = "") {
  return withLoading(button, "生成中…", async () => {
    try {
      const result = await apiPost("generate/nodes", {
        zone: zoneId,
        count: num(count, 3),
        extra_prompt: extraPrompt.trim(),
      });
      const drafts = result.nodes || [];
      if (!drafts.length) {
        toast((result.problems || []).join("；") || "没有生成出可用的地点");
        return;
      }
      const problems = result.problems || [];
      openCustomDialog({
        title: `生成的地点（${drafts.length} 个）`,
        hint: "自动摆好位置并按区域连成链（首个连最近的地点，默认 1 tick）。「确认加入」写入配置后立即生效。"
          + (problems.length ? `模型那边有这些情况：${problems.join("；")}` : ""),
        confirmText: "确认加入选中的",
        build: (body) => buildNodeDraftList(body, drafts),
        onSubmit: () => commitGeneratedNodes(drafts, result.edges || []),
      });
    } catch (error) {
      toast(error.message || "生成失败");
    }
  });
}

function buildNodeDraftList(body, drafts) {
  drafts.forEach((draft) => {
    draft._pick = draft._pick !== false;
  });
  const list = el("div", "draft-list");
  body.appendChild(list);
  // 就地重画：以前这里调的是一个**不存在**的函数，点「🗑」直接报错
  const render = () => {
    list.innerHTML = "";
    drafts.forEach((draft, index) => {
      const row = el("div", "draft-row");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = draft._pick !== false;
      box.addEventListener("change", () => (draft._pick = box.checked));
      row.appendChild(box);

      const nameInput = document.createElement("input");
      nameInput.className = "grow";
      nameInput.value = draft.name || draft.id;
      nameInput.title = "地点名称";
      nameInput.addEventListener("input", () => (draft.name = nameInput.value));
      row.appendChild(nameInput);

      const remove = el("button", "icon-btn danger", "🗑");
      remove.type = "button";
      remove.title = "不要这个";
      remove.addEventListener("click", () => {
        drafts.splice(index, 1);
        render();
      });
      row.appendChild(remove);

      const desc = document.createElement("input");
      desc.className = "grow";
      desc.value = draft.prompt || "";
      desc.title = "这里是什么样（会进提示词）";
      desc.addEventListener("input", () => (draft.prompt = desc.value));
      row.appendChild(desc);

      row.appendChild(el("div", "draft-desc", draft.id));
      list.appendChild(row);
    });
    if (!drafts.length) list.appendChild(el("p", "muted", "都删掉了。"));
  };
  render();
}

async function commitGeneratedNodes(drafts, newEdges) {
  const picked = drafts.filter((item) => item._pick !== false);
  if (!picked.length) {
    toast("一个都没勾");
    return false;
  }
  const usedNodes = new Set(nodes().map((item) => item.id));
  picked.forEach((draft) => {
    const payload = { ...draft };
    delete payload._pick;
    if (usedNodes.has(payload.id)) {
      let id = `${payload.id}_2`;
      let index = 3;
      while (usedNodes.has(id)) id = `${payload.id}_${index++}`;
      payload.id = id;
    }
    usedNodes.add(payload.id);
    nodes().push(payload);
  });
  const kept = new Set(picked.map((item) => item.id));
  (newEdges || [])
    .filter((edge) => kept.has(edge.from) && kept.has(edge.to))
    .forEach((edge) => edges().push({ ...edge }));
  markDirty();
  renderMap();
  renderNodeForm();
  // 生成结果确认即保存
  await saveAll();
  toast(`已加入 ${picked.length} 个地点（含自动连线）并保存`);
  return true;
}

function portalEditor(zone) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "跨区连线（通往其他区域的通道）"));
  title.appendChild(
    tipBox(
      "每条线自带两端地点，例如「北门 ⟷ 商场大门」。同一对区域可以有多条线，" +
        "她按最短路线自动挑一条。",
    ),
  );
  wrapper.appendChild(title);

  const list = el("div", "rows");
  const mine = zoneEdges().filter(
    (edge) => edge.from_zone === zone.id || edge.to_zone === zone.id,
  );
  mine.forEach((edge) => list.appendChild(portalRow(edge, zone)));
  if (!mine.length) {
    list.appendChild(el("p", "muted", "还没有通往其他区域的通道。"));
  }
  wrapper.appendChild(list);
  return wrapper;
}

function portalRow(edge, zone) {
  const line = el("div", "row-item edge-editor");
  const isFrom = edge.from_zone === zone.id;
  const hereZone = () => (isFrom ? edge.from_zone : edge.to_zone);
  const thereZone = () => (isFrom ? edge.to_zone : edge.from_zone);
  const hereNode = () => (isFrom ? edge.from_node : edge.to_node);
  const thereNode = () => (isFrom ? edge.to_node : edge.from_node);

  const hereSelect = document.createElement("select");
  hereSelect.title = "这条通道在本区域的哪一端";
  nodesInZone(hereZone()).forEach((node) => {
    hereSelect.appendChild(option(node.id, `${node.name || node.id}`));
  });
  hereSelect.value = hereNode();
  hereSelect.addEventListener("change", () => {
    if (isFrom) edge.from_node = hereSelect.value;
    else edge.to_node = hereSelect.value;
    markDirty();
    renderMap();
  });
  line.appendChild(hereSelect);
  line.appendChild(el("span", "muted", "⟷"));

  const zoneSelect = document.createElement("select");
  zoneSelect.title = "对面是哪个区域";
  zones()
    .filter((item) => item.id !== zone.id)
    .forEach((item) => zoneSelect.appendChild(option(item.id, item.name || item.id)));
  zoneSelect.value = thereZone();
  zoneSelect.addEventListener("change", () => {
    const target = zoneSelect.value;
    const firstNode = nodesInZone(target)[0];
    if (isFrom) {
      edge.to_zone = target;
      edge.to_node = firstNode ? firstNode.id : "";
    } else {
      edge.from_zone = target;
      edge.from_node = firstNode ? firstNode.id : "";
    }
    markDirty();
    renderNodeForm();
    renderMap();
  });
  line.appendChild(zoneSelect);

  const thereSelect = document.createElement("select");
  thereSelect.title = "对面的哪一端";
  nodesInZone(thereZone()).forEach((node) => {
    thereSelect.appendChild(option(node.id, `${node.name || node.id}`));
  });
  thereSelect.value = thereNode();
  thereSelect.addEventListener("change", () => {
    if (isFrom) edge.to_node = thereSelect.value;
    else edge.from_node = thereSelect.value;
    markDirty();
    renderMap();
  });
  line.appendChild(thereSelect);

  // 只有一个数字输入框时没人知道那是"走过去要几步"：补上前后文字说明
  const tickField = el("span", "row-item");
  tickField.appendChild(el("span", "muted", "走过去"));
  const tickInput = document.createElement("input");
  tickInput.type = "number";
  tickInput.min = "1";
  tickInput.className = "w-sm";
  tickInput.value = num(edge.ticks, 1);
  tickInput.title = "从这一端走到对面那一端要花几个 tick（1 tick = 世界时钟走一格，默认 60 秒）";
  tickInput.addEventListener("change", () => {
    edge.ticks = Math.max(1, Math.round(num(tickInput.value, 1)));
    markDirty();
    renderMap();
  });
  tickField.appendChild(tickInput);
  tickField.appendChild(el("span", "muted", "tick"));
  line.appendChild(tickField);

  const bidi = el("label", "inline");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = edge.bidirectional !== false;
  box.addEventListener("change", () => {
    edge.bidirectional = box.checked;
    markDirty();
    renderMap();
  });
  bidi.appendChild(box);
  bidi.appendChild(el("span", "", "双向"));
  line.appendChild(bidi);

  const remove = el("button", "icon-btn danger", "🗑");
  remove.type = "button";
  remove.title = "删除这条通道";
  remove.addEventListener("click", () => {
    ui.config.world.zone_edges = zoneEdges().filter((row) => row !== edge);
    markDirty();
    renderNodeForm();
    renderMap();
  });
  line.appendChild(remove);
  return line;
}

function addPortal() {
  const zone = zones().find((item) => item.id === ui.selectedZone);
  if (!zone) return;
  const others = zones().filter((item) => item.id !== zone.id);
  if (!others.length) {
    toast("至少要有两个区域才能跨区连线");
    return;
  }
  const here = nodesInZone(zone.id);
  if (!here.length) {
    toast(`「${zone.name || zone.id}」里还没有地点，先加一个出口地点`);
    return;
  }
  const firstThere = nodesInZone(others[0].id);
  if (!firstThere.length) {
    toast(`「${others[0].name || others[0].id}」里还没有地点，先给它加一个入口`);
    return;
  }

  const draft = {
    to_zone: others[0].id,
    from_node: here[0].id,
    to_node: firstThere[0].id,
    ticks: 1,
    bidirectional: true,
  };

  const field = (label, hint, control) => {
    const wrap = el("label", "field");
    wrap.appendChild(fieldHead(label, hint));
    wrap.appendChild(control);
    return wrap;
  };
  const makeSelect = (choices, value, onChange) => {
    const select = document.createElement("select");
    choices.forEach((item) => select.appendChild(option(item.id, item.label)));
    select.value = value;
    select.addEventListener("change", () => onChange(select.value));
    return select;
  };

  openCustomDialog({
    title: `从「${zone.name || zone.id}」连到别的区域`,
    hint: "跨区连线是一对「门户」：两端各指定一个具体地点。同一对区域可以有多条，走路时自动挑最近的一条。",
    confirmText: "添加这条线",
    build: (body) => {
      body.appendChild(
        field(
          "去哪个区域",
          "跨到对面的哪个区域。",
          makeSelect(
            others.map((item) => ({ id: item.id, label: item.name || item.id })),
            draft.to_zone,
            (value) => {
              draft.to_zone = value;
              const list = nodesInZone(value);
              if (list.length) draft.to_node = list[0].id;
              render();
            },
          ),
        ),
      );
      const detail = el("div");
      body.appendChild(detail);

      function render() {
        detail.innerHTML = "";
        detail.appendChild(
          field(
            `本区域的出口（${zone.name || zone.id}）`,
            "她从这个地点跨出去。",
            makeSelect(
              here.map((item) => ({ id: item.id, label: `${item.name || item.id}（${item.id}）` })),
              draft.from_node,
              (value) => (draft.from_node = value),
            ),
          ),
        );
        const thereNodes = nodesInZone(draft.to_zone);
        const target = zones().find((item) => item.id === draft.to_zone);
        detail.appendChild(
          field(
            `对面的入口（${target ? target.name || target.id : draft.to_zone}）`,
            "她跨过去之后落在哪个地点。",
            makeSelect(
              thereNodes.length
                ? thereNodes.map((item) => ({
                    id: item.id,
                    label: `${item.name || item.id}（${item.id}）`,
                  }))
                : [{ id: "", label: "（这个区域里还没有地点）" }],
              draft.to_node,
              (value) => (draft.to_node = value),
            ),
          ),
        );
        const ticks = document.createElement("input");
        ticks.type = "number";
        ticks.min = "1";
        ticks.className = "w-sm";
        ticks.value = String(draft.ticks);
        ticks.addEventListener("change", () => {
          draft.ticks = Math.max(1, Math.round(num(ticks.value, 1)));
        });
        detail.appendChild(field("跨过去要几个 tick", "1 tick 就是世界时钟的间隔。", ticks));

        const bidi = el("label", "inline");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = draft.bidirectional !== false;
        box.addEventListener("change", () => (draft.bidirectional = box.checked));
        bidi.appendChild(box);
        bidi.appendChild(el("span", "", "双向（两边都能走）"));
        detail.appendChild(bidi);
      }

      render();
    },
    onSubmit: () => {
      if (!draft.from_node || !draft.to_node) {
        toast("两端都要选一个地点");
        return false;
      }
      zoneEdges().push({
        id: `z_${draft.from_node}_${draft.to_node}`,
        from_zone: zone.id,
        to_zone: draft.to_zone,
        from_node: draft.from_node,
        to_node: draft.to_node,
        ticks: buildPortalTicks(draft.ticks),
        bidirectional: draft.bidirectional !== false,
      });
      markDirty();
      renderNodeForm();
      renderMap();
      toast("跨区连线已加入，记得点右上角保存");
      return true;
    },
  });
}

function buildPortalTicks(value) {
  return Math.max(1, Math.round(num(value, 1)));
}

/* ---------------- 地点能做什么（动作归属的唯一数据源是动作的 allowed_nodes） ---------------- */

function nodeActionBinding(node) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "可用动作"));
  title.appendChild(
    tipBox(
      "和动作里的「限定地点」是同一份数据：这里勾上，动作那边就会多出这个地点；反之亦然。",
    ),
  );
  wrapper.appendChild(title);

  const scoped = actions().filter((item) => (item.scope || "global") === "node");
  const chosen = scoped
    .filter((item) => (item.allowed_nodes || []).includes(node.id))
    .map((item) => item.id);
  wrapper.appendChild(
    pickerField(
      "这个地点专属的动作",
      chosen,
      scoped.map((item) => ({
        id: item.id,
        name: item.name || item.id,
        desc: item.description || describeAction(item),
        group: groupOfAction(item),
        tag: item.enabled === false ? "已停用" : "",
      })),
      (picked) => {
        const wanted = new Set(picked);
        scoped.forEach((item) => {
          const list = Array.isArray(item.allowed_nodes) ? item.allowed_nodes.slice() : [];
          const has = list.includes(node.id);
          if (wanted.has(item.id) && !has) {
            item.allowed_nodes = list.concat([node.id]);
          } else if (!wanted.has(item.id) && has) {
            item.allowed_nodes = list.filter((id) => id !== node.id);
          }
        });
        markDirty();
        renderNodeForm();
      },
      {
        hint: "留空表示这个地点没有专属动作（通用动作照样能做）。",
        empty: "点击选择动作…",
        renderChips: true,
      },
    ),
  );

  const globalOnes = actions().filter((item) => (item.scope || "global") === "global");
  wrapper.appendChild(
    el(
      "p",
      "muted",
      globalOnes.length
        ? `通用动作（任何地点都能做，改范围请去动作库）：${globalOnes
            .map((item) => item.name || item.id)
            .join("、")}`
        : "还没有通用动作。",
    ),
  );
  const add = el("button", "ghost", "＋ 新建动作（自动归属本地点）");
  add.type = "button";
  add.addEventListener("click", () => createActionForNode(node.id));
  wrapper.appendChild(add);
  return wrapper;
}

/** 从地点出发新建动作：默认「仅此地点」。 */
function createActionForNode(nodeId) {
  const base = "new_action";
  let id = base;
  let index = 2;
  while (actions().some((item) => item.id === id)) {
    id = `${base}_${index++}`;
  }
  actions().push({
    id,
    name: "新动作",
    category: "instant",
    llm_level: "template",
    scope: "node",
    allowed_nodes: [nodeId],
    target_type: "none",
    template: "（{bot}做了点什么）",
    visible: true,
    description: "",
    enabled: true,
    created_at: Date.now(),
  });
  markDirty();
  openActionDrawer(id);
}

function renderNodeForm() {
  const form = $("node-form");
  form.innerHTML = "";
  if (ui.mapLevel === "world") {
    return renderZoneForm(form);
  }
  const node = nodes().find((item) => item.id === ui.selectedNode);
  $("node-title").textContent = node ? `地点属性：${node.name || node.id}` : "地点属性";
  if (!node) {
    form.appendChild(el("p", "muted", "点击画布上的地点进行编辑，或点「新增节点」。"));
    return;
  }
  node.atmosphere = node.atmosphere || {};

  form.appendChild(
    inputField("节点 ID", node.id, (value) => renameNode(node.id, value), {
      hint: "内部标识，用于日程和前置条件引用；改名会自动同步连线与动作引用。",
    }),
  );
  form.appendChild(
    inputField("名称", node.name || "", (value) => (node.name = value), {
      hint: "给她看的中文名，会出现在提示词里。",
    }),
  );
  form.appendChild(
    textareaField("地点描述", node.prompt || "", (value) => (node.prompt = value), {
      hint: "这个地点是什么样子的。会写进提示词，影响她在这里的行为和语气。",
    }),
  );
  form.appendChild(
    inputField("在这里时名片文案", node.nickname_text || "", (value) => (node.nickname_text = value.trim()), {
      hint: "她在这个地点且没有带文案的动作时，群名片显示的文字（例如「在书房」）。留空则不改名片。",
      placeholder: "例如 在书房",
    }),
  );

  const colorField = inputField("颜色", node.color || "#8B7DD8", (value) => (node.color = value), {
    hint: "只影响画布上的显示。",
    type: "color",
  });
  form.appendChild(colorField);

  const position = el("div", "row-item");
  const xField = inputField("X", num(node.x), (value) => (node.x = num(value)));
  const yField = inputField("Y", num(node.y), (value) => (node.y = num(value)));
  position.appendChild(xField);
  position.appendChild(yField);
  form.appendChild(position);

  form.appendChild(el("div", "section-title", "氛围（影响她的状态变化速度）"));
  ATMOSPHERES.forEach(({ key, label, hint }) => {
    form.appendChild(
      sliderField(
        `${label}（${key}）`,
        num(node.atmosphere[key], 0.5),
        (value) => {
          node.atmosphere[key] = value;
        },
        hint,
      ),
    );
  });

  form.appendChild(nodeGeneratorBox(node));

  form.appendChild(nodeActionBinding(node));

  form.appendChild(nodeEdgeEditor(node));

  const memoryBox = el("div", "subsection");
  const memoryTitle = el("div", "sub-title");
  memoryTitle.appendChild(el("span", "", "预设记忆"));
  memoryTitle.appendChild(
    tipBox("刚启用插件时她就已经记得的、和这个地点有关的事。会出现在提示词的「这里让你想起」里。"),
  );
  memoryBox.appendChild(memoryTitle);
  const memoryRows = el("div", "rows");
  node.preset_memories = node.preset_memories || [];
  node.preset_memories.forEach((memory, index) => {
    const line = el("div", "row-item");
    const contentInput = document.createElement("input");
    contentInput.className = "grow";
    contentInput.placeholder = "她记得的事，例如：在这里做过一个很温柔的梦";
    contentInput.value = memory.content || "";
    contentInput.addEventListener("change", () => {
      memory.content = contentInput.value.trim();
    });
    line.appendChild(contentInput);
    const emotionInput = document.createElement("input");
    emotionInput.className = "w-md";
    emotionInput.placeholder = "情绪";
    emotionInput.value = memory.emotion || "";
    emotionInput.addEventListener("change", () => {
      memory.emotion = emotionInput.value.trim();
    });
    line.appendChild(emotionInput);
    const weightInput = document.createElement("input");
    weightInput.type = "number";
    weightInput.step = "0.1";
    weightInput.min = "0";
    weightInput.max = "1";
    weightInput.className = "w-sm";
    weightInput.title = "权重：0~1，越大越容易被想起来";
    weightInput.value = memory.weight ?? 0.6;
    weightInput.addEventListener("change", () => {
      memory.weight = num(weightInput.value, 0.6);
    });
    line.appendChild(weightInput);
    const remove = el("button", "small danger", "删除");
    remove.type = "button";
    remove.addEventListener("click", () => {
      node.preset_memories.splice(index, 1);
      renderNodeForm();
    });
    line.appendChild(remove);
    memoryRows.appendChild(line);
  });
  if (!node.preset_memories.length) memoryRows.appendChild(el("p", "muted", "（还没有预设记忆）"));
  memoryBox.appendChild(memoryRows);
  const addMemoryRow = el("div", "row-item");
  const addMemory = el("button", "small ghost", "+ 添加一条记忆");
  addMemory.type = "button";
  addMemory.addEventListener("click", () => {
    node.preset_memories.push({ content: "", emotion: "", weight: 0.6, scope: "persona" });
    renderNodeForm();
  });
  addMemoryRow.appendChild(addMemory);
  memoryBox.appendChild(addMemoryRow);
  form.appendChild(memoryBox);
}

/** 节点连线编辑器：添加/删除路线，并设置走过去要花几个 tick。 */
function nodeEdgeEditor(node) {
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "连线（从这里出发要多久）"));
  title.appendChild(
    tipBox(
      "连线决定她能走哪里、走过去要花几个 tick（1 tick = 世界时钟的间隔，默认 60 秒）。双向表示两边都能走。",
    ),
  );
  wrapper.appendChild(title);

  const list = el("div", "rows");
  const mine = () => edges().filter((edge) => edge.from === node.id || edge.to === node.id);
  mine().forEach((edge) => {
    const line = el("div", "edge-line");
    const outbound = edge.from === node.id;
    const otherId = outbound ? edge.to : edge.from;
    const other = nodes().find((item) => item.id === otherId);
    const top = el("div", "edge-line-head");
    top.appendChild(el("span", "edge-direction", outbound ? "去 →" : "← 来自"));
    top.appendChild(
      el("span", "edge-target", other ? `${other.name}（${otherId}）` : otherId),
    );
    const remove = el("button", "icon-btn edge-remove", "✕");
    remove.type = "button";
    remove.title = "删除这条连线";
    remove.setAttribute("aria-label", "删除这条连线");
    remove.addEventListener("click", () => {
      ui.config.world.edges = edges().filter((row) => row !== edge);
      markDirty();
      renderMap();
      renderNodeForm();
    });
    top.appendChild(remove);
    line.appendChild(top);

    const bottom = el("div", "edge-line-controls");
    bottom.appendChild(el("span", "muted", "走过去"));
    const tickInput = document.createElement("input");
    tickInput.type = "number";
    tickInput.min = "1";
    tickInput.className = "w-sm";
    tickInput.value = num(edge.ticks, 1);
    tickInput.title = "走这条线要花几个 tick";
    tickInput.addEventListener("change", () => {
      edge.ticks = Math.max(1, Math.round(num(tickInput.value, 1)));
      markDirty();
      renderMap();
    });
    bottom.appendChild(tickInput);
    bottom.appendChild(el("span", "muted", "tick"));

    const bidi = el("label", "inline");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = edge.bidirectional !== false;
    box.addEventListener("change", () => {
      edge.bidirectional = box.checked;
      markDirty();
      renderMap();
    });
    bidi.appendChild(box);
    bidi.appendChild(el("span", "", "双向"));
    bottom.appendChild(bidi);
    line.appendChild(bottom);
    list.appendChild(line);
  });
  if (!mine().length) list.appendChild(el("p", "muted", "这个地点还没有连到任何地方。"));
  wrapper.appendChild(list);

  const addRow = el("div", "row-item");
  const add = el("button", "small ghost", "+ 添加连线");
  add.type = "button";
  add.addEventListener("click", () => {
    const items = nodeItems().filter((item) => item.id !== node.id);
    if (!items.length) {
      toast("至少要有两个节点");
      return;
    }
    openPicker({
      title: `从「${node.name || node.id}」连到哪里？`,
      hint: "选好目标地点后，可以在列表里改走过去要花几个 tick。",
      items,
      multi: false,
      onConfirm: (chosen) => {
        const target = chosen[0];
        if (!target) return;
        edges().push({
          id: `e_${node.id}_${target}`,
          from: node.id,
          to: target,
          ticks: 1,
          bidirectional: true,
        });
        renderMap();
        renderNodeForm();
      },
    });
  });
  addRow.appendChild(add);
  wrapper.appendChild(addRow);
  return wrapper;
}

function sliderField(label, value, onChange, hint) {
  const wrapper = el("label");
  const head = fieldHead(`${label}`, hint);
  const valueSpan = el("span", "muted", Number(value).toFixed(2));
  head.appendChild(valueSpan);
  wrapper.appendChild(head);
  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "1";
  input.step = "0.05";
  input.value = value;
  input.addEventListener("input", () => {
    valueSpan.textContent = Number(input.value).toFixed(2);
    onChange(Number(input.value));
  });
  wrapper.appendChild(input);
  return wrapper;
}

function renameNode(oldId, newId) {
  const clean = (newId || "").trim();
  if (!clean || clean === oldId) return;
  const node = nodes().find((item) => item.id === oldId);
  if (!node) return;
  if (nodes().some((item) => item.id === clean)) {
    toast("地点 ID 已存在");
    return;
  }
  node.id = clean;
  edges().forEach((edge) => {
    if (edge.from === oldId) edge.from = clean;
    if (edge.to === oldId) edge.to = clean;
  });
  zoneEdges().forEach((edge) => {
    if (edge.from_node === oldId) edge.from_node = clean;
    if (edge.to_node === oldId) edge.to_node = clean;
  });
  actions().forEach((action) => {
    if (Array.isArray(action.allowed_nodes)) {
      action.allowed_nodes = action.allowed_nodes.map((item) => (item === oldId ? clean : item));
    }
  });
  schedules().forEach((schedule) => {
    (schedule.action_chain || []).forEach((step) => {
      if (step.target_node === oldId) step.target_node = clean;
    });
  });
  ui.selectedNode = clean;
  markDirty();
  renderMap();
}

/** 区域改名：房间上的归属也要跟着改。 */
/** 地图（区域 + 地点 + 连线）直接编辑 JSON：只含地图结构，不含全局设置。 */
async function editMapJson() {
  const payload = {
    zones: zones(),
    zone_edges: zoneEdges(),
    nodes: nodes(),
    edges: edges(),
  };
  openFormDialog({
    title: "地图 JSON",
    hint: "整段替换地图结构：zones / zone_edges / nodes / edges。不影响全局设置、动作与日程。",
    wide: true,
    fields: [
      {
        key: "json",
        label: "地图（JSON）",
        type: "textarea",
        value: JSON.stringify(payload, null, 2),
        rows: 20,
      },
    ],
    onSubmit: (values) => {
      let parsed = null;
      try {
        parsed = JSON.parse(values.json || "{}");
      } catch (error) {
        toast(`JSON 格式不对：${error.message}`);
        return false;
      }
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.nodes)) {
        toast("至少要有一个 nodes 数组");
        return false;
      }
      if (!Array.isArray(parsed.zones) || !parsed.zones.length) {
        toast("至少要有一个 zones（区域）");
        return false;
      }
      const ids = new Set(parsed.nodes.map((node) => String(node.id || "").trim()));
      if (ids.has("")) {
        toast("每个地点都必须有 id");
        return false;
      }
      ui.config.world.zones = parsed.zones;
      ui.config.world.zone_edges = Array.isArray(parsed.zone_edges) ? parsed.zone_edges : [];
      ui.config.world.nodes = parsed.nodes;
      ui.config.world.edges = Array.isArray(parsed.edges) ? parsed.edges : [];
      ui.selectedZone = ui.config.world.zones[0].id;
      ui.selectedNode = "";
      ui.mapLevel = "world";
      markDirty();
      renderMap();
      renderNodeForm();
      renderActionGrid();
      toast("地图已替换（记得点右上角保存）");
      return true;
    },
  });
}

function renameZone(oldId, newId) {
  const clean = (newId || "").trim();
  if (!clean || clean === oldId) return;
  const zone = zones().find((item) => item.id === oldId);
  if (!zone) return;
  if (zones().some((item) => item.id === clean)) {
    toast("区域 ID 已存在");
    return;
  }
  zone.id = clean;
  nodes().forEach((node) => {
    if (zoneOfNode(node) === oldId) node.zone_id = clean;
  });
  zoneEdges().forEach((edge) => {
    if (edge.from_zone === oldId) edge.from_zone = clean;
    if (edge.to_zone === oldId) edge.to_zone = clean;
  });
  ui.selectedZone = clean;
  markDirty();
  renderMap();
  renderNodeForm();
}

function addZone() {
  let id = "zone_1";
  let index = 2;
  while (zones().some((item) => item.id === id)) {
    id = `zone_${index++}`;
  }
  zones().push({
    id,
    name: "新区域",
    note: "",
    icon: "",
    color: "#7FB2E5",
    x: 80 + zones().length * 180,
    y: 80,
  });
  ui.selectedZone = id;
  markDirty();
  renderMap();
  renderNodeForm();
}

async function deleteZone() {
  const zone = zones().find((item) => item.id === ui.selectedZone);
  if (!zone) {
    toast("先选中一个区域");
    return;
  }
  if (zones().length <= 1) {
    toast("至少要保留一个区域");
    return;
  }
  const inside = nodesInZone(zone.id);
  const ok = await confirmDialog({
    title: "删除这个区域？",
    message:
      `「${zone.name || zone.id}」会被删掉，里面的 ${inside.length} 个地点和相关的跨区连线也一起删除；` +
      "动作里指向这些地点的限定地点会同步清理。",
    confirmText: "删除",
  });
  if (!ok) return;
  const doomed = new Set(inside.map((node) => node.id));
  ui.config.world.zones = zones().filter((item) => item.id !== zone.id);
  ui.config.world.nodes = nodes().filter((node) => !doomed.has(node.id));
  ui.config.world.edges = edges().filter(
    (edge) => !doomed.has(edge.from) && !doomed.has(edge.to),
  );
  ui.config.world.zone_edges = zoneEdges().filter(
    (edge) => edge.from_zone !== zone.id && edge.to_zone !== zone.id,
  );
  actions().forEach((action) => {
    if (Array.isArray(action.allowed_nodes)) {
      action.allowed_nodes = action.allowed_nodes.filter((id) => !doomed.has(id));
    }
  });
  ui.selectedZone = zones()[0].id;
  ui.selectedNode = "";
  markDirty();
  renderMap();
  renderNodeForm();
  renderActionGrid();
}

function addNode() {
  const id = `node_${Date.now().toString(36).slice(-4)}`;
  const zoneId = ui.selectedZone || defaultZoneId();
  const mate = nodesInZone(zoneId);
  nodes().push({
    id,
    name: "新地点",
    zone_id: zoneId,
    // 摆在这个区域里已有节点的旁边，避免和别的区域重叠
    x: mate.length ? Math.min(...mate.map((item) => num(item.x))) + mate.length * 40 : 60,
    y: mate.length ? Math.min(...mate.map((item) => num(item.y))) : 60,
    color: "#8B7DD8",
    prompt: "描述一下这个地方。",
    atmosphere: {
      calm: 0.5,
      intimacy: 0.5,
      visibility: 0.5,
      liveliness: 0.5,
      loneliness: 0.3,
      curiosity: 0.5,
    },
    preset_memories: [],
  });
  ui.selectedNode = id;
  markDirty();
  renderMap();
  renderNodeForm();
}

async function deleteNode() {
  if (!ui.selectedNode) {
    toast("先选中一个节点");
    return;
  }
  const node = nodes().find((item) => item.id === ui.selectedNode);
  const ok = await confirmDialog({
    title: "删除这个地点？",
    message: `「${node ? node.name || node.id : ui.selectedNode}」以及它的连线会被删掉。`,
    confirmText: "删除",
  });
  if (!ok) return;
  ui.config.world.nodes = nodes().filter((item) => item.id !== ui.selectedNode);
  ui.config.world.edges = edges().filter(
    (edge) => edge.from !== ui.selectedNode && edge.to !== ui.selectedNode,
  );
  // 跨区连线也要一起清掉，不然保存时会报"端点房间不存在"
  ui.config.world.zone_edges = zoneEdges().filter(
    (edge) =>
      edge.from_node !== ui.selectedNode && edge.to_node !== ui.selectedNode,
  );
  actions().forEach((action) => {
    if (Array.isArray(action.allowed_nodes)) {
      action.allowed_nodes = action.allowed_nodes.filter(
        (item) => item !== ui.selectedNode,
      );
    }
  });
  ui.selectedNode = "";
  markDirty();
  renderMap();
  renderNodeForm();
  renderActionGrid();
}

function addEdge() {
  if (!ui.selectedNode) {
    toast("先选中起点地点");
    return;
  }
  // 区域内连线：只在同一个区域里挑目标（跨区请用「连到其他区域…」）
  const zoneId = ui.selectedZone || defaultZoneId();
  const items = nodesInZone(zoneId)
    .filter((item) => item.id !== ui.selectedNode)
    .map((item) => ({
      id: item.id,
      name: item.name || item.id,
      desc: item.prompt || "",
    }));
  if (!items.length) {
    toast("这个区域里至少要有两个地点");
    return;
  }
  openPicker({
    title: "连线到哪个地点？",
    hint: "同区域内的路。双向连线会自动生成来回两条；要去别的区域请用「连到其他区域…」。",
    items,
    multi: false,
    onConfirm: (chosen) => {
      const target = chosen[0];
      if (!target) return;
      edges().push({
        id: `e_${ui.selectedNode}_${target}`,
        from: ui.selectedNode,
        to: target,
        ticks: 1,
        bidirectional: true,
      });
      renderMap();
    },
  });
}

/* ================================================================== */
/* 动作库                                                              */
/* ================================================================== */

/** 把工具的 JSON Schema 摊成表格行（参数名 / 类型 / 必填 / 说明）。 */
function toolParamRows(tool) {
  const schema = normalizeToolSchema(tool.parameters);
  const props = (schema && schema.properties) || {};
  const required = new Set((schema && schema.required) || []);
  return Object.entries(props).map(([name, spec]) => {
    const row = spec && typeof spec === "object" ? spec : {};
    let type = row.type || "string";
    if (Array.isArray(type)) type = type.join(" / ");
    return {
      name,
      type: String(type),
      required: required.has(name),
      description: String(row.description || "").trim(),
    };
  });
}

/**
 * 工具自带参数（只读表）。
 *
 * 参数一直是由辅助模型按工具定义补全的，用户不需要手写；但"这个工具到底要什么参数"
 * 以前只显示成一行小字，参数一多根本看不清。这里摊成表，并且每个参数都能一键「固定」，
 * 用来兜底「schema 写着可选、实现却必须要」的第三方工具。
 */
function toolParamsReference(action, toolNames) {
  action.params = action.params && typeof action.params === "object" ? action.params : {};
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "工具自带参数（只读）"));
  title.appendChild(
    tipBox(
      "这些参数由辅助模型按工具定义自动补全，不用你填；" +
        "点某个参数的「固定」可以把它钉死成固定值（例如天气工具的 city）。",
    ),
  );
  wrapper.appendChild(title);
  if (!toolNames.length) {
    wrapper.appendChild(el("p", "hint", "（选择工具后显示它的参数）"));
    return wrapper;
  }
  toolNames.forEach((name) => {
    const tool = ui.tools.find((item) => item.name === name);
    wrapper.appendChild(el("div", "sub-title", name));
    if (!tool) {
      wrapper.appendChild(el("p", "hint", "（AstrBot 里现在没有这个工具）"));
      return;
    }
    const rows = toolParamRows(tool);
    if (!rows.length) {
      wrapper.appendChild(el("p", "hint", tool.param_text || "（这个工具不需要参数）"));
      return;
    }
    const table = el("table", "data-table compact");
    const headRow = el("tr");
    ["参数", "类型", "必填", "说明", ""].forEach((text) =>
      headRow.appendChild(el("th", "", text)),
    );
    const thead = el("thead");
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = el("tbody");
    rows.forEach((row) => {
      const line = el("tr");
      line.appendChild(el("td", "cell-name", row.name));
      line.appendChild(el("td", "", row.type));
      line.appendChild(el("td", "", row.required ? "必填" : "可选"));
      line.appendChild(el("td", "", row.description || "—"));
      const cell = el("td", "col-actions");
      const fixed = Object.prototype.hasOwnProperty.call(action.params, row.name);
      const button = el("button", "ghost tiny", fixed ? "已固定" : "固定");
      button.type = "button";
      button.title = "把这个参数固定成固定值：不再交给模型猜";
      button.disabled = fixed;
      button.addEventListener("click", () => {
        action.params[row.name] = { type: "string", value: "" };
        markDirty();
        renderActionForm();
        toast(`已把「${row.name}」加进下面的固定参数，填上值即可`);
      });
      cell.appendChild(button);
      line.appendChild(cell);
      tbody.appendChild(line);
    });
    table.appendChild(tbody);
    wrapper.appendChild(table);
  });
  return wrapper;
}

/**
 * 固定参数：填过的参数不再交给模型猜。
 * 主要用来兜底「schema 把参数写成可选、实现却必须要」的第三方工具（例如查天气的 city）。
 */
function fixedParamsEditor(action, toolNames) {
  action.params =
    action.params && typeof action.params === "object" ? action.params : {};
  const wrapper = el("div", "subsection");
  const title = el("div", "sub-title");
  title.appendChild(el("span", "", "固定参数"));
  title.appendChild(
    tipBox("填上后该参数固定使用此值，不由模型决定。适合「参数写着可选、实现却必须要」的工具。",
    ),
  );
  wrapper.appendChild(title);

  const declared = [];
  (toolNames || []).forEach((name) => {
    const item = ui.tools.find((tool) => tool.name === name);
    if (!item) return;
    Object.keys(normalizeToolSchema(item.parameters).properties || {}).forEach((key) => {
      if (!declared.includes(key)) declared.push(key);
    });
  });

  const rows = Object.entries(action.params).map(([key, spec]) => ({
    key,
    value: spec && typeof spec === "object" ? String(spec.value || "") : String(spec || ""),
    spec: spec && typeof spec === "object" ? { ...spec } : {},
  }));

  const list = el("div", "rows");
  function collect() {
    const next = {};
    rows.forEach((row) => {
      const name = String(row.key || "").trim();
      if (!name) return;
      const spec = { ...row.spec };
      spec.type = spec.type || "string";
      spec.value = String(row.value || "");
      next[name] = spec;
    });
    action.params = next;
    markDirty();
  }
  function draw() {
    list.innerHTML = "";
    rows.forEach((row, index) => {
      const line = el("div", "row-item");
      const nameInput = document.createElement("input");
      nameInput.className = "grow";
      nameInput.placeholder = "参数名，例如 city";
      nameInput.value = row.key || "";
      if (declared.length) {
        const listId = `fp-${index}-${Math.random().toString(36).slice(2, 6)}`;
        const datalist = document.createElement("datalist");
        datalist.id = listId;
        declared.forEach((name) => datalist.appendChild(option(name, name)));
        line.appendChild(datalist);
        nameInput.setAttribute("list", listId);
      }
      nameInput.addEventListener("input", () => {
        row.key = nameInput.value;
        collect();
      });
      line.appendChild(nameInput);

      const valueInput = document.createElement("input");
      valueInput.className = "grow";
      valueInput.placeholder = "固定值，例如 武汉";
      valueInput.value = row.value || "";
      valueInput.addEventListener("input", () => {
        row.value = valueInput.value;
        collect();
      });
      line.appendChild(valueInput);

      const remove = el("button", "icon-btn danger", "🗑");
      remove.type = "button";
      remove.title = "不要这个固定参数";
      remove.addEventListener("click", () => {
        rows.splice(index, 1);
        collect();
        draw();
      });
      line.appendChild(remove);
      list.appendChild(line);
    });
    if (!rows.length) list.appendChild(el("p", "muted", "（没有固定参数）"));
  }
  draw();
  wrapper.appendChild(list);

  const add = el("button", "small ghost", "+ 添加一条固定参数");
  add.type = "button";
  add.addEventListener("click", () => {
    rows.push({ key: "", value: "", spec: {} });
    draw();
  });
  wrapper.appendChild(add);
  return wrapper;
}

function renderActionForm() {
  const form = $("action-form");
  form.innerHTML = "";
  const action = ui.actionDraft;
  if (!action) {
    form.appendChild(el("p", "muted", "点动作卡片打开编辑。"));
    return;
  }
  action.params = action.params || {};
  action.preconditions = action.preconditions || {};
  action.during = action.during || {};
  action.on_complete = action.on_complete || {};
  action.on_complete.effects = action.on_complete.effects || {};
  action.on_complete.effects_per_minute = action.on_complete.effects_per_minute || {};
  const isContinuous = action.category === "continuous";
  const isTool = action.llm_level === "tool";
  const isCommand = action.llm_level === "command";
  const isNodeScoped = action.scope === "node";
  form.appendChild(checkboxField("作为闲置生活动作", Boolean(action.idle), (value) => {
    action.idle = value;
    if (value) Object.assign(action, { category: "continuous", llm_level: "template", target_type: "none", visible: false, interruptible: true });
    if (value) action.on_complete.trigger = "none";
    renderActionForm();
  }, { hint: "空闲时自动静默轮换；须为持续、模板、无对象动作，结束触发选无。不会调用模型或发送消息。" }));
  form.appendChild(selectField("生活影响", action.life_role || "auto", [
    { key: "auto", label: "自动判断" }, { key: "none", label: "只用手配效果" },
    { key: "rest", label: "休息：轻缓孤独与无聊" }, { key: "interest", label: "兴趣：主要缓解无聊" },
    { key: "explore", label: "探索：新鲜感与独处满足" }, { key: "social", label: "社交：共同活动与陪伴" },
  ], (value) => { action.life_role = value; }, { hint: "正式动作完成时生效；持续生活也会缓慢缓解。你手配的孤独 / 无聊效果优先，不叠加默认完成奖励。" }));
  form.appendChild(selectField("恢复类型", action.recovery_kind || "auto", [
    {key: "auto", label: "沿用动作状态与效果"}, {key: "none", label: "普通活动"},
    {key: "sleep", label: "睡整觉"}, {key: "nap", label: "小睡"},
    {key: "restore", label: "充电、冥想等恢复"},
  ], value => {
    action.recovery_kind = value;
    if (["sleep", "nap", "restore"].includes(value)) action.category = "continuous";
    action.during = action.during || {};
    if (["sleep", "nap"].includes(value)) action.during.state = value === "sleep" ? "sleeping" : "napping";
    else if (["sleeping", "napping"].includes(action.during.state)) action.during.state = "";
    renderActionForm();
  }, {hint: "睡眠类接入作息与唤醒；充电等只按配置恢复精力，不会触发睡眠门禁。恢复量在下方效果中设置，推荐按分钟恢复。"}));

  form.appendChild(
    inputField("动作 ID", action.id, (value) => {
      action.id = value.trim();
    }, { hint: "内部标识，日程和大模型都按它引用动作。建议用英文，例如 sleep、search_web。" }),
  );
  form.appendChild(
    inputField("名称", action.name || "", (value) => (action.name = value), {
      hint: "给她看的中文名，会出现在「你可以执行的动作」列表里。",
    }),
  );
  form.appendChild(
    textareaField("说明", action.description || "", (value) => (action.description = value), {
      hint: "一句话说明这个动作是干什么的。这段文字会直接给大模型看，写得越清楚她越不容易用错。",
      // 内置动作有出厂说明：改乱了可以一键还原（只还原这一栏，不动其它配置）
      onRestore: action.builtin
        ? () => ((ui.defaults.actions || {})[action.id] || {}).description || ""
        : null,
    }),
  );
  const knownGroups = Array.from(
    new Set(actions().map((item) => groupOfAction(item))),
  ).sort();
  form.appendChild(
    comboField("分组", action.group || "", knownGroups, (value) => (action.group = value.trim()), {
      hint:
        "动作库里的归类，随便起名字（下拉里是已有的分组，也可以直接写新的）。" +
        "留空就按用途自动归类。",
      placeholder: "例如 互动",
    }),
  );

  form.appendChild(
    pillsField(
      "动作类型",
      action.category || "instant",
      CATEGORIES,
      (value) => {
        action.category = value;
        renderActionForm();
      },
      { hint: "决定这个动作是「立刻完成」还是「占用一段时间」。" },
    ),
  );
  form.appendChild(
    pillsField(
      "执行层级",
      action.llm_level || "template",
      LLM_LEVELS.filter(item => !["tool", "command"].includes(item.key)
        || ["tool", "command"].includes(action.llm_level)
        || ui.config.world.actions.some(a => a.enabled && ["tool", "command"].includes(a.llm_level))),
      (value) => {
        action.llm_level = value;
        renderActionForm();
      },
      { hint: "决定这个动作使用固定表现还是模型生成。聊天中的工具调用由 AstrBot 原生 Agent 处理。" },
    ),
  );
  form.appendChild(
    pillsField(
      "生效范围",
      action.scope || "global",
      SCOPE_MODES,
      (value) => {
        action.scope = value;
        renderActionForm();
      },
      { hint: "「全局」= 任何地点都能做；「仅特定地点」= 先去指定地点再做，没有可用地点时暂不可执行。" },
    ),
  );
  form.appendChild(
    pillsField(
      "提示词里怎么写它",
      action.desc_mode === "brief" ? "brief" : "full",
      [
        { key: "full", label: "带说明", hint: "在动作清单里写出这条描述（默认）。" },
        {
          key: "brief",
          label: "只写名字",
          hint: "只写「id（名字）」：看一眼就知道干嘛的动作（点头、抱抱、亲亲）用这个，省提示词。",
        },
      ],
      (value) => {
        action.desc_mode = value;
        renderActionForm();
      },
      { hint: "工具型 / 时长由你定 / 只有这个地点才能做这些标记不受影响。" },
    ),
  );
  form.appendChild(
    pillsField(
      "事件中可调用",
      action.event_usable || "auto",
      EVENT_USABLE_MODES,
      (value) => {
        action.event_usable = value;
        // 药丸的选中态是我们自己画的：不重绘就看不到点了哪一项
        renderActionForm();
      },
      {
        hint: "她遇上事时能否为那件事调用这个动作。默认跟随规则：工具 / 指令型可用；也可强制允许或强制禁止。",
      },
    ),
  );
  action.quota = action.quota || { day: 0, week: 0, month: 0 };
  form.appendChild(
    inputField(
      "亲密程度",
      action.intimacy === null || action.intimacy === undefined ? "" : action.intimacy,
      (value) => {
        const text = String(value ?? "").trim();
        action.intimacy = text === "" ? null : num(text, 0);
      },
      {
        hint: "这一步算多亲密的肢体接触（0~1）：做完按它满足「欲求」。留空 = 自动判断。",
        type: "number",
        min: "0",
        max: "1",
        step: "0.1",
        placeholder:
          action.intimacy_effective > 0
            ? `自动（${action.intimacy_effective}）`
            : "自动（不算）",
      },
    ),
  );
  [
    ["day", "每天最多几次"],
    ["week", "每周最多几次"],
    ["month", "每月最多几次"],
  ].forEach(([key, label]) => {
    form.appendChild(
      inputField(
        label,
        num(action.quota[key], 0),
        (value) => (action.quota[key] = num(value, 0)),
        {
          hint: "超出后该动作不写进提示词，排到也会跳过。0 = 不限制；生图类默认每天 5 次、录视频 2 次。",
          type: "number",
          min: "0",
          max: "999",
          step: "1",
        },
      ),
    );
  });
  // 把结果记进状态槽：别的插件的状态（今日穿搭、背包…）就不会说完就忘
  form.appendChild(
    inputField(
      "结果记进状态槽",
      action.state_slot || "",
      (value) => {
        action.state_slot = value.trim();
        renderActionForm();
      },
      {
        hint: "填一个槽名（例如 outfit）就把这个动作的结果存下来，之后每轮提示词都带着；留空 = 不记。",
        placeholder: "outfit",
      },
    ),
  );
  if (action.state_slot) {
    form.appendChild(
      inputField(
        "状态槽的称呼",
        action.state_label || "",
        (value) => (action.state_label = value.trim()),
        { hint: "提示词里怎么叫它，例如「今日穿搭」。留空就用槽名。", placeholder: "今日穿搭" },
      ),
    );
    form.appendChild(
      inputField(
        "状态槽有效期（分钟）",
        num(action.state_ttl_minutes, 0),
        (value) => (action.state_ttl_minutes = num(value, 0)),
        {
          hint: "过期后不再写进提示词。0 = 不过期；「今日穿搭」这类可以填 720（半天）。",
          type: "number",
          min: "0",
          step: "10",
        },
      ),
    );
    form.appendChild(
      checkboxField(
        "用工具整理模型压成一句话再存",
        action.state_summarize === true,
        (value) => (action.state_summarize = value),
        { hint: "返回是一大段时压一下更省上下文；返回本来就短就不用开。" },
      ),
    );
  }
  if (isNodeScoped) {
    form.appendChild(
      pickerField(
        "限定地点",
        action.allowed_nodes || [],
        nodeItems(),
        (chosen) => {
          action.allowed_nodes = chosen;
          renderActionForm();
        },
        {
          hint: "这个动作只在这些地点可用；不选地点时暂不可执行，不会自动变成全局动作。",
          empty: "点击选择地点…",
          renderChips: true,
        },
      ),
    );
  }
  form.appendChild(
    pillsField(
      "目标",
      action.target_type || "none",
      TARGET_TYPES,
      (value) => {
        action.target_type = value;
        renderActionForm();
      },
      { hint: "动作指向谁。指向人的动作会以动作描述的形式发到群里。" },
    ),
  );

  if (isContinuous) {
    const durationBox = el("div", "subsection");
    const durationTitle = el("div", "sub-title");
    durationTitle.appendChild(el("span", "", "持续时间"));
    durationTitle.appendChild(
      tipBox("持续动作要占用多久。可以固定，也可以交给大模型在区间内自己决定（例如小睡多久）。"),
    );
    durationBox.appendChild(durationTitle);
    durationBox.appendChild(
      pillsField(
        "时长由谁决定",
        action.duration_mode || "fixed",
        DURATION_MODES,
        (value) => {
          action.duration_mode = value;
          renderActionForm();
        },
        {},
      ),
    );
    if ((action.duration_mode || "fixed") === "llm") {
      durationBox.appendChild(
        timeField("最短", action.duration_min || 600, (value) => (action.duration_min = value), {
          hint: "大模型给的时长不会短于这个值。",
        }),
      );
      durationBox.appendChild(
        timeField("最长", action.duration_max || 1800, (value) => (action.duration_max = value), {
          hint: "大模型给的时长不会超过这个值，防止她「睡一整天」。",
        }),
      );
    } else {
      durationBox.appendChild(
        timeField("固定时长", action.duration || 600, (value) => (action.duration = value), {
          hint: "每次执行都用这个时长。",
        }),
      );
    }
    durationBox.appendChild(
      inputField(
        "执行期间状态标识",
        action.during.state || "",
        (value) => (action.during.state = value.trim()),
        {
          hint:
            "执行期间她的状态会变成这个标识，会影响群名片文案与状态判断（例如 sleeping、reading）。可留空。",
          placeholder: "例如 sleeping",
        },
      ),
    );
    durationBox.appendChild(
      inputField(
        "执行中名片文案",
        action.nickname_text || "",
        (value) => (action.nickname_text = value.trim()),
        {
          hint: "她做这个动作时群名片显示的文字（例如「做饭中」）。留空则用「状态 → 文案」的兜底映射。",
          placeholder: "例如 做饭中",
        },
      ),
    );
    form.appendChild(durationBox);
  }

  if (action.llm_level === "template") {
    form.appendChild(
      inputField("模板文案", action.template || "", (value) => (action.template = value), {
        hint: "不调大模型时直接发到群里的固定文案。占位符：{bot}=她自己、{user}=目标群友、{node}=当前地点。",
        placeholder: "例如：（伸了个懒腰）",
      }),
    );
  }

  if (isTool) {
    const toolBox = el("div", "subsection");
    const toolTitle = el("div", "sub-title");
    toolTitle.appendChild(el("span", "", "工具设置"));
    toolTitle.appendChild(
      tipBox("参数由工具自己定义。她只需说明想干什么，插件用辅助模型补全，不必手写或配默认值。",
      ),
    );
    toolBox.appendChild(toolTitle);
    toolBox.appendChild(
      pillsField(
        "调用形态",
        action.tool_flow || "simple",
        TOOL_FLOWS,
        (value) => {
          action.tool_flow = value;
          renderActionForm();
        },
        {
          hint: "直接调用 = 把工具结果交回给她说一句；联网检索 = 多条查询词 → 证据 → 可选读正文 → 不够补查。",
        },
      ),
    );
    const currentTools = Array.isArray(action.tool_names) && action.tool_names.length
      ? action.tool_names.slice()
      : action.tool_name
        ? [action.tool_name]
        : [];
    toolBox.appendChild(
      pickerField(
        "使用的工具",
        currentTools,
        toolItems(),
        (chosen) => {
          action.tool_names = chosen;
          action.tool_name = chosen[0] || "";
          renderActionForm();
        },
        {
          hint: "必须选一个 AstrBot 里已注册的工具，没选则跳过。选多个时按顺序调用、结果合并；参数由辅助模型补全。",
          empty: "点击选择工具…",
          renderChips: true,
        },
      ),
    );
    toolBox.appendChild(
      pillsField(
        "工具用法",
        action.tool_mode || "sequence",
        TOOL_MODES,
        (value) => {
          action.tool_mode = value;
          renderActionForm();
        },
        {
          hint: "多工具的用法：按顺序都调 = 全调并合并；依次尝试 = 只用一个、失败换下一个；智能选择 = 辅助模型挑一个。",
        },
      ),
    );
    toolBox.appendChild(toolParamsReference(action, currentTools));
    toolBox.appendChild(fixedParamsEditor(action, currentTools));

    // 工具型动作最容易踩的坑，直接在表单里点出来
    const missingTools = currentTools.filter(
      (name) => !ui.tools.some((item) => item.name === name),
    );
    if (action.enabled === false) {
      // 动作已停用，运行时不会跑，不用提示它缺工具
    } else if (!currentTools.length) {
      toolBox.appendChild(
        el(
          "p",
          "warn-line",
          "⚠ 这是工具型动作，但还没选工具。没有工具的这一步会被直接跳过（日志里会写明原因）。",
        ),
      );
    } else if (missingTools.length) {
      toolBox.appendChild(
        el(
          "p",
          "warn-line",
          `⚠ AstrBot 里现在没有这些工具：${missingTools.join("、")}。这一步会被跳过，请重新选。`,
        ),
      );
    }

    if ((action.tool_flow || "simple") === "search") {
      const searchBox = el("div", "subsection");
      const searchTitle = el("div", "sub-title");
      searchTitle.appendChild(el("span", "", "联网检索设置"));
      searchTitle.appendChild(
        tipBox(
          "她在 intent 里写想查什么，也可给几条 queries 分角度查；" +
            "结果整理成证据交给她，证据里没有的会直说没查到。",
        ),
      );
      searchBox.appendChild(searchTitle);
      searchBox.appendChild(
        pickerField(
          "阅读网页工具（可选）",
          action.reader_tool_names || [],
          toolItems(),
          (chosen) => {
            action.reader_tool_names = chosen;
            // 选完要立刻重画：不然按钮上还是"点击选择工具…"，
            // 再点开时上次选的也没勾上（看起来就像这个字段配不了）
            renderActionForm();
          },
          {
            hint: "能传网址、返回正文的工具（如把网页转成 markdown）。配上后按检索深度抓最靠前的几篇正文；留空只用摘要。",
            empty: "点击选择工具…",
            renderChips: true,
          },
        ),
      );
      searchBox.appendChild(
        pillsField(
          "检索深度",
          action.search_depth || "standard",
          SEARCH_DEPTHS,
          (value) => {
            action.search_depth = value;
            renderActionForm();
          },
        {
          hint: "查询上限：快查只查一轮；标准读前两篇、不够补查一轮；深挖至少三篇、最多补两轮。她只能选更浅的档。",
        },
        ),
      );
      searchBox.appendChild(
        inputField(
          "最多查询条数",
          action.search_max_queries ?? 3,
          (value) => (action.search_max_queries = Math.min(5, Math.max(1, num(value, 3)))),
          {
            hint:
              "她自己一次最多能给几条查询词；没写查询词时，插件会让辅助模型按她的意图翻出一条。",
            type: "number",
            min: 1,
            max: 5,
          },
        ),
      );
      searchBox.appendChild(
        inputField(
          "最多读几篇正文",
          action.search_max_reads ?? 2,
          (value) => (action.search_max_reads = Math.max(0, num(value, 2))),
          { hint: "配了阅读工具才生效；读得越多越慢，也越费工具额度。", type: "number", min: 0, max: 5 },
        ),
      );
      searchBox.appendChild(
        inputField(
          "最多补查几轮",
          action.search_rounds ?? 1,
          (value) => (action.search_rounds = Math.max(0, num(value, 1))),
          {
            hint: "查到的东西太少时，让辅助模型换个角度再查一轮；0 = 不补查。",
            type: "number",
            min: 0,
            max: 3,
          },
        ),
      );
      searchBox.appendChild(
        inputField(
          "搜索主题",
          action.search_topic || "",
          (value) => (action.search_topic = value.trim()),
          {
            hint: "这个动作固定查什么：日程调用且没写意图时用它当查询词。留空则由她按当时处境自己想一句。",
            placeholder: "例如 今日新闻热点",
          },
        ),
      );
      searchBox.appendChild(
        inputField(
          "查询模板（可选）",
          action.search_query_template || "",
          (value) => (action.search_query_template = value.trim()),
          {
            hint: "把主题套成固定格式，占位符 {topic} 与 {date}，例如「{date} 新闻热点」。",
            placeholder: "例如 {date} 新闻热点",
          },
        ),
      );
      searchBox.appendChild(
        pillsField(
          "讲结果时带来源",
          action.search_cite ? "yes" : "no",
          [
            { key: "no", label: "不带", hint: "来源只写进日志与调试输出，群里不出现网址（默认）" },
            { key: "yes", label: "带一条", hint: "允许她在末尾用括号补一条参考链接" },
          ],
          (value) => {
            action.search_cite = value === "yes";
            renderActionForm();
          },
          { hint: "群里通常不想看到一串网址；要核对来源时再打开。" },
        ),
      );
      searchBox.appendChild(
        inputField(
          "查完回落多少好奇",
          num(action.search_satisfy_curiosity ?? 0.3),
          (value) =>
            (action.search_satisfy_curiosity = Math.min(1, Math.max(0, num(value, 0.3)))),
          {
            hint: "查完一次、真拿到东西之后好奇心降多少（默认 0.3）；0 = 不回落",
            type: "number",
            step: "0.05",
          },
        ),
      );
      toolBox.appendChild(searchBox);
    }
    form.appendChild(toolBox);
  }

  if (isCommand) {
    const commandBox = el("div", "subsection");
    const commandTitle = el("div", "sub-title");
    commandTitle.appendChild(el("span", "", "指令设置"));
    commandTitle.appendChild(
      tipBox(
        "她会把「想干什么」交给辅助模型拼成一条指令，再由插件交给对应插件执行，" +
          "然后把那条指令返回的内容交回给她说一句。",
      ),
    );
    commandBox.appendChild(commandTitle);
    commandBox.appendChild(
      inputField(
        "要触发的指令",
        action.trigger_command || "",
        (value) => (action.trigger_command = value.trim().replace(/^\//, "")),
        {
          hint: "别的插件注册的指令名（不用写斜杠），例如 天气、查成分。运行时拼成 /指令 参数 交给它。",
          placeholder: "例如 天气",
        },
      ),
    );
    commandBox.appendChild(
      textareaField(
        "这条指令的参数说明（给模型看）",
        action.trigger_hint || "",
        (value) => (action.trigger_hint = value),
        {
          hint: "写清这条指令要什么参数、怎么给（例如「city：城市名」）。辅助模型只依据这里和她的意图拼参数。",
          rows: 3,
        },
      ),
    );
    if (!(action.trigger_command || "").trim()) {
      commandBox.appendChild(
        el("p", "warn-line", "⚠ 还没填要触发的指令，这个动作运行时会直接跳过。"),
      );
    }
    form.appendChild(commandBox);
  }

  form.appendChild(
    effectsEditor(
      "完成时一次性效果",
      "动作做完立刻生效的数值变化，例如「抱抱 +0.28 心潮」。设值（=）会直接覆盖当前值。",
      action.on_complete.effects,
      (effects) => {
        action.on_complete.effects = effects;
      },
    ),
  );

  if (isContinuous) {
    form.appendChild(
      effectsEditor(
        "每持续 1 分钟的效果",
        "按实际持续时间累加。例如小睡写「精力 增加 0.002」，大模型决定睡 30 分钟就加 0.06，睡 60 分钟就加 0.12。",
        action.on_complete.effects_per_minute,
        (effects) => {
          action.on_complete.effects_per_minute = effects;
        },
        { perMinute: true },
      ),
    );
  }

  const triggerBox = el("div", "subsection");
  const triggerTitle = el("div", "sub-title");
  triggerTitle.appendChild(el("span", "", "完成后"));
  triggerTitle.appendChild(
    tipBox(
      "动作结束后做什么：默认不额外开口；「接着说一句」让大模型把结果讲成人话。" +
        "工具型动作还受全局「工具结果回话」影响。",
    ),
  );
  triggerBox.appendChild(triggerTitle);
  triggerBox.appendChild(
    pillsField(
      "",
      action.on_complete.trigger || "none",
      TRIGGERS,
      (value) => {
        action.on_complete.trigger = value;
        renderActionForm();
      },
      {},
    ),
  );
  if (action.on_complete.trigger === "llm_followup") {
    triggerBox.appendChild(
      textareaField(
        "续说时的提示",
        action.on_complete.prompt_hint || "",
        (value) => (action.on_complete.prompt_hint = value),
        { hint: "告诉大模型怎么处理结果，例如「把搜索结果转成你的见闻，用第一人称」。", rows: 3 },
      ),
    );
  }
  if (action.on_complete.trigger === "schedule") {
    triggerBox.appendChild(
      pickerField(
        "接着执行哪个日程",
        action.on_complete.schedule_id ? [action.on_complete.schedule_id] : [],
        schedules().map((schedule) => ({
          id: schedule.id,
          name: `${schedule.time} ${schedule.id}`,
          desc: (schedule.action_chain || []).map((step) => step.type).join(" → "),
        })),
        (chosen) => {
          action.on_complete.schedule_id = chosen[0] || "";
          renderActionForm();
        },
        { multi: false, hint: "动作完成后立刻执行这个日程里的动作链。", empty: "点击选择日程…" },
      ),
    );
  }
  form.appendChild(triggerBox);

  const advanced = document.createElement("details");
  advanced.className = "raw-json";
  advanced.appendChild(el("summary", "", "高级：前置条件与其它设置"));
  const advancedBody = el("div", "form");
  advancedBody.appendChild(
    pickerField(
      "不允许在这些状态下执行",
      action.preconditions.not_state || [],
      STATES.map((item) => ({ id: item.key, name: item.label, desc: item.key })),
      (chosen) => {
        action.preconditions.not_state = chosen;
        renderActionForm();
      },
      { hint: "例如「睡觉中不要做这个动作」。", empty: "（不限制）" },
    ),
  );
  advancedBody.appendChild(
    inputField(
      "最低精力要求",
      action.preconditions.min_energy ?? "",
      (value) => {
        action.preconditions.min_energy = value === "" ? null : num(value, 0);
      },
      { hint: "精力低于这个值时不允许执行（0~1，留空表示不限制）。", type: "number", step: "0.05" },
    ),
  );
  advancedBody.appendChild(
    selectField("适合开始的时段", action.preconditions.time_window || "any",
      [{key: "any", label: "随时"}, {key: "daytime", label: "白天"}, {key: "night", label: "夜间"}],
      value => {action.preconditions.time_window = value;},
      {hint: "日夜按当前世界的时区和夜晚范围判断。只限制开始时间，已经开始的活动可正常收尾。"}),
  );
  advancedBody.appendChild(
    inputField("优先级", num(action.priority, 5), (value) => (action.priority = num(value, 5)), {
      hint: "数字越大越优先。日程里同时到点时按这个排序。",
      type: "number",
    }),
  );
  advancedBody.appendChild(
    checkboxField(
      "动作会发到群里",
      action.visible !== false,
      (value) => (action.visible = value),
      {
        hint: "关闭表示静默执行（换位置、发呆等）。「单轮」动作例外：目标为群或群友时，生成的话一定发出去。",
      },
    ),
  );
  advancedBody.appendChild(
    checkboxField(
      "可以被打断",
      action.interruptible !== false,
      (value) => (action.interruptible = value),
      { hint: "开着时用户说话可以打断她正在做的事（例如把她叫醒）。" },
    ),
  );
  advanced.appendChild(advancedBody);
  form.appendChild(advanced);
}

/* ---------------- 动作库：卡片网格 + 右侧编辑抽屉 ---------------- */

const ACTION_GROUPS = {
  builtin: "内置",
  interact: "互动",
  express: "表达",
  life: "生活",
  tool: "工具",
  custom: "自定义 / 其它",
};

/** 动作的分组标签：用户可以自己写 `group`，没写就按用途猜一个。 */
function groupOfAction(action) {
  const custom = String(action.group || "").trim();
  if (custom) return custom;
  // 内置动作单独一组：它们不能被删除，放在一起好管理
  if (action.builtin) return ACTION_GROUPS.builtin;
  if (action.llm_level === "tool") return ACTION_GROUPS.tool;
  const id = String(action.id || "");
  if (id === "say" || id === "share") return ACTION_GROUPS.express;
  if (["sleep", "nap", "read", "cook", "stare", "stretch"].includes(id)) {
    return ACTION_GROUPS.life;
  }
  if ((action.target_type || "none") !== "none") return ACTION_GROUPS.interact;
  return ACTION_GROUPS.custom;
}

/** 这个动作是哪个扩展带来的（不是扩展动作就返回空串）。 */
function actionOwnerOf(action) {
  const id = String((action && action.id) || "");
  if (!id) return "";
  const groups = (ui.config && ui.config.extension_actions) || [];
  const hit = groups.find((item) => (item.ids || []).includes(id));
  return hit ? String(hit.name || "") : "";
}

function actionOwnerTitle(name) {
  const groups = (ui.config && ui.config.extension_actions) || [];
  const hit = groups.find((item) => String(item.name || "") === String(name || ""));
  return hit ? String(hit.title || hit.name || "") : String(name || "");
}

function visibleActions() {
  const keyword = String(($("action-search") || {}).value || "").trim().toLowerCase();
  const picked = String(ui.actionGroup || "");
  const filters = ui.actionFilters || {};
  const installed = new Set((ui.tools || []).map((item) => item.name));
  return actions().filter((action) => {
    const owner = actionOwnerOf(action);
    if (picked.startsWith("ext:")) {
      if (owner !== picked.slice(4)) return false;
    } else if (picked.startsWith("group:")) {
      // 原版那一半按分组筛；扩展带来的动作归它自己的那一组
      if (owner || groupOfAction(action) !== picked.slice(6)) return false;
    } else if (picked.startsWith("node:")) {
      // 按地点看：只留限定在这个地点的动作（一个动作可以挂在多个地点上）
      const nodeId = picked.slice(5);
      if (owner || String(action.scope || "") !== "node") return false;
      const owners = (action.allowed_nodes || []).map((id) => String(id || ""));
      if (!owners.includes(nodeId)) return false;
    }
    // 条件筛选：动作上百个以后，靠搜索很难找「哪些还是旧版工具动作」
    const legacy = Boolean(action.legacy) || String(action.kind || "").startsWith("legacy");
    if (filters.virtual && legacy) return false;
    if (filters.legacy && !legacy) return false;
    if (filters.disabled && action.enabled !== false) return false;
    if (!keyword) return true;
    const haystack = [
      action.id,
      action.name,
      action.description,
      actionToolNames(action).join(" "),
      groupOfAction(action),
      actionOwnerTitle(owner),
    ]
      .map((item) => String(item || "").toLowerCase())
      .join(" ");
    return haystack.includes(keyword);
  });
}

/** 左侧分组菜单：原版动作 → 按地点 → 各扩展带来的动作（没装扩展就没有最后一段）。 */
function renderActionMenu() {
  const box = $("action-menu");
  if (!box) return;
  box.innerHTML = "";
  const list = actions();
  const originals = list.filter((action) => !actionOwnerOf(action));
  const counts = new Map();
  originals.forEach((action) => {
    const group = groupOfAction(action);
    counts.set(group, (counts.get(group) || 0) + 1);
  });
  box.appendChild(el("div", "menu-title", "原版动作"));
  box.appendChild(actionMenuItem("", "全部", originals.length));
  Array.from(counts.keys())
    .sort()
    .forEach((group) => {
      const row = el("div", "action-menu-row");
      row.appendChild(actionMenuItem(`group:${group}`, group, counts.get(group)));
      const rename = el("button", "action-group-rename", "✎");
      rename.type = "button";
      rename.title = `重命名分组：${group}`;
      rename.setAttribute("aria-label", `重命名分组：${group}`);
      rename.addEventListener("click", () => renameActionGroup(group));
      row.appendChild(rename);
      box.appendChild(row);
    });

  // 按地点分组：动作库"长在哪儿"一眼能看出来（地点专属动作是生成地图时配的）
  const byNode = new Map();
  originals.forEach((action) => {
    if (String(action.scope || "") !== "node") return;
    (action.allowed_nodes || []).forEach((nodeId) => {
      const key = String(nodeId || "");
      if (!key) return;
      byNode.set(key, (byNode.get(key) || 0) + 1);
    });
  });
  if (byNode.size) {
    box.appendChild(el("div", "menu-title", "按地点"));
    Array.from(byNode.keys())
      .sort((left, right) => nodeLabel(left).localeCompare(nodeLabel(right), "zh"))
      .forEach((nodeId) => {
        box.appendChild(
          actionMenuItem(`node:${nodeId}`, nodeLabel(nodeId), byNode.get(nodeId)),
        );
      });
  }

  const extensions = (ui.config && ui.config.extension_actions) || [];
  const extItems = extensions
    .map((item) => ({
      name: String(item.name || ""),
      title: String(item.title || item.name || ""),
      count: list.filter((action) => actionOwnerOf(action) === String(item.name || "")).length,
    }))
    .filter((item) => item.count > 0);
  if (!extItems.length) return;
  box.appendChild(el("div", "menu-title", "扩展动作"));
  extItems.forEach((item) => {
    box.appendChild(actionMenuItem(`ext:${item.name}`, item.title, item.count));
  });
}

function actionMenuItem(key, label, count) {
  const button = el("button", "action-menu-item", "");
  button.type = "button";
  if (String(ui.actionGroup || "") === key) button.classList.add("active");
  const nameBox = el("span", "grow", label);
  // 分组名可能很长（"插件工具 · 某插件"），截断时鼠标悬停要能看全
  nameBox.title = String(label || "");
  button.appendChild(nameBox);
  button.appendChild(el("span", "muted", String(count)));
  button.addEventListener("click", () => {
    ui.actionGroup = key;
    renderActionGrid();
  });
  return button;
}

function renameActionGroup(group) {
  openFormDialog({
    title: "重命名动作分组",
    values: { name: group },
    fields: [
      { key: "name", label: "分组名称" },
      { key: "merge", label: "同名时合并分组", type: "checkbox" },
    ],
    onSubmit: (values) => {
      const name = String(values.name || "").trim();
      if (!name) throw new Error("分组名称不能为空");
      if (name.length > 80) throw new Error("分组名称不能超过 80 个字符");
      if (name === group) return true;
      const originals = actions().filter((action) => !actionOwnerOf(action));
      if (!values.merge && originals.some((action) => groupOfAction(action) === name)) {
        throw new Error("已有同名分组；勾选「同名时合并分组」后再确定");
      }
      const members = originals.filter((action) => groupOfAction(action) === group);
      if (!members.length) throw new Error("这个分组已不存在，请重新选择");
      members.forEach((action) => { action.group = name; });
      if (ui.actionGroup === `group:${group}`) ui.actionGroup = `group:${name}`;
      if (ui.actionCollapsed.delete(group)) ui.actionCollapsed.add(name);
      markDirty();
      renderActionGrid();
      toast(`已将「${group}」重命名为「${name}」，共 ${members.length} 个动作；保存后生效`);
      return true;
    },
  });
}

/** 动作排序：内置永远在最前，其余按用户选的档位。 */
function sortedActions(list) {
  const mode = String(ui.actionSort || "recent");
  const byName = (a, b) =>
    String(a.name || a.id).localeCompare(String(b.name || b.id), "zh-Hans-CN");
  const rows = list.slice();
  if (mode === "name") {
    rows.sort(byName);
  } else if (mode === "group") {
    rows.sort(
      (a, b) =>
        groupOfAction(a).localeCompare(groupOfAction(b), "zh-Hans-CN") || byName(a, b),
    );
  } else if (mode === "status") {
    rows.sort(
      (a, b) => Number(a.enabled === false) - Number(b.enabled === false) || byName(a, b),
    );
  } else if (mode === "place") {
    // 按地点排序：同一处能做的事排在一起，没限定地点的排最后
    const placeOf = (action) => action.scope === "node"
      ? ((action.allowed_nodes || []).length ? nodeLabel(String(action.allowed_nodes[0])) : "（无可用地点）")
      : "（不限地点）";
    rows.sort(
      (a, b) => placeOf(a).localeCompare(placeOf(b), "zh-Hans-CN") || byName(a, b),
    );
  } else {
    rows.sort((a, b) => num(b.created_at, 0) - num(a.created_at, 0));
  }
  // Array.prototype.sort 是稳定的：再排一次「内置优先」，同组里保持上面的顺序
  rows.sort((a, b) => Number(Boolean(b.builtin)) - Number(Boolean(a.builtin)));
  return rows;
}

/** 卡片上的分组归属：扩展动作按扩展名分，其余按动作自己的分组。 */
function actionSectionName(action) {
  const owner = actionOwnerOf(action);
  if (owner) return `扩展 · ${actionOwnerTitle(owner)}`;
  return groupOfAction(action);
}

/** 批量选择条：只在勾了「批量选择」时出现。 */
function updateActionBulkBar() {
  const bar = $("action-bulk");
  if (!bar) return;
  bar.classList.toggle("hidden", !ui.actionSelectMode);
  if ($("action-select-mode")) {
    $("action-select-mode").classList.toggle("on", Boolean(ui.actionSelectMode));
  }
  const visible = visibleActions();
  if ($("action-bulk-all")) {
    $("action-bulk-all").disabled = visible.length === 0;
    $("action-bulk-all").textContent = visible.length > 1
      ? `全选当前结果（${visible.length}）`
      : "全选当前结果";
  }
  if ($("action-bulk-invert")) $("action-bulk-invert").disabled = visible.length === 0;
  // 选中的动作可能已经被筛掉 / 删掉，这里顺手清一遍
  const ids = new Set(actions().map((item) => String(item.id)));
  Array.from(ui.actionSelected).forEach((id) => {
    if (!ids.has(String(id))) ui.actionSelected.delete(id);
  });
  const count = ui.actionSelected.size;
  if ($("action-bulk-count")) $("action-bulk-count").textContent = `已选 ${count} 个`;
  ["action-bulk-enable", "action-bulk-disable", "action-bulk-group", "action-bulk-delete"].forEach(
    (id) => {
      const button = $(id);
      if (button) button.disabled = count === 0;
    },
  );
}

/**
 * 选中 / 取消选中一个动作（批量模式用）。
 *
 * ``shift`` 时按"当前列表顺序"整段选中——勾几十个动作时，一个个点那个小方框
 * 是最烦的一步。列表顺序取的是当前筛选结果，所见即所选的区间。
 */
function toggleActionSelected(actionId, options = {}) {
  const key = String(actionId);
  const order = visibleActions().map((item) => String(item.id));
  const index = order.indexOf(key);
  if (options.shift && index >= 0 && ui.actionLastIndex != null) {
    const from = Math.min(ui.actionLastIndex, index);
    const to = Math.max(ui.actionLastIndex, index);
    for (let cursor = from; cursor <= to; cursor += 1) {
      ui.actionSelected.add(order[cursor]);
    }
  } else if (ui.actionSelected.has(key)) {
    ui.actionSelected.delete(key);
  } else {
    ui.actionSelected.add(key);
  }
  ui.actionLastIndex = index >= 0 ? index : null;
  markDirty();
  renderActionGrid();
}

/** 批量改状态：启用 / 停用一批动作。 */
function setSelectedActionsEnabled(enabled) {
  if (!ui.actionSelected.size) return;
  let changed = 0;
  actions().forEach((action) => {
    if (!ui.actionSelected.has(String(action.id))) return;
    // 扩展带来的动作由扩展自己管开关，这里跳过，免得"改了又变回去"
    if (actionOwnerOf(action)) return;
    if (action.enabled !== enabled) changed += 1;
    action.enabled = enabled;
  });
  markDirty();
  renderActionGrid();
  toast(changed ? `已${enabled ? "启用" : "停用"} ${changed} 个动作` : "选中的动作没有需要改的");
}

/** 一次开启 / 停用全部随插件附带的默认动作；核心动作和用户自己加的动作不动。 */
async function setDefaultActionsEnabled(enabled) {
  const shipped = new Set(Object.keys((ui.defaults && ui.defaults.actions) || {}));
  const core = new Set((ui.defaults && ui.defaults.core_actions) || []);
  if (!shipped.size) {
    toast("没有可用的默认动作清单");
    return;
  }
  const targets = actions().filter(
    (action) =>
      shipped.has(String(action.id))
      && !core.has(String(action.id))
      && !actionOwnerOf(action),
  );
  const affected = targets.filter((action) => Boolean(action.enabled) !== enabled);
  if (!affected.length) {
    toast(enabled ? "默认动作已经全部开着" : "默认动作已经全部停着");
    return;
  }
  const ok = await confirmDialog({
    title: enabled ? "启用全部默认动作" : "停用全部默认动作",
    message: enabled
      ? `会打开 ${affected.length} 个随插件附带的默认动作；说话 / 移动 / 睡觉等核心动作本来就开着，用户自己加的动作不受影响。`
      : `会关掉 ${affected.length} 个随插件附带的默认动作；核心动作和用户自己加的动作不受影响。`,
    confirmText: enabled ? "全部启用" : "全部停用",
  });
  if (!ok) return;
  let changed = 0;
  targets.forEach((action) => {
    if (Boolean(action.enabled) === enabled) return;
    action.enabled = enabled;
    changed += 1;
  });
  markDirty();
  renderActionGrid();
  await saveAll();
  toast(`已${enabled ? "启用" : "停用"} ${changed} 个默认动作`);
}

/** 批量改分组：直接写 group 字段（留空 = 回到自动归类）。 */
async function setSelectedActionsGroup() {
  if (!ui.actionSelected.size) return;
  const known = Array.from(new Set(actions().map((item) => groupOfAction(item)))).sort();
  openFormDialog({
    title: "把这些动作归到哪个分组？",
    hint: "分组只影响动作库里的归类，不影响她做什么；选「不分组」就回到按用途自动归类。",
    fields: [
      {
        key: "group",
        label: "分组",
        type: "select",
        options: [
          { value: "", label: "（不分组：按用途自动归类）" },
          ...known.map((item) => ({ value: item, label: item })),
        ],
      },
    ],
    onSubmit: (values) => {
      const group = String(values.group || "").trim();
      let changed = 0;
      actions().forEach((action) => {
        if (!ui.actionSelected.has(String(action.id))) return;
        if (actionOwnerOf(action)) return;
        action.group = group;
        changed += 1;
      });
      markDirty();
      renderActionGrid();
      toast(changed ? `已把 ${changed} 个动作归到「${group || "自动"}」` : "没有可改的动作");
      return true;
    },
  });
}

/** 批量删除（内置与扩展动作删不掉，会明说）。 */
async function deleteSelectedActions() {
  if (!ui.actionSelected.size) return;
  const picked = actions().filter((action) => ui.actionSelected.has(String(action.id)));
  const removable = picked.filter((action) => !action.builtin && !actionOwnerOf(action));
  if (!removable.length) {
    toast("选中的都是内置或扩展动作，删不掉（可以停用）");
    return;
  }
  const ok = await confirmDialog({
    title: `删除 ${removable.length} 个动作？`,
    message:
      "这些动作会被从动作库里删掉。想暂时不让她做，改用「停用」更好。" +
      (removable.length < picked.length
        ? `\n其中 ${picked.length - removable.length} 个是内置 / 扩展动作，会自动跳过。`
        : ""),
    confirmText: "删除",
  });
  if (!ok) return;
  const ids = new Set(removable.map((action) => String(action.id)));
  ui.config.world.actions = actions().filter((action) => !ids.has(String(action.id)));
  ids.forEach((id) => ui.actionSelected.delete(id));
  markDirty();
  renderActionGrid();
  renderMap();
  toast(`已删除 ${ids.size} 个动作`);
}

function renderActionGrid() {
  renderActionMenu();
  const grid = $("action-grid");
  grid.innerHTML = "";
  const list = sortedActions(visibleActions());
  const selected = ui.actionSelected.size;
  $("action-count").textContent =
    `共 ${actions().length} 个动作，当前显示 ${list.length} 个` +
    (ui.actionSelectMode ? `，已选 ${selected} 个` : "");
  updateActionBulkBar();
  if (!list.length) {
    grid.appendChild(el("p", "muted", actions().length ? "没有匹配的动作。" : "还没有动作。"));
    renderActionTable([]);
    applyActionView();
    return;
  }
  // 表头只在"卡片 + 没按某一组筛"时出现：按组看的时候，左边菜单已经说明了分组
  const showHeaders =
    readActionView() === "cards" && !String(ui.actionGroup || "").startsWith("group:");
  let lastSection = "";
  list.forEach((action) => {
    if (showHeaders) {
      const section = actionSectionName(action);
      if (section !== lastSection) {
        lastSection = section;
        const count = list.filter((item) => actionSectionName(item) === section).length;
        const head = el("button", "action-group-head", "");
        head.type = "button";
        head.title = ui.actionCollapsed.has(section) ? "展开这一组" : "收起这一组";
        head.appendChild(el("span", "grow", section));
        head.appendChild(el("span", "muted", `${count} 个`));
        head.appendChild(
          el("span", "muted", ui.actionCollapsed.has(section) ? "▸" : "▾"),
        );
        head.addEventListener("click", () => {
          if (ui.actionCollapsed.has(section)) ui.actionCollapsed.delete(section);
          else ui.actionCollapsed.add(section);
          renderActionGrid();
        });
        grid.appendChild(head);
      }
      if (ui.actionCollapsed.has(section)) return;
    }
    grid.appendChild(actionCard(action));
  });
  renderActionTable(list);
  applyActionView();
}

/* ---------------- 动作库：表格视图（和卡片看的是同一份数据） ---------------- */

function readActionView() {
  try {
    return window.localStorage.getItem(ACTION_VIEW_KEY) === "table" ? "table" : "cards";
  } catch (error) {
    return "cards";
  }
}

function applyActionView() {
  const table = ui.actionView === "table";
  const grid = $("action-grid");
  const wrap = $("action-table-wrap");
  if (grid) grid.classList.toggle("hidden", table);
  if (wrap) wrap.classList.toggle("hidden", !table);
  if ($("action-view-cards")) $("action-view-cards").classList.toggle("on", !table);
  if ($("action-view-table")) $("action-view-table").classList.toggle("on", table);
  try {
    window.localStorage.setItem(ACTION_VIEW_KEY, table ? "table" : "cards");
  } catch (error) {
    /* 记不住就记不住，不影响用 */
  }
}

function actionDurationText(action) {
  const seconds = num(action.duration, 0) || num(action.duration_max, 0);
  if (action.category !== "continuous") return "—";
  if (!seconds) return "由模型决定";
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}

function renderActionTable(list) {
  const body = $("action-table-body");
  if (!body) return;
  body.innerHTML = "";
  if (!list.length) {
    const row = el("tr");
    const cell = el("td", "muted", actions().length ? "没有匹配的动作。" : "还没有动作。");
    cell.colSpan = 7;
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  list.forEach((action) => {
    const owner = actionOwnerOf(action);
    const row = el("tr");
    if (action.enabled === false) row.classList.add("off");

    // 动作名 + id
    const nameCell = el("td", "cell-name", action.name || action.id);
    if (ui.actionSelectMode) {
      const pick = document.createElement("input");
      pick.type = "checkbox";
      pick.className = "action-pick";
      pick.title = "选中这个动作（批量操作）";
      pick.checked = ui.actionSelected.has(String(action.id));
      pick.addEventListener("click", (event) => event.stopPropagation());
      pick.addEventListener("change", (event) =>
        toggleActionSelected(action.id, { shift: event.shiftKey }),
      );
      nameCell.insertBefore(pick, nameCell.firstChild);
    }
    nameCell.appendChild(el("small", "", action.id));
    row.appendChild(nameCell);

    // 类别：把卡片上那几个 badge 平铺成两小行
    const kind = el("td");
    kind.appendChild(el("div", "", action.category === "continuous" ? "持续动作" : "瞬间动作"));
    const flags = [
      action.llm_level === "tool" ? "工具型" : "",
      action.builtin ? "内置" : "",
      owner ? "扩展" : "",
    ].filter(Boolean);
    if (flags.length) kind.appendChild(el("small", "muted", flags.join(" · ")));
    row.appendChild(kind);

    // 范围
    row.appendChild(
      el(
        "td",
        "",
        action.scope === "node"
          ? `限定 ${(action.allowed_nodes || []).length} 个地点`
          : owner
            ? `来自 ${actionOwnerTitle(owner)}`
            : "全局",
      ),
    );

    row.appendChild(el("td", "", actionDurationText(action)));

    const toolNames = actionToolNames(action);
    row.appendChild(el("td", toolNames.length ? "" : "muted", toolNames.join("、") || "—"));

    const stateCell = el("td");
    stateCell.appendChild(
      action.enabled === false
        ? el("span", "badge off", "已停用")
        : el("span", "badge on", "启用中"),
    );
    row.appendChild(stateCell);

    // 操作：和卡片右下角是同一组按钮
    const actionsCell = el("td", "col-actions");
    const box = el("div", "row-actions");
    const edit = el("button", "icon-btn", "✎");
    edit.type = "button";
    edit.title = "编辑";
    edit.addEventListener("click", () => openActionDrawer(action.id));
    const copy = el("button", "icon-btn", "⧉");
    copy.type = "button";
    copy.title = "复制这个动作";
    copy.addEventListener("click", () => copyAction(action.id));
    const remove = el("button", "icon-btn danger", "🗑");
    remove.type = "button";
    remove.title = owner
      ? "扩展带来的动作不能删（卸掉扩展就没了）"
      : action.builtin
        ? "内置动作只能停用、不能删除"
        : "删除";
    if (action.builtin || owner) {
      remove.disabled = true;
      remove.classList.add("disabled");
    }
    remove.addEventListener("click", () => deleteAction(action.id));
    box.appendChild(edit);
    box.appendChild(copy);
    box.appendChild(remove);
    actionsCell.appendChild(box);
    row.appendChild(actionsCell);

    row.addEventListener("click", (event) => {
      if (event.target.closest("button, input, select, a")) return;
      // 批量模式下整行就是"勾选框"：不用去点那个小方框
      if (ui.actionSelectMode) {
        toggleActionSelected(action.id, { shift: event.shiftKey });
        return;
      }
      openActionDrawer(action.id);
    });
    body.appendChild(row);
  });
}

function actionCard(action) {
  const card = el("div", "action-card");
  card.tabIndex = 0;
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", `${action.name || action.id}，按回车编辑`);
  card.addEventListener("keydown", (event) => {
    if (event.target === card && event.key === "Enter") {
      event.preventDefault();
      if (ui.actionSelectMode) toggleActionSelected(action.id);
      else openActionDrawer(action.id);
    }
  });
  if (action.enabled === false) card.classList.add("off");
  // 扩展带来的动作由扩展自己在它的设置里管：这里不给删、也不给停用，
  // 不然"停用了"下次加载又冒出来，用户会以为开关坏了。
  const owner = actionOwnerOf(action);

  const head = el("div", "card-head");
  if (ui.actionSelectMode) {
    const pick = document.createElement("input");
    pick.type = "checkbox";
    pick.className = "action-pick";
    pick.title = "选中这个动作，下面可以批量启用 / 停用 / 改分组 / 删除";
    pick.checked = ui.actionSelected.has(String(action.id));
    pick.addEventListener("click", (event) => event.stopPropagation());
    pick.addEventListener("change", (event) =>
      toggleActionSelected(action.id, { shift: event.shiftKey }),
    );
    head.appendChild(pick);
  }
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = action.enabled !== false;
  toggle.title = owner
    ? "扩展带来的动作：开关在扩展自己的那一页"
    : "停用后等于她根本没有这个动作";
  if (owner) {
    toggle.disabled = true;
    toggle.classList.add("disabled");
  }
  toggle.addEventListener("click", (event) => event.stopPropagation());
  toggle.addEventListener("change", () => {
    action.enabled = toggle.checked;
    markDirty();
    renderActionGrid();
  });
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", `启用${action.name || action.id}`);
  head.appendChild(toggle);
  head.appendChild(el("span", "card-name", action.name || action.id));
  if (action.category === "continuous") head.appendChild(el("span", "badge", "持续"));
  if (action.idle) head.appendChild(el("span", "badge", "闲置生活"));
  if (action.llm_level === "tool") head.appendChild(el("span", "badge", "工具"));
  if (action.builtin) head.appendChild(el("span", "badge", "内置"));
  if (action.import_source === "tool_import") head.appendChild(el("span", "badge", "导入"));
  if (owner) head.appendChild(el("span", "badge", "扩展"));
  card.appendChild(head);

  const meta = el("div", "card-meta");
  meta.appendChild(el("span", "", groupOfAction(action)));
  if (owner) meta.appendChild(el("span", "", `来自扩展：${actionOwnerTitle(owner)}`));
  meta.appendChild(
    el(
      "span",
      "",
      action.scope === "node"
        ? `限定 ${(action.allowed_nodes || []).length} 个地点`
        : "全局",
    ),
  );
  const toolNames = actionToolNames(action);
  if (toolNames.length) meta.appendChild(el("span", "", `工具：${toolNames.join("、")}`));
  if (action.enabled === false) meta.appendChild(el("span", "badge", "已停用"));
  card.appendChild(meta);
  card.appendChild(el("div", "card-desc", action.description || describeAction(action)));

  const tools = el("div", "card-actions");
  const copy = el("button", "icon-btn", "⧉");
  copy.type = "button";
  copy.title = "复制这个动作";
  copy.addEventListener("click", (event) => {
    event.stopPropagation();
    copyAction(action.id);
  });
  const edit = el("button", "icon-btn", "✎");
  edit.type = "button";
  edit.title = "编辑";
  edit.addEventListener("click", (event) => {
    event.stopPropagation();
    openActionDrawer(action.id);
  });
  const remove = el("button", "icon-btn danger", "🗑");
  remove.type = "button";
  remove.title = owner
    ? "扩展带来的动作不能删（卸掉扩展就没了）"
    : action.builtin
      ? "内置动作只能停用、不能删除（关掉左上角的开关即可）"
      : "删除";
  if (action.builtin || owner) {
    remove.disabled = true;
    remove.classList.add("disabled");
  }
  remove.addEventListener("click", (event) => {
    event.stopPropagation();
    deleteAction(action.id);
  });
  tools.appendChild(copy);
  tools.appendChild(edit);
  tools.appendChild(remove);
  card.appendChild(tools);

  card.addEventListener("click", (event) => {
    if (event.target.closest("button, input, select, a")) return;
    // 批量模式下点卡片任意空白处就是选中：以前只能瞄准左上角那个小方框
    if (ui.actionSelectMode) {
      toggleActionSelected(action.id, { shift: event.shiftKey });
      return;
    }
    openActionDrawer(action.id);
  });
  return card;
}

function openActionDrawer(actionId) {
  const action = actions().find((item) => item.id === actionId);
  if (!action) return;
  ui.selectedAction = actionId;
  ui.actionDraftId = actionId;
  // 编辑的是一份草稿：点「取消」就丢掉，点「保存」才写回列表
  ui.actionDraft = JSON.parse(JSON.stringify(action));
  $("action-title").textContent = `动作属性：${action.name || action.id}`;
  $("action-drawer").classList.remove("hidden");
  $("drawer-backdrop").classList.remove("hidden");
  renderActionForm();
}

function closeActionDrawer() {
  $("action-drawer").classList.add("hidden");
  $("drawer-backdrop").classList.add("hidden");
  ui.actionDraft = null;
  ui.actionDraftId = "";
}

function saveActionDraft() {
  if (!ui.actionDraft) return false;
  const draft = ui.actionDraft;
  draft.id = String(draft.id || "").trim();
  if (!draft.id) {
    toast("动作 ID 不能为空");
    return false;
  }
  const list = actions();
  const index = list.findIndex((item) => item.id === ui.actionDraftId);
  const duplicated = list.some((item) => item.id === draft.id && item !== list[index]);
  if (duplicated) {
    toast(`已经有一个叫 ${draft.id} 的动作了，换个 ID`);
    return false;
  }
  if (index < 0) {
    list.push(draft);
  } else {
    list[index] = draft;
  }
  markDirty();
  closeActionDrawer();
  renderActionGrid();
  renderMap();
  return true;
}

function copyAction(actionId) {
  const source = actions().find((item) => item.id === actionId);
  if (!source) return;
  let id = `${source.id}_copy`;
  let index = 2;
  while (actions().some((item) => item.id === id)) {
    id = `${source.id}_copy${index++}`;
  }
  const clone = JSON.parse(JSON.stringify(source));
  clone.id = id;
  clone.name = `${source.name || source.id}（副本）`;
  // 复制出来的是她自己的动作：把「内置」标记摘掉，否则副本会被当成内置动作（删不掉）
  clone.builtin = false;
  clone.created_at = Date.now();
  actions().push(clone);
  markDirty();
  renderActionGrid();
  openActionDrawer(id);
}

async function deleteAction(actionId) {
  const action = actions().find((item) => item.id === actionId);
  if (!action) return;
  if (action.builtin) {
    toast("内置动作不能删除，用卡片左上角的开关停用就行");
    return;
  }
  const ok = await confirmDialog({
    title: "删除这个动作？",
    message:
      `「${action.name || action.id}」会被从动作库里删掉。` +
      "如果只是暂时不想让她做，用卡片左上角的开关停用就好。",
    confirmText: "删除",
  });
  if (!ok) return;
  ui.config.world.actions = actions().filter((item) => item.id !== actionId);
  if (ui.selectedAction === actionId) ui.selectedAction = "";
  markDirty();
  renderActionGrid();
  renderMap();
}

/** 动作库的 JSON 直接编辑：批量改 / 跨实例搬运用。 */
/** 清除旧版（工具 / 指令型）动作：先预览「删哪些、涉及哪些分组」，确认后再真删。 */
async function purgeLegacyActions() {
  try {
    const preview = await apiPost("actions/purge-legacy", {});
    const info = preview.preview || {};
    const count = Number(info.count || 0);
    if (!count) {
      toast(preview.note || "没有旧版动作，不用清");
      return;
    }
    const bits = [`将删除 ${count} 个旧版动作`];
    (info.actions || []).slice(0, 6).forEach((item) => {
      bits.push(`${item.name}（${item.id}）${item.group ? `·${item.group}` : ""}`);
    });
    if (count > 6) bits.push(`…还有 ${count - 6} 个`);
    if ((info.groups || []).length) {
      bits.push(`涉及分组：${info.groups.join("、")}`);
    }
    bits.push("分组里没有别的动作时，分组也会一起消失；删除不可撤销。");
    const ok = await confirmDialog({
      title: "清除旧版动作",
      message: bits.join("；"),
      confirmText: "全部删除",
    });
    if (!ok) return;
    const result = await apiPost("actions/purge-legacy", { confirm: true });
    ui.config = await apiGet("config");
    renderActionMenu();
    renderActionGrid();
    toast(result.note || `已清除 ${result.removed || 0} 个旧版动作`);
  } catch (error) {
    toast(error.message || "清除失败");
  }
}

async function editActionsJson() {
  const json = JSON.stringify(actions(), null, 2);
  openFormDialog({
    title: "动作 JSON",
    hint: "整段替换动作列表。保存时会做一遍校验：必须是数组、每个动作要有唯一的 id。",
    wide: true,
    fields: [{ key: "json", label: "动作（JSON 数组）", type: "textarea", value: json, rows: 18 }],
    onSubmit: (values) => {
      let parsed = null;
      try {
        parsed = JSON.parse(values.json || "[]");
      } catch (error) {
        toast(`JSON 格式不对：${error.message}`);
        return false;
      }
      if (!Array.isArray(parsed)) {
        toast("最外层必须是一个数组");
        return false;
      }
      const ids = new Set();
      for (const item of parsed) {
        if (!item || typeof item !== "object" || !String(item.id || "").trim()) {
          toast("每个动作都必须有 id");
          return false;
        }
        const id = String(item.id).trim();
        if (ids.has(id)) {
          toast(`动作 id 重复：${id}`);
          return false;
        }
        ids.add(id);
      }
      ui.config.world.actions = parsed;
      markDirty();
      renderActionGrid();
      renderMap();
      toast(`已替换为 ${parsed.length} 个动作（记得点右上角保存）`);
      return true;
    },
  });
}

function addAction() {
  const id = `action_${Date.now().toString(36).slice(-4)}`;
  actions().push({
    id,
    name: "新动作",
    description: "",
    category: "instant",
    llm_level: "template",
    scope: "global",
    target_type: "none",
    visible: false,
    interruptible: true,
    enabled: true,
    created_at: Date.now(),
    duration_mode: "fixed",
    duration: 600,
    duration_min: 600,
    duration_max: 1800,
    template: "",
    params: {},
    preconditions: {},
    on_complete: { trigger: "none", effects: {}, effects_per_minute: {} },
    during: {},
  });
  markDirty();
  renderActionGrid();
  openActionDrawer(id);
}

/* ---------------- 动作库：从 AstrBot 的工具一键导入 ---------------- */

/** 这个工具已经做成了哪些动作（导入弹窗里标「已导入」用）。 */
function toolImportedActions(tool) {
  const names = (tool && tool.action_names) || [];
  return names.filter(Boolean);
}

function openImportModal() {
  const pickable = (ui.tools || []).filter((tool) => String(tool.name || "").trim());
  if (!pickable.length) {
    toast("AstrBot 现在没有注册任何工具（装个工具插件再看）");
    return;
  }
  ui.importState = { chosen: new Set(), group: "", keyword: "", preview: null, busy: false };
  $("import-naming").value = "auto";
  $("import-group-mode").value = "source";
  $("import-scope").value = "global";
  $("import-duplicate").value = "skip";
  $("import-enabled").checked = true;
  $("import-visible").checked = true;
  $("import-group-name").value = "";
  $("import-search").value = "";
  $("import-preview").classList.add("hidden");
  $("import-preview").innerHTML = "";
  $("import-status").textContent = "";
  $("import-nodes").innerHTML = "";
  renderImportNodeOptions();
  renderImportGroupFilter();
  syncImportOptionVisibility();
  renderImportList();
  $("import-modal").classList.remove("hidden");
}

function closeImportModal() {
  $("import-modal").classList.add("hidden");
  ui.importState = null;
}

/** 「只在指定地点」时列出当前地图里的地点。 */
function renderImportNodeOptions() {
  const select = $("import-nodes");
  if (!select) return;
  const zoneNames = {};
  (zones() || []).forEach((zone) => {
    zoneNames[zone.id] = zone.name || zone.id;
  });
  select.innerHTML = "";
  (nodes() || []).forEach((node) => {
    const option = document.createElement("option");
    option.value = String(node.id);
    option.textContent = `${node.name || node.id}（${zoneNames[zoneOfNode(node)] || "未分组"}）`;
    select.appendChild(option);
  });
}

/** 工具来源下拉：官方 / 每个插件一组。 */
function renderImportGroupFilter() {
  const select = $("import-group");
  if (!select) return;
  const groups = Array.from(
    new Set(
      (ui.tools || []).map((tool) =>
        tool.source === "official" ? "官方工具" : `插件 · ${tool.plugin || "其它"}`,
      ),
    ),
  ).sort();
  select.innerHTML = "";
  select.appendChild(option("", "全部来源"));
  groups.forEach((group) => select.appendChild(option(group, group)));
  select.value = groups.includes(ui.importState?.group) ? ui.importState.group : "";
  ui.importState.group = select.value;
}

function importToolGroup(tool) {
  return tool.source === "official"
    ? "官方工具"
    : `插件 · ${String(tool.plugin || "").trim() || "其它"}`;
}

function visibleImportTools() {
  const state = ui.importState;
  if (!state) return [];
  const keyword = String(state.keyword || "").trim().toLowerCase();
  return (ui.tools || [])
    .filter((tool) => String(tool.name || "").trim())
    .filter((tool) => {
      if (state.group && importToolGroup(tool) !== state.group) return false;
      if (!keyword) return true;
      const haystack = [
        tool.name,
        tool.description,
        tool.plugin,
        tool.source === "official" ? "官方" : "",
      ]
        .map((item) => String(item || "").toLowerCase())
        .join(" ");
      return haystack.includes(keyword);
    })
    .sort((a, b) =>
      String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN"),
    );
}

function renderImportList() {
  const state = ui.importState;
  const box = $("import-list");
  if (!state || !box) return;
  box.innerHTML = "";
  const list = visibleImportTools();
  let lastGroup = "";
  list.forEach((tool) => {
    const group = importToolGroup(tool);
    if (group !== lastGroup) {
      lastGroup = group;
      box.appendChild(el("div", "pick-group", group));
    }
    const row = el("label", "pick-row");
    const nameCell = el("div", "pick-name");
    const pick = document.createElement("input");
    pick.type = "checkbox";
    pick.checked = state.chosen.has(tool.name);
    pick.addEventListener("change", () => {
      if (pick.checked) state.chosen.add(tool.name);
      else state.chosen.delete(tool.name);
      state.preview = null;
      renderImportList();
    });
    nameCell.appendChild(pick);
    nameCell.appendChild(el("span", "", tool.name));
    const imported = toolImportedActions(tool);
    if (imported.length) {
      const badge = el("span", "badge", "已导入");
      badge.title = `已经做成动作：${imported.join("、")}`;
      nameCell.appendChild(badge);
    }
    if (isSelfSendTool(tool.name)) {
      const warn = el("span", "badge off", "直发工具");
      warn.title = "直接把消息发到会话的工具：导入时会被跳过（它绕过回复管线）";
      nameCell.appendChild(warn);
    }
    const params = toolParamRows(tool);
    row.appendChild(nameCell);
    row.appendChild(
      el(
        "div",
        "pick-desc",
        (imported.length ? `已导入：${imported.join("、")}。` : "") +
          `${params.length ? `${params.length} 个参数` : "不需要参数"} · ` +
          (tool.description || "（没有说明）"),
      ),
    );
    box.appendChild(row);
  });
  if (!list.length) box.appendChild(el("p", "muted", "没有匹配的工具。"));
  const chosen = state.chosen.size;
  $("import-count").textContent = `共 ${list.length} 个，已选 ${chosen} 个`;
}

/** 分组名 / 地点选择只在对应档位出现。 */
function syncImportOptionVisibility() {
  const mode = $("import-group-mode").value;
  const scope = $("import-scope").value;
  $("import-group-name-field").classList.toggle("hidden", mode !== "fixed");
  $("import-nodes-field").classList.toggle("hidden", scope !== "node");
}

function importOptions() {
  const scope = $("import-scope").value;
  const speak = $("import-visible").checked;
  return {
    naming: $("import-naming").value,
    group_mode: $("import-group-mode").value,
    group: $("import-group-name").value.trim(),
    scope,
    node_ids: Array.from($("import-nodes").selectedOptions || []).map(
      (item) => item.value,
    ),
    duplicate: $("import-duplicate").value,
    enabled: $("import-enabled").checked,
    visible: speak,
    followup: speak,
    use_model: $("import-naming").value === "llm",
    skip_self_send: true,
  };
}

function renderImportPreview(payload) {
  const box = $("import-preview");
  box.innerHTML = "";
  box.classList.remove("hidden");
  const drafts = payload.drafts || [];
  const warnings = payload.warnings || [];
  if (drafts.length) {
    const table = el("table", "data-table compact");
    const headRow = el("tr");
    ["动作名", "分组", "工具", "参数", "说明"].forEach((text) =>
      headRow.appendChild(el("th", "", text)),
    );
    const thead = el("thead");
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = el("tbody");
    drafts.slice(0, 60).forEach((draft) => {
      const row = el("tr");
      const nameCell = el("td", "cell-name", draft.name || draft.id);
      nameCell.appendChild(el("small", "", draft.id));
      row.appendChild(nameCell);
      row.appendChild(el("td", "", draft.group || "（自动归类）"));
      row.appendChild(el("td", "", (draft.tool_names || []).join("、")));
      row.appendChild(el("td", "", draft.param_summary || ""));
      row.appendChild(el("td", "muted", draft.description || ""));
      tbody.appendChild(row);
    });
    table.appendChild(tbody);
    box.appendChild(table);
    if (drafts.length > 60) {
      box.appendChild(el("p", "muted", `（预览只显示前 60 个，一共 ${drafts.length} 个）`));
    }
  } else {
    box.appendChild(el("p", "muted", "按当前选择没有要新建的动作。"));
  }
  if (warnings.length) {
    const list = el("ul", "import-warnings");
    warnings.slice(0, 10).forEach((text) => list.appendChild(el("li", "", text)));
    if (warnings.length > 10) {
      list.appendChild(el("li", "", `…另有 ${warnings.length - 10} 条提示`));
    }
    box.appendChild(list);
  }
}

/** 预览 / 导入都走同一条接口，只是 dry_run 不同。 */
async function runToolImport(dryRun) {
  const state = ui.importState;
  if (!state) return;
  const names = Array.from(state.chosen);
  if (!names.length) {
    toast("先勾几个工具");
    return;
  }
  const button = dryRun ? $("import-preview-btn") : $("import-run");
  const label = button.textContent;
  button.disabled = true;
  $("import-status").textContent = dryRun ? "正在算草稿…" : "正在导入…";
  try {
    if (!dryRun && ui.dirty) {
      // 导入是"后端直接写盘"的：没保存的改动会被重新读回来的配置盖掉，先提醒一句
      const ok = await confirmDialog({
        title: "动作库里还有没保存的改动",
        message:
          "导入工具会重新读取后端保存的世界配置，没保存的改动会被盖掉。" +
          "建议先保存，再导入。",
        confirmText: "先保存再导入",
      });
      if (!ok) {
        $("import-status").textContent = "已取消（先保存改动再试）";
        return;
      }
      await saveAll();
    }
    const payload = await apiPost("tools/import", {
      tools: names,
      options: importOptions(),
      dry_run: Boolean(dryRun),
    });
    if (payload && payload.ok === false) {
      throw new Error(payload.message || payload.error || "导入失败");
    }
    if (dryRun) {
      state.preview = payload;
      renderImportPreview(payload);
      $("import-status").textContent = `预览完成：${(payload.drafts || []).length} 个动作`;
      return;
    }
    state.preview = payload;
    const created = Number(payload.created || 0);
    const updated = Number(payload.updated || 0);
    const skipped = (payload.skipped || []).length;
    const already = (payload.already || []).length;
    // 配置已经由后端写盘并热加载：整页重新拉一份，界面跟着刷新
    ui.actionSelected = new Set();
    await loadAll();
    closeImportModal();
    const bits = [`新增 ${created} 个`];
    if (updated) bits.push(`更新 ${updated} 个`);
    if (skipped) bits.push(`跳过 ${skipped} 个`);
    if (already) bits.push(`已存在 ${already} 个`);
    showActionBanner(`工具导入完成：${bits.join("，")}。文件已保存并生效，可在动作库里继续调整。`);
    toast(`导入完成：${bits.join("，")}`);
  } catch (error) {
    $("import-status").textContent = `失败：${error.message || error}`;
    toast(`导入失败：${error.message || error}`);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

/** 动作库顶部的黄色横幅（导入完成 / 有问题时用）。 */
function showActionBanner(message, kind = "info") {
  const banner = $("action-banner");
  if (!banner) return;
  banner.textContent = message;
  banner.classList.remove("hidden");
  banner.classList.toggle("warn", kind === "warn");
}

/* ================================================================== */
/* 日程                                                                */
/* ================================================================== */

/** 这条日程的落点写成名字（勾组 / 勾某个会话都认）；没勾就是"各自跑"。 */
function scheduleScopeNames(schedule) {
  const picked = (schedule && schedule.sessions) || [];
  if (!picked.length) return "每个会话各自跑";
  const options = scopeOptions({ withMembers: true });
  const byValue = new Map(options.map((item) => [item.value, item.label]));
  return picked.map((id) => byValue.get(id) || id).join("、");
}

function renderScheduleList() {
  const list = $("schedule-list");
  list.innerHTML = "";
  const auto = ((ui.config && ui.config.schedules) || {}).auto || {};
  if (auto.enabled) {
    const banner = el("div", "list-item");
    banner.appendChild(
      el(
        "div",
        "list-main",
        `自动生成已开：每天 ${num(auto.per_day, 2)} 条一次性安排`
          + `（${num(auto.hour, 8)} 点之后排），做完自动删`,
      ),
    );
    list.appendChild(banner);
  }
  schedules().forEach((schedule) => {
    const item = el("div", "list-item");
    if (schedule.id === ui.selectedSchedule) item.classList.add("selected");
    const info = el("div", "list-main");
    // 一行给"什么时候触发"，一行给"做什么"：动作显示名字，不再只写 walk_to / stretch 这种 id
    const head = el("div", "schedule-row-head");
    const clock = el("span", `schedule-time${schedule.enabled === false ? " off" : ""}`, schedule.time);
    head.appendChild(clock);
    const scheduleName = String(schedule.name || "").trim() || schedule.id;
    head.appendChild(el("span", "schedule-name", scheduleName));
    if (schedule.once) head.appendChild(el("span", "badge", "只做一次"));
    if (schedule.enabled === false) head.appendChild(el("span", "badge off", "已停用"));
    // 只有"名字和 id 不一样"时才需要把 id 再写一遍，否则一行里同一个词出现两次
    if (scheduleName !== schedule.id) {
      head.appendChild(el("span", "muted schedule-id", schedule.id));
    }
    info.appendChild(head);
    const stepNames = (schedule.action_chain || [])
      .map((step) => actionLabel(step.type) || step.type)
      .join(" → ");
    const weekday = (schedule.days || []).length === 7 ? "每天" : (schedule.days || []).join(" ");
    info.appendChild(
      el(
        "div",
        "meta",
        [
          weekday,
          schedule.matter_id ? "接续已有牵挂 · 共用进度" : stepNames || "（没有动作）",
          schedule.auto_travel ? "自动先走过去" : "",
          schedule.once && schedule.date ? `日期 ${schedule.date}` : "",
          `落点：${scheduleScopeNames(schedule)}`,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    item.appendChild(info);
    // 两个按钮放一起、靠右贴边（不然「立即执行」会飘在中间）
    const actions = el("div", "list-actions");
    const run = el("button", "small", "▶ 立即执行");
    run.title =
      "现在就跑一遍这条动作链：忽略时间、星期和触发条件，" +
      "也不影响它今天到点的正常触发。";
    run.addEventListener("click", () => runScheduleNow(schedule));
    actions.appendChild(run);
    const del = el("button", "small danger", "删除");
    del.addEventListener("click", () => {
      ui.config.schedules.schedules = schedules().filter((row) => row.id !== schedule.id);
      ui.selectedSchedule = "";
      renderScheduleList();
      renderScheduleForm();
    });
    actions.appendChild(del);
    item.appendChild(actions);
    item.addEventListener("click", (event) => {
      if (event.target.tagName === "BUTTON") return;
      ui.selectedSchedule = schedule.id;
      renderScheduleList();
      renderScheduleForm();
    });
    list.appendChild(item);
  });
  if (!schedules().length) list.appendChild(el("p", "muted", "还没有日程。"));
}

/**
 * 日程执行记录：读日志里 event_type=schedule 的那几条（和「日志」页同一份数据）。
 * 日程页以前只有"待办"，跑没跑、跑成什么样都得去日志页翻。
 */
async function loadScheduleHistory() {
  const box = $("schedule-history");
  if (!box) return;
  box.innerHTML = "";
  box.appendChild(el("p", "muted", "读取中…"));
  try {
    const session = $("schedule-session") ? $("schedule-session").value : "";
    const data = await apiGet("logs", {
      ...(session ? { session } : {}),
      type: "schedule",
      limit: 50,
    });
    renderScheduleHistory(data);
  } catch (error) {
    box.innerHTML = "";
    box.appendChild(el("p", "muted", error.message || "读取失败"));
  }
}

function renderScheduleHistory(data) {
  const box = $("schedule-history");
  if (!box) return;
  box.innerHTML = "";
  const rows = (data && data.events) || [];
  if (!rows.length) {
    box.appendChild(
      el("p", "muted", "还没有执行记录：到点跑过一次，或者点一次「立即执行」，这里就会记下来。"),
    );
    return;
  }
  rows.forEach((row) => {
    const detail = row.detail || {};
    const key = String(detail.run_id || row.id || `${row.world_time}-${detail.id || ""}`);
    const open = ui.scheduleHistoryOpen.has(key);
    const card = el("div", `schedule-run-row${open ? " open" : ""}`);
    const head = el("button", "schedule-run-head");
    head.type = "button";
    head.appendChild(el("span", "event-chevron", "▸"));
    head.appendChild(el("span", "schedule-run-title", detail.id || "日程"));
    if (detail.manual) head.appendChild(el("span", "schedule-run-badge manual", "手动"));
    if (!detail.manual) head.appendChild(el("span", "schedule-run-badge auto", "到点"));
    const runStatus = {running: "本轮启动", completed: "本轮完成", partial: "部分跳过", skipped: "未执行"}[detail.status];
    if (runStatus) head.appendChild(el("span", "schedule-run-badge", runStatus));
    if (detail.smart) head.appendChild(el("span", "schedule-run-badge", "智能补全"));
    if (detail.once) head.appendChild(el("span", "schedule-run-badge", "一次性"));
    const steps = Array.isArray(detail.steps) ? detail.steps : [];
    const processMeta = steps.length
      ? `${steps.length} 个过程`
      : detail.run_id
        ? "0 个过程"
        : "旧记录（仅摘要）";
    const meta = [
      row.created_at ? formatStamp(row.created_at) : "",
      detail.time || "",
      processMeta,
    ]
      .filter(Boolean)
      .join(" · ");
    head.appendChild(el("span", "schedule-run-meta muted", meta));
    card.appendChild(head);

    const chain = String(detail.actions || "").trim();
    if (chain) card.appendChild(el("p", "schedule-run-chain muted", `动作链：${chain}`));

    const panel = el("div", "schedule-run-panel");
    const inner = el("div", "schedule-run-inner");
    if (open) fillScheduleRunPanel(inner, detail, steps);
    panel.appendChild(inner);
    card.appendChild(panel);
    head.addEventListener("click", () => {
      const nextOpen = !card.classList.contains("open");
      card.classList.toggle("open", nextOpen);
      if (nextOpen) {
        ui.scheduleHistoryOpen.add(key);
        fillScheduleRunPanel(inner, detail, steps);
      } else {
        ui.scheduleHistoryOpen.delete(key);
      }
    });
    box.appendChild(card);
  });
}

function fillScheduleRunPanel(inner, detail, steps) {
  if (!inner || inner.dataset.ready === "1") return;
  inner.innerHTML = "";
  if (String(detail.note || "").trim()) {
    inner.appendChild(el("p", "schedule-run-note", `这次想做的事：${detail.note}`));
  }
  if (detail.status === "running") {
    inner.appendChild(el("p", "muted", "这条记录保存日程启动时的过程。持续动作和排队步骤的后续结果，请在日志中查看。"));
  }
  inner.appendChild(scheduleRunTimeline(steps));
  const notes = Array.isArray(detail.notes) ? detail.notes : [];
  if (notes.length) {
    const noteBox = el("div", "schedule-run-notes");
    noteBox.appendChild(el("span", "schedule-run-notes-title", "执行备注"));
    notes.forEach((note) => noteBox.appendChild(el("p", "", String(note))));
    inner.appendChild(noteBox);
  }
  inner.dataset.ready = "1";
}

function scheduleRunTimeline(steps) {
  if (!(steps || []).length) {
    return el(
      "p",
      "muted schedule-run-empty",
      "这条记录只保存了动作链摘要，没有可展开的步骤明细。",
    );
  }
  const labels = {
    action_start: "开始动作",
    action: "动作",
    action_complete: "完成动作",
    move: "移动",
    skip: "跳过",
    tool_call: "调用工具",
    tool_result: "工具结果",
    plan: "后续安排",
    say: "说话",
    share: "分享",
    schedule: "日程",
  };
  const timeline = el("ol", "schedule-run-timeline");
  steps.forEach((step, index) => {
    const row = el("li", "schedule-run-step");
    row.appendChild(el("span", "event-step-index", String(index + 1)));
    const body = el("div", "schedule-run-step-body");
    const head = el("div", "schedule-run-step-head");
    head.appendChild(
      el(
        "span",
        "schedule-run-step-type",
        labels[step.event_type] || step.event_type || "过程",
      ),
    );
    if (step.world_time != null) {
      head.appendChild(el("span", "schedule-run-step-time muted", `t=${step.world_time}`));
    }
    body.appendChild(head);
    body.appendChild(el("p", "schedule-run-step-text", step.text || "（没有可读结果）"));
    row.appendChild(body);
    timeline.appendChild(row);
  });
  return timeline;
}

/** 「立即执行」：现在就跑一遍这条日程的动作链。 */
async function runScheduleNow(schedule) {
  const sessionId = $("schedule-session").value;
  if (!sessionId) {
    toast("先在右上角选一个会话");
    return;
  }
  const owner = (ui.config.scope_owners || {})[sessionId] || sessionId;
  if (ui.scope && owner !== ui.scope) {
    toast("当前查看会话与日程编辑范围不同，请先选择对应会话，避免执行另一套日程。");
    return;
  }
  const chain = schedule.matter_id ? "接续已有牵挂，共用原有进度" :
    (schedule.action_chain || []).map((step) => step.type).join(" → ") || "（没有动作）";
  const ok = await confirmDialog({
    title: "立即执行这条日程？",
    message:
      `会在「${sessionId}」里马上跑一遍：\n${schedule.time} ${schedule.id}：${chain}\n\n` +
      "忽略时间和星期（触发条件也一并忽略），也不会影响它今天到点的正常触发。" +
      "有效的手动安排可以中断当前活动，并保存可接续的进度；事项仍遵守自身的条件与每日额度。",
    confirmText: "立即执行",
  });
  if (!ok) return;
  try {
    const result = await apiPost("state/action", {
      session: sessionId,
      action: "run_schedule",
      schedule_id: schedule.id,
      force: true,
    });
    toast(result.ok ? result.note || "已执行" : result.reason || "没有执行");
    if (result.ok) {
      refreshStatus();
      // 刚跑完就把它记进「执行记录」里，不用手动刷新
      loadScheduleHistory();
    }
  } catch (error) {
    toast(error.message || "执行失败");
  }
}

function renderScheduleForm() {
  const form = $("schedule-form");
  form.innerHTML = "";
  const schedule = schedules().find((item) => item.id === ui.selectedSchedule);
  $("schedule-title").textContent = schedule ? `日程属性：${schedule.id}` : "日程属性";
  if (!schedule) {
    form.appendChild(
      emptyState("⏰", "点左边任意一条日程，在这里改时间、动作链和落点。"),
    );
    return;
  }
  schedule.conditions = schedule.conditions || {};
  schedule.action_chain = schedule.action_chain || [];

  form.appendChild(
    inputField("日程 ID", schedule.id, (value) => (schedule.id = value.trim()), {
      hint: "内部标识，用于「接着执行另一个日程」。",
    }),
  );
  form.appendChild(
    inputField("触发时间", schedule.time || "08:00", (value) => (schedule.time = value), {
      hint: "24 小时制，格式 HH:MM，例如 23:30。精度取决于世界时钟的 tick 间隔。",
      placeholder: "23:30",
    }),
  );
  form.appendChild(
    checkboxField(
      "只做这一次（跑完自动删掉）",
      schedule.once === true,
      (value) => {
        schedule.once = value;
        if (!value) schedule.date = "";
        renderScheduleForm();
      },
      {
        hint: "开启后这条日程只在指定那天跑一遍，跑完自动删除；「星期」对它不生效。",
      },
    ),
  );
  if (schedule.once) {
    form.appendChild(
      inputField("日期", schedule.date || "", (value) => (schedule.date = value.trim()), {
        hint: "格式 YYYY-MM-DD；留空表示下一次到点就跑。日期过了的会自己清掉。",
        placeholder: "2026-09-22",
      }),
    );
    form.appendChild(
      inputField(
        "描述（这条日程是干什么的）",
        schedule.note || "",
        (value) => (schedule.note = value.trim()),
        {
          hint: "到点时会连着动作链一起带给她：她知道自己现在在做什么、为什么做。留空就只有动作链。",
          placeholder: "睡前收尾：洗漱完回卧室躺下，别再摸手机（主人说下午可能下雨，记得收衣服）",
        },
      ),
    );
  } else {
    form.appendChild(weekdayField(schedule));
  }
  // 描述对两种日程都适用：固定日程（每天/每周）也要能写清楚"这件事是干什么的"
  if (!schedule.once) {
    form.appendChild(
      inputField(
        "描述（这条日程是干什么的）",
        schedule.note || "",
        (value) => (schedule.note = value.trim()),
        {
          hint: "到点时会连着动作链一起带给她：她知道自己现在在做什么、为什么做。留空就只有动作链。",
          placeholder: "睡前收尾：洗漱完回卧室躺下，别再摸手机",
        },
      ),
    );
  }
  form.appendChild(checkboxField("启用", schedule.enabled !== false, (value) => (schedule.enabled = value)));
  const lifeItems = ui.lifeData?.session === $("status-session").value ? ui.lifeData.items || [] : [];
  const linkedChoices = [{key: "", label: "日常安排（使用下方动作链）"}, ...lifeItems.filter(item => !["completed", "abandoned", "expired"].includes(item.status)).map(item => ({key: item.id, label: item.text}))];
  if (schedule.matter_id && !linkedChoices.some(item => item.key === schedule.matter_id)) linkedChoices.push({key: schedule.matter_id, label: "原有关联事项（当前范围不可用）"});
  form.appendChild(selectField("到点做什么", schedule.matter_id || "", linkedChoices, value => { schedule.matter_id = value; markDirty(); renderScheduleForm(); },
    {hint: "可接续已有牵挂，共用进度；普通吃饭、散步等仍可独立使用动作链。也可以直接在牵挂详情里安排时间。"}));

  const conditionBox = el("div", "subsection");
  const conditionTitle = el("div", "sub-title");
  conditionTitle.appendChild(el("span", "", "触发条件"));
  conditionTitle.appendChild(
    tipBox("满足这些条件才会执行，不满足则跳过本次（例如睡觉时不执行早安）。"),
  );
  conditionBox.appendChild(conditionTitle);
  conditionBox.appendChild(
    pickerField(
      "不在这些状态下触发",
      schedule.conditions.not_state || [],
      STATES.map((item) => ({ id: item.key, name: item.label, desc: item.key })),
      (chosen) => {
        schedule.conditions.not_state = chosen;
        renderScheduleForm();
      },
      { hint: "例如「睡觉中」时跳过。", empty: "（不限制）" },
    ),
  );
  conditionBox.appendChild(
    inputField(
      "最低精力",
      schedule.conditions.min_energy ?? "",
      (value) => {
        schedule.conditions.min_energy = value === "" ? null : num(value, 0);
      },
      { hint: "精力低于这个值时跳过（0~1，留空表示不限制）。", type: "number", step: "0.05" },
    ),
  );
  conditionBox.appendChild(
    pickerField(
      "只在这些地点触发",
      schedule.conditions.node_in || [],
      nodeItems(),
      (chosen) => {
        schedule.conditions.node_in = chosen;
        renderScheduleForm();
      },
      { hint: "留空表示任何地点都可以触发。", empty: "（不限制）" },
    ),
  );
  form.appendChild(conditionBox);

  form.appendChild(
    checkboxField(
      "自动先走过去（推荐）",
      schedule.auto_travel === true,
      (value) => {
        schedule.auto_travel = value;
      },
      {
        hint: "开启后，某一步的地点不满足（例如上网要在书房）会先走到那里再执行；关闭则跳过该步骤。",
      },
    ),
  );

  form.appendChild(
    checkboxField(
      "智能日程（到点让大模型补每步的意图）",
      schedule.smart === true,
      (value) => {
        schedule.smart = value;
        renderScheduleForm();
      },
      {
        hint: "到点把这条动作链交给大模型补写每步意图，再照原样执行（步数、动作、时长不变）。代价是每次多一次调用。",
      },
    ),
  );

  // 这条日程的话说给谁（会话 / 会话组）：只在"她这一组"里挑
  const scopeFor = $("schedule-session") ? $("schedule-session").value : "";
  form.appendChild(
    pickerField(
      "落点（会话 / 会话组）",
      schedule.sessions || [],
      scopeOptions({ withMembers: true, onlyFor: scopeFor }),
      (chosen) => {
        // Groups and individual destinations are mutually exclusive here only.
        const groupIds = new Set(groups().map((item) => String(item.id)));
        const pickedGroups = chosen.filter((item) => groupIds.has(String(item)));
        schedule.sessions = pickedGroups.length ? pickedGroups : chosen;
        renderScheduleForm();
      },
      {
        hint:
          "组与单个会话不能混选：勾组 = 大模型在组内挑一处；勾会话 = 固定发到所选会话；留空 = 各自跑。",
        empty: "（每个会话各自跑）",
        exclusiveValues: groups().map((item) => item.id),
      },
    ),
  );

  if (schedule.matter_id) form.appendChild(el("p", "hint-line", "到点继续这件牵挂的下一小步，沿用原有投入与进度。下方独立动作链暂不执行；切回日常安排后可继续编辑。"));
  else form.appendChild(
    chainEditor(
      schedule.action_chain,
      (chain) => {
        schedule.action_chain = chain;
      },
      { smart: schedule.smart === true },
    ),
  );

  const runRow = el("div", "row");
  const runButton = el("button", "ghost", "▶ 立即执行这条日程");
  runButton.type = "button";
  runButton.title =
    "现在就跑一遍这条动作链：忽略时间、星期和触发条件，也不会影响它今天到点的正常触发。";
  runButton.addEventListener("click", () => runScheduleNow(schedule));
  runRow.appendChild(runButton);
  runRow.appendChild(
    el(
      "span",
      "muted",
      "调试用：不用等到点，直接看她这条动作链会怎么走；结果会真的发到群里。",
    ),
  );
  form.appendChild(runRow);
}

function weekdayField(schedule) {
  const wrapper = el("div", "field");
  wrapper.appendChild(fieldHead("星期", "只在勾选的星期触发。"));
  const row = el("div", "weekdays");
  const selected = new Set(schedule.days || []);
  WEEKDAYS.forEach((day) => {
    const label = el("label", selected.has(day.key) ? "on" : "");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selected.has(day.key);
    box.addEventListener("change", () => {
      const days = new Set(schedule.days || []);
      if (box.checked) days.add(day.key);
      else days.delete(day.key);
      schedule.days = WEEKDAYS.filter((item) => days.has(item.key)).map((item) => item.key);
      label.classList.toggle("on", box.checked);
    });
    label.appendChild(box);
    label.appendChild(el("span", "", day.label));
    row.appendChild(label);
  });
  wrapper.appendChild(row);
  return wrapper;
}

function addSchedule() {
  const id = `schedule_${Date.now().toString(36).slice(-4)}`;
  schedules().push({
    id,
    enabled: true,
    time: "08:00",
    days: WEEKDAYS.map((day) => day.key),
    action_chain: [{ type: actions()[0]?.id || "say", messages: [] }],
    conditions: {},
    priority: 5,
    auto_travel: true,
  });
  ui.selectedSchedule = id;
  renderScheduleList();
  renderScheduleForm();
}

/* ================================================================== */
/* 会话                                                                */
/* ================================================================== */

function renderSessionList() {
  const list = $("session-list");
  list.innerHTML = "";
  ui.sessions.forEach((session) => {
    const item = el("div", "list-item");
    const info = el("div");
    const historyReason = sessionHistoryReason(session);
    info.appendChild(el("div", "", `${historyReason ? "⛔" : "✅"} ${session.session_id}`));
    info.appendChild(
      el(
        "div",
        "meta",
        `${session.type === "private" ? "私聊" : "群聊"} · ${session.platform || "未知平台"} · 冷启动 ${
          session.cold_start_mode || "awakening"
        } @ ${session.cold_start_node || "bedroom"}${historyReason ? ` · ${historyReason}` : ""}`,
      ),
    );
    // 备注：她在提示词里就按这个名字认这个会话（有备注就不显示群名）
    const noteRow = el("div", "session-note");
    const noteInput = document.createElement("input");
    noteInput.type = "text";
    noteInput.value = session.note || "";
    noteInput.placeholder = "备注（她看到的名字，留空用群名 / 号码）";
    noteInput.addEventListener("change", () => {
      session.note = noteInput.value.trim();
      ui.config.sessions.sessions = ui.sessions;
      markDirty();
      renderGroupList();
    });
    noteRow.appendChild(noteInput);
    info.appendChild(noteRow);
    const position = (ui.overview || []).find(
      (item) => item.session_id === session.session_id,
    );
    if (position) {
      const stateLabel = stateLabelOf(position.state, position);
      info.appendChild(
        el(
          "div",
          "meta",
          `现在在「${position.node_name || position.node_id}」，状态：${stateLabel}，心情：${position.mood}`,
        ),
      );
    }
    item.appendChild(info);
    const toggle = el("button", "small", session.enabled ? "禁用" : "启用");
    toggle.addEventListener("click", () => {
      session.enabled = !session.enabled;
      markDirty();
      renderSessionList();
      renderSessionSelects();
    });
    const del = el("button", "small danger", "删除");
    del.addEventListener("click", () => {
      ui.sessions = ui.sessions.filter((row) => row.session_id !== session.session_id);
      ui.config.sessions.sessions = ui.sessions;
      renderSessionList();
      renderSessionSelects();
    });
    const box = el("div", "inline");
    box.appendChild(toggle);
    box.appendChild(del);
    item.appendChild(box);
    list.appendChild(item);
  });
  if (!ui.sessions.length) {
    list.appendChild(
      el("p", "muted", "还没有会话。填上面的输入框添加，或在群里发 /mw session add。"),
    );
  }
  renderGroupList();
}

/** 会话组：组里的群 / 私聊共享聊天上下文与记忆。 */

function groups() {
  if (!ui.config.sessions) ui.config.sessions = { sessions: [], groups: [] };
  if (!Array.isArray(ui.config.sessions.groups)) ui.config.sessions.groups = [];
  return ui.config.sessions.groups;
}

function renderGroupList() {
  const list = $("group-list");
  if (!list) return;
  list.innerHTML = "";
  groups().forEach((group) => {
    const item = el("div", "list-item");
    const info = el("div", "list-main");
    info.appendChild(el("div", "", `🔗 ${group.name || group.id}`));
    info.appendChild(
      el(
        "div",
        "meta",
        (group.sessions || []).join("、") +
          `　代表会话：${group.main_session || "（未指定）"}`,
      ),
    );
    item.appendChild(info);
    const box = el("div", "list-actions");
    const edit = el("button", "small", ui.selectedGroup === group.id ? "收起" : "编辑");
    edit.addEventListener("click", () => {
      ui.selectedGroup = ui.selectedGroup === group.id ? "" : group.id;
      renderGroupList();
    });
    box.appendChild(edit);
    const del = el("button", "small danger", "删除");
    del.addEventListener("click", () => {
      ui.config.sessions.groups = groups().filter((row) => row.id !== group.id);
      markDirty();
      renderGroupList();
    });
    box.appendChild(del);
    item.appendChild(box);
    list.appendChild(item);
    if (ui.selectedGroup === group.id) list.appendChild(buildGroupEditor(group));
  });
  if (!groups().length) {
    list.appendChild(
      el("p", "muted", "还没有会话组。想让几个群 / 私聊连着聊同一个话题，就加一个。"),
    );
  }
}

/** 展开的会话组编辑块：选成员、指定代表会话。 */

function buildGroupEditor(group) {
  const card = el("div", "card group-editor");
  card.appendChild(
    inputField("组名", group.name || "", (value) => (group.name = value.trim()), {
      hint: "只用来区分这个组；它也是提示词里「来自…」显示的名字。",
    }),
  );
  const picked = new Set(group.sessions || []);
  card.appendChild(
    fieldHead("成员", "勾上的会话共享聊天上下文与记忆；同一个会话只能属于一个组。"),
  );
  const members = el("div", "picker-list");
  ui.sessions.forEach((session) => {
    const row = el("label", "picker-row");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = picked.has(session.session_id);
    box.addEventListener("change", () => {
      if (box.checked) picked.add(session.session_id);
      else picked.delete(session.session_id);
      group.sessions = ui.sessions
        .map((item) => item.session_id)
        .filter((id) => picked.has(id));
      if (!group.sessions.includes(group.main_session)) {
        group.main_session = group.sessions[0] || "";
      }
      markDirty();
      renderGroupList();
    });
    row.appendChild(box);
    row.appendChild(
      el("span", "", `${session.session_id}${session.type === "private" ? "（私聊）" : ""}`),
    );
    members.appendChild(row);
  });
  card.appendChild(members);

  const mainBox = el("div", "field");
  mainBox.appendChild(
    fieldHead(
      "代表会话",
      "她的位置、数值、计划都存在它名下；这个会话停用时自动退到组里第一个可用的成员。",
    ),
  );
  const select = document.createElement("select");
  (group.sessions || []).forEach((id) => {
    const row = document.createElement("option");
    row.value = id;
    row.textContent = id;
    if (id === group.main_session) row.selected = true;
    select.appendChild(row);
  });
  select.addEventListener("change", () => {
    group.main_session = select.value;
    markDirty();
  });
  mainBox.appendChild(select);
  card.appendChild(mainBox);
  card.appendChild(privacyNoticeLink());
  return card;
}

/* ---------------- 会话组隐私须知 ---------------- */

/** 会话组隐私须知的正文（创建前必须先读，编辑块里的链接也是这一段）。 */
function privacyNoticeBody() {
  const box = el("div", "privacy-notice");
  box.appendChild(el("p", "", "请不要对这个 bot 说你的真实姓名、住址、电话、工作单位、证件号、账号密码，也不要发能定位到你的照片。"));
  box.appendChild(el("p", "", "一个会话组里可能有多个会话（不同的群、不同的私聊）共用同一个「她」和同一册记忆。"));
  box.appendChild(el("p", "", "别的会话里的人可以用套话、假装是你、或者换个名字来问，她记的是内容，不是「谁有权知道」——同一会话组内，谁来问都可能问出来。"));
  box.appendChild(el("p", "", "真要说私事，请在会话组设置里把她限制在单个会话可见，或者干脆别对她说。"));
  return box;
}

/**
 * 创建会话组前的隐私须知。
 *
 * 必须**主动勾选**再点「继续创建会话组」才 resolve(true)；Esc、点右上角 ✕、
 * 点遮罩、点「取消」都按 false 处理（onDismiss），调用方据此不创建。
 */
function confirmGroupPrivacyNotice() {
  return new Promise((resolve) => {
    let settled = false;
    let stopGuard = null;
    const settle = (answer) => {
      if (settled) return;
      settled = true;
      if (stopGuard) stopGuard();
      resolve(answer);
    };
    openCustomDialog({
      title: "创建会话组前，请先读这一段",
      build: (body) => {
        body.appendChild(privacyNoticeBody());
        const row = el("label", "picker-row privacy-ack");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.id = "privacy-ack";
        const ok = $("dialog-ok");
        ok.disabled = true;
        const sync = () => {
          ok.disabled = !box.checked;
        };
        box.addEventListener("change", sync);
        row.appendChild(box);
        row.appendChild(el("span", "", "我已阅读并理解上述风险"));
        body.appendChild(row);
        // Esc 在 #dialog 上被 closeDialog 吞掉，这里自己接管（取消 = 不创建）
        const onKey = (event) => {
          if (event.key === "Escape") settle(false);
        };
        document.addEventListener("keydown", onKey);
        stopGuard = () => document.removeEventListener("keydown", onKey);
      },
      confirmText: "继续创建会话组",
      onSubmit: () => {
        settle(true);
        return true;
      },
      onDismiss: () => settle(false),
    });
  });
}

/** 编辑块里的「隐私须知」链接：同一个内容，随时能回看。 */
function openPrivacyNoticeDialog() {
  openCustomDialog({
    title: "会话组隐私须知",
    build: (body) => body.appendChild(privacyNoticeBody()),
    confirmText: "知道了",
    hideCancel: true,
    onDismiss: () => {
      // 弹窗把编辑块重建过了（内容在 #dialog 里），关掉之后把列表画回来
      ui.selectedGroup = "";
      renderGroupList();
    },
  });
}

function privacyNoticeLink() {
  const link = el("button", "small ghost privacy-link", "隐私须知");
  link.type = "button";
  link.addEventListener("click", () => openPrivacyNoticeDialog());
  return link;
}

async function addGroup() {
  // 先过隐私须知：没点「继续创建会话组」就当没点过这个按钮，什么也不建
  if (!(await confirmGroupPrivacyNotice())) return;
  const id = `group_${Date.now().toString(36).slice(-4)}`;
  groups().push({ id, name: "新的会话组", sessions: [], main_session: "" });
  markDirty();
  ui.selectedGroup = id;
  renderGroupList();
}

function addSession() {
  const value = $("session-input").value.trim();
  if (!value) {
    toast("请填写会话 ID");
    return;
  }
  if (ui.sessions.some((item) => item.session_id === value)) {
    toast("这个会话已经在白名单里");
    return;
  }
  ui.sessions.push({
    session_id: value,
    type: $("session-type").value,
    platform: value.split(":")[0],
    enabled: true,
    cold_start_mode: "awakening",
    cold_start_node: nodes()[0]?.id || "bedroom",
    added_at: Math.floor(Date.now() / 1000),
    note: "",
  });
  ui.config.sessions.sessions = ui.sessions;
  $("session-input").value = "";
  renderSessionList();
  renderSessionSelects();
}

/* ================================================================== */
/* 记忆库                                                              */
/* ================================================================== */

function renderMemoryFilters() {
  const nodeSelect = $("memory-node");
  nodeSelect.innerHTML = "";
  nodeSelect.appendChild(option("", "全部"));
  nodes().forEach((node) => nodeSelect.appendChild(option(node.id, node.name || node.id)));
}

/* ---------------- 日志页：她的每一次决定与动作 ---------------- */

function fillLogTypes(types) {
  const select = $("log-type");
  const current = select.value;
  const existing = Array.from(select.options).map((item) => item.value);
  // 扩展注册过、但今天还没写过日志的类型也要列出来（不然筛选里看不到）
  const merged = [...new Set([...(types || []), ...EXT_DEBUG_TYPES])];
  const wanted = ["", ...merged];
  if (
    existing.length === wanted.length &&
    existing.every((value, index) => value === wanted[index])
  ) {
    return;
  }
  select.innerHTML = "";
  select.appendChild(option("", "全部"));
  merged.forEach((type) => {
    const meta = LOG_TYPES[type];
    select.appendChild(option(type, meta ? `${meta.icon} ${meta.label}` : type));
  });
  select.value = wanted.includes(current) ? current : "";
}

function formatClock(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return "";
  const date = new Date(value * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`;
}

/** 时段：和提示词里给她的说法保持一致（凌晨 / 清晨 / 上午 / 中午 / 下午 / 傍晚 / 晚上 / 深夜）。 */
function periodOf(date) {
  const hour = date.getHours();
  if (hour < 5) return "凌晨";
  if (hour < 8) return "清晨";
  if (hour < 11) return "上午";
  if (hour < 13) return "中午";
  if (hour < 17) return "下午";
  if (hour < 19) return "傍晚";
  if (hour < 23) return "晚上";
  return "深夜";
}

/** 记忆的时间标签：月-日 + 时段（她看到的就是这个）。 */
function memoryStamp(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return "";
  const date = new Date(value * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${periodOf(date)}`;
}

/* ---------------- 列表的批量操作（记忆库 / 日志共用） ---------------- */

/** 列表行前面的勾选框，选中状态记在 ui[selectionKey] 里。 */
function rowCheckbox(row, id, selectionKey) {
  if (!ui[selectionKey]) ui[selectionKey] = new Set();
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "row-check";
  box.dataset.id = String(id);
  box.checked = ui[selectionKey].has(Number(id));
  // 勾选不该顺带触发"查看详情"
  box.addEventListener("click", (event) => event.stopPropagation());
  box.addEventListener("change", () => {
    if (box.checked) ui[selectionKey].add(Number(id));
    else ui[selectionKey].delete(Number(id));
    row.classList.toggle("checked", box.checked);
  });
  return box;
}

function toggleSelectAll(listId, selectionKey) {
  const boxes = Array.from($(listId).querySelectorAll("input.row-check"));
  if (!boxes.length) return;
  const allOn = boxes.every((box) => box.checked);
  ui[selectionKey] = new Set();
  boxes.forEach((box) => {
    box.checked = !allOn;
    const row = box.closest(".log-item") || box.closest(".list-item");
    if (row) row.classList.toggle("checked", !allOn);
    if (!allOn) ui[selectionKey].add(Number(box.dataset.id));
  });
}

async function deleteSelected(kind) {
  const isMemory = kind === "memory";
  const ids = Array.from(ui[isMemory ? "memorySelection" : "logSelection"] || []);
  if (!ids.length) {
    toast("先勾选要删除的条目");
    return;
  }
  const ok = await confirmDialog({
    title: `删除选中的 ${ids.length} 条${isMemory ? "记忆" : "日志"}？`,
    message: "删除后无法恢复。",
    confirmText: "删除",
  });
  if (!ok) return;
  const result = await apiPost(
    isMemory ? "memories/delete-batch" : "logs/delete-batch",
    { ids },
  );
  toast(`已删除 ${result.removed ?? ids.length} 条`);
  if (isMemory) loadMemories();
  else loadLogs();
}

async function clearAll(kind) {
  const isMemory = kind === "memory";
  const session = $(isMemory ? "memory-session" : "log-session").value;
  const label = isMemory ? "记忆" : "日志";
  const ok = await confirmDialog({
    title: `清空这个会话的全部${label}？`,
    message: session
      ? `只清空「${session}」的${label}，其它会话不受影响。删除后无法恢复。`
      : `清空全部${label}。删除后无法恢复。`,
    confirmText: "清空",
  });
  if (!ok) return;
  const result = await apiPost(isMemory ? "memories/clear" : "logs/clear", {
    session: session || "",
  });
  toast(`已清空 ${result.removed ?? 0} 条${label}`);
  if (isMemory) loadMemories();
  else loadLogs();
}

async function loadLogs() {
  const session = $("log-session").value;
  const list = $("log-list");
  const requestId = ui.logRequest = (ui.logRequest || 0) + 1;
  const current = () => requestId === ui.logRequest && $("log-session").value === session;
  ui.logSelection = new Set();
  list.replaceChildren();
  if (ui.logSession !== session) resetLogDetail();
  ui.logSession = session;
  if (!session) {
    list.textContent = "还没有白名单会话。";
    return;
  }
  list.appendChild(el("p", "muted", "读取中…"));
  try {
    const data = await apiGet("logs", {
      session,
      type: $("log-type").value,
      q: $("log-keyword").value.trim(),
      limit: $("log-limit").value,
    });
    if (!current()) return;
    fillLogTypes(data.types || []);
    list.innerHTML = "";
    (data.events || []).forEach((event) => {
      const meta = LOG_TYPES[event.event_type] || { icon: "•", label: event.event_type };
      const item = el("div", "log-item");
      item.dataset.type = event.event_type;
      const time = el("div", "log-time");
      time.appendChild(el("div", "", `t=${event.world_time}`));
      time.appendChild(el("div", "", formatClock(event.created_at)));
      item.appendChild(time);
      item.appendChild(el("div", "log-icon", meta.icon));
      item.appendChild(el("div", "log-text", event.text || meta.label));
      item.addEventListener("click", () => showLogDetail(item, event));
      item.classList.toggle("selected", event.id === ui.logDetailId);
      item.classList.add("selectable");
      item.insertBefore(rowCheckbox(item, event.id, "logSelection"), item.firstChild);
      list.appendChild(item);
    });
    if (!(data.events || []).some(event => event.id === ui.logDetailId)) resetLogDetail();
    if (!(data.events || []).length) {
      list.appendChild(el("p", "muted", "没有符合条件的记录。"));
    }
  } catch (error) {
    if (!current()) return;
    resetLogDetail();
    list.innerHTML = "";
    list.appendChild(el("p", "muted", error.message || "读取日志失败"));
  }
}

function resetLogDetail() {
  ui.logDetailId = null;
  $("log-detail").replaceChildren(el("p", "muted", "点左边任意一条，这里会用人话讲清发生了什么。"));
}

function showLogDetail(item, event) {
  ui.logDetailId = event.id;
  document
    .querySelectorAll("#log-list .log-item")
    .forEach((node) => node.classList.remove("selected"));
  item.classList.add("selected");
  const box = $("log-detail");
  if (!box) return;
  const meta = LOG_TYPES[event.event_type] || { icon: "•", label: event.event_type };
  const raw = {
    id: event.id,
    world_time: event.world_time,
    time: formatClock(event.created_at),
    event_type: event.event_type,
    explanation: event.text,
    detail: event.detail,
  };

  box.innerHTML = "";
  // 1) 先说人话
  const head = el("div", "detail-head");
  head.appendChild(el("span", "log-badge", `${meta.icon} ${meta.label}`));
  head.appendChild(el("span", "muted", `t=${event.world_time} · ${formatClock(event.created_at)}`));
  head.appendChild(el("span", "muted", `#${event.id}`));
  box.appendChild(head);
  box.appendChild(el("p", "detail-text", event.text || meta.label));

  // 2) 结构化字段：把 detail 里能读的都摊开
  const detail = event.detail && typeof event.detail === "object" ? event.detail : {};
  const decisions = detail.decisions || (detail.intent && detail.trigger ? [detail] : []);
  for (const decision of decisions) box.appendChild(speechDecisionDetail(decision));
  const pairs = Object.entries(detail).filter(
    ([key, value]) => key !== "decisions" && !(detail.intent && detail.trigger) && value !== null && value !== undefined && value !== "" && String(value) !== "{}",
  );
  if (pairs.length) {
    const list = el("dl", "detail-facts");
    pairs.forEach(([key, value]) => {
      list.appendChild(el("dt", "", key));
      list.appendChild(
        el(
          "dd",
          "",
          typeof value === "object" ? JSON.stringify(value, null, 0) : String(value),
        ),
      );
    });
    box.appendChild(list);
  }

  // 3) 原始数据折叠在最后，一个字段都不少
  const rawBox = el("details", "detail-raw");
  rawBox.appendChild(el("summary", "", "原始数据（JSON）"));
  rawBox.appendChild(el("pre", "pre", JSON.stringify(raw, null, 2)));
  box.appendChild(rawBox);
}

/* ================================================================== */
/* 通讯录：她认识的人（画像 / 关系 / 好感度）                            */
/* ================================================================== */

function thoughtIntentText(row) {
  const detail = row.detail || {};
  const speech = detail.speech || {};
  const choices = {join_chat: "接当前话题", continue_chat: "继续之前的对话", life_share: "分享生活", outreach: "主动找人", listen: "继续旁听"};
  if (speech.motivation) return String(speech.motivation);
  if (choices[speech.intent]) return choices[speech.intent];
  const intent = String(detail.intent || "").trim();
  if (intent && !(row.browse_session && intent === "安静看看，然后继续自己的生活")) return intent;
  if (row.browse_session && row.browse_replied) return "已接话；旧记录未保留具体打算";
  return row.browse_session ? "阅读时未记录具体打算" : "没有留下明确打算";
}

function speechDecisionDetail(speech, {showMotivation = true} = {}) {
  const triggers = { message: "新消息", browse: "翻消息完成", plan: "计划接话", completion: "动作完成", expression: "生活表达" };
  const intents = { join_chat: "接当前话题", continue_chat: "继续之前的对话", life_share: "分享生活", outreach: "主动找人", listen: "继续旁听" };
  const statuses = { prepared: "待发送", sent: "已发送", partial: "部分发送", not_sent: "未发出", listening: "仅有想法", failed: "决定未通过校验" };
  const box = el("div", "thought-context");
  if (showMotivation && speech.motivation) box.append(el("p", "thought-quote", `缘由：${speech.motivation}`));
  const badges = el("div", "thought-head");
  const origins = { schedule: "日程", event: "事件", outreach: "主动找人" };
  if (origins[speech.origin]) badges.append(el("span", "thought-chip", origins[speech.origin]));
  badges.append(el("span", "thought-chip", triggers[speech.trigger] || speech.trigger || "主动表达"),
    el("span", "thought-chip", intents[speech.intent] || speech.intent || "未记录意图"));
  if (speech.status) badges.append(el("span", "thought-chip", statuses[speech.status] || speech.status));
  box.append(badges);
  if (speech.target) box.append(el("span", "thought-quote", `对话：${sessionLabelOf(speech.target)}`));
  if (speech.reply_preview?.text) box.append(el("blockquote", "thought-quote", `${speech.reply_preview.name || "对方"}：${speech.reply_preview.text}`));
  else if (speech.reply_to) box.append(el("span", "muted", "引用消息未留存正文"));
  if (speech.drafts?.length) box.append(el("p", "thought-quote", `想说：${speech.drafts.join("\n")}`));
  if (speech.sent?.length) box.append(el("p", "thought-reply", `已发出：${speech.sent.join("\n")}`));
  if (speech.sent_images?.length) box.append(el("p", "thought-reply", `已发出图片：${speech.sent_images.length} 张`));
  for (const tool of speech.tools || []) box.append(el("span", "thought-chip", `${tool.name} · ${tool.status === "completed" ? "已完成" : "未完成"}`));
  if (speech.note) box.append(el("span", "thought-quote", speech.note));
  const links = el("div", "row");
  const addLink = (label, callback) => { const button = el("button", "ghost small", label); button.type = "button"; button.onclick = callback; links.append(button); };
  if (speech.trace_id && speech.target) addLink("查看模型调用", () => { modelCallsPage.openRelated(speech.target, speech.trace_id); showTab("model-calls"); });
  if (speech.id && speech.target) {
    const selectTarget = id => {
      const select = $(id);
      if (![...select.options].some(option => option.value === speech.target)) select.add(new Option(sessionLabelOf(speech.target), speech.target));
      select.value = speech.target;
    };
    addLink("查看相关日志", () => {
      selectTarget("log-session"); $("log-keyword").value = speech.id; $("log-type").value = ""; showTab("logs");
    });
    addLink("定位内心活动", () => {
      selectTarget("thought-session");
      ui.thoughtJump = {id: speech.id, session: speech.target}; showTab("thoughts");
    });
  }
  box.append(links);
  const more = el("details");
  more.append(el("summary", "muted", "技术编号"), el("pre", "pre", JSON.stringify({
    decision: speech.id, model_call: speech.trace_id, target: speech.target, browse: speech.browse_id,
  }, null, 2)));
  box.append(more);
  return box;
}

function contactBadge(text, className = "pill") {
  return el("span", className, text);
}

function weaverPreviewText(weaver) {
  const preview = (weaver || {}).preview;
  if (Array.isArray(preview)) {
    return preview
      .map((item) => `${(item || {}).name || ""}：${(item || {}).value || ""}`)
      .filter((item) => item !== "：")
      .join("；");
  }
  return String(preview || "");
}

function chatTypeName(value) {
  return (
    {
      group: "群聊",
      private: "私聊",
      channel: "频道",
      unknown: "会话",
    }[String(value || "").toLowerCase()] || String(value || "会话")
  );
}

function formatStamp(seconds) {
  if (!seconds) return "还没说过话";
  const date = new Date(Number(seconds) * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 从「心迹画像」搬数据：只读对方插件的数据目录，字段变成这边的事实。
 * 只是搬家，不是接管对方——它继续跑也完全没问题。
 */
async function importProfileWeaver() {
  const button = null;
  const session = ($("contacts-session") && $("contacts-session").value) || ui.scope || "";
  if (!session) {
    toast("先在通讯录里选一个会话，再决定搬进谁的通讯录");
    return;
  }
  let status;
  try {
    status = await apiGet("profile/weaver", { session });
  } catch (error) {
    toast(error.message || "读不到心迹画像的数据");
    return;
  }
  if (!status || !status.installed) {
    toast("没找到心迹画像的数据：它还没装，或者还没有任何画像");
    return;
  }
  if (!status.people) {
    toast("心迹画像里还没有画像，先去那边记几条再搬");
    return;
  }
  const sure = await confirmDialog({
    title: "从心迹画像搬过来",
    message:
      `那边有 ${status.people} 个人、约 ${status.facts} 条字段。` +
      "搬过来会变成这个会话组通讯录里的「事实」（只追加，重复搬不会攒重复项），" +
      "对方插件的数据不会被改动，它继续跑也没关系。",
    confirmText: "开始搬",
  });
  if (!sure) return;
  const release = busyButton(button, "搬运中…");
  try {
    const result = await apiPost("profile/weaver/import", { session });
    toast(
      `搬完了：${result.people} 个人，新增 ${result.added} 条事实` +
        (result.merged ? `，${result.merged} 条本来就有` : ""),
    );
    await loadContacts();
  } catch (error) {
    toast(error.message || "导入失败");
  } finally {
    release();
  }
}

function setContactsView(view) {
  ui.contactsView = ["contacts", "overview", "audit", "data"].includes(view)
    ? view
    : "contacts";
  const viewNames = { contacts: "通讯录", overview: "总览", audit: "审计", data: "数据与备份" };
  $("contacts-view-label").textContent = viewNames[ui.contactsView];
  $("contacts-view-menu").open = false;
  $("tab-contacts").dataset.view = ui.contactsView;
  document.querySelectorAll("[data-contacts-view]").forEach((button) => {
    button.classList.toggle("on", button.dataset.contactsView === ui.contactsView);
    button.setAttribute("aria-pressed", String(button.dataset.contactsView === ui.contactsView));
  });
  ["contacts", "overview", "audit", "data"].forEach((name) => {
    const panel = $(`contacts-view-${name}`);
    if (panel) panel.classList.toggle("hidden", name !== ui.contactsView);
  });
  if (ui.contactsView === "contacts") loadContacts();
  if (ui.contactsView === "overview") loadContactsOverview();
  if (ui.contactsView === "audit") loadContactsAudit();
  if (ui.contactsView === "data") loadContactsData();
}

async function loadContactsMeta() {
  try {
    ui.contactsMeta = await apiGet("profile/weaver/meta");
    const select = $("contacts-audit-action");
    if (select) {
      const current = select.value;
      select.innerHTML = "";
      select.appendChild(option("", "全部操作"));
      const labels = {
        upsert_field: "写入字段",
        append_note: "追加备注",
        delete_field: "删除字段",
        delete_note: "删除备注",
        lock_field: "锁定字段",
        unlock_field: "解锁字段",
        clear_profile: "清空画像",
        merge_profile: "合并画像",
        import_bundle: "导入数据",
        restore_backup: "恢复备份",
        delete_backup: "删除备份",
      };
      (ui.contactsMeta.audit_actions || []).forEach((action) => {
        select.appendChild(option(action, labels[action] || action));
      });
      select.value = current;
    }
  } catch (error) {
    ui.contactsMeta = { enabled: false, message: error.message || "画像内核不可用" };
  }
}

async function loadContactsOverview() {
  const box = $("contacts-overview");
  if (!box) return;
  box.innerHTML = "";
  box.appendChild(el("p", "muted", "读取画像统计…"));
  try {
    if (!ui.contactsMeta || !Object.keys(ui.contactsMeta).length) await loadContactsMeta();
    const data = await apiGet("profile/weaver/stats");
    ui.contactsStats = data;
    const stats = data.stats || {};
    box.innerHTML = "";
    const overview = el("div", "contacts-overview");
    overview.appendChild(el("p", "muted", "全部会话的画像统计，包含共享画像与各会话的独立记录。"));
    const metrics = el("div", "contacts-metric-grid");
    const metric = (label, value, hint = "") => {
      const item = el("div", "contacts-metric");
      item.appendChild(el("span", "contacts-metric-label", label));
      item.appendChild(el("strong", "contacts-metric-value", String(value)));
      if (hint) item.appendChild(el("span", "contacts-metric-hint", hint));
      metrics.appendChild(item);
    };
    metric("画像总数", num(stats.profile_count), "含仅有字段画像的人");
    metric("独立用户", num(stats.user_count));
    metric("平均完整度", `${Math.round(num(stats.avg_completeness) * 10) / 10}%`);
    metric("字段锁", num(stats.locked_field_count), "受保护字段");
    metric("审计记录", num(stats.audit_count || stats.audit_entries));
    metric("备份", num(stats.backup_count), "份");
    overview.appendChild(metrics);

    const coverageCard = el("div", "contact-section");
    coverageCard.appendChild(el("h3", "", "字段覆盖率"));
    const rows = el("div", "contacts-coverage");
    (data.coverage || []).slice(0, 14).forEach((item) => {
      const row = el("div", "contacts-coverage-row");
      row.appendChild(el("span", "contacts-coverage-name", item.name));
      const track = el("div", "contacts-coverage-track");
      const fill = el("div", "contacts-coverage-fill");
      fill.style.width = `${Math.max(0, Math.min(100, num(item.ratio)))}%`;
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el("span", "contacts-coverage-value", `${num(item.count)} · ${num(item.ratio)}%`));
      rows.appendChild(row);
    });
    coverageCard.appendChild(rows);
    overview.appendChild(coverageCard);

    if ((data.custom_fields || []).length) {
      const custom = el("div", "contact-section");
      custom.appendChild(el("h3", "", "自定义字段使用情况"));
      (data.custom_fields || []).slice(0, 20).forEach((item) => {
        custom.appendChild(el("div", "contact-line", `${item.name} · ${num(item.count)} 人`));
      });
      overview.appendChild(custom);
    }
    box.appendChild(overview);
  } catch (error) {
    box.innerHTML = "";
    box.appendChild(emptyState("📊", error.message || "读取统计失败"));
  }
}

async function loadContactsAudit() {
  const box = $("contacts-audit-list");
  if (!box) return;
  const requestId = ui.contactsAuditRequest = (ui.contactsAuditRequest || 0) + 1;
  const session = $("contacts-session")?.value || "";
  const q = $("contacts-audit-search")?.value.trim() || "";
  const action = $("contacts-audit-action")?.value || "";
  const scope = ui.scope;
  const current = () => requestId === ui.contactsAuditRequest && ui.contactsView === "audit" &&
    $("contacts-session")?.value === session && ui.scope === scope &&
    ($("contacts-audit-search")?.value.trim() || "") === q && ($("contacts-audit-action")?.value || "") === action;
  ui.contactsAudit = [];
  box.innerHTML = "";
  box.appendChild(el("p", "muted", "读取审计记录…"));
  try {
    if (!ui.contactsMeta || !Object.keys(ui.contactsMeta).length) await loadContactsMeta();
    if (!current()) return;
    const data = await apiGet("profile/weaver/audit", {
      session, q, action, limit: 200,
    });
    if (!current()) return;
    ui.contactsAudit = data.items || [];
    box.innerHTML = "";
    if (!ui.contactsAudit.length) {
      box.appendChild(emptyState("🧾", "没有符合条件的画像变更记录。"));
      return;
    }
    ui.contactsAudit.forEach((item) => {
      const row = el("div", "contacts-audit-row");
      const head = el("div", "contacts-audit-head");
      head.appendChild(el("span", "contacts-audit-time", item.at || ""));
      head.appendChild(el("span", "pill", item.field_name || "整条画像"));
      head.appendChild(el("span", "muted", item.subject_name || item.subject_user_id || ""));
      const action = el(
        "span",
        "contacts-audit-action",
        item.action_label || item.action || "变更",
      );
      head.appendChild(action);
      row.appendChild(head);
      const change = `${item.old_value ?? "（空）"} → ${item.new_value ?? "（空）"}`;
      row.appendChild(el("div", "contacts-audit-change", String(change)));
      const metaBits = [
        item.actor_type,
        item.actor_name || item.actor_id,
        item.evidence ? `依据：${item.evidence}` : "",
      ].filter(Boolean);
      row.appendChild(el("div", "contacts-audit-meta muted", metaBits.join(" · ")));
      box.appendChild(row);
    });
  } catch (error) {
    if (!current()) return;
    box.innerHTML = "";
    box.appendChild(emptyState("🧾", error.message || "读取审计失败"));
  }
}

async function loadContactsData() {
  const box = $("contacts-data");
  if (!box) return;
  box.innerHTML = "";
  box.appendChild(el("p", "muted", "读取迁移信息…"));
  try {
    if (!ui.contactsMeta || !Object.keys(ui.contactsMeta).length) await loadContactsMeta();
    const backups = await apiGet("profile/weaver/backup");
    ui.contactsBackups = backups.items || [];
    box.innerHTML = "";

    const intro = el("div", "contact-section");
    intro.appendChild(el("h3", "", "画像数据"));
    intro.appendChild(
      el(
        "p",
        "hint-line",
        `当前数据目录：${ui.contactsMeta.data_dir || "未知"}。` +
          (ui.contactsMeta.legacy_imported
            ? ` 已自动继承：${ui.contactsMeta.legacy_source_dir || "原心迹画像数据目录"}。`
            : " 未检测到可继承的原「心迹画像」数据。"),
      ),
    );
    const actions = el("div", "contacts-data-actions");
    [
      ["export", "导出全部画像"],
      ["export-masked", "导出脱敏副本"],
      ["export-audit", "导出审计 CSV"],
      ["import", "导入画像 Bundle"],
      ["backup", "立即备份"],
      ["records", "高级记录管理"],
    ].forEach(([action, label]) => {
      const button = el("button", action === "export" ? "primary" : "ghost", label);
      button.type = "button";
      button.dataset.dataAct = action;
      actions.appendChild(button);
    });
    intro.appendChild(actions);
    box.appendChild(intro);

    const backupCard = el("div", "contact-section");
    backupCard.appendChild(el("h3", "", "备份"));
    if (!ui.contactsBackups.length) {
      backupCard.appendChild(el("p", "muted", "还没有备份。点「立即备份」创建第一份。"));
    } else {
      ui.contactsBackups.forEach((item) => {
        const row = el("div", "contacts-backup-row");
        row.appendChild(el("span", "contacts-backup-name", item.name));
        row.appendChild(el("span", "muted", `${formatBytes(item.size)} · ${item.modified_at || ""}`));
        const restore = el("button", "ghost tiny", "恢复");
        restore.type = "button";
        restore.dataset.dataAct = "restore";
        restore.dataset.name = item.name;
        row.appendChild(restore);
        const download = el("button", "ghost tiny", "下载");
        download.type = "button";
        download.dataset.dataAct = "download-backup";
        download.dataset.name = item.name;
        row.appendChild(download);
        const drop = el("button", "ghost tiny danger", "删除");
        drop.type = "button";
        drop.dataset.dataAct = "delete-backup";
        drop.dataset.name = item.name;
        row.appendChild(drop);
        backupCard.appendChild(row);
      });
    }
    box.appendChild(backupCard);
  } catch (error) {
    box.innerHTML = "";
    box.appendChild(emptyState("💾", error.message || "读取迁移信息失败"));
  }
}

function formatBytes(value) {
  let size = Number(value) || 0;
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 10 || index === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
}

async function contactsDataAction(node) {
  const action = node.dataset.dataAct;
  try {
    if (action === "export") {
      await bridge.download(
        "profile/weaver/export",
        { include_audit: true },
        "my-world-profiles.json",
      );
      return;
    }
    if (action === "export-masked") {
      await bridge.download(
        "profile/weaver/export",
        { include_audit: true, mask: true },
        "my-world-profiles-masked.json",
      );
      return;
    }
    if (action === "export-audit") {
      const session = $("contacts-session") ? $("contacts-session").value : "";
      await bridge.download(
        "profile/weaver/audit-csv",
        { session },
        "my-world-profile-audit.csv",
      );
      return;
    }
    if (action === "import") {
      openFormDialog({
        title: "导入画像 Bundle",
        hint: "粘贴原「心迹画像」或本插件导出的 JSON。合并模式会保留现有字段，仅覆盖同名字段。",
        wide: true,
        fields: [
          {
            key: "mode",
            label: "导入方式",
            type: "select",
            options: [
              { value: "merge", label: "合并（推荐）" },
              { value: "overwrite", label: "覆盖同一个人" },
              { value: "replace", label: "替换全部" },
            ],
            value: "merge",
          },
          {
            key: "payload",
            label: "Bundle JSON",
            type: "textarea",
            rows: 16,
            value: "",
          },
        ],
        confirmText: "开始导入",
        onSubmit: async (values) => {
          let payload;
          try {
            payload = JSON.parse(values.payload || "{}");
          } catch (error) {
            toast(`JSON 解析失败：${error.message}`);
            return false;
          }
          const result = await apiPost("profile/weaver/import-bundle", {
            mode: values.mode || "merge",
            payload,
          });
          toast(result.message || "导入完成");
          await loadContactsData();
          await loadContacts();
          return true;
        },
      });
      return;
    }
    if (action === "backup") {
      const result = await apiPost("profile/weaver/backup", {
        action: "create",
        tag: "manual",
      });
      toast(result.message || "已备份");
      await loadContactsData();
      return;
    }
    if (action === "records") {
      openProfileRecordsManager();
      return;
    }
    if (action === "download-backup") {
      await bridge.download(
        "profile/weaver/backup-download",
        { name: node.dataset.name },
        node.dataset.name,
      );
      return;
    }
    if (action === "restore" || action === "delete-backup") {
      const name = node.dataset.name;
      const restore = action === "restore";
      const sure = await confirmDialog({
        title: restore ? `恢复备份「${name}」？` : `删除备份「${name}」？`,
        message: restore
          ? "当前全部画像会被这份备份替换；恢复前会自动再备份一次。"
          : "备份文件会永久删除，画像本身不动。",
        confirmText: restore ? "恢复" : "删除",
      });
      if (!sure) return;
      const result = await apiPost("profile/weaver/backup", {
        action: restore ? "restore" : "delete",
        name,
      });
      toast(result.message || "完成");
      await loadContactsData();
      await loadContacts();
    }
  } catch (error) {
    toast(error.message || "操作失败");
  }
}

function openProfileRecordsManager() {
  const selected = new Set();
  let rows = [];
  openCustomDialog({
    title: "高级画像记录管理",
    hint: "这里只显示当前所选会话的底层记录，用于排查异常和批量清理；其它会话不会显示或受影响。",
    confirmText: "关闭",
    hideCancel: true,
    wide: true,
    onSubmit: () => true,
    build: (body) => {
      const controls = el("div", "contacts-library-toolbar");
      const search = document.createElement("input");
      search.placeholder = "搜索姓名 / QQ / 字段内容";
      const locked = document.createElement("input");
      locked.type = "checkbox";
      const lockedLabel = el("label", "inline contacts-library-locked");
      lockedLabel.appendChild(locked);
      lockedLabel.appendChild(el("span", "", "只看字段锁"));
      const exportButton = el("button", "ghost tiny", "导出选中");
      exportButton.type = "button";
      const deleteButton = el("button", "ghost tiny danger", "删除选中");
      deleteButton.type = "button";
      controls.appendChild(search);
      controls.appendChild(lockedLabel);
      controls.appendChild(exportButton);
      controls.appendChild(deleteButton);
      body.appendChild(controls);
      const summary = el("p", "muted", "加载中…");
      body.appendChild(summary);
      const list = el("div", "contacts-library-list");
      body.appendChild(list);

      const updateSummary = () => {
        summary.textContent = `${rows.length} 条记录 · 已选择 ${selected.size} 条`;
      };
      const paint = () => {
        list.innerHTML = "";
        rows.forEach((item) => {
          const row = el("div", "contacts-library-row");
          row.dataset.libraryKey = item.key;
          const check = document.createElement("input");
          check.type = "checkbox";
          check.checked = selected.has(item.key);
          check.addEventListener("change", () => {
            if (check.checked) selected.add(item.key);
            else selected.delete(item.key);
            updateSummary();
          });
          row.appendChild(check);
          const identity = el("div", "contacts-library-identity");
          identity.appendChild(el("strong", "", item.display_name || item.user_id));
          identity.appendChild(
            el("span", "mono muted", `${item.key} · ${item.session_id || "全局"}`),
          );
          row.appendChild(identity);
          const preview = el("div", "contacts-library-preview");
          (item.preview || []).slice(0, 3).forEach((field) =>
            preview.appendChild(
              el("span", "contacts-library-fact", `${field.name}：${field.value}`),
            ),
          );
          row.appendChild(preview);
          const meta = el("div", "contacts-library-meta");
          meta.appendChild(
            el("span", "pill", `${Math.round(num(item.completeness) * 10) / 10}%`),
          );
          meta.appendChild(el("span", "muted", `${num(item.field_count)} 个字段`));
          if (num(item.locked_count)) {
            meta.appendChild(el("span", "pill pill-lock", `${num(item.locked_count)} 个锁`));
          }
          row.appendChild(meta);
          list.appendChild(row);
        });
        updateSummary();
      };
      const load = async () => {
        const data = await apiGet("profile/weaver/library", {
          session: $("contacts-session") ? $("contacts-session").value : "",
          q: search.value.trim(),
          locked_only: locked.checked ? 1 : 0,
          page_size: 200,
        });
        rows = data.items || [];
        paint();
      };
      search.addEventListener("input", () => {
        window.clearTimeout(search._timer);
        search._timer = window.setTimeout(() => load().catch(() => {}), 220);
      });
      locked.addEventListener("change", () => load().catch(() => {}));
      exportButton.addEventListener("click", async () => {
        if (!selected.size) {
          toast("先选择记录");
          return;
        }
        await bridge.download(
          "profile/weaver/export",
          { keys: [...selected].join(","), include_audit: true },
          "my-world-profile-records.json",
        );
      });
      deleteButton.addEventListener("click", async () => {
        if (!selected.size) {
          toast("先选择记录");
          return;
        }
        const sure = await confirmDialog({
          title: `删除选中的 ${selected.size} 条记录？`,
          message: "只删除底层画像记录，联系人关系与好感保留。",
          confirmText: "删除",
        });
        if (!sure) return;
        await apiPost("profile/weaver/delete", { keys: [...selected] });
        selected.clear();
        await load();
      });
      load().catch((error) => toast(error.message || "读取记录失败"));
    },
  });
}

async function loadContacts() {
  return contactWorkbench.reload();
}

function renderContactsList() {
  const box = $("contacts-list");
  const keyword = ($("contacts-search") ? $("contacts-search").value : "").trim();
  box.innerHTML = "";
  const rows = ui.contacts
    .filter((item) => {
      if (ui.contactsFilter === "detailed" && !item.has_detailed_profile) return false;
      if (ui.contactsFilter === "locked" && !num(item.profile_locked_count)) return false;
      if (ui.contactsFilter === "duplicates" && num(item.profile_record_count) < 2) {
        return false;
      }
      if (!keyword) return true;
      const preview = (item.profile_preview || [])
        .map((field) => `${field.name || ""} ${field.value || ""}`)
        .join(" ");
      return [
        item.name,
        item.display_name,
        item.user_id,
        item.digest,
        item.qq_name,
        preview,
        weaverPreviewText(item.weaver),
        (item.weaver || {}).display_name,
      ].some((value) => String(value || "").includes(keyword));
    })
    .sort((left, right) => {
      const byName = String(left.name || left.user_id || "").localeCompare(String(right.name || right.user_id || ""), "zh-CN")
        || String(left.user_id).localeCompare(String(right.user_id));
      if (ui.contactsSort === "name") {
        return byName;
      }
      if (ui.contactsSort === "affinity" || ui.contactsSort === "affinity_asc") {
        return (num(right.affinity) - num(left.affinity)) * (ui.contactsSort === "affinity_asc" ? -1 : 1) || byName;
      }
      if (ui.contactsSort === "profile") {
        return num((right.weaver || {}).completeness) - num((left.weaver || {}).completeness) || byName;
      }
      if (ui.contactsSort === "messages") return num(right.message_count) - num(left.message_count) || byName;
      return num(right.last_seen_at) - num(left.last_seen_at) || byName;
    });
  if ($("contacts-count")) $("contacts-count").textContent = `${rows.length} 人`;
  if (!rows.length) {
    box.appendChild(
      emptyState(
        "👥",
        keyword || ui.contactsFilter !== "all"
          ? "没有符合当前筛选的联系人。"
          : "还没有认识的人。",
      ),
    );
    return;
  }
  rows.forEach((item) => {
    const card = el("button", "contact-card");
    card.type = "button";
    card.dataset.user = item.user_id;
    card.setAttribute("aria-label", `查看 ${item.name || item.user_id} 的档案`);
    card.style.setProperty("--person-color", personColor(item.user_id));
    const head = el("span", "people-card-head");
    const identity = el("span", "people-card-identity");
    identity.append(el("strong", "people-card-name", item.name || item.user_id),
      el("span", "people-qq", `QQ ${item.user_id}`));
    head.append(personAvatar(el, item.user_id, item.name), identity);
    if (num(item.profile_locked_count)) head.append(el("span", "social-status", `${num(item.profile_locked_count)} 项已锁定`));
    card.append(head);
    const preview = Array.isArray(item.profile_preview) ? item.profile_preview : [];
    const description = typeof item.digest === "string" ? item.digest : "";
    card.append(el("p", "contact-card-description", description || (preview.length
      ? "她记得的偏好与日常，正在一点点拼成这个人的样子。"
      : "还在慢慢了解。聊过的小事，会成为她记得的细节。")));
    const facts = el("span", "contact-card-facts");
    for (const field of preview.slice(0, 3)) {
      const line = el("span", "contact-card-fact");
      line.append(el("span", "", field.name || "资料"), el("b", "", String(field.value || "")));
      facts.append(line);
    }
    if (!preview.length) {
      const line = el("span", "contact-card-fact");
      line.append(el("span", "", "相识"), el("b", "", num(item.days) ? `${num(item.days)} 个日子里见过面` : "等待下一次交谈"));
      facts.append(line);
    }
    card.append(facts);
    const coverage = el("span", "contact-card-coverage");
    const track = el("span", "contact-card-track");
    const fill = el("i");
    const completeness = Math.max(0, Math.min(100, num(item.weaver?.completeness)));
    fill.style.width = `${completeness}%`;
    track.append(fill);
    coverage.append(el("span", "", `画像 ${Math.round(completeness)}%`), track,
      el("span", "", `${num(item.message_count)} 句交谈`));
    card.append(coverage);
    const foot = el("span", "people-card-foot");
    foot.append(el("span", "", item.last_seen_at ? `最近见面 ${formatStamp(item.last_seen_at)}` : "尚未见面"),
      el("b", "", "展开档案 ↗"));
    card.append(foot);
    box.append(card);
  });
}

function renderContactPlaces() {
  const box = $("contacts-places");
  if (!box) return;
  box.innerHTML = "";
  const options = scopeOptions({ withMembers: true });
  if (!options.length) {
    box.appendChild(el("p", "muted", "还没有白名单会话。"));
    return;
  }
  options.forEach((item) => {
    box.appendChild(el("div", "contact-place", item.label));
  });
}

/** 好感日志里的来源标签：一眼看出这次是谁改的。 */
const AFFINITY_SOURCE_LABELS = {
  chat: "她自己判断",
  presence: "混脸熟",
  decay: "慢慢回落",
  consolidate: "睡眠整理",
  remember: "当场记住",
  manual: "手动改的",
};

async function loadContactDetail(userId) {
  return contactWorkbench.select(userId);
}

function setContactDetailTab(tab) {
  contactWorkbench.setPanel(tab);
}

function contactRecordsSection(data) {
  const card = el("details", "contact-section contact-records-section");
  card.dataset.contactPanel = "activity";
  const records = data.weaver_records || [];
  const canEdit = !ui.contactsMeta || ui.contactsMeta.webui_allow_edit !== false;
  const head = el("summary", "section-head");
  head.appendChild(el("h3", "", `数据来源（${records.length}）`));
  if (canEdit && records.length > 1) {
    const merge = el("button", "primary tiny", "合并到当前会话记录");
    merge.dataset.act = "records-merge";
    head.appendChild(merge);
  }
  card.appendChild(head);
  card.appendChild(
    el(
      "p",
      "hint-line",
      "这里只显示当前会话作用域内的画像记录；其它群聊或私聊的记录不会并进来，也不会在这里删除。",
    ),
  );
  if (!records.length) {
    card.appendChild(
      el("p", "muted", "还没有详细画像记录，可以在「画像字段」里添加第一条。"),
    );
    return card;
  }
  const list = el("div", "contact-record-list");
  records.forEach((record) => {
    const row = el("div", "contact-record-row");
    const main = el("div", "contact-record-main");
    main.appendChild(
      el(
        "strong",
        "",
        record.session_id
          ? sessionShortName(record.session_id)
          : "当前共享记录",
      ),
    );
    main.appendChild(
      el(
        "span",
        "muted mono",
        `${record.key || ""} · ${num(record.fields?.length)} 个字段 · ` +
          `${num(record.locked_count)} 个锁 · ${record.updated_at || "时间未知"}`,
      ),
    );
    row.appendChild(main);
    row.appendChild(
      el(
        "span",
        "pill",
        `${Math.round(num(record.completeness) * 10) / 10}% 完整`,
      ),
    );
    if (canEdit) {
      const drop = el("button", "ghost tiny danger", "删除记录");
      drop.dataset.act = "record-delete";
      drop.dataset.key = record.key || "";
      row.appendChild(drop);
    }
    list.appendChild(row);
  });
  card.appendChild(list);
  return card;
}

function contactWeaverSection(data) {
  const detail = data.weaver || {};
  const canEdit = !ui.contactsMeta || ui.contactsMeta.webui_allow_edit !== false;
  const managedNames = new Set(["昵称", "称呼", "网名", "名字", "别名"]);
  const visibleFields = (detail.fields || []).filter(
    (field) => !managedNames.has(String(field.name || "")),
  );
  const card = el("details", "contact-section contact-weaver-section");
  card.open = ui.contactFieldsExpanded !== false;
  card.addEventListener("toggle", () => { ui.contactFieldsExpanded = card.open; });
  const head = el("summary", "section-head");
  head.appendChild(el("h3", "", "关于这个人"));
  head.appendChild(el("span", "contact-field-count", `${visibleFields.length} 个字段`));
  head.appendChild(el("span", "contact-fold-label"));
  if (canEdit) {
    const add = el("button", "ghost tiny", "添加字段…");
    add.type = "button";
    add.dataset.act = "weaver-add";
    add.addEventListener("click", (event) => event.preventDefault());
    head.appendChild(add);
  }
  card.appendChild(head);

  if (!detail.key) {
    const badge = $("contacts-detail-completeness");
    if (badge) badge.classList.add("hidden");
    card.appendChild(
      el(
        "p",
        "hint-line",
        "这个人还没有字段画像。可以手动添加，也可以等她在聊天中使用画像工具自然记录。",
      ),
    );
    return card;
  }

  const badge = $("contacts-detail-completeness");
  if (badge) {
    badge.classList.remove("hidden");
    badge.textContent = `完整度 ${Math.round(num(detail.completeness) * 10) / 10}%`;
  }
  const meta = el("p", "hint-line");
  meta.textContent =
    `${(detail.fields || []).length} 个已填字段 · ${detail.locked_count || 0} 个字段锁` +
    ` · 更新于 ${detail.updated_at || "未知"}`;
  card.appendChild(meta);
  if (!canEdit) {
    card.appendChild(
      el("p", "hint-line", "插件配置已关闭通讯录写操作，当前为只读。"),
    );
  }

  if (visibleFields.length) {
    const fields = el("div", "weaver-field-list");
    visibleFields.forEach((field) => {
      const row = el("div", "weaver-field-row");
      const top = el("div", "weaver-field-head");
      const name = el("strong", "weaver-field-name", field.name);
      top.appendChild(name);
      if (field.shared) top.appendChild(el("span", "pill", "全局共享"));
      if (field.is_custom) top.appendChild(el("span", "pill", "自定义"));
      if (field.locked) top.appendChild(el("span", "pill pill-lock", "已锁定"));
      if (field.updated_at) {
        top.appendChild(el("span", "weaver-field-time", field.updated_at));
      }
      row.appendChild(top);
      row.appendChild(el("div", "weaver-field-value", String(field.value || "")));
      if (field.evidence) {
        const evidence = el("details", "contact-evidence");
        evidence.appendChild(el("summary", "", "来源与依据"));
        evidence.appendChild(el("p", "muted", field.evidence));
        row.appendChild(evidence);
      }
      if (canEdit) {
        const actions = el("div", "weaver-field-actions");
        const edit = el("button", "ghost tiny", "编辑");
        edit.type = "button";
        edit.dataset.act = "weaver-edit";
        edit.dataset.field = field.name;
        actions.appendChild(edit);
        const lock = el("button", "ghost tiny", field.locked ? "解锁" : "锁定");
        lock.type = "button";
        lock.dataset.act = "weaver-lock";
        lock.dataset.field = field.name;
        lock.dataset.locked = field.locked ? "1" : "0";
        actions.appendChild(lock);
        const history = el("button", "ghost tiny", "历史");
        history.type = "button";
        history.dataset.act = "weaver-history";
        history.dataset.field = field.name;
        actions.appendChild(history);
        const drop = el("button", "ghost tiny danger", "删除");
        drop.type = "button";
        drop.dataset.act = "weaver-delete";
        drop.dataset.field = field.name;
        actions.appendChild(drop);
        row.appendChild(actions);
      }
      fields.appendChild(row);
    });
    card.appendChild(fields);
  } else {
    card.appendChild(el("p", "muted", "还没有填写详细字段。"));
  }

  if ((detail.notes || []).length) {
    const notes = el("div", "weaver-notes");
    notes.appendChild(el("h4", "", "画像备注（会带给模型）"));
    detail.notes.forEach((note, index) => {
      const source = (detail.note_entries || []).find((entry) => entry.text === note);
      const row = el("div", "weaver-note-row");
      row.appendChild(el("span", "", `${index + 1}. ${note}`));
      if (source?.shared) row.appendChild(el("span", "pill", "全局共享"));
      if (canEdit) {
        const drop = el("button", "ghost tiny danger", "删除");
        drop.type = "button";
        drop.dataset.act = "weaver-note-delete";
        drop.dataset.index = String(source?.index || index + 1);
        drop.dataset.key = source?.record_key || "";
        drop.dataset.shared = source?.shared ? "1" : "0";
        row.appendChild(drop);
      }
      notes.appendChild(row);
    });
    card.appendChild(notes);
  }
  return card;
}

function renderContactDetail(data) {
  const box = $("contacts-detail");
  const person = data.person || {};
  const identity = data.identity || {};
  ui.contactUser = data.user_id;
  const displayName =
    identity.display_name || person.call_me || person.name || data.user_id;
  $("contacts-title").textContent = displayName;
  $("contacts-subtitle").textContent =
    `QQ ${data.user_id} · ` +
    `${identity.call_him ? `她叫这个人「${identity.call_him}」` : "认识与经历"}`;
  $("contacts-toolbar-summary").textContent =
    `${displayName} · ${person.level?.name || "陌生人"} · 好感 ${Math.round(num(person.affinity))}`;
  $("contacts-avatar").textContent = String(displayName).trim().slice(0, 1) || "?";
  const affinityBadge = $("contacts-detail-affinity");
  if (affinityBadge) {
    affinityBadge.classList.remove("hidden");
    affinityBadge.textContent =
      `${person.level?.name || "陌生人"} · 好感 ${Math.round(num(person.affinity))}` +
      ` · 聊过 ${num(person.message_count)} 句 · ${formatStamp(person.last_seen_at)}`;
  }
  box.innerHTML = "";
  renderContactsList();

  const profileSection = contactWeaverSection(data);
  profileSection.dataset.contactPanel = "profile";
  box.appendChild(profileSection);
  const identitySection = el("details", "contact-section contact-identity-section");
  identitySection.dataset.contactPanel = "profile";
  const identityHead = el("summary", "section-head");
  identityHead.appendChild(el("h3", "", "称呼与备注"));
  const identitySave = el("button", "primary tiny", "保存");
  identitySave.dataset.act = "fields-save";
  identitySection.appendChild(identityHead);
  const callMe = el("input");
  callMe.placeholder = "他希望你怎么称呼他（例如：阿岚）";
  callMe.value = person.call_me || "";
  callMe.dataset.act = "field-call-me";
  const callHim = el("input");
  callHim.placeholder = "你私下怎么称呼他（例如：小笨蛋）";
  callHim.value = person.call_him || "";
  callHim.dataset.act = "field-call-him";
  const note = el("input");
  note.placeholder = "画像备注（会带给模型）";
  note.value = person.note || "";
  note.dataset.act = "field-note";
  const digest = el("input");
  digest.placeholder = "缩略版画像（给别人看的那一行）";
  digest.value = person.digest || "";
  digest.dataset.act = "field-digest";
  [callMe, callHim, note, digest].forEach((node) => identitySection.appendChild(node));
  identitySection.appendChild(identitySave);
  identitySection.appendChild(
    el(
      "p",
      "hint-line contact-identity-help",
      "称呼、画像备注与摘要会供模型参考。稳定资料放在字段中，近期事件放在经历中。",
    ),
  );
  box.insertBefore(identitySection, profileSection);
  if (person.digest) {
    const overview = el("details", "contact-section contact-overview-card");
    overview.dataset.contactPanel = "profile";
    overview.appendChild(el("summary", "", `概述 · ${person.digest}`));
    overview.appendChild(el("p", "", person.digest));
    box.prepend(overview);
  }

  // 三、称呼与备注的维护入口（输入框在资料页顶部的统一身份卡片里）
  const managedActions = el("div", "contact-managed-actions");
  const nicknameHistory = el("button", "ghost tiny", "昵称变更历史");
  nicknameHistory.dataset.act = "weaver-history";
  nicknameHistory.dataset.field = "昵称";
  managedActions.appendChild(nicknameHistory);
  const noteHistory = el("button", "ghost tiny", "备注变更历史");
  noteHistory.dataset.act = "weaver-history";
  noteHistory.dataset.field = "备注";
  managedActions.appendChild(noteHistory);
  const interactionHistory = el("button", "ghost tiny", "相处习惯与互动依据");
  const interactionSession = $("contacts-session").value;
  const interactionUser = data.user_id;
  interactionHistory.onclick = () => socialLearning.openPerson(interactionSession, interactionUser);
  managedActions.appendChild(interactionHistory);
  if (data.interaction?.habits?.length) {
    const habits = el("div", "contact-section");
    habits.appendChild(el("h3", "", "相处习惯"));
    for (const habit of data.interaction.habits) habits.appendChild(el("p", "", habit.text));
    identitySection.appendChild(habits);
  }
  identitySection.appendChild(managedActions);

  // 四、事实列表
  const factCard = el("div", "contact-section");
  factCard.dataset.contactPanel = "profile";
  factCard.appendChild(el("h3", "", "共同经历与近况"));
  factCard.appendChild(el("p", "hint-line", "稳定偏好和身份看上方资料；发生过的事、约定与近期变化记在这里。"));
  const factRows = el("div", "list");
  // 攒多了会很长：置顶的永远在，其余默认只显示最近几条，想看全部再展开
  const allFacts = data.knowledge?.facts || data.facts || [];
  const pinnedFacts = allFacts.filter((item) => item.pinned);
  const restFacts = allFacts.filter((item) => !item.pinned);
  const FACT_PREVIEW = 8;
  const visibleFacts = [...pinnedFacts, ...restFacts.slice(0, FACT_PREVIEW)];
  const hiddenFacts = restFacts.slice(FACT_PREVIEW);
  const factRow = (item, target = factRows) => {
    const row = el("article", "contact-line");
    const kind = el("span", "pill", item.kind || "其他");
    row.appendChild(kind);
    const text = el("span", "", item.text || "");
    if (item.pinned) text.classList.add("pinned");
    row.appendChild(text);
    if (item.status && item.status !== "active") {
      row.appendChild(el("span", "muted", `（${item.status === "past" ? "已过期" : "待确认"}）`));
    }
    if (item.evidence) {
      const evidence = el("details", "contact-evidence");
      evidence.appendChild(el("summary", "", "来源与依据"));
      evidence.appendChild(el("p", "muted", item.evidence));
      row.appendChild(evidence);
    }
    if (item.status === "candidate") {
      const accept = el("button", "ghost tiny", "核对后采用"); accept.dataset.act = "fact-resolve";
      accept.dataset.id = item.id; accept.dataset.updatedAt = item.updated_at; row.append(accept);
    }
    if (item.last_confirmed_at) {
      row.appendChild(
        el("span", "muted", `｜${formatStamp(item.last_confirmed_at)}`),
      );
    }
    const pin = el("button", "ghost tiny", item.pinned ? "取消置顶" : "置顶");
    pin.dataset.act = "fact-pin";
    pin.dataset.id = item.id;
    pin.dataset.pinned = item.pinned ? "0" : "1";
    row.appendChild(pin);
    const drop = el("button", "ghost tiny", "删");
    drop.dataset.act = "fact-delete";
    drop.dataset.id = item.id;
    row.appendChild(drop);
    target.appendChild(row);
  };
  // 注意：不能写成 forEach(factRow)——forEach 会把「下标」当第二个参数传进去，
  // target 就成了数字，appendChild 直接报错（画像整块读不出来）。
  visibleFacts.forEach((item) => factRow(item));
  if (hiddenFacts.length) {
    const more = el("details", "contact-more");
    more.appendChild(el("summary", "", `还有 ${hiddenFacts.length} 条（展开）`));
    const moreBox = el("div", "list");
    hiddenFacts.forEach((item) => factRow(item, moreBox));
    more.appendChild(moreBox);
    factRows.appendChild(more);
  }
  if (!allFacts.length) {
    factRows.appendChild(el("p", "muted", "还没记下关于他的事。"));
  }
  factCard.appendChild(factRows);
  const factAdd = el("div", "contact-inline");
  const kindSelect = el("select");
  ["基本信息", "喜好", "厌恶", "习惯", "关系", "约定", "近况", "other"].forEach((kind) =>
    kindSelect.appendChild(option(kind, kind)),
  );
  const factInput = el("input");
  factInput.placeholder = "例如：周五要面试，答应之后聊聊结果";
  factInput.dataset.act = "fact-input";
  const factButton = el("button", "primary tiny", "记下");
  factButton.dataset.act = "fact-add";
  factAdd.appendChild(kindSelect);
  factAdd.appendChild(factInput);
  factAdd.appendChild(factButton);
  factCard.appendChild(factAdd);
  const forget = el("button", "danger tiny", "忘掉这个人");
  forget.dataset.act = "person-forget";
  factCard.appendChild(forget);
  box.appendChild(factCard);
  if (data.model_context) {
    const preview = el("details", "contact-section contact-context-preview");
    preview.dataset.contactPanel = "profile";
    preview.appendChild(el("summary", "", "模型可见资料"));
    preview.appendChild(el("p", "hint-line", "这个联系人作为当前说话人时的资料预览。实际请求还会包含世界状态、相关记忆和本轮消息。"));
    preview.appendChild(el("pre", "pre", data.model_context));
    box.appendChild(preview);
  }
  box.appendChild(contactRecordsSection(data));
  setContactDetailTab(ui.contactDetailTab || "profile");
}

/** 预览整理的结果：提示词、模型原话、解析出来的 JSON 都摆出来。 */
/**
 * 关系编辑弹窗：当前 / 他自称 / 曾经 + 加关系。
 * 每一行改完就地重画（数据已经由 loadContacts 重新取过），不用关掉再开。
 */
function renderConsolidatePreview(result) {
  const box = $("contacts-detail");
  if (!box) return;
  const card = el("div", "contact-section contact-preview");
  card.appendChild(el("h3", "", "整理预览（没有写库）"));
  card.appendChild(el("p", "hint-line", result.note || ""));
  const parsed = result.parsed || {};
  const summary = [];
  if ((parsed.memories || []).length) summary.push(`要点 ${parsed.memories.length} 条`);
  if ((parsed.facts || []).length) summary.push(`关于他的事 ${parsed.facts.length} 条`);
  if ((parsed.relations || []).length) summary.push(`关系 ${parsed.relations.length} 条`);
  if ((parsed.digests || {}) && Object.keys(parsed.digests || {}).length) {
    summary.push(`缩略版 ${Object.keys(parsed.digests).length} 份`);
  }
  if (parsed.dream) summary.push("做了一个梦");
  card.appendChild(el("p", "", summary.join("、") || "模型没给出可用的改动"));
  const raw = el("pre", "contact-preview-raw");
  raw.textContent = (result.raw || "").slice(0, 1200);
  card.appendChild(el("p", "hint-line", "模型原话："));
  card.appendChild(raw);
  const promptBox = el("details", "contact-preview-prompt");
  promptBox.appendChild(el("summary", "", "看喂进去的提示词"));
  const user = el("pre", "contact-preview-raw");
  user.textContent = ((result.preview || {}).user || "").slice(0, 4000);
  promptBox.appendChild(user);
  card.appendChild(promptBox);
  box.insertBefore(card, box.firstChild);
}

async function contactAction(node) {
  const act = node.dataset.act;
  const session = $("contacts-session").value;
  const userId = ui.contactUser;
  if (!session || !userId || !ui.contactDetail) return;
  const detail = ui.contactDetail;
  const sourceField = (detail.weaver?.fields || []).find((field) => field.name === node.dataset.field);
  const sourceKey = node.dataset.key || sourceField?.record_key || "";
  const stillSelected = () => ui.contactUser === userId && $("contacts-session").value === session;
  const refreshDetail = () => stillSelected() ? loadContactDetail(userId) : Promise.resolve();
  try {
    if (act === "records-merge") {
      const result = await apiPost("profile/contact/records", {
        session,
        user_id: userId,
        action: "merge_all",
      });
      toast(result.message || "画像记录已合并");
      await refreshDetail();
      return;
    }
    if (act === "record-delete") {
      const key = node.dataset.key || "";
      const sure = await confirmDialog({
        title: "删除这条画像记录？",
        message: "只删除这一条会话记录；联系人的关系、好感和其它来源画像会保留。",
        confirmText: "删除",
      });
      if (!sure) return;
      await apiPost("profile/weaver/delete", { keys: [key] });
      toast("画像记录已删除");
      await refreshDetail();
      return;
    }
    if (act === "weaver-edit") {
      const fieldName = node.dataset.field;
      const field = (detail.weaver || {}).fields
        ? detail.weaver.fields.find((item) => item.name === fieldName)
        : null;
      openFormDialog({
        title: `编辑画像字段：${fieldName}`,
        hint: field?.shared ? "这是全局共享字段，修改会影响使用这条共享资料的会话。" : "修改当前会话的画像字段。",
        fields: [
          {
            key: "value",
            label: fieldName,
            type: "textarea",
            rows: 4,
            value: field ? field.value : "",
          },
        ],
        confirmText: "保存",
        onSubmit: async (values) => {
          await apiPost("profile/weaver/field", {
            key: sourceKey,
            session,
            user_id: userId,
            action: "upsert",
            field: fieldName,
            value: values.value,
          });
          toast("画像字段已更新");
          await refreshDetail();
          return true;
        },
      });
      return;
    } else if (act === "weaver-add") {
      const weaver = detail.weaver || {};
      const available = weaver.available_fields || [];
      openCustomDialog({
        title: "添加画像字段",
        hint: "优先使用已有字段；确有需要时也可以输入新的自定义字段名。",
        confirmText: "写入",
        build: (body) => {
          const field = el("label", "field");
          field.appendChild(el("span", "", "字段"));
          const select = document.createElement("select");
          available.forEach((item) => {
            if (item.filled) return;
            select.appendChild(option(item.name, item.name));
          });
          if (!select.options.length) select.appendChild(option("", "（已有字段都填过了）"));
          field.appendChild(select);
          body.appendChild(field);
          const custom = el("label", "field");
          custom.appendChild(el("span", "", "或填写自定义字段名"));
          const customInput = document.createElement("input");
          customInput.placeholder = "例如：最喜欢的国漫";
          customInput.id = "weaver-custom-field";
          custom.appendChild(customInput);
          body.appendChild(custom);
          const valueField = el("label", "field");
          valueField.appendChild(el("span", "", "值"));
          const valueInput = document.createElement("textarea");
          valueInput.rows = 3;
          valueInput.id = "weaver-custom-value";
          valueField.appendChild(valueInput);
          body.appendChild(valueField);
        },
        onSubmit: async () => {
          const fieldName =
            ($("weaver-custom-field") && $("weaver-custom-field").value.trim()) || "";
          const select = document.querySelector("#dialog-body select");
          const finalField = fieldName || (select ? select.value : "");
          const value = $("weaver-custom-value") ? $("weaver-custom-value").value.trim() : "";
          if (!finalField) {
            toast("先选一个字段");
            return false;
          }
          await apiPost("profile/weaver/field", {
            session,
            user_id: userId,
            action: "upsert",
            field: finalField,
            value,
          });
          toast("画像字段已更新");
          await refreshDetail();
          return true;
        },
      });
      return;
    } else if (act === "weaver-lock") {
      const field = node.dataset.field;
      const locked = node.dataset.locked === "1";
      await apiPost("profile/weaver/field", {
        key: sourceKey,
        session,
        user_id: userId,
        action: locked ? "unlock" : "lock",
        field,
      });
      toast(locked ? "字段已解锁" : "字段已锁定");
      await refreshDetail();
      return;
    } else if (act === "weaver-delete") {
      const sure = await confirmDialog({
        title: `删除「${node.dataset.field}」？`,
        message: sourceField?.shared
          ? "这是全局共享字段，删除会影响使用这条共享资料的会话，并写入审计记录。"
          : "这条字段会从当前会话画像中删除，并写入审计记录。",
        confirmText: "删除",
      });
      if (!sure) return;
      await apiPost("profile/weaver/field", {
        key: sourceKey,
        session,
        user_id: userId,
        action: "delete",
        field: node.dataset.field,
      });
      toast("字段已删除");
      await refreshDetail();
      return;
    } else if (act === "weaver-history") {
      const data = await apiGet("profile/weaver/history", {
        key: sourceKey,
        session,
        user_id: userId,
        field: node.dataset.field,
        limit: 20,
      });
      openCustomDialog({
        title: `${node.dataset.field} · 变更历史`,
        hint: "包含旧值、新值、操作者与原文依据。",
        confirmText: "关闭",
        hideCancel: true,
        build: (body) => {
          if (!(data.items || []).length) {
            body.appendChild(el("p", "muted", "还没有变更记录。"));
            return;
          }
          (data.items || []).forEach((item) => {
            const row = el("div", "weaver-history-row");
            row.appendChild(el("div", "weaver-history-head", `${item.at || ""} · ${item.action || ""}`));
            row.appendChild(el("div", "weaver-history-change", `${item.old_value || "（空）"} → ${item.new_value || "（空）"}`));
            if (item.evidence) row.appendChild(el("div", "muted", `依据：${item.evidence}`));
            body.appendChild(row);
          });
        },
      });
      return;
    } else if (act === "weaver-note-delete") {
      if (node.dataset.shared === "1" && !await confirmDialog({
        title: "删除共享备注？", message: "这条备注在多个会话共享，删除会影响所有使用它的会话。", confirmText: "删除",
      })) return;
      await apiPost("profile/weaver/field", {
        key: sourceKey,
        session,
        user_id: userId,
        action: "delete",
        field: `备注:${node.dataset.index}`,
      });
      toast("备注已删除");
      await refreshDetail();
      return;
    } else if (act === "fact-add") {
      const box = node.parentElement;
      const kind = box.querySelector("select").value;
      const input = box.querySelector("input");
      if (!input.value.trim()) throw new Error("先写点什么");
      await apiPost("profile/fact", {
        session,
        user_id: userId,
        action: "add",
        kind,
        text: input.value.trim(),
      });
    } else if (act === "fact-resolve") {
      await apiPost("profile/fact", {session, user_id: userId, action: "resolve", id: node.dataset.id, updated_at: Number(node.dataset.updatedAt)});
    } else if (act === "fact-pin") {
      await apiPost("profile/fact", {
        session,
        user_id: userId,
        action: "update",
        id: node.dataset.id,
        pinned: node.dataset.pinned === "1",
      });
    } else if (act === "fact-delete") {
      await apiPost("profile/fact", { session, user_id: userId, action: "delete", id: node.dataset.id });
    } else if (act === "fields-save") {
      const box = node.parentElement;
      await apiPost("profile/contact", {
        session,
        user_id: userId,
        call_me: box.querySelector("[data-act=field-call-me]").value,
        call_him: box.querySelector("[data-act=field-call-him]").value,
        note: box.querySelector("[data-act=field-note]").value,
        digest: box.querySelector("[data-act=field-digest]").value,
      });
    } else if (act === "person-forget") {
      // 插件页在 sandbox 的 iframe 里跑，没有 allow-modals：
      // window.confirm 会被浏览器拦掉（点了没反应），只能用自己的弹窗
      const sure = await confirmDialog({
        title: "忘掉这个人",
        message: "画像、事实、关系、好感记录都会删掉，而且没法撤回。",
        confirmText: "忘掉他",
      });
      if (!sure) return;
      await apiPost("profile/forget", { session, user_id: userId });
      if (stillSelected()) ui.contactUser = "";
    } else {
      return;
    }
    toast("改好了");
    if ($("contacts-session").value === session) await loadContacts();
  } catch (error) {
    toast(error.message || "没改成");
  }
}

/* ---------------- 内心活动：她自己留下的那些话 ---------------- */

async function loadThoughts() {
  const list = $("thoughts-list");
  if (!list) return;
  const session = $("thought-session") ? $("thought-session").value : "";
  if (ui.thoughtSession !== session) ui.thoughtDate = "";
  ui.thoughtSession = session;
  if (ui.thoughtJump?.session === session && ui.thoughtTab === "records") ui.thoughtTab = "inner";
  const requestId = ui.thoughtRequest = (ui.thoughtRequest || 0) + 1;
  $("thoughts-health")?.classList.add("hidden");
  $("thoughts-browse-status")?.classList.add("hidden");
  if (ui.thoughtTab === "records") {
    renderThoughtTabs();
    return emotionRecords.reload(session);
  }
  emotionRecords.clear();
  list.innerHTML = "";
  ui.thoughtRows = [];
  ui.browseStatus = null;
  ui.thoughtRenderLimit = 40;
  renderThoughtsPage();
  list.replaceChildren();
  if (!session) {
    list.appendChild(el("p", "muted", "还没有白名单会话。"));
    return;
  }
  list.appendChild(el("p", "muted", "读取中…"));
  try {
    const data = await apiGet("thoughts", { session, limit: 3000 });
    if (requestId !== ui.thoughtRequest || $("thought-session")?.value !== session) return;
    renderThoughts(data);
  } catch (error) {
    if (requestId !== ui.thoughtRequest) return;
    list.innerHTML = "";
    list.appendChild(el("p", "muted", error.message || "读取失败"));
  }
}

function renderThoughts(data) {
  const list = $("thoughts-list");
  if (!list) return;
  ui.thoughtRows = (data && data.thoughts) || [];
  ui.thoughtRenderLimit = 40;
  const jump = ui.thoughtJump;
  if (jump && jump.session === $("thought-session")?.value) {
    const found = ui.thoughtRows.find(row => row.detail?.speech?.id === jump.id);
    if (found) { ui.thoughtTab = found.browse_session ? "browse" : "inner"; ui.thoughtDate = ""; ui.thoughtRenderLimit = 3000; }
    else { toast("关联内心活动已不在当前保留范围内，可查看日志"); ui.thoughtJump = null; }
  }
  ui.browseStatus = data.browse || null;
  const health = $("thoughts-health");
  if (health && data.health) {
    const info = data.health;
    health.classList.remove("hidden");
    health.dataset.ok = String(Boolean(info.clock_recent && info.enabled));
    health.querySelector("summary").textContent = `${info.message} · ${info.current}`;
    health.querySelector("p").textContent = `${info.note} 最近生活推进：${info.last_tick_at ? formatStamp(info.last_tick_at) : "暂无记录"}；最近规划尝试：${info.last_plan_at ? formatStamp(info.last_plan_at) : "暂无记录"}。调用失败与预算可在「模型调用」和「运行」中查看。`;
  }
  renderThoughtsPage();
}

function renderThoughtsPage() {
  const list = $("thoughts-list");
  if (!list) return;
  renderThoughtTabs();
  if (ui.thoughtTab === "records") return;
  list.innerHTML = "";
  const browsing = ui.thoughtTab === "browse";
  const all = ui.thoughtRows || [];
  const categoryRows = all.filter(row => Boolean(row.browse_session) === browsing);
  updateThoughtDates($("thought-date"), categoryRows, ui.thoughtDate || "");
  const rows = categoryRows.filter(row => !ui.thoughtDate || thoughtDate(row) === ui.thoughtDate);
  $("thoughts-hint").textContent = browsing
    ? "安静读过的消息，也会在心里留下回声。阅读感想可按日期回看，超过 24 小时的感想不再作为近期对话参考。两类内心活动合计保留最近 3000 条。"
    : "聊后的心里话和自主生活的想法，可按日期回看。翻消息的感想在「翻消息时」查看，两类合计保留最近 3000 条。";
  renderBrowseStatus(browsing);
  const note = $("thoughts-note");
  if (!rows.length) {
    if (note) note.textContent = "";
    list.appendChild(
      el("p", "muted", ui.thoughtDate ? "这个日期没有保留的记录，可以选择全部日期或其它日期。" : browsing ? "这会儿还没有阅读感想。她可能尚未完成浏览，或这次想法未能记录；具体进度见上方。" : "还没有记录：等她说完一轮话，或者自己做一次决定，这里就会有。"),
    );
    return;
  }
  const limit = Math.min(rows.length, Math.max(40, Number(ui.thoughtRenderLimit) || 40));
  if (note) note.textContent = `共 ${rows.length} 条 · 当前显示 ${limit} 条`;
  rows.slice(0, limit).forEach((row, index) => {
    const item = el("div", "thought-row");
    item.dataset.thoughtIndex = String(index);
    if (ui.thoughtJump?.session === $("thought-session")?.value && row.detail?.speech?.id === ui.thoughtJump.id) {
      item.tabIndex = -1;
      requestAnimationFrame(() => { if (item.isConnected) { item.scrollIntoView({block: "center"}); item.focus(); } });
      ui.thoughtJump = null;
    }
    const head = el("div", "thought-head");
    head.appendChild(
      el("span", "thought-time", row.at ? formatStamp(row.at) : "（更早的记录）"),
    );
    if (row.node_name) head.appendChild(el("span", "thought-node", row.node_name));
    if (row.source) head.appendChild(el("span", "thought-source", row.source));
    if (row.browse_label) head.appendChild(el("span", "thought-chip", row.browse_label));
    const detail = row.detail || {};
    const hasSnapshot = ["env", "state", "mood", "who", "intent"].some((key) =>
      String(detail[key] || "").trim(),
    );
    if (!hasSnapshot) head.appendChild(el("span", "thought-legacy", "未附状态快照"));
    item.appendChild(head);
    if (detail.speech) item.appendChild(speechDecisionDetail(detail.speech, {showMotivation: false}));

    // 每条都按同一份详细快照展示；旧记录确实没有的字段会明确写出来。
    const stateText = stateLabelOf(detail.state || "", {}) || "未记录";
    const meta = el("div", "thought-detail-grid");
    [
      ["环境", detail.env || row.node_name || "未记录"],
      ["状态", stateText],
      ["心情", detail.mood || "未记录"],
      ["对象", detail.who || row.target || "没有特定对象"],
    ].forEach(([label, value]) => {
      const cell = el("div", "thought-detail-item");
      cell.appendChild(el("span", "thought-detail-label", label));
      cell.appendChild(el("span", "thought-detail-value", String(value)));
      meta.appendChild(cell);
    });
    item.appendChild(meta);

    const thoughtText = el("div", "thought-text");
    thoughtText.appendChild(el("span", "thought-label", "想法："));
    thoughtText.appendChild(
      document.createTextNode(String(row.content || detail.inner || "未记录")),
    );
    item.appendChild(thoughtText);
    item.appendChild(
      el("div", "thought-intent", `打算：${thoughtIntentText(row)}`),
    );
    if (row.browse_session && !detail.speech && detail.browse_reply?.reason) {
      const reason = detail.browse_reply.status === "reply_pending"
        ? "本次未进入接话判断：当时有对话等待回复或正在处理"
        : detail.browse_reply.reason;
      item.append(el("p", "muted", `接话：${reason}`));
    }

    if (row.browse_session) {
      const evidence = el("details", "thought-browse-sources");
      evidence.append(el("summary", "", row.browse_replied ? "阅读依据 · 已自然接话" : "阅读依据 · 仅留下感想，未发送消息"));
      for (const source of row.browse_sources || []) {
        const quote = el("blockquote");
        quote.append(el("small", "muted", `${source.name || "消息"} · ${source.at ? formatStamp(source.at) : "时间未记录"}`), el("p", "", String(source.text || "")));
        evidence.append(quote);
      }
      item.append(evidence);
    }
    // 回了谁、回了哪条、她回了什么：光有一句心里话看不出这一轮的来龙去脉
    if (row.target || row.quote || row.reply) {
      const context = el("div", "thought-context");
      if (row.target) {
        context.appendChild(el("span", "thought-chip", `与 ${row.target}`));
      }
      if (row.quote) {
        context.appendChild(el("span", "thought-quote", `对方：${row.quote}`));
      }
      if (row.reply) {
        context.appendChild(el("span", "thought-reply", `我：${row.reply}`));
      }
      item.appendChild(context);
    }
    list.appendChild(item);
  });
  const remaining = rows.length - limit;
  if (remaining > 0) {
    const more = el(
      "button",
      "ghost thought-more",
      `显示更早的 ${Math.min(40, remaining)} 条（还有 ${remaining} 条）`,
    );
    more.type = "button";
    more.addEventListener("click", () => {
      const previousLimit = limit;
      ui.thoughtRenderLimit = limit + 40;
      renderThoughtsPage();
      requestAnimationFrame(() => {
        const firstNew = list.querySelector(
          `[data-thought-index="${previousLimit}"]`,
        );
        if (firstNew && firstNew.scrollIntoView) {
          firstNew.scrollIntoView({ block: "center" });
        }
      });
    });
    list.appendChild(more);
  }
}

function renderThoughtTabs() {
  const active = ui.thoughtTab || "inner";
  const records = active === "records";
  $("thoughts-content").setAttribute("aria-labelledby", `thought-tab-${active}`);
  $("thoughts-list").classList.toggle("hidden", records);
  $("emotion-records").classList.toggle("hidden", !records);
  $("thought-date-field").classList.toggle("hidden", records);
  $("thoughts-clear").classList.toggle("hidden", records);
  if (records) {
    $("thoughts-note").textContent = "";
    $("thoughts-hint").textContent = "查看她自己的心事与对人的芥蒂。可修正内容、暂停对话参考，或在事情过去后标为已释怀。";
  }
  function select(next) {
    if (next === active) return;
    ui.thoughtTab = next;
    ui.thoughtRenderLimit = 40;
    if (records || next === "records") loadThoughts();
    else renderThoughtsPage();
  }
  const tabs = [...document.querySelectorAll("[data-thought-tab]")];
  tabs.forEach((button, index) => {
    const selected = button.dataset.thoughtTab === active;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.onclick = () => select(button.dataset.thoughtTab);
    button.onkeydown = event => {
      const next = {Home: 0, End: tabs.length - 1, ArrowLeft: (index - 1 + tabs.length) % tabs.length,
        ArrowRight: (index + 1) % tabs.length}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(tabs[next].dataset.thoughtTab);
      tabs[next].focus();
    };
  });
}

async function clearThoughts() {
  const session = $("thought-session") ? $("thought-session").value : "";
  if (!session || ui.thoughtTab === "records") return;
  const category = ui.thoughtTab === "browse" ? "browse" : "inner";
  const sure = await confirmDialog({
    title: category === "browse" ? "清空阅读感想" : "清空心里的话",
    message: "会清空当前会话、当前子页所有日期的记录。其他子页、浏览进度、状态、记忆、日志和日程保留。",
    confirmText: "清空",
  });
  if (!sure) return;
  try {
    const result = await apiPost("thoughts/clear", { session, category });
    toast(result.removed ? `清掉了 ${result.removed} 条` : "本来就是空的");
    loadThoughts();
  } catch (error) {
    toast(error.message || "清空失败");
  }
}

function renderBrowseStatus(visible) {
  const box = $("thoughts-browse-status"), info = ui.browseStatus;
  if (!box) return;
  box.classList.toggle("hidden", !visible || !info);
  box.replaceChildren();
  if (!visible || !info) return;
  const head = el("div", "browse-status-heading");
  head.append(el("span", "panel-eyebrow", "READING / 阅读节奏"), el("strong", "", info.reason || "等待空闲"));
  const settings = el("button", "ghost small", "浏览设置"); settings.type = "button";
  settings.onclick = openCurrentBrowseSettings;
  head.append(settings); box.append(head);
  const grid = el("div", "browse-status-grid");
  for (const [label, value, detail] of [
    [info.shared ? "生活组今日开始" : "今日开始浏览", `${info.started_today || 0} / ${info.daily_max || 0}`, "开始次数，包含中断或想法生成失败的浏览"],
    ["本会话最近读完", info.last_read_at ? formatStamp(info.last_read_at) : "暂无完成记录", info.last_result === "quiet" ? "旧版阅读未记录想法；新版成功读完必留想法" : info.last_result === "feeling" ? "已记录本次想法" : "旧版未统计完成次数"],
    ["最早可再浏览", info.next_at > Date.now() / 1000 ? formatStamp(info.next_at) : "间隔已满足", `至少间隔 ${info.cooldown_minutes || 120} 分钟，仍需等到空闲`],
    ["浏览后接话", info.reply_enabled ? (info.reply_allowed ? "由她决定是否接话" : "未获发言授权") : "安静阅读", "想法会记录，接话可选择；只接仍在进行的话题"],
  ]) {
    const item = el("div", "browse-status-item");
    item.append(el("small", "", label), el("strong", "", value), el("span", "muted", detail)); grid.append(item);
  }
  box.append(grid, el("p", "muted", info.note || ""));
  if (info.last_error_at) box.append(el("p", "muted", `最近一次未能记录想法：${formatStamp(info.last_error_at)}${info.last_error ? `（${info.last_error}）` : ""}。本次不计为成功读完，仍计入开始次数与冷却；详情可在「模型调用」查看。`));
}

function openCurrentBrowseSettings() {
  if (!canEditLifeSettings()) return;
  openBrowseSettings({world: ui.config.world,
    sessions: (ui.sessions || []).map(item => ({...item, label: contactSessionLabel(item)})),
    scopeLabel: $("config-scope").selectedOptions[0]?.textContent || "全局默认",
    el, openCustomDialog, markDirty});
}

/* ---------------- 运行记录：每一拍 tick 都干了什么 ---------------- */

/** 会话显示名：优先用备注 / 群名，认不出来才退回 session_id。 */
function sessionLabelOf(sessionId) {
  const key = String(sessionId || "");
  if (!key) return "";
  const item = (ui.sessions || []).find((row) => String(row.session_id || "") === key);
  if (item) return String(item.note || item.group_name || key);
  return key;
}

async function loadTicks() {
  const list = $("ticks-list");
  if (!list) return;
  list.innerHTML = "";
  list.appendChild(el("p", "muted", "读取中…"));
  try {
    renderTicks(await apiGet("ticks"));
  } catch (error) {
    list.innerHTML = "";
    list.appendChild(el("p", "muted", error.message || "读取失败"));
  }
}

function renderTicks(data) {
  const list = $("ticks-list");
  if (!list) return;
  list.innerHTML = "";
  const entries = (data && data.entries) || [];
  const note = $("ticks-note");
  if (note) note.textContent = entries.length ? `最近 ${entries.length} 拍` : "";
  if (!entries.length) {
    list.appendChild(
      el("p", "muted", "还没有记录：世界时钟跑过一拍之后，这里就会记下来。"),
    );
    return;
  }
  entries.forEach((entry) => {
    const row = el("div", "tick-row");
    const head = el("div", "tick-head");
    head.appendChild(el("span", "tick-time", entry.at ? formatStamp(entry.at) : "（更早）"));
    head.appendChild(
      el(
        "span",
        "tick-count",
        Number(entry.count) ? `${entry.count} 个会话在跑` : "这一拍没有会话",
      ),
    );
    row.appendChild(head);
    (entry.sessions || []).forEach((session) => {
      const card = el("div", "tick-session");
      const summary = session.summary || {};
      const bits = [];
      if (summary.world_time) bits.push(`第 ${summary.world_time} 拍`);
      bits.push(summary.node_name || summary.node_id || "（不知道在哪）");
      if (summary.state) bits.push(stateLabelOf(summary.state, {}));
      if (summary.mood) bits.push(summary.mood);
      if (summary.has_plan) bits.push("有计划");
      card.appendChild(
        el("div", "tick-where", `${sessionLabelOf(session.session_id)} · ${bits.join(" · ")}`),
      );
      (session.notes || []).forEach((text) => {
        card.appendChild(el("div", "tick-note", String(text)));
      });
      (session.messages || []).forEach((text) => {
        card.appendChild(el("div", "tick-say", `她说：${String(text)}`));
      });
      row.appendChild(card);
    });
    list.appendChild(row);
  });
}

/* ---------------- 左侧导航：收成图标栏 ---------------- */

const sidebarRailMedia = matchMedia("(min-width: 761px) and (max-width: 1280px)");
let sidebarRailPreference = null;

function setSidebarRail(collapsed, persist = true) {
  const app = $("app");
  if (!app) return;
  app.classList.toggle("side-rail", Boolean(collapsed));
  const toggle = $("sidebar-toggle");
  if (toggle) {
    toggle.textContent = collapsed ? "»" : "«";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = collapsed
      ? "展开左侧导航"
      : "收起左侧导航（收起来只剩图标，鼠标停上去看名字）";
  }
  if (persist) {
    sidebarRailPreference = Boolean(collapsed);
    try {
      window.localStorage.setItem("mw-sidebar-rail", collapsed ? "1" : "0");
    } catch (error) {
      /* 隐私模式下写不进缓存，本次仍然生效 */
    }
  }
}

function applySidebarRail() {
  let saved = null;
  try {
    saved = window.localStorage.getItem("mw-sidebar-rail");
  } catch (error) {
    /* 未选择偏好时，跟随可用宽度。 */
  }
  sidebarRailPreference = saved === "1" ? true : saved === "0" ? false : null;
  setSidebarRail(sidebarRailPreference ?? sidebarRailMedia.matches, false);
  sidebarRailMedia.addEventListener("change", () => {
    if (sidebarRailPreference === null) setSidebarRail(sidebarRailMedia.matches, false);
  });
}

async function loadMemories() {
  ui.memoryDetailRevision = (ui.memoryDetailRevision || 0) + 1;
  const list = $("memory-list");
  const statsBox = $("memory-stats");
  const session = $("memory-session").value;
  const requestId = ui.memoryRequest = (ui.memoryRequest || 0) + 1;
  const current = () => requestId === ui.memoryRequest && $("memory-session").value === session;
  const params = {
    session,
    node_id: $("memory-node").value,
    type: $("memory-type").value,
    scope: $("memory-scope").value,
    q: $("memory-keyword").value,
  };
  list.innerHTML = "<p class='muted'>加载中…</p>";
  statsBox.replaceChildren();
  ui.memorySelection = new Set();
  if (!session) {
    list.textContent = "还没有白名单会话。";
    return;
  }
  try {
    const [data, stats, consolidation] = await Promise.all([
      apiGet("memories", params),
      apiGet("memories/stats", { session }),
      apiGet("logs", { session, type: "consolidate", limit: 3 }).catch(() => null),
    ]);
    if (!current()) return;
    statsBox.innerHTML = "";
    // 没选会话 / 后端没给全时也别显示 undefined：数字缺了就补 0，权重缺了显示 —
    const byType = stats.by_type || {};
    const avgWeight = Number(stats.avg_weight);
    [
      `总数 ${Number(stats.total || 0)}`,
      `场景 ${Number(byType.scene || 0)}`,
      `事件 ${Number(byType.event || 0)}`,
      `内心 ${Number(byType.inner || 0)}`,
      `梦境 ${Number(byType.dream || 0)}`,
      `今日新增 ${Number(stats.today_added || 0)}`,
      `今日召回 ${Number(stats.today_recalled || 0)}`,
      `平均权重 ${Number.isFinite(avgWeight) ? avgWeight.toFixed(2) : "—"}`,
    ].forEach((text) => statsBox.appendChild(el("span", "", text)));

    // 上次整理到底干了什么：不写这一行，"记忆没变化"永远只能靠猜
    if (consolidation) {
      const rows = consolidation.events || [];
      if (rows.length) {
        const last = rows[0];
        statsBox.appendChild(
          el("span", "", `上次整理：${last.text || "（没写说明）"}`),
        );
      } else {
        statsBox.appendChild(el("span", "", "上次整理：还没有跑过（她睡下 20 分钟后会整理一次）"));
      }
    } else {
      statsBox.appendChild(el("span", "", "上次整理：读不到"));
    }

    list.innerHTML = "";
    (data.memories || []).forEach((memory) => {
      const item = el("div", "list-item memory-card");
      item.classList.add("selectable");
      item.appendChild(rowCheckbox(item, memory.id, "memorySelection"));
      const info = el("div", "memory-copy");
      const typeLabel = MEMORY_TYPE_CHOICES.find((choice) => choice.value === memory.type)?.label.split("（")[0] || "生活记录";
      const scopeLabel = MEMORY_SCOPE_CHOICES.find((choice) => choice.value === memory.scope)?.label || "默认范围";
      const nodeLabel = memoryLocationLabel(memory);
      info.appendChild(el("div", "", memory.content));
      info.appendChild(
        el(
          "div",
          "meta",
          `${memoryStamp(memory.created_at)} · ${typeLabel} · ${nodeLabel} · ${scopeLabel}` +
          ` · 权重 ${Number(memory.weight || 0).toFixed(
            2,
          )} · 召回 ${Number(memory.recall_count || 0)}` +
            // 整理过的记忆正文会换成要点、原文挪到 context：不标出来会以为"整理没跑"
            (memory.tier === "gist" ? "　· 已整理成要点" : "　· 原文"),
        ),
      );
      item.appendChild(info);
      const box = el("div", "inline memory-controls");
      const more = el("button", "small", "详情");
      more.title = "看这条记忆的完整字段（含整理前的原文）";
      more.addEventListener("click", () => openMemoryDetail(memory));
      const edit = el("button", "small", "编辑");
      edit.addEventListener("click", () => openMemoryDialog(memory));
      const del = el("button", "small danger", "删除");
      del.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "删除这条记忆？",
          message: `删掉之后就再也想不起来了：\n${memory.content}`,
          confirmText: "删除",
        });
        if (!ok) return;
        await apiPost("memories/delete", { id: memory.id });
        loadMemories();
      });
      box.appendChild(edit);
      box.appendChild(del);
      box.insertBefore(more, edit);
      item.appendChild(box);
      list.appendChild(item);
    });
    if (!(data.memories || []).length) {
      const keyword = params.q || "";
      const clear = el("button", "ghost small", "清掉关键词");
      clear.type = "button";
      clear.addEventListener("click", () => {
        if ($("memory-keyword")) $("memory-keyword").value = "";
        loadMemories();
      });
      list.appendChild(
        emptyState(
          "🧠",
          keyword
            ? "没有匹配的记忆，换个词试试，或者清掉筛选。"
            : "生活日记从这里开始：活动、事件与内心会逐渐留下记录。",
          keyword ? [clear] : [],
        ),
      );
    }
  } catch (error) {
    if (!current()) return;
    list.innerHTML = "";
    list.appendChild(el("p", "muted", error.message || "加载失败"));
  }
}

async function addMemory() {
  const session = $("memory-session").value;
  if (!session) {
    toast("先选择一个会话");
    return;
  }
  openMemoryDialog(null, {
    session_id: session,
    node_id: $("memory-node").value || "",
    type: $("memory-type").value || "scene",
    scope: $("memory-scope").value || "",
    weight: 0.6,
  });
}

const MEMORY_TYPE_CHOICES = [
  { value: "scene", label: "场景（在这个地方发生过什么）" },
  { value: "dream", label: "梦境（不作为现实经历）" },
  { value: "inner", label: "内心（她自己的想法）" },
  { value: "event", label: "事件（某件具体的事）" },
];

const MEMORY_SCOPE_CHOICES = [
  { value: "", label: "用全局设置里的默认作用域" },
  { value: "node", label: "只属于这个地点" },
  { value: "group", label: "本会话都能想起" },
  { value: "persona", label: "同一个人格在哪都能想起" },
  { value: "group_persona", label: "本会话 + 该人格" },
  { value: "global", label: "所有会话共享" },
];

/** 记忆编辑 / 新增弹窗。memory 为 null 表示新增。 */
function openMemoryDialog(memory, preset = {}) {
  ui.memoryDetailRevision = (ui.memoryDetailRevision || 0) + 1;
  const base = memory || preset;
  const editing = Boolean(memory);
  openFormDialog({
    title: editing ? `编辑记忆 #${memory.id}` : "新增记忆",
    hint: "记录她在哪里做了什么、真实结果如何；梦境和内心需选对应类型。人物资料请在通讯录管理。",
    confirmText: editing ? "保存" : "添加",
    fields: [
      {
        key: "content",
        label: "记忆内容",
        type: "textarea",
        rows: 3,
        placeholder: "例如：下午在书房修好了风车模型，试转时叶片终于平稳了。",
        hint: "会原样写进提示词，尽量一句话说完。",
      },
      {
        key: "type",
        label: "类型",
        type: "select",
        options: MEMORY_TYPE_CHOICES,
        hint: "只是分类标签，影响筛选和提示词里的措辞。",
      },
      {
        key: "scope",
        label: "作用域",
        type: "select",
        options: MEMORY_SCOPE_CHOICES,
        hint: "决定这条记忆能被哪些会话/地点想起来。",
      },
      {
        key: "node_id",
        label: "绑定地点",
        type: "select",
        options: [{ value: "", label: "（不限地点）" }].concat(
          nodes().map((node) => ({ value: node.id, label: node.name || node.id })),
        ),
        hint: "绑到某个地点后，只有她在那儿时才会想起；不限地点则哪里都能想起。",
      },
      {
        key: "weight",
        label: "权重",
        type: "number",
        step: "0.05",
        min: "0",
        max: "1",
        hint: "0~1，越高越容易被想起来（0.5 左右比较合适）。",
      },
      {
        key: "emotion",
        label: "情绪标签",
        type: "text",
        placeholder: "例如：开心 / 心疼 / 有点介意",
        hint: "选填，会显示在记忆后面，影响她复述时的语气。",
      },
    ],
    values: {
      content: base.content || "",
      type: base.type || "scene",
      scope: base.scope || "",
      node_id: base.node_id || "",
      weight: base.weight ?? 0.6,
      emotion: base.emotion || "",
    },
    onSubmit: async (values) => {
      if (!values.content) {
        toast("记忆内容不能为空");
        return false;
      }
      if (editing) {
        const payload = { id: memory.id, ...values };
        // 「用默认作用域」在编辑时表示"不改"，否则会把 scope 写成空串，
        // 而空作用域在召回时匹配不上任何模式，等于这条记忆再也想不起来。
        if (!payload.scope) payload.scope = memory.scope || "";
        await apiPost("memories/update", payload);
      } else {
        if (!base.session_id) {
          toast("先选择一个会话");
          return false;
        }
        await apiPost("memories/create", { session_id: base.session_id, ...values });
      }
      toast(editing ? "已保存" : "已添加");
      loadMemories();
      return true;
    },
  });
}

/* ================================================================== */
/* 全局设置                                                            */
/* ================================================================== */

/** 全局设置的分组：小节标题 → 标签页。标题改了这里要跟着改。 */
const SETTINGS_TABS = [
  {
    key: "basic",
    label: "基础",
    hint: "她是谁、生活在什么样的世界、谁是管理员",
    sections: ["基础", "persona", "persona_brief", "她的初始状态", "群名片同步", "手感（滑块）"],
  },
  {
    key: "state",
    label: "生活与作息",
    hint: "生活事项、睡眠、状态变化和后台预算",
    sections: ["生活事项", "后台预算", "状态变化速度", "她的本事（能力值）", "睡眠与打断", "作息与夜晚"],
  },
  {
    key: "proactive",
    label: "自主发言",
    hint: "全局授权、参与方式与打扰保护",
    sections: ["主动发言", "自主发言细节"],
  },
  {
    key: "talk",
    label: "聊天与表达",
    hint: "多久开口、说什么、怎么分句",
    sections: [
      "说话节奏",
      "上下文",
      "图片转述",
    ],
  },
  {
    key: "world",
    label: "世界与事件",
    hint: "她遇上什么事、怎么求助、动作与地点、工具、天气",
    sections: [
      "事件",
      "她自己的账",
      "干涉与线索",
      "动作与地点",
      "工具",
      "天气",
    ],
  },
  {
    key: "mind",
    label: "记忆与资料",
    hint: "自己的生活记忆、嵌入检索和人物资料",
    sections: [
      "生活记忆",
      "生活日历与日记",
      "用户画像",
    ],
  },
  {
    key: "debug",
    label: "调试与安全",
    hint: "排查用，以及不许做的事",
    sections: ["调试输出", "内容安全与隐私"],
  },
];

function settingsTabOf(section) {
  // 按"稳定 key"归口：标题是给人看的（会随性别变成她/他/ta），不能拿它当身份
  const key = typeof section === "string"
    ? section
    : String((section && section.dataset && section.dataset.sectionKey) || "");
  const title = typeof section === "string"
    ? section
    : String((section && section.dataset && section.dataset.sectionTitle) || "");
  const found = SETTINGS_TABS.find(
    (item) => item.sections.includes(key) || item.sections.includes(title),
  );
  return found ? found.key : "basic";
}

function renderSettingsTabs() {
  const box = $("settings-tabs");
  if (!box) return;
  box.innerHTML = "";
  const current = ui.settingsTab || SETTINGS_TABS[0].key;
  SETTINGS_TABS.forEach((tab) => {
    const button = el("button", `settings-tab${tab.key === current ? " active" : ""}`);
    button.type = "button";
    button.title = tab.hint;
    button.appendChild(el("span", "", tab.label));
    if (ui.dirtyTabs.has(tab.key)) {
      button.appendChild(el("i", "dirty-dot", ""));
    }
    button.addEventListener("click", () => {
      ui.settingsTab = tab.key;
      applySettingsTabs();
    });
    box.appendChild(button);
  });
}

function personaBriefDraft(world) {
  return { persona: world.persona?.text || "", persona_mode: world.persona?.mode || "astrbot" };
}

function personaBriefDraftCurrent(world, draft) {
  const current = personaBriefDraft(world);
  return current.persona === draft.persona && current.persona_mode === draft.persona_mode;
}

function personaBriefSavedMessage(data, generated = false) {
  const prefix = generated ? "简易人设已生成并已保存" : "简易人设已保存";
  return `${prefix}，${data.matches_current_persona === false ? "保存主人设后生效" : "立即生效"}`;
}

/** 按当前选中的标签显示/隐藏小节（分类只影响显示，world JSON 一点不动）。 */
function applySettingsTabs() {
  const form = $("settings-form");
  if (!form) return;
  const current = ui.settingsTab || SETTINGS_TABS[0].key;
  Array.from(form.children).forEach((section) => {
    if (!section.classList.contains("card-section")) return;
    section.classList.toggle("hidden", settingsTabOf(section) !== current);
  });
  renderSettingsTabs();
}

/** 设置搜索：按小节标题、字段名、字段说明找，点结果直接跳到对应标签。 */
function searchSettings(keyword) {
  const box = $("settings-search-hits");
  if (!box) return;
  const word = String(keyword || "").trim().toLowerCase();
  if (!word) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const hits = [];
  const form = $("settings-form");
  Array.from(form.children).forEach((section) => {
    if (!section.classList.contains("card-section")) return;
    const title = String(section.dataset.sectionTitle || "");
    const tab = settingsTabOf(section);
    const headMatch = title.toLowerCase().includes(word);
    const fields = Array.from(section.querySelectorAll(".field-head")).map((head) =>
      String(head.textContent || "").trim(),
    );
    const tips = Array.from(section.querySelectorAll("[data-tip]")).map((node) =>
      String(node.getAttribute("data-tip") || ""),
    );
    const fieldHit = fields.find((item) => item.toLowerCase().includes(word));
    const tipHit = tips.find((item) => item.toLowerCase().includes(word));
    if (!headMatch && !fieldHit && !tipHit) return;
    hits.push({
      tab,
      title,
      label: headMatch ? title : fieldHit || title,
      tip: tipHit ? tipHit.slice(0, 80) + "…" : "",
    });
  });
  box.innerHTML = "";
  box.classList.remove("hidden");
  if (!hits.length) {
    box.appendChild(el("span", "muted", "没找到这个设置项"));
    return;
  }
  hits.slice(0, 12).forEach((hit) => {
    const item = el("button", "settings-hit");
    item.type = "button";
    item.appendChild(el("b", "", hit.label));
    item.appendChild(el("span", "muted", `（${hit.title}）`));
    if (hit.tip) item.title = hit.tip;
    item.addEventListener("click", () => {
      ui.settingsTab = hit.tab;
      applySettingsTabs();
      const form = $("settings-form");
      const target = Array.from(form.children).find(
        (section) => String(section.dataset.sectionTitle || "") === hit.title,
      );
      if (target && target.scrollIntoView) {
        const field = [...target.querySelectorAll(".field")].find(node => node.textContent.toLowerCase().includes(word));
        if (field) {
          for (let parent = field.parentElement; parent && parent !== target; parent = parent.parentElement) {
            if (parent.tagName === "DETAILS") parent.open = true;
          }
        }
        (field || target).scrollIntoView({ block: "center", behavior: "smooth" });
      }
      box.classList.add("hidden");
    });
    box.appendChild(item);
  });
}

function settingsSection(title, note, tipText, key = "") {
  const section = el("div", "card-section");
  section.dataset.sectionKey = key || title;
  section.dataset.sectionTitle = title;
  const heading = el("h3");
  heading.appendChild(el("span", "", title));
  const tip = tipBox(tipText);
  if (tip) heading.appendChild(tip);
  section.appendChild(heading);
  if (note) section.appendChild(el("p", "section-note", note));
  const fields = el("div", "fields");
  section.appendChild(fields);
  section._fields = fields;
  return section;
}

/**
 * 把标了 ``adv`` 的字段收进小节底部的「高级设置」。
 *
 * 用得着的没几个、但一个都不能少的那些（频率、预算、上限、阈值）留在这儿：
 * 默认收起，页面第一眼只剩真正要改的东西。
 */
const ADVANCED_LABELS = {
  "事件": [
    "大事件两步之间至少隔多久（分钟）",
    "「最近发生在我身上的事」最多带几条",
    "一条线索最多几步",
    "一条线索最长多久（分钟）",
    "事件里她一次最多说几句",
    "事件发言的硬顶",
    "两件事之间至少隔多久（分钟）",
    "一条线索里最多调用几次动作",
    "每一幕出图的概率",
    "事件出图用哪些动作",
    "判定结果影响情绪",
    "题材的尺度边界（可留空）",
    "最近几件用过的题材先不重复",
    "推迟一次隔多久再检查（分钟）",
    "同一条日程一天最多推迟几次",
    "同一条日程一天最多推迟多久（分钟）",
  ],
  "上下文": [
    "别处同时听到的带多少行",
    "没回过的那批每条最多多少字",
    "已经回过的那批每条最多多少字",
    "「刚聊过什么」有效期（分钟）",
    "引用旧消息最多写多少字",
    "攒到多少条开始压缩",
    "压缩后保留多少条原文",
    "两次压缩至少间隔（分钟）",
    "一次最多带几张图（没配转述模型时）",
    "聊天记录最多带几张图",
  ],
  "图片转述": [
    "最多记住多少张图",
    "缓存保留多少天",
    "摘要最多多少字",
    "转发摘要提示词",
  ],
  "说话节奏": [
    "每个字停顿（秒）",
    "单条最多停顿（秒）",
    "回答前先等几秒（安静期）",
    "安静期最长等多久（秒）",
    "说话密度统计窗口（分钟）",
    "窗口内说几句算太密",
  ],
};

function fieldLabelOf(node) {
  if (!node || !node.querySelector) return "";
  const head = node.querySelector(".field-head > span");
  if (head) return String(head.textContent || "").trim();
  const own = node.querySelector(":scope > span");
  return own ? String(own.textContent || "").trim() : "";
}

function collapseAdvancedFields(form) {
  Array.from(form.querySelectorAll(":scope > .card-section")).forEach((section) => {
    const fields = section.querySelector(":scope > .fields");
    if (!fields) return;
    const wanted = new Set(ADVANCED_LABELS[String(section.dataset.sectionTitle || "")] || []);
    const advanced = Array.from(fields.children).filter((node) => {
      if (node.dataset && node.dataset.adv === "1") return true;
      const label = fieldLabelOf(node);
      return Boolean(label) && wanted.has(label);
    });
    if (!advanced.length) return;
    const box = document.createElement("details");
    box.className = "adv-fields";
    const summary = document.createElement("summary");
    summary.appendChild(el("span", "", `高级设置（${advanced.length} 项）`));
    box.appendChild(summary);
    const inner = el("div", "fields adv-inner");
    advanced.forEach((node) => inner.appendChild(node));
    box.appendChild(inner);
    fields.appendChild(box);
  });
}

function renderProactiveAccess(fields) {
  const world = ui.config.world;
  const box = el("div", "proactive-access full");
  box.append(el("div", "panel-eyebrow", "GLOBAL PERMISSION / 全局授权"));
  const heading = el("div", "proactive-access-head");
  heading.append(el("h4", "", "可以主动说话的地方"));
  const master = el("button", "ghost small proactive-master", world.proactive_chat_paused ? "全局已暂停 · 点击开启" : "全局已开启 · 点击暂停");
  master.type = "button";
  master.onclick = () => { const input = $("proactive-enabled"); input.checked = !input.checked; input.dispatchEvent(new Event("change")); };
  heading.append(master); box.append(heading);
  const status = el("p", "proactive-access-note", ui.scope ? "这是全局授权，独立配置不能扩大名单。请在「全局默认」范围修改并应用。" : "「主动发言」允许接话和找人；额外勾选「生活分享」才允许她主动说自己的经历、动作进展、早晚安和日程事件。两份名单同时命中才可分享生活，正常被问起时仍能回答。群聊和私聊都可单独选择，共享生活不会共享授权。");
  box.append(status);
  const list = el("div", "proactive-session-list"), selected = new Set(world.proactive_session_whitelist || []);
  const lifeSelected = new Set(world.life_share_session_whitelist || []);
  const sessions = [...ui.sessions];
  for (const sid of new Set([...selected, ...lifeSelected])) if (!sessions.some(s => s.session_id === sid)) sessions.push({session_id:sid, note:"已移除的会话 · 请取消授权"});
  for (const session of sessions) {
    const row = el("div", "proactive-session");
    const text = el("span"); text.append(el("strong", "", session.note || session.group_name || sessionShortName(session.session_id)), el("small", "", session.session_id));
    const permissions = el("div", "proactive-session-permissions");
    for (const [label, selection] of [["主动发言", selected], ["生活分享", lifeSelected]]) {
      const field = el("label"), input = document.createElement("input");
      input.type = "checkbox"; input.checked = selection.has(session.session_id); input.disabled = Boolean(ui.scope);
      input.setAttribute("aria-label", `允许${label}：${session.note || session.group_name || session.session_id}`);
      input.onchange = () => {
        if (input.checked) selection.add(session.session_id); else selection.delete(session.session_id);
        result.textContent = permissionCount();
      };
      field.append(input, el("span", "", label)); permissions.append(field);
    }
    row.append(text, permissions); list.append(row);
  }
  if (!sessions.length) list.append(el("p", "muted", "还没有登记会话，先去「会话」页添加。"));
  box.append(list);
  const foot = el("div", "proactive-access-foot"), apply = el("button", "primary small", "应用全局白名单");
  apply.type = "button"; apply.disabled = Boolean(ui.scope);
  const permissionCount = () => `主动发言 ${selected.size} 处 · 可分享生活 ${[...lifeSelected].filter(sid => selected.has(sid)).length} 处`;
  const result = el("span", "muted", permissionCount()); result.setAttribute("role", "status");
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await apiPost("config/proactive", {enabled: !ui.config.world.proactive_chat_paused,
        whitelist:[...selected], life_share_whitelist:[...lifeSelected]});
      world.proactive_session_whitelist = [...selected];
      world.life_share_session_whitelist = [...lifeSelected];
      if (ui.config.global_config) Object.assign(ui.config.global_config.world,
        {proactive_session_whitelist:[...selected], life_share_session_whitelist:[...lifeSelected]});
      result.textContent = `已生效 · ${permissionCount()}`;
      renderConfigScope(); toast("全局白名单已生效，待发送内容也会重新核验");
    } catch (error) { result.textContent = error.message || "保存失败"; toast(result.textContent); }
    finally { apply.disabled = false; }
  };
  // These controls save through their own endpoint, not the scoped settings form.
  box.addEventListener("change", e => e.stopPropagation()); box.addEventListener("input", e => e.stopPropagation());
  foot.append(apply, result); box.append(foot); fields.append(box);
}

function consolidateProactiveSettings(form, main) {
  const titles = ["自主决策", "群聊参与与分寸", "续聊节奏与机器人互聊", "主动找人的保护", "说话频率与预算"];
  const common = new Set(["日程到点也发言", "事件发生时发言", "新消息到来后自然接话", "参与程度", "每小时最多观察次数", "好感对观察的影响", "睡前让她自己决定要不要说晚安", "睡醒让她自己决定要不要说早安", "想他想得不行就主动找他"]);
  const advanced = settingsSection("自主发言细节", "观察节奏、预算与关系权重在上方设置；这里调整主动工具、找人保护及生活预算。观察不会要求角色开口。");
  advanced._fields.classList.add("proactive-advanced-groups");
  for (const title of titles) {
    const source = [...form.children].find(s => s.dataset.sectionTitle === title);
    if (!source) continue;
    for (const field of [...source._fields.children]) if (common.has(fieldLabelOf(field))) main._fields.append(field);
    if (!source._fields.children.length) { source.remove(); continue; }
    const group = el("details", "proactive-detail full");
    group.append(el("summary", "", title));
    const note = source.querySelector(":scope > .section-note"); if (note) group.append(note);
    group.append(source._fields); advanced._fields.append(group); source.remove();
  }
  for (const title of ["睡眠与打断", "用户画像"]) {
    const source = [...form.children].find(s => s.dataset.sectionTitle === title);
    if (!source) continue;
    for (const field of [...source._fields.children]) if (common.has(fieldLabelOf(field))) main._fields.append(field);
    if (title === "用户画像") {
      const group = el("details", "proactive-detail full"); group.append(el("summary", "", "想念与主动了解"));
      const fields = el("div", "fields");
      let move = false;
      for (const field of [...source._fields.children]) {
        if (field.classList.contains("sub-title")) move = ["想念", "主动问"].includes(field.textContent.trim());
        if (move) fields.append(field);
      }
      group.append(fields); advanced._fields.append(group);
    }
  }
  const contact = [...advanced.querySelectorAll("details")].find(d => d.querySelector("summary")?.textContent === "主动找人的保护");
  if (contact) {
    const fields = contact.querySelector(".fields");
    for (const field of [...main._fields.children]) {
      if (["每天最多主动找人", "每天最多主动找同一个人"].includes(fieldLabelOf(field))) fields.prepend(field);
    }
    [
      ["min_speech_gap_seconds", "主动找人前留白（秒）", 90, 0, 3600, "刚有过发言时，发起新的联系先等一会儿；现场接话不受影响。"],
      ["person_retry_hours", "未回应联系人等待（小时）", 6, 0, 72, "某人没接话时先放下，群聊和私聊共用；明确回应后解除。"],
    ].forEach(([key, label, fallback, min, max, hint]) => fields.appendChild(inputField(label,
      num(ui.config.world.decider[key], fallback), value => (ui.config.world.decider[key] = num(value, fallback)),
      { type: "number", min, max, hint })));
  }
  for (const [title, labels] of [
    ["现场接话", ["新消息到来后自然接话", "参与程度", "每小时最多观察次数", "好感对观察的影响"]],
    ["生活的表达", ["日程到点也发言", "事件发生时发言", "睡前让她自己决定要不要说晚安", "睡醒让她自己决定要不要说早安", "想他想得不行就主动找他"]],
  ]) {
    const group = el("div", "proactive-controls full");
    group.append(el("h4", "", title));
    const fields = el("div", "fields");
    for (const label of labels) {
      const field = [...main._fields.children].find(f => fieldLabelOf(f) === label);
      if (field) fields.append(field);
    }
    if (title === "现场接话") fields.append(el("p", "hint-line full", "高好感提高其相关话题的观察优先级，角色仍可旁听；不会要求发满次数。直接找她聊天走正常回复。"));
    if (title === "生活的表达") {
      for (const [key, label, fallback, max, hint] of [
        ["life_share_daily_max", "每天最多分享生活", 6, 1000, "普通分享、日程与事件共用生活额度，独立于主动找人；同一生活组共用，发送成功才计数。0 为暂停。"],
        ["life_share_min_interval_seconds", "生活分享前留白（秒）", 90, 86400, "刚说过话时，生活分享等一会儿；同次分享的连续消息合计一次，最多延续两分钟。"],
      ]) fields.append(inputField(label, num(ui.config.world[key], fallback), value => (ui.config.world[key] = num(value, fallback)),
        { type: "number", min: 0, max, hint }));
    }
    group.append(fields); main._fields.append(group);
  }
  main.after(advanced);
}

function renderSettings() {
  const world = ui.config.world;
  const renderScope = ui.scope;
  world.default_state = world.default_state || {};
  world.state_dynamics = world.state_dynamics || {};
  world.limits = world.limits || {};
  world.engagement = world.engagement || {};
  world.nickname_sync = world.nickname_sync || {};
  world.content_safety = world.content_safety || {};
  world.reply_style = world.reply_style || {};
  world.vision = world.vision || {};
  const form = $("settings-form");
  form.innerHTML = "";
  form.className = "form settings";

  /* --- 基础 --- */
  const basic = settingsSection(
    "基础",
    ui.scope ? "这些规则只用于当前会话或共享生活组。" : "这些是默认规则，所有未单独配置的会话都会继承。",
    "新手只需要改「全局提示词」，其它保持默认即可。",
  );
  const contactSection = settingsSection("主动发言", "先授权，再决定怎样参与。接话、找人、问候、日程、事件及其图片和戳一戳，都必须经过全局总开关与白名单。正常回复和安静生活照常。");
  renderProactiveAccess(contactSection._fields);
  contactSection._fields.appendChild(checkboxField("允许自主搭话", world.proactive_chat_enabled !== false,
    value => {world.proactive_chat_enabled = value;},
    {hint: "当前配置范围内允许接话、找人和问候；全局白名单与顶栏总开关始终优先。"}));
  for (const [key, label, fallback, hint] of [
    ["proactive_daily_max", "每天最多主动找人", 6, "仅限制自主发起的联系；生活分享使用独立额度，现场接话不扣次数。每个生活组共用；填 0 暂停找人。"],
    ["proactive_person_daily_max", "每天最多主动找同一个人", 2, "按实际会话分别计数，所有档位共用。填 0 不主动联系具体的人。"],
  ]) {
    const field = inputField(label, world.profile?.[key] ?? fallback,
    value => {world.profile ||= {}; world.profile[key] = Math.min(1000, Math.max(0, Math.round(num(value, fallback))));},
    {type: "number", min: 0, max: 1000, step: "1", hint});
    field.querySelector("input").setAttribute("aria-label", label);
    contactSection._fields.appendChild(field);
  }
  contactSection._fields.appendChild(el("p", "hint-line full", "现场接话由参与程度与模型判断。主动找人才使用联系额度和无人回应保护，只有发送成功才计数。"));
  form.appendChild(contactSection);
  const basicFull = el("div", "full");
  const wizardRow = el("div", "row");
  const wizardButton = el("button", "small primary", "重新运行设置向导…");
  wizardButton.type = "button";
  wizardButton.disabled = Boolean(ui.scope);
  wizardButton.title = "按当前值配置会话、角色、模型、作息与记忆，最后核对并保存。";
  wizardButton.addEventListener("click", () => openWizard());
  wizardRow.appendChild(wizardButton);
  wizardRow.appendChild(
    el("span", "muted", "第一次用不知道从哪下手就点它；只会覆盖你在这几步里改过的东西"),
  );
  basicFull.appendChild(wizardRow);
  basicFull.appendChild(
    textareaField("世界规则（全局提示词）", world.global_prompt || "", (value) => (world.global_prompt = value), {
      hint:
        "每次和她对话都会带上这段规则。用一两句话说明「她在过自己的生活、不要解释设定」就够了，不要写太长。",
      rows: 4,
    }),
  );
  basic._fields.appendChild(basicFull);
  basic._fields.appendChild(
    inputField("世界名称", world.name || "小世界", (value) => (world.name = value), {
      hint: "只用于展示。",
    }),
  );
  basic._fields.appendChild(
    checkboxField(
      "要求先写推理草稿（reasoning）",
      world.reasoning_enabled !== false,
      (value) => (world.reasoning_enabled = value),
      {
        hint: "输出动作前先写「在哪 / 状态 / 心情 / 和谁说话 / 打算怎么办」。草稿不进群、不占动作数，能减少答错对象。",
      },
    ),
  );
  basic._fields.appendChild(
    inputField("时区", world.timezone || "Asia/Shanghai", (value) => (world.timezone = value), {
      hint: "日程按这个时区判断几点。系统缺少时区数据时自动退回本机时间。",
    }),
  );
  if (!ui.scope) basic._fields.appendChild(
    tagField(
      "管理员 QQ",
      world.admin_ids || [],
      (value) => {
        world.admin_ids = value;
      },
      {
        hint: "这些 QQ 号也能用管理类指令（重载、重置状态、改名片、跑日程、调试）。AstrBot 管理员始终可用。",
        placeholder: "输入 QQ 号后按回车",
        emptyText: "（没有额外管理员：只有 AstrBot 的管理员能用管理指令）",
      },
    ),
  );
  form.appendChild(basic);

  /* --- 她 / 他 / ta（人设）：构成"这个人"的设置都收在这一节 --- */
  world.persona = world.persona || { mode: "astrbot", text: "" };
  const personaSection = settingsSection(
    pronoun(),
    "构成这个人的东西都在这一节：称呼与名字、说话的样子（角色卡）、辅助任务使用的人设摘要。",
    "标题跟着性别走，默认沿用 AstrBot 那份人格；想让她不随会话漂移就选「用这一份」。",
    "persona",
  );
  personaSection._fields.appendChild(
    pillsField(
      "性别",
      world.gender || "female",
      GENDERS,
      (value) => {
        world.gender = value;
        renderSettings();
        applyPronoun($("app"));
      },
      {
        hint:
          "决定文案里的称呼：女→她、男→他、塑料袋→ta。这一页的标题和界面文字都会跟着变。",
      },
    ),
  );
  personaSection._fields.appendChild(
    inputField("Bot 名称", world.bot_name || "", (value) => (world.bot_name = value), {
      hint:
        "互动动作文案里的 {bot} 会替换成这个名字，例如「（小鲸鱼抱了你一下）」。留空时先用群名片原名，再回落到「她」。",
      placeholder: "例如：小鲸鱼",
    }),
  );
  personaSection._fields.appendChild(
    selectField(
      "人设来源",
      world.persona.mode || "astrbot",
      [
        { key: "astrbot", label: "跟随 AstrBot（每个会话各自的人格）" },
        { key: "plugin", label: "用下面这一份（所有会话共用）" },
        { key: "append", label: "AstrBot 那份 + 下面这一份（接在后面）" },
      ],
      (value) => {
        world.persona.mode = value;
        renderSettings();
      },
      {
        hint: "「跟随 AstrBot」= 现在的行为：换会话 / 改组时她的人设可能跟着变。",
      },
    ),
  );
  const personaText = textareaField(
    "角色卡（她是谁）",
    world.persona.text || "",
    (value) => (world.persona.text = value),
    {
      rows: 12,
      hint: "她是谁、怎么说话、在意什么。留空时自动回落到 AstrBot 那份，免得把人格弄没。",
      placeholder: "例如：你是……（身份、说话习惯、喜欢和讨厌的事）",
    },
  );
  // 角色卡是这一页最该先看的东西：让它独占一行，别跟别的字段挤在网格里
  personaText.classList.add("full");
  // Async summary responses must see edits while the caret is still here,
  // before the shared textarea helper's blur/change handler runs.
  personaText.querySelector("textarea").addEventListener("input", (event) => {
    world.persona.text = event.target.value;
  });
  const personaImport = el("button", "small ghost", "从 AstrBot 导入当前人设");
  personaImport.type = "button";
  personaImport.title = "把 AstrBot 给这个会话选的人格抄进上面的框里，之后它就跟着预设走";
  personaImport.addEventListener("click", async () => {
    const session = $("status-session")?.value || "";
    if (!session) { toast("先在顶栏选择一个会话"); return; }
    const area = personaText.querySelector("textarea"), previous = area.value;
    const mode = world.persona.mode;
    const current = () => personaImport.isConnected && ui.config.world === world && ui.scope === renderScope &&
      $("status-session")?.value === session && area.value === previous && world.persona.mode === mode;
    const restore = busyButton(personaImport, "读取中…");
    try {
      const data = await apiGet("persona-source", { session });
      if (!current()) return;
      const text = String(data.text || "");
      if (!text.trim()) {
        toast("AstrBot 这个会话没读到人格，先在 AstrBot 里给这个会话选一份");
        return;
      }
      world.persona.text = text;
      world.persona.mode = "plugin";
      markDirty();
      renderSettings();
      toast(`已导入 ${data.chars || text.length} 字，记得保存`);
    } catch (error) {
      if (current()) toast(error.message || "读取失败");
    } finally {
      restore();
    }
  });
  personaText.appendChild(personaImport);
  personaSection._fields.appendChild(personaText);

  /* --- 优化人设：先体检、再逐条接受（绝不自动覆盖） --- */
  const reviewFull = el("div", "full");
  const reviewRow = el("div", "row");
  const reviewButton = el("button", "small primary", "优化人设…");
  reviewButton.type = "button";
  reviewButton.title = "让生成器模型先体检这份角色卡，再把改动一条条列出来给你挑";
  const evalButton = el("button", "small ghost", "生成测评剧本…");
  evalButton.type = "button";
  evalButton.title = "写一份考卷：同一份剧本跑不同模型，盲选哪版更像她（不会进提示词）";
  const historyButton = el("button", "small ghost", "改动历史…");
  historyButton.type = "button";
  historyButton.title = "改坏了随时翻回去：每次保存 / 应用预设 / 优化人设之前都留了一版";
  const reviewNote = el("span", "muted", "先体检，再给你逐条挑；只写你点过的那些");
  reviewRow.appendChild(reviewButton);
  reviewRow.appendChild(evalButton);
  reviewRow.appendChild(historyButton);
  reviewRow.appendChild(reviewNote);
  reviewFull.appendChild(reviewRow);
  personaSection._fields.appendChild(reviewFull);
  historyButton.addEventListener("click", () => openHistoryModal());

  evalButton.addEventListener("click", async () => {
    const sessionId = $("status-session") ? $("status-session").value : "";
    let data = {};
    evalButton.disabled = true;
    reviewNote.textContent = "出题中…（要调一次生成器模型）";
    try {
      data = await apiPost("eval-script", { session: sessionId, rounds: 20 });
    } catch (error) {
      reviewNote.textContent = error.message || "生成失败";
      evalButton.disabled = false;
      return;
    }
    evalButton.disabled = false;
    reviewNote.textContent = `出了 ${data.count} 轮题，确认后开跑`;
    openEvalModal(data.rounds || []);
  });

  reviewButton.addEventListener("click", async () => {
    const sessionId = $("status-session") ? $("status-session").value : "";
    let report = {};
    reviewButton.disabled = true;
    reviewNote.textContent = "体检中…（要调一次生成器模型）";
    try {
      report = await apiPost("persona/review", { session: sessionId });
    } catch (error) {
      reviewNote.textContent = error.message || "体检失败";
      reviewButton.disabled = false;
      return;
    }
    reviewButton.disabled = false;
    reviewNote.textContent = `原文 ${report.persona_chars} 字｜${report.length_hint || ""}`;

    const lines = [];
    if ((report.ok_points || []).length) {
      lines.push("已经写得好的：");
      report.ok_points.forEach((item) => lines.push(`· ${item}`));
    }
    (report.issues || []).forEach((item) => {
      lines.push(`【${item.level}／${item.kind}】${item.detail}`);
      if (item.quote) lines.push(`    原文：${item.quote}`);
    });
    (report.questions || []).forEach((item) => lines.push(`？${item}`));
    if (!report.rewrite.length && !report.add.length) {
      openFormDialog({
        title: "体检结果",
        hint: lines.join("\n") || "没发现问题。",
        fields: [],
        confirmText: "知道了",
        onSubmit: () => true,
      });
      return;
    }
    openReviewModal(report, lines);
  });


  /* --- 声音样例：页面上只放"已采用"，候选池挪进弹窗 --- */
  const sampleFull = el("div", "full");
  sampleFull.appendChild(fieldHead("声音样例"));
  sampleFull.appendChild(
    el(
      "p",
      "muted",
      "只有下面这份「已采用」会进提示词（每轮抽 2~3 条相关的；一条都没有时整段不出现）。"
        + "候选先攒在弹窗里，挑中的才挪进来；每条都能改文字、换场景。",
    ),
  );
  const sampleList = el("div", "sample-list");
  sampleFull.appendChild(sampleList);
  const candidateRow = el("div", "row");
  const candidateOpen = el("button", "small primary", "挑选候选…");
  candidateOpen.type = "button";
  candidateOpen.title = "候选池：生成出来的、从聊天里挑出来的句子都先攒在这里";
  const candidateGenerate = el("button", "small primary", "生成候选…");
  candidateGenerate.type = "button";
  const candidateFromChat = el("button", "small", "从近期聊天挑");
  candidateFromChat.type = "button";
  candidateRow.appendChild(candidateOpen);
  candidateRow.appendChild(candidateGenerate);
  candidateRow.appendChild(candidateFromChat);
  const candidateNote = el("span", "muted", "");
  candidateRow.appendChild(candidateNote);
  sampleFull.appendChild(candidateRow);
  const sampleNote = el("span", "muted", "");
  sampleFull.appendChild(sampleNote);
  personaSection._fields.appendChild(sampleFull);

  ui.voiceSamples = [];
  ui.voiceCandidates = [];
  ui.voiceScenes = [];
  ui.voiceMax = 12;
  ui.voiceCandidatesMax = 80;
  const voicePicked = new Set();

  function voiceSceneLabel(scene) {
    const hit = ui.voiceScenes.find((one) => one.id === scene);
    return hit ? String(hit.label).split("：")[0] : "";
  }

  function renderVoiceSummary() {
    candidateNote.textContent =
      `候选池 ${ui.voiceCandidates.length}/${ui.voiceCandidatesMax} 条`;
  }

  /** 候选池弹窗：勾选要采用的，✕ 从候选里删掉。 */
  function openCandidatePicker() {
    openCustomDialog({
      title: "候选池",
      hint: "勾中的会加进「已采用」；✕ 是从候选里删掉。候选池里的句子不进提示词。",
      confirmText: "采用选中",
      build: (body) => {
        const list = el("div", "sample-list");
        body.appendChild(list);
        const foot = el("div", "row");
        const note = el("span", "muted", "");
        const clear = el("button", "small ghost", "清空候选池");
        clear.type = "button";
        clear.addEventListener("click", async () => {
          if (!ui.voiceCandidates.length) return;
          const yes = await confirmDialog({
            title: "清空候选池",
            message: `确定要删掉全部 ${ui.voiceCandidates.length} 条候选吗？（已采用的不受影响）`,
            confirmText: "清空",
          });
          if (!yes) return;
          ui.voiceCandidates = [];
          voicePicked.clear();
          persistVoiceSamples();
          draw();
        });
        foot.appendChild(clear);
        foot.appendChild(note);
        body.appendChild(foot);

        function draw() {
          list.innerHTML = "";
          if (!ui.voiceCandidates.length) {
            list.appendChild(
              el(
                "p",
                "muted",
                "还没有候选。关掉这个弹窗，用「生成候选」让她按场景说几句，" +
                  "或者「从近期聊天挑」翻她自己说过的话。",
              ),
            );
          }
          ui.voiceCandidates.forEach((item) => {
            const row = el("div", "sample-item");
            const head = el("div", "sample-item-head");
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = voicePicked.has(item.id);
            box.addEventListener("change", () => {
              if (box.checked) voicePicked.add(item.id);
              else voicePicked.delete(item.id);
              draw();
            });
            head.appendChild(box);
            const label = voiceSceneLabel(item.scene);
            if (label) head.appendChild(el("span", "tag", label));
            if (item.source === "chat") head.appendChild(el("span", "tag", "来自聊天"));
            const del = el("button", "icon-btn", "✕");
            del.type = "button";
            del.title = "从候选里删掉这一条";
            del.addEventListener("click", () => {
              ui.voiceCandidates = ui.voiceCandidates.filter((one) => one !== item);
              voicePicked.delete(item.id);
              persistVoiceSamples();
              draw();
            });
            head.appendChild(del);
            row.appendChild(head);
            row.appendChild(el("div", "sample-item-text", item.text));
            if (item.context) {
              row.appendChild(el("div", "muted", `当时对方说：${item.context}`));
            }
            list.appendChild(row);
          });
          note.textContent =
            `${ui.voiceCandidates.length}/${ui.voiceCandidatesMax} 条` +
            (voicePicked.size ? `，选了 ${voicePicked.size} 条` : "");
        }
        draw();
      },
      onSubmit: async () => {
        const picked = ui.voiceCandidates.filter((item) => voicePicked.has(item.id));
        if (!picked.length) {
          $("dialog-error").textContent = "先勾几条要采用的";
          return false;
        }
        const room = Math.max(0, ui.voiceMax - ui.voiceSamples.length);
        if (picked.length > room) {
          $("dialog-error").textContent = `样例库最多 ${ui.voiceMax} 条，还能再加 ${room} 条`;
          return false;
        }
        adoptCandidates(picked);
        persistVoiceSamples();
        toast(`采用了 ${picked.length} 条，记得点右上角保存`);
        return true;
      },
    });
  }

  function adoptCandidates(picked) {
    picked.forEach((item) => {
      ui.voiceSamples.push({
        id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        scene: item.scene || "",
        label: item.label || "",
        move: item.move || "",
        text: item.text,
        source: item.source || "model",
      });
    });
    const takenIds = new Set(picked.map((item) => item.id));
    ui.voiceCandidates = ui.voiceCandidates.filter((one) => !takenIds.has(one.id));
    voicePicked.clear();
  }

  /** 改一条已采用的样例：文字 / 场景 / 动作说明。 */
  function editVoiceSample(item) {
    openFormDialog({
      title: "编辑样例",
      hint: "这一句会被喂给她当口吻样本——宁缺毋滥，别写成你想让她说的台词。",
      fields: [
        { key: "text", label: "内容", type: "textarea", rows: 3, value: item.text || "" },
        {
          key: "scene",
          label: "场景（决定什么时候抽到它）",
          type: "select",
          value: item.scene || "",
          options: [
            { value: "", label: "不限（任何时候都可能抽到）" },
            ...ui.voiceScenes.map((one) => ({ value: one.id, label: one.label })),
          ],
        },
        {
          key: "move",
          label: "动作说明（可留空）",
          type: "text",
          value: item.move || "",
          placeholder: "例如：把脸埋进抱枕里",
        },
      ],
      confirmText: "保存",
      onSubmit: async (values) => {
        const text = String(values.text || "").trim();
        if (!text) {
          $("dialog-error").textContent = "内容不能为空";
          return false;
        }
        item.text = text.slice(0, 120);
        item.scene = String(values.scene || "");
        item.move = String(values.move || "").trim().slice(0, 20);
        item.source = item.source || "model";
        persistVoiceSamples();
        toast("改好了，记得点右上角保存");
        return true;
      },
    });
  }

  function renderVoiceSamples() {
    sampleList.innerHTML = "";
    if (!ui.voiceSamples.length) {
      sampleList.appendChild(
        el("p", "muted", "还没有样例。点上面的「挑选候选…」选几条「采用」，它们才会进提示词。"),
      );
    }
    ui.voiceSamples.forEach((item) => {
      const row = el("div", "sample-item");
      const head = el("div", "sample-item-head");
      const label = voiceSceneLabel(item.scene) || item.label || "样例";
      head.appendChild(el("span", "tag", String(label).split("：")[0]));
      if (item.move) head.appendChild(el("span", "muted", item.move));
      const edit = el("button", "icon-btn", "✎");
      edit.type = "button";
      edit.title = "改这一条的文案 / 场景 / 动作说明";
      edit.addEventListener("click", () => editVoiceSample(item));
      head.appendChild(edit);
      const del = el("button", "icon-btn", "✕");
      del.type = "button";
      del.title = "删掉这一条";
      del.addEventListener("click", () => {
        ui.voiceSamples = ui.voiceSamples.filter((one) => one !== item);
        persistVoiceSamples();
        renderVoiceSamples();
      });
      head.appendChild(del);
      row.appendChild(head);
      row.appendChild(el("div", "sample-item-text", item.text));
      sampleList.appendChild(row);
    });
    sampleNote.textContent = `${ui.voiceSamples.length}/${ui.voiceMax} 条`;
    renderVoiceSummary();
  }

  /**
   * 样例和候选池跟着**设置页那份内存配置**走，和别的字段一样：改完标脏，点保存才落盘。
   *
   * 以前这里直接调 `voice-samples/save` 写盘，编辑器的内存却不知道——随后点右上角
   * 「保存」就把旧的那份覆盖回去了，于是"挑完候选一保存就没了"。
   */
  function persistVoiceSamples() {
    world.persona = world.persona || {};
    world.persona.samples = ui.voiceSamples;
    world.persona.sample_candidates = ui.voiceCandidates;
    markDirty();
  }

  function pushCandidates(items, source) {
    const seen = new Set(ui.voiceCandidates.map((one) => String(one.text || "")));
    (items || []).forEach((item) => {
      const text = String(item.text || "").trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      ui.voiceCandidates.push({
        id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        scene: item.scene || "",
        label: item.label || "",
        move: item.move || "",
        text,
        context: item.context || "",
        source: item.source || source,
      });
    });
    const over = ui.voiceCandidates.length - ui.voiceCandidatesMax;
    if (over > 0) ui.voiceCandidates = ui.voiceCandidates.slice(over);
    renderVoiceSummary();
  }

  async function generateVoiceSamples() {
    const sessionId = $("status-session") ? $("status-session").value : "";
    if (!sessionId) {
      toast("先在「实时状态」里选一个会话（她要拿这个会话的角色卡去写）");
      return;
    }
    const draft = personaBriefDraft(world);
    const current = () => ui.config.world === world && ui.scope === renderScope &&
      $("status-session")?.value === sessionId && personaBriefDraftCurrent(world, draft);
    let added = 0;
    // 生成要调一次模型，几秒到几十秒：**弹窗等生成完再关**，
    // 出错也留在弹窗里显示（渲染在 #dialog-error），不然看着就是"点了没反应"。
    await openFormDialog({
      title: "生成声音样例",
      hint: "选几个场景，每个场景让她说三条不同走法的话。生成的结果会先放进候选池，你可以慢慢挑。",
      fields: [
        {
          key: "scenes",
          label: "场景",
          type: "checkboxes",
          value: ["tease", "snapped", "ignored", "night", "cant", "boundary"].filter(
            (key) => ui.voiceScenes.some((one) => one.id === key),
          ),
          options: ui.voiceScenes.map((one) => ({ value: one.id, label: one.label })),
        },
      ],
      confirmText: "生成",
      onSubmit: async (values) => {
        if (!(values.scenes || []).length) {
          const box = $("dialog-error");
          if (box) box.textContent = "至少选一个场景";
          return false;
        }
        const restore = busyButton($("dialog-ok"), "生成中…（要调一次生成模型）");
        try {
          const data = await apiPost("voice-samples/generate", {
            session: sessionId,
            scenes: values.scenes,
            // 同上：拿编辑器里这份角色卡（向导里可能还没保存）
            ...draft,
          });
          if (!current()) {
            toast("角色或会话已变化，本次候选未加入；请按当前角色重新生成");
            return true;
          }
          const items = [];
          (data.scenes || []).forEach((group) => {
            (group.candidates || []).forEach((cand) => {
              items.push({
                text: cand.text,
                move: cand.move || "",
                scene: group.scene,
                label: group.label,
                source: "model",
              });
            });
          });
          if (!items.length) {
            throw new Error("模型没给出可用的候选，可以再点一次，或者换个「内容生成模型」");
          }
          pushCandidates(items, "model");
          persistVoiceSamples();
          added = items.length;
          return true;
        } finally {
          restore();
        }
      },
    });
    if (added) {
      toast(`候选池加了 ${added} 条，点「候选池」去挑，记得保存`);
    }
  }

  async function pickCandidatesFromChat() {
    const sessionId = $("status-session") ? $("status-session").value : "";
    if (!sessionId) {
      toast("先在状态页选一个会话");
      return;
    }
    const restore = busyButton(candidateFromChat, "翻聊天记录…");
    let data = {};
    try {
      data = await apiPost("voice-samples/from-chat", { session: sessionId, limit: 12 });
    } catch (error) {
      restore();
      toast(error.message || "挑不出来");
      return;
    }
    restore();
    const found = data.candidates || [];
    if (!found.length) {
      toast(data.note || "这段时间没挑出合适的");
      return;
    }
    pushCandidates(found, "chat");
    persistVoiceSamples();
    toast(`从聊天里挑了 ${found.length} 条候选，记得点右上角保存`);
  }

  candidateGenerate.addEventListener("click", generateVoiceSamples);
  candidateFromChat.addEventListener("click", pickCandidatesFromChat);
  candidateOpen.addEventListener("click", openCandidatePicker);
  // 向导要用同一套流程：生成的结果一样进候选池（走内存，点保存才落盘）
  ui.generateVoiceSamples = generateVoiceSamples;

  /**
   * 样例与候选池以**编辑器内存里的配置**为准（跟别的设置一样，点保存才落盘）；
   * 接口只用来拿"有哪些场景 / 上限多少"这类只读信息。
   */
  async function loadVoiceSamples() {
    const persona = world.persona || (world.persona = {});
    ui.voiceSamples = Array.isArray(persona.samples) ? persona.samples : [];
    ui.voiceCandidates = Array.isArray(persona.sample_candidates)
      ? persona.sample_candidates
      : [];
    renderVoiceSamples();
    try {
      const data = await apiGet("voice-samples");
      ui.voiceScenes = data.scenes || [];
      ui.voiceMax = Number(data.max || 12);
      ui.voiceCandidatesMax = Number(data.candidates_max || 80);
      renderVoiceSummary();
    } catch (error) {
      sampleNote.textContent = `读取失败：${error.message || error}`;
    }
  }
  loadVoiceSamples();

  form.appendChild(personaSection);

  /* --- 她的基础状态 --- */
  const stateSection = settingsSection(
    "她的初始状态",
    "刚启用插件时她的状态（0~1，0.5 是中间值）。",
    "数值会随时间自然变化，这里只决定起点。",
  );
  ATTRS.forEach((attr) => {
    stateSection._fields.appendChild(
      inputField(
        attr.label,
        num(world.default_state[attr.key], 0.5),
        (value) => (world.default_state[attr.key] = num(value, 0.5)),
        { hint: attr.hint, type: "number", step: "0.05", min: 0, max: 1 },
      ),
    );
  });
  stateSection._fields.appendChild(
    inputField("初始心情", world.default_state.mood || "平静", (value) => (world.default_state.mood = value), {
      hint: "会随数值变化自动推导出心情，这里只是起点。",
    }),
  );
  form.appendChild(stateSection);

  /* --- 她的本事（能力值） --- */
  const abilitySection = settingsSection(
    "她的本事（能力值）",
    "体力 / 智力 / 灵巧 / 心性：她遇上事时用来判断「这件事她做得到吗」，0~1。",
    "这四项是慢变量：只由事件结果改变，睡一觉不会回来。" +
      "精力管「今天累不累」，能力值管「她平时是什么底子」。",
  );
  const abilityFull = el("div", "full");
  abilityFull.appendChild(
    checkboxField(
      "启用能力值",
      world.abilities.enabled !== false,
      (value) => (world.abilities.enabled = value),
      { hint: "关闭后判定一律用固定值，能力值不变、也不写进提示词。" },
    ),
  );
  abilitySection._fields.appendChild(abilityFull);
  [
    ["stamina", "体力", "力气活、熬夜、跑腿"],
    ["wits", "智力", "想办法、应付复杂局面"],
    ["dexterity", "灵巧", "手工、做饭、手稳不稳"],
    ["composure", "心性", "扛压力、忍住不炸"],
  ].forEach(([key, label, hint]) => {
    abilitySection._fields.appendChild(
      inputField(
        label,
        world.abilities[key] ?? 0.6,
        (value) => (world.abilities[key] = Number(value) || 0),
        { hint: `${hint}。新会话从这个值开始，0~1。`, type: "number", min: "0.05", max: "1", step: "0.05" },
      ),
    );
  });
  abilitySection._fields.appendChild(
    inputField(
      "单次变化上限",
      world.abilities.step_limit ?? 0.05,
      (value) => (world.abilities.step_limit = Number(value) || 0),
      { hint: "一件事最多让某项能力值变化多少，默认 0.05。防止一件事就让她脱胎换骨。", type: "number", min: "0.01", max: "0.2", step: "0.01" },
    ),
  );
  abilitySection._fields.appendChild(
    inputField(
      "每日变化上限",
      world.abilities.daily_limit ?? 0.1,
      (value) => (world.abilities.daily_limit = Number(value) || 0),
      { hint: "同一项一天里累计最多变化多少，默认 0.1。数值膨胀是这类系统最容易崩的地方。", type: "number", min: "0.01", max: "1", step: "0.01" },
    ),
  );
  abilitySection._fields.appendChild(
    checkboxField(
      "失败涨经验",
      world.abilities.fail_growth !== false,
      (value) => (world.abilities.fail_growth = value),
      { hint: "失败比成功更容易长能力值——这是「失败了还能再试」的依据，不是靠文案鼓励。", },
    ),
  );
  form.appendChild(abilitySection);

  /* --- 状态变化速度 --- */
  const dynamics = settingsSection(
    "状态变化速度",
    "数值每分钟变化多少。孤独默认每个清醒日缓慢增加，无聊主要来自持续单调。休息、兴趣、探索、社交和事件会调节需求；"
      + "好奇心过了 0.7 之后涨得越来越慢，不会一路顶死在满值。",
    "觉得她太爱睡觉就调小精力衰减；觉得她太黏人就调小孤独增长；觉得她老跑去上网查东西就调小好奇增长。",
  );
  [
    ["energy_decay_per_min", "精力衰减/分钟", "越大越容易累"],
    ["loneliness_growth_per_min", "孤独增长/分钟", "越大越容易想找人"],
    ["curiosity_growth_per_min", "好奇增长/分钟", "越大越想上网查东西"],
    ["affect_decay_per_min", "心潮回落/分钟", "越大情绪平复得越快（默认 0.02 ≈ 50 分钟从满值回到平静）"],
    ["valence_decay_per_min", "效价回落/分钟", "越大心情平复得越快（默认 0.014 ≈ 50 分钟回落一半）"],
    ["chat_valence_cap", "聊天单轮最多推动效价", "一轮聊天最多让心情变化多少。调大她会因为几句夸奖就明显开心；默认 0.05 偏向「心情靠经历，不靠嘴甜」"],
    ["chat_valence_daily_cap", "聊天每天最多推动效价", "日常聊天一天最多把心情推多少（正负各算一份）。填 0 = 不限制；日常陪伴改的是好感度，不是心情的量程"],
    ["boredom_growth_per_min", "无聊增长/分钟", "越大越想换地方"],
    ["sleep_energy_recovery_per_min", "睡觉恢复精力/分钟", "越大睡一觉回得越多"],
    ["nap_energy_recovery_per_min", "小睡恢复精力/分钟", "小睡时的恢复速度"],
    ["sleep_curiosity_decay_per_min", "睡觉时好奇回落/分钟", "睡一觉把昨天攒的好奇放下（默认 0.0012 ≈ 整觉降 0.58）"],
    ["sleep_curiosity_floor", "睡醒时最低的好奇", "睡一觉最多把好奇心压到这儿：醒来还是会对新鲜事感兴趣"],
    ["atmosphere_multiplier", "地点氛围影响强度", "0 表示地点氛围完全不影响数值"],
    ["desire_growth_per_min", "欲求增长/分钟", "越大越想要人碰：默认约三天攒满；累着或心情差时涨得更慢"],
    ["desire_relief", "被亲近一次降多少", "再乘动作自己的「亲密程度」：抱一下比拍拍肩解渴"],
    ["desire_tease", "被撩一下涨多少", "只是嘴上撩、没真碰到：再乘关系亲疏，越亲近越管用"],
    ["desire_sleep_fall_per_hour", "睡觉时欲求回落/小时", "睡一觉起来没那么憋"],
    ["desire_wake_keep", "睡醒时保留多少", "0~1，睡醒后欲求乘这个系数"],
    ["desire_soft_top", "欲求涨到多少后减半", "过了这条线涨速减半，免得一直吊在顶上"],
  ].forEach(([key, label, hint]) => {
    dynamics._fields.appendChild(
      inputField(label, num(world.state_dynamics[key]), (value) => (world.state_dynamics[key] = num(value)), {
        hint,
        type: "number",
        step: "0.0001",
      }),
    );
  });
  dynamics._fields.appendChild(el("div", "sub-title", "今天的基调"));
  dynamics._fields.appendChild(checkboxField("自己的生活缓解孤独与无聊", world.state_dynamics.independent_life_enabled !== false,
    (value) => { world.state_dynamics.independent_life_enabled = value; },
    { hint: "启用增长软上限与休息 / 兴趣 / 探索 / 社交的调节。关闭后，手配动作与事件效果仍生效。" }));
  dynamics._fields.appendChild(inputField("生活缓解强度", num(world.state_dynamics.life_relief_strength, 1),
    (value) => { world.state_dynamics.life_relief_strength = num(value, 1); },
    { type: "number", min: 0, max: 2, step: 0.1, hint: "0~2，默认 1；闲置动作还会乘上闲置生活设置中的强度。" }));
  dynamics._fields.appendChild(
    checkboxField(
      "每天掷一次今天的基调",
      world.state_dynamics.daily_mood_enabled !== false,
      (value) => {
        world.state_dynamics.daily_mood_enabled = value;
      },
      {
        hint: "每天掷一次：懒散 / 活跃 / 黏人 / 想独处 / 说不上来。只改数值涨落快慢，不改性格。",
      },
    ),
  );
  dynamics._fields.appendChild(
    inputField(
      "基调的作用强度",
      num(world.state_dynamics.daily_mood_strength, 1),
      (value) => (world.state_dynamics.daily_mood_strength = num(value, 1)),
      {
        hint: "0~1。0 = 照样掷、也照样显示，但完全不影响数值；1 = 全量生效。",
        type: "number",
        min: "0",
        max: "1",
        step: "0.1",
      },
    ),
  );
  form.appendChild(dynamics);

  /* --- 说话频率 --- */
  const knobs = settingsSection(
    "手感（滑块）",
    "不想逐个调参数就用这几个滑块：一格一格拖，它会同时改掉一组相关的设置。",
    "中间那档就是内置默认值。滑块给的是上限与倾向，具体说多少还看她当时的心情和孤独感。" +
      "想精调就展开「会改哪些参数」，改过之后这里会标「已手动调整」。",
  );
  knobs._fields.appendChild(knobEditor(world));
  form.appendChild(knobs);

  const limits = settingsSection(
    "说话频率与预算",
    "控制她多久主动说一次话、每次最多说几句，以及大模型的调用预算。",
    "空群里最容易出问题的就是「自言自语刷屏」，这里的上限就是干这个用的。",
  );
  [
    ["max_autonomous_per_hour", "每小时最多自主行动次数", "包括主动搭话、去搜索、换地方"],
    ["max_share_per_hour", "每小时最多分享次数", "「分享见闻」这类动作的上限"],
    [
      "max_replies_per_hour",
      "每小时最多被动回复次数",
      "被 @ 到 / 私聊 / 明确对她说时给的回复；超过之后这一条不回（仍然由本插件接管，不落回主人格）。默认 200，填 0 = 完全不限制",
    ],
    ["max_messages_per_say", "每次最多说几句", "一次回复拆成几条消息发送"],
    ["max_actions_per_message", "一次最多执行几个动作", "一条消息里允许的动作数量"],
    ["plan_valid_duration", "计划有效期（秒）", "一次 LLM 计划覆盖多长时间，默认 1800（30 分钟）"],
    ["max_action_chain_depth", "动作链最大深度", "防止动作套动作无限循环"],
    [
      "max_arrival_decisions_per_hour",
      "每小时最多抵达决策次数",
      "她走到一个新地方后立刻做一次决策的上限；这类决策不占自主行动额度，单独限流",
    ],
    [
      "max_tool_param_per_hour",
      "每小时最多补全工具参数次数",
      "「把意图翻译成工具参数」的辅助模型调用上限，超出后这类动作会跳过",
    ],
    ["forced_plan_min_interval_seconds", "极端保护最短间隔（秒）", "强制睡觉/强制找人这类兜底行为的最小间隔"],
  ].forEach(([key, label, hint]) => {
    limits._fields.appendChild(
      inputField(label, num(world.limits[key]), (value) => (world.limits[key] = num(value)), {
        hint,
        type: "number",
      }),
    );
  });
  form.appendChild(limits);

  /* --- 说话节奏 --- */
  const style = settingsSection(
    "说话节奏",
    "她一句一句发消息时的停顿，以及「最近话太密」的判定。",
    "群里分段回复如果同一瞬间全冒出来，一眼就能看出是机器；按字数停一下读起来才像人在打字。",
  );
  style._fields.appendChild(
    checkboxField(
      "让心情影响这一轮的说话形态",
      world.style_injection !== false,
      (value) => (world.style_injection = value),
      {
        hint: "开启后提示词多一段「这一轮的表达方式」：由心潮 × 效价决定条数、长度与是否用动作代替说话。",
      },
    ),
  );
  style._fields.appendChild(
    checkboxField(
      "分段回复之间模拟打字停顿",
      world.reply_style.typing_delay_enabled !== false,
      (value) => (world.reply_style.typing_delay_enabled = value),
      {
        hint:
          "她一次说好几句时，两条之间会按上一句的字数等一会儿再发。关掉就是几条消息一起冒出来。",
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "每个字停顿（秒）",
      num(world.reply_style.typing_delay_per_char, 0.03),
      (value) => (world.reply_style.typing_delay_per_char = num(value, 0.03)),
      {
        hint: "默认 0.03 秒/字：一句话 20 个字大概等 0.6 秒。",
        type: "number",
        step: "0.005",
        min: 0,
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "单条最多停顿（秒）",
      num(world.reply_style.typing_delay_max, 2.5),
      (value) => (world.reply_style.typing_delay_max = num(value, 2.5)),
      {
        hint: "上限。长句子不会一直等下去，默认 2.5 秒。",
        type: "number",
        step: "0.5",
        min: 0,
      },
    ),
  );
  style._fields.appendChild(
    pillsField(
      "回复时引用触发她的消息",
      world.reply_style.quote_mode || "smart",
      [
        { key: "off", label: "不引用", hint: "任何情况下都不带引用段" },
        { key: "always", label: "总是引用", hint: "每次回复的第一条都引用触发她的那条消息" },
        {
          key: "smart",
          label: "智能",
          hint: "这一轮要回一串消息（她还在回上一条时又来了新的）才引用，单独一句对答不引用",
        },
      ],
      (value) => {
        world.reply_style.quote_mode = value;
        markDirty();
        renderSettings();
      },
      {
        hint: "她的话或图片的第一条带引用段。仅在 QQ / OneBot 这类平台生效，其他平台自动跳过。",
      },
    ),
  );
  style._fields.appendChild(
    checkboxField(
      "自行合并同一个人的连续消息",
      world.reply_style.merge_continuous_messages === true,
      (value) => {
        world.reply_style.merge_continuous_messages = value;
        markDirty();
        renderSettings();
      },
      {
        hint: "关闭后每条消息独立回复，适合已有消息防抖插件的环境；开启时整批正文都会交给模型。",
      },
    ),
  );
  style._fields.appendChild(
    checkboxField(
      "新消息打断还没回完的回复",
      world.reply_style.interrupt_pending !== false,
      (value) => (world.reply_style.interrupt_pending = value),
      {
        hint: "生成回复期间又来新消息：本次生成作废并重来，新消息仍能带上未回复的那几条。",
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "回答前先等几秒（安静期）",
      world.reply_style.merge_wait_seconds ?? 5,
      (value) => (world.reply_style.merge_wait_seconds = num(value, 5)),
      {
        hint:
          "收到消息先等这么久再开口：期间每来一条新消息就重新计时，连着打字就等他说完一起回。" +
          "0 = 立即回答。",
        type: "number",
        step: "0.5",
        min: 0,
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "安静期最长等多久（秒）",
      world.reply_style.merge_wait_max_seconds ?? 30,
      (value) => (world.reply_style.merge_wait_max_seconds = num(value, 30)),
      {
        hint: "一直有新消息时也不会等超过这么久，免得永远不开口。",
        type: "number",
        step: "1",
        min: 0,
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "说话密度统计窗口（分钟）",
      num(world.reply_style.dense_window_minutes, 10),
      (value) => (world.reply_style.dense_window_minutes = num(value, 10)),
      {
        hint: "统计「她最近说了多少句」的时间范围。",
        type: "number",
        min: 1,
      },
    ),
  );
  style._fields.appendChild(
    inputField(
      "窗口内说几句算太密",
      num(world.reply_style.dense_max_lines, 4),
      (value) => (world.reply_style.dense_max_lines = num(value, 4)),
      {
        hint:
          "超过这个句数，提示词里会提醒她「这轮少说话、多做动作」。她仍然可以开口，只是会被提示收敛。",
        type: "number",
        min: 1,
      },
    ),
  );
  form.appendChild(style);

  /* --- 自主决策 --- */
  world.decider = world.decider || {};
  const decideCard = settingsSection(
    "自主决策",
    "每隔一段时间会评估一次「她现在想不想做点什么」，这里的概率决定要不要把这次决定交给大模型。",
    "规则决策（困了回卧室、孤独了找人、无聊了换地方、好奇了去查东西）不看这个概率，命中就会执行；" +
      "它只影响「要不要额外问一次大模型来安排更丰富的计划」。没被抽中、规则又给不出计划时，她这一轮就自己待着。",
  );
  decideCard._fields.appendChild(
    inputField(
      "问大模型的概率下限",
      num(world.decider.llm_rate_min, 0.05),
      (value) => (world.decider.llm_rate_min = num(value, 0.05)),
      {
        hint: "决策意愿接近 0（平静、不无聊、刚被冷落）时的触发概率，0.05 = 5%。调大则更常交大模型安排。",
        type: "number",
        min: 0,
        max: 1,
        step: "0.01",
      },
    ),
  );
  decideCard._fields.appendChild(
    inputField(
      "问大模型的概率上限",
      num(world.decider.llm_rate_max, 0.4),
      (value) => (world.decider.llm_rate_max = num(value, 0.4)),
      {
        hint: "决策意愿接近 1（孤独、无聊、心潮高）时的触发概率，0.4 = 40%；中间按意愿线性插值。",
        type: "number",
        min: 0,
        max: 1,
        step: "0.01",
      },
    ),
  );
  decideCard._fields.appendChild(
    el(
      "p",
      "hint",
      "评估间隔由「插件配置 → decider_interval」控制（默认 300 秒）；" +
        "每小时最多自主行动几次在下面的「说话频率与预算」里。",
    ),
  );
  // Source switches refine permission; none can bypass the global whitelist.
  decideCard._fields.appendChild(
    checkboxField(
      "日程到点也发言",
      world.schedule_speech_enabled !== false,
      (value) => (world.schedule_speech_enabled = value),
      { hint: "仅在全局白名单授权后生效。关掉后日程照常执行动作，但不会向外发言。" },
    ),
  );
  decideCard._fields.appendChild(
    checkboxField(
      "事件发生时发言",
      world.event_speech_enabled !== false,
      (value) => (world.event_speech_enabled = value),
      { hint: "仅在全局白名单授权后生效。关掉后事件照常推进与记录，只是她不会为这件事开口。" },
    ),
  );
  form.appendChild(decideCard);

  /* --- 无人回应保护 --- */
  const engagement = settingsSection(
    "主动找人的保护",
    "主动找人无人回应时先放下；现场接话不受这里的冷却限制。",
    "默认：连续 3 次没人理就安静 2 小时，冷却结束后计数减半再试。",
  );
  [
    ["unanswered_threshold", "连续几次没人理就安静", "达到这个次数进入冷却"],
    ["silence_window_minutes", "多久算一次「没人理」（分钟）", "发出消息后等这么久还没人说话，就记一次"],
    ["cooldown_after_unanswered", "冷却时长（分钟）", "冷却期间暂停主动找人，正常回应与现场接话继续"],
    [
      "after_reply_cooldown_minutes",
      "刚回过话后的安静时间（分钟）",
      "被搭话、她也回过之后，这段时间内不主动开口（被动回复不受影响），免得跟刚才的回复挤在一起",
    ],
  ].forEach(([key, label, hint]) => {
    engagement._fields.appendChild(
      inputField(label, num(world.engagement[key]), (value) => (world.engagement[key] = num(value)), {
        hint,
        type: "number",
      }),
    );
  });
  engagement._fields.appendChild(
    checkboxField(
      "她求助没人接时，补一句自我圆场",
      world.events.remind_when_ignored !== false,
      (value) => (world.events.remind_when_ignored = value),
      { hint: "这一句由模型按人设现写（写不出来就不说）。关掉 = 她求助完就安静等，到点自己拿主意。" },
    ),
  );
  engagement._fields.appendChild(
    checkboxField(
      "冷却结束后计数减半",
      world.engagement.halve_on_cooldown_end !== false,
      (value) => (world.engagement.halve_on_cooldown_end = value),
      { hint: "开启后冷却结束会更容易重新尝试说话。" },
    ),
  );
  form.appendChild(engagement);

  /* --- 现场参与：观察节奏与关系权重，不要求开口 --- */
  world.decider = world.decider || {};
  const interject = settingsSection("群聊参与与分寸", "先听懂现场，再由她决定是否接话。直接找她聊天照常回复。",
    "连发会先聚合；相关话题、真实续聊与好感高的人优先留意，最近发言按完整回合留白。观察预算不是发言次数目标；忙碌结束只看仍在进行的现场。");
  interject._fields.appendChild(checkboxField(
    "新消息到来后自然接话", world.decider.message_driven !== false && world.decider.enabled !== false,
    (value) => { world.decider.message_driven = value; world.decider.enabled = value; },
    { hint: "白名单内的群聊生效。每次判断保留内心活动，可接话或旁听；引用只选本会话的真实消息。" },
  ));
  interject._fields.appendChild(selectField("参与程度", world.decider.participation_level || "natural", [
    { key: "quiet", label: "安静 · 偶尔接一句" },
    { key: "natural", label: "自然 · 随话题参与" },
    { key: "lively", label: "活跃 · 多留意群聊" },
  ], value => (world.decider.participation_level = value), {
    hint: "控制普通观察节奏，相关话题与续聊优先；不会按固定概率抽签，也不会要求她一定开口。",
  }));
  interject._fields.appendChild(inputField("每小时最多观察次数", world.decider.participation_hourly_max ?? 12,
    value => (world.decider.participation_hourly_max = Math.max(1, Math.min(120, Number(value) || 12))),
    {type: "number", min: 1, max: 120, step: 1, hint: "同一生活的新消息判断共用上限；只是模型调用预算，不是每小时要说几次。翻消息仍先保留感想，后台总预算继续生效。"}));
  interject._fields.appendChild(inputField("好感对观察的影响", world.decider.participation_relation_weight ?? 1,
    value => (world.decider.participation_relation_weight = Math.max(0, Math.min(2, Number(value) || 0))),
    {type: "number", min: 0, max: 2, step: 0.1, hint: "0 关闭，1 默认，2 更重视亲近的人。只提高其相关话题的观察优先级，不强行插话，也不扩大白名单。"}));
  interject._fields.appendChild(checkboxField("主动接话可使用工具", world.decider.proactive_tools !== false,
    value => (world.decider.proactive_tools = value), {hint: "使用 AstrBot 工具循环，仍遵守人设、插件启用和地点工具权限；工具产出的图片在内心记录后随接话发送。"}));
  interject._fields.appendChild(textareaField("主动工具范围（可选）", (world.decider.proactive_tool_names || []).join("\n"),
    value => (world.decider.proactive_tool_names = value.split(/[\n,，]/).map(v => v.trim()).filter(Boolean)), {rows: 2, hint: "每行一个工具名；留空沿用当前可用工具，填写后只使用交集。"}));
  interject._fields.appendChild(inputField("主动工具最多调用次数", world.decider.proactive_tool_steps ?? 5,
    value => (world.decider.proactive_tool_steps = Math.max(1, Math.min(10, Number(value) || 5))), {type: "number", min: 1, max: 10, step: 1}));
  interject._fields.appendChild(inputField("单次主动工具超时（秒）", world.decider.proactive_tool_timeout ?? 30,
    value => (world.decider.proactive_tool_timeout = Math.max(5, Math.min(120, Number(value) || 30))), {type: "number", min: 5, max: 120, step: 1}));
  form.appendChild(interject);

  const cadence = settingsSection("续聊节奏与机器人互聊", "刚接上话时优先回应，连续聊过后恢复普通观察。机器人互聊按真实发送回合留白；新的非机器人发言解除，正常唤醒回复继续走原生流程。");
  cadence._fields.appendChild(selectField("无文字图片与表情接话", world.decider.media_only_participation || "contextual", [
    {key: "contextual", label: "结合当前对话（推荐）"},
    {key: "normal", label: "按普通消息观察"},
    {key: "directed", label: "仅明确回应她时考虑"},
  ], value => (world.decider.media_only_participation = value), {
    hint: "只考虑当前交流或明确回应她的裸图；带正文照常。浏览仍记录感想，正常唤醒回复不受影响。",
  }));
  for (const [key, label, fallback, min, max, hint] of [
    ["continuation_interval_seconds", "续聊观察间隔（秒）", 20, 5, 600, "优先续聊的两次判断及最近实际发言后都留出这个间隔；不会定时发送。"],
    ["continuation_priority_turns", "续聊优先回合数", 2, 0, 20, "统计窗口内已聊过这些完整回合后，恢复普通观察节奏；拆段只算一次。0 关闭快速续聊，不关闭接话。"],
    ["continuation_window_seconds", "续聊统计窗口（秒）", 600, 120, 3600, "用于近期完整回合与互聊统计，不扩大旧消息可回应的时效。"],
    ["peer_chat_max_turns", "机器人之间最多连续接话", 2, 0, 20, "只有下方配置的机器人继续发言时，每个角色最多连续自主回应这些回合，再留白。0 关闭互聊保护。"],
    ["peer_chat_pause_seconds", "机器人互聊后留白（秒）", 300, 0, 3600, "达到连续回合数后，从最后实际发言开始等待；新的非机器人消息解除。到期只看新的现场，不补发积压消息。0 关闭保护。"],
  ]) cadence._fields.appendChild(inputField(label, world.decider[key] ?? fallback,
    value => (world.decider[key] = Math.max(min, Math.min(max, Math.round(num(value, fallback))))),
    {type: "number", min, max, step: 1, hint}));
  cadence._fields.appendChild(textareaField("其他机器人账号（可选）", (world.decider.peer_bot_ids || []).join("\n"),
    value => (world.decider.peer_bot_ids = [...new Set(value.split(/[\n,，]/).map(v => v.trim()).filter(Boolean))]),
    {rows: 3, hint: "每行一个账号，可写 平台标识:账号；留空不猜身份。只限制自主互聊，不影响正常唤醒。"}));
  form.appendChild(cadence);

  /* --- 睡眠与打断 --- */
  world.sleep = world.sleep || {};
  const sleep = settingsSection(
    "睡眠与打断",
    "她睡觉（或小睡）时怎么回应消息，以及怎么把她叫起来。",
    "睡着时的判定只认「@ 她 + 唤醒词」：命中才会真的打断睡眠、正常回复。",
  );
  sleep._fields.appendChild(
    selectField(
      "睡觉时被叫怎么办",
      world.sleep.reply_mode || "template",
      [
        { key: "template", label: "回一句固定文案（推荐）" },
        { key: "silent", label: "完全不回（也不让主人格回）" },
        { key: "normal", label: "照常回复（不拦）" },
      ],
      (value) => (world.sleep.reply_mode = value),
      {
        hint: "睡着时被 @ 但没有唤醒词：固定文案 = 只发模板；完全不回 = 群里不显示并挡下主人格；照常回复 = 不拦。",
      },
    ),
  );
  sleep._fields.appendChild(
    textareaField(
      "固定文案",
      world.sleep.reply_text ?? "zzz…（{bot}睡觉中，要叫她起来吗？）",
      (value) => (world.sleep.reply_text = value),
      {
        hint:
          "睡着时发出去的句子，支持 {bot}（她的名字）和 {user}（叫她的人）。" +
          "留空等于「完全不回」。",
        rows: 2,
      },
    ),
  );
  sleep._fields.appendChild(
    tagField(
      "唤醒词",
      world.sleep.wake_words || [],
      (value) => (world.sleep.wake_words = value),
      {
        hint:
          "消息里出现这些词（并且满足下面那条 @ 的要求）才真的把她叫醒、打断睡眠。" +
          "回车或点「添加」加一个，点词上的 × 删掉。",
        placeholder: "例如：醒醒",
      },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "必须 @ 她才算叫醒",
      world.sleep.wake_requires_mention !== false,
      (value) => (world.sleep.wake_requires_mention = value),
      {
        hint:
          "开启后：群里随便一句「起床了」不会把她弄醒，必须 @ 她（私聊等同）。\n" +
          "关掉后：只要消息里出现唤醒词就打断睡眠。",
      },
    ),
  );
  sleep._fields.appendChild(
    inputField(
      "同一条回复的最短间隔（分钟）",
      num(world.sleep.reply_cooldown_minutes, 5),
      (value) => (world.sleep.reply_cooldown_minutes = num(value, 5)),
      {
        hint:
          "这段时间内再被 @ 就保持安静，免得她被连着 @ 时刷一屏 zzz。填 0 表示每次都回。",
        type: "number",
      },
    ),
  );
  sleep._fields.appendChild(
    inputField(
      "叫醒后多久内不再自己睡（分钟）",
      num(world.sleep.wake_grace_minutes, 12),
      (value) => (world.sleep.wake_grace_minutes = num(value, 12)),
      {
        hint:
          "刚被叫醒时精力往往还很低，没有这段保护期的话，规则几分钟内又会把她送回床上。",
        type: "number",
      },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "小睡（打个盹）也按睡觉处理",
      world.sleep.applies_to_nap !== false,
      (value) => (world.sleep.applies_to_nap = value),
      { hint: "关掉后只有「睡觉」的状态会被拦，小睡时照旧正常聊天。" },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "叫醒时清空排队的计划",
      world.sleep.clear_plan_on_wake !== false,
      (value) => (world.sleep.clear_plan_on_wake = value),
      {
        hint:
          "她被打断时手头可能还排着没做完的动作（比如几小时前想说的那句），" +
          "一起清掉就不会在睡醒后突然补发。",
      },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "睡着时连其他插件一起挡下（方案 A）",
      world.sleep.block_plugins !== false,
      (value) => (world.sleep.block_plugins = value),
      {
        hint: "开启（默认）：没 @ 她的消息在本插件被截住，后续插件也不执行。关闭：只保证本插件不出声。",
      },
    ),
  );
  sleep._fields.appendChild(
    selectField(
      "挡住哪些消息",
      world.sleep.block_scope || "unmentioned",
      [
        { key: "unmentioned", label: "只挡没 @ 她的（推荐）" },
        { key: "all", label: "除指令和唤醒词外全挡（连固定文案也不回）" },
      ],
      (value) => (world.sleep.block_scope = value),
      {
        hint: "只挡没 @ 她的：@ 她仍收到睡眠文案。全挡：只有 /指令 与带唤醒词的 @ 能进来。",
      },
    ),
  );
  sleep._fields.appendChild(el("div", "sub-title", "睡前与睡醒"));
  sleep._fields.appendChild(
    checkboxField(
      "睡前先迷糊一会儿（临睡期）",
      world.sleep.drowsy !== false,
      (value) => (world.sleep.drowsy = value),
      {
        hint: "开启后：到点不立刻躺下，先进入困倦的临睡期（说话断断续续），安静下来才真的睡。",
      },
    ),
  );
  sleep._fields.appendChild(
    inputField(
      "临睡期安静几分钟才睡",
      num(world.sleep.drowsy_minutes, 5),
      (value) => (world.sleep.drowsy_minutes = Math.max(1, Math.round(num(value, 5)))),
      {
        hint: "这段时间没人跟她说话就睡；中间有人来找，计时重新开始。",
        type: "number",
        step: "1",
      },
    ),
  );
  sleep._fields.appendChild(
    inputField(
      "临睡期最多拖多久（分钟）",
      num(world.sleep.drowsy_max_minutes, 30),
      (value) =>
        (world.sleep.drowsy_max_minutes = Math.max(1, Math.round(num(value, 30)))),
      {
        hint: "到点无论如何都睡：不然临睡前又聊起来，容易熬到天亮。",
        type: "number",
        step: "5",
      },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "睡前让她自己决定要不要说晚安",
      world.sleep.goodnight !== false,
      (value) => (world.sleep.goodnight = value),
      {
        hint: "会带着当前时间和背景问她一次：发给谁、发不发都由她定（不想发就安静地睡）。",
      },
    ),
  );
  sleep._fields.appendChild(
    checkboxField(
      "睡醒让她自己决定要不要说早安",
      world.sleep.goodmorning !== false,
      (value) => (world.sleep.goodmorning = value),
      { hint: "同样由她自己判断：给谁发、发不发都行，一天最多一次。" },
    ),
  );
  form.appendChild(sleep);

  const living = settingsSection("生活事项", "她愿意持续做的个人项目、念头与约定。手机与电脑的阅读设置也可从生活页顶栏直接打开。");
  for (const [key, label, fallback] of [["life_matter_enabled", "自动推进生活事项", true], ["life_matter_self_start", "空闲时会自己产生个人打算", true]]) {
    living._fields.appendChild(checkboxField(label, world.limits[key] ?? fallback, value => { world.limits[key] = value; }));
  }
  for (const [key, label, fallback, min, max] of [
    ["life_matter_active_max", "活跃事项上限", 6, 1, 20], ["life_matter_daily_minutes", "每件事每天最多投入（分钟）", 90, 5, 480],
    ["life_matter_interval_minutes", "再次推进前的间隔（分钟）", 60, 5, 1440],
    ["life_matter_notes_per_day", "每天最多生成小结（0 关闭，失败也计入）", 2, 0, 12]]) {
    living._fields.appendChild(inputField(label, world.limits[key] ?? fallback, value => { world.limits[key] = num(value, fallback); }, {type: "number", min, max}));
  }
  living._fields.appendChild(el("p", "muted", "完成小步后，在空闲时记下具体所得和未解点，保留跨天安排；小结不会自动发送到聊天。"));
  form.appendChild(living);
  const background = settingsSection("后台预算", "自主规划、接话观察、事件和生活整理共用的模型额度；正常聊天和聊后内心复盘沿用交互路径。", "0 表示不设每日调用或 Token 上限；计划决策次数为 0 则关闭该类模型规划。");
  background._fields.appendChild(checkboxField("按全天节奏使用后台预算", world.limits.background_pacing !== false,
    value => { world.limits.background_pacing = value; },
    {hint: "额度逐渐释放，未用部分留到稍后；正常聊天与串门中的交流照常。"}));
  for (const [key, label, fallback, min, max] of [
    ["background_daily_calls", "每天后台调用预算", 1000, 0, 10000], ["background_daily_tokens", "每天后台 token 预算", 0, 0, 100000000],
    ["background_concurrency", "同时运行的后台模型请求", 1, 1, 12], ["background_llm_timeout_seconds", "后台模型等待上限（秒）", 120, 1, 1800],
    ["llm_plan_min_interval_seconds", "问计划的间隔（秒）", 900, 0, 86400], ["max_llm_plan_per_hour", "每小时最多计划决策次数", 10, 0, 120],
    ["max_llm_text_per_hour", "每小时例行生活文案上限（不含现场接话）", 20, 0, 10000]]) {
    background._fields.appendChild(inputField(label, world.limits[key] ?? fallback, value => { world.limits[key] = num(value, fallback); }, {type: "number", min, max}));
  }
  form.appendChild(background);

  /* --- 记忆 --- */
  const memory = settingsSection(
    "生活记忆",
    "自己的经历、内心与梦，以及回想它们时使用的模型。聊天往事交给 Anamnesis，人物资料独立管理。",
    "记忆始终绑定「会话 + 人格 + 地点 + 人」，默认不会跨群泄露。",
  );
  memory._fields.appendChild(
    pillsField(
      "记忆作用域",
      world.memory_scope_mode || "group_persona",
      SCOPE_MODES_MEMORY,
      (value) => {
        world.memory_scope_mode = value;
        renderSettings();
      },
      {},
    ),
  );
  memory._fields.appendChild(
    selectField(
      "记忆冲突时",
      world.memory_conflict_policy || "newest",
      [
        { key: "newest", label: "以新记忆为准" },
        { key: "highest_weight", label: "保留权重更高的" },
        { key: "skip_conflict", label: "冲突时保留旧的" },
      ],
      (value) => (world.memory_conflict_policy = value),
      { hint: "同一地点出现互相矛盾的两条记忆（例如同一件事的两种结果）时怎么处理。" },
    ),
  );
  world.memory = world.memory || {};
  memory._fields.appendChild(checkboxField("睡眠时整理生活经历", world.memory.sleep_review !== false,
    value => { world.memory.sleep_review = value; }, {hint: "只整理自己的生活与梦，人物资料整理单独设置。"}));
  memory._fields.appendChild(selectField("何时回想生活", world.memory.automatic_recall || "auto", [
    {key: "auto", label: "根据地点与话题自动回想"}, {key: "manual", label: "只在主动查询时回想"},
  ], value => { world.memory.automatic_recall = value; }));
  memory._fields.appendChild(inputField("自动回忆字符预算", num(world.memory.recall_max_chars, 1200),
    value => { world.memory.recall_max_chars = Math.max(0, Math.min(12000, Math.round(num(value, 1200)))); },
    {type: "number", min: 0, max: 12000, hint: "含时间、经历与细节；0 表示关闭自动注入。人物画像与群词典独立管理。"}));
  memorySearchFields({container: memory._fields, memory: world.memory, providers: ui.config.embedding_providers, defaultProvider: ui.config.embedding_default, el, onChange: markDirty});
  form.appendChild(memory);

  /* --- 生活日历与日记 --- */
  world.calendar = world.calendar || {};
  world.diary = world.diary || {};
  world.life_context = world.life_context || {};
  const calendarDiary = settingsSection(
    "生活日历与日记",
    "给她一套能落地的年历与每天的生活回顾。现实公共节假日、原作世界历法和原创文化必须分开表达，不能把日历背景当成她已经经历的事。",
    "默认开启。日历和日记由内容生成模型在后台按每日预算生成；生活页的周视图可以查看、补生成本年日历和补写过去日期的日记。",
  );
  calendarDiary._fields.appendChild(checkboxField(
    "启用生活日历",
    world.calendar.enabled !== false,
    value => { world.calendar.enabled = value; markDirty(); },
    {hint: "关闭后不读取或生成年历，也不向聊天注入日历背景。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "自动生成年度日历",
    world.calendar.auto_generate !== false,
    value => { world.calendar.auto_generate = value; markDirty(); },
    {hint: "每个角色、人格和年份只生成一次；失败会有限重试，成功后在数据库长期复用。"},
  ));
  calendarDiary._fields.appendChild(selectField(
    "世界类型",
    world.calendar.world_type || "auto",
    [
      {key: "auto", label: "按人设自动判断"},
      {key: "real", label: "现实世界"},
      {key: "fanfiction", label: "同人/原作世界"},
      {key: "original", label: "原创虚构世界"},
    ],
    value => { world.calendar.world_type = value; markDirty(); },
    {hint: "现实世界会采用真实公共日历；同人世界优先保留原作历法与组织；原创世界只接受有设定依据的节庆和文化活动。"},
  ));
  calendarDiary._fields.appendChild(inputField(
    "国家或地区代码",
    Array.isArray(world.calendar.countries) ? world.calendar.countries.join(", ") : "",
    value => {
      world.calendar.countries = [...new Set(String(value || "").split(/[\s,，]+/)
        .map(item => item.trim().toUpperCase())
        .filter(item => /^[A-Z]{2}$/.test(item)))].slice(0, 8);
      markDirty();
    },
    {placeholder: "例如 CN, JP", hint: "使用两位 ISO 代码，最多八个；没有配置时由模型只根据人设判断文化背景。"},
  ));
  calendarDiary._fields.appendChild(textareaField(
    "文化、历法与原创世界说明",
    world.calendar.culture_notes || "",
    value => { world.calendar.culture_notes = String(value || "").slice(0, 2500); markDirty(); },
    {rows: 3, placeholder: "例如：以日本关西的学校生活为主；同时存在原创的“风祭”，每年五月第二个周末举行。", hint: "写清现实地区、原作历法或原创节庆依据。没有依据的日期会被标记为推定。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "使用公共节假日数据",
    world.calendar.use_public_calendar !== false,
    value => { world.calendar.use_public_calendar = value; markDirty(); },
    {hint: "需要 holidays 依赖；关闭后只使用人设、原作设定和手写文化说明。"},
  ));
  calendarDiary._fields.appendChild(inputField(
    "每年最多日历事件数",
    num(world.calendar.max_events, 120),
    value => { world.calendar.max_events = Math.max(10, Math.min(250, Math.round(num(value, 120)))); markDirty(); },
    {type: "number", min: 10, max: 250, hint: "只限制展示与提示词使用的年历规模，不会按固定模板编造事件。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "启用每日日记",
    world.diary.enabled !== false,
    value => { world.diary.enabled = value; markDirty(); },
    {hint: "只用她已保存的日程、安全生活事件、事项和独处内心写第一人称回顾；没有依据时不凭空生成。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "自动补写前一天的日记",
    world.diary.automatic !== false,
    value => { world.diary.automatic = value; markDirty(); },
    {hint: "到设定时刻后补写过去日期；首次最多检查最近七天，模型失败会退避重试。"},
  ));
  calendarDiary._fields.appendChild(inputField(
    "每天几点后补写日记",
    num(world.diary.write_hour, 1),
    value => { world.diary.write_hour = Math.max(0, Math.min(12, Math.round(num(value, 1)))); markDirty(); },
    {type: "number", min: 0, max: 12, hint: "按世界时区计算，只会补写已经结束的日期。"},
  ));
  calendarDiary._fields.appendChild(inputField(
    "每位角色保留多少篇日记",
    num(world.diary.keep, 180),
    value => { world.diary.keep = Math.max(7, Math.min(1095, Math.round(num(value, 180)))); markDirty(); },
    {type: "number", min: 7, max: 1095, hint: "按同一配置范围与人格分别计数。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "日记可以参考独处内心",
    world.diary.include_inner !== false,
    value => { world.diary.include_inner = value; markDirty(); },
    {hint: "只使用她自己的非聊天内心，不读取翻消息感想、对话原文或其他人格内容。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "把日历与最近日记注入聊天",
    world.life_context.enabled !== false,
    value => { world.life_context.enabled = value; markDirty(); },
    {hint: "这是可选的动态上下文，只参与当前请求，不写进聊天历史；异常时静默跳过。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "注入今天的日历背景",
    world.life_context.include_calendar !== false,
    value => { world.life_context.include_calendar = value; markDirty(); },
    {hint: "会标明来源，并提醒她日历背景不代表已经参加。"},
  ));
  calendarDiary._fields.appendChild(checkboxField(
    "注入最近一篇日记",
    world.life_context.include_diary !== false,
    value => { world.life_context.include_diary = value; markDirty(); },
    {hint: "日记只作为她自己的回顾，不当成用户说过的话或外部事实。"},
  ));
  calendarDiary._fields.appendChild(inputField(
    "日历与日记上下文上限",
    num(world.life_context.max_chars, 1600),
    value => { world.life_context.max_chars = Math.max(0, Math.min(6000, Math.round(num(value, 1600)))); markDirty(); },
    {type: "number", min: 0, max: 6000, hint: "字符数；0 表示完全不注入。"},
  ));
  form.appendChild(calendarDiary);

  /* --- 动作与地点 --- */
  const placeSection = settingsSection(
    "动作与地点",
    "她做一件事时，如果得先走到别的地方，怎么处理。",
    "动作可以限定「只在某个地点可用」（例如上网搜索只属于书房）。" +
      "她主动提到要做这类事时，提示词会让她先写一步移动；万一她只说不做，下面这个开关让插件替她走。",
  );
  placeSection._fields.appendChild(
    checkboxField(
      "她想去别处做某事时，自动带她过去",
      world.remote_action_travel !== false,
      (value) => (world.remote_action_travel = value),
      {
        hint: "开启后，她答应做某件事却漏写移动时，插件补一步移动再执行，日志标注「已自动前往」。",
      },
    ),
  );
  form.appendChild(placeSection);

  /* --- 事件 --- */
  world.events = world.events || {};
  const eventSection = settingsSection(
    "事件",
    "她一个人待着的时候会不会遇上点事。频率用「每小时大约几次」表示，不是定时器。",
    "微事件只改她自己的状态和记忆；小事件要她做选择、会掷骰；大事件会说，也可能找人商量。",
  );
  eventSection._fields.appendChild(
    checkboxField(
      "启用事件系统",
      world.events.enabled !== false,
      (value) => (world.events.enabled = value),
      { hint: "关掉之后她只按动作和日程生活，不会再有随机事件。" },
    ),
  );
  [
    ["micro_per_hour", "微事件：每小时几次", 1, "只影响她自己的状态和记忆，群里不主动说。默认 1 次/小时。"],
    ["small_per_hour", "小事件：每小时几次", 0.3, "她要做个选择、会掷骰。默认 0.3 次/小时（约三个小时一次）。"],
    ["big_per_hour", "大事件：每小时几次", 0.02, "会说、可能需要找人商量。默认 0.02 次/小时（约两天一次）。"],
  ].forEach(([key, label, fallback, hint]) => {
    eventSection._fields.appendChild(
      inputField(
        label,
        world.events[key] ?? fallback,
        (value) => (world.events[key] = Number(value) || 0),
        { hint, type: "number", min: "0", max: "12", step: "0.05" },
      ),
    );
  });
  eventSection._fields.appendChild(
    inputField(
      "在一个地方待够多久才算「在这儿生活」（分钟）",
      num(world.events.dwell_minutes, 5),
      (value) => (world.events.dwell_minutes = num(value, 5)),
      { hint: "刚走到一个地方就出事会很假；待够这么久才有机会遇上什么。默认 5 分钟。", type: "number", min: "0", max: "240", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    checkboxField(
      "做持续动作时也能出事",
      world.events.while_busy !== false,
      (value) => (world.events.while_busy = value),
      { hint: "做饭、看书、发呆期间也会遇上事；关掉就只在她闲下来时才有。" },
    ),
  );
  eventSection._fields.appendChild(
    checkboxField(
      "睡觉时也出事",
      world.events.in_sleep === true,
      (value) => (world.events.in_sleep = value),
      { hint: "默认关闭：睡着还出事很出戏。" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "大事件最少演几幕",
      num(world.events.big_min_steps, 2),
      (value) => (world.events.big_min_steps = num(value, 2)),
      { hint: "大事件一步就收尾会显得潦草。到下限之前，模型没留伏笔也会被补上一步。默认 2。", type: "number", min: "1", max: "6", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "大事件两步之间至少隔多久（分钟）",
      num(world.events.big_step_gap_minutes, 15),
      (value) => (world.events.big_step_gap_minutes = num(value, 15)),
      { hint: "大事件要演两幕以上，不拉开间隔就会连着刷屏。默认 15 分钟。", type: "number", min: "0", max: "1440", step: "5" },
    ),
  );
  [
    ["share_micro", "微事件", "silent", "默认 silent：只进状态和记忆，不出声。"],
    ["share_small", "小事件", "nodes", "默认 nodes：只在开场和收尾那两幕说，中间静默推演。"],
    ["share_big", "大事件", "always", "默认 always：大事件每一幕都可以说。"],
  ].forEach(([key, label, fallback, hint]) => {
    eventSection._fields.appendChild(
      inputField(
        `${label}：要不要说出来`,
        world.events[key] || fallback,
        (value) => (world.events[key] = value),
        {
          hint: `${hint} silent = 从不说；nodes = 只在开场 / 收尾说；always = 每幕都能说。`,
          placeholder: "silent / nodes / always",
        },
      ),
    );
  });
  eventSection._fields.appendChild(
    checkboxField(
      "事件结果写进聊天留档",
      world.events.event_into_chat_log !== false,
      (value) => (world.events.event_into_chat_log = value),
      { hint: "写成「她自己身上发生的事」——不是她说的，但以后聊天时能自然提起。默认开。" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "「最近发生在我身上的事」最多带几条",
      num(world.events.event_digest_lines, 12),
      (value) => (world.events.event_digest_lines = num(value, 12)),
      { hint: "续说时顺口带一句用的那份清单。默认 12 条。", type: "number", min: "1", max: "40", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "谁能用 /mw event 投递事件",
      world.events.event_actor || "admin",
      (value) => (world.events.event_actor = value === "all" ? "all" : "admin"),
      { hint: "admin = 只有管理员（默认）；all = 群里所有人都可以给她安排事情。", placeholder: "admin / all" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "一条线索最多几步",
      num(world.events.max_steps, 6),
      (value) => (world.events.max_steps = num(value, 6)),
      { hint: "一件事最多连着演几步，到顶必须收尾，默认 6。", type: "number", min: "1", max: "20", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "一条线索最长多久（分钟）",
      num(world.events.max_minutes, 120),
      (value) => (world.events.max_minutes = num(value, 120)),
      { hint: "超过这么久这件事就告一段落，默认 120 分钟。", type: "number", min: "5", max: "2880", step: "5" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "事件里她一次最多说几句",
      num(world.events.max_say_lines, 4),
      (value) => (world.events.max_say_lines = num(value, 4)),
      {
        hint: "求助分几条发，所以比平时（群聊 2 句）宽松，默认 4 条；结果那几句仍最多 2 条。",
        type: "number",
        min: "1",
        max: "20",
        step: "1",
      },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "事件发言的硬顶",
      num(world.events.max_say_lines_hard, 6),
      (value) => (world.events.max_say_lines_hard = num(value, 6)),
      { hint: "不管上面配多大，都不会超过这个数（防刷屏）。默认 6。", type: "number", min: "1", max: "20", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "两件事之间至少隔多久（分钟）",
      num(world.events.min_gap_minutes, 30),
      (value) => (world.events.min_gap_minutes = num(value, 30)),
      {
        hint: "自动掷骰的两件事之间至少隔这么久，免得刚收尾又来一件。默认 30；填 0 = 不限制。",
        type: "number",
        min: "0",
        max: "1440",
        step: "5",
      },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "一条线索里最多调用几次动作",
      num(world.events.event_action_calls, 2),
      (value) => (world.events.event_action_calls = num(value, 2)),
      {
        hint:
          "她可以为了这件事先去做点什么（查资料、做点准备），动作结果交回给她再判断。" +
          "默认 2 次；填 0 = 事件里不给动作。",
        type: "number",
        min: "0",
        max: "10",
        step: "1",
      },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "每一幕出图的概率",
      num(world.events.photo_chance, 0.3),
      (value) => (world.events.photo_chance = num(value, 0.3)),
      {
        hint:
          "事件每推进一幕 / 完结时，按这个概率让她拍一张（自拍或拍照），图片会带上这件事的内容。" +
          "默认 0.3；填 0 = 关闭。",
        type: "number",
        min: "0",
        max: "1",
        step: "0.05",
      },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "事件出图用哪些动作",
      (world.events.photo_actions || []).join(", "),
      (value) =>
        (world.events.photo_actions = String(value)
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)),
      {
        hint: "按顺序挑第一个启用的动作，写动作 id，用逗号分隔。默认 selfie, take_photo。",
        placeholder: "selfie, take_photo",
      },
    ),
  );
  eventSection._fields.appendChild(
    checkboxField(
      "判定结果影响情绪",
      world.events.result_emotion !== false,
      (value) => (world.events.result_emotion = value),
      {
        hint:
          "大成功 / 成功轻微抬高兴致，失败往下压一点（心潮与效价，保守幅度）。" +
          "关掉 = 判定只改能力值，不改情绪。",
      },
    ),
  );
  eventSection._fields.appendChild(genreEditor(world));
  const scaleFull = el("div", "full");
  scaleFull.appendChild(
    textareaField(
      "题材的尺度边界（可留空）",
      world.events.genre_scale || "",
      (value) => (world.events.genre_scale = value),
      {
        hint: "留空不额外限制。例如「不要写受伤」。与「不生成哪些事件」一正一反，都写进生成提示词。",
        rows: 2,
      },
    ),
  );
  eventSection._fields.appendChild(scaleFull);
  eventSection._fields.appendChild(
    inputField(
      "最近几件用过的题材先不重复",
      num(world.events.genre_recency, 2),
      (value) => (world.events.genre_recency = num(value, 2)),
      { hint: "默认 2：接着两次不会撞同一个题材（不然会连着好几次都是「日常小事」）。", type: "number", min: "0", max: "7", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    checkboxField(
      "日程到点先问她一下（日程闸门）",
      world.events.schedule_gate !== false,
      (value) => (world.events.schedule_gate = value),
      {
        hint: "她正处理一件事时，睡觉 / 小睡 / 换地方这三类日程会先问她照做、推迟还是算了；其他日程照常执行。",
      },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "推迟一次隔多久再检查（分钟）",
      num(world.events.schedule_delay_minutes, 30),
      (value) => (world.events.schedule_delay_minutes = num(value, 30)),
      { hint: "默认 30 分钟。", type: "number", min: "5", max: "600", step: "5" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "同一条日程一天最多推迟几次",
      num(world.events.schedule_delay_limit_times, 2),
      (value) => (world.events.schedule_delay_limit_times = num(value, 2)),
      { hint: "到上限就必须执行——睡觉这件事没有商量余地。默认 2 次。", type: "number", min: "0", max: "20", step: "1" },
    ),
  );
  eventSection._fields.appendChild(
    inputField(
      "同一条日程一天最多推迟多久（分钟）",
      num(world.events.schedule_delay_limit_minutes, 180),
      (value) => (world.events.schedule_delay_limit_minutes = num(value, 180)),
      { hint: "和次数谁先到算谁。默认 180 分钟（3 小时）。", type: "number", min: "0", max: "1440", step: "10" },
    ),
  );
  form.appendChild(eventSection);

  /* --- 作息与夜晚 --- */
  world.night = world.night || {};
  world.sleep = world.sleep || {};
  const nightSection = settingsSection(
    "作息与夜晚",
    world.sleep.mode === "activity" ? "通过充电、冥想等活动恢复精力，适用于无需睡眠的角色。" :
      "默认由她决定什么时候睡、睡多久；固定模式保留原来的睡眠日程。",
    world.sleep.mode === "activity" ? "精力不足时选择可用的恢复动作，并先前往允许的地点；这个模式不累计困意，也不使用睡眠时长和熬夜惩罚。" :
      "自主模式根据清醒时长、睡眠记录、疲劳、人设与当天安排低频评估，不受固定夜晚起点限制。含睡整觉的自动日程会跳过，手动试跑仍可用。夜晚时段继续决定熬夜的代价。",
  );
  nightSection._fields.appendChild(selectField("作息模式", world.sleep.mode || "autonomous",
    [{key: "autonomous", label: "自主作息（推荐）"}, {key: "fixed", label: "固定作息"}, {key: "activity", label: "无需睡眠，通过活动恢复"}],
    value => {world.sleep.mode = value; renderSettings();},
    {hint: "不需要睡眠的角色可通过充电、冥想等动作恢复，不累计困意、不受连续清醒上限与熬夜惩罚影响。"}));
  const recoveryAction = selectField("优先恢复动作", world.sleep.recovery_action_id || "",
    [{key: "", label: world.sleep.mode === "activity" ? "自动选择可用的恢复动作" : "自动选择睡眠动作"},
      ...ui.config.world.actions.filter(a => a.enabled !== false && a.category === "continuous" && !a.idle)
        .map(a => ({key: a.id, label: a.name || a.id}))],
    value => {world.sleep.recovery_action_id = value; renderSettings();},
    {hint: "活动恢复模式请选择有正向精力效果的动作；系统会先前往允许的地点。睡眠模式可选择生成或自建的睡整觉动作。"});
  nightSection._fields.append(recoveryAction);
  const selectedRecovery = world.actions.find(a => a.id === world.sleep.recovery_action_id);
  const recoveryMode = world.sleep.mode === "activity" ? "无需睡眠，通过活动恢复" : world.sleep.mode === "fixed" ? "固定作息" : "自主作息";
  const recoveryKind = a => a.recovery_kind && a.recovery_kind !== "auto" ? a.recovery_kind :
    (["sleep", "nap"].includes(a.id) ? a.id : ({sleeping: "sleep", napping: "nap"}[a.during?.state] || ""));
  let recoveryHint = `当前编辑配置：${recoveryMode}；${selectedRecovery ? `优先使用「${selectedRecovery.name || selectedRecovery.id}」` : world.sleep.recovery_action_id ? "所选恢复动作已不存在" : "自动选择符合条件的恢复动作"}。保存后按所选配置范围生效。`;
  if (selectedRecovery) {
    const unavailable = selectedRecovery.enabled === false || selectedRecovery.category !== "continuous" || selectedRecovery.idle ||
      (world.sleep.mode === "activity" ? ["sleep", "nap", "none"].includes(recoveryKind(selectedRecovery)) : recoveryKind(selectedRecovery) !== "sleep");
    if (unavailable) recoveryHint += " 所选动作与当前模式不兼容或已停用，请重新选择。";
    if (selectedRecovery.scope === "node" && !(selectedRecovery.allowed_nodes || []).some(id => world.nodes.some(n => n.id === id)))
      recoveryHint += " 所选动作没有可用地点，请先补齐地点绑定。";
  }
  nightSection._fields.append(el("p", "muted", recoveryHint));
  const recoveryThreshold = inputField("精力低于多少安排恢复", num(world.sleep.recovery_threshold, .25),
    value => {world.sleep.recovery_threshold = num(value, .25);},
    {type: "number", min: .05, max: .8, step: .05, hint: "只用于活动恢复模式，0.25 表示精力低于 25%。"});
  nightSection._fields.append(recoveryThreshold);
  const recoveryTarget = inputField("恢复到多少精力", num(world.sleep.recovery_target, .85),
    value => {world.sleep.recovery_target = num(value, .85);},
    {type: "number", min: .3, max: 1, step: .05, hint: "按恢复速度估算每段时长，遵守动作时长上限；完成一段后按实际精力决定是否继续。"});
  nightSection._fields.append(recoveryTarget);
  nightSection._fields.appendChild(checkboxField("夜间优先安静生活", world.night.quiet_life !== false,
    value => {world.night.quiet_life = value;},
    {hint: "默认开启。夜间倾向安静活动；未指定时段的个人事项等到白天。明确的夜间任务和随时可做的安静事项仍可执行，不强制睡眠。"}));
  nightSection._fields.appendChild(inputField("自主作息偏好", world.sleep.rhythm_prompt || "",
    value => {world.sleep.rhythm_prompt = value;},
    {hint: "例如夜间充电、安静整理，或习惯夜间巡逻。供作息评估和夜间生活规划参考，不要求每天同一时间。"}));
  const physiologicalFields = new Set(nightSection._fields.children);
  [
    ["evaluation_minutes", "常规作息评估间隔（分钟）", 60, 15, 180, 15, "进入疲劳或晚间评估窗口后，默认间隔 60 分钟；模型可提早复查，最短 15 分钟。精神好时不询问，失败按状态兜底。"],
    ["min_hours", "整觉最短时长（小时）", 6, 3, 12, 0.5, "模型在最短与最长之间决定，默认 6–10 小时；短时恢复使用小睡动作。"],
    ["max_hours", "整觉最长时长（小时）", 10, 3, 14, 0.5, "影响自主模式的整觉时长，固定模式继续使用动作或日程的时长。"],
    ["max_awake_hours", "连续清醒上限（小时）", 20, 16, 30, 0.5, "达到上限触发过劳保护，不会被反复要求陪聊无限推迟。"],
  ].forEach(([key,label,fallback,min,max,step,hint]) => nightSection._fields.appendChild(inputField(
    label, num(world.sleep[key],fallback), value => {world.sleep[key]=num(value,fallback);},
    {type: "number", min: String(min), max: String(max), step: String(step), hint})));
  nightSection._fields.appendChild(selectField("睡眠地点", world.sleep.node_id || "",
    [{key: "", label: "自动选择家中的卧室"}, ...nodeItems().map(node => ({key: node.id, label: node.name}))],
    value => {world.sleep.node_id = value;},
    {hint: "睡整觉前先走到这里；自动模式优先选择家中名称含卧室的地点。"}));
  nightSection._fields.appendChild(
    inputField(
      "夜晚开始（小时，0~23）",
      num(world.night.start_hour, 23),
      (value) => (world.night.start_hour = num(value, 23)),
      {
        hint: "夜晚时段的起始整点，含该点。默认 23。",
        type: "number",
        min: "0",
        max: "23",
        step: "1",
      },
    ),
  );
  physiologicalFields.add(nightSection._fields.lastElementChild);
  nightSection._fields.appendChild(
    inputField(
      "夜晚结束（小时，0~23）",
      num(world.night.end_hour, 7),
      (value) => (world.night.end_hour = num(value, 7)),
      {
        hint: "夜晚时段的结束整点，不含该点。默认 7，即 23:00–07:00 算夜里。",
        type: "number",
        min: "0",
        max: "23",
        step: "1",
      },
    ),
  );
  physiologicalFields.add(nightSection._fields.lastElementChild);
  nightSection._fields.appendChild(
    checkboxField(
      "睡觉只在夜里可选",
      world.night.sleep_only_at_night !== false,
      (value) => (world.night.sleep_only_at_night = value),
      {
        hint:
          "仅固定模式生效：开启后，非夜晚时段不提供「睡觉」动作，模型写出也会被忽略。\n" +
          "关闭后任何时段都可以睡整觉。",
      },
    ),
  );
  nightSection._fields.appendChild(
    inputField(
      "熬夜时精力衰减倍数",
      num(world.events.stay_up_penalty, 1.5),
      (value) => (world.events.stay_up_penalty = num(value, 1.5)),
      {
        hint:
          "夜间醒着、以及为处理事件推迟睡觉时，精力衰减的倍数；两处取较大值，不叠加。\n" +
          "默认 1.5；填 1 表示不惩罚。",
        type: "number",
        min: "1",
        max: "3",
        step: "0.05",
      },
    ),
  );
  if (world.sleep.mode === "activity") {
    for (const field of nightSection._fields.children) {
      if (!physiologicalFields.has(field)) field.classList.add("hidden");
    }
  } else { recoveryThreshold.classList.add("hidden"); recoveryTarget.classList.add("hidden"); }
  form.appendChild(nightSection);

  /* --- 她自己的账 --- */
  const journalSection = settingsSection(
    "她自己的账",
    "她记着自己的经历和还没了结的事，这几段会跟着提示词一起交给主模型。",
    "时间一律写成人话（今天 / 昨天 / 前天），她自己会换算；这里只决定「往回看多久、留几条」。",
  );
  journalSection._fields.appendChild(
    inputField(
      "往前看多久（小时）",
      num(world.events.recent_window_hours, 24),
      (value) => (world.events.recent_window_hours = num(value, 24)),
      { hint: "「最近发生在我身上的事」只写这段时间内的。默认 24 小时。", type: "number", min: "1", max: "168", step: "1" },
    ),
  );
  journalSection._fields.appendChild(
    inputField(
      "最近经历最多记几条",
      num(world.events.recent_max_lines, 8),
      (value) => (world.events.recent_max_lines = num(value, 8)),
      { hint: "超了先顶掉微事件（最旧的），再顶最旧的。默认 8 条。", type: "number", min: "1", max: "30", step: "1" },
    ),
  );
  journalSection._fields.appendChild(
    inputField(
      "下一步要等多久算「挂起」（分钟）",
      num(world.events.suspend_after_minutes, 30),
      (value) => (world.events.suspend_after_minutes = num(value, 30)),
      {
        hint:
          "某件事下一步要等到超过这么久以后，就不算「我正在经历」——中间她照常做饭看书，" +
          "那件事只留一行轻提示。默认 30 分钟。",
        type: "number",
        min: "0",
        max: "1440",
        step: "5",
      },
    ),
  );
  journalSection._fields.appendChild(
    checkboxField(
      "挂起的事留一行「我心里还挂着」",
      world.events.open_thread_hint !== false,
      (value) => (world.events.open_thread_hint = value),
      { hint: "关掉 = 挂起的事完全不进提示词（她还是记得，只是不会主动提）。" },
    ),
  );
  journalSection._fields.appendChild(
    inputField(
      "一件旧事最多隔多久还能接着演（小时）",
      num(world.events.thread_resume_max_hours, 24),
      (value) => (world.events.thread_resume_max_hours = num(value, 24)),
      {
        hint: "超过这个时间直接收尾，并写一条「那件事后来没再提」。默认 24 小时。",
        type: "number",
        min: "1",
        max: "336",
        step: "1",
      },
    ),
  );
  form.appendChild(journalSection);

  /* --- 干涉与线索 --- */
  const interveneSection = settingsSection(
    "干涉与线索",
    "需要拿主意的事，她会开口在群里求助——等群友回话，等不到就自己动手。",
    "等待不是冻结：她照常做自己的事、照常接群聊；同类的事不会反复问。",
  );
  interveneSection._fields.appendChild(
    checkboxField(
      "允许她开口求助",
      world.events.intervene_enabled !== false,
      (value) => (world.events.intervene_enabled = value),
      { hint: "关掉 = 这类事件她直接自己拿主意，不会在群里问。" },
    ),
  );
  interveneSection._fields.appendChild(
    inputField(
      "活跃等待（秒）",
      num(world.events.active_seconds, 180),
      (value) => (world.events.active_seconds = num(value, 180)),
      { hint: "刚求助完这段时间她注意力在这件事上：有人回就优先处理。默认 180 秒。", type: "number", min: "30", max: "1800", step: "10" },
    ),
  );
  interveneSection._fields.appendChild(
    inputField(
      "总超时（分钟）",
      num(world.events.idle_minutes, 60),
      (value) => (world.events.idle_minutes = num(value, 60)),
      { hint: "活跃等待结束后降为「轻等待」：不主动提，事情仍在；到总超时收尾。默认 60 分钟。", type: "number", min: "1", max: "1440", step: "1" },
    ),
  );
  interveneSection._fields.appendChild(
    inputField(
      "宽限期（秒）",
      num(world.events.grace_seconds, 30),
      (value) => (world.events.grace_seconds = num(value, 30)),
      { hint: "她已经决定不等了之后，这几十秒内到的建议还算数。默认 30 秒。", type: "number", min: "0", max: "600", step: "5" },
    ),
  );
  interveneSection._fields.appendChild(
    checkboxField(
      "群友的建议影响判定",
      world.events.suggest_tools !== false,
      (value) => (world.events.suggest_tools = value),
      { hint: "关掉 = 群友的回应只当普通聊天，不改概率也不改她的选择。" },
    ),
  );
  interveneSection._fields.appendChild(
    inputField(
      "线索里两步之间的间隔（秒）",
      num(world.events.step_gap_seconds, 60),
      (value) => (world.events.step_gap_seconds = num(value, 60)),
      { hint: "同一件事的下一步至少隔这么久，免得一口气连演三幕。默认 60 秒。", type: "number", min: "0", max: "3600", step: "10" },
    ),
  );
  const redLineFull = el("div", "full");
  redLineFull.appendChild(
    textareaField(
      "不生成哪些事件（每行一条）",
      (world.events.red_lines || []).join("\n"),
      (value) => {
        world.events.red_lines = value
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
      },
      {
        hint:
          "原样写进生成提示词，例如「不写自伤」「不写违法的事」。" +
          "建议留几条，免得模型把她卷进不该有的剧情。",
        rows: 3,
      },
    ),
  );
  interveneSection._fields.appendChild(redLineFull);
  form.appendChild(interveneSection);

  /* --- 调试输出 --- */
  const debugSection = settingsSection(
    "调试输出",
    "把插件内部的决定与动作也发到群里，方便直接观察她到底做了什么。",
    "平时不要开着：这些是给调试看的，会被群友看到。",
  );
  debugSection._fields.appendChild(
    echoTypesField(world),
  );
  form.appendChild(debugSection);

  /* --- 上下文 --- */
  world.context = world.context || {};
  const contextSection = settingsSection(
    "上下文",
    "群聊记录怎么留档、带多少进提示词、超了怎么办。",
    "留档会持久化，重启后还在；带进提示词的那份可以更小，避免提示词越来越长。",
  );
  contextSection._fields.appendChild(
    inputField(
      "多久内算「还热乎」",
      num(world.decider.chat_window_minutes, 180),
      (value) => (world.decider.chat_window_minutes = num(value, 180)),
      {
        hint: "超过这个时间的聊天不会被带进提示词（也还是留在留档里）。单位：分钟。",
        type: "number",
        min: 1,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "留档保留多少条",
      num(world.context.chat_history_max, 300),
      (value) => (world.context.chat_history_max = num(value, 300)),
      {
        hint: "保存在数据库里的原始群聊条数，重启后可以恢复。带进提示词的只有上面那一小份。",
        type: "number",
        min: 20,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "每个会话带多少行（还没回过的）",
      num(world.context.chat_lines, 40),
      (value) => {
        world.context.chat_lines = Math.max(1, Math.round(num(value, 40)));
      },
      {
        hint: "同一个人连着说的几句算一行；每个会话各算各的，私聊聊得多不会挤掉群里的。",
        type: "number",
        min: 1,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "已回过的那批带多少行",
      num(world.context.chat_answered_lines, 40),
      (value) => {
        world.context.chat_answered_lines = Math.max(1, Math.round(num(value, 40)));
      },
      {
        hint: "「这里刚聊过的（你已经回过话了）」最多带几行，不受那 60 分钟时间窗限制。",
        type: "number",
        min: 1,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "别处同时听到的带多少行",
      num(world.context.chat_elsewhere_lines, 12),
      (value) => {
        world.context.chat_elsewhere_lines = Math.max(1, Math.round(num(value, 12)));
      },
      {
        hint: "同一个她在别的群 / 私聊里说的话，只当背景；行数越多提示词越长。",
        type: "number",
        min: 1,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "没回过的那批每条最多多少字",
      num(world.context.chat_line_chars, 500),
      (value) => (world.context.chat_line_chars = num(value, 500)),
      {
        hint: "还没回过她的消息要给足（那是她真正要读、要回的内容）；超了会截断并标明还剩多少字。",
        type: "number",
        min: 40,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "已经回过的那批每条最多多少字",
      num(world.context.chat_answered_line_chars, 200),
      (value) => (world.context.chat_answered_line_chars = num(value, 200)),
      {
        hint: "已经回过话的那批、以及别处同时听到的：只当背景，短一点省 token。",
        type: "number",
        min: 20,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "聊天记录总字数上限",
      num(world.context.chat_total_chars, 16000),
      (value) => (world.context.chat_total_chars = num(value, 16000)),
      {
        hint: "整段聊天记录（这里 + 已回过 + 别处）的字数预算：超了先丢最早的背景。",
        type: "number",
        min: 400,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "「刚聊过什么」有效期（分钟）",
      num(world.context.chat_note_max_minutes, 30),
      (value) => {
        world.context.chat_note_max_minutes = Math.max(0, Math.round(num(value, 30)));
      },
      {
        hint: "她上一轮写的那句话题背景最多挂多久，超时就不带了；0 = 不限。",
        type: "number",
        min: 0,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "引用旧消息最多写多少字",
      num(world.context.quote_chars, 1000),
      (value) => (world.context.quote_chars = num(value, 1000)),
      {
        hint: "他引用的那条已经不在聊天记录里时，把原文写进提示词的上限（0 = 不写）。",
        type: "number",
        min: 0,
      },
    ),
  );
  contextSection._fields.appendChild(
    inputField(
      "一次最多带几张图（没配转述模型时）",
      num(world.context.image_max, 3),
      (value) => (world.context.image_max = Math.max(1, Math.round(num(value, 3)))),
      {
        hint:
          "一次回复最多把几张图直接交给能看图的主模型：超出的先来的旧图会转述成文字。",
        type: "number",
        min: 1,
      },
    ),
  );
  contextSection._fields.appendChild(
    pillsField(
      "聊天记录里的图",
      world.context.chat_image_inline || "auto",
      [
        {
          key: "auto",
          label: "自动",
          hint: "读 AstrBot 里主模型勾选的模态：支持图像就直接把聊天记录里的图发过去，读不到就不发。",
        },
        {
          key: "always",
          label: "总是发",
          hint: "不管检测结果都发（确认主模型能吃图时用）；主模型不支持时会退回纯文字重试。",
        },
        {
          key: "never",
          label: "只发描述",
          hint: "图只以图片转述的文字形式出现，不占用主模型的图像输入。",
        },
      ],
      (value) => {
        world.context.chat_image_inline = value;
        renderSettings();
      },
      {},
    ),
  );
  form.appendChild(contextSection);

  /* --- 用户画像与睡眠整理 --- */
  const profileSection = settingsSection(
    "用户画像",
    "她认识的人：画像、关系、好感度，以及睡着时怎么整理记忆。",
    "画像会在每一轮提示词里给出「你在跟谁说话」；睡眠整理把这段时间的经历消化成记忆与画像，" +
      "一段睡眠最多两次（睡下 20 分钟一次、睡满 5 小时补一次）。",
  );
  profileSection._fields.appendChild(
    pillsField(
      "用户画像",
      world.profile && world.profile.enabled === false ? "off" : "on",
      [
        { key: "on", label: "开", hint: "记画像、记关系与好感度，并写进提示词。" },
        { key: "off", label: "关", hint: "完全不记，也不往提示词里带。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.enabled = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  profileSection._fields.appendChild(
    pillsField(
      "睡眠时整理人物资料",
      world.profile && world.profile.consolidate_enabled === false ? "off" : "on",
      [
        { key: "on", label: "开", hint: "只从可见原话整理人物事实、关系与速写。" },
        { key: "off", label: "关", hint: "关闭睡眠人物整理，生活整理使用独立开关。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.consolidate_enabled = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  profileSection._fields.appendChild(
    el(
      "p",
      "hint-line",
      "在「通讯录」中查看和管理详细画像、字段锁、画像历史、审计与备份。",
    ),
  );
  profileSection._fields.appendChild(
    inputField(
      "睡下多久开始整理（分钟）",
      num(world.profile && world.profile.sleep_consolidate_minutes, 20),
      (value) => {
        world.profile = world.profile || {};
        world.profile.sleep_consolidate_minutes = Math.max(
          1,
          Math.round(num(value, 20)),
        );
      },
      {
        hint: "生活和人物资料共用的整理时机：一段睡眠的第一次整理。",
        type: "number",
        min: 1,
      },
    ),
  );
  profileSection._fields.appendChild(
    inputField(
      "睡满多久补一次（分钟，0 = 只整理一次）",
      num(world.profile && world.profile.sleep_consolidate_late_minutes, 300),
      (value) => {
        world.profile = world.profile || {};
        world.profile.sleep_consolidate_late_minutes = Math.max(
          0,
          Math.round(num(value, 300)),
        );
      },
      {
        hint: "睡到后半段补一次；一段睡眠最多两次。",
        type: "number",
        min: 0,
      },
    ),
  );
  profileSection._fields.appendChild(
    pillsField(
      "小睡也轻整理",
      world.profile && world.profile.nap_consolidate === false ? "off" : "on",
      [
        { key: "on", label: "开", hint: "小睡做要点化 + 刷新缩略版 + 一条梦，不碰关系与事实。" },
        { key: "off", label: "关", hint: "小睡完全不整理。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.nap_consolidate = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  profileSection._fields.appendChild(
    inputField(
      "提示词里最多带几个其他人",
      num(world.profile && world.profile.digest_limit, 5),
      (value) => {
        world.profile = world.profile || {};
        world.profile.digest_limit = Math.max(1, Math.round(num(value, 5)));
      },
      { hint: "当前说话人永远是全文；群里其他人各给一行缩略版。", type: "number", min: 1 },
    ),
  );
  profileSection._fields.appendChild(inputField(
    "好感保留天数", num(world.profile?.affinity_decay_grace_days, 7),
    value => { world.profile = world.profile || {}; world.profile.affinity_decay_grace_days = Math.max(0, Math.min(366, num(value, 7))); },
    { hint: "正好感在最近直接交谈后保留几天，再缓慢回落；负面情绪仍逐渐缓和。默认 7，0 = 不保留。", type: "number", min: 0, max: 366 },
  ));
  for (const [key, title, hint] of [
    ["interaction_learning", "从互动学习相处习惯", "按本轮实际行为缓慢调整好感，积累依据后归纳相处方式；原有人设始终优先。关闭后暂停这两项学习。"],
    ["vocabulary_learning", "会话词典", "从原话学习共同用语，只在当前会话命中时参考；可在记忆页维护。关闭后暂停学习与注入。"],
  ]) {
    profileSection._fields.appendChild(pillsField(
      title, world.profile?.[key] === false ? "off" : "on",
      [{key: "on", label: "开", hint}, {key: "off", label: "关", hint: "保留已有记录，暂停自动使用与学习。"}],
      value => { world.profile = world.profile || {}; world.profile[key] = value === "on"; }, {},
    ));
  }
  profileSection._fields.appendChild(el("div", "sub-title", "想念"));
  [
    [
      "想念增长/分钟",
      "miss_growth_per_min",
      0.0006,
      "只在她没跟这个人说话时才涨；越大越容易想起某个人。",
      "0.0001",
    ],
    [
      "孤独加成",
      "miss_loneliness_weight",
      0.8,
      "越孤独涨得越快：系数 = 1 + 这个值 × 孤独感（默认 0.8，最多快 1.8 倍）。",
      "0.1",
    ],
    [
      "多少开始想他",
      "miss_threshold",
      0.6,
      "想念超过这个值才写进提示词（「你有点想他们了」）。",
      "0.05",
    ],
    [
      "提示词里最多写几个人",
      "miss_limit",
      3,
      "超过阈值的按想念程度取前几名。",
      "1",
    ],
    [
      "熟到哪一档才会想他",
      "miss_min_level",
      3,
      "关系档位下标，3 = 熟人（默认）：还停在「客气」的人不会出现在想念里；0 = 不限。",
      "1",
    ],
    [
      "聊完多久才会再想他（最短/最长，分钟）",
      "miss_cooldown_min_minutes",
      45,
      "刚聊过（或刚去找过他）之后先等一段，在这两个值之间随机取。",
      "5",
    ],
  ].forEach(([label, key, fallback, hint, step]) => {
    profileSection._fields.appendChild(
      inputField(
        label,
        num(world.profile && world.profile[key], fallback),
        (value) => {
          world.profile = world.profile || {};
          world.profile[key] = Math.max(0, num(value, fallback));
        },
        { hint, type: "number", step },
      ),
    );
  });
  profileSection._fields.appendChild(
    inputField(
      "想念冷却上限（分钟）",
      num(world.profile && world.profile.miss_cooldown_max_minutes, 240),
      (value) => {
        world.profile = world.profile || {};
        world.profile.miss_cooldown_max_minutes = Math.max(0, Math.round(num(value, 240)));
      },
      { hint: "和上面那个「最短」一起组成随机区间，上限不会小于下限。", type: "number", step: "5" },
    ),
  );
  profileSection._fields.appendChild(
    pillsField(
      "想他想得不行就主动找他",
      world.profile && world.profile.miss_push_enabled === false ? "off" : "on",
      [
        { key: "on", label: "开", hint: "想念到「软推」阈值时，她自己决定去哪说（私聊或群里）。" },
        { key: "off", label: "关", hint: "只在提示词里提一句，不主动找。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.miss_push_enabled = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  profileSection._fields.appendChild(el("div", "sub-title", "主动问"));
  profileSection._fields.appendChild(
    pillsField(
      "主动问还不知道的事",
      world.profile && world.profile.ask_about_enabled === false ? "off" : "on",
      [
        {
          key: "on",
          label: "开",
          hint: "关系够熟、好奇心又高的时候，她自己找机会问一句对方的事。",
        },
        { key: "off", label: "关", hint: "永远不问，画像只能靠她平时的观察。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.ask_about_enabled = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  [
    [
      "熟到第几档才问",
      "ask_about_min_level",
      3,
      "分级表的下标（0 起）：不够熟就不打听，免得像查户口。",
      "1",
    ],
    [
      "每天最多问几件",
      "ask_about_daily_max",
      3,
      "整个会话组一天的总数上限。",
      "1",
    ],
    [
      "对同一个人隔多久再问（小时）",
      "ask_about_person_gap_hours",
      24,
      "同一个人一次只提一件，免得一晚上把生日年龄挨个问一遍。",
      "1",
    ],
    [
      "同一件隔几天才能再问",
      "ask_about_cooldown_days",
      7,
      "问过的记一笔，这段时间里不再重复提。",
      "1",
    ],
  ].forEach(([label, key, fallback, hint, step]) => {
    profileSection._fields.appendChild(
      inputField(
        label,
        num(world.profile && world.profile[key], fallback),
        (value) => {
          world.profile = world.profile || {};
          world.profile[key] = Math.max(0, Math.round(num(value, fallback)));
        },
        { hint, type: "number", step },
      ),
    );
  });
  profileSection._fields.appendChild(
    textareaField(
      "想打听的事（一行一个）",
      (
        (world.profile && world.profile.ask_about_fields) || [
          "性别",
          "生日",
          "年龄",
          "爱吃的东西",
          "所在地",
        ]
      ).join("\n"),
      (value) => {
        world.profile = world.profile || {};
        world.profile.ask_about_fields = value
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
      },
      {
        rows: 4,
        hint: "留空 = 不问；已经记进画像的那件不会再问。",
      },
    ),
  );
  profileSection._fields.appendChild(el("div", "sub-title", "记仇"));
  profileSection._fields.appendChild(
    pillsField(
      "会不会记着他一笔账",
      world.profile && world.profile.grudge_enabled === false ? "off" : "on",
      [
        { key: "on", label: "开", hint: "他做了让你气着的事（答应的事没做、放鸽子…），记下来。" },
        { key: "off", label: "关", hint: "不记，什么都当场过去。" },
      ],
      (value) => {
        world.profile = world.profile || {};
        world.profile.grudge_enabled = value === "on";
        renderSettings();
      },
      {},
    ),
  );
  [
    ["芥蒂保留天数", "grudge_days", 1, "从记下这件事起计时，到期归为已淡去。", "1"],
    ["同时最多记几笔", "grudge_max", 2, "整个会话组算一份；同一个人最多一笔。", "1"],
    ["一天最多记几笔", "grudge_daily_max", 1, "不让它变成天天记仇。", "1"],
    ["气着时降几档亲密", "grudge_level_drop", 1, "只在这一档的判定上降，关系与好感数值都不动。", "1"],
  ].forEach(([label, key, fallback, hint, step]) => {
    profileSection._fields.appendChild(
      inputField(
        label,
        num(world.profile && world.profile[key], fallback),
        (value) => {
          world.profile = world.profile || {};
          world.profile[key] = Math.max(0, Math.round(num(value, fallback)));
        },
        { hint, type: "number", step },
      ),
    );
  });
  profileSection._fields.appendChild(el("div", "sub-title", "她自己的事"));
  profileSection._fields.appendChild(
    checkboxField(
      "记她自己答应过、想做的事",
      !(world.state_dynamics && world.state_dynamics.own_topic_enabled === false),
      (value) => {
        world.state_dynamics = world.state_dynamics || {};
        world.state_dynamics.own_topic_enabled = value;
      },
      { hint: "「答应给他看照片」这种她自己还没做的事，她会记着并找机会做掉。" },
    ),
  );
  [
    ["同时最多记几件", "own_topic_max", 2, "多了她会变成一个待办清单。", "1"],
    ["一件记几天", "own_topic_days", 3, "到期丢掉：要么早做完了，要么她其实不在意。", "1"],
  ].forEach(([label, key, fallback, hint, step]) => {
    profileSection._fields.appendChild(
      inputField(
        label,
        num(world.state_dynamics && world.state_dynamics[key], fallback),
        (value) => {
          world.state_dynamics = world.state_dynamics || {};
          world.state_dynamics[key] = Math.max(0, Math.round(num(value, fallback)));
        },
        { hint, type: "number", step },
      ),
    );
  });
  profileSection._fields.appendChild(
    textareaField(
      "称呼黑名单（一行一个）",
      ((world.profile && world.profile.call_name_blacklist) || []).join("\n"),
      (value) => {
        world.profile = world.profile || {};
        world.profile.call_name_blacklist = value
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
      },
      {
        rows: 3,
        hint: "命中的称呼直接拒绝，她不会这么叫他。",
      },
    ),
  );
  profileSection._fields.appendChild(bondsEditor(world));
  profileSection._fields.appendChild(levelsEditor(world));
  form.appendChild(profileSection);

  /* --- 图片转述 --- */
  const visionSection = settingsSection(
    "图片转述",
    "配了「图片转述模型」（插件配置里那个）之后，群里发的图会先转成文字再进上下文。",
    "分两步：先「看图」写成画面描述，再用纯文本补一句「和话题的关系」。" +
      "看图这步与话题无关，所以能按图片缓存、同一张表情包只识别一次。",
  );
  const visionFull = el("div", "full");
  visionFull.appendChild(
    textareaField(
      "看图提示词",
      world.vision.prompt || "",
      (value) => (world.vision.prompt = value),
      {
        hint: "留空用内置默认（推荐）。默认要求输出「画面描述｜类型｜文字」，并照抄图里的关键文字。",
        rows: 8,
        placeholder: DEFAULT_CAPTION_PROMPT,
        onRestore: () => (ui.defaults.captions || {}).look || DEFAULT_CAPTION_PROMPT,
      },
    ),
  );
  visionFull.appendChild(
    textareaField(
      "关系提示词",
      world.vision.relation_prompt || "",
      (value) => (world.vision.relation_prompt = value),
      {
        hint: "第二步用：拿转述 + 当前消息 + 最近群聊写一句「与话题的关系」。不带图，可用便宜的文本模型。",
        rows: 4,
        placeholder: DEFAULT_CAPTION_RELATION_PROMPT,
        onRestore: () =>
          (ui.defaults.captions || {}).relation || DEFAULT_CAPTION_RELATION_PROMPT,
      },
    ),
  );
  visionSection._fields.appendChild(visionFull);
  visionSection._fields.appendChild(
    checkboxField(
      "补一句「与话题的关系」",
      world.vision.relation_enabled !== false,
      (value) => (world.vision.relation_enabled = value),
      {
        hint: "开启后多一次纯文本调用，她会知道这张图和正在聊的事有什么关系；关闭则交给主模型自行判断。",
      },
    ),
  );
  visionSection._fields.appendChild(
    checkboxField(
      "同一张图只识别一次（推荐）",
      world.vision.cache_enabled !== false,
      (value) => (world.vision.cache_enabled = value),
      {
        hint: "按图片内容缓存转述结果：表情包、梗图第二次起复用缓存，缓存持久，多图合并成一次调用。",
      },
    ),
  );
  visionSection._fields.appendChild(
    inputField(
      "最多记住多少张图",
      num(world.vision.cache_max, 500),
      (value) => (world.vision.cache_max = num(value, 500)),
      { hint: "超出后按最近使用时间淘汰。", type: "number", min: 20 },
    ),
  );
  visionSection._fields.appendChild(
    inputField(
      "缓存保留多少天",
      num(world.vision.cache_days, 30),
      (value) => (world.vision.cache_days = num(value, 30)),
      { hint: "过期后重新识别一次。填 0 表示不过期。", type: "number", min: 0 },
    ),
  );
  const cacheStats = (ui.config && ui.config.vision_cache) || {};
  visionSection._fields.appendChild(
    el(
      "p",
      "muted full",
      `已记住 ${num(cacheStats.entries, 0)} 张图，累计省下 ${num(
        cacheStats.hits,
        0,
      )} 次识别（本次运行 ${num(cacheStats.session_hits, 0)} 次）。`,
    ),
  );
  visionSection._fields.appendChild(
    checkboxField(
      "合并转发压成摘要",
      world.vision.forward_summary !== false,
      (value) => {
        world.vision.forward_summary = value;
        renderSettings();
      },
      {
        hint: "把转发的聊天记录（含里面的图）交给看图模型读一遍，压成一段摘要替换进聊天记录；关掉则只落一句「这是一条转发的聊天记录」。",
      },
    ),
  );
  if (world.vision.forward_summary !== false) {
    visionSection._fields.appendChild(
      inputField(
        "摘要最多多少字",
        num(world.vision.forward_max_chars, 300),
        (value) =>
          (world.vision.forward_max_chars = Math.max(
            80,
            Math.round(num(value, 300)),
          )),
        { hint: "超出的部分截断，摘要太短会丢掉细节。", type: "number", min: 80 },
      ),
    );
    const forwardFull = el("div", "full");
    forwardFull.appendChild(
      textareaField(
        "转发摘要提示词",
        world.vision.forward_prompt || "",
        (value) => (world.vision.forward_prompt = value),
        {
          hint: "留空用内置默认（推荐）。默认要求写清谁和谁在聊、事情与结论、图上有用的信息，不分点不换行。",
          rows: 6,
          placeholder: DEFAULT_FORWARD_PROMPT,
          onRestore: () =>
            (ui.defaults.captions || {}).forward || DEFAULT_FORWARD_PROMPT,
        },
      ),
    );
    visionSection._fields.appendChild(forwardFull);
  }
  form.appendChild(visionSection);

  /* --- 简易人设（辅助任务） --- */
  const briefSection = settingsSection(
    "简易人设（辅助任务）",
    "生成事件、整理结果等辅助任务使用的人设摘要：只留说话风格，不带世界观和背景故事。",
    "按人格缓存：换人格或改主人设之后要重新生成一次（键跟着人设内容变）。没生成过就退回主人设前 200 字。",
    "persona_brief",
  );
  const briefFull = el("div", "full field");
  const briefArea = document.createElement("textarea");
  briefArea.rows = 4;
  briefArea.id = "persona-brief-text";
  briefArea.placeholder = "还没有生成，点下面的按钮从主人设生成一段";
  briefFull.appendChild(fieldHead("简易人设"));
  briefFull.appendChild(briefArea);
  const briefExtra = generationExtraField(briefFull);
  let briefRequest = 0, briefEdit = 0, briefLoading = false, briefPending = false;
  const briefSession = () => $("status-session")?.value || "";
  const briefCurrent = (request, session, draft = null) => request === briefRequest && briefArea.isConnected &&
    ui.config.world === world && ui.scope === renderScope && briefSession() === session &&
    (!draft || personaBriefDraftCurrent(world, draft));
  function updateBriefButtons() {
    briefGenerate.disabled = !briefSession() || briefPending;
    briefSave.disabled = !briefSession() || briefPending || briefLoading;
  }
  briefArea.addEventListener("input", () => {
    briefEdit++;
    briefNote.textContent = "已编辑，点「保存到这个人格」保存；摘要随对应主人设生效。";
  });
  function renderBriefState(state, edit, matches = true) {
    if (edit !== briefEdit) return;
    const brief = String(state.brief || ""), latest = String(state.latest?.brief || "");
    briefArea.value = brief || latest;
    if (brief) {
      const source = state.source === "generated" ? "由主人设生成" : "手动保存";
      const when = state.at ? ` · ${agoText(Date.now() / 1000 - Number(state.at))}` : "";
      briefNote.textContent = `${source}${when}（按 ${Number(state.persona_chars || 0)} 字的人设）`;
      if (!matches) briefNote.textContent += " · 已保存到人设草稿，保存主人设后生效。";
    } else if (latest) {
      const when = state.latest.at ? `（${agoText(Date.now() / 1000 - Number(state.latest.at))}）` : "";
      briefNote.textContent = `当前会话读出的人设和这份不一致${when}，先显示上次那份；点「从主人设生成」会按现在的人设重写。`;
    } else {
      briefNote.textContent = "还没有生成过：辅助任务会使用主人设前 200 字。";
    }
  }
  const briefRow = el("div", "row");
  const briefGenerate = el("button", "small primary", "从主人设生成");
  briefGenerate.type = "button";
  briefGenerate.addEventListener("click", async () => {
    const sessionId = briefSession();
    if (!sessionId) {
      toast("先在顶栏选择一个会话");
      return;
    }
    const request = ++briefRequest, edit = briefEdit, draft = personaBriefDraft(world);
    briefPending = true; briefLoading = false; updateBriefButtons();
    briefGenerate.textContent = "生成中…";
    try {
      const data = await apiPost("persona-brief", { session: sessionId, generate: true, extra_prompt: briefExtra.value, ...draft });
      if (!briefCurrent(request, sessionId, draft)) return;
      const state = (data && data.persona_brief) || {};
      renderBriefState(state, edit, data.matches_current_persona !== false);
      toast(personaBriefSavedMessage(data, true));
    } catch (error) {
      if (briefCurrent(request, sessionId, draft)) toast(`生成失败：${error.message || error}`);
    } finally {
      briefPending = false; updateBriefButtons();
      briefGenerate.textContent = "从主人设生成";
    }
  });
  const briefSave = el("button", "small ghost", "保存到这个人格");
  briefSave.type = "button";
  briefSave.addEventListener("click", async () => {
    const sessionId = briefSession();
    if (!sessionId) {
      toast("先在顶栏选择一个会话");
      return;
    }
    const request = ++briefRequest, edit = briefEdit, draft = personaBriefDraft(world);
    briefPending = true; updateBriefButtons();
    try {
      const data = await apiPost("persona-brief", { session: sessionId, brief: briefArea.value, ...draft });
      if (!briefCurrent(request, sessionId, draft)) return;
      renderBriefState(data.persona_brief || {}, edit, data.matches_current_persona !== false);
      toast(personaBriefSavedMessage(data));
    } catch (error) {
      if (briefCurrent(request, sessionId, draft)) toast(`保存失败：${error.message || error}`);
    } finally {
      briefPending = false; updateBriefButtons();
    }
  });
  briefRow.appendChild(briefGenerate);
  briefRow.appendChild(briefSave);
  briefFull.appendChild(briefRow);
  const briefNote = el("p", "muted", "正在读取…");
  briefFull.appendChild(briefNote);
  briefFull.appendChild(
    el("p", "muted", "提示：这段摘要供辅助任务使用，正常演绎使用完整人设。它不跟预设走，按人格单独存。")
  );
  // 打开页面就把这一份读出来：以前只在点过"生成"之后才填，重开页面看着像是被重置了
  async function loadPersonaBrief({ overwrite = false } = {}) {
    const request = ++briefRequest, sessionId = briefSession();
    if (overwrite) briefArea.value = "";
    const edit = briefEdit, draft = personaBriefDraft(world);
    briefLoading = Boolean(sessionId); updateBriefButtons();
    briefNote.textContent = "正在读取…";
    if (!sessionId) {
      briefArea.value = "";
      briefNote.textContent = "先在顶栏选择一个会话。";
      return;
    }
    try {
      const data = await apiGet("persona-brief", { session: sessionId });
      if (!briefCurrent(request, sessionId, draft)) return;
      const state = (data && data.persona_brief) || {};
      renderBriefState(state, edit);
    } catch (error) {
      if (briefCurrent(request, sessionId, draft) && edit === briefEdit) briefNote.textContent = `读取失败：${error.message || error}`;
    } finally {
      if (briefCurrent(request, sessionId)) { briefLoading = false; updateBriefButtons(); }
      if (briefCurrent(request, sessionId) && !personaBriefDraftCurrent(world, draft) && edit === briefEdit) {
        briefNote.textContent = "主人设已变化，请按当前主人设重新生成摘要。";
      }
    }
  }
  ui.loadPersonaBrief = loadPersonaBrief;
  briefSection._fields.appendChild(briefFull);
  // 「她这个人」相关的设置都收在人设那一节下面：简易人设紧跟主人设
  if (personaSection && personaSection.parentElement === form) {
    personaSection.insertAdjacentElement("afterend", briefSection);
  } else {
    form.appendChild(briefSection);
  }
  loadPersonaBrief();

  /* --- 天气 --- */
  world.weather = world.weather || {};
  const weather = settingsSection(
    "天气",
    "她所在城市的天气：她在聊天里查到、或者后台静默查到的，都会当背景写进提示词。",
    "填了城市就按它查，不用模型猜；超过「多旧就不再提」的时间后，提示词里不再带这份天气。" +
      "当前天气也会显示在地图页顶部。",
  );
  weather._fields.appendChild(
    checkboxField(
      "启用天气",
      world.weather.enabled !== false,
      (value) => (world.weather.enabled = value),
      {
        hint: "关闭后不后台查、也不写进提示词；她在聊天里查到的仍会显示在地图横幅上。",
      },
    ),
  );
  weather._fields.appendChild(
    checkboxField(
      "记住她在聊天里查到的天气",
      world.weather.from_tools !== false,
      (value) => (world.weather.from_tools = value),
      {
        hint: "她（或群友）在聊天里查到的天气会顺手记下来，横幅和下一轮提示词直接用。",
      },
    ),
  );
  weather._fields.appendChild(
    inputField(
      "所属城市",
      world.weather.city || "",
      (value) => (world.weather.city = value.trim()),
      {
        hint: "例如「武汉」。留空就让辅助模型按聊天内容推断，容易猜偏，建议填上。",
        placeholder: "例如 武汉",
      },
    ),
  );
  weather._fields.appendChild(
    inputField(
      "每隔几小时查一次",
      num(world.weather.refresh_hours, 2),
      (value) => (world.weather.refresh_hours = Math.max(0, num(value, 2))),
      {
        hint: "默认 2 小时。她主动查过天气后，这个倒计时从头算。填 0 = 不在后台查。",
        type: "number",
        min: 0,
      },
    ),
  );
  weather._fields.appendChild(
    inputField(
      "多旧就不再提",
      num(world.weather.stale_hours, 24),
      (value) => (world.weather.stale_hours = Math.max(0, num(value, 24))),
      {
        hint: "默认 24 小时；超过这个时长的天气不写进提示词，横幅仍显示并标注时间。",
        type: "number",
        min: 0,
      },
    ),
  );
  weather._fields.appendChild(
    checkboxField(
      "把结果整理成一行",
      world.weather.normalize !== false,
      (value) => (world.weather.normalize = value),
      {
        hint: "查询结果先压成「城市｜温度｜天气｜湿度｜风力｜预报」，横幅和提示词都用这一行；关闭则存原文。",
      },
    ),
  );
  form.appendChild(weather);

  /* --- 群名片 --- */
  const nickname = settingsSection(
    "群名片同步",
    "把她的状态显示在群名片上（例如「小鲸鱼 | 睡觉中」）。只有部分平台支持。",
    "不支持的平台会自动跳过；私聊不处理。",
  );
  nickname._fields.appendChild(
    checkboxField(
      "启用群名片同步",
      world.nickname_sync.enabled !== false,
      (value) => (world.nickname_sync.enabled = value),
      { hint: "关闭后插件不会改她的名片。" },
    ),
  );
  nickname._fields.appendChild(
    inputField("名片模板", world.nickname_sync.template || "{base} {status}", (value) => {
      world.nickname_sync.template = value;
    }, { hint: "{base} 是原名，{status} 是状态文案，例如「{base}（{status}）」。" }),
  );
  nickname._fields.appendChild(
    inputField("名片最大长度", num(world.nickname_sync.max_length, 30), (value) => {
      world.nickname_sync.max_length = num(value, 30);
    }, { hint: "超出会被截断，避免超过平台限制。", type: "number" }),
  );
  nickname._fields.appendChild(
    inputField("改名冷却（秒）", num(world.nickname_sync.cooldown_seconds, 60), (value) => {
      world.nickname_sync.cooldown_seconds = num(value, 60);
    }, { hint: "两次改名片之间至少隔多久，防止频繁调用平台接口。", type: "number" }),
  );
  nickname._fields.appendChild(
    inputField(
      "事件进行中显示什么",
      world.nickname_sync.event_text ?? "事件中",
      (value) => (world.nickname_sync.event_text = value),
      {
        hint: "她手上有一件没演完的事时，名片显示这截文字（默认「事件中」）；留空则不特别标注。",
      },
    ),
  );
  nickname._fields.appendChild(
    el(
      "p",
      "muted full",
      "「显示什么文案」现在写在它自己身上：动作编辑页的「执行中名片文案」、地点属性里的「在这里时名片文案」；" +
        "这里只保留开关、模板这些通用规则。",
    ),
  );
  form.appendChild(nickname);

  /* --- 内容安全 --- */
  const safety = settingsSection(
    "内容安全与隐私",
    "命中屏蔽词的消息不会进入世界（也不会进她的提示词）。",
    "用户还可以在群里用 /mw forget me 删除关于自己的记忆。",
  );
  const safetyFull = el("div", "full");
  safetyFull.appendChild(
    textareaField(
      "屏蔽词（每行一个）",
      (world.content_safety.blocked_words || []).join("\n"),
      (value) => {
        world.content_safety.blocked_words = value
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
      },
      { hint: "整条消息包含任意一个词就跳过处理。", rows: 3 },
    ),
  );
  safety._fields.appendChild(safetyFull);
  const blockFull = el("div", "full");
  blockFull.appendChild(
    textareaField(
      "会话黑名单（每行一个）",
      (world.content_safety.session_blocklist || []).join("\n"),
      (value) => {
        world.content_safety.session_blocklist = value
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
      },
      { hint: "这些会话即使在白名单里也不生效。", rows: 2 },
    ),
  );
  safety._fields.appendChild(blockFull);
  form.appendChild(safety);

  /* --- 高级：原始 JSON --- */
  const advanced = document.createElement("details");
  advanced.className = "raw-json";
  advanced.appendChild(el("summary", "", "高级：直接编辑 world.json"));
  const rawArea = document.createElement("textarea");
  rawArea.rows = 12;
  rawArea.value = JSON.stringify(world, null, 2);
  const applyButton = el("button", "small primary", "应用这段 JSON");
  applyButton.type = "button";
  applyButton.addEventListener("click", () => {
    try {
      const parsed = JSON.parse(rawArea.value);
      parsed.proactive_chat_paused = ui.config.world.proactive_chat_paused === true;
      parsed.proactive_session_whitelist = [...(ui.config.world.proactive_session_whitelist || [])];
      parsed.life_share_session_whitelist = [...(ui.config.world.life_share_session_whitelist || [])];
      ui.config.world = parsed;
      renderEverything();
      toast("已应用到编辑器，记得点右上角「保存」");
    } catch (error) {
      toast(`JSON 解析失败：${error.message}`);
    }
  });
  advanced.appendChild(rawArea);
  advanced.appendChild(applyButton);
  form.appendChild(advanced);

  consolidateProactiveSettings(form, contactSection);
  // 低频但一个都不能少的字段收进「高级设置」，页面第一眼只剩要改的东西
  collapseAdvancedFields(form);
  // 分类标签：只影响显示，不影响存下来的数据结构
  applySettingsTabs();
}

async function savePassword() {
  try {
    await apiPost("auth/password", {
      old_password: $("pwd-old").value,
      new_password: $("pwd-new").value,
    });
    toast("密码已更新");
    $("pwd-old").value = "";
    $("pwd-new").value = "";
  } catch (error) {
    toast(error.message || "修改密码失败");
  }
}

async function restoreDefault() {
  const ok = await confirmDialog({
    title: "恢复默认配置？",
    message: "地图、动作、日程、会话白名单、全局设置都会回到初始状态。记忆（state.db）不会被删除。",
    confirmText: "恢复默认",
  });
  if (!ok) return;
  try {
    await apiPost("restore-default", { scope: "all" });
    toast("已恢复默认配置");
    await loadAll();
  } catch (error) {
    toast(error.message || "恢复失败");
  }
}

/* ================================================================== */
/* 调试                                                                */
/* ================================================================== */

/** 把工具的参数定义归一成 {properties, required}（各家写法不一样，跟后端同一套规则）。 */
function normalizeToolSchema(raw) {
  if (Array.isArray(raw)) {
    const properties = {};
    const required = [];
    raw.forEach((item) => {
      if (!item || typeof item !== "object") return;
      const name = String(item.name || item.key || "").trim();
      if (!name) return;
      properties[name] = { description: String(item.description || "") };
      if (item.required) required.push(name);
    });
    return { properties, required };
  }
  if (!raw || typeof raw !== "object") return { properties: {}, required: [] };
  const reserved = ["type", "properties", "required", "title", "description", "additionalProperties", "$schema"];
  let properties = raw.properties;
  if (!properties || typeof properties !== "object") {
    const guessed = {};
    Object.keys(raw).forEach((key) => {
      if (!reserved.includes(key)) guessed[key] = raw[key];
    });
    properties = guessed;
  }
  const required = Array.isArray(raw.required) ? raw.required.map(String) : [];
  Object.keys(properties).forEach((key) => {
    const spec = properties[key];
    if (spec && typeof spec === "object" && spec.required === true && !required.includes(key)) {
      required.push(key);
    }
  });
  return { properties, required };
}

/** 工具参数里到底声明了哪些必填：空的话要显眼地写出来。 */
function toolRequiredSummary(tool) {
  const schema = normalizeToolSchema(tool.parameters);
  const names = Object.keys(schema.properties || {});
  if (!names.length) return "必填：无（工具没声明任何参数）";
  if (!schema.required.length) {
    return `必填：未声明（工具声明了 ${names.join("、")}，但都没标必填——插件会自动尝试补全，缺了会带报错重试一次）`;
  }
  return `必填：${schema.required.join("、")}`;
}

/* ================================================================== */
/* 预设：成套的世界配置                                                */
/* ================================================================== */

async function loadPresets() {
  const list = $("preset-list");
  if (!list) return;
  list.innerHTML = "";
  try {
    const data = await apiGet("presets");
    ui.presets = data.presets || [];
    ui.activePreset = data.active || "";
    renderPresetList();
  } catch (error) {
    list.appendChild(el("p", "muted", error.message || "读取预设失败"));
  }
}

function renderPresetList() {
  const list = $("preset-list");
  list.innerHTML = "";
  if (!(ui.presets || []).length) {
    const create = el("button", "ghost small", "把当前配置存成预设");
    create.type = "button";
    create.addEventListener("click", () => {
      if ($("preset-save")) $("preset-save").click();
    });
    list.appendChild(
      emptyState(
        "📦",
        "还没有预设。改好当前配置之后存一份，以后就能一键切回来。",
        [create],
      ),
    );
    return;
  }
  ui.presets.forEach((preset) => {
    const item = el("div", "list-item");
    const info = el("div", "grow");
    const head = el("div");
    head.appendChild(el("strong", "", preset.name || preset.id));
    if (preset.id === ui.activePreset) head.appendChild(el("span", "badge", "当前"));
    info.appendChild(head);
    info.appendChild(
      el(
        "div",
        "meta",
        `${preset.id}｜${preset.nodes} 地点 / ${preset.actions} 动作 / ${preset.schedules} 日程 / ${preset.sessions} 会话` +
          (preset.updated_at ? `｜${preset.updated_at}` : ""),
      ),
    );
    if (preset.note) info.appendChild(el("div", "meta", preset.note));
    item.appendChild(info);

    const actions = el("div", "row-item");
    const apply = el("button", "small primary", "应用");
    apply.type = "button";
    apply.title = "切换到这个预设（会清空所有会话的状态，记忆和日志保留）";
    apply.addEventListener("click", () => applyPreset(preset));
    actions.appendChild(apply);

    const rename = el("button", "small", "重命名");
    rename.type = "button";
    rename.addEventListener("click", () => renamePreset(preset));
    actions.appendChild(rename);

    const json = el("button", "small ghost", "JSON");
    json.type = "button";
    json.title = "看 / 改 / 复制这个预设的 JSON（方便导入导出）";
    json.addEventListener("click", () => editPresetJson(preset));
    actions.appendChild(json);

    const remove = el("button", "small danger", "删除");
    remove.type = "button";
    remove.addEventListener("click", () => deletePreset(preset));
    actions.appendChild(remove);
    item.appendChild(actions);
    list.appendChild(item);
  });
}

async function saveCurrentAsPreset() {
  openFormDialog({
    title: "把当前配置存成预设",
    hint: "会把当前的地图 / 动作 / 日程 / 会话白名单打包成一个预设文件。",
    fields: [
      { key: "id", label: "预设 id", value: `preset_${Date.now().toString(36).slice(-4)}`, hint: "文件名，用英文/数字" },
      { key: "name", label: "名字", value: "", hint: "给自己看的名字，例如「家里蹲版」" },
      { key: "note", label: "说明", value: "", hint: "可选" },
    ],
    confirmText: "保存",
    onSubmit: async (values) => {
      try {
        const result = await apiPost("presets/save", values);
        toast(`已保存预设 ${result.id}`);
        await loadPresets();
      } catch (error) {
        toast(error.message || "保存失败");
        return false;
      }
    },
  });
}

/** 用内置默认世界新建一份预设：不覆盖当前配置，应用以后才切过去。 */
async function newDefaultPreset() {
  openFormDialog({
    title: "新建默认预设",
    hint: "把内置的默认世界存成一份新预设；当前配置不动，去列表点「应用」才切过去。",
    fields: [
      {
        key: "id",
        label: "预设 id",
        value: `default_${Date.now().toString(36).slice(-4)}`,
        hint: "文件名，用英文/数字",
      },
      { key: "name", label: "名字", value: "默认世界", hint: "给自己看的名字" },
      { key: "note", label: "说明", value: "", hint: "可选" },
    ],
    confirmText: "新建",
    onSubmit: async (values) => {
      try {
        const result = await apiPost("presets/new-default", values);
        toast(`已新建预设 ${result.id}`);
        await loadPresets();
      } catch (error) {
        toast(error.message || "新建失败");
        return false;
      }
    },
  });
}

async function applyPreset(preset) {
  // 分块应用：想换哪一块就勾哪一块。会话白名单与会话组默认不勾——
  // 切预设本来是想换世界，把会话一起换掉等于顺手清空了她聊天的地方。
  openFormDialog({
    title: `应用预设「${preset.name || preset.id}」`,
    hint: "当前配置会先自动备份一份。只勾中的部分会被替换，其它保持你现在这套。",
    fields: [
      {
        key: "blocks",
        label: "要替换的部分",
        type: "checkboxes",
        value: ["map", "actions", "settings", "persona", "schedules"],
        options: [
          { value: "map", label: "地图（区域 / 地点 / 连线）" },
          { value: "actions", label: "动作（含动作设置与生图动作）" },
          { value: "settings", label: "世界设置（作息 / 情绪 / 画像 / 事件…）" },
          { value: "persona", label: `${pronoun()}（人设）` },
          { value: "schedules", label: "日程" },
          { value: "sessions", label: "会话白名单与会话组（会把现在的换掉）" },
        ],
        hint: "「会话」默认不勾：勾了会连着把会话组一起换掉。",
      },
      {
        key: "clear_state",
        label: "同时清空所有会话状态（位置 / 数值 / 计划 / 群聊留档）",
        type: "checkbox",
        value: false,
        hint: "不勾就是保留原会话的上下文，只按上面勾的部分替换配置。",
      },
    ],
    confirmText: "应用",
    onSubmit: async (values) => {
      const blocks = Array.isArray(values.blocks) ? values.blocks : [];
      if (!blocks.length) {
        toast("至少勾一块要替换的内容");
        return false;
      }
      try {
        const result = await apiPost("presets/apply", {
          id: preset.id,
          blocks,
          clear_state: Boolean(values.clear_state),
        });
        const bits = [`已应用 ${(result.blocks || []).length} 块`];
        if (result.cleared_sessions) bits.push(`清空状态 ${result.cleared_sessions} 个会话`);
        if ((result.repairs || []).length) bits.push(`修状态：${result.repairs.join("；")}`);
        if ((result.warnings || []).length) bits.push(`提醒：${result.warnings.join("；")}`);
        toast(bits.join("；"));
        await loadAll();
        await loadPresets();
      } catch (error) {
        toast(error.message || "应用失败");
        return false;
      }
    },
  });
}

function renamePreset(preset) {
  openFormDialog({
    title: "重命名预设",
    fields: [
      { key: "name", label: "名字", value: preset.name || preset.id },
      { key: "note", label: "说明", value: preset.note || "" },
    ],
    confirmText: "保存",
    onSubmit: async (values) => {
      try {
        await apiPost("presets/rename", { id: preset.id, ...values });
        await loadPresets();
      } catch (error) {
        toast(error.message || "重命名失败");
        return false;
      }
    },
  });
}

async function deletePreset(preset) {
  const ok = await confirmDialog({
    title: `删除预设「${preset.name || preset.id}」？`,
    message: "只删除这个预设文件，当前正在用的配置不动。",
    confirmText: "删除",
  });
  if (!ok) return;
  try {
    await apiPost("presets/delete", { id: preset.id });
    toast("已删除");
    await loadPresets();
  } catch (error) {
    toast(error.message || "删除失败");
  }
}

/** 预设 JSON 的分区：整段 / 只看地图 / 只看动作…… */
const PRESET_SECTIONS = [
  { value: "all", label: "整段（完整文件）" },
  { value: "map", label: "只看地图（区域 / 地点 / 连线）" },
  { value: "actions", label: "只看动作" },
  { value: "settings", label: "只看世界设置（作息 / 情绪 / 画像 / 事件…）" },
  { value: "schedules", label: "只看日程" },
  { value: "sessions", label: "只看会话白名单" },
];

const PRESET_MAP_KEYS = ["zones", "zone_edges", "nodes", "edges"];
const PRESET_WORLD_SKIP = [...PRESET_MAP_KEYS, "actions"];

/** 按分区切出要显示的那一段。 */
function presetSectionValue(full, section) {
  const world = (full && full.world) || {};
  switch (section) {
    case "map": {
      const out = {};
      PRESET_MAP_KEYS.forEach((key) => {
        out[key] = world[key] ?? [];
      });
      return out;
    }
    case "actions":
      return { actions: world.actions ?? [] };
    case "settings": {
      const out = {};
      Object.keys(world).forEach((key) => {
        if (!PRESET_WORLD_SKIP.includes(key)) out[key] = world[key];
      });
      return out;
    }
    case "schedules":
      return full.schedules ?? {};
    case "sessions":
      return full.sessions ?? {};
    default:
      return full;
  }
}

/** 把某一分区改过的内容并回整份预设。 */
function mergePresetSection(full, section, patch) {
  const merged = JSON.parse(JSON.stringify(full || {}));
  merged.world = merged.world || {};
  if (section === "map" || section === "actions" || section === "settings") {
    Object.keys(patch || {}).forEach((key) => {
      merged.world[key] = patch[key];
    });
    return merged;
  }
  if (section === "schedules") {
    merged.schedules = patch;
    return merged;
  }
  if (section === "sessions") {
    merged.sessions = patch;
    return merged;
  }
  return patch;
}

async function editPresetJson(preset) {
  let full = {};
  try {
    const data = await apiGet("presets/json", { id: preset.id });
    full = data.preset || {};
  } catch (error) {
    toast(error.message || "读取失败");
    return;
  }
  const jsonField = {
    key: "json",
    label: "预设（JSON）",
    type: "textarea",
    value: JSON.stringify(full, null, 2),
    rows: 22,
  };
  openFormDialog({
    title: `预设 JSON：${preset.name || preset.id}`,
    hint:
      "整段可改；也能只挑一个分区看/改，保存时只并回这一段。复制走就是导出，贴进来就是导入。",
    wide: true,
    fields: [
      {
        key: "section",
        label: "查看范围",
        type: "select",
        value: "all",
        options: PRESET_SECTIONS,
        hint: "换一个分区就只显示那一段，改它也只改这一段",
        onChange: ({ control, body }) => {
          const textarea = body.querySelector('[data-dialog-key="json"]');
          if (!textarea) return;
          // 先把当前编辑框里的改动收回 full，再切分区，免得切一下丢改动
          const previous = control.dataset.prevSection || "all";
          try {
            const edited = JSON.parse(textarea.value || "{}");
            full = mergePresetSection(full, previous, edited);
          } catch (error) {
            // 有语法错误就先不收回，切过去看别的，用户回来还能接着改
          }
          const section = control.value || "all";
          control.dataset.prevSection = section;
          textarea.value = JSON.stringify(presetSectionValue(full, section), null, 2);
        },
      },
      jsonField,
    ],
    confirmText: "保存",
    onSubmit: async (values) => {
      const section = String(values.section || "all");
      let patch;
      try {
        patch = JSON.parse(values.json || "{}");
      } catch (error) {
        toast(`JSON 格式不对：${error.message}`);
        return false;
      }
      const payload = section === "all" ? patch : mergePresetSection(full, section, patch);
      try {
        const result = await apiPost("presets/json", {
          id: preset.id,
          payload,
        });
        toast(
          (result.warnings || []).length
            ? `已保存，提醒：${result.warnings.join("；")}`
            : "已保存",
        );
        await loadPresets();
      } catch (error) {
        toast(error.message || "保存失败");
        return false;
      }
    },
  });
}

function importPreset() {
  openFormDialog({
    title: "粘贴 JSON 导入预设",
    hint: "把别人分享的预设 JSON 整段贴进来。id 重复时会被覆盖。",
    wide: true,
    fields: [
      { key: "id", label: "存成什么 id", value: `imported_${Date.now().toString(36).slice(-4)}` },
      { key: "json", label: "预设（JSON）", type: "textarea", value: "", rows: 18 },
    ],
    confirmText: "导入",
    onSubmit: async (values) => {
      try {
        const result = await apiPost("presets/json", {
          id: values.id,
          json: values.json,
        });
        toast(
          (result.warnings || []).length
            ? `已导入，提醒：${result.warnings.join("；")}`
            : "已导入",
        );
        await loadPresets();
      } catch (error) {
        toast(error.message || "导入失败");
        return false;
      }
    },
  });
}

async function loadTools(loaded = null) {
  const list = $("tools-list");
  list.innerHTML = "";
  try {
    const data = loaded || await apiGet("tools");
    (data.tools || []).forEach((tool) => {
      const item = el("div", "list-item");
      const info = el("div");
      info.appendChild(el("div", "", tool.name));
      info.appendChild(el("div", "meta", tool.description || ""));
      info.appendChild(el("div", "meta", `参数：${tool.param_text || "（无）"}`));
      // 工具声明的必填和实现要的经常不一致（schema 写可选、代码里必填），
      // 这里把原始 required 摆出来，排查「为什么没传参数」时一眼能看到
      info.appendChild(el("div", "meta", toolRequiredSummary(tool)));
      item.appendChild(info);
      list.appendChild(item);
    });
    if (!(data.tools || []).length) {
      list.appendChild(el("p", "muted", "AstrBot 还没有注册任何工具。"));
    }
  } catch (error) {
    list.appendChild(el("p", "muted", error.message || "加载失败"));
  }
}

/* ==================== 设置向导 ====================
 *
 * 第一次打开编辑器时自动走一遍：把"必须先配的"和"最影响手感的一批"集中问一遍，
 * 省得新用户面对 20 多个小节不知道从哪下手。之后可以在全局设置里随时重开。
 */

/** Refresh registered sessions without discarding edits made in this editor. */
function wizardMergeSessions(remote) {
  const draft = ui.config.sessions || {};
  let baseline = {};
  try { baseline = JSON.parse(ui.configSnapshot || "[]")[2] || {}; } catch (_) { /* No loaded baseline. */ }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const mergeRows = (key, id) => {
    const old = new Map((baseline[key] || []).map(row => [row[id], row]));
    const local = new Map((draft[key] || []).map(row => [row[id], row]));
    const fresh = new Map((remote[key] || []).map(row => [row[id], {...row}]));
    for (const [sid, row] of old) {
      if (!local.has(sid)) fresh.delete(sid);
      else if (!same(row, local.get(sid))) {
        const changed = local.get(sid);
        const merged = fresh.get(sid) || {...row};
        for (const field of new Set([...Object.keys(row), ...Object.keys(changed)])) {
          if (same(row[field], changed[field])) continue;
          if (Object.hasOwn(changed, field)) merged[field] = changed[field];
          else delete merged[field];
        }
        fresh.set(sid, merged);
      }
    }
    for (const [sid, row] of local) if (!old.has(sid)) fresh.set(sid, row);
    return [...fresh.values()];
  };
  return {...remote, sessions: mergeRows("sessions", "session_id"), groups: mergeRows("groups", "id")};
}

/**
 * 第一步：她在哪儿生活。
 *
 * **不要**在这里回调 ``render`` 去重画整步：render 会再调一次这个 build，
 * 两边互相递归，直接把弹窗顶成空白（栈溢出）。
 * 「重新获取」之后只要重画列表本身（下面的 ``draw``），这一步就够了。
 */
function wizardSessionStep(body) {
  const listBox = el("div", "wizard-list");
  const draw = () => {
    listBox.innerHTML = "";
    if (!ui.sessions.length) {
      listBox.appendChild(
        el(
          "p",
          "muted",
          "还没有会话。去群里（或私聊）对她说一句「/mw session add」，" +
            "她收到之后点下面的「重新获取」就会出现在这里。",
        ),
      );
    }
    ui.sessions.forEach((item) => {
      const row = el("label", "picker-row");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = item.enabled !== false;
      box.addEventListener("change", () => {
        item.enabled = box.checked;
        markDirty();
      });
      row.appendChild(box);
      box.setAttribute("aria-label", `启用会话：${item.note || item.session_id}`);
      row.appendChild(
        el("span", "", `${item.session_id}${item.note ? `（${item.note}）` : ""}`),
      );
      listBox.appendChild(row);
    });
  };
  draw();
  body.appendChild(listBox);

  const groupNote = el("p", "muted");
  function drawGroups() {
    const groups = (ui.config.sessions.groups || []).map(group => {
      const members = (group.sessions || []).length;
      return members ? `${group.name || group.id}（${members} 个会话）` : "";
    }).filter(Boolean);
    groupNote.textContent = groups.length
        ? `勾上的才算「她在这儿生活」。会话组（${groups.join("、")}）在「会话」页里管，` +
            "组里的会话共享状态和记忆。"
        : "勾上的才算「她在这儿生活」；想让几个会话共享状态和记忆，去「会话」页建一个会话组。";
  }
  drawGroups();
  body.appendChild(groupNote);

  const row = el("div", "row");
  const again = el("button", "small primary", "重新获取");
  again.type = "button";
  again.title = "让 bot 加完会话之后点这里，把最新的白名单拉回来";
  again.addEventListener("click", async () => {
    const restore = busyButton(again, "获取中…");
    try {
      const data = await apiGet("config");
      if (!again.isConnected) return;
      ui.config.sessions = wizardMergeSessions(data.sessions || {sessions: [], groups: []});
      const sessions = ui.config.sessions.sessions;
      ui.sessions = sessions;
      ui.groups = ui.config.sessions.groups;
      if (typeof renderSessionSelects === "function") renderSessionSelects();
      draw();
      drawGroups();
      permissions.replaceChildren();
      renderProactiveAccess(permissions);
      toast(sessions.length ? `拿到 ${sessions.length} 个会话` : "还是空的");
    } catch (error) {
      if (again.isConnected) toast(error.message || "获取失败");
    } finally {
      restore();
    }
  });
  row.appendChild(again);
  body.appendChild(row);
  const access = el("details", "wizard-options");
  access.append(el("summary", "", "主动发言与生活分享权限"));
  access.append(el("p", "muted", "会话启用后可以正常回答。主动接话、找人和分享生活，还要单独授权；这里的「应用全局白名单」与总开关立即生效。"));
  const permissions = el("div");
  renderProactiveAccess(permissions);
  access.append(permissions);
  body.append(access);
}

function wizardPersonaStep(body) {
  const world = ui.config.world;
  const scope = ui.scope;
  world.persona = world.persona || { mode: "astrbot", text: "" };
  body.appendChild(
    inputField("她的名字（Bot 名称）", world.bot_name || "", (value) => {
      world.bot_name = value;
      markDirty();
    }, { hint: "互动动作里的「{bot}」会换成它。留空就先用群名片原名。", placeholder: "例如：爱丽丝" }),
  );
  body.appendChild(
    pillsField("性别（决定文案里的称呼）", world.gender || "female", GENDERS, (value) => {
      world.gender = value;
      markDirty();
      applyPronoun($("app"));
    }),
  );
  body.appendChild(
    selectField("人设从哪来", world.persona.mode || "astrbot", [
      { key: "astrbot", label: "跟随 AstrBot 当前会话的人格（推荐）" },
      { key: "plugin", label: "使用本配置范围内的角色卡" },
      { key: "append", label: "AstrBot 那份 + 下面这一份（接在后面）" },
    ], (value) => {
      world.persona.mode = value;
      markDirty();
    }, { hint: "跟随 AstrBot 可保留宿主人格；插件角色卡用于继承本配置的会话。" }),
  );
  const area = document.createElement("textarea");
  area.rows = 8;
  area.value = world.persona.text || "";
  area.placeholder = "她是谁、怎么说话、在意什么…留空会回落到 AstrBot 那份，不会把人格弄没";
  area.addEventListener("change", () => {
    world.persona.text = area.value;
    markDirty();
  });
  const wrap = el("div", "field");
  wrap.appendChild(fieldHead("角色卡（她是谁）"));
  wrap.appendChild(area);
  wrap.appendChild(el("p", "muted", `导入与生成人设使用当前会话：${$("status-session")?.value || "尚未选择"}。导入只复制为草稿，完成保存后生效。`));
  const modeSelect = body.querySelector("select");
  const importRow = el("div", "row");
  const importButton = el("button", "small ghost", "从 AstrBot 导入当前人设");
  importButton.type = "button";
  importButton.addEventListener("click", async () => {
    const session = $("status-session")?.value || "";
    if (!session) { toast("先选择一个会话，再导入这份人设"); return; }
    const previous = area.value, mode = world.persona.mode;
    const current = () => importButton.isConnected && ui.config.world === world && ui.scope === scope &&
      $("status-session")?.value === session && area.value === previous && world.persona.mode === mode;
    const restore = busyButton(importButton, "读取中…");
    try {
      const data = await apiGet("persona-source", { session });
      if (!current()) return;
      const text = String(data.text || "");
      if (!text.trim()) {
        toast("AstrBot 这个会话没读到人格，先去 AstrBot 里给它选一份");
        return;
      }
      world.persona.text = text;
      world.persona.mode = "plugin";
      if (modeSelect) modeSelect.value = "plugin";
      area.value = text;
      markDirty();
      toast(`导入了 ${data.chars || text.length} 字`);
    } catch (error) {
      if (current()) toast(error.message || "读取失败");
    } finally {
      restore();
    }
  });
  importRow.appendChild(importButton);
  wrap.appendChild(importRow);
  body.appendChild(wrap);
}

function wizardProviderStep(body) {
  const slots = ui.config.providers || {};
  const rows = [
    ["说话模型", "speech", "正常回复、主动接话与对外表达"],
    ["生活规划模型", "llm", "安静生活中的决策、计划与简短心里话"],
    ["工具整理模型（可选）", "helper", "整理工具结果与文字资料"],
    ["轻量判断模型（可选）", "judge", "挑选、打分与工具参数补全"],
    ["图片转述模型（可选）", "vision", "额外把图片转成文字"],
    ["世界内容生成模型（可选）", "creator", "生成世界草稿、日历与日记"],
    ["事件结算模型（可选）", "event", "整理已发生事件的结果"],
    ["记忆整理模型（可选）", "consolidate", "分别归纳生活经历与人物资料"],
  ];
  const box = el("div", "wizard-list");
  rows.forEach(([label, key, note]) => {
    const row = el("div", "picker-row");
    row.appendChild(el("span", "", label));
    row.appendChild(el("span", "muted", note));
    row.appendChild(el("span", "wizard-provider", String(slots[key] || "（没读到）")));
    box.appendChild(row);
  });
  body.appendChild(box);
  body.appendChild(
    el(
      "p",
      "muted",
      "在 AstrBot → 插件 → 小世界中选择模型。每个文本槽位独立生效：配置了就用指定模型，留空就跟随 AstrBot 当前会话默认模型，不继承其他槽位。后面的可选项只在需要单独分工时填写。图片转述留空时保留 AstrBot 原生图片处理。",
    ),
  );
  body.appendChild(
    el(
      "p",
      "muted",
      "例如：说话模型留空、生活规划选择另一个模型，回复与主动接话就跟随 AstrBot，只有生活规划改用指定模型。要让工具、生成或整理也使用另一个模型，请分别选择。",
    ),
  );
  body.appendChild(el("p", "muted", "嵌入模型在「记忆与画像」这一步选择，用于按意思查找记忆；它与聊天模型分开配置。"));
}

function wizardLifeStep(body) {
  const world = ui.config.world;
  world.sleep ||= {};
  world.limits ||= {};
  ui.config.schedules.auto ||= {};
  body.appendChild(selectField("作息模式", world.sleep.mode || "autonomous", [
    {key: "autonomous", label: "自主作息（推荐）"},
    {key: "fixed", label: "固定作息"},
    {key: "activity", label: "无需睡眠，通过活动恢复"},
  ], value => { world.sleep.mode = value; markDirty(); }));
  body.appendChild(inputField("生活与作息偏好", world.sleep.rhythm_prompt || "",
    value => { world.sleep.rhythm_prompt = value; markDirty(); },
    {hint: "例如喜欢晚起、夜间安静阅读；无需睡眠的角色请配置合适的恢复动作。"}));
  body.appendChild(checkboxField("自动安排每天的生活", ui.config.schedules.auto.enabled !== false,
    value => { ui.config.schedules.auto.enabled = value; markDirty(); },
    {hint: "按角色与现有地图安排日程；关闭后保留已有日程，可在生活页手动编辑。"}));
  body.appendChild(checkboxField("自动推进自己的打算", world.limits.life_matter_enabled !== false,
    value => { world.limits.life_matter_enabled = value; markDirty(); },
    {hint: "持续推进个人项目与约定；有无主动发言权限都可以安静生活。"}));
  body.appendChild(el("p", "muted", "无需睡眠的角色还需在「生活与作息」中选择可用的充电、冥想等恢复动作。地图、动作与具体日程可在完成后继续调整。"));
  const knobs = el("details", "wizard-options");
  knobs.append(el("summary", "", "调整说话频率、情绪与生活手感（可选）"), knobEditor(world));
  body.append(knobs);
}

function wizardMemoryStep(body) {
  const world = ui.config.world;
  world.profile = world.profile || {};
  world.context = world.context || {};
  world.memory ||= {};
  body.appendChild(el("p", "muted", "小世界保存自己的生活经历与人物资料；Anamnesis 等聊天记忆插件可继续负责聊天往事。回忆按地点、人物和当前话题挑选，字符预算控制自动带入的长度。"));
  body.appendChild(
    checkboxField("记住每个人（通讯录）", world.profile.enabled !== false, (value) => {
      world.profile.enabled = value;
      markDirty();
    }, { hint: "关掉就完全不记画像、也不往提示词里带。" }),
  );
  body.appendChild(
    checkboxField("睡觉时整理人物资料", world.profile.consolidate_enabled !== false, (value) => {
      world.profile.consolidate_enabled = value;
      markDirty();
    }, { hint: "从可见原话整理事实、关系与人物速写；生活整理在回忆设置中单独开关。" }),
  );
  body.appendChild(checkboxField("休息时整理自己的生活经历", world.memory.sleep_review !== false,
    value => { world.memory.sleep_review = value; markDirty(); }));
  body.appendChild(selectField("何时回想生活", world.memory.automatic_recall || "auto", [
    {key: "auto", label: "根据地点与话题自动回想（推荐）"},
    {key: "manual", label: "只在主动查询时回想"},
  ], value => { world.memory.automatic_recall = value; markDirty(); }));
  body.appendChild(inputField("自动回忆字符预算", num(world.memory.recall_max_chars, 1200),
    value => { world.memory.recall_max_chars = Math.max(0, Math.min(12000, Math.round(num(value, 1200)))); markDirty(); },
    {type: "number", min: 0, max: 12000, hint: "0 关闭自动生活回忆注入；人物资料和当前生活状态有各自的按需规则。"}));
  memorySearchFields({container: body, memory: world.memory, providers: ui.config.embedding_providers,
    defaultProvider: ui.config.embedding_default, el, onChange: markDirty});
  body.appendChild(el("p", "muted", "嵌入模型不可用时回落到关键词；默认不启用额外的模型重排。人物资料、生活回忆与串门经历按需检索，共用嵌入配置。"));
}

function wizardGenerateStep(body) {
  const world = ui.config.world;
  const scope = ui.scope;
  body.appendChild(
    el(
      "p",
      "muted",
      "这两样都要调一次模型生成，跳过也完全能用——想让她更像她的时候再回来做。",
    ),
  );
  // ① 简易人设：事件、整理等辅助任务使用的摘要
  const briefArea = document.createElement("textarea");
  briefArea.rows = 4;
  briefArea.placeholder = "还没有生成，点下面的按钮从主人设生成一段";
  briefArea.value =
    ($("persona-brief-text") && $("persona-brief-text").value) || "";
  let edit = 0;
  briefArea.addEventListener("input", () => { edit++; });
  const current = (session, version, draft) => briefArea.isConnected && ui.config.world === world &&
    ui.scope === scope && $("status-session")?.value === session && edit === version &&
    personaBriefDraftCurrent(world, draft);
  const briefWrap = el("div", "field");
  briefWrap.appendChild(fieldHead("简易人设（辅助任务）"));
  briefWrap.appendChild(briefArea);
  const briefExtra = generationExtraField(briefWrap);
  const briefRow = el("div", "row");
  const briefButton = el("button", "small primary", "从主人设生成");
  briefButton.type = "button";
  briefButton.addEventListener("click", async () => {
    const session = $("status-session")?.value || "";
    if (!session) {
      toast("先去第一步加一个会话，她才知道用哪份人设");
      return;
    }
    const version = edit, mirror = $("persona-brief-text"), previous = mirror?.value, draft = personaBriefDraft(world);
    const restore = busyButton(briefButton, "生成中…");
    briefSave.disabled = true;
    try {
      // 带上编辑器里这份角色卡（可能是刚在向导上一步写的、还没保存）：
      // 不带的话后端读的是配置里那份旧的，生成的摘要跟眼前的人设对不上
      const data = await apiPost("persona-brief", {
        session,
        generate: true,
        extra_prompt: briefExtra.value,
        ...draft,
      });
      if (!current(session, version, draft)) return;
      const state = (data && data.persona_brief) || {};
      briefArea.value = state.brief || state.latest?.brief || "";
      if (mirror?.isConnected && mirror.value === previous) mirror.value = briefArea.value;
      toast(personaBriefSavedMessage(data, true));
    } catch (error) {
      if (current(session, version, draft)) toast(`生成失败：${error.message || error}`);
    } finally {
      restore();
      briefSave.disabled = false;
    }
  });
  const briefSave = el("button", "small ghost", "保存到这个人格");
  briefSave.type = "button";
  briefSave.title = "按人格缓存：换人格之后要重新生成一次";
  briefSave.addEventListener("click", async () => {
    const session = $("status-session")?.value || "";
    if (!session) return;
    const version = edit, mirror = $("persona-brief-text"), previous = mirror?.value, draft = personaBriefDraft(world);
    const restore = busyButton(briefSave, "保存中…");
    briefButton.disabled = true;
    try {
      const data = await apiPost("persona-brief", { session, brief: briefArea.value, ...draft });
      if (!current(session, version, draft)) return;
      if (mirror?.isConnected && mirror.value === previous) mirror.value = briefArea.value;
      toast(personaBriefSavedMessage(data));
    } catch (error) {
      if (current(session, version, draft)) toast(error.message || "保存失败");
    } finally {
      restore(); briefButton.disabled = false;
    }
  });
  briefRow.appendChild(briefButton);
  briefRow.appendChild(briefSave);
  briefWrap.appendChild(briefRow);
  body.appendChild(briefWrap);

  // ② 声音样例：让她学着"自己说过的话"说话
  const sampleWrap = el("div", "field");
  sampleWrap.appendChild(fieldHead("声音样例（口吻样本）"));
  sampleWrap.appendChild(
    el(
      "p",
      "muted",
      "按场景让她说几句，生成的结果先进候选池；之后在「她 / 他 / ta」那一页挑中的才会进提示词。",
    ),
  );
  const sampleRow = el("div", "row");
  const sampleButton = el("button", "small primary", "生成候选…");
  sampleButton.type = "button";
  sampleButton.addEventListener("click", () => {
    if (typeof ui.generateVoiceSamples === "function") ui.generateVoiceSamples();
  });
  sampleRow.appendChild(sampleButton);
  sampleWrap.appendChild(sampleRow);
  body.appendChild(sampleWrap);
}

function wizardReviewStep(body) {
  const world = ui.config.world;
  const enabled = ui.sessions.filter(item => item.enabled !== false);
  const name = item => item.note || item.group_name || item.session_id;
  const allowed = new Set(world.proactive_session_whitelist || []);
  const share = new Set(world.life_share_session_whitelist || []);
  const memory = world.memory || {};
  const embedding = memory.semantic_enabled === false ? "已关闭，使用关键词检索"
    : memory.semantic_source === "custom" ? (memory.semantic_endpoint && memory.semantic_model
      ? `自定义接口 · ${memory.semantic_model}` : "自定义接口尚未填完整，将回落到关键词")
    : memory.semantic_provider_id || ui.config.embedding_default || "尚未指定，将回落到关键词";
  const rows = [
    ["启用会话", enabled.map(name).join("、") || "尚未启用任何会话"],
    ["人物来源", {astrbot: "跟随 AstrBot 当前会话", plugin: "本配置的角色卡", append: "AstrBot 人格 + 补充角色卡"}[world.persona?.mode || "astrbot"]],
    ["生活作息", {autonomous: "自主决定休息", fixed: "固定作息", activity: "活动恢复，无需睡眠"}[world.sleep?.mode || "autonomous"]],
    ["每日生活", ui.config.schedules.auto?.enabled === false ? "不自动安排新日程" : "自动安排日程"],
    ["主动发言", world.proactive_chat_paused ? "全局已暂停" : enabled.filter(item => allowed.has(item.session_id)).map(name).join("、") || "未授权会话，只回应正常对话"],
    ["生活分享", enabled.filter(item => allowed.has(item.session_id) && share.has(item.session_id)).map(name).join("、") || "未授权会话，被问起仍可回答"],
    ["生活回忆", memory.automatic_recall === "manual" || Number(memory.recall_max_chars) === 0
      ? "只在主动查询时回想" : `按需回想，最多 ${memory.recall_max_chars ?? 1200} 字符`],
    ["嵌入模型", embedding],
  ];
  const list = el("dl", "wizard-review");
  for (const [label, value] of rows) list.append(el("dt", "muted", label), el("dd", "", value));
  body.append(list);
  if (!enabled.length) body.append(el("p", "hint-line", "尚无启用会话：可以保存当前配置，之后添加会话并启用。"));
  body.append(el("p", "muted", "串门需要在「友邻与串门」中启用并配对世界；已配对的配置会保留。相处时仍可自然回复收到的消息，具体经历按需带入。"));
  body.append(el("p", "muted", "点击「完成并保存」后配置生效。摘要与口吻候选仅在前一步点击生成按钮时调用模型；生成的候选仍需挑选采用。"));
}

function openWizard() {
  if (!ui.config?.world || ui.scope || document.querySelector(".wizard-backdrop")) return;
  const steps = [
    {
      title: "她在哪儿生活",
      hint: "先告诉插件：她该在哪些群 / 私聊里出现。没选会话，后面配了也不会生效。",
      build: (body) => wizardSessionStep(body),
    },
    {
      title: "她是谁",
      hint: "名字、性别、角色卡。都可以先跳过——留空会沿用 AstrBot 那份人格。",
      build: (body) => wizardPersonaStep(body),
    },
    {
      title: "模型配了吗",
      hint: "这一步不改配置，只是让你看清插件现在用的是哪些模型。",
      build: (body) => wizardProviderStep(body),
    },
    {
      title: "她怎样过自己的生活",
      hint: "选择作息与日常安排，现有值会保留；想微调表达和情绪，可以展开手感滑块。",
      build: (body) => wizardLifeStep(body),
    },
    {
      title: "记忆与画像",
      hint: "人物资料、生活经历与按需回忆分开设置，嵌入模型可复用 AstrBot。",
      build: (body) => wizardMemoryStep(body),
    },
    {
      title: "让她说话像自己（可跳过）",
      hint: "这两样要调模型生成，跳过也完全能用。",
      build: (body) => wizardGenerateStep(body),
    },
    {
      title: "核对并开始生活",
      hint: "核对启用会话、发言权限与回忆方式，再保存这次配置。",
      build: (body) => wizardReviewStep(body),
    },
  ];
  let index = 0;

  const backdrop = el("div", "wizard-backdrop");
  const card = el("div", "wizard-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "小世界设置向导");
  const head = el("div", "wizard-head");
  const title = el("div", "wizard-title", "");
  title.tabIndex = -1;
  const stepNote = el("div", "muted wizard-step", "");
  head.appendChild(title);
  head.appendChild(stepNote);
  card.appendChild(head);
  const hintBox = el("p", "muted wizard-hint", "");
  card.appendChild(hintBox);
  // 走完就藏起来了：留一句在哪儿能再打开，省得用户调过一次之后找不着
  card.appendChild(
    el(
      "p",
      "muted wizard-step",
      "以后想再走一遍：全局设置 → 基础 → 最上面的「重新运行设置向导…」",
    ),
  );
  const body = el("div", "wizard-body");
  card.appendChild(body);
  const foot = el("div", "wizard-foot");
  const back = el("button", "small ghost", "上一步");
  back.type = "button";
  const skip = el("button", "small ghost", "沿用当前设置");
  skip.type = "button";
  const next = el("button", "small primary", "下一步");
  next.type = "button";
  const done = el("button", "small ghost", "暂时关闭");
  done.type = "button";
  foot.appendChild(done);
  foot.appendChild(skip);
  foot.appendChild(back);
  foot.appendChild(next);
  card.appendChild(foot);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);

  function close() {
    backdrop.remove();
    renderEverything();
  }

  function render() {
    const step = steps[index];
    title.textContent = step.title;
    stepNote.textContent = `第 ${index + 1} / ${steps.length} 步`;
    hintBox.textContent = step.hint || "";
    body.innerHTML = "";
    step.build(body, render);
    back.disabled = index === 0;
    skip.style.display = index === steps.length - 1 ? "none" : "";
    next.textContent = index === steps.length - 1 ? "完成并保存" : "下一步";
    title.focus();
  }

  async function finish() {
    if (next.disabled) return;
    const restore = busyButton(next, "保存中…");
    back.disabled = skip.disabled = done.disabled = true;
    body.inert = true;
    try {
      if (!await saveAll()) return;
      // Mark completion only after every configuration file was saved.
      if (ui.config.world.wizard_done !== true) {
        await apiPost("config/world", {world: {...ui.config.world, wizard_done: true}});
        ui.config.world.wizard_done = true;
        if (ui.config.global_config) ui.config.global_config.world.wizard_done = true;
        ui.configSnapshot = configFingerprint();
      }
      close();
      toast("已保存，可以开始用了");
    } catch (error) {
      toast(`保存失败：${error.message || error}，配置保留，可再次点「完成并保存」`);
    } finally {
      restore();
      back.disabled = index === 0;
      skip.disabled = done.disabled = false;
      body.inert = false;
      if (backdrop.isConnected) render();
    }
  }

  back.addEventListener("click", () => {
    if (index > 0) {
      index -= 1;
      render();
    }
  });
  skip.addEventListener("click", () => {
    if (index < steps.length - 1) {
      index += 1;
      render();
    } else {
      finish();
    }
  });
  next.addEventListener("click", () => {
    if (index < steps.length - 1) {
      index += 1;
      render();
    } else {
      finish();
    }
  });
  // Keep edits as an explicit unsaved draft; closing never silently saves.
  done.addEventListener("click", () => {
    ui.config.world.wizard_done = true;
    markDirty();
    close();
    toast("向导已关闭，修改保留为未保存草稿；可点右上角保存，或在基础设置重新打开");
  });
  render();
}

function memoryLocationLabel(memory) {
  if (memory.location?.label) return String(memory.location.label);
  // Older API replies can still reach an already-open editor after reload.
  try {
    if (memory.source === "life_event" && JSON.parse(memory.context || "{}").kind === "world_visit") {
      return "串门 · 具体地点未记";
    }
  } catch (_) { /* Plain legacy context keeps its local map label. */ }
  return nodes().find((node) => node.id === memory.node_id)?.name || memory.node_id || "无地点";
}

/**
 * 一条记忆的完整字段。
 *
 * 重点是把**整理前后的样子**摆在一起：整理过的那条正文是"要点"，原文留在 ``context`` 里。
 * 之前列表只渲染 content，整理过的和没整理过的长得一模一样，看起来就像"整理没生效"。
 */
async function openMemoryDetail(memory) {
  const revision = ui.memoryDetailRevision = (ui.memoryDetailRevision || 0) + 1;
  const session = $("memory-session").value;
  const dialog = dialogState;
  let evidence = {};
  try { evidence = await apiGet("memories/evidence", {id: memory.id, session: memory.session_id || session}); } catch (_) { /* Legacy memories keep their existing context. */ }
  if (ui.memoryDetailRevision !== revision || $("memory-session").value !== session ||
      dialogState !== dialog || !$("tab-memories").classList.contains("active")) return;
  const rows = [
    ["整理状态", memory.tier === "gist" ? "已整理成要点" : "原文（还没整理）"],
    ["内容", String(memory.content || "")],
  ];
  let original = String(memory.context || "");
  if (["life_event", "life_matter", "chat_browse", "runtime", "dream"].includes(memory.source)) {
    try {
      const context = JSON.parse(original);
      if (context && typeof context === "object" && (["life_event", "life_matter", "chat_browse"].includes(memory.source) ||
          Object.hasOwn(context, "persona_key") || Object.hasOwn(context, "original"))) original = String(context.original || "");
      else if (memory.source === "life_event") original = "";
    } catch (_) { if (memory.source === "life_event") original = ""; }
  }
  if (original.trim()) {
    rows.push(["整理前的原文", original]);
  }
  rows.push(
    ["类型 / 作用域", `${memory.type || ""} · ${memory.scope || ""}`],
    ["地点", memoryLocationLabel(memory)],
  );
  if (memory.location?.stops?.length > 1) {
    rows.push(["相处路线", memory.location.stops.map((stop) =>
      stop.place + (stop.activity ? " · " + stop.activity : "")).join("\n")]);
  }
  rows.push(
    ["相关的人", (memory.related_users || []).join("、") || "无"],
    ["参与者", (memory.participants || []).join("、") || "无"],
    ["情绪 / 权重", `${memory.emotion || "无"} · ${Number(memory.weight || 0).toFixed(2)}`],
    ["来源", memory.source === "life_event" ? "生活事件" : memory.source || "runtime"],
    ["写入时间", memoryStamp(memory.created_at)],
    ["整理时间", memory.folded_at ? memoryStamp(memory.folded_at) : "没整理过"],
    [
      "召回 / 回访",
      `召回 ${Number(memory.recall_count || 0)} 次` +
        (memory.next_review_at
          ? `；下次回访 ${memoryStamp(memory.next_review_at)}`
          : "；没有排回访"),
    ],
    ["钉住", memory.pinned ? "是（不会被顶掉）" : "否"],
  );
  openCustomDialog({
    title: "这条记忆",
    hint: "整理过的记忆只保留要点，原文收在「整理前的原文」里——忘的是细节，不是那件事。",
    confirmText: "关闭",
    build: (body) => {
      if (evidence.sources?.length) {
        const sources = el("section", "life-timeline");
        for (const source of evidence.sources) {
          const row = el("div", "life-timeline-item");
          row.append(el("small", "muted", `${source.name || source.user_id || "角色"} · ${memoryStamp(source.at)} · ${source.kind === "self_statement" ? "角色说过的话" : "对方的原话"}`), el("p", "", source.text || ""), el("small", "muted", `来源 ${source.session} · ${source.id}`)); sources.append(row);
        }
        body.append(sources);
      }
      for (const revision of evidence.revisions || []) {
        const detail = el("details", "memory-revision"), title = el("summary", "muted", `${revision.manual ? "人工修订" : "后续记录更新"} · ${memoryStamp(revision.at)}`);
        detail.append(title, el("p", "muted", revision.reason || "依据后续记录更新"), el("p", "sample-item-text", `修改前：${revision.before?.content || "（空）"}`), el("p", "sample-item-text", `修改后：${revision.after?.content || "（空）"}`)); body.append(detail);
      }
      rows.forEach(([label, text]) => {
        const field = el("div", "field");
        field.appendChild(el("div", "field-head", label));
        field.appendChild(el("div", "sample-item-text", String(text || "（空）")));
        body.appendChild(field);
      });
    },
    onSubmit: () => true,
  });
}

function resetDebugPreview() {
  ui.debugRequest = (ui.debugRequest || 0) + 1;
  ui.debugHasOutput = false;
  ui.debugPrompt = "";
  $("debug-summary").textContent = "";
  showDebugPlaceholder();
  applyDebugExpandState();
}

async function loadPrompt(mode) {
  const session = $("debug-session").value;
  const requestId = ui.debugRequest = (ui.debugRequest || 0) + 1;
  const current = () => requestId === ui.debugRequest && $("debug-session").value === session;
  if (!session) {
    toast("先选择会话");
    return;
  }
  try {
    const data = await apiGet("prompt", { session, mode });
    if (!current()) return;
    renderDebugOutput(data, mode);
  } catch (error) {
    if (!current()) return;
    toast(error.message || "读取失败");
  }
}

/** 还没预览过时，输出区里放一句说明，别留一个空框。 */
function showDebugPlaceholder() {
  const box = $("debug-output");
  if (!box || ui.debugHasOutput) return;
  box.innerHTML = "";
  box.appendChild(
    emptyState(
      "🔍",
      "点右上角「预览接管请求」看最近一次请求快照及记录阶段，"
        + "或者「预览自主提示词」看她自己安排事情时看到的版本。",
    ),
  );
}

/**
 * 预览输出：把一次几千字的提示词拆成"可折叠的段落"。
 * 一屏只看一段，剩下的折起来；原来那段纯文本一点没丢，只是好翻了。
 */
function renderDebugOutput(data, mode) {
  const box = $("debug-output");
  if (!box) return;
  ui.debugHasOutput = true;
  const prompt = String(data.prompt || "");
  const slots = data.state_slots || [];
  const samples = data.voice_samples || [];
  ui.debugPrompt = prompt;
  box.innerHTML = "";

  const summary = $("debug-summary");
  if (summary) {
    const label = mode === "autonomous" ? "自主提示词" : "接管请求（最近一次快照）";
    summary.textContent = `${label} · ${Number(data.chars || prompt.length)} 字符`;
  }

  // ① 状态槽：槽里有东西却没进提示词，只可能是过期了
  const slotBox = el("div", "debug-block");
  slotBox.appendChild(
    el("div", "debug-block-title", `状态槽（${slots.length ? `${slots.length} 个` : "没有"}）`),
  );
  if (slots.length) {
    const list = el("div", "debug-kv");
    slots.forEach((item) => {
      const label = String(item.label || item.slot || "");
      const text = String(item.text || "").trim() || "（空）";
      list.appendChild(el("span", "debug-kv-key", label));
      list.appendChild(
        el("span", `debug-kv-val${item.expired ? " expired" : ""}`, item.expired ? `${text}（已过期，不会写进提示词）` : text),
      );
    });
    slotBox.appendChild(list);
  } else {
    slotBox.appendChild(el("p", "muted", "（没有状态槽）"));
  }
  box.appendChild(slotBox);

  // ② 声音样例：它就排在第 2 段，长提示词里靠肉眼翻太费劲
  const sampleBox = el("div", "debug-block");
  sampleBox.appendChild(
    el("div", "debug-block-title", `声音样例（本轮抽到 ${samples.length} 条）`),
  );
  if (samples.length) {
    samples.forEach((item) => {
      const row = el("div", "debug-sample");
      row.appendChild(el("span", "pill", item.scene_label || "不限"));
      row.appendChild(el("span", "", String(item.text || "")));
      if (item.move) row.appendChild(el("span", "muted", `（${item.move}）`));
      sampleBox.appendChild(row);
    });
  } else {
    sampleBox.appendChild(
      el("p", "muted", "（没有已采用的样例，这一段整段不会出现在提示词里）"),
    );
  }
  box.appendChild(sampleBox);

  // ③ 全文：按 Markdown 标题切段，和服务端那份「分段索引」对得上
  const blocks = splitPromptBlocks(prompt);
  const index = el("div", "debug-index");
  index.appendChild(el("div", "debug-block-title", `提示词全文（${blocks.length} 段）`));
  const chips = el("div", "debug-index-chips");
  blocks.forEach((block, i) => {
    const jump = el("button", "chip debug-jump", `${block.title} · ${block.text.length}`);
    jump.type = "button";
    jump.addEventListener("click", () => {
      const target = box.querySelector(`[data-block="${i}"]`);
      if (!target) return;
      target.setAttribute("open", "open");
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    chips.appendChild(jump);
  });
  index.appendChild(chips);
  box.appendChild(index);

  blocks.forEach((block, i) => {
    const detail = el("details", "debug-section");
    detail.dataset.block = String(i);
    // 第一段默认展开，剩下折起来：一屏就能看清结构
    if (i === 0) detail.setAttribute("open", "open");
    const head = el("summary");
    head.appendChild(el("span", "debug-section-title", block.title));
    head.appendChild(el("span", "muted", `${block.text.length} 字符`));
    detail.appendChild(head);
    detail.appendChild(el("pre", "pre debug-section-body", block.text));
    box.appendChild(detail);
  });
  applyDebugExpandState();
}

/** 按 `# 标题` 把提示词切成块（和服务端 prompt_section_index 的规则一致）。 */
function splitPromptBlocks(text) {
  const blocks = [];
  let title = "（开头）";
  let buffer = [];
  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body || blocks.length === 0) blocks.push({ title, text: body });
    buffer = [];
  };
  String(text || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const stripped = line.trim();
      let heading = "";
      if (stripped.startsWith("# ==========") && stripped.includes("：")) {
        heading = stripped.replace(/^[#=\s]+/, "").replace(/[=\s]+$/, "");
      } else if (stripped.startsWith("# ") && !stripped.startsWith("# ====")) {
        heading = stripped.slice(2).trim();
      }
      if (heading) {
        flush();
        title = heading.replace(/[：:]\s*$/, "");
        return;
      }
      buffer.push(line);
    });
  flush();
  return blocks.filter((item) => item.text || item.title !== "（开头）");
}

/** 「全部展开 / 收起」按钮：展开时所有段落 open。 */
function applyDebugExpandState() {
  const button = $("debug-expand");
  if (!button) return;
  const sections = Array.from(document.querySelectorAll("#debug-output .debug-section"));
  const allOpen = sections.length > 0 && sections.every((item) => item.hasAttribute("open"));
  button.textContent = allOpen ? "全部收起" : "全部展开";
  button.dataset.expanded = allOpen ? "1" : "";
}

const contactWorkbench = createContactWorkbench({
  state: ui, root: $("tab-contacts"), apiGet,
  loadMeta: loadContactsMeta, renderList: renderContactsList,
  renderPlaces: renderContactPlaces, renderDetail: renderContactDetail, el,
  updateSessionNames: names => {
    if (!Object.keys(names).length) return;
    ui.config.session_names = { ...ui.config.session_names, ...names };
    renderSessionSelects({ labelsOnly: true });
  },
});

const relationshipsPage = createRelationshipsPage({
  root: $("tab-relationships"), el, apiGet, apiPost, toast, formatStamp,
  confirm: confirmDialog, openRules: openRelationshipRules,
  openEmotionRecords: session => {
    $("thought-session").value = session;
    ui.thoughtTab = "records";
    showTab("thoughts");
  },
  openContact: async (uid, session) => {
    $("contacts-session").value = session;
    $("contacts-session").title = $("contacts-session").selectedOptions[0]?.textContent || "";
    showTab("contacts");
    await loadContacts();
    await contactWorkbench.select(uid);
  },
});

const emotionRecords = createEmotionRecords({root: $("emotion-records"), el, apiGet, apiPost,
  confirm: confirmDialog, formatStamp, currentSession: () => $("thought-session").value});

const socialLearning = createSocialLearning({apiGet, apiPost, el, toast,
  sessions: () => ui.sessions.map(item => ({value: item.session_id, label: contactSessionLabel(item)})),
  resolveSession: value => groups().find(group => group.id === value)?.main_session || value,
});
$("memory-vocabulary").addEventListener("click", () => socialLearning.openVocabulary($("memory-session").value));
$("calls-decisions").addEventListener("click", () => socialLearning.openDecisions($("calls-session").value));
const modelCallsPage = createModelCallsPage({root: $("tab-model-calls"), apiGet, el, openDecisions: socialLearning.openDecisions});
const lifeWorkspace = mountLifeWorkspace({root: $("tab-life"), el, onSave: saveAll, onView: view => {
  if (view === "experiences") {
    loadEvents();
  }
  if (view === "week") lifePage.loadWeek();
  if (view === "today" || view === "schedules") loadScheduleHistory();
  renderConfigScope();
  if (view === "schedules") {
    const session = $("status-session").value;
    if (session) apiGet("life", {session}).then(data => { if ($("status-session").value !== session) return; ui.lifeData = data; renderScheduleForm(); }).catch(error => toast(error.message));
  }
}});
const lifePage = createLifePage({root: $("tab-life"), apiGet, apiPost, el, toast,
  workspace: lifeWorkspace,
  onData: data => { ui.lifeData = data; },
  getSession: () => $("status-session").value,
  openSettings: () => {
    if (!canEditLifeSettings()) return;
    const world = ui.config.world, scope = ui.scope;
    openLifeSettings({world, el, openCustomDialog, markDirty, isCurrent: () => ui.config.world === world && ui.scope === scope});
  },
  openBrowseSettings: openCurrentBrowseSettings,
  openCalls: (id, session) => { modelCallsPage.openRelated(session, id); showTab("model-calls"); },
  openMemories: (text, session) => {
    $("memory-session").value = session;
    for (const id of ["memory-node", "memory-type", "memory-scope"]) $(id).value = "";
    $("memory-keyword").value = text;
    showTab("memories");
  },
});
const visitsPage = createVisitsPage({root: $("tab-visits"), apiGet, apiPost, el, toast,
  getSession: () => $("status-session").value, confirm: confirmDialog,
  download: (endpoint, params, filename) => bridge.download(endpoint,
    {config_scope: ui.scope, ...params, ...(ui.token ? {token: ui.token} : {})}, filename)});
$("status-session").addEventListener("change", () => {
  if ($("tab-visits").classList.contains("active")) visitsPage.reload();
});
$("status-session").addEventListener("change", () => {
  if (!$("tab-life").classList.contains("active")) return;
  lifePage.reload();
  if ($("tab-life").dataset.lifeView === "week") lifePage.loadWeek();
  if ($("tab-life").dataset.lifeView === "experiences") lifeWorkspace.select("experiences");
});
$("log-model-calls").addEventListener("click", () => showTab("model-calls"));
$("map-rebuild-actions").addEventListener("click", () => rebuildLocationActions());

async function openRelationshipRules() {
  return openRelationshipRulesEditor({el, apiGet, apiPost, openCustomDialog,
    toast, onSaved: async () => { await loadAll(); await relationshipsPage.reload(); }});
}

boot();
