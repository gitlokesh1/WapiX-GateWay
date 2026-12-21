import {
  CheckOutlined, EllipsisOutlined, HeartOutlined, PauseCircleOutlined, PlayCircleOutlined,
  ReloadOutlined, SearchOutlined, SettingOutlined, TeamOutlined,
} from '@ant-design/icons';
import {
  Alert, App, Button, Card, Col, Dropdown, Empty, Input, InputNumber, Popconfirm, Progress,
  Radio, Row, Select, Space, Statistic, Switch, Table, Tag, Typography, type MenuProps,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api, type AdminStats, type AdminTenant, type MiddlewareHealthRow,
  type MiddlewarePreset, type MiddlewareSettings,
} from '../../api/client';
import { StatusTag, formatDate, planLabel } from '../../components/common';
import { useLang } from '../../i18n';

const { Title, Paragraph, Text } = Typography;

export function AdminOverviewPage() {
  const { t } = useLang();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try { setStats(await api.adminStats()); setError(null); }
    catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const cards = [
    { title: t('totalUsers'), value: stats?.users },
    { title: t('customersTenants'), value: stats?.tenants },
    { title: t('messagesThisMonth'), value: stats?.messagesThisMonth },
    { title: t('activeSessions'), value: stats?.activeSessions },
    { title: t('totalMessages'), value: stats?.messagesTotal },
    { title: t('disabledCustomers'), value: stats?.disabledTenants },
  ];

  return (
    <>
      <div style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center',
        gap: 12, marginBottom: 16,
      }}>
        <Title level={3} style={{ margin: 0, flex: '1 1 220px', minWidth: 0 }}>
          {t('adminOverview')}
        </Title>
        <Button icon={<ReloadOutlined />} onClick={reload} style={{ minHeight: 44 }}>{t('refresh')}</Button>
      </div>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={reload}>{t('retry')}</Button>} />}
      <Row gutter={[16, 16]}>
        {cards.map((c) => (
          <Col key={c.title} xs={12} lg={8}>
            <Card loading={loading} style={{ height: '100%' }}>
              <Statistic title={c.title} value={c.value ?? '—'} />
            </Card>
          </Col>
        ))}
      </Row>
      <Card title={t('customersByPlan')} style={{ marginTop: 16 }} loading={loading}>
        <Space wrap>
          {(stats?.tenantsByPlan ?? []).map((p) => (
            <Tag key={p.plan} color="purple" style={{ fontSize: 14, padding: '4px 12px' }}>
              {planLabel(p.plan)}: {p.count}
            </Tag>
          ))}
          {stats && stats.tenantsByPlan.length === 0 && <Text type="secondary">{t('noCustomers')}</Text>}
        </Space>
      </Card>
    </>
  );
}


function CustomLimitsEditor({ row, onSaved }: { row: AdminTenant; onSaved: () => Promise<void> }) {
  const { message } = App.useApp();
  const { t } = useLang();
  const [msgLimit, setMsgLimit] = useState<number | null>(row.custom_message_limit ?? null);
  const [sessionLimit, setSessionLimit] = useState<number | null>(row.custom_max_sessions ?? null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setMsgLimit(row.custom_message_limit ?? null);
    setSessionLimit(row.custom_max_sessions ?? null);
  }, [row.custom_message_limit, row.custom_max_sessions]);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.adminSetCustomLimits(row.id,
        msgLimit === null ? null : Math.min(10000000, Math.max(1, Math.round(msgLimit))),
        sessionLimit === null ? null : Math.min(10000, Math.max(1, Math.round(sessionLimit))));
      message.success(t('customLimitsSaved', { name: row.name }));
      await onSaved();
    } catch (err: any) { message.error(err.message); }
    finally { setSaving(false); }
  };
  return (
    <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 8 }}>
      <Text strong style={{ fontSize: 12 }}>{t('customLimitsTitle')}</Text>
      <Text type="secondary" style={{ fontSize: 12 }}>{t('customMessageLimit')}</Text>
      <InputNumber value={msgLimit ?? undefined} min={1} max={10000000} step={1000} precision={0}
        placeholder={t('customLimitDefaultHint')} aria-label={t('customMessageLimit')}
        style={{ width: '100%', minHeight: 44 }}
        onChange={(v) => setMsgLimit(v ?? null)} />
      <Text type="secondary" style={{ fontSize: 12 }}>{t('customSessionLimit')}</Text>
      <InputNumber value={sessionLimit ?? undefined} min={1} max={10000} precision={0}
        placeholder={t('customLimitDefaultHint')} aria-label={t('customSessionLimit')}
        style={{ width: '100%', minHeight: 44 }}
        onChange={(v) => setSessionLimit(v ?? null)} />
      <Button type="primary" loading={saving} style={{ minHeight: 44 }} onClick={save}>
        {t('saveCustomLimits')}
      </Button>
    </Space>
  );
}

export function AdminCustomersPage() {
  const { message } = App.useApp();
  const { t } = useLang();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [rows, setRows] = useState<AdminTenant[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);

  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await api.adminTenants(pageSize, (page - 1) * pageSize, appliedSearch || undefined);
      if (seq.current !== mine) return;
      setRows(res.tenants);
      setTotal(res.pagination.total);
      setError(null);
    } catch (err: any) { if (seq.current === mine) setError(err.message); }
    finally { if (seq.current === mine) setLoading(false); }
  }, [page, pageSize, appliedSearch]);

  useEffect(() => { reload(); }, [reload]);

  const changePlan = async (row: AdminTenant, plan: string) => {
    setSavingId(row.id);
    try {
      await api.adminSetPlan(row.id, plan);
      message.success(t('movedToPlan', { name: row.name, plan: planLabel(plan) }));
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setSavingId(null); }
  };

  const changeDisabled = async (row: AdminTenant, disabled: boolean) => {
    setSavingId(row.id);
    try {
      await api.adminSetDisabled(row.id, disabled);
      message.success(t(disabled ? 'customerDisabledMsg' : 'customerEnabledMsg', { name: row.name }));
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setSavingId(null); }
  };

  return (
    <>
      <Title level={3}>{t('adminCustomers')}</Title>
      <Paragraph type="secondary">
        {t('customersHelp')}
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={reload}>{t('retry')}</Button>} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        <Input placeholder={t('searchBusinessEmail')} value={search}
          style={{ flex: '1 1 220px', maxWidth: 340, minWidth: 0, minHeight: 44, fontSize: 16 }}
          onChange={(e) => setSearch(e.target.value)}
          onPressEnter={() => { setAppliedSearch(search.trim()); setPage(1); }} />
        <Button icon={<SearchOutlined />} style={{ minHeight: 44 }}
          onClick={() => { setAppliedSearch(search.trim()); setPage(1); }}>{t('search')}</Button>
        <Button icon={<ReloadOutlined />} style={{ minHeight: 44 }} onClick={reload}>{t('refresh')}</Button>
      </div>
      <Table rowKey="id" loading={loading} dataSource={rows} scroll={{ x: 940 }}
        locale={{ emptyText: (
          <Empty description={appliedSearch
            ? t('noCustomersMatch', { q: appliedSearch })
            : t('noCustomers')}>
            {appliedSearch && (
              <Button style={{ minHeight: 44 }} onClick={() => { setSearch(''); setAppliedSearch(''); setPage(1); }}>
                {t('clearSearch')}
              </Button>
            )}
          </Empty>
        ) }}
        pagination={{
          current: page, pageSize, total, showSizeChanger: true, responsive: true,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        columns={[
          { title: t('colBusiness'), dataIndex: 'name', width: 200,
            render: (v: string, row: AdminTenant) => (
              <Space direction="vertical" size={0}>
                <Text strong style={{ overflowWrap: 'anywhere' }}>{v}</Text>
                <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{row.owner_email}</Text>
                {row.owner_role === 'admin' && <Tag color="gold">{t('adminTag')}</Tag>}
              </Space>
            ) },
          { title: t('colPlan'), dataIndex: 'plan', width: 200, render: (_: string, row: AdminTenant) => (
            <div style={{ minWidth: 170 }}>
              <Select value={row.plan} style={{ width: '100%', minHeight: 44 }} loading={savingId === row.id} disabled={savingId === row.id}
                onChange={(plan) => changePlan(row, plan)}
                options={[
                  { value: 'free', label: 'Free' },
                  { value: 'basic', label: 'Basic' },
                  { value: 'pro', label: 'Pro' },
                  { value: 'custom', label: 'Custom' },
                ]} />
              {row.plan === 'custom' && <CustomLimitsEditor row={row} onSaved={reload} />}
            </div>
          ) },
          { title: t('usageThisMonth'), width: 160, render: (_: unknown, row: AdminTenant) => (
            <div style={{ minWidth: 140 }}>
              <Text>{row.used_this_month.toLocaleString('en-IN')} / {row.monthly_limit.toLocaleString('en-IN')}</Text>
              <Progress size="small"
                percent={Math.min(100, Math.round((row.used_this_month / Math.max(1, row.monthly_limit)) * 100))} />
            </div>
          ) },
          { title: t('colSessions'), width: 140, render: (_: unknown, row: AdminTenant) => (
            row.session_count !== undefined ? (
              <Space direction="vertical" size={4}>
                <Tag color={(row.connected_sessions ?? 0) > 0 ? 'green' : 'default'}
                  style={{ fontSize: 13, padding: '2px 10px' }}>
                  {t('sessionsConnectedCount', {
                    connected: row.connected_sessions ?? 0, total: row.session_count,
                  })}
                </Tag>
                {row.session_phone && <Text type="secondary">{row.session_phone}</Text>}
              </Space>
            ) : (
              <Space direction="vertical" size={0}>
                <StatusTag status={row.session_status} />
                {row.session_phone && <Text type="secondary">{row.session_phone}</Text>}
              </Space>
            )
          ) },
          { title: t('colJoined'), dataIndex: 'created_at', width: 140, render: formatDate },
          { title: t('colDisabled'), width: 90, render: (_: unknown, row: AdminTenant) => (
            <Switch checked={row.disabled} loading={savingId === row.id} disabled={savingId === row.id}
              aria-label={`${t('colDisabled')}: ${row.name}`}
              checkedChildren={t('switchOff')} unCheckedChildren={t('switchOn')}
              onChange={(checked) => changeDisabled(row, checked)} />
          ) },
        ]} />
    </>
  );
}

// i18n keys, resolved with t() at render time.
const PRESET_INFO: Record<MiddlewarePreset, { title: string; text: string }> = {
  conservative: { title: 'presetConservativeTitle', text: 'presetConservativeText' },
  moderate: { title: 'presetModerateTitle', text: 'presetModerateText' },
  aggressive: { title: 'presetAggressiveTitle', text: 'presetAggressiveText' },
  'high-volume': { title: 'presetHighVolumeTitle', text: 'presetHighVolumeText' },
};

const RISK_COLORS: Record<string, string> = {
  low: 'green', medium: 'gold', high: 'orange', critical: 'red',
};

interface FlatHealthRow {
  key: string;
  tenant: MiddlewareHealthRow;
  sessionId: string | null; // null = legacy fallback row (pause via tenant endpoint)
  sessionName: string | null;
  externalId: string | null;
  isDefault: boolean;
  storedStatus: string;
  phone: string | null;
  live: boolean;
  status: string;
  paused: boolean;
  risk: string | null;
  riskScore: number | null;
  riskReasons: string[];
  warmUp: MiddlewareHealthRow['warmUp'];
  rateLimiter: MiddlewareHealthRow['rateLimiter'];
}

export function AdminCustomerHealthPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { t } = useLang();
  const [health, setHealth] = useState<MiddlewareHealthRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const h = await api.adminMiddlewareHealth();
      setHealth(h.customers);
      setError(null);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // One row per WhatsApp session; tenants without sessions[] (older backend)
  // fall back to the tenant-level fields as a single row.
  const rows: FlatHealthRow[] = health.flatMap((tenant): FlatHealthRow[] => {
    if (tenant.sessions && tenant.sessions.length > 0) {
      return tenant.sessions.map((s) => ({
        key: `${tenant.tenantId}:${s.sessionId}`,
        tenant, sessionId: s.sessionId,
        sessionName: s.name, externalId: s.externalId, isDefault: s.isDefault,
        storedStatus: s.storedStatus, phone: s.phone, live: s.live,
        status: s.status, paused: s.paused, risk: s.risk, riskScore: s.riskScore,
        riskReasons: s.riskReasons ?? [], warmUp: s.warmUp, rateLimiter: s.rateLimiter,
      }));
    }
    return [{
      key: tenant.tenantId, tenant, sessionId: null,
      sessionName: null, externalId: null, isDefault: true,
      storedStatus: tenant.storedStatus, phone: tenant.phone, live: tenant.live,
      status: tenant.status, paused: tenant.paused, risk: tenant.risk,
      riskScore: tenant.riskScore, riskReasons: tenant.riskReasons ?? [],
      warmUp: tenant.warmUp, rateLimiter: tenant.rateLimiter,
    }];
  });

  const rowLabel = (row: FlatHealthRow) =>
    row.sessionName?.trim() || row.externalId || row.phone || row.tenant.name;

  const togglePause = async (row: FlatHealthRow) => {
    setBusyId(row.key);
    try {
      if (row.sessionId) await api.adminMiddlewareSessionPause(row.sessionId, !row.paused);
      else await api.adminMiddlewarePause(row.tenant.tenantId, !row.paused);
      message.success(t(row.paused ? 'sessionResumeDone' : 'sessionPauseDone', { name: rowLabel(row) }));
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusyId(null); }
  };

  const setTenantPreset = async (row: FlatHealthRow, preset: MiddlewarePreset | null) => {
    setBusyId(row.key);
    try {
      await api.adminMiddlewareTenantPreset(row.tenant.tenantId, preset);
      message.success(preset
        ? t('presetSetMsg', { name: row.tenant.name, preset })
        : t('presetGlobalMsg', { name: row.tenant.name }));
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusyId(null); }
  };

  // Saare row actions 3-dot menu mein: session Pause/Resume + tenant preset.
  const rowMenu = (row: FlatHealthRow): MenuProps => {
    const itemStyle = { minHeight: 44, display: 'flex', alignItems: 'center' } as const;
    const presetItem = (value: MiddlewarePreset | null, label: string) => ({
      key: `preset-${value ?? 'global'}`,
      style: itemStyle,
      icon: (row.tenant.middlewarePreset ?? null) === value
        ? <CheckOutlined style={{ color: '#5b00e6' }} />
        : <span style={{ width: 14, display: 'inline-block' }} />,
      label,
      onClick: () => setTenantPreset(row, value),
    });
    return {
      items: [
        {
          key: 'pause-resume',
          style: itemStyle,
          icon: row.paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />,
          label: row.paused ? t('resume') : t('pause'),
          disabled: !row.live,
          danger: !row.paused,
          onClick: () => togglePause(row),
        },
        { type: 'divider' },
        {
          key: 'preset-label', style: itemStyle, disabled: true,
          label: <Text type="secondary">{t('tenantPresetMenu')}</Text>,
        },
        presetItem(null, t('globalSettings')),
        presetItem('conservative', t('presetConservative')),
        presetItem('moderate', t('presetModerate')),
        presetItem('aggressive', t('presetAggressive')),
        presetItem('high-volume', t('presetHighVolume')),
      ],
    };
  };

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 8 }}>
        <Title level={3} style={{ margin: 0, flex: '1 1 220px', minWidth: 0 }}>
          {t('customerHealth')}
        </Title>
        <Button onClick={() => navigate('/admin')} style={{ minHeight: 44 }}>{t('adminHome')}</Button>
        <Button icon={<ReloadOutlined />} onClick={reload} style={{ minHeight: 44 }}>{t('refresh')}</Button>
      </div>
      <Paragraph type="secondary">
        {t('healthHelp')}
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={reload}>{t('retry')}</Button>} />}
      <Card>
        <Table rowKey="key" loading={loading} dataSource={rows} scroll={{ x: 960 }}
          pagination={{ pageSize: 20, responsive: true }}
          locale={{ emptyText: <Empty description={t('noCustomers')} /> }}
          columns={[
            { title: t('colCustomer'), width: 220, render: (_: unknown, row: FlatHealthRow) => (
              <Space direction="vertical" size={0}>
                <Text strong style={{ overflowWrap: 'anywhere' }}>{row.tenant.name}</Text>
                <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{row.tenant.ownerEmail}</Text>
                <Space wrap size={4} style={{ marginTop: 4 }}>
                  {(row.sessionName || row.externalId) && (
                    <Text style={{ overflowWrap: 'anywhere' }}>
                      {row.sessionName || row.externalId}
                    </Text>
                  )}
                  {row.isDefault && row.sessionId && <Tag color="purple">{t('defaultBadge')}</Tag>}
                </Space>
                {row.sessionName && row.externalId && (
                  <Text type="secondary" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{row.externalId}</Text>
                )}
                {row.phone && <Text type="secondary">{row.phone}</Text>}
              </Space>
            ) },
            { title: 'WhatsApp', width: 130, render: (_: unknown, row: FlatHealthRow) => (
              <Space direction="vertical" size={4}>
                <StatusTag status={row.live ? row.status : row.storedStatus} />
                {row.paused && <Tag color="red">{t('pausedByAdmin')}</Tag>}
                {!row.live && <Text type="secondary" style={{ fontSize: 12 }}>{t('noLiveSession')}</Text>}
              </Space>
            ) },
            { title: t('colBanRisk'), width: 150, render: (_: unknown, row: FlatHealthRow) => (
              row.risk ? (
                <Space direction="vertical" size={0}>
                  <Tag color={RISK_COLORS[row.risk] ?? 'default'}>
                    {t({ low: 'riskLow', medium: 'riskMedium', high: 'riskHigh', critical: 'riskCritical' }[row.risk] ?? row.risk)}{row.riskScore !== null ? ` · ${t('scoreLabel', { score: row.riskScore })}` : ''}
                  </Tag>
                  {row.riskReasons.slice(0, 2).map((r) => (
                    <Text key={r} type="secondary" style={{ fontSize: 12 }}>{r}</Text>
                  ))}
                </Space>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: t('colWarmUp'), width: 120, render: (_: unknown, row: FlatHealthRow) => (
              row.warmUp ? (
                <Text>
                  {row.warmUp.phase === 'graduated'
                    ? t('warmUpDone')
                    : t('warmUpProgress', { day: row.warmUp.day, total: row.warmUp.totalDays, sent: row.warmUp.todaySent, limit: row.warmUp.todayLimit })}
                </Text>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: t('colRateUsage'), width: 160, render: (_: unknown, row: FlatHealthRow) => (
              row.rateLimiter ? (
                <Text>
                  {t('rateUsageText', {
                    min: row.rateLimiter.lastMinute, minLimit: row.rateLimiter.limits.perMinute,
                    hour: row.rateLimiter.lastHour, hourLimit: row.rateLimiter.limits.perHour,
                    day: row.rateLimiter.lastDay, dayLimit: row.rateLimiter.limits.perDay,
                  })}
                </Text>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: t('colCustomerPreset'), width: 120, render: (_: unknown, row: FlatHealthRow) => (
              row.tenant.middlewarePreset
                ? <Tag color="purple">{t({ conservative: 'presetConservative', moderate: 'presetModerate', aggressive: 'presetAggressive', 'high-volume': 'presetHighVolume' }[row.tenant.middlewarePreset] ?? row.tenant.middlewarePreset)}</Tag>
                : <Text type="secondary">{t('globalSettings')}</Text>
            ) },
            { title: '', width: 56, fixed: 'right', render: (_: unknown, row: FlatHealthRow) => (
              <Dropdown menu={rowMenu(row)} trigger={['click']} placement="bottomRight"
                getPopupContainer={() => document.body}>
                <Button type="text" aria-label={t('actionsFor', { name: rowLabel(row) })}
                  icon={<EllipsisOutlined style={{ fontSize: 22 }} />}
                  loading={busyId === row.key}
                  style={{ minWidth: 44, minHeight: 44 }} />
              </Dropdown>
            ) },
          ]} />
      </Card>
    </>
  );
}

export function AdminMiddlewarePage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { t } = useLang();
  const [settings, setSettings] = useState<MiddlewareSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const mw = await api.adminMiddleware();
      setSettings(mw.settings);
      setError(null);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const set = <K extends keyof MiddlewareSettings>(key: K, value: MiddlewareSettings[K]) =>
    setSettings((s) => (s ? { ...s, [key]: value } : s));

  const save = async () => {
    if (!settings || saving) return;
    // Same cross-field rules the backend enforces — caught here with a
    // specific localized message instead of a generic validation error.
    if (settings.maxPerMinute == null || settings.maxPerHour == null || settings.maxPerDay == null) {
      message.error(t('mwRequired'));
      return;
    }
    if (settings.maxPerHour < settings.maxPerMinute
      || settings.maxPerDay < settings.maxPerHour
      || (settings.minDelayMs !== null && settings.maxDelayMs !== null
        && settings.minDelayMs > settings.maxDelayMs)) {
      message.error(t('errMwOrder'));
      return;
    }
    setSaving(true);
    try {
      const clamp = (v: number | null, min: number, max: number) =>
        (v === null ? null : Math.min(max, Math.max(min, v)));
      const res = await api.adminSaveMiddleware({
        ...settings,
        maxPerMinute: clamp(settings.maxPerMinute, 1, 60)!,
        maxPerHour: clamp(settings.maxPerHour, 1, 5000)!,
        maxPerDay: clamp(settings.maxPerDay, 1, 20000)!,
        minDelayMs: clamp(settings.minDelayMs, 0, 60000),
        maxDelayMs: clamp(settings.maxDelayMs, 0, 120000),
        newChatDelayMs: clamp(settings.newChatDelayMs, 0, 120000),
        maxIdenticalMessages: clamp(settings.maxIdenticalMessages, 1, 100),
        burstAllowance: clamp(settings.burstAllowance, 0, 100),
        warmupDays: clamp(settings.warmupDays, 0, 30),
        day1Limit: clamp(settings.day1Limit, 1, 1000),
        growthFactor: clamp(settings.growthFactor, 1, 5),
        groupMultiplier: clamp(settings.groupMultiplier, 0.1, 2),
      });
      setSettings(res.settings);
      message.success(t('mwSaved'));
    } catch (err: any) { message.error(err.message); }
    finally { setSaving(false); }
  };

  const reset = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await api.adminResetMiddleware();
      setSettings(res.settings);
      message.success(t('mwReset'));
    } catch (err: any) { message.error(err.message); }
    finally { setSaving(false); }
  };

  const numField = (
    label: string, key: keyof MiddlewareSettings,
    opts: { min: number; max: number; step?: number; nullable?: boolean; hint?: string; precision?: number },
  ) => (
    <Col xs={24} sm={12} lg={8} key={key}>
      <Text strong style={{ display: 'block', marginBottom: 4 }}>{label}</Text>
      <InputNumber
        style={{ width: '100%', minHeight: 44 }}
        min={opts.min} max={opts.max} step={opts.step ?? 1}
        precision={opts.precision ?? 0}
        aria-label={label}
        value={(settings?.[key] as number | null) ?? undefined}
        placeholder={opts.nullable ? t('presetValuePlaceholder') : undefined}
        onChange={(v) => set(key, (v ?? null) as never)}
      />
      {opts.hint && <Text type="secondary" style={{ fontSize: 12 }}>{opts.hint}</Text>}
    </Col>
  );

  const toggleField = (
    label: string, key: 'legitimacySignals' | 'groupOpGuard' | 'autoRespond', hint: string,
  ) => (
    <Col xs={24} lg={8} key={key}>
      <div style={{
        display: 'flex', gap: 12, alignItems: 'flex-start',
        border: '1px solid #f0f0f0', borderRadius: 8, padding: 12, height: '100%',
      }}>
        <Switch checked={Boolean(settings?.[key])} aria-label={label} style={{ minWidth: 44, marginTop: 2 }}
          onChange={(checked) => set(key, checked)} />
        <div style={{ minWidth: 0 }}>
          <Text strong>{label}</Text>
          <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>{hint}</Paragraph>
        </div>
      </div>
    </Col>
  );

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 8 }}>
        <Title level={3} style={{ margin: 0, flex: '1 1 220px', minWidth: 0 }}>
          {t('middlewareControl')}
        </Title>
        <Button icon={<ReloadOutlined />} onClick={reload} style={{ minHeight: 44 }}>{t('refresh')}</Button>
      </div>
      <Paragraph type="secondary">
        {t('mwHelp')}
      </Paragraph>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message={t('mwReconnectTitle')}
        description={t('mwReconnectDesc')} />
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={reload}>{t('retry')}</Button>} />}

      <Card title={t('choosePreset')} loading={loading} style={{ marginBottom: 16 }}>
        <Radio.Group value={settings?.preset} style={{ width: '100%' }}
          onChange={(e) => set('preset', e.target.value)}>
          <Row gutter={[12, 12]}>
            {(Object.keys(PRESET_INFO) as MiddlewarePreset[]).map((name) => (
              <Col xs={24} sm={12} key={name}>
                <Radio value={name} style={{
                  display: 'flex', alignItems: 'flex-start', width: '100%',
                  border: settings?.preset === name ? '2px solid #5b00e6' : '1px solid #d9d9d9',
                  borderRadius: 8, padding: 12, margin: 0, minHeight: 44,
                }}>
                  <span style={{ minWidth: 0 }}>
                    <Text strong>{t(PRESET_INFO[name].title)}</Text>
                    <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
                      {t(PRESET_INFO[name].text)}
                    </Paragraph>
                  </span>
                </Radio>
              </Col>
            ))}
          </Row>
        </Radio.Group>
        <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          {t('presetNote')}
        </Paragraph>
      </Card>

      <Card title={t('limitsDelayTitle')} loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[16, 16]}>
          {numField(t('maxPerMinute'), 'maxPerMinute', { min: 1, max: 60 })}
          {numField(t('maxPerHour'), 'maxPerHour', { min: 1, max: 5000 })}
          {numField(t('maxPerDay'), 'maxPerDay', { min: 1, max: 20000 })}
          {numField(t('minDelay'), 'minDelayMs', { min: 0, max: 60000, step: 100, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('maxDelay'), 'maxDelayMs', { min: 0, max: 120000, step: 100, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('newChatDelay'), 'newChatDelayMs', { min: 0, max: 120000, step: 100, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('identicalLimit'), 'maxIdenticalMessages', { min: 1, max: 100, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('burstAllowance'), 'burstAllowance', { min: 0, max: 100, nullable: true, hint: t('emptyPresetHint') })}
          <Col xs={24} sm={12} lg={8}>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>{t('autoPauseLabel')}</Text>
            <Select value={settings?.autoPauseAt} style={{ width: '100%', minHeight: 44 }}
              onChange={(v) => set('autoPauseAt', v)}
              options={[
                { value: 'low', label: t('autoPauseLow') },
                { value: 'medium', label: t('autoPauseMedium') },
                { value: 'high', label: t('autoPauseHigh') },
                { value: 'critical', label: t('autoPauseCritical') },
              ]} />
          </Col>
        </Row>
      </Card>

      <Card title={t('warmUpSettingsTitle')} loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[16, 16]}>
          {numField(t('warmUpDays'), 'warmupDays', { min: 0, max: 30, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('day1Limit'), 'day1Limit', { min: 1, max: 1000, nullable: true, hint: t('emptyPresetHint') })}
          {numField(t('growthFactor'), 'growthFactor', { min: 1, max: 5, step: 0.1, nullable: true, hint: t('emptyPresetHint'), precision: 2 })}
          {numField(t('groupMultiplier'), 'groupMultiplier', { min: 0.1, max: 2, step: 0.1, nullable: true, hint: t('emptyPresetHint'), precision: 2 })}
        </Row>
      </Card>

      <Card title={t('featureOnOffTitle')} loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[12, 12]}>
          {toggleField(t('legitimacyTitle'), 'legitimacySignals', t('legitimacyHint'))}
          {toggleField(t('groupGuardTitle'), 'groupOpGuard', t('groupGuardHint'))}
          {toggleField(t('autoRespondTitle'), 'autoRespond', t('autoRespondHint'))}
        </Row>
      </Card>

      <Space wrap style={{ marginBottom: 24 }}>
        <Button type="primary" size="large" loading={saving} disabled={!settings} onClick={save}
          style={{ minHeight: 48, minWidth: 160 }}>
          {t('saveSettings')}
        </Button>
        <Popconfirm title={t('mwResetConfirm')} description={t('mwResetConfirmBody')}
          okText={t('resetDefault')} cancelText={t('cancel')}
          overlayStyle={{ maxWidth: 'calc(100vw - 32px)' }}
          okButtonProps={{ danger: true, style: { minHeight: 44 } }}
          cancelButtonProps={{ style: { minHeight: 44 } }}
          onConfirm={reset}>
          <Button size="large" loading={saving} disabled={!settings} style={{ minHeight: 48 }}>
            {t('resetDefault')}
          </Button>
        </Popconfirm>
      </Space>

      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: '1 1 240px', minWidth: 0 }}>
            <Text strong>{t('customerHealth')}</Text>
            <Paragraph type="secondary" style={{ margin: 0 }}>
              {t('healthCardText')}
            </Paragraph>
          </div>
          <Button icon={<HeartOutlined />} style={{ minHeight: 44 }}
            onClick={() => navigate('/admin/customer-health')}>
            {t('openCustomerHealth')}
          </Button>
        </div>
      </Card>
    </>
  );
}
