import { scopeFromJson, scopeToJson } from '../memory-scope.ts'
import type { MemoryScope } from '../memory-scope.ts'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BotSettings, RoleRequestRow, RoleRequestStatus, RoleRow, BroadcastRecipientRow, BroadcastRow, BroadcastTarget, PresenceRow, AdminRow, ServiceRow, ReportItemRow, ReportNodeRow, RelayEventRow, BotRow, BreakerRow, HealthRow, DiagnosticsRow, KillRow, MessageSearch, DeviceMode, DeviceRequestRow, DeviceStatus, JournalRow, LeaseRow, MessageRecord, MessageStatus, NewMessage, PromptFilter, PromptOwnerCount, PromptRecord, PromptRole, PromptRow, PromptSegmentRow, PromptSessionRow, PromptSummaryPerson, PromptSummaryRow, ProposalStatus, TeamEntry, TeamProposalRow, BotRepoOverride } from '../model.ts'
import { MESSAGE_STATUSES } from '../model.ts'
import { MIGRATION_1_0_SQL_L4 } from '../collab/tasks.ts'
import { StoreConflictError } from './types.ts'
import type { AdminRepo, BotRepo, DeliveryCardRepo, DeliveryCardRow, BotRepoRepo, RoleRepo, RoleRequestRepo, SettingsRepo, BroadcastRepo, DeviceRepo, JournalRepo, LeaseRepo, LimitRepo, MessageRepo, MothershipStore, PromptRepo, PromptSummaryRepo, InviteRepo, InviteRow, InviteUseRow, NewTeamEntry, PeopleRepo, PersonRow, RelayEventRepo, ReportRepo, SystemSettingRow, SystemSettingsRepo, TeamMemoryRepo, Tx } from './types.ts'

/** 迁移：按版本号顺序执行，版本记在 PRAGMA user_version 里。改表结构就加一项，不要改已有的。 */
export const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE bots (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        role TEXT NOT NULL,
        trust TEXT NOT NULL CHECK (trust IN ('hosted','local','external')),
        token_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('active','revoked')),
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT,
        last_seen_at TEXT,
        client_name TEXT,
        client_version TEXT,
        protocol_version TEXT
      );
      CREATE TABLE leases (
        bot_id TEXT PRIMARY KEY,
        instance TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        to_spec TEXT NOT NULL,
        kind TEXT NOT NULL,
        work_item TEXT,
        refs TEXT NOT NULL,
        body TEXT NOT NULL,
        hop INTEGER NOT NULL,
        deadline TEXT,
        reply_to TEXT,
        caused_by TEXT,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','claimed','acked','dead','expired')),
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        claimed_until TEXT,
        last_error TEXT,
        ring_count INTEGER NOT NULL DEFAULT 0,
        next_ring_at TEXT,
        expires_at TEXT NOT NULL,
        delivered_at TEXT,
        acked_at TEXT,
        dead_at TEXT,
        answered_at TEXT,
        pair_key TEXT,
        wi_key TEXT,
        idempotency_key TEXT,
        UNIQUE (sender, idempotency_key)
      );
      CREATE INDEX idx_messages_inbox ON messages (recipient, status, available_at);
      CREATE INDEX idx_messages_ring ON messages (status, next_ring_at);
      CREATE INDEX idx_messages_retention ON messages (status, expires_at);
      CREATE INDEX idx_messages_ask ON messages (kind, deadline);
      CREATE INDEX idx_messages_pair ON messages (pair_key, wi_key);
      CREATE TABLE breakers (
        pair_key TEXT NOT NULL,
        wi_key TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        PRIMARY KEY (pair_key, wi_key)
      );
      CREATE TABLE memory_journal (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        row_id TEXT NOT NULL,
        row_time TEXT,
        op TEXT NOT NULL,
        file TEXT,
        row_json TEXT NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (bot_id, row_id)
      );
    `
  },
  {
    version: 2,
    sql: `
      ALTER TABLE bots ADD COLUMN display_name TEXT;
      ALTER TABLE bots ADD COLUMN description TEXT;
      CREATE TABLE retired_tokens (
        token_hash TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        valid_until TEXT NOT NULL
      );
      CREATE INDEX idx_retired_tokens_bot ON retired_tokens (bot_id);
      CREATE TABLE device_requests (
        id TEXT PRIMARY KEY,
        device_code_hash TEXT NOT NULL UNIQUE,
        user_code TEXT NOT NULL UNIQUE,
        client_name TEXT,
        client_version TEXT,
        local_bot_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        description TEXT,
        want_bot_id TEXT,
        remote TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','denied')),
        decided_by TEXT,
        decided_at TEXT,
        bot_id TEXT,
        token_pending TEXT,
        delivered_at TEXT
      );
      CREATE INDEX idx_device_status ON device_requests (status, expires_at);
      CREATE TABLE rate_counters (
        counter_key TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
      CREATE TABLE team_memory_proposals (
        id TEXT PRIMARY KEY,
        space TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('add','replace','remove')),
        entry_key TEXT,
        topic TEXT,
        text TEXT,
        author TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('person','bot')),
        via TEXT NOT NULL,
        local_ref TEXT,
        idempotency_key TEXT,
        request_hash TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','applied','rejected')),
        reason TEXT,
        created_at TEXT NOT NULL,
        decided_by TEXT,
        decided_at TEXT,
        seq INTEGER,
        UNIQUE (via, idempotency_key)
      );
      CREATE INDEX idx_tm_proposals_status ON team_memory_proposals (status, created_at);
      CREATE INDEX idx_tm_proposals_via ON team_memory_proposals (via, created_at);
      CREATE TABLE team_memory_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        space TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('add','replace','remove')),
        entry_key TEXT NOT NULL,
        topic TEXT NOT NULL,
        text TEXT NOT NULL,
        author TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        proposal_id TEXT NOT NULL UNIQUE,
        via TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX idx_tm_entries_space ON team_memory_entries (space, seq);
      CREATE INDEX idx_tm_entries_key ON team_memory_entries (space, entry_key, seq);
    `
  },
  {
    version: 3,
    sql: `
      ALTER TABLE bots ADD COLUMN disabled_at TEXT;
      CREATE TABLE admins (
        name TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE kill_switches (
        scope TEXT NOT NULL CHECK (scope IN ('global','owner','bot')),
        target TEXT NOT NULL,
        reason TEXT NOT NULL,
        by_admin TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (scope, target)
      );
      CREATE TABLE bot_health (
        bot_id TEXT PRIMARY KEY,
        reported_at TEXT NOT NULL,
        report_json TEXT NOT NULL
      );
    `
  },
  {
    version: 4,
    sql: `
      CREATE TABLE presence_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        instance TEXT NOT NULL,
        event TEXT NOT NULL CHECK (event IN ('connect','disconnect')),
        at TEXT NOT NULL,
        reason TEXT
      );
      CREATE INDEX idx_presence_bot ON presence_events (bot_id, seq);
    `
  },
  {
    version: 5,
    sql: `
      CREATE TABLE services (
        name TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        types_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
    `
  },
  {
    // 幂等键的范围从 (发件人, 键) 收窄到 (发件人, 收件人, 键)：同一个键发给两个人是两条消息。SQLite 改不了唯一约束，只能重建表。
    version: 6,
    sql: `
      CREATE TABLE messages_v6 (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        to_spec TEXT NOT NULL,
        kind TEXT NOT NULL,
        work_item TEXT,
        refs TEXT NOT NULL,
        body TEXT NOT NULL,
        hop INTEGER NOT NULL,
        deadline TEXT,
        reply_to TEXT,
        caused_by TEXT,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','claimed','acked','dead','expired')),
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        claimed_until TEXT,
        last_error TEXT,
        ring_count INTEGER NOT NULL DEFAULT 0,
        next_ring_at TEXT,
        expires_at TEXT NOT NULL,
        delivered_at TEXT,
        acked_at TEXT,
        dead_at TEXT,
        answered_at TEXT,
        pair_key TEXT,
        wi_key TEXT,
        idempotency_key TEXT,
        UNIQUE (sender, to_spec, idempotency_key)
      );
      INSERT INTO messages_v6 SELECT seq, id, sender, recipient, to_spec, kind, work_item, refs, body, hop, deadline, reply_to, caused_by, created_at, status, attempts, available_at, claimed_until,
        last_error, ring_count, next_ring_at, expires_at, delivered_at, acked_at, dead_at, answered_at, pair_key, wi_key, idempotency_key FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_v6 RENAME TO messages;
      CREATE INDEX idx_messages_inbox ON messages (recipient, status, available_at);
      CREATE INDEX idx_messages_ring ON messages (status, next_ring_at);
      CREATE INDEX idx_messages_retention ON messages (status, expires_at);
      CREATE INDEX idx_messages_ask ON messages (kind, deadline);
      CREATE INDEX idx_messages_pair ON messages (pair_key, wi_key);
    `
  },
  {
    // 周知（管理员广播）
    version: 7,
    sql: `
      ALTER TABLE messages ADD COLUMN broadcast_id TEXT;
      CREATE INDEX idx_messages_broadcast ON messages (broadcast_id);
      CREATE TABLE broadcasts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        title TEXT,
        body TEXT NOT NULL,
        priority TEXT NOT NULL CHECK (priority IN ('normal','important')),
        require_ack INTEGER NOT NULL,
        target_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE broadcast_recipients (
        broadcast_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        message_id TEXT,
        skipped TEXT,
        PRIMARY KEY (broadcast_id, bot_id)
      );
    `
  },
  {
    // 18.4 角色清单、头像、改角色申请
    version: 8,
    sql: `
      CREATE TABLE roles (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        step TEXT
      );
      INSERT INTO roles (key, label, description, step) VALUES
        ('product', '产品', '写需求、定优先级', 'requirement'),
        ('ui-design', 'UI 设计', '做界面和交互设计', 'design'),
        ('frontend', '前端', '写页面和交互代码', 'dev'),
        ('backend', '后端', '写服务端和接口', 'dev'),
        ('qa', '测试', '写测试、验证功能', NULL),
        ('review', '审核', '审代码和产物', 'review'),
        ('assistant', '个人助手', '只服务自己的主人，不参与协作路由', NULL);
      ALTER TABLE bots ADD COLUMN avatar TEXT;
      ALTER TABLE device_requests ADD COLUMN avatar TEXT;
      ALTER TABLE device_requests ADD COLUMN role TEXT;
      CREATE TABLE role_requests (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        role TEXT NOT NULL,
        reason TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
        created_at TEXT NOT NULL,
        decided_by TEXT,
        decided_at TEXT,
        decision_reason TEXT
      );
      CREATE INDEX idx_role_requests_status ON role_requests (status, created_at);
    `
  },
  {
    // 18.2 收发设置
    version: 9,
    sql: `
      CREATE TABLE bot_settings (
        bot_id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    // 18.3 强制下线要把没送达的消息撤回（新状态 withdrawn）；18.2 联系请求（新消息种类 contact_request，kind 本来就没有约束）。SQLite 改不了 CHECK，只能重建表。
    version: 10,
    sql: `
      CREATE TABLE messages_v10 (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        to_spec TEXT NOT NULL,
        kind TEXT NOT NULL,
        work_item TEXT,
        refs TEXT NOT NULL,
        body TEXT NOT NULL,
        hop INTEGER NOT NULL,
        deadline TEXT,
        reply_to TEXT,
        caused_by TEXT,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','claimed','acked','dead','expired','withdrawn')),
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        claimed_until TEXT,
        last_error TEXT,
        ring_count INTEGER NOT NULL DEFAULT 0,
        next_ring_at TEXT,
        expires_at TEXT NOT NULL,
        delivered_at TEXT,
        acked_at TEXT,
        dead_at TEXT,
        answered_at TEXT,
        pair_key TEXT,
        wi_key TEXT,
        idempotency_key TEXT,
        broadcast_id TEXT,
        UNIQUE (sender, to_spec, idempotency_key)
      );
      INSERT INTO messages_v10 SELECT seq, id, sender, recipient, to_spec, kind, work_item, refs, body, hop, deadline, reply_to, caused_by, created_at, status, attempts, available_at, claimed_until,
        last_error, ring_count, next_ring_at, expires_at, delivered_at, acked_at, dead_at, answered_at, pair_key, wi_key, idempotency_key, broadcast_id FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_v10 RENAME TO messages;
      CREATE INDEX idx_messages_inbox ON messages (recipient, status, available_at);
      CREATE INDEX idx_messages_ring ON messages (status, next_ring_at);
      CREATE INDEX idx_messages_retention ON messages (status, expires_at);
      CREATE INDEX idx_messages_ask ON messages (kind, deadline);
      CREATE INDEX idx_messages_pair ON messages (pair_key, wi_key);
      CREATE INDEX idx_messages_broadcast ON messages (broadcast_id);
      CREATE INDEX idx_messages_sender ON messages (sender, created_at);
    `
  },
  {
    // 管理员在后台「设置」页改的母舰设置（限流与熔断）：按键存 JSON，只存改过的；熔断改成滑动窗口，按时间数条数要有索引
    version: 11,
    sql: `
      CREATE TABLE system_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );
      CREATE INDEX idx_messages_pair_time ON messages (pair_key, wi_key, created_at);
    `
  },
  {
    // 「人」（bot 的主人）：id 就是 bot 上的 owner 字符串，显示名默认等于编号。现有 bot 的主人在这里一次补齐，老数据不用手动处理。
    version: 12,
    sql: `
      CREATE TABLE people (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO people (id, display_name, created_at, updated_at) SELECT owner, owner, MIN(created_at), MIN(created_at) FROM bots GROUP BY owner;
    `
  },
  {
    // 邀请码（一次性）：库里只存 code 的 sha256；状态由 used_at / revoked_at / expires_at 推出来
    version: 13,
    sql: `
      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL,
        owner_name TEXT,
        bot_id TEXT NOT NULL,
        role TEXT NOT NULL,
        trust TEXT NOT NULL,
        note TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_bot_id TEXT,
        revoked_at TEXT,
        revoked_by TEXT
      );
      CREATE INDEX idx_invites_created ON invites (created_at);
    `
  },
  {
    // 申请加入（设备请求带 mode / 申请人 / 电脑名 / 来自哪个群邀请 / 拒绝理由）和群邀请（最多几个人、已占名额、要不要审核、每次使用的记录）。
    // 群邀请的 owner / bot_id 在 v13 里是 NOT NULL，群邀请存空字符串（它们是兑换时才生成的）。
    version: 14,
    sql: `
      ALTER TABLE device_requests ADD COLUMN mode TEXT NOT NULL DEFAULT 'cli';
      ALTER TABLE device_requests ADD COLUMN applicant_name TEXT;
      ALTER TABLE device_requests ADD COLUMN machine TEXT;
      ALTER TABLE device_requests ADD COLUMN invite_id TEXT;
      ALTER TABLE device_requests ADD COLUMN deny_reason TEXT;
      ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE invites ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE invites ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0;
      UPDATE invites SET use_count = 1 WHERE used_at IS NOT NULL;
      CREATE TABLE invite_uses (
        id TEXT PRIMARY KEY,
        invite_id TEXT NOT NULL,
        person_name TEXT,
        bot_id TEXT,
        device_request_id TEXT,
        used_at TEXT NOT NULL
      );
      CREATE INDEX idx_invite_uses_invite ON invite_uses (invite_id, used_at);
      CREATE INDEX idx_invite_uses_device ON invite_uses (device_request_id);
      INSERT INTO invite_uses (id, invite_id, person_name, bot_id, device_request_id, used_at) SELECT 'USE-' || id, id, NULL, used_bot_id, NULL, used_at FROM invites WHERE used_at IS NOT NULL;
    `
  },
  {
    // 会话日志（成员亲手对自己 bot 打的字，不含 AI 的回答）和每周总结。
    version: 15,
    sql: `
      CREATE TABLE prompt_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        conversation TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        text TEXT NOT NULL,
        UNIQUE (bot_id, conversation, seq)
      );
      CREATE INDEX idx_prompt_log_at ON prompt_log (at);
      CREATE INDEX idx_prompt_log_owner ON prompt_log (owner, at);
      CREATE TABLE prompt_summaries (
        week TEXT PRIMARY KEY,
        week_start TEXT NOT NULL,
        week_end TEXT NOT NULL,
        method TEXT NOT NULL CHECK (method IN ('ai','stats')),
        prompt_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        overview TEXT NOT NULL,
        people_json TEXT NOT NULL
      );
    `
  },
  {
    // 客户端类型（ds-bot | claude-code | codex | other）：设备码登录时自报，批准时写进 bot 记录；老数据都是 ds-bot。
    version: 16,
    sql: `
      ALTER TABLE bots ADD COLUMN client_kind TEXT NOT NULL DEFAULT 'ds-bot';
      ALTER TABLE device_requests ADD COLUMN client_kind TEXT NOT NULL DEFAULT 'ds-bot';
    `
  },
  {
    // 服务令牌的角色清单（--roles：能领哪类接力交接）。老令牌是 NULL，读出来当作等于 types。
    version: 17,
    sql: `
      ALTER TABLE services ADD COLUMN roles_json TEXT;
    `
  },
  {
    // 0.7.0：服务令牌能力（report / bridge）；来源系统上报的工作项和节点。
    version: 18,
    sql: `
      ALTER TABLE services ADD COLUMN caps_json TEXT;
      CREATE TABLE report_items (
        work_item TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        project TEXT,
        repo TEXT,
        owner TEXT,
        external_id TEXT,
        external_url TEXT,
        admin_url TEXT,
        links_json TEXT NOT NULL,
        reported_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        live_at TEXT,
        live_by TEXT
      );
      CREATE TABLE report_nodes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        work_item TEXT NOT NULL,
        stage TEXT NOT NULL,
        state TEXT NOT NULL,
        round INTEGER NOT NULL,
        note TEXT,
        at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        by_service TEXT NOT NULL,
        UNIQUE (work_item, stage, state, round)
      );
      CREATE INDEX idx_report_nodes_item ON report_nodes (work_item, at, seq);
    `
  },
  {
    // 0.7.0：「需要人」的事件日志（给钉钉桥拉，游标 = seq）。
    version: 19,
    sql: `
      CREATE TABLE relay_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        urgency TEXT NOT NULL,
        repo TEXT,
        work_item TEXT,
        body_json TEXT NOT NULL
      );
      CREATE INDEX idx_relay_events_at ON relay_events (at);
      CREATE INDEX idx_relay_events_item ON relay_events (work_item, seq);
    `
  },
  {
    // 团队记忆的适用范围（scope，JSON，空 = 全队）和 bot 的仓库手动配置。
    version: 20,
    sql: `
      ALTER TABLE team_memory_proposals ADD COLUMN scope_json TEXT;
      ALTER TABLE team_memory_entries ADD COLUMN scope_json TEXT;
      CREATE TABLE bot_repo_overrides (
        bot_id TEXT NOT NULL,
        repo TEXT NOT NULL,
        mode TEXT NOT NULL,
        by TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (bot_id, repo)
      );
    `
  },
  {
    // 0.9.1：仓库交付卡。每行是一张卡的一个版本，版本只增不改；每个仓库最多一个生效版本、最多一份没走完的草稿。
    version: 21,
    sql: `
      CREATE TABLE delivery_cards (
        repo TEXT NOT NULL,
        rev INTEGER NOT NULL,
        status TEXT NOT NULL,
        base_rev INTEGER,
        content_json TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (repo, rev)
      );
      CREATE UNIQUE INDEX idx_delivery_cards_active ON delivery_cards (repo) WHERE status = 'active';
      CREATE UNIQUE INDEX idx_delivery_cards_open ON delivery_cards (repo) WHERE status IN ('checking', 'ready', 'failed');
      CREATE INDEX idx_delivery_cards_status ON delivery_cards (status);
    `
  },
  {
    // 1.0.0：任务树（总管、子任务、事件）和 lead 角色。21 号是交付卡（0.9.1）。
    version: 22,
    sql: MIGRATION_1_0_SQL_L4
  },
  {
    // 1.4.0：插件诊断（每个 bot 只存最近一份）
    version: 23,
    sql: `
      CREATE TABLE bot_diagnostics (
        bot_id TEXT PRIMARY KEY,
        reported_at TEXT NOT NULL,
        report_json TEXT NOT NULL
      );
    `
  },
  {
    // 会话日志加 AI 回复（精简版）：role（user | assistant，老记录都是 user）、session_id（DS Bot 的会话编号，老记录空，按 conversation 聚合）、
    // tools（assistant 记录的工具名行）。唯一键要多一个 role（assistant 记录的 seq = 这一轮开头那条人的话的 seq），SQLite 改不了约束，所以重建表并原样搬数据（id 不变）。
    version: 24,
    sql: `
      CREATE TABLE prompt_log_v24 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        conversation TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        text TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','assistant')),
        session_id TEXT,
        tools TEXT,
        UNIQUE (bot_id, conversation, seq, role)
      );
      INSERT INTO prompt_log_v24 (id, bot_id, owner, conversation, seq, at, received_at, text) SELECT id, bot_id, owner, conversation, seq, at, received_at, text FROM prompt_log;
      DROP TABLE prompt_log;
      ALTER TABLE prompt_log_v24 RENAME TO prompt_log;
      CREATE INDEX idx_prompt_log_at ON prompt_log (at);
      CREATE INDEX idx_prompt_log_owner ON prompt_log (owner, at);
      CREATE INDEX idx_prompt_log_role_at ON prompt_log (role, at);
      CREATE INDEX idx_prompt_log_session ON prompt_log (session_id, at);
      CREATE INDEX idx_prompt_log_session_key ON prompt_log (COALESCE(session_id, conversation), bot_id, at);
    `
  }
]

type Wrap = <T>(work: () => T) => Promise<T>

interface RawService {
  name: string
  types_json: string
  roles_json: string | null
  caps_json: string | null
  created_at: string
  revoked_at: string | null
}
const serviceOf = (r: RawService): ServiceRow => {
  const types = JSON.parse(r.types_json) as string[]
  return { name: r.name, types, roles: r.roles_json ? (JSON.parse(r.roles_json) as string[]) : types, caps: r.caps_json ? (JSON.parse(r.caps_json) as string[]) : [], createdAt: r.created_at, revokedAt: r.revoked_at }
}

interface RawBot {
  id: string
  owner: string
  role: string
  trust: string
  status: string
  created_at: string
  expires_at: string | null
  revoked_at: string | null
  last_seen_at: string | null
  client_name: string | null
  client_version: string | null
  protocol_version: string | null
  display_name: string | null
  description: string | null
  disabled_at: string | null
  avatar: string | null
  client_kind: string | null
}

const toBot = (r: RawBot): BotRow => ({
  id: r.id,
  owner: r.owner,
  role: r.role as BotRow['role'],
  trust: r.trust as BotRow['trust'],
  status: r.status as BotRow['status'],
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
  lastSeenAt: r.last_seen_at,
  clientName: r.client_name,
  clientVersion: r.client_version,
  protocolVersion: r.protocol_version,
  displayName: r.display_name,
  description: r.description,
  avatar: r.avatar ?? null,
  disabledAt: r.disabled_at ?? null,
  clientKind: (r.client_kind ?? 'ds-bot') as BotRow['clientKind']
})

/** MessageRecord 字段 → 列名（update 只允许改这里列出的列）。 */
const MESSAGE_COLUMNS: Record<keyof Omit<MessageRecord, 'seq' | 'id'>, string> = {
  sender: 'sender',
  recipient: 'recipient',
  toSpec: 'to_spec',
  kind: 'kind',
  workItem: 'work_item',
  refs: 'refs',
  body: 'body',
  hop: 'hop',
  deadline: 'deadline',
  replyTo: 'reply_to',
  causedBy: 'caused_by',
  createdAt: 'created_at',
  status: 'status',
  attempts: 'attempts',
  availableAt: 'available_at',
  claimedUntil: 'claimed_until',
  lastError: 'last_error',
  ringCount: 'ring_count',
  nextRingAt: 'next_ring_at',
  expiresAt: 'expires_at',
  deliveredAt: 'delivered_at',
  ackedAt: 'acked_at',
  deadAt: 'dead_at',
  answeredAt: 'answered_at',
  pairKey: 'pair_key',
  wiKey: 'wi_key',
  idempotencyKey: 'idempotency_key',
  broadcastId: 'broadcast_id'
}

type RawMessage = Record<string, string | number | null>

const toMessage = (r: RawMessage): MessageRecord =>
  ({
    seq: Number(r.seq),
    id: r.id,
    sender: r.sender,
    recipient: r.recipient,
    toSpec: r.to_spec,
    kind: r.kind,
    workItem: r.work_item,
    refs: JSON.parse(String(r.refs)) as string[],
    body: r.body,
    hop: Number(r.hop),
    deadline: r.deadline,
    replyTo: r.reply_to,
    causedBy: r.caused_by,
    createdAt: r.created_at,
    status: r.status,
    attempts: Number(r.attempts),
    availableAt: r.available_at,
    claimedUntil: r.claimed_until,
    lastError: r.last_error,
    ringCount: Number(r.ring_count),
    nextRingAt: r.next_ring_at,
    expiresAt: r.expires_at,
    deliveredAt: r.delivered_at,
    ackedAt: r.acked_at,
    deadAt: r.dead_at,
    answeredAt: r.answered_at,
    pairKey: r.pair_key,
    wiKey: r.wi_key,
    idempotencyKey: r.idempotency_key,
    broadcastId: r.broadcast_id ?? null
  }) as MessageRecord

const isUnique = (error: unknown): boolean => /UNIQUE constraint failed/i.test((error as Error).message)

class SqliteBots implements BotRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(bot: BotRow, tokenHash: string): Promise<void> {
    return this.wrap(() => {
      try {
        this.db
          .prepare('INSERT INTO bots (id, owner, role, trust, token_hash, status, created_at, expires_at, display_name, description, avatar, client_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(bot.id, bot.owner, bot.role, bot.trust, tokenHash, bot.status, bot.createdAt, bot.expiresAt, bot.displayName, bot.description, bot.avatar, bot.clientKind)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('bots')
        throw error
      }
    })
  }
  get(id: string): Promise<BotRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM bots WHERE id = ?').get(id) as RawBot | undefined
      return r ? toBot(r) : undefined
    })
  }
  getByTokenHash(tokenHash: string): Promise<BotRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM bots WHERE token_hash = ?').get(tokenHash) as RawBot | undefined
      return r ? toBot(r) : undefined
    })
  }
  getByRetiredTokenHash(tokenHash: string, nowIso: string): Promise<BotRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT b.* FROM retired_tokens r JOIN bots b ON b.id = r.bot_id WHERE r.token_hash = ? AND r.valid_until > ?').get(tokenHash, nowIso) as RawBot | undefined
      return r ? toBot(r) : undefined
    })
  }
  replaceToken(id: string, newHash: string, opts: { expectedHash?: string; retireOldUntil: string | null; expiresAt: string | null; nowIso: string }): Promise<boolean> {
    return this.wrap(() => {
      const cur = this.db.prepare('SELECT token_hash FROM bots WHERE id = ?').get(id) as { token_hash: string } | undefined
      if (!cur || (opts.expectedHash && cur.token_hash !== opts.expectedHash)) return false
      try {
        this.db.prepare('UPDATE bots SET token_hash = ?, expires_at = ? WHERE id = ?').run(newHash, opts.expiresAt, id)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('bots')
        throw error
      }
      this.db.prepare('DELETE FROM retired_tokens WHERE bot_id = ?').run(id) // 宽限令牌最多留一个：更早的一并作废，已过期的也顺手清掉
      if (opts.retireOldUntil) this.db.prepare('INSERT INTO retired_tokens (token_hash, bot_id, valid_until) VALUES (?, ?, ?)').run(cur.token_hash, id, opts.retireOldUntil)
      return true
    })
  }
  list(): Promise<BotRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM bots ORDER BY created_at, id').all() as unknown as RawBot[]).map(toBot))
  }
  revoke(id: string, at: string): Promise<void> {
    return this.wrap(() => void this.db.prepare("UPDATE bots SET status = 'revoked', revoked_at = ? WHERE id = ?").run(at, id))
  }
  setDisabled(id: string, at: string | null): Promise<void> {
    return this.wrap(() => void this.db.prepare('UPDATE bots SET disabled_at = ? WHERE id = ?').run(at, id))
  }
  setRole(id: string, role: string): Promise<void> {
    return this.wrap(() => void this.db.prepare('UPDATE bots SET role = ? WHERE id = ?').run(role, id))
  }
  setClientKind(id: string, kind: BotRow['clientKind']): Promise<void> {
    return this.wrap(() => void this.db.prepare('UPDATE bots SET client_kind = ? WHERE id = ?').run(kind, id))
  }
  setProfile(id: string, patch: { displayName?: string | null; description?: string | null; avatar?: string | null }): Promise<void> {
    return this.wrap(() => {
      const cols: Array<[string, string | null]> = []
      if (patch.displayName !== undefined) cols.push(['display_name', patch.displayName])
      if (patch.description !== undefined) cols.push(['description', patch.description])
      if (patch.avatar !== undefined) cols.push(['avatar', patch.avatar])
      if (cols.length === 0) return
      this.db.prepare(`UPDATE bots SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(([, v]) => v), id)
    })
  }
  touch(id: string, at: string, client?: { name: string; version?: string; protocolVersion?: string }): Promise<void> {
    return this.wrap(() => {
      if (client) this.db.prepare('UPDATE bots SET last_seen_at = ?, client_name = ?, client_version = ?, protocol_version = ? WHERE id = ?').run(at, client.name, client.version ?? null, client.protocolVersion ?? null, id)
      else this.db.prepare('UPDATE bots SET last_seen_at = ? WHERE id = ?').run(at, id)
    })
  }
}

class SqliteLeases implements LeaseRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  get(botId: string): Promise<LeaseRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT instance, acquired_at, expires_at FROM leases WHERE bot_id = ?').get(botId) as { instance: string; acquired_at: string; expires_at: number } | undefined
      return r ? { botId, instance: r.instance, acquiredAt: r.acquired_at, expiresAt: Number(r.expires_at) } : undefined
    })
  }
  put(lease: LeaseRow): Promise<void> {
    return this.wrap(
      () =>
        void this.db
          .prepare('INSERT INTO leases (bot_id, instance, acquired_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET instance = excluded.instance, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at')
          .run(lease.botId, lease.instance, lease.acquiredAt, lease.expiresAt)
    )
  }
  delete(botId: string, instance?: string): Promise<boolean> {
    return this.wrap(() => {
      const r = instance ? this.db.prepare('DELETE FROM leases WHERE bot_id = ? AND instance = ?').run(botId, instance) : this.db.prepare('DELETE FROM leases WHERE bot_id = ?').run(botId)
      return Number(r.changes) > 0
    })
  }
}

interface RawBroadcast {
  id: string
  title: string | null
  body: string
  priority: string
  require_ack: number
  target_json: string
  created_by: string
  created_at: string
}
const toBroadcast = (r: RawBroadcast): BroadcastRow => ({ id: r.id, title: r.title, body: r.body, priority: r.priority as BroadcastRow['priority'], requireAck: Number(r.require_ack) === 1, target: JSON.parse(r.target_json) as BroadcastTarget, createdBy: r.created_by, createdAt: r.created_at })

class SqliteBroadcasts implements BroadcastRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(b: BroadcastRow, recipients: BroadcastRecipientRow[]): Promise<void> {
    return this.wrap(() => {
      this.db.prepare('INSERT INTO broadcasts (id, title, body, priority, require_ack, target_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(b.id, b.title, b.body, b.priority, b.requireAck ? 1 : 0, JSON.stringify(b.target), b.createdBy, b.createdAt)
      const stmt = this.db.prepare('INSERT INTO broadcast_recipients (broadcast_id, bot_id, message_id, skipped) VALUES (?, ?, ?, ?)')
      for (const r of recipients) stmt.run(r.broadcastId, r.botId, r.messageId, r.skipped)
    })
  }
  get(id: string): Promise<BroadcastRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(id) as RawBroadcast | undefined
      return r ? toBroadcast(r) : undefined
    })
  }
  getMany(ids: readonly string[]): Promise<BroadcastRow[]> {
    return this.wrap(() => (ids.length === 0 ? [] : (this.db.prepare(`SELECT * FROM broadcasts WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as unknown as RawBroadcast[]).map(toBroadcast)))
  }
  list(limit: number): Promise<BroadcastRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM broadcasts ORDER BY seq DESC LIMIT ?').all(limit) as unknown as RawBroadcast[]).map(toBroadcast))
  }
  recipients(broadcastId: string): Promise<BroadcastRecipientRow[]> {
    return this.wrap(() =>
      (this.db.prepare('SELECT * FROM broadcast_recipients WHERE broadcast_id = ? ORDER BY bot_id').all(broadcastId) as unknown as Array<{ broadcast_id: string; bot_id: string; message_id: string | null; skipped: string | null }>).map(r => ({
        broadcastId: r.broadcast_id,
        botId: r.bot_id,
        messageId: r.message_id,
        skipped: r.skipped === 'paused' ? 'paused' : null
      }))
    )
  }
  updateRecipient(broadcastId: string, botId: string, patch: Partial<Pick<BroadcastRecipientRow, 'messageId' | 'skipped'>>): Promise<void> {
    return this.wrap(() => {
      if ('messageId' in patch) this.db.prepare('UPDATE broadcast_recipients SET message_id = ? WHERE broadcast_id = ? AND bot_id = ?').run(patch.messageId ?? null, broadcastId, botId)
      if ('skipped' in patch) this.db.prepare('UPDATE broadcast_recipients SET skipped = ? WHERE broadcast_id = ? AND bot_id = ?').run(patch.skipped ?? null, broadcastId, botId)
    })
  }
}

class SqliteMessages implements MessageRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }

  private many(sql: string, ...params: Array<string | number>): MessageRecord[] {
    return (this.db.prepare(sql).all(...params) as unknown as RawMessage[]).map(toMessage)
  }

  insert(m: NewMessage): Promise<MessageRecord> {
    return this.wrap(() => {
      let seq: number
      try {
        const r = this.db
          .prepare(
            `INSERT INTO messages (id, sender, recipient, to_spec, kind, work_item, refs, body, hop, deadline, reply_to, caused_by, created_at, status, attempts, available_at, claimed_until,
               last_error, ring_count, next_ring_at, expires_at, delivered_at, acked_at, dead_at, answered_at, pair_key, wi_key, idempotency_key, broadcast_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(m.id, m.sender, m.recipient, m.toSpec, m.kind, m.workItem, JSON.stringify(m.refs), m.body, m.hop, m.deadline, m.replyTo, m.causedBy, m.createdAt, m.status, m.attempts, m.availableAt, m.claimedUntil, m.lastError, m.ringCount, m.nextRingAt, m.expiresAt, m.deliveredAt, m.ackedAt, m.deadAt, m.answeredAt, m.pairKey, m.wiKey, m.idempotencyKey, m.broadcastId)
        seq = Number(r.lastInsertRowid)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('messages')
        throw error
      }
      return { ...m, seq }
    })
  }

  get(id: string): Promise<MessageRecord | undefined> {
    return this.wrap(() => this.many('SELECT * FROM messages WHERE id = ?', id)[0])
  }

  findByIdempotencyKey(sender: string, toSpec: string, key: string): Promise<MessageRecord | undefined> {
    return this.wrap(() => this.many('SELECT * FROM messages WHERE sender = ? AND to_spec = ? AND idempotency_key = ?', sender, toSpec, key)[0])
  }

  update(id: string, patch: Partial<Omit<MessageRecord, 'seq' | 'id'>>): Promise<void> {
    return this.wrap(() => {
      const entries = Object.entries(patch) as Array<[keyof typeof MESSAGE_COLUMNS, unknown]>
      if (entries.length === 0) return
      for (const [key] of entries) if (!(key in MESSAGE_COLUMNS)) throw new Error(`不能更新的字段：${String(key)}`)
      const sets = entries.map(([key]) => `${MESSAGE_COLUMNS[key]} = ?`).join(', ')
      const values = entries.map(([key, value]) => (key === 'refs' ? JSON.stringify(value) : (value as string | number | null)))
      this.db.prepare(`UPDATE messages SET ${sets} WHERE id = ?`).run(...values, id)
    })
  }

  // SQLite 一次只有一个写事务（BEGIN IMMEDIATE），所以这里不需要行锁；MySQL 实现要加 FOR UPDATE SKIP LOCKED。
  listClaimable(recipient: string, nowIso: string, limit: number, onlyFromAdminOrSystem = false): Promise<MessageRecord[]> {
    return this.wrap(() =>
      this.many(
        `SELECT * FROM messages WHERE recipient = ? AND ((status = 'pending' AND available_at <= ?) OR (status = 'claimed' AND claimed_until <= ?))${onlyFromAdminOrSystem ? " AND (sender = 'system' OR sender LIKE 'admin:%')" : ''} ORDER BY seq LIMIT ?`,
        recipient,
        nowIso,
        nowIso,
        limit
      )
    )
  }

  listByRecipient(recipient: string, statuses: readonly MessageStatus[], limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many(`SELECT * FROM messages WHERE recipient = ? AND status IN (${statuses.map(() => '?').join(',')}) ORDER BY seq LIMIT ?`, recipient, ...statuses, limit))
  }

  listByBroadcast(broadcastId: string): Promise<MessageRecord[]> {
    return this.wrap(() => this.many('SELECT * FROM messages WHERE broadcast_id = ? ORDER BY seq', broadcastId))
  }

  listByStatus(status: MessageStatus, limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many('SELECT * FROM messages WHERE status = ? ORDER BY seq LIMIT ?', status, limit))
  }

  listDueForRing(nowIso: string, limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many("SELECT * FROM messages WHERE status = 'pending' AND available_at <= ? AND next_ring_at IS NOT NULL AND next_ring_at <= ? ORDER BY seq LIMIT ?", nowIso, nowIso, limit))
  }

  listClaimTimedOut(nowIso: string, minAttempts: number, limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many("SELECT * FROM messages WHERE status = 'claimed' AND claimed_until <= ? AND attempts >= ? ORDER BY seq LIMIT ?", nowIso, minAttempts, limit))
  }

  listAsksPastDeadline(nowIso: string): Promise<MessageRecord[]> {
    return this.wrap(() => this.many("SELECT * FROM messages WHERE kind = 'ask' AND deadline IS NOT NULL AND deadline <= ? AND answered_at IS NULL AND status IN ('pending','claimed','acked') ORDER BY seq", nowIso))
  }

  listUnclaimedPastRetention(nowIso: string, limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many("SELECT * FROM messages WHERE status = 'pending' AND expires_at <= ? ORDER BY seq LIMIT ?", nowIso, limit))
  }

  search(f: MessageSearch): Promise<MessageRecord[]> {
    return this.wrap(() => {
      const where: string[] = []
      const params: Array<string | number> = []
      if (f.bot) {
        where.push('(sender = ? OR recipient = ?)')
        params.push(`bot:${f.bot}`, `bot:${f.bot}`)
      }
      if (f.toPerson === true) where.push("recipient LIKE 'person:%'")
      else if (f.toPerson) (where.push('recipient = ?'), params.push(`person:${f.toPerson}`))
      if (f.unread) where.push("status != 'acked'")
      if (f.workItem) (where.push('work_item = ?'), params.push(f.workItem))
      if (f.kind) (where.push('kind = ?'), params.push(f.kind))
      if (f.status) (where.push('status = ?'), params.push(f.status))
      if (f.since) (where.push('created_at >= ?'), params.push(f.since))
      if (f.before !== undefined) (where.push('seq < ?'), params.push(f.before))
      if (f.bot && f.peer) {
        where.push('((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?))')
        params.push(`bot:${f.bot}`, `bot:${f.peer}`, `bot:${f.peer}`, `bot:${f.bot}`)
      }
      return this.many(`SELECT * FROM messages ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq ${f.order === 'asc' ? 'ASC' : 'DESC'} LIMIT ?`, ...params, f.limit)
    })
  }

  recentBySender(sender: string, sinceIso: string, limit: number): Promise<MessageRecord[]> {
    return this.wrap(() => this.many('SELECT * FROM messages WHERE sender = ? AND created_at >= ? ORDER BY seq DESC LIMIT ?', sender, sinceIso, limit))
  }

  referencedTo(sender: string, recipient: string, ref: string): Promise<boolean> {
    return this.wrap(() => this.db.prepare("SELECT 1 FROM messages WHERE sender = ? AND recipient = ? AND status != 'withdrawn' AND instr(refs, ?) > 0 LIMIT 1").get(sender, recipient, JSON.stringify(ref)) !== undefined)
  }

  withdrawPendingBySender(sender: string, reason: string): Promise<MessageRecord[]> {
    return this.wrap(() => {
      const rows = this.many("SELECT * FROM messages WHERE sender = ? AND status = 'pending'", sender)
      if (rows.length) this.db.prepare("UPDATE messages SET status = 'withdrawn', last_error = ?, next_ring_at = NULL WHERE sender = ? AND status = 'pending'").run(reason, sender)
      return rows.map(m => ({ ...m, status: 'withdrawn' as const, lastError: reason, nextRingAt: null }))
    })
  }

  countByStatus(): Promise<Record<MessageStatus, number>> {
    return this.wrap(() => {
      const out = Object.fromEntries(MESSAGE_STATUSES.map(s => [s, 0])) as Record<MessageStatus, number>
      for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM messages GROUP BY status').all() as unknown as Array<{ status: MessageStatus; n: number }>) out[r.status] = Number(r.n)
      return out
    })
  }

  wakeupCounts(sinceIso: string, recipient?: string): Promise<Map<string, number>> {
    return this.wrap(() => {
      const where = `recipient LIKE 'bot:%' AND attempts > 0 AND COALESCE(delivered_at, created_at) >= ?${recipient ? ' AND recipient = ?' : ''}`
      const rows = this.db.prepare(`SELECT recipient, SUM(attempts) AS n FROM messages WHERE ${where} GROUP BY recipient`).all(...(recipient ? [sinceIso, recipient] : [sinceIso])) as unknown as Array<{ recipient: string; n: number }>
      return new Map(rows.map(r => [r.recipient, Number(r.n)]))
    })
  }

  countPair(pairKey: string, wiKey: string, sinceIso?: string): Promise<number> {
    return this.wrap(() => {
      const row = (
        sinceIso === undefined
          ? this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE pair_key = ? AND wi_key = ?').get(pairKey, wiKey)
          : this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE pair_key = ? AND wi_key = ? AND created_at >= ?').get(pairKey, wiKey, sinceIso)
      ) as { n: number }
      return Number(row.n)
    })
  }

  rekeyPair(pairKey: string, wiKey: string, newWiKey: string): Promise<void> {
    return this.wrap(() => void this.db.prepare('UPDATE messages SET wi_key = ? WHERE pair_key = ? AND wi_key = ?').run(newWiKey, pairKey, wiKey))
  }

  getBreaker(pairKey: string, wiKey: string): Promise<BreakerRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT opened_at FROM breakers WHERE pair_key = ? AND wi_key = ?').get(pairKey, wiKey) as { opened_at: string } | undefined
      return r ? { pairKey, workItem: wiKey, openedAt: r.opened_at } : undefined
    })
  }

  openBreaker(row: BreakerRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT OR IGNORE INTO breakers (pair_key, wi_key, opened_at) VALUES (?, ?, ?)').run(row.pairKey, row.workItem, row.openedAt))
  }

  listBreakers(): Promise<BreakerRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT pair_key, wi_key, opened_at FROM breakers ORDER BY opened_at').all() as unknown as Array<{ pair_key: string; wi_key: string; opened_at: string }>).map(r => ({ pairKey: r.pair_key, workItem: r.wi_key, openedAt: r.opened_at })))
  }

  deleteBreaker(pairKey: string, wiKey: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM breakers WHERE pair_key = ? AND wi_key = ?').run(pairKey, wiKey).changes) > 0)
  }
}

class SqliteJournal implements JournalRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(row: { botId: string; rowId: string; rowTime: string | null; op: string; file: string | null; rowJson: string; receivedAt: string }): Promise<boolean> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO memory_journal (bot_id, row_id, row_time, op, file, row_json, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.botId, row.rowId, row.rowTime, row.op, row.file, row.rowJson, row.receivedAt)
        return true
      } catch (error) {
        if (isUnique(error)) return false
        throw error
      }
    })
  }
  since(botId: string, seq: number, limit: number): Promise<Array<{ seq: number; row: JournalRow }>> {
    return this.wrap(() =>
      (this.db.prepare('SELECT seq, row_json FROM memory_journal WHERE bot_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(botId, seq, limit) as unknown as Array<{ seq: number; row_json: string }>).map(r => ({
        seq: Number(r.seq),
        row: JSON.parse(r.row_json) as JournalRow
      }))
    )
  }
  count(botId: string): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COUNT(*) AS n FROM memory_journal WHERE bot_id = ?').get(botId) as { n: number }).n))
  }
}


/** 一个会话的编号：新记录用 session_id，老记录（没有）用 conversation。 */
const SESSION_KEY = 'COALESCE(session_id, conversation)'
/** 「一次聊天」切段的默认间隔：30 分钟。 */
const DEFAULT_GAP_MS = 30 * 60_000
/**
 * 把记录按（bot、会话编号）分区、按时间排好（同一时间：人的话在前，再按 seq、id），相邻两条间隔超过 ? 毫秒就开新的一段：
 * LAG 取上一条的时间，SUM 累计段号，FIRST_VALUE 取这一段第一条记录的 id（segmentId = 会话编号#这个 id）。时间用整数毫秒算（at 一律是 24 位 ISO，毫秒在第 21～23 位），边界不会有浮点误差。
 * where：筛哪些记录（含 WHERE）；mark：每条记录的 m 标记（segments 用来判断「这一段有没有命中筛选」，别处写 1）。参数顺序：where 的参数、（mark 里的参数在 where 之前）、间隔毫秒。
 */
const SEGMENT_CTE = (where: string, mark: string): string => `WITH r AS (
    SELECT id, bot_id, owner, conversation, seq, at, received_at, text, role, session_id, tools, ${SESSION_KEY} AS sid,
           CAST(strftime('%s', at) AS INTEGER) * 1000 + CAST(substr(at, 21, 3) AS INTEGER) AS ms,
           CASE role WHEN 'user' THEN 0 ELSE 1 END AS rr, ${mark} AS m
    FROM prompt_log${where}
  ), g AS (
    SELECT r.*, CASE WHEN LAG(ms) OVER w IS NULL OR ms - LAG(ms) OVER w > ? THEN 1 ELSE 0 END AS brk FROM r
    WINDOW w AS (PARTITION BY bot_id, sid ORDER BY at, rr, seq, id)
  ), s AS (
    SELECT g.*, SUM(brk) OVER (PARTITION BY bot_id, sid ORDER BY at, rr, seq, id) AS seg FROM g
  ), t AS (
    SELECT s.*, FIRST_VALUE(id) OVER (PARTITION BY bot_id, sid, seg ORDER BY at, rr, seq, id) AS first_id FROM s
  )`

class SqlitePrompts implements PromptRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  private static of(r: Record<string, string | number | null>): PromptRecord {
    return { id: Number(r.id), botId: String(r.bot_id), owner: String(r.owner), conversation: String(r.conversation), seq: Number(r.seq), at: String(r.at), receivedAt: String(r.received_at), text: String(r.text), role: r.role === 'assistant' ? 'assistant' : 'user', sessionId: r.session_id === null || r.session_id === undefined ? null : String(r.session_id), tools: r.tools === null || r.tools === undefined ? null : String(r.tools) }
  }
  insert(row: PromptRow): Promise<boolean> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO prompt_log (bot_id, owner, conversation, seq, at, received_at, text, role, session_id, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(row.botId, row.owner, row.conversation, row.seq, row.at, row.receivedAt, row.text, row.role ?? 'user', row.sessionId ?? null, row.tools ?? null)
        return true
      } catch (error) {
        if (isUnique(error)) return false
        throw error
      }
    })
  }
  recentByBot(botId: string, limit: number, role?: PromptRole): Promise<PromptRecord[]> {
    return this.wrap(() => (this.db.prepare(`SELECT * FROM prompt_log WHERE bot_id = ?${role ? ' AND role = ?' : ''} ORDER BY at DESC, id DESC LIMIT ?`).all(...(role ? [botId, role, limit] : [botId, limit])) as Array<Record<string, string | number>>).map(SqlitePrompts.of))
  }
  private static where(f: { owner?: string; bot?: string; since?: string; until?: string; q?: string; id?: number; role?: PromptRole; session?: string }): { sql: string; args: Array<string | number> } {
    const parts: string[] = []
    const args: Array<string | number> = []
    if (f.id !== undefined) (parts.push('id = ?'), args.push(f.id))
    if (f.owner !== undefined) (parts.push('owner = ?'), args.push(f.owner))
    if (f.bot !== undefined) (parts.push('bot_id = ?'), args.push(f.bot))
    if (f.role !== undefined) (parts.push('role = ?'), args.push(f.role))
    if (f.session !== undefined) (parts.push(`${SESSION_KEY} = ?`), args.push(f.session))
    if (f.since !== undefined) (parts.push('at >= ?'), args.push(f.since))
    if (f.until !== undefined) (parts.push('at < ?'), args.push(f.until))
    if (f.q) (parts.push("text LIKE ? ESCAPE '\\'"), args.push(`%${f.q.replace(/[\\%_]/g, c => `\\${c}`)}%`))
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', args }
  }
  search(filter: PromptFilter): Promise<PromptRecord[]> {
    return this.wrap(() => {
      const w = SqlitePrompts.where(filter)
      return (this.db.prepare(`SELECT * FROM prompt_log${w.sql} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...w.args, filter.limit, filter.offset ?? 0) as Array<Record<string, string | number>>).map(SqlitePrompts.of)
    })
  }
  listRange(sinceIso: string, untilIso: string, limit: number): Promise<PromptRecord[]> {
    return this.wrap(() => (this.db.prepare("SELECT * FROM prompt_log WHERE role = 'user' AND at >= ? AND at < ? ORDER BY at, id LIMIT ?").all(sinceIso, untilIso, limit) as Array<Record<string, string | number>>).map(SqlitePrompts.of))
  }
  countByOwner(filter: { since?: string; until?: string }): Promise<PromptOwnerCount[]> {
    return this.wrap(() => {
      const w = SqlitePrompts.where({ ...filter, role: 'user' })
      return (this.db.prepare(`SELECT owner, COUNT(*) AS n, MAX(at) AS last_at FROM prompt_log${w.sql} GROUP BY owner ORDER BY n DESC, owner`).all(...w.args) as unknown as Array<{ owner: string; n: number; last_at: string }>).map(r => ({ owner: r.owner, count: Number(r.n), lastAt: r.last_at }))
    })
  }
  purgeBefore(beforeIso: string, role?: PromptRole): Promise<number> {
    return this.wrap(() => Number((role ? this.db.prepare('DELETE FROM prompt_log WHERE role = ? AND at < ?').run(role, beforeIso) : this.db.prepare('DELETE FROM prompt_log WHERE at < ?').run(beforeIso)).changes))
  }
  sessions(filter: Omit<PromptFilter, 'id' | 'role' | 'session'>): Promise<PromptSessionRow[]> {
    return this.wrap(() => {
      const w = SqlitePrompts.where(filter)
      const sql = `WITH hit AS (SELECT DISTINCT bot_id, ${SESSION_KEY} AS sid FROM prompt_log${w.sql})
        SELECT p.bot_id AS bot_id, hit.sid AS sid, MAX(p.owner) AS owner, MIN(p.at) AS first_at, MAX(p.at) AS last_at,
               SUM(CASE WHEN p.role = 'user' THEN 1 ELSE 0 END) AS users, SUM(CASE WHEN p.role = 'assistant' THEN 1 ELSE 0 END) AS assistants
        FROM prompt_log p JOIN hit ON hit.bot_id = p.bot_id AND hit.sid = COALESCE(p.session_id, p.conversation)
        GROUP BY p.bot_id, hit.sid ORDER BY last_at DESC, p.bot_id, hit.sid LIMIT ? OFFSET ?`
      return (this.db.prepare(sql).all(...w.args, filter.limit, filter.offset ?? 0) as unknown as Array<{ bot_id: string; sid: string; owner: string; first_at: string; last_at: string; users: number; assistants: number }>).map(r => ({ sessionId: r.sid, botId: r.bot_id, owner: r.owner, firstAt: r.first_at, lastAt: r.last_at, userCount: Number(r.users), assistantCount: Number(r.assistants) }))
    })
  }
  bySession(sessionId: string, opts: { bot?: string; limit: number; offset?: number; gapMs?: number }): Promise<Array<PromptRecord & { segmentId: string }>> {
    return this.wrap(() => {
      const w = SqlitePrompts.where({ session: sessionId, ...(opts.bot !== undefined ? { bot: opts.bot } : {}) })
      const sql = `${SEGMENT_CTE(w.sql, '1')} SELECT t.*, t.sid || '#' || t.first_id AS segment_id FROM t ORDER BY bot_id, at, rr, seq, id LIMIT ? OFFSET ?`
      return (this.db.prepare(sql).all(...w.args, opts.gapMs ?? DEFAULT_GAP_MS, opts.limit, opts.offset ?? 0) as Array<Record<string, string | number>>).map(r => ({ ...SqlitePrompts.of(r), segmentId: String(r.segment_id) }))
    })
  }
  sessionSegments(sessionId: string, opts: { bot?: string; gapMs?: number }): Promise<Array<{ segmentId: string; botId: string; firstAt: string; lastAt: string; count: number }>> {
    return this.wrap(() => {
      const w = SqlitePrompts.where({ session: sessionId, ...(opts.bot !== undefined ? { bot: opts.bot } : {}) })
      const sql = `${SEGMENT_CTE(w.sql, '1')} SELECT bot_id, sid, first_id, MIN(at) AS first_at, MAX(at) AS last_at, COUNT(*) AS n FROM t GROUP BY bot_id, sid, first_id ORDER BY first_at, bot_id, first_id`
      return (this.db.prepare(sql).all(...w.args, opts.gapMs ?? DEFAULT_GAP_MS) as unknown as Array<{ bot_id: string; sid: string; first_id: number; first_at: string; last_at: string; n: number }>).map(r => ({ segmentId: `${r.sid}#${r.first_id}`, botId: r.bot_id, firstAt: r.first_at, lastAt: r.last_at, count: Number(r.n) }))
    })
  }
  segments(filter: Omit<PromptFilter, 'id' | 'role' | 'session'> & { gapMs?: number }): Promise<PromptSegmentRow[]> {
    return this.wrap(() => {
      // 先找出「有记录命中筛选条件」的会话（只在这些会话里切段），再给每条记录打上「自己是否命中」的标记；一段里有一条命中就返回这一段
      const w = SqlitePrompts.where(filter)
      const cond = w.sql ? w.sql.replace(/^ WHERE /, '') : '1'
      const restrict = w.sql ? ` WHERE (bot_id, ${SESSION_KEY}) IN (SELECT bot_id, ${SESSION_KEY} FROM prompt_log${w.sql})` : ''
      const args = w.sql ? [...w.args, ...w.args] : []
      const sql = `${SEGMENT_CTE(restrict, `CASE WHEN (${cond}) THEN 1 ELSE 0 END`)}
        SELECT bot_id, sid, first_id, MAX(owner) AS owner, MIN(at) AS first_at, MAX(at) AS last_at,
               SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS users, SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END) AS assistants
        FROM t GROUP BY bot_id, sid, first_id HAVING SUM(m) > 0 ORDER BY last_at DESC, bot_id, sid, first_id LIMIT ? OFFSET ?`
      return (this.db.prepare(sql).all(...args, filter.gapMs ?? DEFAULT_GAP_MS, filter.limit, filter.offset ?? 0) as unknown as Array<{ bot_id: string; sid: string; first_id: number; owner: string; first_at: string; last_at: string; users: number; assistants: number }>).map(r => ({ segmentId: `${r.sid}#${r.first_id}`, sessionId: r.sid, botId: r.bot_id, owner: r.owner, firstAt: r.first_at, lastAt: r.last_at, userCount: Number(r.users), assistantCount: Number(r.assistants) }))
    })
  }
  bySegment(sessionId: string, firstId: number, opts: { limit: number; offset?: number; gapMs?: number }): Promise<{ botId: string; rows: PromptRecord[] } | undefined> {
    return this.wrap(() => {
      const head = this.db.prepare(`SELECT bot_id FROM prompt_log WHERE id = ? AND ${SESSION_KEY} = ?`).get(firstId, sessionId) as { bot_id: string } | undefined
      if (!head) return undefined
      const w = SqlitePrompts.where({ session: sessionId, bot: head.bot_id })
      const gap = opts.gapMs ?? DEFAULT_GAP_MS
      // 这条记录必须正好是它那一段的第一条，否则这个 segmentId 已经过期（间隔改过）
      const sql = `${SEGMENT_CTE(w.sql, '1')} SELECT t.* FROM t WHERE first_id = ? ORDER BY at, rr, seq, id LIMIT ? OFFSET ?`
      const rows = this.db.prepare(sql).all(...w.args, gap, firstId, opts.limit, opts.offset ?? 0) as Array<Record<string, string | number>>
      if (rows.length === 0 && (opts.offset ?? 0) === 0) return undefined
      return { botId: head.bot_id, rows: rows.map(SqlitePrompts.of) }
    })
  }
}

class SqlitePromptSummaries implements PromptSummaryRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  private static of(r: Record<string, string | number>): PromptSummaryRow {
    return { week: String(r.week), weekStart: String(r.week_start), weekEnd: String(r.week_end), method: r.method as 'ai' | 'stats', promptCount: Number(r.prompt_count), createdAt: String(r.created_at), overview: String(r.overview), people: JSON.parse(String(r.people_json)) as PromptSummaryPerson[] }
  }
  insert(row: PromptSummaryRow): Promise<boolean> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO prompt_summaries (week, week_start, week_end, method, prompt_count, created_at, overview, people_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(row.week, row.weekStart, row.weekEnd, row.method, row.promptCount, row.createdAt, row.overview, JSON.stringify(row.people))
        return true
      } catch (error) {
        if (isUnique(error)) return false
        throw error
      }
    })
  }
  get(week: string): Promise<PromptSummaryRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM prompt_summaries WHERE week = ?').get(week) as Record<string, string | number> | undefined
      return r ? SqlitePromptSummaries.of(r) : undefined
    })
  }
  list(limit: number): Promise<PromptSummaryRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM prompt_summaries ORDER BY week DESC LIMIT ?').all(limit) as Array<Record<string, string | number>>).map(SqlitePromptSummaries.of))
  }
}

const DEVICE_COLUMNS: Record<keyof Omit<DeviceRequestRow, 'id'>, string> = {
  deviceCodeHash: 'device_code_hash',
  userCode: 'user_code',
  clientName: 'client_name',
  clientVersion: 'client_version',
  localBotId: 'local_bot_id',
  displayName: 'display_name',
  description: 'description',
  wantBotId: 'want_bot_id',
  avatar: 'avatar',
  role: 'role',
  remote: 'remote',
  createdAt: 'created_at',
  expiresAt: 'expires_at',
  status: 'status',
  decidedBy: 'decided_by',
  decidedAt: 'decided_at',
  botId: 'bot_id',
  tokenPending: 'token_pending',
  deliveredAt: 'delivered_at',
  mode: 'mode',
  applicantName: 'applicant_name',
  machine: 'machine',
  inviteId: 'invite_id',
  denyReason: 'deny_reason',
  clientKind: 'client_kind'
}

const toDevice = (r: Record<string, string | number | null>): DeviceRequestRow =>
  ({
    id: r.id,
    deviceCodeHash: r.device_code_hash,
    userCode: r.user_code,
    clientName: r.client_name,
    clientVersion: r.client_version,
    localBotId: r.local_bot_id,
    displayName: r.display_name,
    description: r.description,
    wantBotId: r.want_bot_id,
    avatar: r.avatar ?? null,
    role: r.role ?? null,
    remote: r.remote,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    status: r.status,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    botId: r.bot_id,
    tokenPending: r.token_pending,
    deliveredAt: r.delivered_at,
    mode: r.mode ?? 'cli',
    applicantName: r.applicant_name ?? null,
    machine: r.machine ?? null,
    inviteId: r.invite_id ?? null,
    denyReason: r.deny_reason ?? null,
    clientKind: r.client_kind ?? 'ds-bot'
  }) as DeviceRequestRow

class SqliteDevices implements DeviceRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(r: DeviceRequestRow): Promise<void> {
    return this.wrap(() => {
      try {
        this.db
          .prepare(
            `INSERT INTO device_requests (id, device_code_hash, user_code, client_name, client_version, local_bot_id, display_name, description, want_bot_id, avatar, role, remote, created_at, expires_at, status, decided_by, decided_at, bot_id, token_pending, delivered_at, mode, applicant_name, machine, invite_id, deny_reason, client_kind)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(r.id, r.deviceCodeHash, r.userCode, r.clientName, r.clientVersion, r.localBotId, r.displayName, r.description, r.wantBotId, r.avatar, r.role, r.remote, r.createdAt, r.expiresAt, r.status, r.decidedBy, r.decidedAt, r.botId, r.tokenPending, r.deliveredAt, r.mode, r.applicantName, r.machine, r.inviteId, r.denyReason, r.clientKind)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('device_requests')
        throw error
      }
    })
  }
  getByDeviceCodeHash(hash: string): Promise<DeviceRequestRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM device_requests WHERE device_code_hash = ?').get(hash) as Record<string, string | number | null> | undefined
      return r ? toDevice(r) : undefined
    })
  }
  getByUserCode(userCode: string): Promise<DeviceRequestRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM device_requests WHERE user_code = ?').get(userCode) as Record<string, string | number | null> | undefined
      return r ? toDevice(r) : undefined
    })
  }
  list(statuses: readonly DeviceStatus[], limit: number): Promise<DeviceRequestRow[]> {
    return this.wrap(() =>
      (this.db.prepare(`SELECT * FROM device_requests WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at, id LIMIT ?`).all(...statuses, limit) as unknown as Array<Record<string, string | number | null>>).map(toDevice)
    )
  }
  update(id: string, patch: Partial<Omit<DeviceRequestRow, 'id'>>): Promise<void> {
    return this.wrap(() => {
      const entries = Object.entries(patch) as Array<[keyof typeof DEVICE_COLUMNS, string | null]>
      if (entries.length === 0) return
      for (const [key] of entries) if (!(key in DEVICE_COLUMNS)) throw new Error(`不能更新的字段：${String(key)}`)
      this.db.prepare(`UPDATE device_requests SET ${entries.map(([k]) => `${DEVICE_COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v), id)
    })
  }
  countOpen(nowIso: string, mode?: DeviceMode): Promise<number> {
    return this.wrap(() => Number((this.db.prepare(`SELECT COUNT(*) AS n FROM device_requests WHERE status = 'pending' AND expires_at > ?${mode ? ' AND mode = ?' : ''}`).get(...(mode ? [nowIso, mode] : [nowIso])) as { n: number }).n))
  }
  purgeExpired(nowIso: string, purgeBeforeIso: string): Promise<number> {
    return this.wrap(() => {
      const cleared = Number(this.db.prepare('UPDATE device_requests SET token_pending = NULL WHERE token_pending IS NOT NULL AND expires_at <= ?').run(nowIso).changes)
      const deleted = Number(this.db.prepare('DELETE FROM device_requests WHERE expires_at <= ?').run(purgeBeforeIso).changes)
      return cleared + deleted
    })
  }
}

class SqliteAdmin implements AdminRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insertAdmin(name: string, tokenHash: string, at: string): Promise<void> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO admins (name, token_hash, created_at) VALUES (?, ?, ?)').run(name, tokenHash, at)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('admins')
        throw error
      }
    })
  }
  getAdminByTokenHash(tokenHash: string): Promise<AdminRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT name, created_at, revoked_at FROM admins WHERE token_hash = ? AND revoked_at IS NULL').get(tokenHash) as { name: string; created_at: string; revoked_at: string | null } | undefined
      return r ? { name: r.name, createdAt: r.created_at, revokedAt: r.revoked_at } : undefined
    })
  }
  listAdmins(): Promise<AdminRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT name, created_at, revoked_at FROM admins ORDER BY created_at, name').all() as Array<{ name: string; created_at: string; revoked_at: string | null }>).map(r => ({ name: r.name, createdAt: r.created_at, revokedAt: r.revoked_at })))
  }
  revokeAdmin(name: string, at: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE admins SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL').run(at, name).changes) > 0)
  }
  insertService(name: string, types: string[], tokenHash: string, at: string, roles?: string[], caps?: string[]): Promise<void> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO services (name, token_hash, types_json, created_at, roles_json, caps_json) VALUES (?, ?, ?, ?, ?, ?)').run(name, tokenHash, JSON.stringify(types), at, roles ? JSON.stringify(roles) : null, caps && caps.length ? JSON.stringify(caps) : null)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('services')
        throw error
      }
    })
  }
  getServiceByTokenHash(tokenHash: string): Promise<ServiceRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT name, types_json, roles_json, caps_json, created_at, revoked_at FROM services WHERE token_hash = ? AND revoked_at IS NULL').get(tokenHash) as RawService | undefined
      return r ? serviceOf(r) : undefined
    })
  }
  listServices(): Promise<ServiceRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT name, types_json, roles_json, caps_json, created_at, revoked_at FROM services ORDER BY created_at, name').all() as unknown as RawService[]).map(serviceOf))
  }
  rotateService(name: string, tokenHash: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE services SET token_hash = ? WHERE name = ? AND revoked_at IS NULL').run(tokenHash, name).changes) > 0)
  }
  setServiceCaps(name: string, caps: string[]): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE services SET caps_json = ? WHERE name = ? AND revoked_at IS NULL').run(caps.length ? JSON.stringify(caps) : null, name).changes) > 0)
  }
  revokeService(name: string, at: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE services SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL').run(at, name).changes) > 0)
  }
  listKill(): Promise<KillRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT scope, target, reason, by_admin, at FROM kill_switches ORDER BY at').all() as Array<{ scope: KillRow['scope']; target: string; reason: string; by_admin: string; at: string }>).map(r => ({ scope: r.scope, target: r.target, reason: r.reason, by: r.by_admin, at: r.at })))
  }
  putKill(row: KillRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO kill_switches (scope, target, reason, by_admin, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, target) DO UPDATE SET reason = excluded.reason, by_admin = excluded.by_admin, at = excluded.at').run(row.scope, row.target, row.reason, row.by, row.at))
  }
  deleteKill(scope: string, target: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM kill_switches WHERE scope = ? AND target = ?').run(scope, target).changes) > 0)
  }
  addPresence(row: PresenceRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO presence_events (bot_id, instance, event, at, reason) VALUES (?, ?, ?, ?, ?)').run(row.botId, row.instance, row.event, row.at, row.reason))
  }
  listPresence(botId: string, sinceIso?: string): Promise<PresenceRow[]> {
    return this.wrap(() =>
      (this.db.prepare(`SELECT bot_id, instance, event, at, reason FROM presence_events WHERE bot_id = ? ${sinceIso ? 'AND at >= ?' : ''} ORDER BY seq`).all(...(sinceIso ? [botId, sinceIso] : [botId])) as Array<{ bot_id: string; instance: string; event: PresenceRow['event']; at: string; reason: string | null }>).map(r => ({ botId: r.bot_id, instance: r.instance, event: r.event, at: r.at, reason: r.reason }))
    )
  }
  lastPresencePerBot(): Promise<PresenceRow[]> {
    return this.wrap(() =>
      (this.db.prepare('SELECT bot_id, instance, event, at, reason FROM presence_events WHERE seq IN (SELECT MAX(seq) FROM presence_events GROUP BY bot_id)').all() as Array<{ bot_id: string; instance: string; event: PresenceRow['event']; at: string; reason: string | null }>).map(r => ({ botId: r.bot_id, instance: r.instance, event: r.event, at: r.at, reason: r.reason }))
    )
  }
  putHealth(row: HealthRow): Promise<void> {
    const { botId, reportedAt, ...report } = row
    return this.wrap(() => void this.db.prepare('INSERT INTO bot_health (bot_id, reported_at, report_json) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET reported_at = excluded.reported_at, report_json = excluded.report_json').run(botId, reportedAt, JSON.stringify(report)))
  }
  getHealth(botId: string): Promise<HealthRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT bot_id, reported_at, report_json FROM bot_health WHERE bot_id = ?').get(botId) as { bot_id: string; reported_at: string; report_json: string } | undefined
      return r && { botId: r.bot_id, reportedAt: r.reported_at, ...(JSON.parse(r.report_json) as Omit<HealthRow, 'botId' | 'reportedAt'>) }
    })
  }
  listHealth(): Promise<HealthRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT bot_id, reported_at, report_json FROM bot_health').all() as Array<{ bot_id: string; reported_at: string; report_json: string }>).map(r => ({ botId: r.bot_id, reportedAt: r.reported_at, ...(JSON.parse(r.report_json) as Omit<HealthRow, 'botId' | 'reportedAt'>) })))
  }

  putDiagnostics(row: DiagnosticsRow): Promise<void> {
    const { botId, reportedAt, ...report } = row
    return this.wrap(() => void this.db.prepare('INSERT INTO bot_diagnostics (bot_id, reported_at, report_json) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET reported_at = excluded.reported_at, report_json = excluded.report_json').run(botId, reportedAt, JSON.stringify(report)))
  }
  getDiagnostics(botId: string): Promise<DiagnosticsRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT bot_id, reported_at, report_json FROM bot_diagnostics WHERE bot_id = ?').get(botId) as { bot_id: string; reported_at: string; report_json: string } | undefined
      return r && { botId: r.bot_id, reportedAt: r.reported_at, ...(JSON.parse(r.report_json) as Omit<DiagnosticsRow, 'botId' | 'reportedAt'>) }
    })
  }
  listDiagnostics(): Promise<DiagnosticsRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT bot_id, reported_at, report_json FROM bot_diagnostics').all() as Array<{ bot_id: string; reported_at: string; report_json: string }>).map(r => ({ botId: r.bot_id, reportedAt: r.reported_at, ...(JSON.parse(r.report_json) as Omit<DiagnosticsRow, 'botId' | 'reportedAt'>) })))
  }
  purgeDiagnostics(beforeIso: string): Promise<number> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM bot_diagnostics WHERE reported_at < ?').run(beforeIso).changes))
  }
}

class SqliteRoles implements RoleRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  private of(r: Record<string, string | number | null>): RoleRow {
    return { key: String(r.key), label: String(r.label), description: String(r.description), step: (r.step as RoleRow['step']) ?? null }
  }
  list(): Promise<RoleRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM roles ORDER BY seq').all() as unknown as Array<Record<string, string | number | null>>).map(r => this.of(r)))
  }
  get(key: string): Promise<RoleRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM roles WHERE key = ?').get(key) as Record<string, string | number | null> | undefined
      return r ? this.of(r) : undefined
    })
  }
  insert(row: RoleRow): Promise<void> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO roles (key, label, description, step) VALUES (?, ?, ?, ?)').run(row.key, row.label, row.description, row.step)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('roles')
        throw error
      }
    })
  }
  update(key: string, patch: Partial<Omit<RoleRow, 'key'>>): Promise<boolean> {
    return this.wrap(() => {
      const cols: Array<[string, string | null]> = []
      if (patch.label !== undefined) cols.push(['label', patch.label])
      if (patch.description !== undefined) cols.push(['description', patch.description])
      if (patch.step !== undefined) cols.push(['step', patch.step])
      if (cols.length === 0) return !!this.db.prepare('SELECT 1 FROM roles WHERE key = ?').get(key)
      return Number(this.db.prepare(`UPDATE roles SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE key = ?`).run(...cols.map(([, v]) => v), key).changes) > 0
    })
  }
  delete(key: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM roles WHERE key = ?').run(key).changes) > 0)
  }
}

const toRoleRequest = (r: Record<string, string | number | null>): RoleRequestRow => ({
  id: String(r.id),
  botId: String(r.bot_id),
  role: String(r.role),
  reason: (r.reason as string | null) ?? null,
  status: r.status as RoleRequestStatus,
  createdAt: String(r.created_at),
  decidedBy: (r.decided_by as string | null) ?? null,
  decidedAt: (r.decided_at as string | null) ?? null,
  decisionReason: (r.decision_reason as string | null) ?? null
})

class SqliteRoleRequests implements RoleRequestRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(r: RoleRequestRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO role_requests (id, bot_id, role, reason, status, created_at, decided_by, decided_at, decision_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, r.botId, r.role, r.reason, r.status, r.createdAt, r.decidedBy, r.decidedAt, r.decisionReason))
  }
  get(id: string): Promise<RoleRequestRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM role_requests WHERE id = ?').get(id) as Record<string, string | number | null> | undefined
      return r ? toRoleRequest(r) : undefined
    })
  }
  findPendingByBot(botId: string): Promise<RoleRequestRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare("SELECT * FROM role_requests WHERE bot_id = ? AND status = 'pending'").get(botId) as Record<string, string | number | null> | undefined
      return r ? toRoleRequest(r) : undefined
    })
  }
  update(id: string, patch: Partial<Omit<RoleRequestRow, 'id' | 'botId'>>): Promise<void> {
    return this.wrap(() => {
      const map: Record<string, string> = { role: 'role', reason: 'reason', status: 'status', createdAt: 'created_at', decidedBy: 'decided_by', decidedAt: 'decided_at', decisionReason: 'decision_reason' }
      const entries = Object.entries(patch)
      if (entries.length === 0) return
      for (const [k] of entries) if (!(k in map)) throw new Error(`不能更新的字段：${k}`)
      this.db.prepare(`UPDATE role_requests SET ${entries.map(([k]) => `${map[k]} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v as string | null), id)
    })
  }
  list(statuses: readonly RoleRequestStatus[], limit: number): Promise<RoleRequestRow[]> {
    return this.wrap(() => (this.db.prepare(`SELECT * FROM role_requests WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at, id LIMIT ?`).all(...statuses, limit) as unknown as Array<Record<string, string | number | null>>).map(toRoleRequest))
  }
}

class SqliteSettings implements SettingsRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  get(botId: string): Promise<Partial<BotSettings> | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT settings_json FROM bot_settings WHERE bot_id = ?').get(botId) as { settings_json: string } | undefined
      return r ? (JSON.parse(r.settings_json) as Partial<BotSettings>) : undefined
    })
  }
  put(botId: string, settings: Partial<BotSettings>, at: string): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO bot_settings (bot_id, settings_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at').run(botId, JSON.stringify(settings), at))
  }
  all(): Promise<Array<{ botId: string; settings: Partial<BotSettings> }>> {
    return this.wrap(() => (this.db.prepare('SELECT bot_id, settings_json FROM bot_settings').all() as unknown as Array<{ bot_id: string; settings_json: string }>).map(r => ({ botId: r.bot_id, settings: JSON.parse(r.settings_json) as Partial<BotSettings> })))
  }
}

interface RawReportItem {
  work_item: string
  title: string
  kind: string
  source: string
  project: string | null
  repo: string | null
  owner: string | null
  external_id: string | null
  external_url: string | null
  admin_url: string | null
  links_json: string
  reported_by: string
  created_at: string
  updated_at: string
  live_at: string | null
  live_by: string | null
}
const reportItemOf = (r: RawReportItem): ReportItemRow => ({
  workItem: r.work_item,
  title: r.title,
  kind: r.kind as ReportItemRow['kind'],
  source: r.source as ReportItemRow['source'],
  project: r.project,
  repo: r.repo,
  owner: r.owner,
  externalId: r.external_id,
  externalUrl: r.external_url,
  adminUrl: r.admin_url,
  links: JSON.parse(r.links_json) as ReportItemRow['links'],
  reportedBy: r.reported_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  liveAt: r.live_at,
  liveBy: r.live_by
})

class SqliteReports implements ReportRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  getItem(workItem: string): Promise<ReportItemRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM report_items WHERE work_item = ?').get(workItem) as RawReportItem | undefined
      return r ? reportItemOf(r) : undefined
    })
  }
  putItem(row: ReportItemRow): Promise<void> {
    return this.wrap(
      () =>
        void this.db
          .prepare(
            'INSERT INTO report_items (work_item, title, kind, source, project, repo, owner, external_id, external_url, admin_url, links_json, reported_by, created_at, updated_at, live_at, live_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(work_item) DO UPDATE SET title = excluded.title, project = excluded.project, repo = excluded.repo, owner = excluded.owner, external_id = excluded.external_id, external_url = excluded.external_url, admin_url = excluded.admin_url, links_json = excluded.links_json, reported_by = excluded.reported_by, updated_at = excluded.updated_at, live_at = excluded.live_at, live_by = excluded.live_by'
          )
          .run(row.workItem, row.title, row.kind, row.source, row.project, row.repo, row.owner, row.externalId, row.externalUrl, row.adminUrl, JSON.stringify(row.links), row.reportedBy, row.createdAt, row.updatedAt, row.liveAt, row.liveBy)
    )
  }
  listItems(): Promise<ReportItemRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM report_items ORDER BY created_at, work_item').all() as unknown as RawReportItem[]).map(reportItemOf))
  }
  addNode(row: Omit<ReportNodeRow, 'seq'>): Promise<{ recorded: boolean; seq: number }> {
    return this.wrap(() => {
      const r = this.db.prepare('INSERT INTO report_nodes (work_item, stage, state, round, note, at, received_at, by_service) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(work_item, stage, state, round) DO NOTHING').run(row.workItem, row.stage, row.state, row.round, row.note, row.at, row.receivedAt, row.by)
      if (Number(r.changes) > 0) return { recorded: true, seq: Number(r.lastInsertRowid) }
      const cur = this.db.prepare('SELECT seq FROM report_nodes WHERE work_item = ? AND stage = ? AND state = ? AND round = ?').get(row.workItem, row.stage, row.state, row.round) as { seq: number }
      return { recorded: false, seq: Number(cur.seq) }
    })
  }
  listNodes(workItem: string): Promise<ReportNodeRow[]> {
    return this.wrap(() =>
      (this.db.prepare('SELECT seq, work_item, stage, state, round, note, at, received_at, by_service FROM report_nodes WHERE work_item = ? ORDER BY at, seq').all(workItem) as Array<{ seq: number; work_item: string; stage: string; state: string; round: number; note: string | null; at: string; received_at: string; by_service: string }>).map(r => ({ seq: Number(r.seq), workItem: r.work_item, stage: r.stage, state: r.state, round: Number(r.round), note: r.note, at: r.at, receivedAt: r.received_at, by: r.by_service }))
    )
  }
  countNodes(workItem: string): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COUNT(*) AS n FROM report_nodes WHERE work_item = ?').get(workItem) as { n: number }).n))
  }
}

class SqliteRelayEvents implements RelayEventRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  private static row(r: { seq: number; at: string; type: string; urgency: string; repo: string | null; work_item: string | null; body_json: string }): RelayEventRow {
    return { seq: Number(r.seq), id: `EV-${Number(r.seq)}`, at: r.at, type: r.type, urgency: r.urgency as RelayEventRow['urgency'], repo: r.repo, workItem: r.work_item, body: JSON.parse(r.body_json) as Record<string, unknown> }
  }
  append(row: Omit<RelayEventRow, 'seq' | 'id'>): Promise<RelayEventRow> {
    return this.wrap(() => {
      const r = this.db.prepare('INSERT INTO relay_events (at, type, urgency, repo, work_item, body_json) VALUES (?, ?, ?, ?, ?, ?)').run(row.at, row.type, row.urgency, row.repo, row.workItem, '{}')
      const seq = Number(r.lastInsertRowid)
      const body = { ...row.body, id: `EV-${seq}`, seq }
      this.db.prepare('UPDATE relay_events SET body_json = ? WHERE seq = ?').run(JSON.stringify(body), seq)
      return { seq, id: `EV-${seq}`, at: row.at, type: row.type, urgency: row.urgency, repo: row.repo, workItem: row.workItem, body }
    })
  }
  list(afterSeq: number, limit: number, types?: readonly string[]): Promise<RelayEventRow[]> {
    return this.wrap(() => {
      const marks = types && types.length ? ` AND type IN (${types.map(() => '?').join(',')})` : ''
      const rows = this.db.prepare(`SELECT seq, at, type, urgency, repo, work_item, body_json FROM relay_events WHERE seq > ?${marks} ORDER BY seq LIMIT ?`).all(afterSeq, ...(types ?? []), limit) as unknown as Array<Parameters<typeof SqliteRelayEvents.row>[0]>
      return rows.map(SqliteRelayEvents.row)
    })
  }
  maxSeq(): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM relay_events').get() as { m: number }).m))
  }
  minSeq(): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COALESCE(MIN(seq), 0) AS m FROM relay_events').get() as { m: number }).m))
  }
  purgeBefore(iso: string): Promise<number> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM relay_events WHERE at < ?').run(iso).changes))
  }
}

interface RawCard {
  repo: string
  rev: number
  status: string
  base_rev: number | null
  content_json: string
  meta_json: string
  created_at: string
  updated_at: string
}
const cardOf = (r: RawCard): DeliveryCardRow => ({ repo: r.repo, rev: Number(r.rev), status: r.status as DeliveryCardRow['status'], baseRev: r.base_rev === null ? null : Number(r.base_rev), content: JSON.parse(r.content_json) as unknown, meta: JSON.parse(r.meta_json) as Record<string, unknown>, createdAt: r.created_at, updatedAt: r.updated_at })

class SqliteDeliveryCards implements DeliveryCardRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(row: Omit<DeliveryCardRow, 'rev'>): Promise<DeliveryCardRow> {
    return this.wrap(() => {
      const rev = Number((this.db.prepare('SELECT COALESCE(MAX(rev), 0) + 1 AS n FROM delivery_cards WHERE repo = ?').get(row.repo) as { n: number }).n)
      try {
        this.db.prepare('INSERT INTO delivery_cards (repo, rev, status, base_rev, content_json, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(row.repo, rev, row.status, row.baseRev, JSON.stringify(row.content), JSON.stringify(row.meta), row.createdAt, row.updatedAt)
      } catch (error) {
        if (/UNIQUE/i.test((error as Error).message)) throw new StoreConflictError(`仓库 ${row.repo} 已经有一个 ${row.status === 'active' ? '生效版本' : '没走完的草稿'}`)
        throw error
      }
      return { ...row, rev }
    })
  }
  get(repo: string, rev: number): Promise<DeliveryCardRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM delivery_cards WHERE repo = ? AND rev = ?').get(repo, rev) as RawCard | undefined
      return r ? cardOf(r) : undefined
    })
  }
  listRepo(repo: string): Promise<DeliveryCardRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM delivery_cards WHERE repo = ? ORDER BY rev DESC').all(repo) as unknown as RawCard[]).map(cardOf))
  }
  listByStatus(statuses: readonly DeliveryCardRow['status'][]): Promise<DeliveryCardRow[]> {
    return this.wrap(() => {
      if (statuses.length === 0) return []
      return (this.db.prepare(`SELECT * FROM delivery_cards WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY repo, rev`).all(...statuses) as unknown as RawCard[]).map(cardOf)
    })
  }
  repos(): Promise<string[]> {
    return this.wrap(() => (this.db.prepare('SELECT DISTINCT repo FROM delivery_cards ORDER BY repo').all() as Array<{ repo: string }>).map(r => r.repo))
  }
  update(repo: string, rev: number, expect: DeliveryCardRow['status'], patch: { status?: DeliveryCardRow['status']; meta?: Record<string, unknown>; updatedAt: string }): Promise<boolean> {
    return this.wrap(() => {
      try {
        const r = this.db.prepare('UPDATE delivery_cards SET status = COALESCE(?, status), meta_json = COALESCE(?, meta_json), updated_at = ? WHERE repo = ? AND rev = ? AND status = ?').run(patch.status ?? null, patch.meta ? JSON.stringify(patch.meta) : null, patch.updatedAt, repo, rev, expect)
        return Number(r.changes) === 1
      } catch (error) {
        if (/UNIQUE/i.test((error as Error).message)) throw new StoreConflictError(`仓库 ${repo} 已经有一个生效版本`)
        throw error
      }
    })
  }
}

class SqliteSystemSettings implements SystemSettingsRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  get(key: string): Promise<SystemSettingRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT value_json, updated_at, updated_by FROM system_settings WHERE key = ?').get(key) as { value_json: string; updated_at: string; updated_by: string } | undefined
      return r ? { key, value: JSON.parse(r.value_json) as unknown, updatedAt: r.updated_at, updatedBy: r.updated_by } : undefined
    })
  }
  put(row: SystemSettingRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO system_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by').run(row.key, JSON.stringify(row.value), row.updatedAt, row.updatedBy))
  }
  delete(key: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM system_settings WHERE key = ?').run(key).changes) > 0)
  }
}

class SqlitePeople implements PeopleRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  private static row(r: { id: string; display_name: string; created_at: string; updated_at: string }): PersonRow {
    return { id: r.id, displayName: r.display_name, createdAt: r.created_at, updatedAt: r.updated_at }
  }
  get(id: string): Promise<PersonRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT id, display_name, created_at, updated_at FROM people WHERE id = ?').get(id) as { id: string; display_name: string; created_at: string; updated_at: string } | undefined
      return r ? SqlitePeople.row(r) : undefined
    })
  }
  list(): Promise<PersonRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT id, display_name, created_at, updated_at FROM people ORDER BY created_at, id').all() as unknown as Array<{ id: string; display_name: string; created_at: string; updated_at: string }>).map(SqlitePeople.row))
  }
  insert(row: PersonRow): Promise<void> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO people (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(row.id, row.displayName, row.createdAt, row.updatedAt)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('people')
        throw error
      }
    })
  }
  rename(id: string, displayName: string, at: string): Promise<void> {
    return this.wrap(() => void this.db.prepare('UPDATE people SET display_name = ?, updated_at = ? WHERE id = ?').run(displayName, at, id))
  }
}

interface RawInvite {
  id: string
  code_hash: string
  owner: string
  owner_name: string | null
  bot_id: string
  role: string
  trust: string
  note: string | null
  created_by: string
  created_at: string
  expires_at: string
  used_at: string | null
  used_bot_id: string | null
  revoked_at: string | null
  revoked_by: string | null
  max_uses: number
  use_count: number
  require_approval: number
}
const inviteOf = (r: RawInvite): InviteRow => ({ id: r.id, codeHash: r.code_hash, owner: r.owner, ownerName: r.owner_name, botId: r.bot_id, role: r.role, trust: r.trust as InviteRow['trust'], note: r.note, createdBy: r.created_by, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at, usedBotId: r.used_bot_id, revokedAt: r.revoked_at, revokedBy: r.revoked_by, maxUses: r.max_uses, useCount: r.use_count, requireApproval: r.require_approval === 1 })

class SqliteInvites implements InviteRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insert(row: InviteRow): Promise<void> {
    return this.wrap(() => {
      try {
        this.db.prepare('INSERT INTO invites (id, code_hash, owner, owner_name, bot_id, role, trust, note, created_by, created_at, expires_at, used_at, used_bot_id, revoked_at, revoked_by, max_uses, use_count, require_approval) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(row.id, row.codeHash, row.owner, row.ownerName, row.botId, row.role, row.trust, row.note, row.createdBy, row.createdAt, row.expiresAt, row.usedAt, row.usedBotId, row.revokedAt, row.revokedBy, row.maxUses, row.useCount, row.requireApproval ? 1 : 0)
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('invites')
        throw error
      }
    })
  }
  get(id: string): Promise<InviteRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as RawInvite | undefined
      return r ? inviteOf(r) : undefined
    })
  }
  getByCodeHash(hash: string): Promise<InviteRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(hash) as RawInvite | undefined
      return r ? inviteOf(r) : undefined
    })
  }
  list(limit: number): Promise<InviteRow[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM invites ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as unknown as RawInvite[]).map(inviteOf))
  }
  claim(id: string, at: string, botId: string | null): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE invites SET use_count = use_count + 1, used_at = ?, used_bot_id = CASE WHEN max_uses = 1 THEN ? ELSE used_bot_id END WHERE id = ? AND use_count < max_uses AND revoked_at IS NULL').run(at, botId, id).changes) > 0)
  }
  addUse(row: InviteUseRow): Promise<void> {
    return this.wrap(() => void this.db.prepare('INSERT INTO invite_uses (id, invite_id, person_name, bot_id, device_request_id, used_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.inviteId, row.personName, row.botId, row.deviceRequestId, row.usedAt))
  }
  listUses(inviteIds: readonly string[]): Promise<InviteUseRow[]> {
    return this.wrap(() => {
      if (inviteIds.length === 0) return []
      const rows = this.db.prepare(`SELECT * FROM invite_uses WHERE invite_id IN (${inviteIds.map(() => '?').join(',')}) ORDER BY used_at, rowid`).all(...inviteIds) as unknown as Array<{ id: string; invite_id: string; person_name: string | null; bot_id: string | null; device_request_id: string | null; used_at: string }>
      return rows.map(r => ({ id: r.id, inviteId: r.invite_id, personName: r.person_name, botId: r.bot_id, deviceRequestId: r.device_request_id, usedAt: r.used_at }))
    })
  }
  setUseBot(deviceRequestId: string, botId: string): Promise<void> {
    return this.wrap(() => {
      const use = this.db.prepare('SELECT invite_id FROM invite_uses WHERE device_request_id = ?').get(deviceRequestId) as { invite_id: string } | undefined
      if (!use) return
      this.db.prepare('UPDATE invite_uses SET bot_id = ? WHERE device_request_id = ?').run(botId, deviceRequestId)
      this.db.prepare('UPDATE invites SET used_bot_id = ? WHERE id = ? AND max_uses = 1').run(botId, use.invite_id)
    })
  }
  releaseUse(deviceRequestId: string): Promise<boolean> {
    return this.wrap(() => {
      const use = this.db.prepare('SELECT invite_id FROM invite_uses WHERE device_request_id = ?').get(deviceRequestId) as { invite_id: string } | undefined
      if (!use) return false
      this.db.prepare('DELETE FROM invite_uses WHERE device_request_id = ?').run(deviceRequestId)
      this.db.prepare('UPDATE invites SET use_count = MAX(use_count - 1, 0), used_at = CASE WHEN use_count - 1 <= 0 THEN NULL ELSE used_at END, used_bot_id = CASE WHEN max_uses = 1 THEN NULL ELSE used_bot_id END WHERE id = ?').run(use.invite_id)
      return true
    })
  }
  revoke(id: string, by: string, at: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('UPDATE invites SET revoked_at = ?, revoked_by = ? WHERE id = ? AND use_count < max_uses AND revoked_at IS NULL').run(at, by, id).changes) > 0)
  }
}

class SqliteLimits implements LimitRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  hit(key: string, windowMs: number, nowMs: number): Promise<number> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT window_start, count FROM rate_counters WHERE counter_key = ?').get(key) as { window_start: number; count: number } | undefined
      if (!r || nowMs - Number(r.window_start) >= windowMs) {
        this.db.prepare('INSERT INTO rate_counters (counter_key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(counter_key) DO UPDATE SET window_start = excluded.window_start, count = 1').run(key, nowMs)
        return 1
      }
      this.db.prepare('UPDATE rate_counters SET count = count + 1 WHERE counter_key = ?').run(key)
      return Number(r.count) + 1
    })
  }
  peek(key: string, windowMs: number, nowMs: number): Promise<number> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT window_start, count FROM rate_counters WHERE counter_key = ?').get(key) as { window_start: number; count: number } | undefined
      return r && nowMs - Number(r.window_start) < windowMs ? Number(r.count) : 0
    })
  }
  reset(key: string): Promise<void> {
    return this.wrap(() => void this.db.prepare('DELETE FROM rate_counters WHERE counter_key = ?').run(key))
  }
  prune(olderThanMs: number): Promise<number> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM rate_counters WHERE window_start < ?').run(olderThanMs).changes))
  }
}

const PROPOSAL_COLUMNS: Record<keyof Omit<TeamProposalRow, 'id'>, string> = {
  space: 'space',
  op: 'op',
  key: 'entry_key',
  topic: 'topic',
  text: 'text',
  by: 'author',
  sourceKind: 'source_kind',
  via: 'via',
  localRef: 'local_ref',
  idempotencyKey: 'idempotency_key',
  requestHash: 'request_hash',
  status: 'status',
  reason: 'reason',
  createdAt: 'created_at',
  decidedBy: 'decided_by',
  decidedAt: 'decided_at',
  seq: 'seq',
  scope: 'scope_json'
}

const toProposal = (r: Record<string, string | number | null>): TeamProposalRow =>
  ({
    id: r.id,
    space: r.space,
    op: r.op,
    key: r.entry_key,
    topic: r.topic,
    text: r.text,
    by: r.author,
    sourceKind: r.source_kind,
    via: r.via,
    localRef: r.local_ref,
    idempotencyKey: r.idempotency_key,
    requestHash: r.request_hash,
    status: r.status,
    reason: r.reason,
    createdAt: r.created_at,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    seq: r.seq === null ? null : Number(r.seq),
    scope: scopeFromJson(r.scope_json as string | null)
  }) as TeamProposalRow

const toEntry = (r: Record<string, string | number | null>): TeamEntry =>
  ({ seq: Number(r.seq), space: r.space, op: r.op, key: r.entry_key, topic: r.topic, text: r.text, by: r.author, approvedBy: r.approved_by, proposalId: r.proposal_id, via: r.via, at: r.at, scope: scopeFromJson(r.scope_json as string | null) }) as TeamEntry

class SqliteTeamMemory implements TeamMemoryRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  insertProposal(p: TeamProposalRow): Promise<void> {
    return this.wrap(() => {
      try {
        this.db
          .prepare(
            `INSERT INTO team_memory_proposals (id, space, op, entry_key, topic, text, author, source_kind, via, local_ref, idempotency_key, request_hash, status, reason, created_at, decided_by, decided_at, seq, scope_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(p.id, p.space, p.op, p.key, p.topic, p.text, p.by, p.sourceKind, p.via, p.localRef, p.idempotencyKey, p.requestHash, p.status, p.reason, p.createdAt, p.decidedBy, p.decidedAt, p.seq, scopeToJson(p.scope))
      } catch (error) {
        if (isUnique(error)) throw new StoreConflictError('team_memory_proposals')
        throw error
      }
    })
  }
  getProposal(id: string): Promise<TeamProposalRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM team_memory_proposals WHERE id = ?').get(id) as Record<string, string | number | null> | undefined
      return r ? toProposal(r) : undefined
    })
  }
  findProposalByIdempotencyKey(via: string, key: string): Promise<TeamProposalRow | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM team_memory_proposals WHERE via = ? AND idempotency_key = ?').get(via, key) as Record<string, string | number | null> | undefined
      return r ? toProposal(r) : undefined
    })
  }
  updateProposal(id: string, patch: Partial<Omit<TeamProposalRow, 'id'>>): Promise<void> {
    return this.wrap(() => {
      const entries = (Object.entries(patch) as Array<[keyof typeof PROPOSAL_COLUMNS, unknown]>).map(([k, v]) => [k, k === 'scope' ? scopeToJson(v as MemoryScope | null) : v] as [keyof typeof PROPOSAL_COLUMNS, string | number | null])
      if (entries.length === 0) return
      for (const [key] of entries) if (!(key in PROPOSAL_COLUMNS)) throw new Error(`不能更新的字段：${String(key)}`)
      this.db.prepare(`UPDATE team_memory_proposals SET ${entries.map(([k]) => `${PROPOSAL_COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v), id)
    })
  }
  listProposals(statuses: readonly ProposalStatus[], limit: number): Promise<TeamProposalRow[]> {
    return this.wrap(() =>
      (this.db.prepare(`SELECT * FROM team_memory_proposals WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at, id LIMIT ?`).all(...statuses, limit) as unknown as Array<Record<string, string | number | null>>).map(toProposal)
    )
  }
  countProposalsSince(via: string, sinceIso: string): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COUNT(*) AS n FROM team_memory_proposals WHERE via = ? AND created_at >= ?').get(via, sinceIso) as { n: number }).n))
  }
  appendEntry(e: NewTeamEntry): Promise<TeamEntry> {
    return this.wrap(() => {
      // 先用占位编号插入，拿到自己的 seq 以后，add 的编号就是 TM-<seq>
      const placeholder = e.key ?? `pending-${e.proposalId}`
      const r = this.db
        .prepare('INSERT INTO team_memory_entries (space, op, entry_key, topic, text, author, approved_by, proposal_id, via, at, scope_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(e.space, e.op, placeholder, e.topic, e.text, e.by, e.approvedBy, e.proposalId, e.via, e.at, scopeToJson(e.scope ?? null))
      const seq = Number(r.lastInsertRowid)
      const key = e.key ?? `TM-${seq}`
      if (!e.key) this.db.prepare('UPDATE team_memory_entries SET entry_key = ? WHERE seq = ?').run(key, seq)
      return { ...e, scope: e.scope ?? null, seq, key }
    })
  }
  entriesSince(space: string, after: number, limit: number): Promise<TeamEntry[]> {
    return this.wrap(() => (this.db.prepare('SELECT * FROM team_memory_entries WHERE space = ? AND seq > ? ORDER BY seq LIMIT ?').all(space, after, limit) as unknown as Array<Record<string, string | number | null>>).map(toEntry))
  }
  latestEntry(space: string, key: string): Promise<TeamEntry | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM team_memory_entries WHERE space = ? AND entry_key = ? ORDER BY seq DESC LIMIT 1').get(space, key) as Record<string, string | number | null> | undefined
      return r ? toEntry(r) : undefined
    })
  }
  maxSeq(space: string): Promise<number> {
    return this.wrap(() => Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM team_memory_entries WHERE space = ?').get(space) as { n: number }).n))
  }
  previousEntry(space: string, key: string, beforeSeq: number): Promise<TeamEntry | undefined> {
    return this.wrap(() => {
      const r = this.db.prepare('SELECT * FROM team_memory_entries WHERE space = ? AND entry_key = ? AND seq < ? ORDER BY seq DESC LIMIT 1').get(space, key, beforeSeq) as Record<string, string | number | null> | undefined
      return r ? toEntry(r) : undefined
    })
  }
}

class SqliteBotRepos implements BotRepoRepo {
  private readonly db: DatabaseSync
  private readonly wrap: Wrap
  constructor(db: DatabaseSync, wrap: Wrap) {
    this.db = db
    this.wrap = wrap
  }
  list(botId?: string): Promise<BotRepoOverride[]> {
    return this.wrap(() => {
      const rows = (botId === undefined ? this.db.prepare('SELECT * FROM bot_repo_overrides ORDER BY bot_id, repo').all() : this.db.prepare('SELECT * FROM bot_repo_overrides WHERE bot_id = ? ORDER BY repo').all(botId)) as unknown as Array<Record<string, string>>
      return rows.map(r => ({ botId: r.bot_id!, repo: r.repo!, mode: r.mode as 'add' | 'exclude', by: r.by!, at: r.at! }))
    })
  }
  set(row: BotRepoOverride): Promise<void> {
    return this.wrap(() => {
      this.db.prepare('INSERT INTO bot_repo_overrides (bot_id, repo, mode, by, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (bot_id, repo) DO UPDATE SET mode = excluded.mode, by = excluded.by, at = excluded.at').run(row.botId, row.repo, row.mode, row.by, row.at)
    })
  }
  remove(botId: string, repo: string): Promise<boolean> {
    return this.wrap(() => Number(this.db.prepare('DELETE FROM bot_repo_overrides WHERE bot_id = ? AND repo = ?').run(botId, repo).changes) > 0)
  }
}

/**
 * SQLite 实现：一个文件，WAL 模式。node:sqlite 是同步的单连接，所以用一条 Promise 链把「事务」和「单条语句」串行起来：
 * 事务期间别的调用排队，不会混进事务里。事务里用传进来的 tx（不排队、直接执行），不能用 store 本身的仓库（会排在自己后面，死锁）。
 */
export class SqliteStore implements MothershipStore {
  private readonly db: DatabaseSync
  private chain: Promise<unknown> = Promise.resolve()
  readonly bots: BotRepo
  readonly leases: LeaseRepo
  readonly messages: MessageRepo
  readonly broadcasts: BroadcastRepo
  readonly journal: JournalRepo
  readonly prompts: PromptRepo
  readonly promptSummaries: PromptSummaryRepo
  readonly devices: DeviceRepo
  readonly limits: LimitRepo
  readonly teamMemory: TeamMemoryRepo
  readonly botRepos: BotRepoRepo
  readonly admin: AdminRepo
  readonly roles: RoleRepo
  readonly roleRequests: RoleRequestRepo
  readonly settings: SettingsRepo
  readonly systemSettings: SystemSettingsRepo
  readonly reports: ReportRepo
  readonly relayEvents: RelayEventRepo
  readonly people: PeopleRepo
  readonly invites: InviteRepo
  readonly deliveryCards: DeliveryCardRepo
  private readonly txRepos: Tx

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true }) // 默认位置 ~/.bot-mothership/ 第一次用时还不存在
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    this.migrate()
    const queued: Wrap = work => this.exclusive(async () => work())
    const direct: Wrap = work => {
      try {
        return Promise.resolve(work())
      } catch (error) {
        return Promise.reject(error)
      }
    }
    this.bots = new SqliteBots(this.db, queued)
    this.leases = new SqliteLeases(this.db, queued)
    this.messages = new SqliteMessages(this.db, queued)
    this.broadcasts = new SqliteBroadcasts(this.db, queued)
    this.journal = new SqliteJournal(this.db, queued)
    this.prompts = new SqlitePrompts(this.db, queued)
    this.promptSummaries = new SqlitePromptSummaries(this.db, queued)
    this.devices = new SqliteDevices(this.db, queued)
    this.limits = new SqliteLimits(this.db, queued)
    this.teamMemory = new SqliteTeamMemory(this.db, queued)
    this.botRepos = new SqliteBotRepos(this.db, queued)
    this.admin = new SqliteAdmin(this.db, queued)
    this.roles = new SqliteRoles(this.db, queued)
    this.roleRequests = new SqliteRoleRequests(this.db, queued)
    this.settings = new SqliteSettings(this.db, queued)
    this.systemSettings = new SqliteSystemSettings(this.db, queued)
    this.reports = new SqliteReports(this.db, queued)
    this.relayEvents = new SqliteRelayEvents(this.db, queued)
    this.people = new SqlitePeople(this.db, queued)
    this.invites = new SqliteInvites(this.db, queued)
    this.deliveryCards = new SqliteDeliveryCards(this.db, queued)
    this.txRepos = {
      bots: new SqliteBots(this.db, direct),
      leases: new SqliteLeases(this.db, direct),
      messages: new SqliteMessages(this.db, direct),
      broadcasts: new SqliteBroadcasts(this.db, direct),
      journal: new SqliteJournal(this.db, direct),
      prompts: new SqlitePrompts(this.db, direct),
      promptSummaries: new SqlitePromptSummaries(this.db, direct),
      devices: new SqliteDevices(this.db, direct),
      limits: new SqliteLimits(this.db, direct),
      teamMemory: new SqliteTeamMemory(this.db, direct),
      botRepos: new SqliteBotRepos(this.db, direct),
      admin: new SqliteAdmin(this.db, direct),
      roles: new SqliteRoles(this.db, direct),
      roleRequests: new SqliteRoleRequests(this.db, direct),
      settings: new SqliteSettings(this.db, direct),
      systemSettings: new SqliteSystemSettings(this.db, direct),
      reports: new SqliteReports(this.db, direct),
      relayEvents: new SqliteRelayEvents(this.db, direct),
      people: new SqlitePeople(this.db, direct),
      invites: new SqliteInvites(this.db, direct),
      deliveryCards: new SqliteDeliveryCards(this.db, direct)
    }
  }

  private migrate(): void {
    const version = Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
    const latest = MIGRATIONS[MIGRATIONS.length - 1]!.version
    if (version > latest) throw new Error(`数据库版本 ${version} 比这份代码认识的（${latest}）新，请升级母舰`)
    if (version === 0 && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bots'").get()) {
      throw new Error('这是旧版试验留下的数据库（没有版本号）。试验数据可以丢：删掉这个文件再重新注册 bot')
    }
    for (const m of MIGRATIONS.filter(x => x.version > version)) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec(m.sql)
        this.db.exec(`PRAGMA user_version = ${m.version}`)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }

  /** 给任务服务用：同一个连接和同一条串行链（和 transaction 排队，不会插进别人的事务里）。 */
  get rawDb(): DatabaseSync {
    return this.db
  }

  /** 排进母舰的串行链里执行一段只含同步数据库语句的代码。 */
  runExclusive<T>(work: () => Promise<T>): Promise<T> {
    return this.exclusive(work)
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work)
    this.chain = run.catch(() => undefined)
    return run
  }

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(this.txRepos)
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  async close(): Promise<void> {
    await this.chain
    this.db.close()
  }
}
