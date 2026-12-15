// Texts of the right-sidebar "母舰" tab. Short sentences for non-technical members.
const TEXT = {
  zh: {
    tab: '母舰',
    title: '母舰',
    refresh: '刷新',
    mine: '我的',
    all: '全部',
    filterLabel: '范围',
    search: '搜索',
    loading: '正在读取……',
    unavailableNotConnected: '这台电脑还没有接入母舰。先在左侧栏的「母舰」里，打开「接入」页签接入。',
    unavailableOffline: '正在连接母舰……连上以后这里会自动出现内容。',
    unavailableUnsupported: '这个母舰的版本还不支持右侧栏。请管理员升级母舰。',
    loadFailed: '暂时读不到数据，稍后会自动再试。',
    empty: '这里还没有内容。',
    columnEmpty: '没有',
    details: '详情',
    close: '关闭',
    cancel: '取消',
    submit: '确定',
    working: '正在处理……',
    done: '已完成',
    failed: '没有成功',
    required: '必填',
    pickBots: '选择成员',
    noBots: '暂时没有可选的成员。',
    selectNone: '（不选）',
    openLink: '打开链接',
    status: '状态',
    note: '说明',
    confirmTitle: '请确认',
    busyLabel: '忙',
    columns: '列',
    // 1.1 cards
    busyCount: (n) => `${n} 人在忙`,
    hosted: '托管',
    offlineAgo: (ago) => `离线 · ${ago}`,
    offline: '离线',
    online: '在线',
    busyTag: '忙',
    doing: '正在做',
    idle: '空闲',
    onTask: '在忙',
    more: '详情',
    moreLabel: (name) => `${name} 的详情`,
    hisTasks: '他的任务',
    hisTasksOf: (name) => `${name} 的任务`,
    clearFilter: '取消筛选',
    viewPlan: '查看计划',
    planSteps: '计划步骤',
    assignee: '负责人',
    breakdown: (n) => `总管拆了 ${n} 件`,
    progress: (done, total) => `完成 ${done}/${total}`,
    groups: { doing: '进行中', waiting: '等人', todo: '待办', failed: '失败', done: '完成' },
    expand: '展开',
    collapse: '收起',
    // 1.2.1 member page: layout and groups
    locale: 'zh',
    viewLabel: '显示方式',
    viewList: '列表',
    viewCards: '卡片',
    groupLabel: '分组',
    groupNone: '不分组',
    groupOwner: '按主人',
    groupState: '按状态',
    ownerGroupTitle: (owner, n, online) => `${owner} · ${n} 个 bot · ${online} 个在线`,
    stateGroupTitle: (state, n) => `${{ busy: '忙', online: '在线', offline: '离线' }[state]} · ${n}`,
    tabConnect: '接入',
    waitingRestart: (n) => `${n} 个 bot 等你重开 App`,
    waitingRestartWeb: (n) => `${n} 个 bot 等管理员重启 DSH`,
    // title of the group in the composer's "@" menu
    mentionGroup: (brand) => (brand ? `${brand} 成员` : '团队成员'),
    // last row of that group, and the left page's button: both open this tab in the right sidebar
    openSidebarItem: (brand) => `打开 ${brand || '母舰'} 侧栏`,
    openSidebarHint: '在右侧栏里看成员和任务',
    openRight: '在右侧打开',
    openRightFailed: '这一页打不开右侧栏：右侧栏要在会话里才用得上。进入任意一个会话，在输入框里打「@」，选最下面的「打开 … 侧栏」。',
    ago: (ms) => agoZh(ms),
    span: (ms) => spanZh(ms),
  },
  en: {
    tab: 'Mothership',
    title: 'Mothership',
    refresh: 'Refresh',
    mine: 'Mine',
    all: 'All',
    filterLabel: 'Scope',
    search: 'Search',
    loading: 'Loading…',
    unavailableNotConnected: 'This computer is not connected to a mothership yet. Connect it first: open "Mothership" in the left sidebar and use its "Connect" tab.',
    unavailableOffline: 'Connecting to the mothership… content appears here once it is connected.',
    unavailableUnsupported: 'This mothership is too old for the right sidebar. Ask your admin to upgrade it.',
    loadFailed: 'Cannot read the data right now; it will retry by itself.',
    empty: 'Nothing here yet.',
    columnEmpty: 'None',
    details: 'Details',
    close: 'Close',
    cancel: 'Cancel',
    submit: 'OK',
    working: 'Working…',
    done: 'Done',
    failed: 'It did not work',
    required: 'Required',
    pickBots: 'Pick members',
    noBots: 'No members to pick from right now.',
    selectNone: '(none)',
    openLink: 'Open link',
    status: 'Status',
    note: 'Note',
    confirmTitle: 'Please confirm',
    busyLabel: 'Busy',
    columns: 'Columns',
    busyCount: (n) => `${n} busy`,
    hosted: 'Hosted',
    offlineAgo: (ago) => `Offline · ${ago}`,
    offline: 'Offline',
    online: 'Online',
    busyTag: 'Busy',
    doing: 'Working on',
    idle: 'Idle',
    onTask: 'Busy',
    more: 'Details',
    moreLabel: (name) => `Details of ${name}`,
    hisTasks: 'Their tasks',
    hisTasksOf: (name) => `Tasks of ${name}`,
    clearFilter: 'Clear filter',
    viewPlan: 'View plan',
    planSteps: 'Plan steps',
    assignee: 'Owner',
    breakdown: (n) => `Lead split it into ${n}`,
    progress: (done, total) => `${done}/${total} done`,
    groups: { doing: 'In progress', waiting: 'Waiting', todo: 'To do', failed: 'Failed', done: 'Done' },
    expand: 'Expand',
    collapse: 'Collapse',
    locale: 'en',
    viewLabel: 'Layout',
    viewList: 'List',
    viewCards: 'Cards',
    groupLabel: 'Group',
    groupNone: 'No grouping',
    groupOwner: 'By owner',
    groupState: 'By status',
    ownerGroupTitle: (owner, n, online) => `${owner} · ${n} bot${n === 1 ? '' : 's'} · ${online} online`,
    stateGroupTitle: (state, n) => `${{ busy: 'Busy', online: 'Online', offline: 'Offline' }[state]} · ${n}`,
    tabConnect: 'Connect',
    waitingRestart: (n) => `${n} bot${n === 1 ? '' : 's'} waiting for you to reopen the app`,
    waitingRestartWeb: (n) => `${n} bot${n === 1 ? '' : 's'} waiting for the admin to restart DSH`,
    mentionGroup: (brand) => (brand ? `${brand} members` : 'Team members'),
    openSidebarItem: (brand) => `Open ${brand || 'Mothership'} sidebar`,
    openSidebarHint: 'See members and tasks in the right sidebar',
    openRight: 'Open on the right',
    openRightFailed: 'The right sidebar cannot be opened from this page: it belongs to a conversation. Open any conversation, type "@" in the box and pick the last row, "Open … sidebar".',
    ago: (ms) => agoEn(ms),
    span: (ms) => spanEn(ms),
  },
};

const MIN = 60000;
function spanZh(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} 小时 ${m % 60} 分钟` : `${h} 小时`;
  return `${Math.floor(h / 24)} 天`;
}
function agoZh(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时前`;
  return `${Math.floor(m / 1440)} 天前`;
}
function spanEn(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 1) return '<1 min';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} d`;
}
function agoEn(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  return `${Math.floor(m / 1440)} d ago`;
}

// The team's own name for the product (set in the mothership's admin settings). When it is known it replaces the word
// "Mothership" in the sidebar entry, the right-sidebar tab and the panel title; the rest of the texts stay as they are.
let brand = '';
const brandListeners = new Set();
export const setBrand = (name) => {
  const next = typeof name === 'string' ? name.trim() : '';
  if (next === brand) return;
  brand = next;
  for (const fn of brandListeners) { try { fn(brand); } catch { /* a listener must not break the others */ } }
};
/** Called when the team's name changes (not at registration). Returns the way to stop listening. */
export const onBrandChange = (fn) => { brandListeners.add(fn); return () => brandListeners.delete(fn); };
export const getBrand = () => brand;

export const panelText = () => {
  const lang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  const base = lang.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en;
  return brand ? { ...base, tab: brand, title: brand, unavailableNotConnected: base.unavailableNotConnected.replace('「母舰」', `「${brand}」`).replace('"Mothership"', `"${brand}"`) } : base;
};
