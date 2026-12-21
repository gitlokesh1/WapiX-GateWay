import { CopyOutlined, DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert, Button, Card, Checkbox, Col, Empty, Form, Input, Modal, Popconfirm, Progress,
  Row, Select, Space, Spin, Statistic, Table, Tabs, Tag, Typography, message,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api, type ApiKeyRow, type MessageRow, type Plan, type SessionStatus, type Usage,
} from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { StatusTag, formatDate } from '../../components/common';

const { Title, Paragraph, Text } = Typography;
import { localizeError, useLang } from '../../i18n';

function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fn()); setError(null); }
    catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

export function OverviewPage() {
  const { t, lang } = useLang();
  const { tenant } = useAuth();
  const usage = useLoad<Usage>(() => api.usage());
  const session = useLoad<SessionStatus>(() => api.sessionStatus());
  const [restartBusy, setRestartBusy] = useState(false);
  const restartSession = async () => {
    setRestartBusy(true);
    try {
      const res = await api.sessionRestart();
      session.setData(res);
      message.success(t('sessionRestarting'));
      // Poll a few times until the restored session reports Connected.
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const s = await api.sessionStatus().catch(() => null);
        if (!s) break;
        session.setData(s);
        if (s.status === 'open' || s.status === 'closed') break;
      }
    } catch (err: any) { message.error(err.message); }
    finally { setRestartBusy(false); }
  };
  const percent = usage.data
    ? Math.min(100, Math.round((usage.data.usedThisMonth / Math.max(1, usage.data.monthlyLimit)) * 100))
    : 0;
  return (
    <>
      <Title level={3}>{t('overview')}{tenant?.name ? ` — ${tenant.name}` : ''}</Title>
      {(usage.error || session.error) && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }}
          message={usage.error ?? session.error}
          action={<Button size="small" onClick={() => { usage.reload(); session.reload(); }}>{t('retry')}</Button>} />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('currentPlan')} valueStyle={{ overflowWrap: 'anywhere' }} value={usage.data?.plan ?? '—'} />
            <Link to="/app/plans">View plans</Link>
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('messagesThisMonth')} valueStyle={{ overflowWrap: 'anywhere' }}
              value={usage.data?.usedThisMonth ?? '—'}
              suffix={`/ ${usage.data?.monthlyLimit.toLocaleString('en-IN') ?? '—'}`} />
            <Progress percent={percent} size="small" />
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('remaining')} valueStyle={{ overflowWrap: 'anywhere' }} value={usage.data?.remaining ?? '—'} />
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={session.loading} style={{ height: '100%' }}>
            <Statistic title={t('whatsappSession')} valueRender={() => (
              <Space wrap>
                {session.data ? <StatusTag status={session.data.status} /> : <Text>—</Text>}
                {session.data?.phone && <Text>{session.data.phone}</Text>}
              </Space>
            )} />
            <Link to="/app/connect">
              {session.data?.status === 'open' ? 'Manage connection' : 'Connect your number'}
            </Link>
            {session.data?.canRestart && session.data.status !== 'open' && (
              <div style={{ marginTop: 8 }}>
                <Button type="primary" icon={<ReloadOutlined />} loading={restartBusy}
                  style={{ minHeight: 44 }} onClick={restartSession}>
                  {restartBusy ? t('restarting') : t('restartSession')}
                </Button>
              </div>
            )}
          </Card>
        </Col>
      </Row>
      <Card style={{ marginTop: 16 }} title={t('quickStart')}>
        <ol style={{ marginBottom: 0, paddingLeft: 20, lineHeight: 2 }}>
          <li><Link to="/app/connect">Connect your WhatsApp number</Link> by scanning the QR code.</li>
          <li><Link to="/app/api-keys">Create an API key</Link> and save it safely.</li>
          <li><Link to="/app/send">Send a test message</Link> to an opted-in number.</li>
          <li>Set a <Link to="/app/webhook">webhook</Link> to receive customer replies.</li>
        </ol>
      </Card>
    </>
  );
}

export function ConnectPage() {
  const { t, lang } = useLang();
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pollUntil, setPollUntil] = useState(0);
  const [pairPhone, setPairPhone] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await api.sessionStatus();
      setStatus(s);
      // Don't wipe the "could not connect" guidance while polling a
      // still-closed session; clear it once QR/connection actually arrives.
      if (s.status === 'qr' || s.status === 'open' || s.qrDataUrl) setError(null);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    const shouldPoll = status && (status.status === 'qr' || status.status === 'connecting'
      || (Date.now() < pollUntil && status.status !== 'open'));
    if (shouldPoll) {
      timer.current = window.setInterval(refresh, 3000);
      return () => { if (timer.current) window.clearInterval(timer.current); };
    }
  }, [status?.status, pollUntil, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.sessionConnect();
      setStatus(res);
      // QR often arrives a few seconds after this POST returns — keep polling.
      setPollUntil(Date.now() + 30000);
      if (res.status === 'closed' && !res.qrDataUrl) {
        setError('Could not start the WhatsApp connection yet. Wait a few seconds — '
          + 'this page keeps checking. If no QR appears, tap Connect again. '
          + 'If it keeps failing, contact Wapix support.');
      }
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };

  const getPairingCode = async () => {
    const digits = pairPhone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15 || digits.startsWith('0')) {
      setPairError('Number country code ke saath dalo, jaise 919999999999 (India ke liye 91 se shuru).');
      return;
    }
    setPairBusy(true); setPairError(null); setPairCode(null);
    try {
      const res = await api.sessionPairingCode(digits);
      setPairCode(res.code);
      setPollUntil(Date.now() + 120000); // keep checking until linked
      refresh();
    } catch (err: any) { setPairError(err.message); }
    finally { setPairBusy(false); }
  };

  const copyPairCode = async () => {
    if (!pairCode) return;
    try {
      await navigator.clipboard.writeText(pairCode.replace('-', ''));
      message.success('Pairing code copied.');
    } catch { message.error(t('errCopy')); }
  };

  const restart = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.sessionRestart();
      setStatus(res);
      setPollUntil(Date.now() + 60000); // keep checking until Connected
      message.success(t('sessionRestarting'));
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };

  const disconnect = async (logout: boolean) => {
    setBusy(true); setError(null);
    try {
      await api.sessionDisconnect(logout);
      message.success(logout ? 'Logged out. You will need to scan QR again.' : 'Disconnected.');
      await refresh();
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Title level={3}>{t('connectWhatsApp')}</Title>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      <Card>
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Space wrap>
            <Text strong>Status:</Text>
            {loading && !status ? <Spin size="small" />
              : <StatusTag status={status?.status ?? 'closed'} />}
            {status?.phone && <Text>Number: {status.phone}</Text>}
            <Button icon={<ReloadOutlined />} loading={loading} disabled={busy}
              onClick={() => { setLoading(true); refresh(); }}>{t('refresh')}</Button>
          </Space>

          {status?.status === 'open' ? (
            <>
              <Alert type="success" showIcon
                message="Your WhatsApp number is connected. You can now send messages via API." />
              <Space wrap>
                <Button danger loading={busy} onClick={() => disconnect(false)}>Disconnect</Button>
                <Popconfirm title="Logout this number? QR scan will be needed again."
                  placement="topRight" overlayStyle={{ maxWidth: 'calc(100vw - 32px)' }}
                  onConfirm={() => disconnect(true)}>
                  <Button danger type="primary" loading={busy}>Logout number</Button>
                </Popconfirm>
              </Space>
            </>
          ) : (
            <>
            {status?.canRestart && (
              <Alert type="info" showIcon message={t('restartSessionHint')}
                description={(
                  <Button type="primary" icon={<ReloadOutlined />} loading={busy}
                    style={{ minHeight: 44, marginTop: 8 }} onClick={restart}>
                    {busy ? t('restarting') : t('restartSession')}
                  </Button>
                )} />
            )}
            <Tabs
              defaultActiveKey="qr"
              items={[
                {
                  key: 'qr',
                  label: 'QR Code',
                  children: (
                    <Space direction="vertical" size="large" style={{ width: '100%' }}>
                      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                        Tap Connect, then on your phone open WhatsApp → Settings → Linked devices →
                        Link a device, and scan the QR code.
                      </Paragraph>
                      {status?.qrDataUrl ? (
                        <div style={{ textAlign: 'center' }}>
                          <img src={status.qrDataUrl} alt="WhatsApp QR code"
                            style={{ width: 280, maxWidth: '100%', height: 'auto', border: '1px solid #f0f0f0', borderRadius: 8 }} />
                          <Paragraph type="secondary">
                            QR expires soon{status.qrExpiresAt ? ` (${formatDate(status.qrExpiresAt)})` : ''}.
                            This page refreshes automatically.
                          </Paragraph>
                        </div>
                      ) : status?.status === 'connecting' ? (
                        <div style={{ textAlign: 'center', padding: 24 }}><Spin tip="Preparing QR code..." /></div>
                      ) : null}
                      <Button type="primary" size="large" loading={busy} disabled={loading && !status}
                        style={{ minHeight: 44 }} onClick={connect}>
                        {status?.qrDataUrl ? 'Get new QR code' : 'Connect WhatsApp'}
                      </Button>
                    </Space>
                  ),
                },
                {
                  key: 'pairing',
                  label: 'Pairing Code',
                  children: (
                    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                        QR scan nahi kar sakte? Apna WhatsApp number country code ke saath dalo,
                        ek 8-digit code milega. Phir phone par WhatsApp → Settings → Linked devices →
                        Link a device → <b>Link with phone number instead</b> par woh code dal do.
                      </Paragraph>
                      {pairError && <Alert type="error" showIcon message={pairError} />}
                      <Space.Compact style={{ width: '100%', maxWidth: 480 }}>
                        <Input
                          size="large" inputMode="tel" autoComplete="tel"
                          placeholder="919999999999"
                          aria-label="WhatsApp number with country code"
                          value={pairPhone}
                          onChange={(e) => setPairPhone(e.target.value)}
                          onPressEnter={getPairingCode}
                          style={{ minHeight: 44, fontSize: 16 }}
                        />
                        <Button type="primary" size="large" loading={pairBusy}
                          style={{ minHeight: 44 }} onClick={getPairingCode}>
                          Get pairing code
                        </Button>
                      </Space.Compact>
                      <Text type="secondary">Example: India ka number 9999999999 hai to 919999999999 likho.</Text>
                      {pairCode && (
                        <div style={{ textAlign: 'center', padding: '16px 8px', border: '1px solid #f0f0f0', borderRadius: 8 }}>
                          <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: 4, color: '#5b00e6', overflowWrap: 'anywhere' }}>
                            {pairCode}
                          </div>
                          <Paragraph type="secondary" style={{ marginBottom: 8 }}>
                            Ye code WhatsApp mein dalo. Page khud check karta rahega — link hote hi
                            upar Connected dikh jayega. Code kaam na kare to 30 second baad naya code lo.
                          </Paragraph>
                          <Button icon={<CopyOutlined />} size="large" style={{ minHeight: 44 }}
                            onClick={copyPairCode}>
                            Copy code
                          </Button>
                        </div>
                      )}
                    </Space>
                  ),
                },
              ]}
            />
            </>
          )}
        </Space>
      </Card>
    </>
  );
}

export function ApiKeysPage() {
  const { t, lang } = useLang();
  const keys = useLoad<{ apiKeys: ApiKeyRow[] }>(() => api.listApiKeys());
  const [name, setName] = useState('Default');
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    try {
      const res = await api.createApiKey(name.trim() || 'Default');
      setNewKey(res.apiKey);
      await keys.reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Title level={3}>{t('apiKeys')}</Title>
      <Paragraph type="secondary">
        Use a key in the <Text code>x-api-key</Text> header when calling the Wapix API.
        The full key is shown only once.
      </Paragraph>
      {keys.error && <Alert type="error" showIcon message={keys.error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={keys.reload}>{t('retry')}</Button>} />}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Input value={name} onChange={(e) => setName(e.target.value)}
            onPressEnter={create}
            placeholder="Key name, e.g. Website" maxLength={80}
            style={{ flex: '1 1 220px', maxWidth: 360 }} />
          <Button type="primary" loading={busy} onClick={create}>{t('createApiKey')}</Button>
        </div>
      </Card>
      <Table rowKey="id" loading={keys.loading} dataSource={keys.data?.apiKeys ?? []}
        pagination={false} scroll={{ x: 760 }}
        locale={{ emptyText: <Empty description="No API keys yet — create one above to start using the API." /> }}
        columns={[
          { title: 'Name', dataIndex: 'name', width: 220, ellipsis: true },
          { title: 'Prefix', dataIndex: 'prefix', width: 120,
            render: (v: string) => <Text code style={{ whiteSpace: 'nowrap' }}>{v}…</Text> },
          { title: 'Created', dataIndex: 'created_at', width: 180, responsive: ['md'], render: formatDate },
          { title: 'Last used', dataIndex: 'last_used_at', width: 180, render: formatDate },
          { title: 'Status', dataIndex: 'revoked_at', width: 100,
            render: (v: string | null) => v ? <Tag color="red">revoked</Tag> : <Tag color="green">active</Tag> },
          { title: 'Action', width: 110, render: (_: unknown, row: ApiKeyRow) => row.revoked_at ? null : (
            <Button danger size="small" icon={<DeleteOutlined />} onClick={() => {
              Modal.confirm({
                title: 'Revoke this key?',
                content: 'Apps using it will stop working immediately.',
                okText: 'Revoke', okButtonProps: { danger: true },
                onOk: async () => {
                  try { await api.revokeApiKey(row.id); message.success('Key revoked'); keys.reload(); }
                  catch (err: any) { message.error(err.message); }
                },
              });
            }}>Revoke</Button>
          ) },
        ]} />
      <Modal open={Boolean(newKey)} title={t('saveApiKey')} footer={null}
        closable={false} maskClosable={false}>
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message="This key will not be shown again. Copy it and store it safely." />
        <Space.Compact style={{ width: '100%' }}>
          <Input readOnly value={newKey ?? ''} onFocus={(e) => e.target.select()} />
          <Button icon={<CopyOutlined />} onClick={async () => {
            try {
              await navigator.clipboard.writeText(newKey ?? '');
              message.success('API key copied');
            } catch {
              message.error(t('errCopy'));
            }
          }}>Copy</Button>
        </Space.Compact>
        <Button type="primary" block style={{ marginTop: 16 }} onClick={() => setNewKey(null)}>
          I have saved it
        </Button>
      </Modal>
    </>
  );
}

export function SendMessagePage() {
  const { t, lang } = useLang();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notConnected, setNotConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Title level={3}>{t('sendTest')}</Title>
      <Paragraph type="secondary">
        Your WhatsApp number must be <Link to="/app/connect">connected</Link> first.
        Send only to people who opted in or messaged you first.
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={notConnected ? <Link to="/app/connect">Connect now</Link> : undefined} />}
      {result && (
        <Alert type="success" showIcon style={{ marginBottom: 16 }} message={result}
          action={<Link to="/app/messages">View messages</Link>} />
      )}
      <Card style={{ maxWidth: 640 }}>
        <Form layout="vertical" onFinish={async (values) => {
          setBusy(true); setError(null); setResult(null); setNotConnected(false);
          try {
            const res = await api.sendMessage(values.to, values.text);
            setResult(`Message queued (ID: ${res.messageId}). Status will update in Messages.`);
          } catch (err: any) {
            if (err.status === 409) {
              setNotConnected(true);
              setError('Your WhatsApp number is not connected yet. Connect it first, then send.');
            } else setError(err.message);
          }
          finally { setBusy(false); }
        }}>
          <Form.Item name="to" label="Phone number with country code"
            rules={[
              { required: true, message: 'Enter number, e.g. 919999999999' },
              { pattern: /^\+?[0-9]{7,15}$/, message: 'Digits only with country code, e.g. 919999999999' },
            ]}>
            <Input placeholder="919999999999" inputMode="tel" autoComplete="tel" />
          </Form.Item>
          <Form.Item name="text" label="Message"
            rules={[{ required: true, message: 'Write a message' }, { max: 4096 }]}>
            <Input.TextArea rows={4} placeholder="Hello! Your order is shipped." />
          </Form.Item>
          <Form.Item name="optIn" valuePropName="checked"
            rules={[{ validator: (_r, v) => v ? Promise.resolve()
              : Promise.reject(new Error('Please confirm the recipient opted in')) }]}>
            <Checkbox>This person opted in or messaged us first</Checkbox>
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy}>{t('sendMessage')}</Button>
        </Form>
      </Card>
    </>
  );
}

export function MessagesPage() {
  const { t, lang } = useLang();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [data, setData] = useState<{ messages: MessageRow[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.messages(pageSize, (page - 1) * pageSize, status);
      setData({ messages: res.messages, total: res.pagination.total });
      setError(null);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }, [page, pageSize, status]);

  useEffect(() => { reload(); }, [reload]);

  return (
    <>
      <Title level={3}>{t('messages')}</Title>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" onClick={reload}>{t('retry')}</Button>} />}
      <Space style={{ marginBottom: 16 }} wrap>
        <Select allowClear placeholder="All statuses" style={{ width: 180 }} value={status}
          onChange={(v) => { setStatus(v); setPage(1); }}
          options={['queued', 'sending', 'sent', 'failed', 'blocked']
            .map((s) => ({ value: s, label: s }))} />
        <Button icon={<ReloadOutlined />} onClick={reload}>{t('refresh')}</Button>
      </Space>
      <Table rowKey="id" loading={loading} dataSource={data?.messages ?? []} scroll={{ x: 820 }}
        locale={{ emptyText: (
          <Empty description={status
            ? `No ${status} messages.`
            : 'No messages yet. Send your first test message.'}>
            {!status && <Link to="/app/send"><Button type="primary">Send a test message</Button></Link>}
          </Empty>
        ) }}
        pagination={{
          current: page, pageSize, total: data?.total ?? 0, showSizeChanger: true,
          responsive: true,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        columns={[
          { title: 'To', dataIndex: 'recipient', width: 150 },
          { title: 'Message', dataIndex: 'text', width: 320, ellipsis: true },
          { title: 'Status', dataIndex: 'status', width: 110,
            render: (v: string) => <StatusTag status={v} /> },
          { title: 'Attempts', dataIndex: 'attempts', width: 90, responsive: ['md'] },
          { title: 'Error', dataIndex: 'error', width: 300,
            render: (v: string | null) => v ? (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <span style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>{localizeError(v, lang)}</span>
                <Button size="small" icon={<CopyOutlined />}
                  style={{ minHeight: 44, minWidth: 44 }}
                  aria-label="Copy full error"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(`${localizeError(v, lang)}\n\nOriginal: ${v}`);
                      message.success(t('errorCopied'));
                    } catch {
                      // Clipboard blocked (insecure context/permission): select
                      // the text in a prompt-free way via a temporary textarea.
                      const ta = document.createElement('textarea');
                      ta.value = `${localizeError(v, lang)}\n\nOriginal: ${v}`; ta.style.position = 'fixed'; ta.style.opacity = '0';
                      document.body.appendChild(ta); ta.select();
                      const ok = document.execCommand?.('copy');
                      ta.remove();
                      if (ok) message.success(t('errorCopied'));
                      else message.error(t('errCopy'));
                    }
                  }}>
                  {t('copyError')}
                </Button>
              </Space>
            ) : '—' },
          { title: 'Created', dataIndex: 'created_at', width: 180, responsive: ['md'], render: formatDate },
        ]} />
    </>
  );
}

export function WebhookPage() {
  const { t, lang } = useLang();
  const { tenant, refresh } = useAuth();
  const [busy, setBusy] = useState(false);
  const [savedSecret, setSavedSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <Title level={3}>{t('webhook')}</Title>
      <Paragraph type="secondary">
        When a customer replies on WhatsApp, Wapix sends a signed POST request to your URL.
        Verify the <Text code style={{ whiteSpace: 'nowrap' }}>x-gateway-signature</Text> header
        (<Text code style={{ whiteSpace: 'nowrap' }}>sha256=HMAC_SHA256(secret, raw body)</Text>) on your server.
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      {savedSecret && (
        <Alert type="success" showIcon style={{ marginBottom: 16 }}
          message="Webhook saved. Save this secret now — it is shown only once:"
          description={<Text code copyable style={{ wordBreak: 'break-all' }}>{savedSecret}</Text>} />
      )}
      <Card style={{ maxWidth: 640 }}>
        <Paragraph>
          Current webhook: {tenant?.webhook_url
            ? <Text code style={{ wordBreak: 'break-all' }}>{tenant.webhook_url}</Text>
            : <Text type="secondary">not set</Text>}
        </Paragraph>
        <Form layout="vertical" onFinish={async (values) => {
          setBusy(true); setError(null); setSavedSecret(null);
          try {
            const res = await api.saveWebhook(values.url, values.secret || undefined);
            setSavedSecret(res.webhookSecret);
            await refresh();
          } catch (err: any) { setError(err.message); }
          finally { setBusy(false); }
        }}>
          <Form.Item name="url" label="Webhook URL"
            rules={[
              { required: true, type: 'url', message: 'Enter a valid https URL' },
              { pattern: /^https:\/\//, message: 'URL must start with https://' },
            ]}>
            <Input placeholder="https://your-app.example.com/webhook" />
          </Form.Item>
          <Form.Item name="secret" label="Secret (optional — leave empty to auto-generate)">
            <Input.Password placeholder="Auto-generated if empty" />
          </Form.Item>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={busy}>{t('saveWebhook')}</Button>
            {tenant?.webhook_url && (
              <Popconfirm title="Delete webhook? Replies will stop reaching your server."
                placement="topRight" overlayStyle={{ maxWidth: 'calc(100vw - 32px)' }}
                onConfirm={async () => {
                  try {
                    await api.deleteWebhook();
                    message.success('Webhook deleted');
                    setSavedSecret(null);
                    await refresh();
                  } catch (err: any) { message.error(err.message); }
                }}>
                <Button danger>{t('delete')}</Button>
              </Popconfirm>
            )}
          </Space>
        </Form>
      </Card>
    </>
  );
}

export function PlansPage() {
  const { t, lang } = useLang();
  const plans = useLoad<{ plans: Plan[] }>(() => api.plans());
  const usage = useLoad<Usage>(() => api.usage());
  return (
    <>
      <Title level={3}>{t('plans')}</Title>
      {(plans.error || usage.error) && (
        <Alert type="error" showIcon message={plans.error ?? usage.error} style={{ marginBottom: 16 }}
          action={<Button size="small" onClick={() => { plans.reload(); usage.reload(); }}>{t('retry')}</Button>} />
      )}
      {usage.data && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }}
          message={`You are on the ${usage.data.plan} plan: ${usage.data.usedThisMonth.toLocaleString('en-IN')} / ${usage.data.monthlyLimit.toLocaleString('en-IN')} messages used this month.`} />
      )}
      {plans.loading && !plans.data && (
        <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>
      )}
      <Row gutter={[16, 16]}>
        {(plans.data?.plans ?? []).map((plan) => {
          const current = usage.data?.plan === plan.id;
          return (
            <Col key={plan.id} xs={24} sm={12} lg={8}>
              <Card loading={plans.loading} style={{
                height: '100%', borderColor: current ? '#5b00e6' : undefined,
                borderWidth: current ? 2 : 1,
              }}>
                <Space wrap>
                  <Title level={4} style={{ margin: 0 }}>{plan.name}</Title>
                  {current && <Tag color="purple">Current plan</Tag>}
                </Space>
                <Title level={2} style={{ margin: '12px 0' }}>
                  {plan.price_inr === 0 ? '₹0' : `₹${plan.price_inr.toLocaleString('en-IN')}`}
                  <Text type="secondary" style={{ fontSize: 14 }}> /month</Text>
                </Title>
                <Paragraph>
                  {plan.monthly_message_limit.toLocaleString('en-IN')} messages/month
                </Paragraph>
                {current ? (
                  <Button block disabled>{t('yourPlan')}</Button>
                ) : (
                  <Button block type="primary" onClick={() =>
                    message.info('Online payments are coming soon — contact the Wapix team to upgrade manually.')}>
                    Upgrade — coming soon
                  </Button>
                )}
              </Card>
            </Col>
          );
        })}
      </Row>
      {!plans.error && (
        <Paragraph type="secondary" style={{ marginTop: 16 }}>
          Online payments are not integrated yet, so upgrades cannot be bought here.
          Contact the Wapix team to upgrade manually.
        </Paragraph>
      )}
    </>
  );
}
