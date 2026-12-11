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
    unavailableNotConnected: '这台电脑还没有接入母舰。先在侧栏的「接入母舰」里接入。',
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
    unavailableNotConnected: 'This computer is not connected to a mothership yet. Connect it first under "Connect to Mothership" in the sidebar.',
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
  },
};

// The team's own name for the product (set in the mothership's admin settings). When it is known it replaces the word
// "Mothership" in the sidebar entry, the right-sidebar tab and the panel title; the rest of the texts stay as they are.
let brand = '';
export const setBrand = (name) => { brand = typeof name === 'string' ? name.trim() : ''; };
export const getBrand = () => brand;

export const panelText = () => {
  const lang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  const base = lang.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en;
  return brand ? { ...base, tab: brand, title: brand } : base;
};
