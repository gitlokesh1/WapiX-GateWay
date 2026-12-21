import {
  CheckOutlined, EllipsisOutlined, HeartOutlined, PauseCircleOutlined, PlayCircleOutlined,
  ReloadOutlined, SearchOutlined, SettingOutlined, TeamOutlined,
} from '@ant-design/icons';
import {
  Alert, Button, Card, Col, Dropdown, Empty, Input, InputNumber, Progress, Radio, Row, Select,
  Space, Statistic, Switch, Table, Tag, Typography, message, type MenuProps,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api, type AdminStats, type AdminTenant, type MiddlewareHealthRow,
  type MiddlewarePreset, type MiddlewareSettings,
} from '../../api/client';
import { StatusTag, formatDate } from '../../components/common';
import { useLang } from '../../i18n';

const { Title, Paragraph, Text } = Typography;

export function AdminOverviewPage() {
  const navigate = useNavigate();
  const { t, lang } = useLang();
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
        action={<Button size="small" onClick={reload}>{t('retry')}</Button>} />}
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
              {p.plan}: {p.count}
            </Tag>
          ))}
          {stats && stats.tenantsByPlan.length === 0 && <Text type="secondary">{t('noCustomers')}</Text>}
        </Space>
      </Card>
    </>
  );
}

export function AdminCustomersPage() {
  const { t, lang } = useLang();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [rows, setRows] = useState<AdminTenant[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.adminTenants(pageSize, (page - 1) * pageSize, appliedSearch || undefined);
      setRows(res.tenants);
      setTotal(res.pagination.total);
      setError(null);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, [page, pageSize, appliedSearch]);

  useEffect(() => { reload(); }, [reload]);

  const changePlan = async (row: AdminTenant, plan: string) => {
    setSavingId(row.id);
    try {
      await api.adminSetPlan(row.id, plan);
      message.success(`${row.name} moved to ${plan} plan`);
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setSavingId(null); }
  };

  const changeDisabled = async (row: AdminTenant, disabled: boolean) => {
    setSavingId(row.id);
    try {
      await api.adminSetDisabled(row.id, disabled);
      message.success(disabled ? `${row.name} disabled` : `${row.name} enabled`);
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setSavingId(null); }
  };

  return (
    <>
      <Title level={3}>{t('adminCustomers')}</Title>
      <Paragraph type="secondary">
        Change a customer plan, or disable an account to block sending and WhatsApp connect.
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>{t('retry')}</Button>} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        <Input placeholder="Search business or email" value={search}
          style={{ flex: '1 1 220px', maxWidth: 340, minWidth: 0 }}
          onChange={(e) => setSearch(e.target.value)}
          onPressEnter={() => { setAppliedSearch(search.trim()); setPage(1); }} />
        <Button icon={<SearchOutlined />}
          onClick={() => { setAppliedSearch(search.trim()); setPage(1); }}>{t('search')}</Button>
        <Button icon={<ReloadOutlined />} onClick={reload}>{t('refresh')}</Button>
      </div>
      <Table rowKey="id" loading={loading} dataSource={rows} scroll={{ x: 1020 }}
        locale={{ emptyText: (
          <Empty description={appliedSearch
            ? `No customers match "${appliedSearch}".`
            : 'No customers yet.'}>
            {appliedSearch && (
              <Button onClick={() => { setSearch(''); setAppliedSearch(''); setPage(1); }}>
                Clear search
              </Button>
            )}
          </Empty>
        ) }}
        pagination={{
          current: page, pageSize, total, showSizeChanger: true, responsive: true,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        columns={[
          { title: 'Business', dataIndex: 'name', width: 260,
            render: (v: string, row: AdminTenant) => (
              <Space direction="vertical" size={0}>
                <Text strong style={{ overflowWrap: 'anywhere' }}>{v}</Text>
                <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{row.owner_email}</Text>
                {row.owner_role === 'admin' && <Tag color="gold">admin</Tag>}
              </Space>
            ) },
          { title: 'Plan', dataIndex: 'plan', width: 140, render: (_: string, row: AdminTenant) => (
            <Select value={row.plan} style={{ width: 120 }} loading={savingId === row.id}
              onChange={(plan) => changePlan(row, plan)}
              options={[
                { value: 'free', label: 'Free' },
                { value: 'basic', label: 'Basic' },
                { value: 'pro', label: 'Pro' },
              ]} />
          ) },
          { title: 'Usage this month', width: 190, render: (_: unknown, row: AdminTenant) => (
            <div style={{ minWidth: 140 }}>
              <Text>{row.used_this_month.toLocaleString('en-IN')} / {row.monthly_limit.toLocaleString('en-IN')}</Text>
              <Progress size="small"
                percent={Math.min(100, Math.round((row.used_this_month / Math.max(1, row.monthly_limit)) * 100))} />
            </div>
          ) },
          { title: 'WhatsApp', width: 140, render: (_: unknown, row: AdminTenant) => (
            <Space direction="vertical" size={0}>
              <StatusTag status={row.session_status} />
              {row.session_phone && <Text type="secondary">{row.session_phone}</Text>}
            </Space>
          ) },
          { title: 'Joined', dataIndex: 'created_at', width: 180, render: formatDate },
          { title: 'Disabled', width: 110, render: (_: unknown, row: AdminTenant) => (
            <Switch checked={row.disabled} loading={savingId === row.id}
              checkedChildren="off" unCheckedChildren="on"
              onChange={(checked) => changeDisabled(row, checked)} />
          ) },
        ]} />
    </>
  );
}

const PRESET_INFO: Record<MiddlewarePreset, { title: string; text: string }> = {
  conservative: {
    title: 'Conservative — sabse safe',
    text: 'Slow speed, lamba delay, 10 din warm-up. Naye number ke liye best, ban risk sabse kam.',
  },
  moderate: {
    title: 'Moderate — balanced (default)',
    text: 'Na zyada slow, na zyada tez. Zyadaatar customers ke liye sahi hai.',
  },
  aggressive: {
    title: 'Aggressive — tez',
    text: 'Zyada message, kam delay. Purane, garam number par hi use karo, risk badhta hai.',
  },
  'high-volume': {
    title: 'High-volume — sabse tez',
    text: 'Bahut zyada message ke liye. Ban risk sabse zyada, sirf bharosemand number par.',
  },
};

const RISK_COLORS: Record<string, string> = {
  low: 'green', medium: 'gold', high: 'orange', critical: 'red',
};

export function AdminCustomerHealthPage() {
  const navigate = useNavigate();
  const { t, lang } = useLang();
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

  const togglePause = async (row: MiddlewareHealthRow) => {
    setBusyId(row.tenantId);
    try {
      await api.adminMiddlewarePause(row.tenantId, !row.paused);
      message.success(row.paused ? `${row.name} resume ho gaya` : `${row.name} pause ho gaya`);
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusyId(null); }
  };

  const setTenantPreset = async (row: MiddlewareHealthRow, preset: MiddlewarePreset | null) => {
    setBusyId(row.tenantId);
    try {
      await api.adminMiddlewareTenantPreset(row.tenantId, preset);
      message.success(preset
        ? `${row.name} ab ${preset} preset par chalega (naye reconnect par)`
        : `${row.name} ab global settings par chalega (naye reconnect par)`);
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusyId(null); }
  };

  // Saare row actions 3-dot menu mein listed hain, table saaf rehti hai.
  const rowMenu = (row: MiddlewareHealthRow): MenuProps => {
    const itemStyle = { minHeight: 44, display: 'flex', alignItems: 'center' } as const;
    const presetItem = (value: MiddlewarePreset | null, label: string) => ({
      key: `preset-${value ?? 'global'}`,
      style: itemStyle,
      icon: (row.middlewarePreset ?? null) === value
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
          label: row.paused ? 'Resume karo' : 'Pause karo',
          disabled: !row.live,
          danger: !row.paused,
          onClick: () => togglePause(row),
        },
        { type: 'divider' },
        {
          key: 'preset-label', style: itemStyle, disabled: true,
          label: <Text type="secondary">Customer preset (naye reconnect par)</Text>,
        },
        presetItem(null, 'Global settings'),
        presetItem('conservative', 'Conservative'),
        presetItem('moderate', 'Moderate'),
        presetItem('aggressive', 'Aggressive'),
        presetItem('high-volume', 'High-volume'),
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
        Har customer ka WhatsApp status, ban risk, warm-up aur rate usage.
        Har row ke 3-dot menu se Pause/Resume aur customer preset badal sakte ho.
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>{t('retry')}</Button>} />}
      <Card>
        <Table rowKey="tenantId" loading={loading} dataSource={health} scroll={{ x: 1040 }}
          pagination={{ pageSize: 20, responsive: true }}
          locale={{ emptyText: <Empty description="Abhi koi customer nahi hai." /> }}
          columns={[
            { title: 'Customer', width: 230, render: (_: unknown, row: MiddlewareHealthRow) => (
              <Space direction="vertical" size={0}>
                <Text strong style={{ overflowWrap: 'anywhere' }}>{row.name}</Text>
                <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{row.ownerEmail}</Text>
              </Space>
            ) },
            { title: 'WhatsApp', width: 150, render: (_: unknown, row: MiddlewareHealthRow) => (
              <Space direction="vertical" size={4}>
                <StatusTag status={row.live ? row.status : row.storedStatus} />
                {row.paused && <Tag color="red">Paused by admin</Tag>}
                {!row.live && <Text type="secondary" style={{ fontSize: 12 }}>Live session nahi hai</Text>}
              </Space>
            ) },
            { title: 'Ban risk', width: 170, render: (_: unknown, row: MiddlewareHealthRow) => (
              row.risk ? (
                <Space direction="vertical" size={0}>
                  <Tag color={RISK_COLORS[row.risk] ?? 'default'}>
                    {row.risk}{row.riskScore !== null ? ` · score ${row.riskScore}` : ''}
                  </Tag>
                  {row.riskReasons.slice(0, 2).map((r) => (
                    <Text key={r} type="secondary" style={{ fontSize: 12 }}>{r}</Text>
                  ))}
                </Space>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: 'Warm-up', width: 150, render: (_: unknown, row: MiddlewareHealthRow) => (
              row.warmUp ? (
                <Text>
                  {row.warmUp.phase === 'graduated'
                    ? 'Poora ho gaya'
                    : `Din ${row.warmUp.day}/${row.warmUp.totalDays} · aaj ${row.warmUp.todaySent}/${row.warmUp.todayLimit}`}
                </Text>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: 'Rate usage', width: 190, render: (_: unknown, row: MiddlewareHealthRow) => (
              row.rateLimiter ? (
                <Text>
                  {row.rateLimiter.lastMinute}/{row.rateLimiter.limits.perMinute} min ·{' '}
                  {row.rateLimiter.lastHour}/{row.rateLimiter.limits.perHour} hr ·{' '}
                  {row.rateLimiter.lastDay}/{row.rateLimiter.limits.perDay} din
                </Text>
              ) : <Text type="secondary">—</Text>
            ) },
            { title: 'Customer preset', width: 150, render: (_: unknown, row: MiddlewareHealthRow) => (
              row.middlewarePreset
                ? <Tag color="purple">{row.middlewarePreset}</Tag>
                : <Text type="secondary">Global settings</Text>
            ) },
            { title: '', width: 64, fixed: 'right', render: (_: unknown, row: MiddlewareHealthRow) => (
              <Dropdown menu={rowMenu(row)} trigger={['click']} placement="bottomRight"
                getPopupContainer={() => document.body}>
                <Button type="text" aria-label={`${row.name} ke actions`}
                  icon={<EllipsisOutlined style={{ fontSize: 22 }} />}
                  loading={busyId === row.tenantId}
                  style={{ minWidth: 44, minHeight: 44 }} />
              </Dropdown>
            ) },
          ]} />
      </Card>
    </>
  );
}

export function AdminMiddlewarePage() {
  const navigate = useNavigate();
  const { t, lang } = useLang();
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
    if (!settings) return;
    setSaving(true);
    try {
      const res = await api.adminSaveMiddleware(settings);
      setSettings(res.settings);
      message.success('Middleware settings save ho gayi. Naye reconnect par lagegi.');
    } catch (err: any) { message.error(err.message); }
    finally { setSaving(false); }
  };

  const reset = async () => {
    setSaving(true);
    try {
      const res = await api.adminResetMiddleware();
      setSettings(res.settings);
      message.success('Default settings wapas aa gayi. Naye reconnect par lagegi.');
    } catch (err: any) { message.error(err.message); }
    finally { setSaving(false); }
  };

  const numField = (
    label: string, key: keyof MiddlewareSettings,
    opts: { min: number; max: number; step?: number; nullable?: boolean; hint?: string },
  ) => (
    <Col xs={24} sm={12} lg={8} key={key}>
      <Text strong style={{ display: 'block', marginBottom: 4 }}>{label}</Text>
      <InputNumber
        style={{ width: '100%', minHeight: 44 }}
        min={opts.min} max={opts.max} step={opts.step ?? 1}
        value={(settings?.[key] as number | null) ?? undefined}
        placeholder={opts.nullable ? 'Preset ka value' : undefined}
        onChange={(v) => set(key, (v ?? (opts.nullable ? null : opts.min)) as never)}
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
        <Switch checked={Boolean(settings?.[key])} style={{ minWidth: 44, marginTop: 2 }}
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
        Anti-ban middleware ki setting yahan se badlo. Middleware ka code nahi badalta,
        sirf uski supported setting lagti hai.
      </Paragraph>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message="Setting naye reconnect par lagegi"
        description="Jo customer abhi connected hai, uski setting tab badlegi jab woh dobara connect karega. Pause/Resume turant lagta hai." />
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>{t('retry')}</Button>} />}

      <Card title="Preset chuno" loading={loading} style={{ marginBottom: 16 }}>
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
                    <Text strong>{PRESET_INFO[name].title}</Text>
                    <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
                      {PRESET_INFO[name].text}
                    </Paragraph>
                  </span>
                </Radio>
              </Col>
            ))}
          </Row>
        </Radio.Group>
        <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          Preset delay aur warm-up tay karta hai. Neeche wali limit alag se set hoti hai,
          woh preset se upar rehti hai.
        </Paragraph>
      </Card>

      <Card title="Message limit aur delay" loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[16, 16]}>
          {numField('Max message / minute', 'maxPerMinute', { min: 1, max: 60 })}
          {numField('Max message / hour', 'maxPerHour', { min: 1, max: 5000 })}
          {numField('Max message / day', 'maxPerDay', { min: 1, max: 20000 })}
          {numField('Min delay (ms)', 'minDelayMs', { min: 0, max: 60000, step: 100, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Max delay (ms)', 'maxDelayMs', { min: 0, max: 120000, step: 100, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Naye chat par extra delay (ms)', 'newChatDelayMs', { min: 0, max: 120000, step: 100, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Ek jaise message ki limit', 'maxIdenticalMessages', { min: 1, max: 100, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Burst allowance', 'burstAllowance', { min: 0, max: 100, nullable: true, hint: 'Khali = preset ka value' })}
          <Col xs={24} sm={12} lg={8}>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>Risk par auto-pause</Text>
            <Select value={settings?.autoPauseAt} style={{ width: '100%', minHeight: 44 }}
              onChange={(v) => set('autoPauseAt', v)}
              options={[
                { value: 'low', label: 'Low risk par hi rok do (sabse safe)' },
                { value: 'medium', label: 'Medium risk par rok do' },
                { value: 'high', label: 'High risk par rok do (default)' },
                { value: 'critical', label: 'Sirf critical risk par rok do' },
              ]} />
          </Col>
        </Row>
      </Card>

      <Card title="Warm-up setting" loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[16, 16]}>
          {numField('Warm-up din', 'warmupDays', { min: 0, max: 30, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Pehle din ki limit', 'day1Limit', { min: 1, max: 1000, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Roz badhne ka factor', 'growthFactor', { min: 1, max: 5, step: 0.1, nullable: true, hint: 'Khali = preset ka value' })}
          {numField('Group message multiplier', 'groupMultiplier', { min: 0.1, max: 2, step: 0.1, nullable: true, hint: 'Khali = preset ka value' })}
        </Row>
      </Card>

      <Card title="Feature on/off" loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={[12, 12]}>
          {toggleField('Typing-galti wala feature', 'legitimacySignals',
            'ON rehne par middleware kabhi-kabhi message mein jaan-bujh kar typing galti karke phir correction bhejta hai, taaki message insaan jaisa lage. Customer ka text badal sakta hai.')}
          {toggleField('Group guard', 'groupOpGuard',
            'Group mein member jodna/nikalna aur group banana rate-limit karta hai, taaki number flag na ho.')}
          {toggleField('Auto-respond', 'autoRespond',
            'Jawab ka ratio dekh kar khud reply bhejne ki koshish karta hai. Default band hai.')}
        </Row>
      </Card>

      <Space wrap style={{ marginBottom: 24 }}>
        <Button type="primary" size="large" loading={saving} onClick={save}
          style={{ minHeight: 48, minWidth: 160 }}>
          Settings save karo
        </Button>
        <Button size="large" loading={saving} onClick={reset} style={{ minHeight: 48 }}>
          Default par wapas
        </Button>
      </Space>

      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: '1 1 240px', minWidth: 0 }}>
            <Text strong>{t('customerHealth')}</Text>
            <Paragraph type="secondary" style={{ margin: 0 }}>
              Har customer ka ban risk, warm-up aur rate usage Admin Home ke 3-dot menu se khulta hai.
            </Paragraph>
          </div>
          <Button icon={<HeartOutlined />} style={{ minHeight: 44 }}
            onClick={() => navigate('/admin/customer-health')}>
            Customer Health kholo
          </Button>
        </div>
      </Card>
    </>
  );
}
