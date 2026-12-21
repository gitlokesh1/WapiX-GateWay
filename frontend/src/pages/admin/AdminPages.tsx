import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Alert, Button, Card, Col, Empty, Input, Progress, Row, Select, Space, Statistic,
  Switch, Table, Tag, Typography, message,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, type AdminStats, type AdminTenant } from '../../api/client';
import { StatusTag, formatDate } from '../../components/common';

const { Title, Paragraph, Text } = Typography;

export function AdminOverviewPage() {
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
    { title: 'Total users', value: stats?.users },
    { title: 'Customers (tenants)', value: stats?.tenants },
    { title: 'Messages this month', value: stats?.messagesThisMonth },
    { title: 'Active WhatsApp sessions', value: stats?.activeSessions },
    { title: 'Total messages', value: stats?.messagesTotal },
    { title: 'Disabled customers', value: stats?.disabledTenants },
  ];

  return (
    <>
      <div style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center',
        gap: 12, marginBottom: 16,
      }}>
        <Title level={3} style={{ margin: 0, flex: '1 1 220px', minWidth: 0 }}>
          WapiX Admin — Overview
        </Title>
        <Button icon={<ReloadOutlined />} onClick={reload}>Refresh</Button>
      </div>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>Retry</Button>} />}
      <Row gutter={[16, 16]}>
        {cards.map((c) => (
          <Col key={c.title} xs={12} lg={8}>
            <Card loading={loading} style={{ height: '100%' }}>
              <Statistic title={c.title} value={c.value ?? '—'} />
            </Card>
          </Col>
        ))}
      </Row>
      <Card title="Customers by plan" style={{ marginTop: 16 }} loading={loading}>
        <Space wrap>
          {(stats?.tenantsByPlan ?? []).map((p) => (
            <Tag key={p.plan} color="purple" style={{ fontSize: 14, padding: '4px 12px' }}>
              {p.plan}: {p.count}
            </Tag>
          ))}
          {stats && stats.tenantsByPlan.length === 0 && <Text type="secondary">No customers yet</Text>}
        </Space>
      </Card>
    </>
  );
}

export function AdminCustomersPage() {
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
      <Title level={3}>WapiX Admin — Customers</Title>
      <Paragraph type="secondary">
        Change a customer plan, or disable an account to block sending and WhatsApp connect.
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>Retry</Button>} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        <Input placeholder="Search business or email" value={search}
          style={{ flex: '1 1 220px', maxWidth: 340, minWidth: 0 }}
          onChange={(e) => setSearch(e.target.value)}
          onPressEnter={() => { setAppliedSearch(search.trim()); setPage(1); }} />
        <Button icon={<SearchOutlined />}
          onClick={() => { setAppliedSearch(search.trim()); setPage(1); }}>Search</Button>
        <Button icon={<ReloadOutlined />} onClick={reload}>Refresh</Button>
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
